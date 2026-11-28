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

import { AgentLoop, type TurnMessage } from "@ai-agent/core";
import { NineRouterProvider } from "@ai-agent/providers";

import { JsonFileTrace } from "./json-trace.js";
import { readFileTool, writeFileTool } from "./tools.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const sandboxDir = resolve(repoRoot, "sandbox");
const sampleRepo = resolve(repoRoot, "fixtures/sample-repo");

const model = process.env.MODEL ?? "ag/claude-sonnet-4-6";
const baseUrl = process.env.NINE_ROUTER_BASE_URL;
const apiKey = process.env.NINE_ROUTER_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN;
const tracePath = process.env.TRACE_FILE;
/**
 * Trace paths resolve against the repo root, not the shell's cwd.
 *
 * A bare `TRACE_FILE=trace.json` used to land wherever the user happened to be
 * standing (`sandbox/` after `cd sandbox`), which is exactly how a written trace
 * looks lost. Anchoring to the repo root makes the location predictable; an
 * absolute path still wins, because `resolve` ignores the base in that case.
 */
const traceFile = tracePath === undefined ? undefined : resolve(repoRoot, tracePath);

const SYSTEM = [
  "You are a coding agent working inside a small sandbox repository.",
  "Use read_file to inspect a file before editing it. Use write_file to save changes.",
  "Paths are relative to the sandbox root. Never invent file contents.",
  "When the task is done, reply with a short summary and stop calling tools.",
].join("\n");

const isTestMode = process.env.AI_AGENT_TEST === "1";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const oneShot = args.join(" ").trim();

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
            phase: 1,
            model,
            baseUrl,
            sandboxDir,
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

  const provider = new NineRouterProvider({ baseUrl, apiKey });
  const loop = new AgentLoop({
    provider,
    tools: [readFileTool(), writeFileTool()],
    model,
    system: SYSTEM,
    maxTokens: 2048,
    ...(trace === undefined ? {} : { trace }),
    onEvent: (event) => {
      if (event.type === "text_delta") process.stdout.write(event.text);
      else if (event.type === "thinking_delta" && process.env.SHOW_THINKING === "1") {
        process.stdout.write(`\x1b[2m${event.thinking}\x1b[0m`);
      }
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
        const result = await runTurn(loop, line, history);
        history = result.messages;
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
  process.stdout.write(`\n${usageLine}\n`);
  return result;
}

/** Recreate `sandbox/` from the fixture on first run, like `pnpm sandbox:reset`. */
async function ensureSandbox(): Promise<void> {
  if (isTestMode) return;
  await rm(sandboxDir, { recursive: true, force: true });
  await mkdir(sandboxDir, { recursive: true });
  await cp(sampleRepo, sandboxDir, { recursive: true });
}

function describeInput(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const path = (input as Record<string, unknown>).path;
  return typeof path === "string" ? path : JSON.stringify(input).slice(0, 80);
}

function firstLine(text: string): string {
  const line = text.split("\n")[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

await main();
