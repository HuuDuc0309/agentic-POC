/**
 * The sandbox jail, shared by every filesystem tool.
 *
 * Two rules, both learned the hard way in Phase 1:
 *
 *   - `resolve(root)` first, then compare with `root + sep`. `startsWith(root)`
 *     alone accepts a sibling named `/tmp/sandbox-evil`.
 *   - The *symlink* case is checked separately at call time (`assertInside`),
 *     because `resolve` is lexical: a symlink inside the sandbox can point
 *     anywhere, and `path.resolve` will happily call it "inside".
 */

import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** Resolve `path` against `cwd`, refusing anything that escapes it lexically. */
export function resolveInside(cwd: string, path: string): string {
  const root = resolve(cwd);
  const target = resolve(root, path);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`path escapes the sandbox: ${path}`);
  }
  return target;
}

/**
 * The real-path check. A symlink named `sandbox/link` pointing at `C:\Users`
 * passes `resolveInside`, so it is followed here and rejected if it leaves.
 */
export async function assertInside(cwd: string, absolutePath: string): Promise<void> {
  const root = await realpath(resolve(cwd));
  let real: string;
  try {
    real = await realpath(absolutePath);
  } catch {
    // The file does not exist (yet). Its parent must be inside, which is the
    // best that can be checked before a write creates it.
    const parent = resolve(absolutePath, "..");
    try {
      real = await realpath(parent);
      real = resolve(real, relative(parent, absolutePath));
    } catch {
      real = resolve(absolutePath);
    }
  }
  if (real !== root && !real.startsWith(root + sep)) {
    throw new Error(`path resolves outside the sandbox: ${absolutePath}`);
  }
}

/** True when `path` is absolute or tries to climb out — cheap pre-check. */
export function looksEscaping(path: string): boolean {
  return isAbsolute(path) || path.split(/[\\/]/).includes("..");
}

/** Path relative to the sandbox root, for display. Never leaks the host root. */
export function displayPath(cwd: string, absolutePath: string): string {
  const rel = relative(resolve(cwd), absolutePath);
  return rel === "" ? "." : rel.split(sep).join("/");
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
