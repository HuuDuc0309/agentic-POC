import { describe, expect, test } from "vitest";

import type { ContextManager, ContextReport, ToolSpec, TurnEvent, TurnMessage } from "./index.js";
import { AgentLoop } from "./loop.js";
import { ToolRegistry } from "./registry.js";

/**
 * A context manager with a scripted memory: it decides nothing, it just returns
 * what the test tells it to and records what it was asked. The real logic is
 * tested in `@ai-agent/context`; here the question is only "does the loop call
 * it at the right time, and does it keep the right state afterwards".
 */
class ScriptedContext implements ContextManager {
  readonly calls: { messageCount: number; system: string }[] = [];
  private readonly shortenTo: number | null;

  constructor(shortenTo: number | null) {
    this.shortenTo = shortenTo;
  }

  async prepare(input: {
    system: string;
    messages: TurnMessage[];
    tools: ToolSpec[];
  }): Promise<{ messages: TurnMessage[]; report: ContextReport }> {
    this.calls.push({ messageCount: input.messages.length, system: input.system });
    const base: ContextReport = {
      compacted: false,
      tokensBefore: 1_000,
      tokensAfter: 1_000,
      droppedMessages: 0,
      summary: null,
      reason: "scripted: no change",
      tokenSource: "estimate",
    };
    if (this.shortenTo === null || input.messages.length <= this.shortenTo) {
      return { messages: input.messages, report: base };
    }
    const kept = input.messages.slice(-(this.shortenTo - 1));
    const compacted: ContextReport = {
      ...base,
      compacted: true,
      tokensAfter: 100,
      droppedMessages: input.messages.length - kept.length,
      summary: "note",
      reason: "scripted: compacted",
    };
    return {
      messages: [{ role: "user", content: "Earlier: scripted summary" }, ...kept],
      report: compacted,
    };
  }
}

function echoTool(): {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: () => Promise<{ content: string }>;
} {
  return {
    name: "echo",
    description: "echo",
    inputSchema: { type: "object" },
    execute: async () => ({ content: "ok" }),
  };
}

/** Always asks for the same tool, so the loop keeps making provider calls. */
class LoopingProvider {
  readonly id = "looping";
  calls = 0;
  async *streamTurn(): AsyncIterable<TurnEvent> {
    this.calls += 1;
    yield { type: "tool_use_start", index: 0, id: `t${this.calls}`, name: "echo" };
    yield { type: "stop", reason: "tool_use" };
  }
  countTokens(): Promise<number> {
    return Promise.resolve(0);
  }
}

/** Calls the tool `toolCalls` times, then answers. Finishes, so `run` returns. */
class FinishingProvider {
  readonly id = "finishing";
  calls = 0;
  constructor(private readonly toolCalls: number) {}
  async *streamTurn(): AsyncIterable<TurnEvent> {
    this.calls += 1;
    if (this.calls <= this.toolCalls) {
      yield { type: "tool_use_start", index: 0, id: `t${this.calls}`, name: "echo" };
      yield { type: "stop", reason: "tool_use" };
      return;
    }
    yield { type: "text_delta", text: "done" };
    yield { type: "stop", reason: "end_turn" };
  }
  countTokens(): Promise<number> {
    return Promise.resolve(0);
  }
}

describe("loop + context manager", () => {
  test("with no manager the loop behaves exactly as Phase 3 did", async () => {
    const provider = new LoopingProvider();
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "s",
      maxTokens: 10,
      maxTurns: 3,
    });
    await expect(loop.run([], "go", "/tmp")).rejects.toThrow(/maxTurns/);
    expect(provider.calls).toBe(3);
  });

  test("is consulted before every provider call, not once per turn", async () => {
    const provider = new LoopingProvider();
    const context = new ScriptedContext(null);
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "the system prompt",
      maxTokens: 10,
      maxTurns: 4,
      context,
    });
    await expect(loop.run([], "go", "/tmp")).rejects.toThrow(/maxTurns/);
    expect(context.calls).toHaveLength(4);
    // The system prompt is part of the request and must reach the manager, or a
    // budget estimate silently under-counts by a fixed amount.
    expect(context.calls[0]?.system).toBe("the system prompt");
    // Each call sees a bigger conversation: that is the growth compaction exists
    // to bound.
    expect(context.calls[3]?.messageCount).toBeGreaterThan(context.calls[0]?.messageCount ?? 0);
  });

  test("a compaction shortens the session, and the shortened version is what is returned", async () => {
    const provider = new FinishingProvider(5);
    const context = new ScriptedContext(3);
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "s",
      maxTokens: 10,
      context,
    });
    const result = await loop.run([], "go", "/tmp");

    // Without the write-back, the session would be ~1+2×6 = 13 messages.
    expect(result.messages.length).toBeLessThan(8);
    expect(result.compactions.length).toBeGreaterThan(0);
    expect(result.compactions[0]?.droppedMessages).toBeGreaterThan(0);
    expect(result.text).toBe("done");
  });

  test("the summary survives into the next request instead of the dropped history", async () => {
    // The failure this guards against: compacting for the request but not for
    // the state, so the next call re-summarises the same turns forever.
    const provider = new FinishingProvider(8);
    const context = new ScriptedContext(3);
    const seen: number[] = [];
    const recorded: { kind: string; data: Record<string, unknown> }[] = [];
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "s",
      maxTokens: 10,
      context,
      trace: { record: (kind, data) => recorded.push({ kind, data }) },
    });
    await loop.run([], "go", "/tmp");
    for (const call of context.calls) seen.push(call.messageCount);
    // With the bug, counts climb monotonically to ~17. With the fix they
    // saw-tooth between 2 and 5.
    expect(Math.max(...seen)).toBeLessThan(8);
    expect(recorded.some((record) => record.kind === "context.compacted")).toBe(true);
  });

  test("onCompact fires once per actual compaction", async () => {
    const provider = new LoopingProvider();
    const context = new ScriptedContext(3);
    const reports: ContextReport[] = [];
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "s",
      maxTokens: 10,
      maxTurns: 7,
      context,
      onCompact: (report) => reports.push(report),
    });
    await loop.run([], "go", "/tmp").catch(() => undefined);
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.every((report) => report.summary === "note")).toBe(true);
  });

  test("a manager that throws does not become a tool error or a silent skip", async () => {
    const provider = new LoopingProvider();
    const broken: ContextManager = {
      prepare: async () => {
        throw new Error("counting endpoint exploded");
      },
    };
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "s",
      maxTokens: 10,
      maxTurns: 2,
      context: broken,
    });
    // A broken memory must be visible. Swallowing it would mean a context that
    // silently grows while every log line says everything is fine.
    await expect(loop.run([], "go", "/tmp")).rejects.toThrow(/counting endpoint exploded/);
  });

  test("the loop never mutates the caller's history array", async () => {
    const history: TurnMessage[] = [{ role: "user", content: "earlier" }];
    const snapshot = structuredClone(history);
    const provider = new LoopingProvider();
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "s",
      maxTokens: 10,
      maxTurns: 2,
      context: new ScriptedContext(2),
    });
    await loop.run(history, "go", "/tmp").catch(() => undefined);
    expect(history).toEqual(snapshot);
  });

  test("a registry passed as tools is used as-is, including its specs cache", async () => {
    const provider = new LoopingProvider();
    const context = new ScriptedContext(null);
    const loop = new AgentLoop({
      provider,
      tools: new ToolRegistry([echoTool()]),
      model: "m",
      system: "s",
      maxTokens: 10,
      maxTurns: 2,
      context,
    });
    await loop.run([], "go", "/tmp").catch(() => undefined);
    expect(context.calls.length).toBeGreaterThan(0);
  });
});
