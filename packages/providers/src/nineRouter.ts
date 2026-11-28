/**
 * 9router provider — the concrete `ModelProvider`.
 *
 * Everything gateway-specific lives here; `packages/core` never sees it. If
 * 9router is replaced by a direct Anthropic account, only this file changes.
 *
 * What Phase 2 measured and encodes (all on this gateway, 2026-11-28):
 *   - Streaming with two tools returns two `tool_use` blocks in one turn
 *     (indices 1 and 2 after a text block at 0). The loop already handled this;
 *     the capture is now kept so it stays handled.
 *   - Non-streaming with tools stays Anthropic-shaped for `high` but is
 *     OpenAI-shaped for Gemini-routed models. `completeTurn` normalizes both.
 *   - `count_tokens` answers with SSE frames, not JSON. `parseTokenCount` reads
 *     the frame; the rough estimate stays as a fallback.
 *   - Rate limits arrive as 503 + `retry-after`, sometimes wrapping an upstream
 *     429. Retrying is the provider's job, so `onRetry` reports the wait.
 *
 * When `request.trace` is set, this file records the wire in full: the exact URL,
 * headers and body sent, the status line, and every raw SSE frame received. The
 * API key is redacted — a trace file is meant to be read and shared.
 */

import type {
  ModelProvider,
  ProviderCapabilities,
  ToolSpec,
  TurnEvent,
  TurnMessage,
  TurnRequest,
} from "@ai-agent/core";
import { ProviderError, withRetry } from "@ai-agent/core";

import { anthropicEvents } from "./anthropic.js";
import { parseTokenCount, providerErrorOf } from "./http.js";
import { normalizeCompletion } from "./normalize.js";
import { parseSseStream, readBody, type SseFrame } from "./sse.js";

export interface NineRouterOptions {
  baseUrl: string;
  apiKey: string;
  /** Defaults to the gateway's contract value. */
  anthropicVersion?: string;
  /** Injected so tests can pass a fake; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Total HTTP attempts for a retryable failure. Defaults to 4. */
  retryAttempts?: number;
  /** First backoff step; doubles each attempt. Defaults to 1s. */
  retryBaseDelayMs?: number;
  /** Ceiling on any single wait, including a server-requested one. Defaults to 5 min. */
  retryMaxDelayMs?: number;
  /** Test seam: replace the timer. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface WireMessage {
  role: "user" | "assistant";
  content: unknown;
}

function toWireMessage(message: TurnMessage): WireMessage {
  return { role: message.role, content: message.content };
}

function toWireTool(tool: ToolSpec): Record<string, unknown> {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  };
}

function readHeader(value: string): string {
  return value.length <= 8 ? `${value.slice(0, 2)}…` : `…${value.slice(-6)}`;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

export class NineRouterProvider implements ModelProvider {
  readonly id = "nine-router";

  /**
   * `completeTurn` is implemented, but the loop only uses it when asked
   * (`turnMode: "complete"`): streaming is the better default because it shows
   * progress and reports usage on every upstream, including the translated ones.
   */
  readonly capabilities: ProviderCapabilities = { completeTurn: true };

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly anthropicVersion: string;
  private readonly fetchImpl: typeof fetch;
  private readonly retryAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly sleep: NineRouterOptions["sleep"];

  constructor(options: NineRouterOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.anthropicVersion = options.anthropicVersion ?? "2023-06-01";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.retryAttempts = options.retryAttempts ?? 4;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1000;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 300_000;
    this.sleep = options.sleep;
  }

  async *streamTurn(request: TurnRequest): AsyncIterable<TurnEvent> {
    const response = await this.retrying(request, () =>
      this.post(request, this.bodyOf(request, true)),
    );
    if (response.body === null) {
      const error = new ProviderError({
        provider: this.id,
        message: "9router returned an empty body",
        status: response.status,
        retryable: true,
      });
      request.trace?.record("http.error", { status: response.status, body: "empty body" });
      throw error;
    }

    // Without a trace the hot path stays allocation-free: no wrapper generator.
    const frames =
      request.trace === undefined
        ? parseSseStream(readBody(response.body))
        : traceFrames(parseSseStream(readBody(response.body)), request.trace);

    yield* anthropicEvents(frames);
  }

  /**
   * One turn, without streaming. The whole reply is normalized into the same
   * event list `streamTurn` would produce, so the loop cannot tell the two
   * paths apart — and neither can a test.
   */
  async completeTurn(request: TurnRequest): Promise<TurnEvent[]> {
    const response = await this.retrying(request, () =>
      this.post(request, this.bodyOf(request, false)),
    );

    let raw: string;
    try {
      raw = await response.text();
    } catch (error) {
      throw new ProviderError({
        provider: this.id,
        message: `9router response body could not be read: ${messageOf(error)}`,
        status: response.status,
        retryable: true,
        cause: error,
      });
    }

    if (raw.trim() === "") {
      throw new ProviderError({
        provider: this.id,
        message: "9router returned an empty non-streaming body",
        status: response.status,
        retryable: true,
      });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      // Covers the measured `count_tokens` quirk as well as any HTML error page:
      // both mean "the contract was not honoured", and retrying will not fix it.
      request.trace?.record("http.error", {
        status: response.status,
        body: truncate(raw, 1000),
        note: "non-JSON body on the non-streaming path",
      });
      throw new ProviderError({
        provider: this.id,
        message: `9router returned a non-JSON body on the non-streaming path: ${truncate(raw, 200)}`,
        status: response.status,
        retryable: false,
        body: truncate(raw, 4000),
      });
    }

    const events = normalizeCompletion(payload, response.headers.get("content-type"));
    request.trace?.record("http.body", {
      shape: isOpenAi(payload) ? "openai.chat.completion" : "anthropic.message",
      eventCount: events.length,
    });
    return events;
  }

  /**
   * Real counting when the gateway supports it, rough estimate otherwise.
   *
   * `POST /v1/messages/count_tokens` answered on this gateway for both `high` and
   * `ag/claude-sonnet-4-6` — but with an SSE body, and a combo model has no
   * single stable upstream, so the request can fail at any time. Falling back
   * keeps Phase 4 working rather than failing the compaction decision.
   */
  async countTokens(model: string, messages: TurnMessage[], tools: ToolSpec[]): Promise<number> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/messages/count_tokens`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          model,
          messages: messages.map(toWireMessage),
          ...(tools.length > 0 ? { tools: tools.map(toWireTool) } : {}),
        }),
      });
      if (response.ok) {
        const count = parseTokenCount(await response.text());
        if (count !== undefined) return count;
      }
    } catch {
      // Fall through to the estimate.
    }
    return roughTokenEstimate(messages, tools);
  }

  /** Request body for either wire path. `stream` is the only difference. */
  private bodyOf(request: TurnRequest, stream: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: request.model,
      system: request.system,
      messages: request.messages.map(toWireMessage),
      max_tokens: request.maxTokens,
      stream,
    };
    if (request.tools.length > 0) body.tools = request.tools.map(toWireTool);
    if (request.temperature !== undefined) body.temperature = request.temperature;
    return body;
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      "x-api-key": this.apiKey,
      "anthropic-version": this.anthropicVersion,
    };
  }

  /**
   * One POST, classified. Does not retry: the caller wraps it so the retry loop
   * is visible in one place per wire path.
   */
  private async post(request: TurnRequest, body: Record<string, unknown>): Promise<Response> {
    const url = `${this.baseUrl}/v1/messages`;
    const serialized = JSON.stringify(body);

    request.trace?.record("http.request", {
      method: "POST",
      url,
      // Redacted on purpose. The key lives in .env and must never reach a file
      // that gets pasted into notes or committed.
      headers: {
        "content-type": "application/json",
        "x-api-key": readHeader(this.apiKey),
        "anthropic-version": this.anthropicVersion,
      },
      body,
      bodyBytes: Buffer.byteLength(serialized, "utf8"),
    });

    const init: RequestInit = {
      method: "POST",
      headers: this.headers(),
      body: serialized,
    };
    if (request.signal !== undefined) init.signal = request.signal;

    const startedAt = Date.now();
    let response: Response;
    try {
      response = await this.fetchImpl(url, init);
    } catch (error) {
      if (isAbort(error)) throw error;
      // A request that never got a reply is a blip: retryable by construction.
      throw new ProviderError({
        provider: this.id,
        message: `9router request failed: ${messageOf(error)}`,
        retryable: true,
        cause: error,
      });
    }
    const elapsedMs = Date.now() - startedAt;

    request.trace?.record("http.response", {
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(response.headers.entries()),
      elapsedMs,
    });

    if (!response.ok) {
      // Read the body: gateways put the real reason there, not in the status line.
      const detail = await response.text().catch(() => "");
      const error = providerErrorOf({
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        body: detail,
      });
      request.trace?.record("http.error", {
        status: response.status,
        body: truncate(detail, 4000),
        retryable: error.retryable,
        ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
        elapsedMs,
      });
      throw error;
    }

    return response;
  }

  /** `post` with the retry policy from core. The trace sees every attempt. */
  private retrying(request: TurnRequest, operation: () => Promise<Response>): Promise<Response> {
    return withRetry(operation, {
      attempts: this.retryAttempts,
      baseDelayMs: this.retryBaseDelayMs,
      maxDelayMs: this.retryMaxDelayMs,
      jitter: true,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(this.sleep === undefined ? {} : { sleep: this.sleep }),
      onRetry: (info) => {
        request.trace?.record("http.retry", {
          attempt: info.attempt,
          maxAttempts: info.maxAttempts,
          delayMs: info.delayMs,
          status: info.error instanceof ProviderError ? info.error.status : undefined,
          message: messageOf(info.error),
        });
        request.onRetry?.(info);
      },
    });
  }
}

function isOpenAi(payload: unknown): boolean {
  return (
    typeof payload === "object" &&
    payload !== null &&
    (payload as Record<string, unknown>).object === "chat.completion"
  );
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Pass-through generator that records each raw frame before yielding it. */
async function* traceFrames(
  frames: AsyncIterable<SseFrame>,
  trace: NonNullable<TurnRequest["trace"]>,
): AsyncGenerator<SseFrame> {
  for await (const frame of frames) {
    trace.record("sse.frame", { event: frame.event, data: frame.data });
    yield frame;
  }
}

/**
 * ~4 characters per token. Deliberately crude: it is only used to decide *when*
 * to compact, and over-estimating errs on the safe side (compact earlier).
 */
export function roughTokenEstimate(messages: TurnMessage[], tools: ToolSpec[]): number {
  const chars = JSON.stringify(messages).length + JSON.stringify(tools).length;
  return Math.ceil(chars / 4);
}
