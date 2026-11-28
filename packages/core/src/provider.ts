/**
 * Provider contract.
 *
 * The whole point of this file is that `packages/core` never knows 9router
 * exists. Everything the loop needs is here; `packages/providers` implements it.
 *
 * `streamTurn` returns events rather than a promise because streaming is what
 * shows tool arguments as they form, and on some gateways it is the only path
 * that reports `usage` at all. `completeTurn` is the optional non-streaming
 * counterpart for gateways whose non-streaming shape differs (9router answers
 * OpenAI `chat.completion` for some upstreams); both produce `TurnEvent`s, so
 * the loop consumes one contract either way.
 */

import type { TurnMessage } from "./messages.js";
import type { RetryInfo } from "./retry.js";
import type { ToolSpec } from "./tools.js";
import type { TraceSink } from "./trace.js";

export interface TurnRequest {
  model: string;
  system: string;
  messages: TurnMessage[];
  tools: ToolSpec[];
  maxTokens: number;
  temperature?: number;
  /** Propagated to fetch; aborting cancels the in-flight request. */
  signal?: AbortSignal;
  /**
   * Reported by the provider each time it waits before retrying. The provider
   * owns the retry loop (only it knows the wire), the loop owns what to show.
   */
  onRetry?: (info: RetryInfo) => void;
  /**
   * Optional sink for wire-level records: the exact URL, headers and body sent,
   * the status line, and every raw SSE frame received. Separate from the loop's
   * records so the two can be told apart in one trace file.
   */
  trace?: TraceSink;
}

/**
 * Normalized stream events. This union is the contract every provider must
 * satisfy, including the fake one used in tests.
 */
export type TurnEvent =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; thinking: string }
  /**
   * The model the upstream actually answered with. A combo model (`high`) routes
   * to different upstreams per call, so the model in the request is not the model
   * that produced the tokens. Reporting it keeps a trace honest.
   */
  | { type: "model_info"; model: string }
  | { type: "tool_use_start"; index: number; id: string; name: string }
  | { type: "tool_use_delta"; index: number; partialJson: string }
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      /** 9router reports `"estimated": true` for some upstreams. Surface it, don't hide it. */
      estimated: boolean;
    }
  | { type: "stop"; reason: StopReason };

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "other";

export interface ProviderCapabilities {
  /**
   * The provider can answer a whole turn without streaming. Declaring it does not
   * make the loop use it: streaming stays the default because it is the only path
   * that shows tool arguments as they form. The caller opts in per loop
   * (`LoopOptions.turnMode = "complete"`).
   */
  completeTurn: boolean;
}

export interface ModelProvider {
  readonly id: string;
  /** Optional: absent means "streaming only". */
  readonly capabilities?: ProviderCapabilities;
  streamTurn(request: TurnRequest): AsyncIterable<TurnEvent>;
  /**
   * Non-streaming counterpart. Optional, and only called when the provider
   * declares `capabilities.completeTurn`. Must apply the same retry and error
   * policy as `streamTurn` so the loop can treat the two interchangeably.
   */
  completeTurn?(request: TurnRequest): Promise<TurnEvent[]>;
  /** Used by the context manager to decide when to compact. */
  countTokens(model: string, messages: TurnMessage[], tools: ToolSpec[]): Promise<number>;
}
