import type { TurnEvent } from "@ai-agent/core";
import { describe, expect, test } from "vitest";
import { anthropicEvents } from "./anthropic.js";
import { SSE_PARALLEL_TOOL_USE } from "./fixtures/captures.js";
import { parseSseStream } from "./sse.js";

async function* fromString(text: string): AsyncGenerator<string> {
  yield text;
}

async function collect(capture: string): Promise<TurnEvent[]> {
  const events: TurnEvent[] = [];
  for await (const event of anthropicEvents(parseSseStream(fromString(capture)))) {
    events.push(event);
  }
  return events;
}

describe("parallel tool use, captured from the real gateway", () => {
  test("both tool calls are reported, with their own indices", async () => {
    const events = await collect(SSE_PARALLEL_TOOL_USE);
    const starts = events.filter((e) => e.type === "tool_use_start");
    expect(starts).toEqual([
      { type: "tool_use_start", index: 1, id: "call_4b9f57e145d04bf78260cb21", name: "read_file" },
      { type: "tool_use_start", index: 2, id: "call_316d1e94581c4943abb78fb2", name: "read_file" },
    ]);
  });

  test("each call's arguments stay with its own index", async () => {
    const events = await collect(SSE_PARALLEL_TOOL_USE);
    const byIndex = new Map<number, string>();
    for (const event of events) {
      if (event.type === "tool_use_delta") {
        byIndex.set(event.index, (byIndex.get(event.index) ?? "") + event.partialJson);
      }
    }
    expect(JSON.parse(byIndex.get(1) ?? "")).toEqual({ path: "src/math.ts" });
    expect(JSON.parse(byIndex.get(2) ?? "")).toEqual({ path: "src/greet.ts" });
  });

  test("the text block before the tools is kept, and stop_reason is tool_use", async () => {
    const events = await collect(SSE_PARALLEL_TOOL_USE);
    const text = events
      .filter((e) => e.type === "text_delta")
      .map((e) => (e.type === "text_delta" ? e.text : ""))
      .join("");
    expect(text).toBe("I'll read both files for you.");
    expect(events.at(-1)).toEqual({ type: "stop", reason: "tool_use" });
  });

  test("the upstream model reaches the loop, not just `high`", async () => {
    const events = await collect(SSE_PARALLEL_TOOL_USE);
    expect(events).toContainEqual({ type: "model_info", model: "deepseek-v4.1-flash" });
  });

  test("estimated usage is surfaced as estimated", async () => {
    const events = await collect(SSE_PARALLEL_TOOL_USE);
    expect(events).toContainEqual({
      type: "usage",
      inputTokens: 2142,
      outputTokens: 6,
      estimated: true,
    });
  });
});
