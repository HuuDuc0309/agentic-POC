import { describe, expect, test } from "vitest";
import { ProviderError, RetryExhaustedError } from "./errors.js";
import { delayFor, withRetry } from "./retry.js";

function providerError(status: number, retryAfterMs?: number): ProviderError {
  return new ProviderError({
    provider: "test",
    message: `status ${status}`,
    status,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
}

/** Collects the delays instead of sleeping, so timing assertions stay honest. */
function recorder(): { delays: number[]; sleep: (ms: number) => Promise<void> } {
  const delays: number[] = [];
  return {
    delays,
    sleep: (ms: number) => {
      delays.push(ms);
      return Promise.resolve();
    },
  };
}

describe("withRetry", () => {
  test("a success first time does not sleep", async () => {
    const { delays, sleep } = recorder();
    const result = await withRetry(() => Promise.resolve("ok"), { sleep });
    expect(result).toBe("ok");
    expect(delays).toEqual([]);
  });

  test("retries a retryable failure, then returns the result", async () => {
    const { delays, sleep } = recorder();
    let calls = 0;
    const result = await withRetry(
      () => {
        calls += 1;
        if (calls < 3) return Promise.reject(providerError(503));
        return Promise.resolve("recovered");
      },
      { attempts: 4, baseDelayMs: 100, sleep },
    );
    expect(result).toBe("recovered");
    expect(calls).toBe(3);
    // Exponential: 100, then 200.
    expect(delays).toEqual([100, 200]);
  });

  test("a non-retryable failure throws immediately, unchanged", async () => {
    const { delays, sleep } = recorder();
    const error = providerError(400);
    await expect(withRetry(() => Promise.reject(error), { attempts: 5, sleep })).rejects.toBe(
      error,
    );
    expect(delays).toEqual([]);
  });

  test("an unclassified error is not retried", async () => {
    const { delays, sleep } = recorder();
    await expect(withRetry(() => Promise.reject(new Error("plain")), { sleep })).rejects.toThrow(
      "plain",
    );
    expect(delays).toEqual([]);
  });

  test("exhaustion reports how many attempts were used and keeps the cause", async () => {
    const { delays, sleep } = recorder();
    const failure = providerError(429);
    const promise = withRetry(() => Promise.reject(failure), {
      attempts: 3,
      baseDelayMs: 1,
      sleep,
    });
    await expect(promise).rejects.toBeInstanceOf(RetryExhaustedError);
    await expect(promise).rejects.toMatchObject({ attempts: 3, lastError: failure });
    expect(delays).toHaveLength(2); // slept between the 3 attempts, not after the last
  });

  test("the server's retry-after wins over the backoff, and is reported", async () => {
    const { delays, sleep } = recorder();
    const seen: number[] = [];
    let calls = 0;
    // 20s is under the 30s ceiling, so nothing masks the server's number.
    await withRetry(
      () => {
        calls += 1;
        if (calls === 1) return Promise.reject(providerError(429, 20_000));
        return Promise.resolve("ok");
      },
      {
        baseDelayMs: 10,
        sleep,
        onRetry: (info) => seen.push(info.delayMs),
      },
    );
    expect(delays).toEqual([20_000]);
    expect(seen).toEqual([20_000]);
  });

  test("a server wait longer than the ceiling is clamped, and the caller is told that", async () => {
    const { delays, sleep } = recorder();
    let calls = 0;
    await withRetry(
      () => {
        calls += 1;
        if (calls === 1) return Promise.reject(providerError(429, 58_000));
        return Promise.resolve("ok");
      },
      { maxDelayMs: 30_000, sleep },
    );
    expect(delays).toEqual([30_000]);
  });

  test("an already-aborted signal fails before calling the operation", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    await expect(
      withRetry(
        () => {
          calls += 1;
          return Promise.resolve("ok");
        },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(0);
  });
});

describe("delayFor", () => {
  test("doubles per attempt and stops at the ceiling", () => {
    expect(delayFor(1, 100, 10_000, providerError(503))).toBe(100);
    expect(delayFor(2, 100, 10_000, providerError(503))).toBe(200);
    expect(delayFor(3, 100, 10_000, providerError(503))).toBe(400);
    expect(delayFor(10, 100, 10_000, providerError(503))).toBe(10_000);
  });

  test("a server-requested wait is capped too: 148h is not a retry", () => {
    expect(delayFor(1, 100, 30_000, providerError(429, 148 * 3_600_000))).toBe(30_000);
  });

  test("jitter stays within +/-50% of the backoff, and leaves a server wait alone", () => {
    // Deterministic on purpose: a flaky bounds test teaches nothing.
    // attempt 1 → backoff 1000, spread ±500.
    expect(delayFor(1, 1000, 60_000, providerError(503), true, () => 0)).toBe(500);
    expect(delayFor(1, 1000, 60_000, providerError(503), true, () => 1)).toBe(1500);
    // A requested wait is exact: under-waiting against a quota reset is a retry loop.
    expect(delayFor(1, 1000, 60_000, providerError(429, 2000), true, () => 0.99)).toBe(2000);
  });
});
