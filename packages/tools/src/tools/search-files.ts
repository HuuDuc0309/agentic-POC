/**
 * `search_files` — find where something is, without paying for whole files.
 *
 * This is the tool that makes an agent cheap: "where is `add` used?" is one call
 * returning three lines, versus reading every file. It is a naive text search on
 * purpose — no gitignore parsing, no binary index — but the two decisions that
 * matter are here:
 *
 *   - **A result cap.** Ten thousand matches is the same as no search; the model
 *     stops reading. The cap is reported, so it knows the result is incomplete.
 *   - **The pattern is either literal or a regex, never guessed.** A model that
 *     writes `add(` meaning a regex gets an error if `regex: true` is missing
 *     (`add(` is an invalid regex) instead of a confusing zero-match.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { defineTool } from "@ai-agent/core";
import { z } from "zod";

import { assertInside, messageOf, resolveInside } from "../path.js";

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
/** Above this size a file is almost never a source file worth searching. */
const MAX_FILE_BYTES = 1_000_000;
const MAX_RESULTS = 200;

export const searchFilesTool = () =>
  defineTool({
    name: "search_files",
    description:
      "Search file contents inside the sandbox and return `path:line: text` for each match. " +
      "Use this to find where a symbol is defined or used before reading files. Literal " +
      "substring by default; set regex: true for a regular expression.",
    args: z
      .object({
        pattern: z.string().min(1).describe("Text to find (or a regex when regex is true)"),
        path: z.string().optional().describe("Directory or file to search (default: sandbox root)"),
        regex: z
          .boolean()
          .optional()
          .describe("Treat pattern as a regular expression (default false)"),
        ignore_case: z.boolean().optional().describe("Case-insensitive match (default false)"),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(MAX_RESULTS)
          .optional()
          .describe(`Stop after this many matches (default 50, max ${MAX_RESULTS})`),
      })
      .strict(),
    async execute(args, ctx) {
      let matcher: (line: string) => boolean;
      try {
        matcher = compile(args.pattern, args.regex === true, args.ignore_case === true);
      } catch (error) {
        return {
          content:
            `invalid regex "${args.pattern}": ${messageOf(error)}. ` +
            "Escape regex characters, or drop regex: true to search for the literal text.",
          isError: true,
        };
      }

      try {
        const root = resolveInside(ctx.cwd, args.path ?? ".");
        await assertInside(ctx.cwd, root);
        const limit = args.max_results ?? 50;
        const hits: string[] = [];
        let truncated = false;

        const files = await collectFiles(root);
        for (const file of files) {
          const lines = await readLines(file);
          if (lines === null) continue;
          for (let i = 0; i < lines.length; i++) {
            if (!matcher(lines[i] ?? "")) continue;
            hits.push(
              `${displayFrom(ctx.cwd, file)}:${i + 1}: ${(lines[i] ?? "").trim().slice(0, 160)}`,
            );
            if (hits.length >= limit) {
              truncated = true;
              break;
            }
          }
          if (truncated) break;
        }

        if (hits.length === 0) {
          return { content: `no matches for "${args.pattern}"` };
        }
        const head = truncated ? `showing the first ${limit} matches` : `${hits.length} matches`;
        return {
          content: `${head} for "${args.pattern}":\n${hits.join("\n")}${
            truncated ? "\n… narrow the pattern or path to see the rest" : ""
          }`,
        };
      } catch (error) {
        return { content: `cannot search: ${messageOf(error)}`, isError: true };
      }
    },
  });

function compile(
  pattern: string,
  asRegex: boolean,
  ignoreCase: boolean,
): (line: string) => boolean {
  if (!asRegex) {
    return ignoreCase
      ? (line) => line.toLowerCase().includes(pattern.toLowerCase())
      : (line) => line.includes(pattern);
  }
  const re = new RegExp(pattern, ignoreCase ? "i" : "");
  return (line) => re.test(line);
}

async function collectFiles(path: string): Promise<string[]> {
  const info = await stat(path);
  if (info.isFile()) return [path];
  const out: string[] = [];
  const entries = await readdir(path, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED.has(entry.name)) continue;
    const child = join(path, entry.name);
    if (entry.isDirectory()) out.push(...(await collectFiles(child)));
    else if (entry.isFile()) out.push(child);
  }
  return out;
}

/** `null` for a binary or oversized file: skipping is better than a mis-decode. */
async function readLines(file: string): Promise<string[] | null> {
  const info = await stat(file);
  if (info.size > MAX_FILE_BYTES) return null;
  const buffer = await readFile(file);
  if (buffer.includes(0)) return null;
  return buffer.toString("utf8").split("\n");
}

function displayFrom(cwd: string, file: string): string {
  const root = resolveInside(cwd, ".");
  return file.startsWith(root)
    ? file
        .slice(root.length + 1)
        .split("\\")
        .join("/")
    : file;
}
