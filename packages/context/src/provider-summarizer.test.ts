import type { TurnMessage } from "@ai-agent/core";

import { FakeProvider } from "@ai-agent/providers";
import { describe, expect, test } from "vitest";

import { createCompactor, summarizeWithProvider } from "./provider-summarizer.js";

describe("summarizeWithProvider", () => {
  test("returns the assistant text of a one-call turn", async () => {
    const provider = new FakeProvider([
      [
        { type: "text_delta", text: "- edited src/math.ts\n" },
        { type: "text_delta", text: "- node --test → 3/3 pass" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const summary = await summarizeWithProvider(provider, {
      model: "m",
      maxTokens: 512,
      system: "condense",
      prompt: "transcript",
    });
    expect(summary).toBe("- edited src/math.ts\n- node --test → 3/3 pass");
    expect(provider.requests[0]?.system).toBe("condense");
  });

  test("the summary request carries no tools", async () => {
    const provider = new FakeProvider([
      [
        { type: "text_delta", text: "ok" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    await summarizeWithProvider(provider, {
      model: "m",
      maxTokens: 512,
      system: "condense",
      prompt: "transcript",
    });
    // A summarizer that can call tools would run them, with the user gone.
    expect(provider.requests[0]?.tools).toEqual([]);
  });

  test("thinking blocks are not part of the summary", async () => {
    const provider = new FakeProvider([
      [
        { type: "thinking_delta", thinking: "let me think about this" },
        { type: "text_delta", text: "the note" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const summary = await summarizeWithProvider(provider, {
      model: "m",
      maxTokens: 512,
      system: "s",
      prompt: "p",
    });
    expect(summary).toBe("the note");
  });

  test("max_tokens is raised to at least 256, because a tiny cap truncates the note", async () => {
    const provider = new FakeProvider([
      [
        { type: "text_delta", text: "ok" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    await summarizeWithProvider(provider, { model: "m", maxTokens: 8, system: "s", prompt: "p" });
    expect(provider.requests[0]?.maxTokens).toBe(256);
  });

  test("a truncated summary still returns its text rather than throwing", async () => {
    // A hit max_tokens is not an exception: the caller gets what there is.
    const provider = new FakeProvider([
      [
        { type: "text_delta", text: "half a note" },
        { type: "stop", reason: "max_tokens" },
      ],
    ]);
    await expect(
      summarizeWithProvider(provider, { model: "m", maxTokens: 256, system: "s", prompt: "p" }),
    ).resolves.toBe("half a note");
  });
});

describe("createCompactor", () => {
  test("does not spend a network round trip on counting by default", async () => {
    const provider = new FakeProvider([
      [
        { type: "text_delta", text: "condensed: edited src/math.ts, tests 3/3" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const messages: TurnMessage[] = [
      { role: "user", content: "fix the bug" },
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "t", input: {} }] },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "a", content: "x".repeat(9000) }],
      },
      { role: "assistant", content: "done" },
      { role: "user", content: "next task" },
    ];
    const compactor = createCompactor(provider, { model: "m", maxTokens: 10 });
    const result = await compactor.prepare({ model: "m", system: "s", messages, tools: [] });
    expect(result.report.compacted).toBe(true);
    expect(String(result.messages[0]?.content)).toContain("tests 3/3");
    // A count_tokens call would mean one extra HTTP request per provider call.
    expect(result.report.tokenSource).toBe("estimate");
  });

  test("remoteCount opts in to the exact counter, and says so in the report", async () => {
    const provider = new FakeProvider([
      [
        { type: "text_delta", text: "note" },
        { type: "stop", reason: "end_turn" },
      ],
    ]);
    const compactor = createCompactor(provider, { model: "m", maxTokens: 10, remoteCount: true });
    const result = await compactor.prepare({
      model: "m",
      system: "s",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
    });
    expect(result.report.tokenSource).toBe("remote");
  });
});
