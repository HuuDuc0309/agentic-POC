import { describe, expect, test } from "vitest";

import type {
  ModelProvider,
  Tool,
  ToolSpec,
  TurnEvent,
  TurnMessage,
  TurnMode,
  TurnRequest,
} from "./index.js";
import { AgentLoop, LoopLimitError } from "./loop.js";
import { ToolRegistry } from "./registry.js";

/**
 * The fake provider lives *inside this test file*, not in `@ai-agent/providers`.
 *
 * That is the boundary in practice: `core` cannot depend on `providers`, and the
 * test proves the loop does not need to. A 15-line fake is enough.
 */
class ScriptedProvider implements ModelProvider {
  readonly id = "scripted";
  readonly requests: TurnRequest[] = [];
  private next = 0;

  constructor(private readonly script: TurnEvent[][]) {}

  get calls(): number {
    return this.next;
  }

  async *streamTurn(request: TurnRequest): AsyncIterable<TurnEvent> {
    this.requests.push(structuredClone(request));
    const events = this.script[this.next];
    this.next += 1;
    if (events === undefined) throw new Error(`no scripted turn #${this.next}`);
    for (const event of events) yield event;
  }

  countTokens(_model: string, messages: TurnMessage[], tools: ToolSpec[]): Promise<number> {
    return Promise.resolve((JSON.stringify(messages).length + JSON.stringify(tools).length) / 4);
  }
}

function echoTool(): Tool {
  return {
    name: "echo",
    description: "Returns its input",
    inputSchema: { type: "object", properties: { text: { type: "string" } } },
    execute(input) {
      return Promise.resolve({ content: JSON.stringify(input) });
    },
  };
}

function throwingTool(): Tool {
  return {
    name: "boom",
    description: "Always throws",
    inputSchema: { type: "object", properties: {} },
    execute() {
      throw new Error("disk on fire");
    },
  };
}

function makeLoop(provider: ModelProvider, tools: Tool[], maxTurns = 20): AgentLoop {
  return new AgentLoop({
    provider,
    tools,
    model: "test-model",
    system: "you are a test",
    maxTokens: 100,
    maxTurns,
  });
}

/** Tool results always live in the last user message. */
function lastToolResults(provider: ScriptedProvider): unknown {
  return provider.requests.at(-1)?.messages.at(-1)?.content;
}

describe("AgentLoop", () => {
  test("a plain text answer needs one provider call and returns the text", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "hello " },
        { type: "text_delta", text: "world" },
        { type: "usage", inputTokens: 10, outputTokens: 2, estimated: false },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const result = await makeLoop(provider, []).run([], "hi", "/tmp");

    expect(result.text).toBe("hello world");
    expect(result.turns).toBe(1);
    expect(result.stopReason).toBe("end_turn");
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 2, estimated: false });
    expect(provider.calls).toBe(1);
  });

  test("fragments are joined and parsed before the tool runs", async () => {
    const seen: unknown[] = [];
    const tool: Tool = {
      ...echoTool(),
      execute(input) {
        seen.push(input);
        return Promise.resolve({ content: "ok" });
      },
    };
    const provider = new ScriptedProvider([
      [
        { type: "tool_use_start", index: 0, id: "call_1", name: "echo" },
        { type: "tool_use_delta", index: 0, partialJson: '{"text":"' },
        { type: "tool_use_delta", index: 0, partialJson: 'abc"}' },
        { type: "stop", reason: "tool_use" },
      ],
      [
        { type: "text_delta", text: "done" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    await makeLoop(provider, [tool]).run([], "do it", "/tmp");

    expect(seen).toEqual([{ text: "abc" }]);
  });

  test("the tool result is fed back as a user message before the next call", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "tool_use_start", index: 0, id: "call_1", name: "echo" },
        { type: "tool_use_delta", index: 0, partialJson: '{"text":"abc"}' },
        { type: "stop", reason: "tool_use" },
      ],
      [
        { type: "text_delta", text: "the tool said abc" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const result = await makeLoop(provider, [echoTool()]).run([], "do it", "/tmp");

    expect(provider.calls).toBe(2);
    expect(result.text).toBe("the tool said abc");

    const [assistantMessage, toolResultMessage] = provider.requests[1]?.messages.slice(-2) ?? [];
    expect(assistantMessage?.content).toContainEqual({
      type: "tool_use",
      id: "call_1",
      name: "echo",
      input: { text: "abc" },
    });
    expect(toolResultMessage?.role).toBe("user");
    expect(toolResultMessage?.content).toContainEqual({
      type: "tool_result",
      tool_use_id: "call_1",
      content: '{"text":"abc"}',
    });
  });

  test("two tool blocks in one turn keep their own input", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "tool_use_start", index: 0, id: "a", name: "echo" },
        { type: "tool_use_delta", index: 0, partialJson: '{"n":1}' },
        { type: "tool_use_start", index: 1, id: "b", name: "echo" },
        { type: "tool_use_delta", index: 1, partialJson: '{"n":2}' },
        { type: "stop", reason: "tool_use" },
      ],
      [
        { type: "text_delta", text: "done" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    await makeLoop(provider, [echoTool()]).run([], "two", "/tmp");

    expect(lastToolResults(provider)).toContainEqual({
      type: "tool_result",
      tool_use_id: "a",
      content: '{"n":1}',
    });
    expect(lastToolResults(provider)).toContainEqual({
      type: "tool_result",
      tool_use_id: "b",
      content: '{"n":2}',
    });
  });

  test("a tool block with no fragments gets empty input, not a parse error", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "tool_use_start", index: 0, id: "z", name: "echo" },
        { type: "stop", reason: "tool_use" },
      ],
      [
        { type: "text_delta", text: "ok" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    await makeLoop(provider, [echoTool()]).run([], "go", "/tmp");
    expect(provider.requests[1]?.messages.at(-2)?.content).toContainEqual({
      type: "tool_use",
      id: "z",
      name: "echo",
      input: {},
    });
  });

  test("a throwing tool becomes an is_error result, not a crash", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "tool_use_start", index: 0, id: "x", name: "boom" },
        { type: "stop", reason: "tool_use" },
      ],
      [
        { type: "text_delta", text: "ok" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const result = await makeLoop(provider, [throwingTool()]).run([], "go", "/tmp");

    expect(result.stopReason).toBe("end_turn");
    expect(lastToolResults(provider)).toContainEqual({
      type: "tool_result",
      tool_use_id: "x",
      content: 'Tool "boom" threw: disk on fire',
      is_error: true,
    });
  });

  test("an unknown tool name tells the model which tools exist", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "tool_use_start", index: 0, id: "y", name: "nope" },
        { type: "stop", reason: "tool_use" },
      ],
      [
        { type: "text_delta", text: "ok" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    await makeLoop(provider, [echoTool()]).run([], "go", "/tmp");
    expect(lastToolResults(provider)).toContainEqual({
      type: "tool_result",
      tool_use_id: "y",
      content: 'Unknown tool "nope". Available: echo',
      is_error: true,
    });
  });

  test("thinking stays in history but never in the printed text", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "thinking_delta", thinking: "hmm" },
        { type: "text_delta", text: "answer" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const result = await makeLoop(provider, []).run([], "q", "/tmp");
    expect(result.text).toBe("answer");
    expect(result.messages.at(-1)?.content).toContainEqual({ type: "thinking", thinking: "hmm" });
  });

  test("the caller's history array is not mutated", async () => {
    const history: TurnMessage[] = [{ role: "user", content: "earlier" }];
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "a" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    await makeLoop(provider, []).run(history, "now", "/tmp");
    expect(history).toHaveLength(1);
  });

  test("a model that never stops is cut off at maxTurns", async () => {
    const turn: TurnEvent[] = [
      { type: "tool_use_start", index: 0, id: "loop", name: "echo" },
      { type: "stop", reason: "tool_use" },
    ];
    const provider = new ScriptedProvider([turn, turn, turn, turn]);
    await expect(makeLoop(provider, [echoTool()], 3).run([], "go", "/tmp")).rejects.toBeInstanceOf(
      LoopLimitError,
    );
  });

  test("onEvent sees every event, onToolStart/onToolEnd wrap each tool", async () => {
    const events: string[] = [];
    const toolLog: string[] = [];
    const provider = new ScriptedProvider([
      [
        { type: "tool_use_start", index: 0, id: "e", name: "echo" },
        { type: "stop", reason: "tool_use" },
      ],
      [{ type: "stop", reason: "end_turn" }],
    ]);
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "s",
      maxTokens: 10,
      onEvent: (event) => events.push(event.type),
      onToolStart: (call) => toolLog.push(`start:${call.name}`),
      onToolEnd: (call) => toolLog.push(`end:${call.name}`),
    });
    await loop.run([], "go", "/tmp");

    expect(events).toEqual(["tool_use_start", "stop", "stop"]);
    expect(toolLog).toEqual(["start:echo", "end:echo"]);
  });
});

describe("toolset and output budget", () => {
  test("a registry can be passed directly and its specs reach the model", async () => {
    const registry = new ToolRegistry([echoTool()]);
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "ok" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    await new AgentLoop({
      provider,
      tools: registry,
      model: "m",
      system: "s",
      maxTokens: 10,
    }).run([], "go", "/tmp");

    expect(provider.requests[0]?.tools.map((spec) => spec.name)).toEqual(["echo"]);
  });

  test("a duplicate tool name fails at construction, not mid-run", () => {
    expect(() => makeLoop(new ScriptedProvider([]), [echoTool(), echoTool()])).toThrow(
      /duplicate tool name/,
    );
  });

  test("tool output longer than the budget is truncated, with a notice", async () => {
    const longTool: Tool = {
      ...echoTool(),
      execute: () => Promise.resolve({ content: "x".repeat(100) }),
    };
    const provider = new ScriptedProvider([
      [
        { type: "tool_use_start", index: 0, id: "t", name: "echo" },
        { type: "stop", reason: "tool_use" },
      ],
      [{ type: "stop", reason: "end_turn" }],
    ]);
    const loop = new AgentLoop({
      provider,
      tools: [longTool],
      model: "m",
      system: "s",
      maxTokens: 10,
      maxToolOutputChars: 40,
    });
    await loop.run([], "go", "/tmp");

    const block = (lastToolResults(provider) as Array<{ content: string }>)[0];
    expect(block?.content.startsWith("x".repeat(40))).toBe(true);
    expect(block?.content).toMatch(/truncated 60 of 100 chars/);
  });

  test("output within the budget is untouched", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "tool_use_start", index: 0, id: "t", name: "echo" },
        { type: "stop", reason: "tool_use" },
      ],
      [{ type: "stop", reason: "end_turn" }],
    ]);
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "s",
      maxTokens: 10,
      maxToolOutputChars: 40,
    });
    await loop.run([], "go", "/tmp");
    const block = (lastToolResults(provider) as Array<{ content: string }>)[0];
    expect(block?.content).toBe("{}");
  });

  test("the tool's duration is in the trace", async () => {
    const records: Array<{ kind: string; data: Record<string, unknown> }> = [];
    // A minimal provider: the sink is a function and `structuredClone` cannot
    // clone it, so this test does not need ScriptedProvider's request recording.
    let call = 0;
    const provider: ModelProvider = {
      id: "two-turns",
      async *streamTurn() {
        call += 1;
        const events: TurnEvent[] =
          call === 1
            ? [
                { type: "tool_use_start", index: 0, id: "t", name: "echo" },
                { type: "stop", reason: "tool_use" },
              ]
            : [{ type: "stop", reason: "end_turn" }];
        for (const event of events) yield event;
      },
      countTokens: () => Promise.resolve(0),
    };
    const loop = new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "m",
      system: "s",
      maxTokens: 10,
      trace: { record: (kind, data) => records.push({ kind, data }) },
    });
    await loop.run([], "go", "/tmp");
    const end = records.find((record) => record.kind === "tool.end");
    expect(typeof end?.data.durationMs).toBe("number");
  });
});

/** A provider that can answer both ways, so `turnMode` can be exercised. */
class DualProvider implements ModelProvider {
  readonly id = "dual";
  readonly capabilities = { completeTurn: true };
  readonly streamCalls = { count: 0 };
  readonly completeCalls = { count: 0 };

  async *streamTurn(request: TurnRequest): AsyncIterable<TurnEvent> {
    this.streamCalls.count += 1;
    for (const event of this.events(request)) yield event;
  }

  completeTurn(request: TurnRequest): Promise<TurnEvent[]> {
    this.completeCalls.count += 1;
    return Promise.resolve(this.events(request));
  }

  countTokens(): Promise<number> {
    return Promise.resolve(0);
  }

  private events(request: TurnRequest): TurnEvent[] {
    const isFirst = request.messages.length === 1;
    return isFirst
      ? [
          { type: "model_info", model: "upstream-x" },
          { type: "tool_use_start", index: 0, id: "t", name: "echo" },
          { type: "tool_use_delta", index: 0, partialJson: '{"text":"hi"}' },
          { type: "stop", reason: "tool_use" },
        ]
      : [
          { type: "model_info", model: "upstream-x" },
          { type: "text_delta", text: "done" },
          { type: "stop", reason: "end_turn" },
        ];
  }
}

describe("wire path", () => {
  function makeDualLoop(provider: ModelProvider, turnMode?: TurnMode) {
    return new AgentLoop({
      provider,
      tools: [echoTool()],
      model: "requested-model",
      system: "s",
      maxTokens: 10,
      ...(turnMode === undefined ? {} : { turnMode }),
    });
  }

  test("defaults to streaming even when the provider can complete", async () => {
    const provider = new DualProvider();
    const result = await makeDualLoop(provider).run([], "go", "/tmp");
    expect(result.wire).toBe("stream");
    expect(provider.streamCalls.count).toBe(2);
    expect(provider.completeCalls.count).toBe(0);
  });

  test("turnMode complete uses the batch path for every turn", async () => {
    const provider = new DualProvider();
    const result = await makeDualLoop(provider, "complete").run([], "go", "/tmp");
    expect(result.wire).toBe("complete");
    expect(provider.completeCalls.count).toBe(2);
    expect(provider.streamCalls.count).toBe(0);
    expect(result.text).toBe("done");
  });

  test("the batch path produces the same messages as the stream path", async () => {
    const streamed = await makeDualLoop(new DualProvider(), "stream").run([], "go", "/tmp");
    const batched = await makeDualLoop(new DualProvider(), "complete").run([], "go", "/tmp");
    expect(batched.messages).toEqual(streamed.messages);
  });

  test("asking a streaming-only provider for complete falls back, not fails", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "streamed" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const result = await makeDualLoop(provider, "complete").run([], "go", "/tmp");
    expect(result.wire).toBe("stream");
    expect(result.text).toBe("streamed");
  });

  test("the upstream model that answered is reported, not the requested one", async () => {
    const result = await makeDualLoop(new DualProvider()).run([], "go", "/tmp");
    expect(result.model).toBe("upstream-x");
  });

  test("a run without a model_info reports null rather than guessing", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "x" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const result = await makeDualLoop(provider).run([], "go", "/tmp");
    expect(result.model).toBeNull();
  });

  test("onRetry from the provider is forwarded to the caller", async () => {
    const seen: number[] = [];
    const provider: ModelProvider = {
      id: "retrying",
      async *streamTurn(request) {
        request.onRetry?.({
          attempt: 1,
          maxAttempts: 4,
          delayMs: 2000,
          error: new Error("429"),
        });
        yield { type: "stop", reason: "end_turn" };
      },
      countTokens: () => Promise.resolve(0),
    };
    const loop = new AgentLoop({
      provider,
      tools: [],
      model: "m",
      system: "s",
      maxTokens: 10,
      onRetry: (info) => seen.push(info.delayMs),
    });
    await loop.run([], "go", "/tmp");
    expect(seen).toEqual([2000]);
  });
});
