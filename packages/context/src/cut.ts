/**
 * Splitting a conversation into "keep" and "summarise".
 *
 * This file is the part of Phase 4 that can silently corrupt a run, so it is
 * pure and offline-testable: no provider, no network, no clock.
 *
 * The awkward fact it exists to handle:
 *
 *   `tool_use` and `tool_result` are a pair. The API rejects a `tool_result` that
 *   has no matching `tool_use` above it, and rejects a `tool_use` that never got
 *   an answer. So a cut point is not "any index" — it is an index where the
 *   conversation is *semantically* at rest: the user just spoke.
 *
 * The loop puts every assistant turn and its tool results into the list, so the
 * shape of a clean boundary is always:
 *
 *     [0] user   "fix the bug"            ← text, no blocks
 *     [1] assistant [tool_use]
 *     [2] user   [tool_result]
 *     [3] assistant [tool_use]            ← boundary (prev is a tool_result)
 *     [4] user   [tool_result]
 *     [5] assistant "done"
 *     [6] user   "now add a test"         ← boundary (user text)
 *
 * There are **two** safe boundaries, not one:
 *
 *   - a `user` message whose content is a string (the start of a real user
 *     request);
 *   - an `assistant` message directly after a `tool_result`. Cutting before it
 *     drops a whole tool round trip: the `tool_use` in [1] and its `result` in
 *     [2] go together, so nothing is orphaned and every `tool_use` left in the
 *     tail still has its `result` further down.
 *
 * The second rule is not decoration. Without it, a long single user turn — the
 * normal shape of a 6-tool-call agent run — has exactly one user-text message
 * and therefore *no* compactable point, so "compact before every provider call"
 * would silently never fire mid-turn. Measured: a 5-provider-call run reported
 * "no safe cut point" five times and compacted zero times.
 *
 * A tool_result user message is `role: "user"` too, which is exactly why role
 * alone is not enough to find a boundary.
 */

import type { TurnMessage } from "@ai-agent/core";

/** A message that begins a user request rather than answering a tool call. */
function isUserText(message: TurnMessage): boolean {
  return message.role === "user" && typeof message.content === "string";
}

/** A message that carries tool results back to the model. */
function isToolResultMessage(message: TurnMessage): boolean {
  return (
    message.role === "user" &&
    Array.isArray(message.content) &&
    message.content.some((block) => block.type === "tool_result")
  );
}

/**
 * Can the conversation be cut immediately before `index`?
 *
 * Both rules keep every `tool_use` and its `tool_result` on the same side.
 */
function isSafeBoundary(messages: TurnMessage[], index: number): boolean {
  const message = messages[index];
  if (message === undefined || index === 0) return false;
  if (isUserText(message)) return true;
  // An assistant turn starts a new request only if it is answering tool results.
  if (message.role === "assistant") {
    const previous = messages[index - 1];
    return previous !== undefined && isToolResultMessage(previous);
  }
  return false;
}

/**
 * Find the first safe cut point at or after `desired`.
 *
 * Returns `-1` when there is none — which is not an error, it is the honest
 * answer "this conversation cannot be compacted yet". The caller reports that
 * reason instead of guessing.
 */
export function findCutPoint(messages: TurnMessage[], desired: number): number {
  for (let i = Math.max(desired, 1); i < messages.length; i += 1) {
    if (isSafeBoundary(messages, i)) return i;
  }
  return -1;
}

/** Every safe cut point in the conversation, for diagnostics and tests. */
export function cutPoints(messages: TurnMessage[]): number[] {
  const points: number[] = [];
  for (let i = 1; i < messages.length; i += 1) {
    if (isSafeBoundary(messages, i)) points.push(i);
  }
  return points;
}

/**
 * A rough per-message cost, used only to choose *where* to cut.
 *
 * This is deliberately not the budget estimate (that one comes from the provider
 * and is in `token-budget.ts`). Here the question is relative: the first
 * messages are the ones worth summarising, so we need to know roughly how much
 * of the conversation each one occupies. Bytes/4 is the same naive rule the
 * provider falls back to, and being wrong by 30% changes the cut by one turn.
 */
export function messageWeight(message: TurnMessage): number {
  const text =
    typeof message.content === "string" ? message.content : JSON.stringify(message.content);
  return text.length;
}

/**
 * Choose the cut point that leaves `keepFraction` of the conversation intact.
 *
 * Why a fraction and not "keep N messages": N is a constant, but a single
 * `read_file` result can outweigh twenty chat turns. Keeping 40% of the weight
 * is a policy that scales with what the conversation actually contains.
 *
 * The weight split gives a *desired* index; the cut must then snap to a real
 * boundary. Forward first (it keeps more context, which is the safer error),
 * and backward only when there is no boundary ahead — summarising a little more
 * than asked is harmless, while returning an unsafe index is not.
 */
export function chooseCut(messages: TurnMessage[], keepFraction = 0.4): number {
  const total = messages.reduce((sum, message) => sum + messageWeight(message), 0);
  if (total === 0) return -1;

  let kept = 0;
  let desired = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === undefined) continue;
    kept += messageWeight(message);
    if (kept / total >= keepFraction) {
      desired = i;
      break;
    }
  }
  if (desired < 0) return -1;
  return snapToBoundary(messages, desired);
}

/**
 * The nearest safe boundary to `desired`, preferring the one after it.
 *
 * Returns `-1` when the conversation has no boundary at all — one user turn and
 * nothing else is the normal case, and it is reported rather than forced.
 */
export function snapToBoundary(messages: TurnMessage[], desired: number): number {
  const forward = findCutPoint(messages, desired);
  if (forward !== -1) return forward;
  for (let i = Math.min(desired, messages.length) - 1; i >= 1; i -= 1) {
    if (isSafeBoundary(messages, i)) return i;
  }
  return -1;
}
