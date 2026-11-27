/**
 * Read and write a file inside the sandbox.
 *
 * Phase 1 hardcodes two tools on purpose: enough to prove the loop, few enough to
 * see every line. Phase 3 replaces this with a registry and six tools.
 *
 * The path jail (`resolveInside`) is not optional even in Phase 1. The model
 * generates the path, and a sandbox the model can escape is not a sandbox.
 */

import { readFile, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";

import type { Tool } from "@ai-agent/core";

/** Resolve `path` against `cwd`, refusing anything that escapes it. */
export function resolveInside(cwd: string, path: string): string {
  const root = resolve(cwd);
  const target = resolve(root, path);
  // `startsWith(root + sep)` also rejects a sibling like `/tmp/sandbox-evil`.
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`path escapes the sandbox: ${path}`);
  }
  return target;
}

export function readFileTool(): Tool {
  return {
    name: "read_file",
    description: "Read a UTF-8 text file. Path is relative to the sandbox root.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Relative path, e.g. src/index.ts" } },
      required: ["path"],
    },
    async execute(input, ctx) {
      try {
        // Validation lives inside the try so a bad model argument is reported as a
        // tool error, never as an exception. A tool should not be able to crash a turn.
        const content = await readFile(resolveInside(ctx.cwd, pathOf(input)), "utf8");
        return { content };
      } catch (error) {
        // Returning the error as content lets the model retry with a real path.
        return { content: `cannot read: ${messageOf(error)}`, isError: true };
      }
    },
  };
}

export function writeFileTool(): Tool {
  return {
    name: "write_file",
    description:
      "Write a UTF-8 text file, replacing it if it exists. Path is relative to the sandbox root.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["path", "content"],
    },
    async execute(input, ctx) {
      try {
        const record = asRecord(input);
        const content = typeof record.content === "string" ? record.content : "";
        const path = pathOf(input);
        await writeFile(resolveInside(ctx.cwd, path), content, "utf8");
        return { content: `wrote ${content.length} chars to ${path}` };
      } catch (error) {
        return { content: `cannot write: ${messageOf(error)}`, isError: true };
      }
    },
  };
}

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

/** Model-generated input: validate rather than trust. */
function pathOf(input: unknown): string {
  const path = asRecord(input).path;
  if (typeof path !== "string" || path === "") {
    throw new Error('missing required string field "path"');
  }
  return path;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
