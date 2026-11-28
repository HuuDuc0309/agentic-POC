import { describe, expect, test } from "vitest";

import {
  COUNT_TOKENS_SSE,
  NON_STREAM_ANTHROPIC_TOOL,
  NON_STREAM_OPENAI_SHAPE,
  NOT_FOUND_503_BODY,
  QUOTA_503_BODY,
} from "./fixtures/captures.js";
import {
  durationInBody,
  parseTokenCount,
  providerErrorOf,
  retryAfterMsOf,
  upstreamStatusOf,
} from "./http.js";

function headersOf(values: Record<string, string>): Headers {
  return new Headers(values);
}

describe("retryAfterMsOf", () => {
  test("reads the Retry-After header in seconds", () => {
    expect(retryAfterMsOf(headersOf({ "retry-after": "58" }), "anything")).toBe(58_000);
  });

  test("falls back to the body when the header is absent", () => {
    const ms = retryAfterMsOf(headersOf({}), QUOTA_503_BODY);
    // Body says "(reset after 1m 44s)".
    expect(ms).toBe(104_000);
  });

  test("the header wins over the body", () => {
    expect(retryAfterMsOf(headersOf({ "retry-after": "2" }), QUOTA_503_BODY)).toBe(2000);
  });

  test("no signal at all is undefined, not zero", () => {
    expect(retryAfterMsOf(headersOf({}), "no timing here")).toBeUndefined();
  });
});

describe("durationInBody", () => {
  test("parses the compact form", () => {
    expect(durationInBody("(reset after 148h1m44s)")).toBe(148 * 3_600_000 + 60_000 + 44_000);
  });

  test("parses the spaced form", () => {
    expect(durationInBody("(reset after 1m 44s)")).toBe(104_000);
  });

  test("seconds alone", () => {
    expect(durationInBody("(reset after 9s)")).toBe(9000);
  });

  test("garbage yields undefined rather than NaN", () => {
    expect(durationInBody("reset after soon")).toBeUndefined();
  });
});

describe("providerErrorOf", () => {
  test("the measured quota 503 is retryable, with its wait", () => {
    const error = providerErrorOf({
      status: 503,
      statusText: "Service Unavailable",
      headers: headersOf({ "retry-after": "58" }),
      body: QUOTA_503_BODY,
    });
    expect(error.status).toBe(503);
    expect(error.retryable).toBe(true);
    expect(error.retryAfterMs).toBe(58_000);
  });

  test("the upstream status is visible in the message and the body", () => {
    const error = providerErrorOf({
      status: 503,
      statusText: "Service Unavailable",
      headers: headersOf({}),
      body: QUOTA_503_BODY,
    });
    expect(upstreamStatusOf(QUOTA_503_BODY)).toBe(429);
    expect(upstreamStatusOf(NOT_FOUND_503_BODY)).toBe(404);
    expect(error.message).toContain("503");
  });

  test("a 503 that is really a model-not-found is NOT retried", () => {
    const error = providerErrorOf({
      status: 503,
      statusText: "Service Unavailable",
      headers: headersOf({ "retry-after": "110" }),
      body: NOT_FOUND_503_BODY,
    });
    expect(error.retryable).toBe(false);
    // The wait is still reported; the policy is what ignores it.
    expect(error.retryAfterMs).toBe(110_000);
  });

  test("a 400 is the caller's problem", () => {
    const error = providerErrorOf({
      status: 400,
      statusText: "Bad Request",
      headers: headersOf({}),
      body: '{"type":"error","error":{"type":"invalid_request_error"}}',
    });
    expect(error.retryable).toBe(false);
  });
});

describe("parseTokenCount", () => {
  test("reads the count out of the SSE body the gateway actually returns", () => {
    expect(parseTokenCount(COUNT_TOKENS_SSE)).toBe(37);
  });

  test("also accepts the documented JSON contract", () => {
    expect(parseTokenCount('{"input_tokens":12}')).toBe(12);
  });

  test("an HTML error page is not a number", () => {
    expect(parseTokenCount("<html>oops</html>")).toBeUndefined();
  });

  test("a data line with no count is skipped, not fatal", () => {
    const body = `event: ping\ndata: {"type":"ping"}\n\nevent: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n`;
    expect(parseTokenCount(body)).toBe(5);
  });
});

describe("both non-streaming shapes stay real", () => {
  test("the fixtures describe different protocols, not different versions", () => {
    expect(NON_STREAM_OPENAI_SHAPE.object).toBe("chat.completion");
    expect(NON_STREAM_ANTHROPIC_TOOL.type).toBe("message");
    expect(NON_STREAM_ANTHROPIC_TOOL.usage.input_tokens).toBeGreaterThan(0);
  });
});
