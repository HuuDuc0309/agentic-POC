/**
 * Tool surface.
 *
 * `inputSchema` is a JSON Schema object, not a zod schema, because that is what
 * goes on the wire and what an MCP server publishes. Phase 3 adds a
 * zod -> JSON Schema bridge so tools can be *authored* in zod while still being
 * *published* in JSON Schema.
 */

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
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}
