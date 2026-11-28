/**
 * Retry with a ceiling.
 *
 * Two rules make this worth having instead of a bare `for` loop:
 *
 *   1. Only errors the provider marked retryable are retried. A 400 is a bug in
 *      what we sent; repeating it just wastes a round trip and hides the bug.
 *   2. When the server said *how long* to wait (`Retry-After`, or the gateway's
 *      `reset after 58s` body), that wins over our backoff. The gateway's quota
 *      reset is not a guess we can improve on.
 *
 * `sleep` is injectable so tests do not spend real time proving timing.
 */

import { abortError, ProviderError, RetryExhaustedError, throwIfAborted } from "./errors.js";

export interface RetryInfo {
  /** 1-based: the attempt that just failed. */
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  error: unknown;
  retryAfterMs?: number;
}

export interface RetryOptions {
  /** Total attempts, including the first. */
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Randomise the delay within +/-50% so parallel clients do not synchronise. */
  jitter?: boolean;
  signal?: AbortSignal;
  /** Called once per retry, after the delay is decided and before it is slept. */
  onRetry?: (info: RetryInfo) => void;
  /** Test seam. Defaults to a real timer that respects `signal`. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Only classified provider errors are retried. Anything else is a real bug. */
export function isRetryable(error: unknown): boolean {
  return error instanceof ProviderError && error.retryable;
}

export function delayFor(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  error: unknown,
  jitter = false,
  random: () => number = Math.random,
): number {
  const requested = error instanceof ProviderError ? error.retryAfterMs : undefined;
  // A server-requested wait is honoured exactly, then capped. Jitter exists to
  // desynchronise our own backoff, not to second-guess the server: under-waiting
  // by 20% against a quota reset just buys another 429.
  if (requested !== undefined) return Math.min(requested, maxDelayMs);

  const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
  if (!jitter) return backoff;
  const spread = backoff * 0.5;
  return Math.max(0, Math.round(backoff - spread + random() * spread * 2));
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.attempts ?? 4);
  const baseDelayMs = options.baseDelayMs ?? 1000;
  const maxDelayMs = options.maxDelayMs ?? 30_000;
  const sleep = options.sleep ?? sleepFor;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(options.signal);
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === maxAttempts) break;

      const delayMs = delayFor(attempt, baseDelayMs, maxDelayMs, error, options.jitter === true);
      const retryAfterMs = error instanceof ProviderError ? error.retryAfterMs : undefined;
      options.onRetry?.({
        attempt,
        maxAttempts,
        delayMs,
        error,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      });
      await sleep(delayMs, options.signal);
    }
  }

  if (isRetryable(lastError)) throw new RetryExhaustedError(maxAttempts, lastError);
  throw lastError;
}

/** Default sleep: cancellable, because a user pressing Ctrl-C should not wait. */
function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort(): void {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
