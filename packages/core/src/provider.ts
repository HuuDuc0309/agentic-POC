/**
 * Provider contract.
 *
 * The whole point of this file is that `packages/core` never knows 9router
 * exists. Everything the loop needs is here; `packages/providers` implements it.
 *
 * `streamTurn` returns events rather than a promise because 9router's
 * non-streaming path loses `usage` and — for some upstreams — re-shapes
 * tool calls into OpenAI form. Streaming is the only path that preserves both.
 */

import type { TurnMessage } from "./messages.js";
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

export interface ModelProvider {
  readonly id: string;
  streamTurn(request: TurnRequest): AsyncIterable<TurnEvent>;
  /** Used by the context manager to decide when to compact. */
  countTokens(model: string, messages: TurnMessage[], tools: ToolSpec[]): Promise<number>;
}
