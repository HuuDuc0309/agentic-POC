import { describe, expect, test } from "vitest";
import { z } from "zod";

import { defineTool, explain } from "./define-tool.js";
import type { ToolContext } from "./tools.js";

const ctx: ToolContext = { cwd: "/tmp", signal: new AbortController().signal };

function echoTool() {
  return defineTool({
    name: "echo",
    description: "echoes",
    args: z.object({ text: z.string().min(1) }),
    execute: (args) => Promise.resolve({ content: args.text }),
  });
}

describe("defineTool", () => {
  test("publishes a JSON Schema derived from the zod type", () => {
    const tool = echoTool();
    expect(tool.inputSchema).toEqual({
      type: "object",
      properties: { text: { type: "string", minLength: 1 } },
      required: ["text"],
      additionalProperties: true,
    });
  });

  test("passes the parsed arguments to execute", async () => {
    const result = await echoTool().execute({ text: "hi" }, ctx);
    expect(result).toEqual({ content: "hi" });
  });

  test("a missing argument is an is_error result naming the field", async () => {
    const result = await echoTool().execute({}, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/invalid arguments for "echo": text/);
  });

  test("a wrong type is reported with the field path", async () => {
    const result = await echoTool().execute({ text: 42 }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("text:");
    expect(result.content).toMatch(/string/i);
  });

  test("an unknown argument is rejected when the schema is strict", async () => {
    const tool = defineTool({
      name: "strict",
      description: "s",
      args: z.object({ a: z.string() }).strict(),
      execute: () => Promise.resolve({ content: "ok" }),
    });
    const result = await tool.execute({ a: "x", b: "y" }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/b/);
  });

  test("the validator is kept on the tool so the registry can publish both forms", () => {
    expect(echoTool().argsSchema).toBeDefined();
  });
});

describe("explain", () => {
  test("joins issues into one line with paths", () => {
    const error = z.object({ a: z.string(), b: z.number() }).safeParse({ a: 1, b: "x" });
    expect(error.success).toBe(false);
    if (error.success) return;
    const text = explain(error.error);
    expect(text).toContain("a:");
    expect(text).toContain("b:");
  });
});
