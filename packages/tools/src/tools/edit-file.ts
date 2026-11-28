/**
 * `edit_file` — replace an exact string in a file.
 *
 * The most important tool in the set, because it is the only one that can fail
 * safely. `write_file` asks the model to reproduce the whole file from memory; a
 * dropped line is invisible and the tests may still pass. Here the model must
 * quote what is actually there, and every ambiguity is an error instead of a
 * guess:
 *
 *   - the string is not in the file   -> is_error, with a hint about why (indentation,
 *                                       line numbers copied from read_file, wrong file);
 *   - the string appears more than once -> is_error, asking for more context, because
 *                                       editing the wrong one of two identical lines is
 *                                       the classic silent corruption;
 *   - the string is empty            -> is_error, since "empty string" inserts at every
 *                                       position and is never what was meant.
 *
 * Two Windows-reality details are handled explicitly: files may use CRLF while the
 * model writes LF, and `read_file` shows line numbers that models like to paste
 * back into `old_string`. Neither is allowed to turn a correct edit into a
 * "string not found".
 */

import { readFile, writeFile } from "node:fs/promises";

import { defineTool } from "@ai-agent/core";
import { z } from "zod";

import { assertInside, displayPath, messageOf, resolveInside } from "../path.js";

/** `read_file` renders `   12 | code`; strip that if the whole block carries it. */
const LINE_NUMBER = /^ *\d+ \| ?/;

export const editFileTool = () =>
  defineTool({
    name: "edit_file",
    description:
      "Replace an exact string in an existing file. old_string must match the file byte for " +
      "byte (including indentation) and must appear exactly once — include surrounding lines to " +
      "make it unique. Fails without changing anything when the match is missing or ambiguous. " +
      "Prefer this over write_file for any change to an existing file.",
    args: z
      .object({
        path: z.string().min(1).describe("Path relative to the sandbox root"),
        old_string: z
          .string()
          .min(1)
          .describe("Exact existing text to replace, without line numbers"),
        new_string: z.string().describe("Replacement text (may be empty to delete)"),
        replace_all: z
          .boolean()
          .optional()
          .describe("Replace every occurrence instead of failing on more than one (default false)"),
      })
      .strict(),
    async execute(args, ctx) {
      try {
        const absolute = resolveInside(ctx.cwd, args.path);
        await assertInside(ctx.cwd, absolute);
        const raw = await readFile(absolute, "utf8");
        if (raw === "") {
          return {
            content: `${args.path} is empty; use write_file to fill it`,
            isError: true,
          };
        }
        if (args.old_string === args.new_string) {
          return {
            content: "old_string and new_string are identical; nothing to do",
            isError: true,
          };
        }

        const match = locate(raw, args.old_string);
        if (match === null) {
          return { content: notFound(args.path, raw, args.old_string), isError: true };
        }
        if (match.count > 1 && args.replace_all !== true) {
          return {
            content:
              `old_string appears ${match.count} times in ${args.path}. ` +
              "Include more surrounding lines so it is unique, or pass replace_all: true.",
            isError: true,
          };
        }

        const replacement = match.crlf ? toCrlf(args.new_string) : args.new_string;
        const updated =
          args.replace_all === true
            ? raw.split(match.text).join(replacement)
            : raw.replace(match.text, () => replacement);

        await writeFile(absolute, updated, "utf8");
        const replaced = args.replace_all === true ? match.count : 1;
        const at = lineOf(raw, raw.indexOf(match.text));
        return {
          content:
            `edited ${displayPath(ctx.cwd, absolute)}: replaced ${replaced} occurrence` +
            `${replaced === 1 ? "" : "s"} at line ${at}` +
            (match.droppedLineNumbers ? " (ignored line numbers copied from read_file)" : ""),
        };
      } catch (error) {
        return { content: `cannot edit ${args.path}: ${messageOf(error)}`, isError: true };
      }
    },
  });

interface Match {
  /** The exact substring as it appears in `raw`. */
  text: string;
  count: number;
  /** True when the match only worked after converting LF to CRLF. */
  crlf: boolean;
  droppedLineNumbers: boolean;
}

/**
 * Find `wanted` in `raw`, tolerating the two mistakes that are not the model's
 * fault: CRLF line endings on disk, and line numbers pasted from `read_file`.
 * Anything else — wrong indentation, wrong text — is left to fail, loudly.
 */
function locate(raw: string, wanted: string): Match | null {
  const crlf = !wanted.includes("\r\n") && raw.includes("\r\n");
  const variants: Array<{ text: string; dropped: boolean }> = [{ text: wanted, dropped: false }];
  const stripped = stripLineNumbers(wanted);
  if (stripped !== wanted) variants.push({ text: stripped, dropped: true });

  for (const variant of variants) {
    const text = crlf ? toCrlf(variant.text) : variant.text;
    const count = countOccurrences(raw, text);
    if (count > 0) return { text, count, crlf, droppedLineNumbers: variant.dropped };
    // Try the LF form too when the file is mixed; do not rewrite the file's endings.
    const lfCount = crlf ? countOccurrences(raw, variant.text) : 0;
    if (lfCount > 0)
      return {
        text: variant.text,
        count: lfCount,
        crlf: false,
        droppedLineNumbers: variant.dropped,
      };
  }
  return null;
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === "") return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return count;
    count += 1;
    from = at + needle.length;
  }
}

/**
 * Say *why* the match failed. "not found" alone makes the model retry the same
 * string; naming the near-miss makes it fix the actual problem.
 */
function notFound(path: string, raw: string, wanted: string): string {
  const lines = raw.split("\n").length;
  const squash = (text: string) => text.replace(/\s+/g, "");
  if (squash(raw).includes(squash(wanted))) {
    return (
      `old_string is in ${path} but the whitespace or line endings differ. ` +
      "Re-read the file and copy the text exactly, including indentation."
    );
  }
  const firstLine = wanted.split("\n")[0]?.trim() ?? "";
  if (firstLine !== "" && raw.includes(firstLine)) {
    return (
      `the first line of old_string is in ${path}, but the following lines do not match. ` +
      `Read ${path} again and quote the exact current text.`
    );
  }
  return (
    `old_string not found in ${path} (${lines} lines). ` +
    `Read the file first, then quote the text exactly as it is on disk.`
  );
}

/** Strip `   12 | ` prefixes, but only when every non-empty line has one. */
function stripLineNumbers(text: string): string {
  const lines = text.split("\n");
  const nonEmpty = lines.filter((line) => line.trim() !== "");
  if (nonEmpty.length === 0) return text;
  if (!nonEmpty.every((line) => LINE_NUMBER.test(line))) return text;
  return lines.map((line) => line.replace(LINE_NUMBER, "")).join("\n");
}

function toCrlf(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

function lineOf(text: string, index: number): number {
  if (index <= 0) return 1;
  return text.slice(0, index).split("\n").length;
}
