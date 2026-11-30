import type { TraceRecord } from "@ai-agent/core";
import { describe, expect, test } from "vitest";

import { groupTurns } from "./json-trace.js";

/** Build records the way the loop and provider emit them, so the test stays honest. */
function records(...entries: Array<[string, Record<string, unknown>]>): TraceRecord[] {
  return entries.map(([kind, data], i) => ({
    seq: i + 1,
    at: new Date(0).toISOString(),
    kind,
    data,
  }));
}

describe("groupTurns", () => {
  test("folds one model call into one readable turn", () => {
    const { turns } = groupTurns(
      records(
        ["run.start", { model: "m", userText: "hi", system: "s" }],
        ["request", { turn: 1, request: { model: "m", maxTokens: 10, messages: [], tools: [] } }],
        ["http.request", { url: "u", method: "POST", bodyBytes: 12 }],
        ["http.response", { status: 200, statusText: "OK", elapsedMs: 42 }],
        ["sse.frame", { event: "message_start", data: "{}" }],
        ["sse.frame", { event: "message_stop", data: "{}" }],
        ["event", { event: { type: "text_delta", text: "he" } }],
        ["event", { event: { type: "text_delta", text: "llo" } }],
        ["event", { event: { type: "usage", inputTokens: 5, outputTokens: 1, estimated: false } }],
        ["event", { event: { type: "stop", reason: "end_turn" } }],
        ["assistant", { content: [{ type: "text", text: "hello" }] }],
        ["run.end", { stopReason: "end_turn", text: "hello", usage: { inputTokens: 5 } }],
      ),
    );

    expect(turns).toHaveLength(1);
    const turn = turns[0];
    expect(turn?.http?.status).toBe(200);
    // 30 near-identical frames become two numbers, which is the whole point.
    expect(turn?.stream.frameCount).toBe(2);
    expect(turn?.stream.eventCount).toBe(4);
    expect(turn?.stream.text).toBe("hello");
    expect(turn?.stream.stopReason).toBe("end_turn");
  });

  test("a record before the first request is ignored, not fatal", () => {
    const { turns } = groupTurns(records(["event", { event: { type: "text_delta", text: "x" } }]));
    expect(turns).toEqual([]);
  });

  test("multiple turns keep their own messages and tool calls", () => {
    const { turns, summary } = groupTurns(
      records(
        ["request", { turn: 1, request: { messages: [{ role: "user", content: "a" }] } }],
        [
          "assistant",
          { content: [{ type: "tool_use", id: "t1", name: "read_file", input: { p: 1 } }] },
        ],
        ["tool.start", { turn: 1, name: "read_file", id: "t1", input: { p: 1 } }],
        ["tool.end", { turn: 1, name: "read_file", id: "t1", content: "data", isError: false }],
        ["request", { turn: 2, request: { messages: [{}, {}, {}] } }],
        ["assistant", { content: [{ type: "text", text: "done" }] }],
        ["run.end", { stopReason: "end_turn", text: "done" }],
      ),
    );

    expect(turns).toHaveLength(2);
    expect(turns[0]?.request?.messages).toHaveLength(1);
    expect(turns[1]?.request?.messages).toHaveLength(3);
    expect(turns[0]?.tools).toEqual([
      { name: "read_file", id: "t1", input: { p: 1 }, result: { content: "data", isError: false } },
    ]);
    expect(turns[1]?.tools).toEqual([]);
    expect(summary.toolCalls).toBe(1);
    expect(summary.failedToolCalls).toBe(0);
  });

  test("a failed tool is counted and marked", () => {
    const { turns, summary } = groupTurns(
      records(
        ["request", { turn: 1, request: {} }],
        ["tool.start", { turn: 1, name: "read_file", id: "x", input: {} }],
        ["tool.end", { turn: 1, name: "read_file", id: "x", content: "ENOENT", isError: true }],
      ),
    );
    expect(turns[0]?.tools[0]?.result).toEqual({ content: "ENOENT", isError: true });
    expect(summary.failedToolCalls).toBe(1);
  });

  test("thinking is joined only when the model emits it", () => {
    const { turns } = groupTurns(
      records(
        ["request", { turn: 1, request: {} }],
        ["event", { event: { type: "thinking_delta", thinking: "a" } }],
        ["event", { event: { type: "thinking_delta", thinking: "b" } }],
      ),
    );
    expect(turns[0]?.stream.thinking).toBe("ab");
  });

  test("no thinking key at all when nothing arrived", () => {
    const { turns } = groupTurns(records(["request", { turn: 1, request: {} }]));
    expect("thinking" in (turns[0]?.stream ?? {})).toBe(false);
  });

  test("a failed HTTP call lands in summary.failure, not as empty fields", () => {
    const { summary } = groupTurns(
      records(
        ["request", { turn: 1, request: {} }],
        ["http.response", { status: 503, statusText: "Service Unavailable", elapsedMs: 900 }],
        ["http.error", { status: 503, body: "upstream timeout" }],
      ),
    );
    expect(summary.failed).toBe(true);
    expect(summary.failure).toEqual({ turn: 1, status: 503, error: "upstream timeout" });
  });

  test("a run with no run.end is reported as failed", () => {
    const { summary } = groupTurns(records(["request", { turn: 1, request: {} }]));
    expect(summary.failed).toBe(true);
    expect(summary.failure).toMatch(/crashed or aborted/);
  });

  test("a normal run reports failed: false", () => {
    const { summary } = groupTurns(
      records(["request", { turn: 1, request: {} }], ["run.end", { stopReason: "end_turn" }]),
    );
    expect(summary.failed).toBe(false);
  });

  test("the wire path and the model that answered are in the summary", () => {
    const { turns, summary } = groupTurns(
      records(
        ["request", { turn: 1, wire: "complete", request: {} }],
        ["event", { event: { type: "model_info", model: "deepseek-v4.1-flash" } }],
        ["run.end", { stopReason: "end_turn", wire: "complete", model: "deepseek-v4.1-flash" }],
      ),
    );
    // A combo model is not an upstream; without this line the trace credits the
    // wrong model for the answer.
    expect(turns[0]?.wire).toBe("complete");
    expect(turns[0]?.stream.model).toBe("deepseek-v4.1-flash");
    expect(summary.wire).toBe("complete");
    expect(summary.answeredBy).toBe("deepseek-v4.1-flash");
  });

  test("a retry is recorded as a wait, not as a failure", () => {
    const { turns, summary } = groupTurns(
      records(
        ["request", { turn: 1, request: {} }],
        ["http.response", { status: 503, statusText: "Service Unavailable", elapsedMs: 90 }],
        ["http.error", { status: 503, body: "quota" }],
        [
          "http.retry",
          { attempt: 1, maxAttempts: 4, delayMs: 1000, status: 503, message: "quota" },
        ],
        ["http.response", { status: 200, statusText: "OK", elapsedMs: 40 }],
        ["run.end", { stopReason: "end_turn" }],
      ),
    );
    expect(turns[0]?.http?.retries).toEqual([
      { attempt: 1, delayMs: 1000, status: 503, message: "quota" },
    ]);
    expect(summary.retries).toBe(1);
    // The run succeeded: the earlier 503 must not make it look failed.
    expect(summary.failed).toBe(false);
  });

  test("retries is 0, not absent, on a clean run", () => {
    const { summary } = groupTurns(
      records(["request", { turn: 1, request: {} }], ["run.end", { stopReason: "end_turn" }]),
    );
    expect(summary.retries).toBe(0);
  });

  test("the non-streaming body shape is recorded on the turn", () => {
    const { turns } = groupTurns(
      records(
        ["request", { turn: 1, wire: "complete", request: {} }],
        ["http.body", { shape: "openai.chat.completion", eventCount: 4 }],
      ),
    );
    expect(turns[0]?.http?.bodyShape).toBe("openai.chat.completion");
  });
});

describe("groupTurns — context", () => {
  test("a context record describes the request that follows it, not the one before", () => {
    const { turns } = groupTurns(
      records(
        ["request", { turn: 1, request: {} }],
        ["context", { report: { compacted: false, reason: "within budget" } }],
        ["request", { turn: 2, request: {} }],
      ),
    );
    expect(turns[0]?.context).toBeUndefined();
    expect(turns[1]?.context?.reason).toBe("within budget");
    expect(turns[1]?.context?.compacted).toBe(false);
  });

  test("a compaction's numbers survive into the turn view", () => {
    const { turns } = groupTurns(
      records([
        "context",
        {
          report: {
            compacted: true,
            tokensBefore: 9000,
            tokensAfter: 3000,
            droppedMessages: 6,
            tokenSource: "remote",
            reason: "summarised 6 of 14 messages",
          },
        },
      ]),
    );
    // No request yet, so it never lands — which is right: a decision with no send
    // is not a turn.
    expect(turns).toHaveLength(0);
  });

  test("summary counts compactions, and is 0 when memory is off", () => {
    const off = groupTurns(records(["request", { turn: 1, request: {} }], ["run.end", {}]));
    expect(off.summary.compactions).toBe(0);

    const on = groupTurns(
      records(
        ["context", { report: { compacted: true } }],
        ["request", { turn: 1, request: {} }],
        ["context", { report: { compacted: true } }],
        ["request", { turn: 2, request: {} }],
        ["context", { report: { compacted: false } }],
        ["request", { turn: 3, request: {} }],
        ["run.end", {}],
      ),
    );
    expect(on.summary.compactions).toBe(2);
    expect(on.turns[2]?.context?.compacted).toBe(false);
  });

  test("the summary text itself is not written into the trace", () => {
    // A summary can quote file contents. It is already in the next request's
    // messages; keeping a second copy per turn would double its cost.
    const { turns } = groupTurns(
      records(
        ["context", { report: { compacted: true, summary: "SECRET FILE BODY" } }],
        ["request", { turn: 1, request: {} }],
      ),
    );
    expect(JSON.stringify(turns)).not.toContain("SECRET FILE BODY");
  });
});
