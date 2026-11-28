/** Test scaffolding: a throwaway sandbox directory per test. */

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { ToolContext } from "@ai-agent/core";

export async function sandbox(): Promise<string> {
  return mkdtemp(join(tmpdir(), "agent-tools-"));
}

export function context(
  cwd: string,
  signal: AbortSignal = new AbortController().signal,
): ToolContext {
  return { cwd, signal };
}

export async function write(cwd: string, path: string, content: string): Promise<void> {
  const target = join(cwd, path);
  // Test fixtures create nested paths (src/…, node_modules/pkg/…); mkdir first
  // so the helper mirrors what write_file does for the agent.
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

export async function read(cwd: string, path: string): Promise<string> {
  return readFile(join(cwd, path), "utf8");
}
