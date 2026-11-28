import { describe, expect, test } from "vitest";
import { context, sandbox, write } from "../testing.js";
import { checkAllowed, shellExecTool, tokenize } from "./shell-exec.js";

describe("tokenize", () => {
  test("splits on whitespace and honours double quotes", () => {
    expect(tokenize("node --test")).toEqual(["node", "--test"]);
    expect(tokenize('node --test "test/my file.test.ts"')).toEqual([
      "node",
      "--test",
      "test/my file.test.ts",
    ]);
  });
});

describe("checkAllowed", () => {
  test("allows the verification commands the agent needs", () => {
    expect(checkAllowed("node --test")).toBeNull();
    expect(checkAllowed("node --test test/math.test.ts")).toBeNull();
    expect(checkAllowed("node --version")).toBeNull();
    expect(checkAllowed("npm test")).toBeNull();
    expect(checkAllowed("git status")).toBeNull();
    expect(checkAllowed("ls")).toBeNull();
  });

  test("refuses an arbitrary command by name", () => {
    expect(checkAllowed("rm -rf /")).toMatch(/refusing to run "rm"/);
    expect(checkAllowed("curl http://example.com")).toMatch(/refusing to run "curl"/);
  });

  test("refuses a disallowed argument form of an allowed command", () => {
    expect(checkAllowed("node -e process.exit(0)")).toMatch(/allowed forms are node --test/);
    expect(checkAllowed("npm publish")).toMatch(/allowed forms are npm test/);
  });
});

describe("shell_exec", () => {
  test("runs a test command, returns output and a zero exit code", async () => {
    const cwd = await sandbox();
    await write(cwd, "ok.test.mjs", 'import { test } from "node:test";\ntest("x", () => {});\n');
    const result = await shellExecTool().execute(
      { command: "node --test ok.test.mjs" },
      context(cwd),
    );
    expect(result.isError).toBeUndefined();
    expect(result.content).toMatch(/pass 1/);
    expect(result.content).toMatch(/exit code 0$/);
  });

  test("a failing command sets is_error and includes the exit code", async () => {
    const cwd = await sandbox();
    await write(
      cwd,
      "bad.test.mjs",
      'import { test } from "node:test";\nimport assert from "node:assert";\ntest("fails", () => assert.equal(1, 2));\n',
    );
    const result = await shellExecTool().execute(
      { command: "node --test bad.test.mjs" },
      context(cwd),
    );
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/exit code 1/);
    expect(result.content).toMatch(/fail 1/);
  });

  test("a refused command never spawns anything", async () => {
    const cwd = await sandbox();
    const result = await shellExecTool().execute({ command: "rm -rf ." }, context(cwd));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/refusing/);
  });

  test("the command runs with cwd set to the sandbox", async () => {
    const cwd = await sandbox();
    await write(cwd, "here.txt", "x");
    const result = await shellExecTool().execute({ command: "ls" }, context(cwd));
    expect(result.content).toContain("here.txt");
  });

  test("a timeout kills the command and reports it", async () => {
    const cwd = await sandbox();
    // A test file that never finishes: node --test waits for it.
    await write(
      cwd,
      "hang.test.mjs",
      'import { test } from "node:test";\ntest("hang", () => new Promise(() => {}));\n',
    );
    const result = await shellExecTool({ timeoutMs: 1500 }).execute(
      { command: "node --test hang.test.mjs", timeout_s: 1 },
      context(cwd),
    );
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/timed out after 1s, killed/);
  });

  test("already-aborted signal resolves instead of hanging", async () => {
    const cwd = await sandbox();
    const controller = new AbortController();
    controller.abort();
    const result = await shellExecTool().execute(
      { command: "node --test" },
      { cwd, signal: controller.signal },
    );
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/cancelled before it started/);
  });
});
