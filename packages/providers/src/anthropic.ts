/**
 * Translate Anthropic Messages SSE frames into the provider-neutral `TurnEvent`s
 * defined in `@ai-agent/core`.
 *
 * Rules that matter (all observed on the real 9router gateway, see
 * `docs/phases/01-raw-loop.md#cái-đã-học`):
 *
 *   - `usage` only exists on the streaming path. `input_tokens` arrives on
 *     `message_start` (often as 0), the real numbers on `message_delta`.
 *   - `usage.estimated === true` means the upstream guessed. Passed through, never
 *     silently dropped: trace output must not claim accuracy it does not have.
 *   - Combo models emit `thinking` blocks nobody asked for. They become
 *     `thinking_delta` and the caller discards them.
 *   - Tool input arrives as many `input_json_delta` fragments. This layer forwards
 *     fragments untouched; assembling and parsing is the loop's job, because only
 *     the loop knows which block index it has open.
 */

import type { StopReason, TurnEvent } from "@ai-agent/core";
import { ProviderError } from "@ai-agent/core";

import type { SseFrame } from "./sse.js";

interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  estimated?: boolean;
}

function stopReasonOf(raw: unknown): StopReason {
  switch (raw) {
    case "end_turn":
    case "stop_sequence":
      return "end_turn";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    default:
      return "other";
  }
}

/** Extracts a `{"type":"error"}` frame into a thrown `ProviderError`. */
function errorOf(frame: SseFrame): Error | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame.data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (record.type !== "error") return null;
  const error = record.error as Record<string, unknown> | undefined;
  const message = typeof error?.message === "string" ? error.message : frame.data;
  // The HTTP status was 200 (the stream had already started), but an
  // `overloaded_error` is a blip worth retrying while `invalid_request_error`
  // is ours to fix. The error type is the only signal available here.
  const errorType = typeof error?.type === "string" ? error.type : "";
  return new ProviderError({
    provider: "nine-router",
    message: `provider error: ${message}`,
    retryable: errorType !== "invalid_request_error",
    body: frame.data,
  });
}

export async function* anthropicEvents(frames: AsyncIterable<SseFrame>): AsyncGenerator<TurnEvent> {
  let sawStop = false;
  let inputTokens = 0;

  for await (const frame of frames) {
    if (frame.event === "ping") continue;

    const failure = errorOf(frame);
    if (failure !== null) throw failure;
    if (frame.data === "") continue; // e.g. a bare `event: ping`

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(frame.data) as Record<string, unknown>;
    } catch {
      // A frame that is not JSON is not something we can act on. Ignoring one bad
      // frame is safer than killing a turn half-way through.
      continue;
    }

    const type = payload.type;

    if (type === "message_start") {
      const message = payload.message as Record<string, unknown> | undefined;
      const usage = message?.usage as WireUsage | undefined;
      inputTokens = usage?.input_tokens ?? 0;
      // A combo model (`high`) routes to a different upstream per call. Report
      // who actually answered, or the trace attributes tokens to the wrong model.
      if (typeof message?.model === "string") {
        yield { type: "model_info", model: message.model };
      }
      continue;
    }

    if (type === "content_block_start") {
      const block = payload.content_block as Record<string, unknown> | undefined;
      const index = typeof payload.index === "number" ? payload.index : 0;
      if (block?.type === "tool_use") {
        yield {
          type: "tool_use_start",
          index,
          id: String(block.id ?? ""),
          name: String(block.name ?? ""),
        };
      }
      continue;
    }

    if (type === "content_block_delta") {
      const index = typeof payload.index === "number" ? payload.index : 0;
      const delta = payload.delta as Record<string, unknown> | undefined;
      if (delta?.type === "text_delta" && typeof delta.text === "string") {
        yield { type: "text_delta", text: delta.text };
      } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
        yield { type: "thinking_delta", thinking: delta.thinking };
      } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
        yield { type: "tool_use_delta", index, partialJson: delta.partial_json };
      }
      continue;
    }

    if (type === "message_delta") {
      const usage = payload.usage as WireUsage | undefined;
      const delta = payload.delta as Record<string, unknown> | undefined;
      if (usage !== undefined) {
        yield {
          type: "usage",
          inputTokens: usage.input_tokens ?? inputTokens,
          outputTokens: usage.output_tokens ?? 0,
          estimated: usage.estimated === true,
        };
      }
      const reason = stopReasonOf(delta?.stop_reason);
      yield { type: "stop", reason };
      sawStop = true;
      continue;
    }

    if (type === "message_stop") {
      // Safety net: some upstreams omit `message_delta`. Never end a turn without
      // a stop event, or the loop would wait forever.
      if (!sawStop) yield { type: "stop", reason: "other" };
      sawStop = true;
    }
  }

  if (!sawStop) yield { type: "stop", reason: "other" };
}
