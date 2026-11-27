import type { TurnEvent } from "@ai-agent/core";
import { expect, test } from "vitest";

import { anthropicEvents } from "./anthropic.js";
import {
  SSE_COMBO_THINKING,
  SSE_ERROR_MID_STREAM,
  SSE_TEXT_ONLY,
  SSE_TOOL_USE,
} from "./fixtures/captures.js";
import { parseSseStream } from "./sse.js";

async function* fromString(text: string): AsyncGenerator<string> {
  yield text;
}

async function collectEvents(capture: string): Promise<TurnEvent[]> {
  const events: TurnEvent[] = [];
  for await (const event of anthropicEvents(parseSseStream(fromString(capture)))) {
    events.push(event);
  }
  return events;
}

test("text-only turn yields deltas, usage, and a stop", async () => {
  const events = await collectEvents(SSE_TEXT_ONLY);
  expect(
    events
      .filter((e) => e.type === "text_delta")
      .map((e) => (e.type === "text_delta" ? e.text : "")),
  ).toEqual(["p", "ong"]);
  expect(events.at(-1)).toEqual({ type: "stop", reason: "end_turn" });
  // Usage comes from message_delta, not message_start (which reports zeros).
  expect(events.find((e) => e.type === "usage")).toEqual({
    type: "usage",
    inputTokens: 2007,
    outputTokens: 91,
    estimated: false,
  });
});

test("tool use yields a start event, JSON fragments, and stop_reason tool_use", async () => {
  const events = await collectEvents(SSE_TOOL_USE);
  expect(events).toContainEqual({
    type: "tool_use_start",
    index: 0,
    id: "toolu_vrtx_01YJoJiaALeSA27adA2iYdjG",
    name: "read_file",
  });
  const fragments = events
    .filter((e) => e.type === "tool_use_delta")
    .map((e) => (e.type === "tool_use_delta" ? e.partialJson : ""));
  // The loop, not this layer, joins fragments. Confirm a fragment arrives as such.
  expect(JSON.parse(fragments.join(""))).toEqual({ path: "src/index.ts" });
  expect(events.at(-1)).toEqual({ type: "stop", reason: "tool_use" });
});

test("combo model: thinking is surfaced, not swallowed, and index 1 is tracked", async () => {
  const events = await collectEvents(SSE_COMBO_THINKING);
  expect(events.filter((e) => e.type === "thinking_delta")).toHaveLength(2);
  expect(events).toContainEqual({
    type: "tool_use_start",
    index: 1,
    id: "call_a5a3cd151c9e4e8991b1ff1a",
    name: "read_file",
  });
  // Zero usage is reported honestly rather than invented.
  expect(events).toContainEqual({
    type: "usage",
    inputTokens: 0,
    outputTokens: 0,
    estimated: false,
  });
});

test("an error frame throws instead of ending silently", async () => {
  await expect(collectEvents(SSE_ERROR_MID_STREAM)).rejects.toThrow(/Upstream overloaded/);
});

test("a stream that ends without message_delta still stops", async () => {
  const truncated = SSE_TEXT_ONLY.replace(
    /event: message_delta[\s\S]*?message_stop/,
    "event: message_stop",
  );
  const events = await collectEvents(truncated);
  expect(events.at(-1)).toEqual({ type: "stop", reason: "other" });
});
