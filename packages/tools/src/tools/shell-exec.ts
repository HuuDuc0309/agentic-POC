/**
 * `shell_exec` — let the agent verify its own work.
 *
 * Everything else in the toolset is self-contained; this one starts a process the
 * agent chose. That is the tool that turns "I edited the file" into "the tests
 * pass", which is the difference between an agent that sounds finished and one
 * that is. The seeded bug is only *provably* fixed after `node --test` returns 0.
 *
 * Three decisions, each of them a Phase-5 precursor:
 *
 *   - **Allowlist, not a free shell.** Phase 5 replaces this with a permission
 *     prompt; until then only a few commands run. A denial is a tool error, so the
 *     model is told it may not do that rather than the turn dying.
 *   - **A timeout, always.** An agent that runs `node --watch` hangs forever and
 *     the whole session with it. The process tree is killed and the result says so.
 *   - **Exit code is in the text.** The model cannot see the process's status, so
 *     `exit code 1` must be part of the tool_result or a failing build reads like
 *     a success with empty output.
 */

import { spawn } from "node:child_process";

import { defineTool } from "@ai-agent/core";
import { z } from "zod";

/** First token -> allowed second-token prefixes. `null` means any arguments. */
const ALLOWED: Record<string, string[][] | null> = {
  node: [["--test"], ["-v"], ["--version"]],
  npm: [["test"], ["run"], ["-v"]],
  pnpm: [["test"], ["run"]],
  npx: [["vitest"], ["tsc"]],
  git: [["status"], ["diff"], ["log"], ["show"]],
  ls: null,
  dir: null,
  type: null,
  echo: null,
};

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 120_000;
/** Survives the per-tool output cap long enough to show the failing tests. */
const MAX_STREAM_BYTES = 200_000;

export const shellExecTool = (options: { timeoutMs?: number } = {}) =>
  defineTool({
    name: "shell_exec",
    description:
      "Run an allowed command inside the sandbox and return its output with `exit code N`. " +
      "Use it to verify work, e.g. `node --test`. Allowed: node --test, node --version, " +
      "npm test / npm run <script>, pnpm test, npx vitest, npx tsc, git status/diff/log/show, " +
      "ls, dir. Anything else is refused.",
    args: z
      .object({
        command: z
          .string()
          .min(1)
          .describe('Full command line, e.g. "node --test" or "node --test test/math.test.ts"'),
        timeout_s: z
          .number()
          .int()
          .min(1)
          .max(MAX_TIMEOUT_MS / 1000)
          .optional()
          .describe(`Seconds before the command is killed (default ${DEFAULT_TIMEOUT_MS / 1000})`),
      })
      .strict(),
    async execute(args, ctx) {
      const refusal = checkAllowed(args.command);
      if (refusal !== null) return { content: refusal, isError: true };

      const timeoutMs = Math.min(
        (args.timeout_s ?? DEFAULT_TIMEOUT_MS / 1000) * 1000,
        Math.max(options.timeoutMs ?? MAX_TIMEOUT_MS, 1000),
      );
      return run(args.command, ctx.cwd, timeoutMs, ctx.signal);
    },
  });

/** `null` when allowed, otherwise the message the model gets back. */
export function checkAllowed(command: string): string | null {
  const argv = tokenize(command);
  if (argv.length === 0) return "empty command";
  const [first, ...rest] = argv as [string, ...string[]];
  const key = first.toLowerCase();
  if (!(key in ALLOWED)) {
    return (
      `refusing to run "${first}": only ${Object.keys(ALLOWED).join(", ")} are allowed. ` +
      "Use the file tools for reading and editing."
    );
  }
  const prefixes = ALLOWED[key];
  // `undefined` here means the name was never in the allowlist (noUncheckedIndexedAccess).
  if (prefixes === null) return null;
  if (prefixes === undefined) {
    return `refusing to run "${first}": only ${Object.keys(ALLOWED).join(", ")} are allowed.`;
  }
  const ok = prefixes.some((prefix) => prefix.every((token, i) => rest[i] === token));
  if (ok) return null;
  const allowedForms = prefixes.map((prefix) => [first, ...prefix].join(" ")).join(", ");
  return `refusing "${command}": allowed forms are ${allowedForms}`;
}

/** Split on whitespace, honouring double quotes. No expansions, no globbing. */
export function tokenize(command: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let hasToken = false;
  for (const char of command.trim()) {
    if (char === '"') {
      quoted = !quoted;
      hasToken = true;
      continue;
    }
    if (/\s/.test(char) && !quoted) {
      if (hasToken) out.push(current);
      current = "";
      hasToken = false;
      continue;
    }
    current += char;
    hasToken = true;
  }
  if (hasToken) out.push(current);
  return out;
}

function run(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<{ content: string; isError?: boolean }> {
  return new Promise((resolve) => {
    const argv = tokenize(command);
    const [file, ...args] = argv as [string, ...string[]];
    let stdout = "";
    let stderr = "";
    let settled = false;

    if (signal.aborted) {
      resolve({ content: "cancelled before it started\nexit code none", isError: true });
      return;
    }

    // `shell: false` on purpose: the allowlist above is the security boundary, and
    // a shell would re-interpret whatever the model wrote.
    const child = spawn(file, args, {
      cwd,
      shell: false,
      windowsHide: true,
    });

    const finish = (note: string, code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      const parts = [];
      if (stdout.trim() !== "") parts.push(stdout.trimEnd());
      if (stderr.trim() !== "") parts.push(`stderr:\n${stderr.trimEnd()}`);
      const body = parts.length === 0 ? "(no output)" : parts.join("\n");
      resolve({
        content: `${body}\n${note}`,
        ...(code === 0 ? {} : { isError: true }),
      });
    };

    const kill = (note: string): void => {
      child.kill();
      // On Windows a killed `node --test` can leave children; nothing here needs
      // them, and the exit code is already meaningless, so settle immediately.
      finish(note, null);
    };

    const timer = setTimeout(
      () => kill(`timed out after ${Math.round(timeoutMs / 1000)}s, killed`),
      timeoutMs,
    );
    const onAbort = () => kill("cancelled before it finished");
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length < MAX_STREAM_BYTES) stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < MAX_STREAM_BYTES) stderr += chunk;
    });
    child.on("error", (error) => {
      settled = true;
      clearTimeout(timer);
      resolve({ content: `cannot run "${command}": ${error.message}`, isError: true });
    });
    child.on("close", (code) => finish(`exit code ${code ?? "none"}`, code));
  });
}
