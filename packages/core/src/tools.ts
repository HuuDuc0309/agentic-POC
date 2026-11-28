/**
 * Tool surface.
 *
 * `inputSchema` is a JSON Schema object, not a zod schema, because that is what
 * goes on the wire and what an MCP server publishes. `defineTool` in
 * `define-tool.ts` derives it from a zod schema so there is only one source.
 */

import type { z } from "zod";

/** A JSON Schema fragment. Deliberately loose: we only read it, never infer from it. */
export type JsonSchema = Record<string, unknown>;

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface ToolResult {
  /** Rendered into a `tool_result` block. String only — the model reads text. */
  content: string;
  /**
   * True when the call failed. The loop forwards it as `tool_result.is_error`,
   * which is how the model learns to retry instead of continuing on bad data.
   */
  isError?: boolean;
}

/**
 * Every tool invocation passes through this. `cwd` is the sandbox root; tools
 * must never resolve paths outside it. `signal` lets the shell tool be killed.
 */
export interface ToolContext {
  cwd: string;
  signal: AbortSignal;
}

export interface Tool extends ToolSpec {
  /**
   * The same contract as `inputSchema`, as a runtime validator. Optional so a
   * hand-written tool stays legal, but `defineTool` always sets it — and the
   * registry refuses duplicates rather than letting one silently shadow another.
   */
  argsSchema?: z.ZodTypeAny;
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}

/** The wire-facing projection of a `Tool`: exactly what the model is told. */
export function toolSpecOf(tool: Tool): ToolSpec {
  return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
}
