import { describe, expect, test } from "vitest";
import { z } from "zod";

import { defineTool } from "./define-tool.js";
import { ToolRegistry } from "./registry.js";
import type { Tool } from "./tools.js";

function tool(name: string): Tool {
  return defineTool({
    name,
    description: `the ${name} tool`,
    args: z.object({ x: z.string() }),
    execute: () => Promise.resolve({ content: name }),
  });
}

function handWritten(name: string): Tool {
  return {
    name,
    description: "d",
    inputSchema: { type: "object" },
    execute: () => Promise.resolve({ content: "" }),
  };
}

describe("ToolRegistry", () => {
  test("keeps registration order and exposes the wire specs", () => {
    const registry = new ToolRegistry([tool("b"), tool("a")]);
    expect(registry.names()).toEqual(["b", "a"]);
    expect(registry.specs().map((spec) => spec.name)).toEqual(["b", "a"]);
    expect(registry.size).toBe(2);
  });

  test("specs contain exactly name/description/inputSchema — never execute", () => {
    const spec = new ToolRegistry([tool("a")]).specs()[0] as Record<string, unknown>;
    expect(Object.keys(spec).sort()).toEqual(["description", "inputSchema", "name"]);
  });

  test("a duplicate name is refused instead of silently shadowing", () => {
    expect(() => new ToolRegistry([tool("a"), tool("a")])).toThrow(/duplicate tool name "a"/);
  });

  test("an invalid name is refused at registration", () => {
    expect(() => new ToolRegistry([handWritten("read file")])).toThrow(/invalid tool name/);
  });

  test("a tool without a description is refused", () => {
    expect(() => new ToolRegistry([{ ...handWritten("a"), description: "  " }])).toThrow(
      /no description/,
    );
  });

  test("the specs cache is invalidated when a tool is registered later", () => {
    const registry = new ToolRegistry([tool("a")]);
    expect(registry.specs()).toHaveLength(1);
    registry.register(tool("b"));
    expect(registry.specs()).toHaveLength(2);
    registry.unregister("a");
    expect(registry.specs().map((spec) => spec.name)).toEqual(["b"]);
  });

  test("subset narrows to named tools and errors on an unknown name", () => {
    const registry = new ToolRegistry([tool("a"), tool("b"), tool("c")]);
    expect(registry.subset(["a", "c"]).names()).toEqual(["a", "c"]);
    expect(() => registry.subset(["nope"])).toThrow(/no such tool: "nope"/);
  });

  test("get/has distinguish a registered name from an unknown one", () => {
    const registry = new ToolRegistry([tool("a")]);
    expect(registry.get("a")?.name).toBe("a");
    expect(registry.get("z")).toBeUndefined();
    expect(registry.has("z")).toBe(false);
  });
});
