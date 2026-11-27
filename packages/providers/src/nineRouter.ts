/**
 * 9router provider — the concrete `ModelProvider`.
 *
 * Everything gateway-specific lives here; `packages/core` never sees it. If 9router
 * is replaced by a direct Anthropic account, only this file changes.
 *
 * Two measured quirks encoded below:
 *   - Streaming is mandatory. With `stream: false` + tools, 9router answers with an
 *     OpenAI `chat.completion` shape that loses `usage`. Streaming keeps both.
 *   - `usage` only appears mid-stream, so it is read from the events, not headers.
 *
 * When `request.trace` is set, this file records the wire in full: the exact URL,
 * headers and body sent, the status line, and every raw SSE frame received. The
 * API key is redacted — a trace file is meant to be read and shared.
 */

import type { ModelProvider, ToolSpec, TurnEvent, TurnMessage, TurnRequest } from "@ai-agent/core";

import { anthropicEvents } from "./anthropic.js";
import { parseSseStream, readBody, type SseFrame } from "./sse.js";

export interface NineRouterOptions {
  baseUrl: string;
  apiKey: string;
  /** Defaults to the gateway's contract value. */
  anthropicVersion?: string;
  /** Injected so tests can pass a fake; defaults to global fetch. */
  fetchImpl?: typeof fetch;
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

export class NineRouterProvider implements ModelProvider {
  readonly id = "nine-router";

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly anthropicVersion: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: NineRouterOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.anthropicVersion = options.anthropicVersion ?? "2023-06-01";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async *streamTurn(request: TurnRequest): AsyncIterable<TurnEvent> {
    const body: Record<string, unknown> = {
      model: request.model,
      system: request.system,
      messages: request.messages.map(toWireMessage),
      max_tokens: request.maxTokens,
      stream: true,
    };
    if (request.tools.length > 0) body.tools = request.tools.map(toWireTool);
    if (request.temperature !== undefined) body.temperature = request.temperature;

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
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": this.anthropicVersion,
      },
      body: serialized,
    };
    if (request.signal !== undefined) init.signal = request.signal;

    const startedAt = Date.now();
    const response = await this.fetchImpl(url, init);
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
      request.trace?.record("http.error", { status: response.status, body: detail, elapsedMs });
      throw new Error(
        `9router ${response.status} ${response.statusText}${detail ? ` — ${truncate(detail, 400)}` : ""}`,
      );
    }
    if (response.body === null) {
      request.trace?.record("http.error", {
        status: response.status,
        body: "empty body",
        elapsedMs,
      });
      throw new Error("9router returned an empty body");
    }

    // Without a trace the hot path stays allocation-free: no wrapper generator.
    const frames =
      request.trace === undefined
        ? parseSseStream(readBody(response.body))
        : traceFrames(parseSseStream(readBody(response.body)), request.trace);

    yield* anthropicEvents(frames);
  }

  /**
   * Real counting when the gateway supports it, rough estimate otherwise.
   *
   * `POST /v1/messages/count_tokens` answered on this gateway for both `high` and
   * `ag/claude-sonnet-4-6`, but a combo model has no single upstream behind it, so
   * the request can fail at any time. Falling back keeps Phase 4 working rather
   * than failing the compaction decision.
   */
  async countTokens(model: string, messages: TurnMessage[], tools: ToolSpec[]): Promise<number> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/messages/count_tokens`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": this.apiKey,
          "anthropic-version": this.anthropicVersion,
        },
        body: JSON.stringify({
          model,
          messages: messages.map(toWireMessage),
          ...(tools.length > 0 ? { tools: tools.map(toWireTool) } : {}),
        }),
      });
      if (response.ok) {
        const parsed = (await response.json()) as { input_tokens?: unknown };
        if (typeof parsed.input_tokens === "number") return parsed.input_tokens;
      }
    } catch {
      // Fall through to the estimate.
    }
    return roughTokenEstimate(messages, tools);
  }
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

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}
