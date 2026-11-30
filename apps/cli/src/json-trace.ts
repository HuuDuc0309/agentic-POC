/**
 * File-backed trace sink, and the grouper that turns a flat record stream into
 * something a human can read.
 *
 * The loop emits one record per event and the provider emits one per SSE frame.
 * That is the right granularity for *recording* (nothing is lost) and the wrong
 * granularity for *reading*: one turn becomes ~60 near-identical lines.
 *
 * So the file has two shapes of the same run:
 *
 *   turns[]   grouped per model call: request, response, streamed text, tools,
 *             and the assembled assistant message. This is what you read.
 *   raw[]     only written when TRACE_RAW=1: every frame and event in order.
 *             This is what you open when the grouped view hides the bug.
 *
 * Grouping happens here, at write time, not in the loop. The loop stays a dumb
 * emitter and this file owns presentation.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { TraceRecord, TraceSink } from "@ai-agent/core";

export interface JsonTraceOptions {
  /** Keep every SSE frame and every TurnEvent in a `raw` array. Off by default. */
  raw?: boolean;
}

const PASSIVE_KINDS = new Set(["run.start", "run.end", "run.limit"]);

interface ToolView {
  name: string;
  id: string;
  input: unknown;
  result?: { content: string; isError: boolean; durationMs?: number };
}

interface TurnView {
  turn: number;
  /** Which wire path this call used: `stream` or `complete`. */
  wire?: string;
  request?: {
    model?: unknown;
    system?: unknown;
    maxTokens?: unknown;
    /** What the model received, verbatim. */
    messages?: unknown;
    /** Tool names only; full schemas are in `meta` when needed. */
    tools?: unknown;
  };
  http?: {
    url?: unknown;
    method?: unknown;
    bodyBytes?: unknown;
    status?: unknown;
    statusText?: unknown;
    elapsedMs?: unknown;
    headers?: unknown;
    /** Waits the provider took before retrying, in ms. Empty when none. */
    retries?: Array<{ attempt: number; delayMs: number; status?: number; message?: string }>;
    /** `anthropic.message` or `openai.chat.completion` on the non-streaming path. */
    bodyShape?: unknown;
    /** Present when the request failed. */
    error?: string;
  };
  stream: {
    /** Concatenated text_delta, i.e. what the user saw appear. */
    text: string;
    /** Only present for models that emit thinking blocks. */
    thinking?: string;
    /** The upstream that answered, which a combo model does not name. */
    model?: string;
    usage?: { inputTokens: number; outputTokens: number; estimated: boolean };
    stopReason?: string;
    /** Number of raw SSE frames, even when the frames themselves are not kept. */
    frameCount: number;
    eventCount: number;
    toolCalls: Array<{ id: string; name: string; input: unknown }>;
  };
  tools: ToolView[];
  assistant?: unknown;
  /**
   * What the memory manager decided for this turn. Present only when a manager
   * is configured; absent means Phase 3 behaviour, not "compaction did nothing".
   */
  context?: {
    compacted: boolean;
    tokensBefore: number;
    tokensAfter: number;
    droppedMessages: number;
    tokenSource: string;
    reason: string;
  };
}

export class JsonFileTrace implements TraceSink {
  private readonly records: TraceRecord[] = [];
  private seq = 0;
  private readonly filePath: string;
  private readonly meta: Record<string, unknown>;
  private readonly options: JsonTraceOptions;

  constructor(
    filePath: string,
    meta: Record<string, unknown> = {},
    options: JsonTraceOptions = {},
  ) {
    this.filePath = resolve(filePath);
    this.meta = meta;
    this.options = options;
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
    const { turns, summary } = groupTurns(this.records);
    const payload: Record<string, unknown> = {
      meta: {
        ...this.meta,
        ...extra,
        finishedAt: new Date().toISOString(),
        records: this.records.length,
        groupedTurns: turns.length,
      },
      summary: { ...summary, ...extra },
      turns,
    };

    // Raw is opt-in: it is the reason the file was unreadable by default.
    if (this.options.raw === true) {
      payload.raw = this.records.filter((r) => !PASSIVE_KINDS.has(r.kind));
    } else {
      payload.raw = `omitted — set TRACE_RAW=1 to include all ${this.records.length} records`;
    }

    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  }
}

/**
 * Fold the flat record stream into one object per model call.
 *
 * A `request` record starts a new turn. Everything between it and the next
 * `request` belongs to that turn. Records are already in order, so this is a
 * single pass.
 */
export function groupTurns(records: TraceRecord[]): {
  turns: TurnView[];
  summary: Record<string, unknown>;
} {
  const turns: TurnView[] = [];
  let current: TurnView | null = null;
  let runStart: Record<string, unknown> | undefined;
  let runEnd: Record<string, unknown> | undefined;
  /**
   * A `context` record is written *before* the `request` it describes — the loop
   * has to decide what to send before it can record sending it. Buffered here so
   * the decision lands on the turn it belongs to instead of the previous one.
   */
  let pendingContext: TurnView["context"] | undefined;

  for (const record of records) {
    const data = record.data;

    if (record.kind === "run.start") {
      runStart = data;
      continue;
    }
    if (record.kind === "run.end" || record.kind === "run.limit") {
      runEnd = data;
      continue;
    }
    if (record.kind === "context") {
      // `context.compacted` carries the same numbers plus the outcome; the plain
      // `context` record is the one that says "checked, and here is why not".
      const report = (data.report ?? {}) as Record<string, unknown>;
      pendingContext = {
        compacted: report.compacted === true,
        tokensBefore: Number(report.tokensBefore ?? 0),
        tokensAfter: Number(report.tokensAfter ?? 0),
        droppedMessages: Number(report.droppedMessages ?? 0),
        tokenSource: String(report.tokenSource ?? "estimate"),
        reason: String(report.reason ?? ""),
      };
      continue;
    }
    if (record.kind === "request") {
      const request = (data.request ?? {}) as Record<string, unknown>;
      current = {
        turn: typeof data.turn === "number" ? data.turn : turns.length + 1,
        ...(typeof data.wire === "string" ? { wire: data.wire } : {}),
        request: {
          model: request.model,
          maxTokens: request.maxTokens,
          system: request.system,
          messages: request.messages,
          tools: Array.isArray(request.tools)
            ? (request.tools as Array<{ name?: unknown }>).map((t) => t.name)
            : undefined,
        },
        stream: { text: "", frameCount: 0, eventCount: 0, toolCalls: [] },
        tools: [],
        ...(pendingContext === undefined ? {} : { context: pendingContext }),
      };
      pendingContext = undefined;
      turns.push(current);
      continue;
    }
    if (current === null) continue; // records before the first request

    switch (record.kind) {
      case "http.request":
        current.http = {
          ...current.http,
          ...pick(data, ["url", "method", "bodyBytes", "headers"]),
        };
        break;
      case "http.response": {
        current.http = { ...current.http, ...pick(data, ["status", "statusText", "elapsedMs"]) };
        // A later success means the earlier failure was an intermediate attempt:
        // the wait belongs in `retries`, not in `error`, or a green run reads red.
        if (typeof data.status === "number" && data.status >= 200 && data.status < 300) {
          delete current.http.error;
        }
        break;
      }
      case "http.error":
        current.http = {
          ...current.http,
          ...pick(data, ["status", "elapsedMs"]),
          // The gateway puts the real reason in the body, not the status line.
          error: String(data.body ?? "").slice(0, 1000),
        };
        break;
      case "http.retry": {
        // A wait that happened, not a failure. Keeping it separate from `error`
        // is what lets a successful run still show that it hit the quota.
        const retries = current.http?.retries ?? [];
        retries.push({
          attempt: Number(data.attempt ?? 0),
          delayMs: Number(data.delayMs ?? 0),
          ...(typeof data.status === "number" ? { status: data.status } : {}),
          ...(typeof data.message === "string" ? { message: data.message } : {}),
        });
        current.http = { ...current.http, retries };
        break;
      }
      case "http.body":
        // The non-streaming path's answer shape. Useful right next to the wire,
        // since `complete` is how the OpenAI translation gets exercised.
        current.http = { ...current.http, bodyShape: data.shape };
        break;
      case "sse.frame":
        current.stream.frameCount += 1;
        break;
      case "event": {
        const event = (data.event ?? {}) as Record<string, unknown>;
        current.stream.eventCount += 1;
        applyEvent(current, event);
        break;
      }
      case "assistant": {
        const content = data.content;
        current.assistant = content;
        if (Array.isArray(content)) {
          current.stream.toolCalls = content
            .filter((b): b is Record<string, unknown> => isRecord(b) && b.type === "tool_use")
            .map((b) => ({ id: String(b.id ?? ""), name: String(b.name ?? ""), input: b.input }));
        }
        break;
      }
      case "tool.start":
        current.tools.push({
          name: String(data.name ?? ""),
          id: String(data.id ?? ""),
          input: data.input,
        });
        break;
      case "tool.end": {
        // Pair with the most recent unpaired tool of the same id.
        const id = String(data.id ?? "");
        const target = [...current.tools]
          .reverse()
          .find((t) => t.id === id && t.result === undefined);
        if (target !== undefined) {
          target.result = {
            content: String(data.content ?? ""),
            isError: data.isError === true,
            // How long the tool took. Phase 3 runs tools one at a time on purpose;
            // this number is the evidence a later phase would use to decide
            // whether concurrency is worth the risk.
            ...(typeof data.durationMs === "number" ? { durationMs: data.durationMs } : {}),
          };
        }
        break;
      }
      default:
        break;
    }
  }

  // Derive the summary from the turns, not only from run.end: a crashed run has
  // no run.end and the turns are then the only evidence.
  const summary: Record<string, unknown> = {
    turns: turns.length,
    toolCalls: turns.reduce((sum, t) => sum + t.tools.length, 0),
    failedToolCalls: turns.reduce(
      (sum, t) => sum + t.tools.filter((tool) => tool.result?.isError === true).length,
      0,
    ),
    // Zero is the honest answer for "did this run wait on the quota", so the key
    // is always present instead of appearing only on a bad day.
    retries: turns.reduce((sum, t) => sum + (t.http?.retries?.length ?? 0), 0),
    // Same reasoning: a run with memory configured that compacted zero times is
    // a fact worth reporting, and an absent key would read as "not measured".
    compactions: turns.filter((t) => t.context?.compacted === true).length,
    usage: runEnd?.usage ?? lastUsage(turns),
    stopReason: runEnd?.stopReason ?? turns.at(-1)?.stream.stopReason,
    text: runEnd?.text ?? turns.at(-1)?.stream.text,
  };
  if (runEnd?.wire !== undefined) summary.wire = runEnd.wire;
  if (runEnd?.model !== undefined && runEnd.model !== null) summary.answeredBy = runEnd.model;

  // A run that ended in a failed HTTP call has no stop reason and no text. Say so
  // in the summary, or the empty fields read like a parser bug.
  const failedHttp = turns.find((t) => t.http?.error !== undefined);
  if (failedHttp?.http?.error !== undefined) {
    summary.failed = true;
    summary.failure = {
      turn: failedHttp.turn,
      status: failedHttp.http.status,
      error: failedHttp.http.error,
    };
  } else if (runEnd === undefined) {
    summary.failed = true;
    summary.failure = "run ended without run.end (crashed or aborted)";
  } else {
    summary.failed = false;
  }
  if (runStart !== undefined) {
    summary.model = runStart.model;
    summary.prompt = runStart.userText;
    summary.system = runStart.system;
  }
  return { turns, summary };
}

function applyEvent(turn: TurnView, event: Record<string, unknown>): void {
  switch (event.type) {
    case "text_delta":
      turn.stream.text += String(event.text ?? "");
      return;
    case "thinking_delta":
      turn.stream.thinking = (turn.stream.thinking ?? "") + String(event.thinking ?? "");
      return;
    case "usage":
      turn.stream.usage = {
        inputTokens: Number(event.inputTokens ?? 0),
        outputTokens: Number(event.outputTokens ?? 0),
        estimated: event.estimated === true,
      };
      return;
    case "stop":
      turn.stream.stopReason = String(event.reason ?? "other");
      return;
    case "model_info":
      // The combo model is not the model that answered. Record the real one so a
      // trace does not attribute an upstream's output to `high`.
      turn.stream.model = String(event.model ?? "");
      return;
    default:
      // tool_use_delta fragments are not kept: the parsed input on `assistant`
      // is the same information without the JSON assembly noise.
      return;
  }
}

function lastUsage(turns: TurnView[]): unknown {
  for (let i = turns.length - 1; i >= 0; i--) {
    const usage = turns[i]?.stream.usage;
    if (usage !== undefined) return usage;
  }
  return undefined;
}

function pick(source: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (key in source) out[key] = source[key];
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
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
