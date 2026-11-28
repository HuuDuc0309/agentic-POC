import { describe, expect, test } from "vitest";
import { context, read, sandbox, write } from "../testing.js";
import { editFileTool } from "./edit-file.js";
import { readFileTool } from "./read-file.js";

const tool = editFileTool();

async function edit(
  cwd: string,
  input: Record<string, unknown>,
): Promise<{ content: string; isError?: boolean }> {
  return tool.execute(input, context(cwd));
}

const SOURCE = `export function add(a: number, b: number): number {
  if (a < 0 || b < 0) {
    return a - b;
  }
  return a + b;
}
`;

describe("edit_file", () => {
  test("replaces exactly the quoted string and leaves the rest alone", async () => {
    const cwd = await sandbox();
    await write(cwd, "math.ts", SOURCE);

    const result = await edit(cwd, {
      path: "math.ts",
      old_string: "  if (a < 0 || b < 0) {\n    return a - b;\n  }\n",
      new_string: "",
    });

    expect(result.isError).toBeUndefined();
    expect(result.content).toMatch(/edited math\.ts: replaced 1 occurrence at line 2/);
    expect(await read(cwd, "math.ts")).toBe(
      "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
    );
  });

  test("a missing match is an error and the file is untouched", async () => {
    const cwd = await sandbox();
    await write(cwd, "f.ts", SOURCE);
    const result = await edit(cwd, { path: "f.ts", old_string: "return a * b;", new_string: "x" });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/old_string not found in f\.ts/);
    expect(await read(cwd, "f.ts")).toBe(SOURCE);
  });

  test("a whitespace-only difference is reported as such, not as not-found", async () => {
    const cwd = await sandbox();
    await write(cwd, "f.ts", SOURCE);
    const result = await edit(cwd, {
      path: "f.ts",
      old_string: "if (a < 0 || b < 0) { return a - b; }",
      new_string: "x",
    });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/whitespace or line endings differ/);
  });

  test("two matches are an error unless replace_all is asked for", async () => {
    const cwd = await sandbox();
    await write(cwd, "f.ts", "let a = 1;\nlet b = 1;\n");
    const ambiguous = await edit(cwd, { path: "f.ts", old_string: "= 1;", new_string: "= 2;" });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.content).toMatch(/appears 2 times/);

    const all = await edit(cwd, {
      path: "f.ts",
      old_string: "= 1;",
      new_string: "= 2;",
      replace_all: true,
    });
    expect(all.isError).toBeUndefined();
    expect(all.content).toMatch(/replaced 2 occurrences/);
    expect(await read(cwd, "f.ts")).toBe("let a = 2;\nlet b = 2;\n");
  });

  test("line numbers copied from read_file are tolerated and reported", async () => {
    const cwd = await sandbox();
    await write(cwd, "math.ts", SOURCE);
    const readTool = readFileTool();
    const shown = await readTool.execute({ path: "math.ts" }, context(cwd));
    // The model pastes the numbered block back as old_string — a realistic mistake.
    const lines = shown.content.split("\n").slice(2, 5).join("\n");
    expect(lines).toMatch(/^\s+2 \| /);

    const result = await edit(cwd, {
      path: "math.ts",
      old_string: lines,
      new_string: "  // fixed",
    });
    expect(result.isError).toBeUndefined();
    expect(result.content).toMatch(/ignored line numbers copied from read_file/);
    expect(await read(cwd, "math.ts")).toContain("  // fixed");
  });

  test("a CRLF file is edited with an LF old_string, and the endings are preserved", async () => {
    const cwd = await sandbox();
    await write(cwd, "f.txt", "one\r\ntwo\r\nthree\r\n");
    const result = await edit(cwd, { path: "f.txt", old_string: "two", new_string: "TWO\n2" });
    expect(result.isError).toBeUndefined();
    const after = await read(cwd, "f.txt");
    expect(after).toBe("one\r\nTWO\r\n2\r\nthree\r\n");
  });

  test("an empty new_string deletes text", async () => {
    const cwd = await sandbox();
    await write(cwd, "f.txt", "keep\ndrop\nkeep");
    const result = await edit(cwd, { path: "f.txt", old_string: "drop\n", new_string: "" });
    expect(result.isError).toBeUndefined();
    expect(await read(cwd, "f.txt")).toBe("keep\nkeep");
  });

  test("old_string equal to new_string is refused instead of claiming a change", async () => {
    const cwd = await sandbox();
    await write(cwd, "f.txt", "same");
    const result = await edit(cwd, { path: "f.txt", old_string: "same", new_string: "same" });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/identical/);
  });

  test("an empty file points at write_file", async () => {
    const cwd = await sandbox();
    await write(cwd, "empty.txt", "");
    const result = await edit(cwd, { path: "empty.txt", old_string: "x", new_string: "y" });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/use write_file/);
  });

  test("a path outside the sandbox is refused", async () => {
    const cwd = await sandbox();
    const result = await edit(cwd, { path: "../outside.ts", old_string: "a", new_string: "b" });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/escapes the sandbox/);
  });

  test("missing arguments are reported by the validator, not by a crash", async () => {
    const cwd = await sandbox();
    const result = await edit(cwd, { path: "f.ts" });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/old_string/);
  });
});
