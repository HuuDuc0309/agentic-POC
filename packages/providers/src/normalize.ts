/**
 * Normalize a non-streaming 9router reply into `TurnEvent`s.
 *
 * 9router translates between four protocols, and on `/v1/messages` with
 * `stream: false` + tools it does not always answer in the protocol it was
 * asked in. Measured on 2026-11-28:
 *
 *   model                  shape returned
 *   high (combo)           Anthropic `{"type":"message"}` — correct
 *   ag/gemini-3.8-flash    OpenAI `chat.completion` — translated
 *
 * Both are accepted here and produce the same events, so the loop never learns
 * which one arrived. This is the Phase 1 fixture `NON_STREAM_OPENAI_SHAPE` with
 * an adapter behind it.
 *
 * A third shape exists in practice: `count_tokens` on this gateway answers with
 * an SSE stream even though the request says otherwise. That is not a turn, so
 * it is rejected here rather than half-parsed.
 */

import type { StopReason, TurnEvent } from "@ai-agent/core";

import { ProviderError } from "@ai-agent/core";

interface AnthropicMessage {
  type: "message";
  model?: string;
  content?: unknown;
  stop_reason?: unknown;
  usage?: { input_tokens?: unknown; output_tokens?: unknown; estimated?: unknown };
}

interface OpenAiCompletion {
  object: "chat.completion";
  model?: string;
  choices?: Array<{
    message?: {
      content?: unknown;
      reasoning_content?: unknown;
      tool_calls?: unknown;
    };
    finish_reason?: unknown;
  }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stopReasonFromAnthropic(raw: unknown): StopReason {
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

function stopReasonFromOpenAi(raw: unknown): StopReason {
  switch (raw) {
    case "stop":
      return "end_turn";
    case "tool_calls":
    case "function_call":
      return "tool_use";
    case "length":
      return "max_tokens";
    default:
      return "other";
  }
}

/**
 * Where the OpenAI shape puts a tool call, 9router may nest one level deeper:
 * `{"type":"function","function":{"name":…,"arguments":…}}` or the flat
 * `{"name":…,"arguments":…}`. Both are read; a call with no name is dropped
 * rather than turned into a tool the loop will fail to find.
 */
interface ParsedToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

function parseToolCall(raw: unknown, index: number): ParsedToolCall | null {
  if (!isRecord(raw)) return null;
  const fn = isRecord(raw.function) ? raw.function : raw;
  const name = typeof fn.name === "string" ? fn.name : "";
  if (name === "") return null;
  // `arguments` is a JSON *string* in the OpenAI shape, but accept an object too.
  let args = "";
  if (typeof fn.arguments === "string") args = fn.arguments;
  else if (isRecord(fn.arguments)) args = JSON.stringify(fn.arguments);
  // Some gateways omit the id entirely. The loop needs one to pair tool_use with
  // tool_result, so invent a stable one rather than failing the whole turn.
  const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : `call_${index}`;
  return { id, name, argumentsJson: args };
}

function anthropicEvents(message: AnthropicMessage): TurnEvent[] {
  const events: TurnEvent[] = [];
  if (typeof message.model === "string") events.push({ type: "model_info", model: message.model });

  const blocks = Array.isArray(message.content) ? message.content : [];
  let toolIndex = 0;
  for (const raw of blocks) {
    if (!isRecord(raw)) continue;
    if (raw.type === "text" && typeof raw.text === "string") {
      events.push({ type: "text_delta", text: raw.text });
    } else if (raw.type === "thinking" && typeof raw.thinking === "string") {
      events.push({ type: "thinking_delta", thinking: raw.thinking });
    } else if (raw.type === "tool_use") {
      const name = typeof raw.name === "string" ? raw.name : "";
      if (name === "") continue;
      const index = toolIndex++;
      events.push({
        type: "tool_use_start",
        index,
        id: typeof raw.id === "string" ? raw.id : `call_${index}`,
        name,
      });
      // Already-parsed input, re-emitted as the fragment the loop expects.
      if (isRecord(raw.input) && Object.keys(raw.input).length > 0) {
        events.push({ type: "tool_use_delta", index, partialJson: JSON.stringify(raw.input) });
      }
    }
  }

  const usage = message.usage;
  if (usage !== undefined) {
    events.push({
      type: "usage",
      inputTokens: numberOr(usage.input_tokens, 0),
      outputTokens: numberOr(usage.output_tokens, 0),
      // 9router sets this when the upstream guessed. Absent means "as reported".
      estimated: usage.estimated === true,
    });
  }
  events.push({ type: "stop", reason: stopReasonFromAnthropic(message.stop_reason) });
  return events;
}

function openAiEvents(completion: OpenAiCompletion): TurnEvent[] {
  const events: TurnEvent[] = [];
  if (typeof completion.model === "string") {
    events.push({ type: "model_info", model: completion.model });
  }

  const choice = Array.isArray(completion.choices) ? completion.choices[0] : undefined;
  const message = choice?.message ?? {};

  // The OpenAI shape has one reasoning blob, not a stream of thinking deltas.
  if (typeof message.reasoning_content === "string" && message.reasoning_content !== "") {
    events.push({ type: "thinking_delta", thinking: message.reasoning_content });
  }
  if (typeof message.content === "string" && message.content !== "") {
    events.push({ type: "text_delta", text: message.content });
  }

  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const calls = rawCalls
    .map((call, index) => parseToolCall(call, index))
    .filter((call): call is ParsedToolCall => call !== null);
  calls.forEach((call, index) => {
    events.push({ type: "tool_use_start", index, id: call.id, name: call.name });
    if (call.argumentsJson !== "") {
      events.push({ type: "tool_use_delta", index, partialJson: call.argumentsJson });
    }
  });

  // `usage: {}` is what this gateway returns on the translated path: it is
  // present but empty, which is not the same as "estimated". Report zeros and
  // let the trace show them for what they are.
  const usage = completion.usage;
  events.push({
    type: "usage",
    inputTokens: numberOr(usage?.prompt_tokens, 0),
    outputTokens: numberOr(usage?.completion_tokens, 0),
    estimated: false,
  });
  events.push({ type: "stop", reason: stopReasonFromOpenAi(choice?.finish_reason) });
  return events;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Raised when the body is neither shape. Carries the first bytes for the trace. */
export class UnsupportedResponseShape extends ProviderError {
  constructor(preview: string, contentType: string | null) {
    super({
      provider: "nine-router",
      message: `9router returned an unrecognised non-streaming body (${contentType ?? "no content-type"}): ${preview}`,
      // A shape we cannot read is a provider bug, not a transient one.
      retryable: false,
      body: preview,
    });
    this.name = "UnsupportedResponseShape";
  }
}

/**
 * `contentType` is a hint, not the decision. This gateway has been seen sending
 * `application/json` while the body was an SSE stream, so the body is what
 * decides and the content type only appears in the error.
 */
export function normalizeCompletion(payload: unknown, contentType: string | null): TurnEvent[] {
  if (isRecord(payload)) {
    if (payload.type === "message" && payload.role === "assistant") {
      return anthropicEvents(payload as unknown as AnthropicMessage);
    }
    if (payload.object === "chat.completion" || Array.isArray(payload.choices)) {
      return openAiEvents(payload as unknown as OpenAiCompletion);
    }
  }
  const preview =
    typeof payload === "string" ? payload.slice(0, 200) : JSON.stringify(payload).slice(0, 200);
  throw new UnsupportedResponseShape(preview, contentType);
}
