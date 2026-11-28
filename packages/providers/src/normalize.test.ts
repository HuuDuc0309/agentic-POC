import { blocksFromEvents, stopReasonOfEvents, type TurnEvent } from "@ai-agent/core";
import { describe, expect, test } from "vitest";
import {
  COUNT_TOKENS_SSE,
  NON_STREAM_ANTHROPIC_TOOL,
  NON_STREAM_OPENAI_SHAPE,
} from "./fixtures/captures.js";
import { normalizeCompletion, UnsupportedResponseShape } from "./normalize.js";

function textOf(events: TurnEvent[]): string {
  return events
    .filter((e): e is Extract<TurnEvent, { type: "text_delta" }> => e.type === "text_delta")
    .map((e) => e.text)
    .join("");
}

function toolInputs(events: TurnEvent[]): unknown[] {
  return blocksFromEvents(events)
    .filter((b) => b.type === "tool_use")
    .map((b) => (b.type === "tool_use" ? b.input : undefined));
}

describe("normalizeCompletion: Anthropic shape (what `high` returns non-streaming)", () => {
  const events = normalizeCompletion(NON_STREAM_ANTHROPIC_TOOL, "application/json");

  test("reports the upstream model", () => {
    expect(events).toContainEqual({ type: "model_info", model: "deepseek-v4.1-flash" });
  });

  test("the tool call and its parsed input survive", () => {
    expect(blocksFromEvents(events)).toEqual([
      {
        type: "tool_use",
        id: "call_cafa3028c261461daa634cf2",
        name: "read_file",
        input: { path: "src/math.ts" },
      },
    ]);
    expect(toolInputs(events)).toEqual([{ path: "src/math.ts" }]);
  });

  test("real usage is reported, and stop_reason maps to tool_use", () => {
    expect(events).toContainEqual({
      type: "usage",
      inputTokens: 2296,
      outputTokens: 42,
      estimated: false,
    });
    expect(stopReasonOfEvents(events)).toBe("tool_use");
  });
});

describe("normalizeCompletion: OpenAI shape (what Gemini-routed models return)", () => {
  const events = normalizeCompletion(NON_STREAM_OPENAI_SHAPE, "application/json");

  test("finish_reason tool_calls becomes stop_reason tool_use", () => {
    expect(stopReasonOfEvents(events)).toBe("tool_use");
  });

  test("tool_calls become tool_use blocks with their arguments parsed", () => {
    expect(blocksFromEvents(events)).toContainEqual({
      type: "tool_use",
      id: "call_read_file_1795667452511_0",
      name: "read_file",
      input: { path: "src/index.ts" },
    });
  });

  test("reasoning_content becomes thinking, so it is kept but never printed", () => {
    expect(events).toContainEqual({ type: "thinking_delta", thinking: "I should read the file." });
    expect(blocksFromEvents(events).some((b) => b.type === "thinking")).toBe(true);
    expect(textOf(events)).toBe("");
  });

  test("an empty usage object is reported as zeros, not invented", () => {
    expect(events).toContainEqual({
      type: "usage",
      inputTokens: 0,
      outputTokens: 0,
      estimated: false,
    });
  });
});

describe("normalizeCompletion: refusals", () => {
  test("a plain text answer produces text and a stop", () => {
    const events = normalizeCompletion(
      {
        type: "message",
        role: "assistant",
        model: "m",
        content: [{ type: "text", text: "pong" }],
        stop_reason: "end_turn",
      },
      "application/json",
    );
    expect(textOf(events)).toBe("pong");
    expect(events.at(-1)).toEqual({ type: "stop", reason: "end_turn" });
  });

  test("the count_tokens SSE body is refused with a readable message", () => {
    expect(() => normalizeCompletion(COUNT_TOKENS_SSE, "application/json")).toThrow(
      UnsupportedResponseShape,
    );
    expect(() => normalizeCompletion(COUNT_TOKENS_SSE, "application/json")).toThrow(
      /unrecognised non-streaming body/,
    );
  });

  test("a tool call with no name is dropped, not turned into an unknown tool", () => {
    const events = normalizeCompletion(
      {
        object: "chat.completion",
        choices: [
          {
            message: { tool_calls: [{ id: "x", type: "function", function: { arguments: "{}" } }] },
          },
        ],
      },
      "application/json",
    );
    expect(blocksFromEvents(events).filter((b) => b.type === "tool_use")).toEqual([]);
  });

  test("a tool call with no id gets a stable placeholder, so the pairing still works", () => {
    const events = normalizeCompletion(
      {
        object: "chat.completion",
        choices: [
          {
            message: {
              tool_calls: [{ function: { name: "read_file", arguments: '{"path":"a"}' } }],
            },
            finish_reason: "tool_calls",
          },
        ],
      },
      "application/json",
    );
    expect(blocksFromEvents(events)).toContainEqual({
      type: "tool_use",
      id: "call_0",
      name: "read_file",
      input: { path: "a" },
    });
  });
});

describe("blocksFromEvents", () => {
  test("orders fragments by index even when they interleave", () => {
    // The measured parallel-tool shape: two starts, then fragments.
    const blocks = blocksFromEvents([
      { type: "tool_use_start", index: 1, id: "a", name: "read_file" },
      { type: "tool_use_start", index: 2, id: "b", name: "read_file" },
      { type: "tool_use_delta", index: 1, partialJson: '{"path":"src/math.ts"}' },
      { type: "tool_use_delta", index: 2, partialJson: '{"path":"src/greet.ts"}' },
    ]);
    expect(blocks).toEqual([
      { type: "tool_use", id: "a", name: "read_file", input: { path: "src/math.ts" } },
      { type: "tool_use", id: "b", name: "read_file", input: { path: "src/greet.ts" } },
    ]);
  });

  test("malformed arguments leave empty input instead of throwing", () => {
    const blocks = blocksFromEvents([
      { type: "tool_use_start", index: 0, id: "a", name: "read_file" },
      { type: "tool_use_delta", index: 0, partialJson: '{"path":' },
    ]);
    expect(blocks).toEqual([{ type: "tool_use", id: "a", name: "read_file", input: {} }]);
  });

  test("a turn with no stop event reports `other`", () => {
    expect(stopReasonOfEvents([{ type: "text_delta", text: "x" }])).toBe("other");
  });
});
