import type { TraceRecord, TraceSink, TurnEvent } from "@ai-agent/core";
import { describe, expect, test } from "vitest";

import {
  COUNT_TOKENS_SSE,
  NON_STREAM_ANTHROPIC_TOOL,
  NON_STREAM_OPENAI_SHAPE,
  QUOTA_503_BODY,
  SSE_TEXT_ONLY,
} from "./fixtures/captures.js";
import { NineRouterProvider } from "./nineRouter.js";

interface Call {
  url: string;
  body: Record<string, unknown>;
}

interface Reply {
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body: string;
}

/**
 * A fetch that answers from a list and records what was asked. No network, and
 * the retry path can be driven by putting a failure first.
 */
function fakeFetch(replies: Reply[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    const reply = replies.shift();
    if (reply === undefined) return Promise.reject(new Error(`no scripted reply for ${url}`));
    return Promise.resolve(
      new Response(reply.body, {
        status: reply.status ?? 200,
        statusText: reply.statusText ?? "OK",
        headers: reply.headers ?? { "content-type": "text/event-stream" },
      }),
    );
  };
  return { fetch: impl as typeof fetch, calls };
}

class MemoryTrace implements TraceSink {
  readonly records: TraceRecord[] = [];
  record(kind: string, data: Record<string, unknown>): void {
    this.records.push({ seq: this.records.length + 1, at: "", kind, data });
  }
  kinds(): string[] {
    return this.records.map((r) => r.kind);
  }
}

const noSleep = (): Promise<void> => Promise.resolve();

function provider(replies: Reply[]): { provider: NineRouterProvider; calls: Call[] } {
  const { fetch, calls } = fakeFetch(replies);
  const instance = new NineRouterProvider({
    baseUrl: "http://gateway.test",
    apiKey: "sk-test-123456",
    fetchImpl: fetch,
    sleep: noSleep,
    retryBaseDelayMs: 1,
  });
  return { provider: instance, calls };
}

async function collect(iterable: AsyncIterable<TurnEvent>): Promise<TurnEvent[]> {
  const events: TurnEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

const message = {
  model: "high",
  system: "sys",
  messages: [{ role: "user" as const, content: "Read src/math.ts" }],
  tools: [
    {
      name: "read_file",
      description: "Read a file",
      inputSchema: { type: "object", properties: { path: { type: "string" } } },
    },
  ],
  maxTokens: 256,
};

describe("streamTurn", () => {
  test("reads the SSE body and yields normalized events", async () => {
    const { provider: p } = provider([{ body: SSE_TEXT_ONLY }]);
    const events = await collect(p.streamTurn(message));
    expect(events.at(-1)).toEqual({ type: "stop", reason: "end_turn" });
    expect(events).toContainEqual({ type: "model_info", model: "claude-sonnet-4-6" });
  });

  test("sends the Anthropic request shape with stream: true", async () => {
    const { provider: p, calls } = provider([{ body: SSE_TEXT_ONLY }]);
    await collect(p.streamTurn(message));
    expect(calls[0]?.url).toBe("http://gateway.test/v1/messages");
    expect(calls[0]?.body.stream).toBe(true);
    expect(calls[0]?.body.max_tokens).toBe(256);
    expect(calls[0]?.body.tools).toEqual([
      {
        name: "read_file",
        description: "Read a file",
        input_schema: { type: "object", properties: { path: { type: "string" } } },
      },
    ]);
  });

  test("a rate-limited request is retried and then succeeds", async () => {
    const { provider: p, calls } = provider([
      {
        status: 503,
        statusText: "Service Unavailable",
        headers: { "retry-after": "1", "content-type": "application/json" },
        body: QUOTA_503_BODY,
      },
      { body: SSE_TEXT_ONLY },
    ]);
    const retries: number[] = [];
    const events = await collect(
      p.streamTurn({ ...message, onRetry: (info) => retries.push(info.delayMs) }),
    );
    expect(calls).toHaveLength(2);
    // The server asked for 1s; it is honoured exactly, not jittered or defaulted.
    expect(retries).toEqual([1000]);
    expect(events.at(-1)).toEqual({ type: "stop", reason: "end_turn" });
  });

  test("a permanent failure is not retried", async () => {
    const { provider: p, calls } = provider([
      {
        status: 400,
        statusText: "Bad Request",
        headers: { "content-type": "application/json" },
        body: '{"type":"error","error":{"type":"invalid_request_error","message":"bad"}}',
      },
    ]);
    await expect(collect(p.streamTurn(message))).rejects.toThrow(/9router 400/);
    expect(calls).toHaveLength(1);
  });

  test("a network failure (no reply) is retried", async () => {
    const { fetch, calls } = fakeFetch([{ body: SSE_TEXT_ONLY }]);
    let attempts = 0;
    const flaky = ((input: string | URL | Request, init?: RequestInit) => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new TypeError("fetch failed"));
      return fetch(input, init);
    }) as typeof fetch;
    const p = new NineRouterProvider({
      baseUrl: "http://gateway.test",
      apiKey: "k",
      fetchImpl: flaky,
      sleep: noSleep,
      retryBaseDelayMs: 1,
    });
    const events = await collect(p.streamTurn(message));
    // The socket-level failure cost one attempt; the scripted reply answered the next.
    expect(attempts).toBe(2);
    expect(calls).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "stop", reason: "end_turn" });
  });

  test("an error frame mid-stream throws a classified provider error", async () => {
    const { provider: p } = provider([
      {
        body: `${SSE_TEXT_ONLY}event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Upstream overloaded"}}\n\n`,
      },
    ]);
    await expect(collect(p.streamTurn(message))).rejects.toMatchObject({
      name: "ProviderError",
      retryable: true,
    });
  });

  test("trace records the wire and every attempt", async () => {
    const { provider: p } = provider([
      {
        status: 503,
        statusText: "Service Unavailable",
        headers: { "retry-after": "1", "content-type": "application/json" },
        body: QUOTA_503_BODY,
      },
      { body: SSE_TEXT_ONLY },
    ]);
    const trace = new MemoryTrace();
    await collect(p.streamTurn({ ...message, trace }));
    const kinds = trace.kinds();
    expect(kinds).toContain("http.request");
    expect(kinds).toContain("http.response");
    expect(kinds).toContain("http.error");
    expect(kinds).toContain("http.retry");
    expect(kinds).toContain("sse.frame");
    // The key is redacted in the record, never the raw value.
    const request = trace.records.find((r) => r.kind === "http.request");
    expect(JSON.stringify(request?.data.headers)).not.toContain("sk-test-123456");
  });
});

describe("completeTurn", () => {
  test("normalizes the Anthropic non-streaming shape `high` returns", async () => {
    const { provider: p, calls } = provider([
      {
        body: JSON.stringify(NON_STREAM_ANTHROPIC_TOOL),
        headers: { "content-type": "application/json" },
      },
    ]);
    const events = await p.completeTurn(message);
    expect(calls[0]?.body.stream).toBe(false);
    expect(events.filter((e) => e.type === "tool_use_start")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "stop", reason: "tool_use" });
  });

  test("normalizes the OpenAI non-streaming shape from a Gemini route", async () => {
    const { provider: p } = provider([
      {
        body: JSON.stringify(NON_STREAM_OPENAI_SHAPE),
        headers: { "content-type": "application/json" },
      },
    ]);
    const events = await p.completeTurn(message);
    expect(events.filter((e) => e.type === "tool_use_start")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "stop", reason: "tool_use" });
  });

  test("retries a rate limit before giving up, and the body is only read once", async () => {
    const { provider: p, calls } = provider([
      {
        status: 503,
        statusText: "Service Unavailable",
        headers: { "retry-after": "2", "content-type": "application/json" },
        body: QUOTA_503_BODY,
      },
      {
        body: JSON.stringify(NON_STREAM_ANTHROPIC_TOOL),
        headers: { "content-type": "application/json" },
      },
    ]);
    const events = await p.completeTurn(message);
    expect(calls).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: "stop", reason: "tool_use" });
  });

  test("a non-JSON body is refused without being retried", async () => {
    const { provider: p, calls } = provider([
      { body: "<html>gateway error</html>", headers: { "content-type": "text/html" } },
    ]);
    await expect(p.completeTurn(message)).rejects.toMatchObject({
      name: "ProviderError",
      retryable: false,
    });
    expect(calls).toHaveLength(1);
  });

  test("a recognized-but-unreadable shape is not retried", async () => {
    const { provider: p, calls } = provider([
      { body: JSON.stringify({ hello: "world" }), headers: { "content-type": "application/json" } },
    ]);
    await expect(p.completeTurn(message)).rejects.toThrow(/unrecognised non-streaming body/);
    expect(calls).toHaveLength(1);
  });
});

describe("countTokens", () => {
  test("reads the count from the SSE body the gateway really sends", async () => {
    const { provider: p } = provider([
      { body: COUNT_TOKENS_SSE, headers: { "content-type": "application/json" } },
    ]);
    expect(await p.countTokens("high", [{ role: "user", content: "hello world" }], [])).toBe(37);
  });

  test("falls back to the rough estimate when the endpoint fails", async () => {
    const { provider: p } = provider([
      {
        status: 500,
        statusText: "Server Error",
        body: "nope",
        headers: { "content-type": "text/plain" },
      },
    ]);
    const messages = [{ role: "user" as const, content: "x".repeat(400) }];
    const count = await p.countTokens("high", messages, []);
    expect(count).toBeGreaterThan(50);
    expect(count).toBeLessThan(200);
  });

  test("count_tokens is not retried: it is an estimate, not a turn", async () => {
    const { provider: p, calls } = provider([
      {
        status: 503,
        statusText: "Service Unavailable",
        body: "busy",
        headers: { "content-type": "text/plain" },
      },
    ]);
    await p.countTokens("high", [{ role: "user", content: "hi" }], []);
    expect(calls).toHaveLength(1);
  });
});
