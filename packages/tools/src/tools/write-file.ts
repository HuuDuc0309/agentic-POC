/**
 * `write_file` — create or replace a whole file.
 *
 * Deliberately the *less* recommended edit tool in its own description. Whole-file
 * rewrite is where an agent destroys code: the model reproduces the file from
 * memory, drops the part it was not thinking about, and nothing fails. `edit_file`
 * exists to make the common case (change this line) say what it actually changes.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { defineTool } from "@ai-agent/core";
import { z } from "zod";

import { assertInside, displayPath, messageOf, resolveInside } from "../path.js";

export const writeFileTool = () =>
  defineTool({
    name: "write_file",
    description:
      "Create or completely replace a text file inside the sandbox. Prefer edit_file for a " +
      "small change to an existing file: write_file needs the entire new content and discards " +
      "anything you leave out. Read the file first if it may already exist.",
    args: z
      .object({
        path: z.string().min(1).describe("Path relative to the sandbox root"),
        content: z.string().describe("The complete new file content"),
      })
      .strict(),
    async execute(args, ctx) {
      try {
        const absolute = resolveInside(ctx.cwd, args.path);
        await assertInside(ctx.cwd, absolute);
        await mkdir(dirname(absolute), { recursive: true });
        await writeFile(absolute, args.content, "utf8");
        const lines = args.content.split("\n").length;
        return {
          content: `wrote ${args.content.length} chars / ${lines} lines to ${displayPath(ctx.cwd, absolute)}`,
        };
      } catch (error) {
        return { content: `cannot write ${args.path}: ${messageOf(error)}`, isError: true };
      }
    },
  });
