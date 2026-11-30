import type { TurnMessage } from "@ai-agent/core";
import { describe, expect, test } from "vitest";

import { Compactor, SUMMARY_PREFIX, summaryPrompt } from "./compactor.js";
import { estimateTokens } from "./token-budget.js";

const SYSTEM = "You are a coding agent.";

/** Two user turns with a tool round trip between them — the minimum compactable shape. */
function conversation(filler = "x"): TurnMessage[] {
  return [
    { role: "user", content: `fix the bug ${filler}` },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "a", name: "read_file", input: { path: "src/math.ts" } }],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "a", content: `code ${filler}` }],
    },
    { role: "assistant", content: "done with the first task" },
    { role: "user", content: `now add a test ${filler}` },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "b", name: "write_file", input: { path: "t.test.ts" } }],
    },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "wrote" }] },
  ];
}

function alwaysSays(text: string) {
  const calls: string[] = [];
  const summarize = async (request: { prompt: string }) => {
    calls.push(request.prompt);
    return text;
  };
  return { summarize, calls };
}

describe("Compactor", () => {
  test("does nothing when under budget, and says why", async () => {
    const { summarize, calls } = alwaysSays("summary");
    const messages = conversation();
    const compactor = new Compactor({ summarize, maxTokens: 100_000 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });
    expect(result.report.compacted).toBe(false);
    expect(result.report.reason).toContain("≤ budget");
    expect(result.messages).toBe(messages);
    expect(calls).toHaveLength(0);
  });

  test("compacts over budget, keeps the tail, and reports both token counts", async () => {
    const { summarize, calls } = alwaysSays("- edited src/math.ts\n- node --test → 3/3 pass");
    const messages = conversation();
    const compactor = new Compactor({ summarize, maxTokens: 10 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });

    expect(result.report.compacted).toBe(true);
    expect(result.report.droppedMessages).toBeGreaterThan(0);
    expect(result.report.tokensBefore).toBeGreaterThan(10);
    expect(result.report.tokensAfter).toBeLessThan(result.report.tokensBefore);
    expect(calls).toHaveLength(1);

    // The summary is prepended to the first kept user message, not a message of
    // its own — so the conversation still alternates user/assistant.
    const first = result.messages[0];
    expect(first?.role).toBe("user");
    expect(first?.content).toContain(SUMMARY_PREFIX);
    expect(String(first?.content)).toContain("3/3 pass");
    expect(result.messages.length).toBeLessThan(messages.length);
  });

  test("never leaves a tool_result without its tool_use", async () => {
    const { summarize } = alwaysSays("note");
    const messages = conversation();
    const compactor = new Compactor({ summarize, maxTokens: 10 });
    const { messages: next } = await compactor.prepare({
      model: "m",
      system: SYSTEM,
      messages,
      tools: [],
    });

    const uses = new Set<string>();
    for (const message of next) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block.type === "tool_use") uses.add(block.id);
        if (block.type === "tool_result") expect(uses.has(block.tool_use_id)).toBe(true);
      }
    }
  });

  test("a failed summary call leaves the conversation untouched and does not throw", async () => {
    const summarize = async () => {
      throw new Error("9router 503: rate limited");
    };
    const messages = conversation();
    const compactor = new Compactor({ summarize, maxTokens: 10 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });

    expect(result.report.compacted).toBe(false);
    expect(result.report.reason).toContain("summary call failed");
    expect(result.report.reason).toContain("503");
    expect(result.messages).toBe(messages);
  });

  test("an empty summary is discarded rather than replacing real messages", async () => {
    const { summarize } = alwaysSays("   \n  ");
    const messages = conversation();
    const compactor = new Compactor({ summarize, maxTokens: 10 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });
    expect(result.report.compacted).toBe(false);
    expect(result.report.reason).toContain("empty");
    expect(result.messages).toBe(messages);
  });

  test("over budget with no boundary at all is reported, not forced", async () => {
    // One user turn and one answer: there is nowhere safe to cut, and forcing a
    // cut would orphan a tool pair or drop the only question.
    const messages: TurnMessage[] = [
      { role: "user", content: "do everything" },
      { role: "assistant", content: `done ${"y".repeat(20_000)}` },
    ];
    const { summarize, calls } = alwaysSays("note");
    const compactor = new Compactor({ summarize, maxTokens: 10 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });

    expect(result.report.compacted).toBe(false);
    expect(result.report.reason).toContain("no safe cut point");
    expect(calls).toHaveLength(0);
    expect(result.messages).toBe(messages);
  });

  test("mid-turn compaction keeps the tool pair and lands the note on the assistant turn", async () => {
    // The case that made the second boundary rule necessary: one user request,
    // three tool calls, no second user message anywhere.
    const big = "y".repeat(8_000);
    const messages: TurnMessage[] = [
      { role: "user", content: "fix the bug" },
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "read_file", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: big }] },
      { role: "assistant", content: [{ type: "tool_use", id: "b", name: "edit_file", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "edited" }] },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "c", name: "shell_exec", input: {} }],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c", content: "3 pass" }] },
    ];
    const { summarize } = alwaysSays("note: edited src/math.ts, tests 3/3");
    const compactor = new Compactor({ summarize, maxTokens: 10 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });

    expect(result.report.compacted).toBe(true);
    // The head is an assistant turn that calls a tool, so the note goes in as a
    // separate user message. Flattening it would delete the tool_use block.
    expect(result.messages[0]?.role).toBe("user");
    expect(String(result.messages[0]?.content)).toContain("tests 3/3");
    expect(result.messages[1]?.role).toBe("assistant");

    const uses = new Set<string>();
    for (const message of result.messages) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block.type === "tool_use") uses.add(block.id);
        if (block.type === "tool_result") expect(uses.has(block.tool_use_id)).toBe(true);
      }
    }
  });

  test("uses a provided counter and records where the number came from", async () => {
    const { summarize } = alwaysSays("note");
    const messages = conversation();
    const compactor = new Compactor({
      summarize,
      maxTokens: 10,
      counter: async () => 5_000,
    });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });
    expect(result.report.tokenSource).toBe("remote");
    expect(result.report.tokensBefore).toBe(5_000);
  });

  test("a counter that answers 0 falls back to the estimate instead of disabling compaction", async () => {
    const { summarize } = alwaysSays("note");
    const messages = conversation();
    const compactor = new Compactor({ summarize, maxTokens: 10, counter: async () => 0 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });
    expect(result.report.tokenSource).toBe("estimate");
    expect(result.report.compacted).toBe(true);
  });

  test("a budget below system + tools does not compact at all", async () => {
    // Measured failure: a 900-token budget against a 1 214-token floor
    // compacted 18 times in one turn, cost 18 model calls, and never got under.
    const messages = conversation();
    const floor = estimateTokens(SYSTEM, [], []);
    const { summarize, calls } = alwaysSays("note");
    const compactor = new Compactor({ summarize, maxTokens: floor - 1 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });

    expect(result.report.compacted).toBe(false);
    expect(result.report.reason).toContain("irreducible cost");
    expect(result.report.reason).toContain(String(floor));
    expect(calls).toHaveLength(0);
    expect(result.messages).toBe(messages);
  });

  test("a summary that does not shrink the request is discarded", async () => {
    // Measured once at 1 661 → 1 770 tokens: a chatty note over a short round
    // trip costs more than the messages it replaced.
    const messages: TurnMessage[] = [
      { role: "user", content: "go" },
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "t", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "short" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "b", name: "t", input: {} }] },
    ];
    const huge = "n".repeat(20_000);
    const { summarize } = alwaysSays(huge);
    // Budget above the floor, so the floor guard does not fire first.
    const floor = estimateTokens(SYSTEM, [], []);
    const compactor = new Compactor({ summarize, maxTokens: floor + 1 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });

    expect(result.report.compacted).toBe(false);
    expect(result.report.reason).toContain("did not shrink");
    expect(result.messages).toBe(messages);
  });

  test("an earlier note is rewritten, not stacked", async () => {
    const note = `${SUMMARY_PREFIX}\nfirst note: edited src/math.ts, tests 3/3\n\n— now, continuing:\nnext`;
    const messages: TurnMessage[] = [
      { role: "user", content: note },
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "t", input: {} }] },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "a", content: "y".repeat(6000) }],
      },
      { role: "assistant", content: [{ type: "tool_use", id: "b", name: "t", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "r" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "c", name: "t", input: {} }] },
    ];
    const prompts: string[] = [];
    const summarize = async (request: { prompt: string }) => {
      prompts.push(request.prompt);
      return "second note";
    };
    const floor = estimateTokens(SYSTEM, [], []);
    const compactor = new Compactor({ summarize, maxTokens: floor + 1 });
    const result = await compactor.prepare({ model: "m", system: SYSTEM, messages, tools: [] });

    expect(result.report.compacted).toBe(true);
    // The old note is handed to the summarizer as input to rewrite...
    expect(prompts[0]).toContain("first note");
    expect(prompts[0]).toContain("Rewrite it, do not append to it");
    // ...and the result is ONE note, not two stacked ones. Measured failure:
    // stacking produced contradictory notes and the model re-read the file 13×.
    const first = String(result.messages[0]?.content);
    expect(first).toContain("second note");
    expect(first).not.toContain("first note");
    expect(first.match(/Earlier in this conversation/g)).toHaveLength(1);
  });
});

describe("summaryPrompt", () => {
  test("renders tool blocks by name, not as raw JSON", () => {
    const prompt = summaryPrompt(conversation());
    expect(prompt).toContain('[called read_file {"path":"src/math.ts"}]');
    expect(prompt).toContain("[result: code x]");
    expect(prompt).toContain("user: fix the bug x");
  });

  test("marks failed tool results as errors", () => {
    const prompt = summaryPrompt([
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "a", content: "ENOENT", is_error: true }],
      },
    ]);
    expect(prompt).toContain("[result ERROR: ENOENT]");
  });

  test("truncates a huge tool result so it does not eat the summary budget", () => {
    const prompt = summaryPrompt([
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "a", content: "y".repeat(5000) }],
      },
    ]);
    expect(prompt.length).toBeLessThan(2_000);
    expect(prompt).toContain("…(5000 chars)");
  });

  test("thinking blocks never reach the summarizer", () => {
    const prompt = summaryPrompt([
      { role: "assistant", content: [{ type: "thinking", thinking: "secret reasoning" }] },
    ]);
    expect(prompt).not.toContain("secret reasoning");
  });
});

describe("estimateTokens", () => {
  test("counts system and tools, not just messages", () => {
    const messages: TurnMessage[] = [{ role: "user", content: "hi" }];
    const tools = [{ name: "t", description: "d", inputSchema: { type: "object" } }];
    const withoutExtras = estimateTokens("", messages, []);
    expect(estimateTokens(SYSTEM, messages, [])).toBeGreaterThan(withoutExtras);
    expect(estimateTokens("", messages, tools)).toBeGreaterThan(withoutExtras);
  });
});
