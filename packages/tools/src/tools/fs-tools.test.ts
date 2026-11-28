import { describe, expect, test } from "vitest";
import { context, read, sandbox, write } from "../testing.js";
import { listFilesTool } from "./list-files.js";
import { readFileTool } from "./read-file.js";
import { searchFilesTool } from "./search-files.js";
import { writeFileTool } from "./write-file.js";

describe("read_file", () => {
  test("the whole file is returned with line numbers", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.ts", "one\ntwo\n");
    const result = await readFileTool().execute({ path: "a.ts" }, context(cwd));
    expect(result.isError).toBeUndefined();
    expect(result.content).toBe("a.ts (3 lines)\n   1 | one\n   2 | two\n   3 | ");
  });

  test("a line range is honoured and reported", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.ts", "1\n2\n3\n4\n5\n");
    const result = await readFileTool().execute(
      { path: "a.ts", start_line: 2, end_line: 4 },
      context(cwd),
    );
    expect(result.content).toBe("a.ts lines 2-4 of 6\n   2 | 2\n   3 | 3\n   4 | 4");
  });

  test("a start past the end says so instead of returning an empty block", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.ts", "x\n");
    const result = await readFileTool().execute({ path: "a.ts", start_line: 9 }, context(cwd));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/start_line 9 is past the end/);
  });

  test("a missing file is an error result", async () => {
    const cwd = await sandbox();
    const result = await readFileTool().execute({ path: "nope.ts" }, context(cwd));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/cannot read nope\.ts: .*ENOENT/);
  });

  test("a non-string path is rejected by the validator", async () => {
    const cwd = await sandbox();
    const result = await readFileTool().execute({ path: 42 }, context(cwd));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/path:/);
  });
});

describe("write_file", () => {
  test("creates parents and reports the size", async () => {
    const cwd = await sandbox();
    const result = await writeFileTool().execute(
      { path: "deep/dir/new.ts", content: "a\nb\n" },
      context(cwd),
    );
    expect(result.isError).toBeUndefined();
    expect(result.content).toMatch(/wrote 4 chars \/ 3 lines to deep\/dir\/new\.ts/);
    expect(await read(cwd, "deep/dir/new.ts")).toBe("a\nb\n");
  });

  test("replaces an existing file completely", async () => {
    const cwd = await sandbox();
    await write(cwd, "f.txt", "old content that is long");
    await writeFileTool().execute({ path: "f.txt", content: "new" }, context(cwd));
    expect(await read(cwd, "f.txt")).toBe("new");
  });

  test("a path outside the sandbox is refused", async () => {
    const cwd = await sandbox();
    const result = await writeFileTool().execute(
      { path: "../escape.txt", content: "x" },
      context(cwd),
    );
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/escapes the sandbox/);
  });
});

describe("list_files", () => {
  test("lists a flat directory with directories first", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.txt", "");
    await write(cwd, "sub/b.txt", "");
    const result = await listFilesTool().execute({}, context(cwd));
    expect(result.content.split("\n")).toEqual(["./", "sub/", "a.txt"]);
  });

  test("recursive walks down but skips node_modules", async () => {
    const cwd = await sandbox();
    await write(cwd, "src/a.ts", "");
    await write(cwd, "node_modules/x/index.js", "");
    const result = await listFilesTool().execute({ recursive: true }, context(cwd));
    expect(result.content).toContain("src/a.ts");
    expect(result.content).not.toContain("node_modules");
  });

  test("a file path is refused with a pointer at read_file", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.txt", "");
    const result = await listFilesTool().execute({ path: "a.txt" }, context(cwd));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/read_file/);
  });

  test("an empty directory says so", async () => {
    const cwd = await sandbox();
    const result = await listFilesTool().execute({}, context(cwd));
    expect(result.content).toBe("(empty directory)");
  });
});

describe("search_files", () => {
  test("finds a literal string and reports path:line: text", async () => {
    const cwd = await sandbox();
    await write(cwd, "src/math.ts", "export function add() {}\nconst x = add(1, 2);\n");
    const result = await searchFilesTool().execute({ pattern: "add(" }, context(cwd));
    expect(result.content).toContain("src/math.ts:1: export function add() {}");
    expect(result.content).toContain("src/math.ts:2: const x = add(1, 2);");
  });

  test("regex mode works, and a broken regex names the fix", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.ts", "alpha\nbeta\n");
    const ok = await searchFilesTool().execute({ pattern: "^a", regex: true }, context(cwd));
    expect(ok.content).toContain("a.ts:1: alpha");

    const bad = await searchFilesTool().execute({ pattern: "add(", regex: true }, context(cwd));
    expect(bad.isError).toBe(true);
    expect(bad.content).toMatch(/invalid regex/);
    expect(bad.content).toMatch(/drop regex: true/);
  });

  test("ignore_case works", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.ts", "Hello\n");
    const result = await searchFilesTool().execute(
      { pattern: "hello", ignore_case: true },
      context(cwd),
    );
    expect(result.content).toContain("a.ts:1: Hello");
  });

  test("the result cap is reported so the model knows it is incomplete", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.ts", Array.from({ length: 10 }, () => "hit").join("\n"));
    const result = await searchFilesTool().execute(
      { pattern: "hit", max_results: 3 },
      context(cwd),
    );
    expect(result.content).toMatch(/showing the first 3 matches/);
    expect(result.content).toMatch(/narrow the pattern/);
  });

  test("no matches is a plain success, not an error", async () => {
    const cwd = await sandbox();
    await write(cwd, "a.ts", "x");
    const result = await searchFilesTool().execute({ pattern: "zzz" }, context(cwd));
    expect(result.isError).toBeUndefined();
    expect(result.content).toBe('no matches for "zzz"');
  });

  test("binary and dependency files are skipped", async () => {
    const cwd = await sandbox();
    await write(cwd, "node_modules/pkg/index.js", "needle");
    await write(cwd, "blob.bin", "needle\u0000needle");
    const result = await searchFilesTool().execute({ pattern: "needle" }, context(cwd));
    expect(result.content).toBe('no matches for "needle"');
  });
});
