/**
 * Authoring a tool once.
 *
 * A tool has three jobs at three different times:
 *
 *   - at definition time, publish a description + JSON Schema so the model knows
 *     the tool exists and how to call it;
 *   - at call time, validate what the model sent and say which field was wrong;
 *   - while running, spawn work that may be cancellable.
 *
 * Phase 1 wrote the JSON Schema by hand and checked the arguments with ad-hoc
 * `typeof path !== "string"` guards. That works for two tools and fails at six:
 * every hand-written schema is a second copy of the validator, and the copies
 * drift. `defineTool` takes a zod schema as the single source and derives the
 * published JSON Schema from it (see `json-schema.ts`).
 *
 * Validation errors become `ToolResult.isError`, never exceptions: the model is
 * supposed to see them and try again with correct arguments.
 */

import type { z } from "zod";

import { zodToJsonSchema } from "./json-schema.js";
import type { Tool, ToolContext, ToolResult } from "./tools.js";

export interface ToolDefinition<S extends z.ZodTypeAny> {
  name: string;
  /**
   * Read by a *model*, not a human. Say what it does, when to prefer it over a
   * sibling, and what it returns. This is the field that decides whether the
   * agent picks `edit_file` or `write_file`.
   */
  description: string;
  args: S;
  execute: (args: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>;
}

export function defineTool<S extends z.ZodTypeAny>(definition: ToolDefinition<S>): Tool {
  const schema = definition.args;
  return {
    name: definition.name,
    description: definition.description,
    inputSchema: zodToJsonSchema(schema),
    argsSchema: schema,
    async execute(input: unknown, ctx: ToolContext): Promise<ToolResult> {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        return {
          content: `invalid arguments for "${definition.name}": ${explain(parsed.error)}`,
          isError: true,
        };
      }
      return definition.execute(parsed.data as z.infer<S>, ctx);
    },
  };
}

/**
 * Turn zod's issue list into one line a model can act on.
 *
 * `required at path` would make the model guess which path. Naming the field and
 * the received type is the difference between one retry and three.
 */
export function explain(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const where = issue.path.length === 0 ? "(input)" : issue.path.join(".");
      return `${where}: ${issue.message}`;
    })
    .join("; ");
}
