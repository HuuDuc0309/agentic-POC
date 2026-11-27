/**
 * Trace sink — a place to report what happened, without knowing where it goes.
 *
 * This is only an interface. The disk writer lives in `apps/cli` because writing
 * files is an application concern, not a core concern. Keeping it this way means
 * `core` still has no knowledge of the environment it runs in.
 *
 * Every entry is a flat record: `kind` says what it is, `data` carries the detail.
 * A reader can filter by kind without understanding the producer.
 */

export interface TraceRecord {
  /** Monotonic counter, so ordering survives identical timestamps. */
  seq: number;
  /** ISO-8601 wall clock. */
  at: string;
  /** What happened. See docs/phase1-trace-json.md for the full list. */
  kind: string;
  /** Kind-specific detail. Must be JSON-serialisable. */
  data: Record<string, unknown>;
}

export interface TraceSink {
  record(kind: string, data: Record<string, unknown>): void;
}
