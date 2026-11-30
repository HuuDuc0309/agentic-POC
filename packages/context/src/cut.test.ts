import type { TurnMessage } from "@ai-agent/core";
import { describe, expect, test } from "vitest";

import { chooseCut, cutPoints, findCutPoint, messageWeight } from "./cut.js";

/** The shape the loop actually produces, including a tool round trip. */
function conversation(): TurnMessage[] {
  return [
    { role: "user", content: "fix the bug" },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Reading the file." },
        { type: "tool_use", id: "a", name: "read_file", input: { path: "src/math.ts" } },
      ],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "a", content: "export function add(){}" }],
    },
    {
      role: "assistant",
      content: [
        { type: "tool_use", id: "b", name: "shell_exec", input: { command: "node --test" } },
      ],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "b", content: "3 pass" }],
    },
    { role: "assistant", content: "Fixed it, tests pass." },
    { role: "user", content: "now add a test for zero" },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "c", name: "write_file", input: { path: "x" } }],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "c", content: "wrote" }],
    },
  ];
}

describe("cut points", () => {
  test("both boundary kinds are recognised, and tool results never are", () => {
    // [3] and [5] are assistant turns answering a tool_result; [6] is user text.
    // [2] and [4] are tool results and must never be boundaries.
    expect(cutPoints(conversation())).toEqual([3, 5, 6]);
  });

  test("a tool_result is a user message but not a boundary", () => {
    const messages = conversation();
    const result = messages[2];
    expect(result?.role).toBe("user");
    expect(typeof result?.content).toBe("object");
    expect(cutPoints(messages)).not.toContain(2);
  });

  test("an assistant answer after a user text message is NOT a boundary", () => {
    // Cutting here would drop the user's question and keep the answer.
    const messages: TurnMessage[] = [
      { role: "user", content: "what is the bug?" },
      { role: "assistant", content: "it is in math.ts" },
      { role: "user", content: "next question" },
    ];
    expect(cutPoints(messages)).toEqual([2]);
  });

  test("a long single user turn IS compactable mid-turn", () => {
    // The measured failure this rule fixes: one user request, six tool calls,
    // and "compact before every provider call" never had anywhere to cut.
    const messages: TurnMessage[] = [
      { role: "user", content: "fix the bug" },
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "t", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "r1" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "b", name: "t", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "r2" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "c", name: "t", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c", content: "r3" }] },
    ];
    expect(cutPoints(messages)).toEqual([3, 5]);
    expect(findCutPoint(messages, 2)).toBe(3);
  });

  test("a conversation with one user turn and a final answer has no boundary", () => {
    const messages: TurnMessage[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ];
    expect(cutPoints(messages)).toEqual([]);
    expect(findCutPoint(messages, 1)).toBe(-1);
  });

  test("index 0 is never a cut — there would be nothing to summarise", () => {
    expect(cutPoints(conversation())).not.toContain(0);
    expect(findCutPoint(conversation(), 0)).toBe(3);
  });

  test("findCutPoint walks forward, never backward", () => {
    const messages = conversation();
    expect(findCutPoint(messages, 4)).toBe(5);
  });

  test("tool_use and tool_result stay on the same side of any cut", () => {
    const messages = conversation();
    for (const cut of cutPoints(messages)) {
      const head = messages.slice(0, cut);
      const tail = messages.slice(cut);
      // No tool_result in the head whose tool_use sits in the tail.
      const useIds = new Set<string>();
      for (const message of head) {
        if (Array.isArray(message.content)) {
          for (const block of message.content) {
            if (block.type === "tool_use") useIds.add(block.id);
          }
        }
      }
      for (const message of tail) {
        if (Array.isArray(message.content)) {
          for (const block of message.content) {
            if (block.type === "tool_result") expect(useIds.has(block.tool_use_id)).toBe(false);
          }
        }
      }
    }
  });
});

describe("chooseCut", () => {
  test("keeps roughly the requested weight fraction", () => {
    const messages = conversation();
    const cut = chooseCut(messages, 0.3);
    expect(cut).toBeGreaterThan(0);
    const total = messages.reduce((sum, m) => sum + messageWeight(m), 0);
    const kept = messages.slice(cut).reduce((sum, m) => sum + messageWeight(m), 0);
    expect(kept / total).toBeGreaterThan(0.25);
  });

  test("a huge tool result counts as much as many chat turns", () => {
    const messages: TurnMessage[] = [
      { role: "user", content: "go" },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "x", content: "y".repeat(10_000) }],
      },
      { role: "assistant", content: "ok" },
      { role: "user", content: "next" },
    ];
    // The 10k block is ~99% of the weight, so "keep half" is reached one message
    // in — and the nearest safe boundary forward is [2], the assistant turn
    // answering that tool result.
    expect(chooseCut(messages, 0.5)).toBe(2);
  });

  test("returns -1 only when the conversation has no boundary at all", () => {
    const messages: TurnMessage[] = [
      { role: "user", content: "one turn only" },
      { role: "assistant", content: "done" },
    ];
    expect(chooseCut(messages, 0.5)).toBe(-1);
  });
});
