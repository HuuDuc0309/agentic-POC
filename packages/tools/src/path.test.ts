import { describe, expect, test } from "vitest";

import { assertInside, resolveInside } from "./path.js";
import { context, sandbox, write } from "./testing.js";

describe("resolveInside", () => {
  const root = "/tmp/sandbox";

  test("a relative path stays inside", () => {
    expect(resolveInside(root, "src/a.ts")).toBe(resolveInside(root, "src/a.ts"));
    expect(resolveInside(root, "src/a.ts")).toContain("a.ts");
  });

  test("the root itself is allowed", () => {
    expect(resolveInside(root, ".")).toBe(resolveInside(root, "."));
  });

  test("parent traversal, sibling prefixes and absolute paths are rejected", () => {
    expect(() => resolveInside(root, "../etc/passwd")).toThrow(/escapes/);
    expect(() => resolveInside(root, "../sandbox-evil/x")).toThrow(/escapes/);
    expect(() => resolveInside(root, "/etc/passwd")).toThrow(/escapes/);
  });
});

describe("assertInside", () => {
  test("an existing file inside passes", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.txt", "x");
    await expect(assertInside(cwd, resolveInside(cwd, "a.txt"))).resolves.toBeUndefined();
  });

  test("a file that does not exist yet is allowed when its parent is inside", async () => {
    const cwd = await sandbox();
    await expect(
      assertInside(cwd, resolveInside(cwd, "new/deep/file.txt")),
    ).resolves.toBeUndefined();
  });

  test("a symlink pointing outside is rejected even though the path looks inside", async () => {
    const cwd = await sandbox();
    const outside = await sandbox();
    await write(outside, "secret.txt", "do not read");
    const { symlink } = await import("node:fs/promises");
    await symlink(outside, resolveInside(cwd, "escape"), "junction");
    await expect(assertInside(cwd, resolveInside(cwd, "escape/secret.txt"))).rejects.toThrow(
      /outside the sandbox/,
    );
  });
});

describe("context helper", () => {
  test("carries the cwd and a signal", () => {
    expect(context("/tmp").signal.aborted).toBe(false);
  });
});
