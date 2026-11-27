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
 */

import type { ModelProvider, ToolSpec, TurnEvent, TurnMessage, TurnRequest } from "@ai-agent/core";

import { anthropicEvents } from "./anthropic.js";
import { parseSseStream, readBody } from "./sse.js";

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

    const init: RequestInit = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": this.anthropicVersion,
      },
      body: JSON.stringify(body),
    };
    if (request.signal !== undefined) init.signal = request.signal;

    const response = await this.fetchImpl(`${this.baseUrl}/v1/messages`, init);
    if (!response.ok) {
      // Read the body: gateways put the real reason there, not in the status line.
      const detail = await response.text().catch(() => "");
      throw new Error(
        `9router ${response.status} ${response.statusText}${detail ? ` — ${truncate(detail, 400)}` : ""}`,
      );
    }
    if (response.body === null) {
      throw new Error("9router returned an empty body");
    }

    yield* anthropicEvents(parseSseStream(readBody(response.body)));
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
