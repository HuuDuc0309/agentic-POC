/**
 * How many tokens is this request going to cost?
 *
 * Two answers exist and they are not equivalent:
 *
 *   remote   ask `/v1/messages/count_tokens`. Accurate for the exact payload.
 *            Costs one round trip, and on this gateway it answers with SSE.
 *   estimate `JSON.stringify(...).length / 4`. Free, instant, and **biased low**:
 *            measured on real runs the gap was a roughly constant ~2 000 tokens
 *            (turn 1: 1 243 estimated vs 3 286 real). The constant is the
 *            structural part of the request the naive rule cannot see, so the
 *            *absolute* number is wrong but the *delta* between two turns is
 *            usable.
 *
 * Phase 3's honest finding is why this file exists as its own unit: a budget
 * threshold is only meaningful if you know which number you compared against.
 * The caller gets both the number and its provenance, and the trace records it.
 */

import type { ToolSpec, TurnMessage } from "@ai-agent/core";

/**
 * The free estimate. Includes `system` and `tools` because both are part of the
 * request; leaving either out is how a budget silently under-counts by a fixed
 * amount and compaction fires a turn too late.
 */
export function estimateTokens(system: string, messages: TurnMessage[], tools: ToolSpec[]): number {
  const chars = system.length + JSON.stringify(messages).length + JSON.stringify(tools).length;
  return Math.ceil(chars / 4);
}

export interface MeasureOptions {
  /**
   * Ask the provider for a real number. When absent, the estimate is used and
   * `source` says so. Never falls back silently: a run that thinks it measured
   * but estimated is a run whose threshold cannot be trusted.
   */
  counter?: (messages: TurnMessage[], tools: ToolSpec[]) => Promise<number>;
}

export interface Measurement {
  tokens: number;
  source: "estimate" | "remote";
}

export async function measureTokens(
  system: string,
  messages: TurnMessage[],
  tools: ToolSpec[],
  options: MeasureOptions = {},
): Promise<Measurement> {
  const fallback = (): Measurement => ({
    tokens: estimateTokens(system, messages, tools),
    source: "estimate",
  });
  if (options.counter === undefined) return fallback();
  try {
    const tokens = await options.counter(messages, tools);
    // A provider that cannot count may answer 0. Zero would read as "empty
    // conversation" and disable compaction forever, so treat it as no answer.
    if (!Number.isFinite(tokens) || tokens <= 0) return fallback();
    return { tokens, source: "remote" };
  } catch {
    // Counting is an optimisation. A failed count must not fail the turn.
    return fallback();
  }
}
