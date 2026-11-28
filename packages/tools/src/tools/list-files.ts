/**
 * `list_files` — the cheap "what is here?" tool.
 *
 * Two things it does that `read_file` cannot: it never needs the file content, and
 * it skips the directories that are never the answer. Listing `node_modules` has
 * three costs — tokens, a wall of output that buries the real entry, and in deeper
 * form a recursive listing that can blow the context budget before the agent has
 * read anything.
 */

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { defineTool } from "@ai-agent/core";
import { z } from "zod";

import { assertInside, messageOf, resolveInside } from "../path.js";

/** Never the answer, always expensive. Matched by name, not by glob. */
const IGNORED = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
]);

const HARD_LIMIT = 500;

export const listFilesTool = () =>
  defineTool({
    name: "list_files",
    description:
      "List files and directories at a path inside the sandbox (non-recursive unless " +
      "recursive: true). Use it to see the layout before reading anything. Dependency and " +
      "build directories are skipped.",
    args: z
      .object({
        path: z
          .string()
          .optional()
          .describe("Directory relative to the sandbox root (default: the root itself)"),
        recursive: z
          .boolean()
          .optional()
          .describe(
            "Walk subdirectories (default false). Depth is capped to avoid a wall of output.",
          ),
        max_depth: z
          .number()
          .int()
          .min(1)
          .max(6)
          .optional()
          .describe("Depth limit when recursive is true (default 3)"),
      })
      .strict(),
    async execute(args, ctx) {
      try {
        const root = resolveInside(ctx.cwd, args.path ?? ".");
        await assertInside(ctx.cwd, root);
        const info = await stat(root);
        if (!info.isDirectory()) {
          return {
            content: `${args.path ?? "."} is a file, not a directory. Use read_file.`,
            isError: true,
          };
        }

        const entries: string[] = [];
        const depth = args.recursive === true ? (args.max_depth ?? 3) : 0;
        await walk(root, "", depth, entries, args.recursive === true);
        if (entries.length === 0) return { content: "(empty directory)" };
        const shown = entries.slice(0, HARD_LIMIT);
        const more =
          entries.length > HARD_LIMIT ? `\n… and ${entries.length - HARD_LIMIT} more` : "";
        return { content: `${args.path ?? "."}/\n${shown.join("\n")}${more}` };
      } catch (error) {
        return { content: `cannot list ${args.path ?? "."}: ${messageOf(error)}`, isError: true };
      }
    },
  });

async function walk(
  absolute: string,
  prefix: string,
  depth: number,
  out: string[],
  recursive: boolean,
): Promise<void> {
  const entries = await readdir(absolute, { withFileTypes: true });
  entries.sort(
    (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (IGNORED.has(entry.name)) continue;
    const label = entry.isDirectory() ? `${entry.name}/` : entry.name;
    out.push(`${prefix}${label}`);
    if (recursive && entry.isDirectory() && depth > 1) {
      await walk(join(absolute, entry.name), `${prefix}${entry.name}/`, depth - 1, out, recursive);
    }
  }
}
