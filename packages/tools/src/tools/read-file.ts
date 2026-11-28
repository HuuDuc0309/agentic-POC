/**
 * `read_file` — read one file, optionally a line range.
 *
 * The range is not a nicety. A tool's output becomes conversation history and is
 * resent to the model on every later turn (that is the whole Phase 4 problem), so
 * "read the first 80 lines" has to be possible. Without it the model reads a 900
 * line file to see line 12, and pays for it on every subsequent turn.
 */

import { readFile } from "node:fs/promises";
import { defineTool } from "@ai-agent/core";
import { z } from "zod";

import { assertInside, messageOf, resolveInside } from "../path.js";

export const readFileTool = () =>
  defineTool({
    name: "read_file",
    description:
      "Read a UTF-8 text file inside the sandbox. Returns the content with line numbers " +
      "(like `1 | text`), which is the format edit_file expects. Use start_line/end_line to " +
      "read part of a large file instead of the whole thing.",
    args: z
      .object({
        path: z.string().min(1).describe("Path relative to the sandbox root, e.g. src/math.ts"),
        start_line: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("First line to return, 1-based (default: 1)"),
        end_line: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Last line to return, inclusive (default: end of file)"),
      })
      .strict(),
    async execute(args, ctx) {
      try {
        const absolute = resolveInside(ctx.cwd, args.path);
        await assertInside(ctx.cwd, absolute);
        const raw = await readFile(absolute, "utf8");
        const lines = raw.split("\n");
        const first = args.start_line ?? 1;
        const last = Math.min(args.end_line ?? lines.length, lines.length);
        if (first > lines.length) {
          return {
            content: `cannot read ${args.path}: start_line ${first} is past the end (${lines.length} lines)`,
            isError: true,
          };
        }
        const picked = lines.slice(first - 1, last);
        const numbered = picked.map((line, i) => `${String(first + i).padStart(4)} | ${line}`);
        const header =
          first === 1 && last === lines.length
            ? `${args.path} (${lines.length} lines)`
            : `${args.path} lines ${first}-${last} of ${lines.length}`;
        return { content: `${header}\n${numbered.join("\n")}` };
      } catch (error) {
        return { content: `cannot read ${args.path}: ${messageOf(error)}`, isError: true };
      }
    },
  });
