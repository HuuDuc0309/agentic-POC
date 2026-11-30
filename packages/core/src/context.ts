/**
 * Context management contract.
 *
 * Phase 4's boundary, and it is the same shape as Phase 3's `Tool`:
 *
 *   core              defines what a context manager must answer
 *   @ai-agent/context implements it (thresholds, summarisation prompt, cut rules)
 *
 * `core` never learns how a conversation is summarised, and the package never
 * learns what a provider is. That is what lets `core` stay offline-testable and
 * lets Phase 7's MCP tools inherit the same loop untouched.
 *
 * Why this is an interface and not a callback that returns messages: the caller
 * must be told *why* nothing happened. "Did not compact" and "tried to compact
 * and the summary call failed" are different states, and a trace that cannot
 * tell them apart is how a silently growing context hides for weeks.
 */

import type { TurnMessage } from "./messages.js";
import type { ToolSpec } from "./tools.js";

export interface ContextInput {
  /** The model this request will be sent to — the summary call uses the same one. */
  model: string;
  /**
   * The system prompt. It is part of the request and therefore part of the token
   * count, and it is NOT part of `messages`. Leaving it out is the single most
   * common way a budget estimate under-counts by a fixed amount and compaction
   * fires too late — measured at roughly 2 000 tokens in this repo.
   */
  system: string;
  /** Current conversation, exactly as it would be sent. Never mutated. */
  messages: TurnMessage[];
  /** Published tool specs. They are part of the input token count. */
  tools: ToolSpec[];
  /** Cancels a summary call in flight. */
  signal?: AbortSignal;
}

export interface ContextReport {
  compacted: boolean;
  /** Estimated (or measured) tokens of the input, before any change. */
  tokensBefore: number;
  /** Same measure after the change. Equal to `tokensBefore` when nothing happened. */
  tokensAfter: number;
  /** Messages replaced by the summary. Zero when nothing happened. */
  droppedMessages: number;
  /** The summary text, kept for the trace; `null` when nothing happened. */
  summary: string | null;
  /** One line saying why. Always present, because silence is not an answer. */
  reason: string;
  /** Where the token number came from — an estimate or the real endpoint. */
  tokenSource: "estimate" | "remote";
}

export interface ContextManager {
  /**
   * Return the messages that should actually be sent for the next request.
   *
   * Must never throw for a *decision* reason (too small, no safe cut point): those
   * become a report with `compacted: false`. Throwing is reserved for the caller's
   * bug, not for the conversation's shape.
   */
  prepare(input: ContextInput): Promise<ContextResult>;
}

export interface ContextResult {
  messages: TurnMessage[];
  report: ContextReport;
}
