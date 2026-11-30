#!/usr/bin/env node
/**
 * CLI entry point.
 *
 * Phase 1: a raw loop over SSE, two hardcoded tools, one-shot or REPL.
 *
 * Usage:
 *   pnpm agent "fix the bug in src/math.ts"
 *   pnpm agent                       # interactive REPL, /exit to quit
 *
 * `pnpm` itself may be unavailable on a fresh machine; `corepack pnpm agent ...`
 * works identically. See docs/phases/01-raw-loop.md.
 *
 * Deliberately thin: everything interesting is in `AgentLoop`. A CLI that grows
 * logic is a CLI that cannot be tested.
 */

import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { createCompactor } from "@ai-agent/context";
import { AgentLoop, ToolRegistry, type TurnMessage, type TurnMode } from "@ai-agent/core";
import { NineRouterProvider } from "@ai-agent/providers";
import { builtinTools } from "@ai-agent/tools";

import { JsonFileTrace } from "./json-trace.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const sandboxDir = resolve(repoRoot, "sandbox");
const sampleRepo = resolve(repoRoot, "fixtures/sample-repo");

const model = process.env.MODEL ?? "ag/claude-sonnet-4-6";
const baseUrl = process.env.NINE_ROUTER_BASE_URL;
const apiKey = process.env.NINE_ROUTER_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN;
const tracePath = process.env.TRACE_FILE;
/**
 * Which wire path to use. `stream` (default) prints as the model thinks;
 * `complete` asks for the whole turn at once, which is how the OpenAI-shaped
 * non-streaming reply gets exercised. Set TURN_MODE=complete, or pass
 * `--complete`.
 */
const turnMode: TurnMode = process.argv.includes("--complete")
  ? "complete"
  : process.env.TURN_MODE === "complete"
    ? "complete"
    : "stream";
/**
 * Seconds to wait between attempts when the gateway rate-limits. The gateway
 * sends `retry-after` and a body saying "(reset after 1m 44s)"; the provider
 * honours the shorter of that and this ceiling. Set RETRY_MAX_WAIT_S=0 to fail
 * fast instead of waiting.
 */
const retryMaxWaitMs = readSeconds(process.env.RETRY_MAX_WAIT_S, 300_000);
/** Total attempts, so a long quota wait is bounded. */
const retryAttempts = Number(process.env.RETRY_ATTEMPTS ?? 4);
/**
 * Trace paths resolve against the repo root, not the shell's cwd.
 *
 * A bare `TRACE_FILE=trace.json` used to land wherever the user happened to be
 * standing (`sandbox/` after `cd sandbox`), which is exactly how a written trace
 * looks lost. Anchoring to the repo root makes the location predictable; an
 * absolute path still wins, because `resolve` ignores the base in that case.
 */
const traceFile = tracePath === undefined ? undefined : resolve(repoRoot, tracePath);

/**
 * Token ceiling for one request. Compaction fires above it.
 *
 * 0 (or an unparseable value) disables compaction, which is the honest default:
 * Phase 3's behaviour is the baseline, and Phase 4 is opt-in so the difference
 * between the two can be measured with the same prompt.
 *
 * The number is a *budget you set*, not the model's limit: the sandbox
 * conversation never approaches the real context window, so compaction here is
 * about cost and latency, not about avoiding an API error.
 */
const contextMaxTokens = Number(process.env.CONTEXT_MAX_TOKENS ?? 0);
/** Fraction of conversation weight kept verbatim after a compaction. */
const contextKeepFraction = Number(process.env.CONTEXT_KEEP_FRACTION ?? 0.4);
/**
 * Use the gateway's exact token count instead of the local estimate. Off by
 * default: the loop asks before every provider call, so the exact counter adds
 * one HTTP round trip per call. See `createCompactor`.
 */
const contextRemoteCount = process.env.CONTEXT_REMOTE_COUNT === "1";

const SYSTEM = [
  "You are a coding agent working inside a small sandbox repository.",
  "Work in this order: list_files or search_files to find the code, read_file to inspect it,",
  "edit_file to change it, then shell_exec `node --test` to prove the change works.",
  "Prefer edit_file over write_file for existing files: write_file needs the whole new content",
  "and silently drops anything you leave out. Paths are relative to the sandbox root.",
  "Never invent file contents. When the tests pass, reply with a short summary and stop calling tools.",
].join("\n");

/**
 * Everything the agent may do, minus anything the caller excluded via `TOOL_EXCLUDE`.
 * The registry is built once so the model sees one list for the whole session and a
 * duplicate or a bad name fails at startup rather than mid-run.
 */
function agentTools(): ToolRegistry {
  const all = builtinTools();
  const excluded = new Set(
    (process.env.TOOL_EXCLUDE ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
  );
  const kept = excluded.size === 0 ? all : all.filter((tool) => !excluded.has(tool.name));
  return new ToolRegistry(kept);
}

const isTestMode = process.env.AI_AGENT_TEST === "1";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  // Flags are not part of the prompt. `args.join(" ")` used to send `--complete`
  // to the model as if the user had typed it.
  const oneShot = args
    .filter((arg) => !arg.startsWith("--"))
    .join(" ")
    .trim();

  if (baseUrl === undefined || apiKey === undefined) {
    console.error("Missing NINE_ROUTER_BASE_URL / NINE_ROUTER_KEY. Copy .env.example to .env.");
    process.exitCode = 1;
    return;
  }

  await ensureSandbox();

  // Off by default: a trace holds every message including full file contents, so
  // it is opt-in via TRACE_FILE to keep normal runs cheap and to avoid writing a
  // file nobody asked for.
  //
  // Say so on stderr. Silence here is how "where is my log file?" happens: the
  // feature is off, nothing complains, and the missing file looks like a bug.
  const trace =
    traceFile === undefined
      ? undefined
      : new JsonFileTrace(
          traceFile,
          {
            app: "ai-agent",
            phase: 3,
            model,
            baseUrl,
            sandboxDir,
            // Which wire path this run will use. `complete` is otherwise only
            // visible in the per-turn records, which are off by default.
            turnMode,
            retryAttempts,
            retryMaxWaitMs,
            prompt: oneShot === "" ? "(repl)" : oneShot,
          },
          // Every SSE frame and event, kept only on request. The grouped `turns`
          // view is the readable default; raw is for when it hides the bug.
          { raw: process.env.TRACE_RAW === "1" },
        );
  if (trace === undefined) {
    process.stderr.write("trace: off (set TRACE_FILE=trace.json in .env to enable)\n");
  } else {
    // Print the absolute path up front. A relative TRACE_FILE resolves against the
    // current directory, so the file may not be where the user is looking.
    process.stderr.write(`trace: on -> ${trace.path}\n`);
    if (process.env.TRACE_RAW === "1") process.stderr.write("trace: raw records included\n");
  }

  const registry = agentTools();
  // Say what the agent can do, every run, on stderr. Phase 3's whole claim is
  // "the toolset is a registry, not an array scattered across call sites" — that
  // claim is only checkable if the list is visible. stderr keeps it out of a
  // piped transcript; TOOL_EXCLUDE makes the difference immediately obvious.
  process.stderr.write(`tools: ${registry.size} (${registry.names().join(", ")})\n`);
  const provider = new NineRouterProvider({
    baseUrl,
    apiKey,
    retryAttempts,
    retryMaxDelayMs: retryMaxWaitMs,
  });

  // Memory is opt-in. `CONTEXT_MAX_TOKENS` is the only switch: with it unset the
  // loop gets no manager and Phase 3's behaviour is reproduced exactly.
  const context =
    Number.isFinite(contextMaxTokens) && contextMaxTokens > 0
      ? createCompactor(provider, {
          model,
          maxTokens: contextMaxTokens,
          keepFraction: Number.isFinite(contextKeepFraction) ? contextKeepFraction : 0.4,
          // The note is not the answer; it is a handover. A tight cap here is the
          // cheapest way to keep compaction from costing more than it saves.
          summaryMaxTokens: 512,
          remoteCount: contextRemoteCount,
        })
      : undefined;
  process.stderr.write(
    context === undefined
      ? "context: off (set CONTEXT_MAX_TOKENS=8000 to enable compaction)\n"
      : `context: compact above ${contextMaxTokens} tokens, keep ${contextKeepFraction}\n`,
  );

  const loop = new AgentLoop({
    provider,
    tools: registry,
    model,
    system: SYSTEM,
    maxTokens: 2048,
    turnMode,
    ...(context === undefined ? {} : { context }),
    ...(trace === undefined ? {} : { trace }),
    onCompact: (report) => {
      // On stderr: it is a runtime event, not part of the answer. The before/
      // after numbers are the only way to tell "compaction ran" from "compaction
      // was needed and did nothing".
      process.stderr.write(
        `\n\x1b[35mcompacted\x1b[0m — ${report.droppedMessages} messages, ` +
          `${report.tokensBefore} → ${report.tokensAfter} tokens (${report.tokenSource})\n`,
      );
    },
    onEvent: (event) => {
      if (event.type === "text_delta") process.stdout.write(event.text);
      else if (event.type === "thinking_delta" && process.env.SHOW_THINKING === "1") {
        process.stdout.write(`\x1b[2m${event.thinking}\x1b[0m`);
      }
    },
    onRetry: (info) => {
      // A silent multi-minute wait looks like a hang. Say what is happening —
      // including when we are waiting *less* than the server asked, because that
      // is the RETRY_MAX_WAIT_S ceiling and the reason the next try may 429 again.
      const seconds = formatSeconds(info.delayMs);
      const asked =
        info.retryAfterMs !== undefined && info.retryAfterMs > info.delayMs
          ? ` (server asked for ${formatSeconds(info.retryAfterMs)})`
          : "";
      process.stderr.write(
        `\n\x1b[33mrate limited\x1b[0m — ${describeRetryCause(info.error)}, ` +
          `retrying in ${seconds}${asked} (attempt ${info.attempt + 1}/${info.maxAttempts})\n`,
      );
    },
    onToolStart: (call) =>
      process.stdout.write(`\n\x1b[36m→ ${call.name}\x1b[0m ${describeInput(call.input)}\n`),
    onToolEnd: (_call, result) => {
      const mark = result.is_error === true ? "\x1b[31m✗\x1b[0m" : "\x1b[32m✓\x1b[0m";
      process.stdout.write(`${mark} ${firstLine(result.content)}\n`);
    },
  });

  if (oneShot !== "") {
    try {
      await runTurn(loop, oneShot);
    } catch (error) {
      reportFailure(error);
    } finally {
      // Written even when the turn throws: a failed run is exactly when the trace
      // matters most.
      await trace?.write({ mode: "one-shot" });
      if (trace !== undefined) process.stderr.write(`trace written: ${trace.path}\n`);
    }
    return;
  }

  process.stdout.write(
    `agent ready — model ${model}, sandbox ${sandboxDir}\nType /exit to quit.\n`,
  );
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });

  // Iterate lines instead of `rl.question`: with a piped or EOF-terminated stdin,
  // `question()` throws ERR_USE_AFTER_CLOSE and a buffered second line would be
  // dropped. `for await` ends cleanly on EOF, so `echo a\nb | pnpm agent` works and
  // an interactive terminal behaves the same way.
  let history: TurnMessage[] = [];
  process.stdout.write("\n> ");
  try {
    for await (const line of rl) {
      if (line.trim() === "/exit" || line.trim() === "/quit") break;
      if (line.trim() !== "") {
        try {
          const result = await runTurn(loop, line, history);
          history = result.messages;
        } catch (error) {
          // A failed turn must not end the session. `run` copies its history, so
          // the conversation is still exactly what it was before this line.
          reportFailure(error);
        }
      }
      process.stdout.write("\n> ");
    }
    process.stdout.write("\n");
  } finally {
    rl.close();
    await trace?.write({ mode: "repl", messageCount: history.length });
    if (trace !== undefined) process.stderr.write(`trace written: ${trace.path}\n`);
  }
}

async function runTurn(
  loop: AgentLoop,
  text: string,
  history: Parameters<AgentLoop["run"]>[0] = [],
): Promise<Awaited<ReturnType<AgentLoop["run"]>>> {
  const result = await loop.run(history, text, sandboxDir);
  const usage = result.usage;
  const usageLine =
    usage === null
      ? ""
      : `\n[${usage.inputTokens} in / ${usage.outputTokens} out${usage.estimated ? " (estimated)" : ""}]`;
  // A combo model is not the model in the request. Show who answered — the
  // number above is that upstream's, and attributing it to `high` would be a lie.
  const answered = result.model === null ? "" : ` via ${result.model}`;
  process.stdout.write(`\n${usageLine}${answered ? `\n${answered.trim()}` : ""}\n`);
  return result;
}

function readSeconds(value: string | undefined, fallbackMs: number): number {
  if (value === undefined || value.trim() === "") return fallbackMs;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : fallbackMs;
}

/** `1m 35s` reads better than `95s` when the gateway resets on a minute scale. */
function formatSeconds(ms: number): string {
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}m ${seconds.toString().padStart(2, "0")}s`;
}

/** One short line for the retry notice. Full detail stays in the trace. */
function describeRetryCause(error: unknown): string {
  if (error instanceof Error) {
    const status = /9router (\d{3})/.exec(error.message)?.[1];
    if (status !== undefined) return `HTTP ${status}`;
    return error.message.slice(0, 80);
  }
  return String(error).slice(0, 80);
}

/** Recreate `sandbox/` from the fixture on first run, like `pnpm sandbox:reset`. */
async function ensureSandbox(): Promise<void> {
  if (isTestMode) return;
  try {
    await rm(sandboxDir, { recursive: true, force: true });
  } catch (error) {
    // Windows holds a directory open while a shell is `cd`'d into it. Saying what
    // to do beats an EBUSY stack trace out of a tool that otherwise works.
    if (error instanceof Error && "code" in error && error.code === "EBUSY") {
      throw new Error(
        `cannot reset ${sandboxDir}: it is in use (a shell may be cd'd into it). ` +
          "Leave that directory and try again.",
      );
    }
    throw error;
  }
  await mkdir(sandboxDir, { recursive: true });
  await cp(sampleRepo, sandboxDir, { recursive: true });
}

/**
 * A failed run gets one line and a hint, not a stack. The full detail — every
 * attempt, every body — is already in the trace file when tracing is on.
 */
function reportFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`\n\x1b[31mrun failed\x1b[0m — ${firstLine(message)}\n`);
  if (error instanceof Error && error.name === "RetryExhaustedError") {
    process.stderr.write(
      "the gateway kept refusing after every attempt; raise RETRY_MAX_WAIT_S or RETRY_ATTEMPTS, " +
        "or pick a model with quota left (MODEL=high).\n",
    );
  }
  process.exitCode = 1;
}

function describeInput(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const record = input as Record<string, unknown>;
  // Name the argument that identifies the call: a path for the file tools, the
  // command for shell_exec. Printing the whole JSON would flood the transcript
  // with a write_file body.
  for (const key of ["path", "command", "pattern"]) {
    const value = record[key];
    if (typeof value === "string") {
      const rest = Object.keys(record)
        .filter((name) => name !== key)
        .map((name) => `${name}=${JSON.stringify(record[name])}`)
        .join(" ");
      return `${value}${rest === "" ? "" : ` ${rest}`.slice(0, 80)}`;
    }
  }
  return JSON.stringify(input).slice(0, 80);
}

function firstLine(text: string): string {
  const line = text.split("\n")[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

await main().catch((error: unknown) => reportFailure(error));
