/**
 * Event grammar: turning `TurnEvent`s into content blocks.
 *
 * This is the one place that knows how events become a message. It lives in
 * `core` because `TurnEvent` is defined here — a provider that answers in one
 * batch (see `ModelProvider.completeTurn`) assembles through the same function
 * the streaming loop uses, so the two wire paths cannot drift apart.
 *
 * Phase 1's loop grew this logic inline and paired tool blocks to their JSON
 * fragments *by position* (`docs/phase1-architecture.md`, phần 10.2). Pairing by
 * the index key instead is the fix for that: a provider that numbers blocks
 * out of order, or skips one, now still assembles correctly.
 */

import type { ContentBlock, ToolUseBlock } from "./messages.js";
import type { TurnEvent } from "./provider.js";

/** The half-assembled state of one assistant turn. */
export interface Draft {
  blocks: ContentBlock[];
  jsonByIndex: Map<number, string>;
}

export function newDraft(): Draft {
  return { blocks: [], jsonByIndex: new Map() };
}

/**
 * Fold one event into the draft.
 *
 * Consecutive same-type deltas merge into one block: a stream of `text_delta`s
 * is a single text block, not one block per chunk. A text delta after a tool
 * block opens a *new* text block, which is why the check is `last`, not `any`.
 */
export function applyEvent(draft: Draft, event: TurnEvent): void {
  switch (event.type) {
    case "text_delta": {
      const last = draft.blocks.at(-1);
      if (last?.type === "text") last.text += event.text;
      else draft.blocks.push({ type: "text", text: event.text });
      return;
    }
    case "thinking_delta": {
      const last = draft.blocks.at(-1);
      if (last?.type === "thinking") last.thinking += event.thinking;
      else draft.blocks.push({ type: "thinking", thinking: event.thinking });
      return;
    }
    case "tool_use_start": {
      draft.blocks.push({ type: "tool_use", id: event.id, name: event.name, input: {} });
      draft.jsonByIndex.set(event.index, "");
      return;
    }
    case "tool_use_delta": {
      draft.jsonByIndex.set(
        event.index,
        (draft.jsonByIndex.get(event.index) ?? "") + event.partialJson,
      );
      return;
    }
    case "model_info":
    case "usage":
    case "stop":
      // Not content: the caller records these separately.
      return;
  }
}

/**
 * Parse the accumulated JSON for every tool block, keyed by index.
 *
 * Empty input stays `{}` rather than becoming an error: a model that calls a
 * tool with no arguments is legal, and validation is the tool's job.
 * Unparseable input also becomes `{}` — a malformed fragment is a model bug the
 * next turn can see and correct, not a crash.
 */
export function finalizeToolInputs(draft: Draft): void {
  for (const block of draft.blocks) {
    if (block.type !== "tool_use") continue;
    const raw = fragmentFor(draft, block);
    if (raw.trim() === "") continue;
    try {
      block.input = JSON.parse(raw);
    } catch {
      block.input = {};
    }
  }
}

/**
 * The JSON text belonging to one tool block.
 *
 * Blocks and indices are matched by order of *first appearance*, so a provider
 * that emits index 2 before index 1 still gets the right fragment: the pairing
 * is between the two sequences the same events created, not against a number.
 */
function fragmentFor(draft: Draft, block: ToolUseBlock): string {
  const toolBlocks = draft.blocks.filter((b): b is ToolUseBlock => b.type === "tool_use");
  const position = toolBlocks.indexOf(block);
  const indices = [...draft.jsonByIndex.keys()];
  const index = indices[position];
  return index === undefined ? "" : (draft.jsonByIndex.get(index) ?? "");
}

/**
 * The stop reason the events declare, or `other` when none did. A stream that
 * ends without a `stop` event is a truncated answer, not a finished one.
 */
export function stopReasonOfEvents(events: Iterable<TurnEvent>): string {
  let reason = "other";
  for (const event of events) if (event.type === "stop") reason = event.reason;
  return reason;
}

/** Convenience for one-shot batch assembly: all events in, blocks out. */
export function blocksFromEvents(events: Iterable<TurnEvent>): ContentBlock[] {
  const draft = newDraft();
  for (const event of events) applyEvent(draft, event);
  finalizeToolInputs(draft);
  return draft.blocks;
}
