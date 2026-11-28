/**
 * HTTP details that 9router forces us to care about.
 *
 * Kept out of `nineRouter.ts` so they can be tested without a provider, and so
 * "what did the gateway say" has exactly one answer in the codebase.
 *
 * Three measured behaviours drive this file:
 *
 *   1. A quota error arrives as **HTTP 503 wrapping an upstream 429**, with
 *      `retry-after: 58` on the response and `(reset after 1m 44s)` appended to
 *      the body. The 503 is real; the 429 inside is the actual reason.
 *   2. `count_tokens` answers with an **SSE stream** despite `stream: false`.
 *      There is nothing to JSON.parse; the answer is in a frame.
 *   3. Models that route through Gemini come from the OpenAI-translated path,
 *      so a non-streaming body can be either shape (see `normalize.ts`).
 */

import { isRetryableStatus, ProviderError } from "@ai-agent/core";

/**
 * The wait the gateway asked for, in ms, from either signal it offers.
 *
 * `Retry-After` is seconds (or an HTTP date, which this gateway never sends).
 * The body's `(reset after 118h53m40s)` is the upstream's own wording and is the
 * only thing present when the header is missing. Header wins: it is the
 * gateway's answer to us, not the upstream's answer to the gateway.
 */
export function retryAfterMsOf(headers: Headers, body: string): number | undefined {
  const header = headers.get("retry-after");
  if (header !== null) {
    const seconds = Number(header.trim());
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  }
  return durationInBody(body);
}

/** `(reset after 1m 44s)` / `(reset after 148h1m44s)` → ms. */
export function durationInBody(body: string): number | undefined {
  const match = /reset after ([0-9hms ]+)/i.exec(body);
  const text = match?.[1];
  if (text === undefined) return undefined;

  const units: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000 };
  // `148h1m44s` and `1m 44s` are the same grammar with optional spaces.
  let ms = 0;
  let matched = false;
  for (const part of text.matchAll(/(\d+)\s*([hms])/gi)) {
    const amount = Number(part[1]);
    const unit = (part[2] ?? "").toLowerCase();
    const factor = units[unit];
    if (factor === undefined) continue;
    ms += amount * factor;
    matched = true;
  }
  return matched ? ms : undefined;
}

/** The HTTP status the *upstream* reported inside the gateway's error body. */
export function upstreamStatusOf(body: string): number | undefined {
  const match = /\[(\d{3})\]/.exec(body);
  return match === null ? undefined : Number(match[1]);
}

interface FailureInit {
  status: number;
  statusText: string;
  headers: Headers;
  body: string;
}

/**
 * Classify a non-2xx reply.
 *
 * Retryability comes from the status we were given *and* the one quoted inside
 * the body, because this gateway reports a quota exhaustion as 503 while the
 * upstream said 429. Both are retryable, but a 503 "model not found" is not —
 * that is a permanent 404 wearing a 503, and retrying it forever is how an
 * agent burns a quota resetting nothing.
 */
export function providerErrorOf({ status, statusText, headers, body }: FailureInit): ProviderError {
  const upstream = upstreamStatusOf(body);
  const retryable =
    !isPermanent(body) && (isRetryableStatus(status) || isRetryableForUpstream(upstream));
  const retryAfterMs = retryAfterMsOf(headers, body);

  return new ProviderError({
    provider: "nine-router",
    message: `9router ${status} ${statusText}${body ? ` — ${truncate(body, 400)}` : ""}`,
    status,
    retryable,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    body: truncate(body, 4000),
  });
}

function isRetryableForUpstream(status: number | undefined): boolean {
  return status === 429 || (status !== undefined && status >= 500);
}

/**
 * "not found", "invalid", "unauthorized" — retrying cannot help. Matched
 * loosely on purpose: the text comes from a third-party error envelope that has
 * no stable schema.
 */
function isPermanent(body: string): boolean {
  return /\b(not found|NOT_FOUND|invalid_request|unauthorized|authentication|forbidden|unsupported)\b/i.test(
    body,
  );
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

/**
 * Pull the token count out of a `count_tokens` reply, whatever shape it came in.
 *
 * Measured: the reply is `event: message_start` + `data: {"message":{"usage":
 * {"input_tokens":N}}}`, i.e. the same SSE frames a turn uses. A plain JSON
 * `{"input_tokens":N}` is also accepted, because the documented contract says
 * that and other deployments may honour it.
 */
export function parseTokenCount(raw: string): number | undefined {
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const count = inputTokensIn(line.slice(5).trim());
    if (count !== undefined) return count;
  }
  return inputTokensIn(raw.trim());
}

function inputTokensIn(text: string): number | undefined {
  if (text === "" || text.startsWith("<")) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  if (typeof record.input_tokens === "number") return record.input_tokens;
  const message = record.message;
  if (typeof message === "object" && message !== null) {
    const usage = (message as Record<string, unknown>).usage;
    if (typeof usage === "object" && usage !== null) {
      const tokens = (usage as Record<string, unknown>).input_tokens;
      if (typeof tokens === "number") return tokens;
    }
  }
  return undefined;
}
