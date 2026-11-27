/**
 * File-backed trace sink.
 *
 * Writes one JSON array of records at the end of the run rather than appending
 * line by line. Two reasons:
 *
 *   - A crash mid-run still leaves a valid file *if* the caller flushes in a
 *     `finally`. Appending NDJSON would be crash-safer but far less readable for
 *     a learning project.
 *   - Records are small; a whole agent turn is a few hundred KB even with every
 *     event. Holding them in memory is fine and keeps the output pretty-printed.
 *
 * `record()` is synchronous so callers never have to await tracing. Disk work
 * happens once, in `write()`.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { TraceRecord, TraceSink } from "@ai-agent/core";

export class JsonFileTrace implements TraceSink {
  private readonly records: TraceRecord[] = [];
  private seq = 0;
  private readonly filePath: string;
  private readonly meta: Record<string, unknown>;

  constructor(filePath: string, meta: Record<string, unknown> = {}) {
    this.filePath = resolve(filePath);
    this.meta = meta;
  }

  get path(): string {
    return this.filePath;
  }

  get length(): number {
    return this.records.length;
  }

  record(kind: string, data: Record<string, unknown>): void {
    this.seq += 1;
    this.records.push({
      seq: this.seq,
      at: new Date().toISOString(),
      kind,
      // sanitize returns an object here because `data` is an object; the cast keeps
      // the call site honest without loosening sanitize's contract for arrays.
      data: sanitize(data) as Record<string, unknown>,
    });
  }

  /** Write the whole trace. Call in a `finally` so failures still leave a file. */
  async write(extra: Record<string, unknown> = {}): Promise<void> {
    const payload = {
      meta: {
        ...this.meta,
        ...extra,
        finishedAt: new Date().toISOString(),
        records: this.records.length,
      },
      records: this.records,
    };
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  }
}

/**
 * Make a value safe to `JSON.stringify`: no functions, no AbortSignal, no
 * circular references. Errors and BigInts are turned into readable strings
 * rather than throwing at write time — a trace that crashes while saving is
 * worse than a trace with one stringified field.
 */
function sanitize(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "bigint") return `${value.toString()}n`;
    return value;
  }
  if (seen.has(value as object)) return "[circular]";
  seen.add(value as object);

  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (value instanceof AbortSignal) {
    return { aborted: value.aborted };
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "function") continue;
    out[key] = sanitize(item, seen);
  }
  return out;
}
