import { expect, test } from "vitest";

/**
 * Phase 0 smoke test: the contracts in @ai-agent/core compile and behave.
 *
 * This is deliberately trivial — its job is to prove the workspace wiring works
 * before Phase 1 adds real behaviour.
 */

test("core exports its contracts", async () => {
  const core = await import("@ai-agent/core");
  expect(typeof core.isToolUseBlock).toBe("function");
  expect(typeof core.isToolResultBlock).toBe("function");
  expect(typeof core.textOf).toBe("function");
});

test("textOf ignores thinking blocks", async () => {
  const { textOf } = await import("@ai-agent/core");
  const message = {
    role: "assistant" as const,
    content: [
      { type: "thinking" as const, thinking: "let me think" },
      { type: "text" as const, text: "hello " },
      { type: "text" as const, text: "world" },
    ],
  };
  expect(textOf(message)).toBe("hello world");
});

test("block type guards narrow correctly", async () => {
  const { isToolUseBlock } = await import("@ai-agent/core");
  const block = { type: "tool_use" as const, id: "x", name: "read_file", input: { path: "a" } };
  if (!isToolUseBlock(block)) throw new Error("should narrow");
  expect(block.name).toBe("read_file");
});
