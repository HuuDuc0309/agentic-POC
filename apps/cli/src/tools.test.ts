import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";

import { readFileTool, resolveInside, writeFileTool } from "./tools.js";

describe("resolveInside", () => {
  const root = resolve("/tmp/sandbox");

  test("a relative path stays inside", () => {
    expect(resolveInside(root, "src/a.ts")).toBe(resolve(root, "src/a.ts"));
  });

  test("the root itself is allowed", () => {
    expect(resolveInside(root, ".")).toBe(root);
  });

  test("parent traversal is rejected", () => {
    expect(() => resolveInside(root, "../etc/passwd")).toThrow(/escapes/);
    expect(() => resolveInside(root, "src/../../outside")).toThrow(/escapes/);
  });

  test("a sibling directory sharing the prefix is rejected", () => {
    // The naive `startsWith(root)` check would let this through.
    expect(() => resolveInside(root, "../sandbox-evil/x")).toThrow(/escapes/);
  });

  test("an absolute path outside is rejected", () => {
    expect(() => resolveInside(root, "C:/Windows/system32")).toThrow(/escapes/);
  });
});

describe("file tools", () => {
  test("write then read round-trips inside the sandbox", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "agent-tools-"));
    const write = await writeFileTool().execute(
      { path: "note.txt", content: "hello" },
      { cwd, signal: new AbortController().signal },
    );
    expect(write.isError).toBeUndefined();
    expect(await readFile(join(cwd, "note.txt"), "utf8")).toBe("hello");

    const read = await readFileTool().execute(
      { path: "note.txt" },
      { cwd, signal: new AbortController().signal },
    );
    expect(read).toEqual({ content: "hello" });
  });

  test("a missing file returns an error result, not a throw", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "agent-tools-"));
    const result = await readFileTool().execute(
      { path: "missing.txt" },
      { cwd, signal: new AbortController().signal },
    );
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/cannot read: .*ENOENT/);
  });

  test("a model-supplied path cannot escape the sandbox", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "agent-tools-"));
    await writeFile(join(cwd, "inside.txt"), "x");
    const result = await readFileTool().execute(
      { path: "../../inside.txt" },
      { cwd, signal: new AbortController().signal },
    );
    // Thrown by validation inside execute, surfaced by the loop as is_error in
    // production; here we assert the tool refuses rather than leaking.
    expect(result.isError).toBe(true);
  });

  test("a non-string path is rejected", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "agent-tools-"));
    const result = await readFileTool().execute(
      { path: 42 },
      { cwd, signal: new AbortController().signal },
    );
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/missing required string field/);
  });
});
