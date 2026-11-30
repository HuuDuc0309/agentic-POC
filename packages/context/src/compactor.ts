/**
 * The compactor — Phase 4's implementation of `ContextManager`.
 *
 * The idea in one line: when the request is about to exceed the budget, replace
 * the older half of the conversation with a summary the model writes about
 * itself, and keep the recent half verbatim.
 *
 * Three decisions that are not obvious, each one earning its file:
 *
 * 1. **The summary is written by a model call, so it can be wrong.** It replaces
 *    evidence with a retelling. That is why the recent tail is never summarised
 *    (the model keeps real `tool_result` text) and why the prompt demands
 *    concrete artefacts — file paths, commands run, "not done yet" items —
 *    instead of prose. A summary that says "the agent fixed the bug" is a
 *    liability; one that says "edited src/math.ts, `node --test` → 3/3 pass" is
 *    an asset.
 *
 * 2. **A failed summary must not fail the turn.** Rate limits happen (Phase 2
 *    proved it: the gateway wraps a 429 in a 503). If the summary call fails we
 *    send the conversation uncompacted and say so. Growing past the budget is a
 *    cost problem; a dead session is a product problem.
 *
 * 3. **The compactor asks a provider-shaped question, not an HTTP one.** The
 *    `Summarize` function is injected. That is what keeps `@ai-agent/context`
 *    free of `@ai-agent/providers` — same boundary as Phase 3's tools — and what
 *    makes every rule below testable offline with a stub.
 */

import type {
  ContextInput,
  ContextManager,
  ContextReport,
  ContextResult,
  ToolSpec,
  TurnMessage,
} from "@ai-agent/core";

import { chooseCut } from "./cut.js";
import { estimateTokens, measureTokens } from "./token-budget.js";

/** What a summarizer is asked for. Deliberately tiny: it is one model call. */
export interface SummarizeRequest {
  /** The system prompt handed to the summarizer. Separate from the agent's. */
  system: string;
  prompt: string;
  signal?: AbortSignal;
}

export type Summarize = (request: SummarizeRequest) => Promise<string>;

export interface CompactorOptions {
  /** Runs the summary. Injected so this package never imports a provider. */
  summarize: Summarize;
  /** Compact when the measured request exceeds this many tokens. */
  maxTokens: number;
  /**
   * Fraction of conversation *weight* (not message count) to keep verbatim.
   * Weight, because one `read_file` result can outweigh twenty chat turns.
   */
  keepFraction?: number;
  /**
   * Optional exact counter. Absent means every decision is based on the biased
   * estimate — the report records which, so a threshold is never misread.
   */
  counter?: (messages: TurnMessage[], tools: ToolSpec[]) => Promise<number>;
  /** Model name for the summary call. Defaults to the model being compacted. */
  summaryModel?: string;
}

/** Prefix on the compacted message, so a reader of history knows what it is. */
export const SUMMARY_PREFIX = "Earlier in this conversation (condensed):";

const SUMMARY_SYSTEM = [
  "You condense part of a coding-agent transcript.",
  "Write a technical handover note, not a narrative.",
  "Preserve, and invent nothing:",
  "- files touched, with their paths and what changed",
  "- commands run and their outcome (test counts, exit codes)",
  "- what the user asked for, in their terms",
  "- what is still unfinished or unverified",
  "Drop: pleasantries, repeated file dumps, thinking text, superseded attempts.",
  "If something was attempted and failed, say so and say why.",
  "When an earlier note is supplied, it describes work that happened BEFORE the",
  "transcript. Merge it into one note and let the transcript win wherever the two",
  "disagree — a later file edit makes an earlier 'unmodified' claim false.",
  "Reply with the note only — no preamble, no 'here is the summary'.",
].join("\n");

/**
 * Build the prompt for one compaction.
 *
 * The transcript is rendered as role-tagged lines with tool blocks named, not as
 * raw JSON: JSON.stringify of a tool_result is mostly escape noise and spends
 * the summarizer's context on nothing. Long tool outputs are cut here too — the
 * summarizer does not need a whole file to say "read src/math.ts".
 *
 * `earlier` is the previous handover, when one exists. It is passed as input to
 * be *rewritten*, never appended to — see the note on `withSummary`.
 */
export function summaryPrompt(dropped: TurnMessage[], earlier?: string): string {
  const rendered = dropped.map(renderMessage).join("\n\n");
  const previous =
    earlier === undefined || earlier.trim() === ""
      ? ""
      : [
          "The note below was written earlier and is now partly superseded.",
          "Rewrite it, do not append to it:",
          "",
          "<earlier-note>",
          earlier,
          "</earlier-note>",
          "",
        ].join("\n");
  return [
    "Condense the transcript below into one handover note.",
    "",
    previous,
    "<transcript>",
    rendered,
    "</transcript>",
  ].join("\n");
}

function renderMessage(message: TurnMessage): string {
  if (typeof message.content === "string") return `${message.role}: ${message.content}`;
  const parts: string[] = [];
  for (const block of message.content) {
    switch (block.type) {
      case "text":
        parts.push(block.text);
        break;
      case "thinking":
        // Never part of the handover: it is private reasoning, and a summary that
        // quotes it teaches the next turn to reason from a summary of itself.
        break;
      case "tool_use":
        parts.push(`[called ${block.name} ${clip(JSON.stringify(block.input), 300)}]`);
        break;
      case "tool_result":
        parts.push(
          `[result${block.is_error === true ? " ERROR" : ""}: ${clip(block.content, 800)}]`,
        );
        break;
    }
  }
  return `${message.role}: ${parts.join(" ")}`;
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…(${text.length} chars)`;
}

/**
 * Merge the summary into the head of the first kept message.
 *
 * Two shapes, and getting them confused produces an invalid conversation:
 *
 *   - **The head is text** (a user request, or an assistant turn whose blocks
 *     are all prose). Merge the note into it. One message shorter, roles still
 *     alternating.
 *   - **The head carries `tool_use` blocks.** This happens when the cut landed
 *     mid-turn, right before an assistant turn that is about to call a tool.
 *     Its blocks must NOT be flattened into a string — that deletes the
 *     `tool_use` and leaves the following `tool_result` orphaned, which the API
 *     rejects. So the note goes in as its own `user` message *before* the head,
 *     and the head keeps every block it had.
 *
 * The second case is the one a test caught: merging unconditionally turned the
 * third tool call of a run into a `tool_result` with no matching `tool_use`.
 */
function withSummary(summary: string, kept: TurnMessage[]): TurnMessage[] {
  const [head, ...rest] = kept;
  if (head === undefined) return [];

  if (Array.isArray(head.content) && head.content.some((block) => block.type === "tool_use")) {
    return [{ role: "user", content: `${SUMMARY_PREFIX}\n${summary}` }, head, ...rest];
  }

  const body =
    typeof head.content === "string"
      ? `— now, continuing:\n${head.content}`
      : "— now, continuing the work described above.";
  const merged = `${SUMMARY_PREFIX}\n${summary}\n\n${body}`;
  return [{ role: head.role, content: merged }, ...rest];
}

/** Is this message the note a previous compaction left behind? */
function isSummaryMessage(message: TurnMessage): boolean {
  return typeof message.content === "string" && message.content.startsWith(SUMMARY_PREFIX);
}

export class Compactor implements ContextManager {
  private readonly options: CompactorOptions;

  constructor(options: CompactorOptions) {
    this.options = options;
  }

  async prepare(input: ContextInput): Promise<ContextResult> {
    const { messages, tools, system } = input;
    const measure = await measureTokens(system, messages, tools, {
      ...(this.options.counter === undefined ? {} : { counter: this.options.counter }),
    });

    const report = (over: Partial<ContextReport>): ContextReport => ({
      compacted: false,
      tokensBefore: measure.tokens,
      tokensAfter: measure.tokens,
      droppedMessages: 0,
      summary: null,
      reason: "within budget",
      tokenSource: measure.source,
      ...over,
    });

    if (measure.tokens <= this.options.maxTokens) {
      return {
        messages,
        report: report({
          reason: `${measure.tokens} tokens ≤ budget ${this.options.maxTokens}`,
        }),
      };
    }

    /**
     * A budget below what `system` + the tool schemas cost on their own can never
     * be met by summarising: there is no conversation left to drop.
     *
     * Without this check the compactor does the worst possible thing — summarises,
     * still measures over budget, and summarises again on the next provider call.
     * Measured with a 900-token budget and a 1 214-token floor: **18 compactions
     * in one turn**, each paying a model call, each rewriting the conversation,
     * and every one of them reporting `compacted: true` while the request stayed
     * over budget. This is the difference between "compaction ran" and
     * "compaction helped", and only the second one is worth paying for.
     */
    const floor = estimateTokens(system, [], tools);
    if (this.options.maxTokens < floor) {
      return {
        messages,
        report: report({
          reason:
            `budget ${this.options.maxTokens} is below the irreducible cost ` +
            `(system + tool schemas = ${floor} tokens), so compaction cannot help`,
        }),
      };
    }

    // A note from an earlier compaction is not a conversation message to be
    // dropped — it is the only record of everything already dropped. But it must
    // not be *appended* to either: measured on a real run, pinning it produced
    // two stacked notes that contradicted each other ("no modifications made"
    // above "# Handover note … edited src/math.ts"), and the model re-read the
    // file 13 times to find out what was true.
    //
    // So the old note is fed back in as *input* and replaced by a single rewritten
    // note that covers both the earlier work and the newly dropped messages.
    const pinned = messages[0] !== undefined && isSummaryMessage(messages[0]) ? 1 : 0;
    const previousNote =
      pinned === 1
        ? String(messages[0]?.content ?? "")
            .slice(SUMMARY_PREFIX.length)
            .trim()
        : "";

    const cut = chooseCut(messages.slice(pinned), this.options.keepFraction ?? 0.4);
    const adjustedCut = cut <= 0 ? -1 : cut + pinned;
    if (adjustedCut <= 0) {
      return {
        messages,
        report: report({
          reason: "over budget but no safe cut point (nothing after a whole tool round trip)",
        }),
      };
    }

    const dropped = messages.slice(pinned, adjustedCut);
    const kept = messages.slice(adjustedCut);

    let summary: string;
    try {
      summary = (
        await this.options.summarize({
          system: SUMMARY_SYSTEM,
          prompt: summaryPrompt(dropped, previousNote === "" ? undefined : previousNote),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
      ).trim();
    } catch (error) {
      // Not fatal: see decision 2 at the top of this file.
      return {
        messages,
        report: report({
          reason: `summary call failed, sending uncompacted: ${
            error instanceof Error ? error.message : String(error)
          }`,
        }),
      };
    }

    if (summary === "") {
      // An empty summary would still replace real messages with nothing, which
      // is strictly worse than not compacting.
      return {
        messages,
        report: report({ reason: "summary came back empty, keeping the full history" }),
      };
    }

    const next = withSummary(summary, kept);
    const after = await measureTokens(system, next, tools, {
      ...(this.options.counter === undefined ? {} : { counter: this.options.counter }),
    });

    /**
     * Summarising can make the request *bigger*: the note is model output, and a
     * chatty note over a short tool round trip costs more than the two messages
     * it replaced. Measured once at 1 661 → 1 770 tokens. A compaction that is
     * not a net win must be discarded, not shipped — otherwise a loop that asks
     * before every provider call grows the conversation it was meant to shrink.
     */
    if (after.tokens >= measure.tokens) {
      return {
        messages,
        report: report({
          reason:
            `summary did not shrink the request (${measure.tokens} → ${after.tokens} tokens), ` +
            "keeping the full history so the next attempt has the real text",
        }),
      };
    }

    return {
      messages: next,
      report: report({
        compacted: true,
        tokensAfter: after.tokens,
        droppedMessages: dropped.length,
        summary,
        reason: `summarised ${dropped.length} of ${messages.length} messages`,
      }),
    };
  }
}
