/**
 * Provider failures, classified.
 *
 * A gateway failure is not one thing. "429, wait 58s" is a different situation
 * from "400, your JSON is wrong" and from "the socket died". The loop can only
 * retry the first and the third, so the classification has to live in a type,
 * not in a string that someone parses.
 *
 * `core` owns this type for the same reason it owns `ModelProvider`: the retry
 * policy is part of the loop, and the loop cannot import 9router.
 */

/** Statuses that mean "try again later". Everything else is the caller's fault. */
const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUS.has(status) || status >= 500;
}

export interface ProviderErrorInit {
  /** Which provider produced it, e.g. `nine-router`. */
  provider: string;
  message: string;
  /** HTTP status when there was one. Absent for network failures. */
  status?: number;
  /** Overrides the status-based default. Needed for errors that arrive as 200. */
  retryable?: boolean;
  /** How long the server asked us to wait. */
  retryAfterMs?: number;
  /** Response body, kept for the trace only. Truncate at the call site. */
  body?: string;
  cause?: unknown;
}

export class ProviderError extends Error {
  readonly provider: string;
  readonly status: number | undefined;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;
  readonly body: string | undefined;

  constructor(init: ProviderErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "ProviderError";
    this.provider = init.provider;
    this.status = init.status;
    // No status means the request never got a reply (DNS, reset, timeout). That
    // is a blip worth retrying, unlike a deliberate 4xx.
    this.retryable =
      init.retryable ?? (init.status === undefined ? true : isRetryableStatus(init.status));
    this.retryAfterMs = init.retryAfterMs;
    this.body = init.body;
  }
}

/** Thrown when every retry was consumed. Keeps the last real cause attached. */
export class RetryExhaustedError extends Error {
  readonly attempts: number;
  readonly lastError: unknown;

  constructor(attempts: number, lastError: unknown) {
    const detail = lastError instanceof Error ? lastError.message : String(lastError);
    super(`gave up after ${attempts} attempts: ${detail}`, { cause: lastError });
    this.name = "RetryExhaustedError";
    this.attempts = attempts;
    this.lastError = lastError;
  }
}

/** `AbortError`, named the way Node and fetch name it. */
export function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** Turns an aborted signal into the error every caller already knows how to handle. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError();
}
