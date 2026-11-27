import { describe, expect, test } from "vitest";

import {
  NON_STREAM_OPENAI_SHAPE,
  SSE_COMBO_THINKING,
  SSE_ERROR_MID_STREAM,
  SSE_MULTIBYTE,
  SSE_TEXT_ONLY,
  SSE_TOOL_USE,
} from "./fixtures/captures.js";
import { parseSseStream, SseDecoder, type SseFrame } from "./sse.js";

/**
 * Fixtures must stay faithful to what the gateway actually sent. This test only
 * asserts the properties the parser relies on; it never "fixes" the captures.
 */
test("fixtures keep the quirks the parser depends on", () => {
  expect(SSE_TEXT_ONLY).toContain("message_stop");
  expect(SSE_TOOL_USE).toContain("toolu_vrtx_");
  expect(SSE_COMBO_THINKING).toContain("thinking_delta");
  // Combo model: two blocks in one turn, thinking first. Parser must track index.
  expect(SSE_COMBO_THINKING).toContain('"index":1');
  // Usage is zero on the tool path — a fact about the gateway, not a bug here.
  expect(SSE_COMBO_THINKING).toContain('"input_tokens":0,"output_tokens":0}}');
  expect(SSE_ERROR_MID_STREAM).toContain('"type":"error"');
  expect(NON_STREAM_OPENAI_SHAPE.choices[0]?.finish_reason).toBe("tool_calls");
});

async function* fromString(text: string, sliceSize: number): AsyncGenerator<string> {
  for (let i = 0; i < text.length; i += sliceSize) {
    yield text.slice(i, i + sliceSize);
  }
}

async function decodeString(text: string, sliceSize = text.length): Promise<SseFrame[]> {
  const frames: SseFrame[] = [];
  for await (const frame of parseSseStream(fromString(text, sliceSize))) frames.push(frame);
  return frames;
}

/** Same capture, whole vs cut into 1-byte pieces, must decode identically. */
describe("decoder is chunk-boundary agnostic", () => {
  const cases: Array<[string, string]> = [
    ["text", SSE_TEXT_ONLY],
    ["tool_use", SSE_TOOL_USE],
    ["combo", SSE_COMBO_THINKING],
    ["multibyte", SSE_MULTIBYTE],
    ["error", SSE_ERROR_MID_STREAM],
  ];

  for (const [name, capture] of cases) {
    test(`${name}: whole vs one character at a time`, async () => {
      expect(await decodeString(capture, 1)).toEqual(await decodeString(capture));
    });
  }
});

test("decoder keeps a partial line between pushes", () => {
  const decoder = new SseDecoder();
  expect(decoder.push("event: message_start\nda")).toEqual([]);
  expect(decoder.push('ta: {"type":"message_start"}\n\n')).toEqual([
    { event: "message_start", data: '{"type":"message_start"}' },
  ]);
});

test("decoder handles CRLF and lone CR", () => {
  const decoder = new SseDecoder();
  expect(decoder.push("data: a\r\n\r\n")).toEqual([{ event: "message", data: "a" }]);
  // A lone CR terminates a line only when more data proves it is not the first
  // half of CRLF. Here only `b` is complete; the final `\r\r` sits at the buffer
  // end and is held back until the next push.
  expect(decoder.push("data: b\r\rdata: c\r\r")).toEqual([{ event: "message", data: "b" }]);
  expect(decoder.push("\n")).toEqual([{ event: "message", data: "c" }]);
});

test("decoder joins multi-line data and ignores comments", () => {
  const decoder = new SseDecoder();
  expect(decoder.push(": keep-alive\ndata: one\ndata: two\n\n")).toEqual([
    { event: "message", data: "one\ntwo" },
  ]);
});

test("flush emits a trailing frame without a final blank line", () => {
  const decoder = new SseDecoder();
  expect(decoder.push("data: tail")).toEqual([]);
  expect(decoder.flush()).toEqual([{ event: "message", data: "tail" }]);
});

test("lone blank lines between frames produce nothing", () => {
  const decoder = new SseDecoder();
  expect(decoder.push("\n\n\ndata: x\n\n")).toEqual([{ event: "message", data: "x" }]);
});

test("a trailing CR is held back: it may be half of CRLF", () => {
  const decoder = new SseDecoder();
  expect(decoder.push("data: a\r")).toEqual([]);
  expect(decoder.push("\n\n")).toEqual([{ event: "message", data: "a" }]);
});

test("a trailing lone CR is only resolved on flush", () => {
  const decoder = new SseDecoder();
  expect(decoder.push("data: a\r\r")).toEqual([]);
  expect(decoder.flush()).toEqual([{ event: "message", data: "a" }]);
});
