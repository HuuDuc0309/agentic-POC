/**
 * The agent loop.
 *
 * This is the whole idea of an agent in one `while`: ask the model, run whatever
 * tools it asked for, send the results back, ask again until it stops asking.
 *
 * Design notes (each one is a decision, not a style preference):
 *
 *   - The loop knows `ModelProvider` and `Tool`. It does not know 9router, HTTP,
 *     SSE, or MCP. That is why it is testable offline and portable in Phase 7/10.
 *   - `onEvent` is a callback rather than a returned generator: the caller needs
 *     to print deltas *as they arrive*, which a generator cannot do while the
 *     loop is awaiting a tool.
 *   - A tool that throws becomes an `is_error` tool_result, not a thrown error.
 *     The model is told what went wrong so it can recover. Killing the turn would
 *     make one bad tool call end a whole session.
 *   - A model that never stops calling tools would loop forever. `maxTurns` is the
 *     cheap defence; the real one is that tools must make progress.
 */

import type { ContextManager, ContextReport } from "./context.js";
import { applyEvent, type Draft, finalizeToolInputs, newDraft } from "./events.js";
import type { ToolResultBlock, ToolUseBlock, TurnMessage } from "./messages.js";
import type { ModelProvider, TurnEvent, TurnRequest } from "./provider.js";
import { ToolRegistry } from "./registry.js";
import type { RetryInfo } from "./retry.js";
import type { Tool, ToolContext, ToolSpec } from "./tools.js";
import type { TraceSink } from "./trace.js";

/**
 * How to ask for a turn.
 *
 * Streaming is the default and the primary contract: it shows arguments as they
 * form and reports usage on every upstream. `complete` is opt-in because only
 * the caller knows why the batch path is wanted (exercising the translated
 * OpenAI shape, or a provider that cannot stream).
 */
export type TurnMode = "stream" | "complete";

export interface LoopOptions {
  provider: ModelProvider;
  /**
   * What the agent can do. An array is accepted for tests and one-off loops; it
   * is wrapped in a registry, which is what enforces unique names and makes the
   * published `ToolSpec[]` a single projection instead of a per-call map.
   */
  tools: Tool[] | ToolRegistry;
  model: string;
  system: string;
  maxTokens: number;
  /** Hard ceiling on provider calls per turn. Defaults to 20. */
  maxTurns?: number;
  /**
   * Ceiling on one tool's output, in characters, applied by the loop to every
   * tool including ones from MCP. Defaults to 16_000 (~4k tokens).
   *
   * This is a context budget, so it belongs to the loop: a tool cannot know how
   * much room is left in the conversation, and a `read_file` of a 5k-line file
   * can consume the whole window in one call. Truncation says so in the text —
   * a silently shortened file is a wrong answer the model cannot detect.
   */
  maxToolOutputChars?: number;
  temperature?: number;
  /**
   * Optional memory manager. Called before *every* provider call, not once per
   * user turn.
   *
   * Why before every call: one `run()` can make 20 provider calls, and the
   * conversation grows with each tool result. Deciding only at the top of a turn
   * means the decision is made on the smallest the conversation will ever be —
   * so the big request in the middle of the turn never gets looked at. The cost
   * of this choice is one measurement per call, which is why the default
   * implementation measures locally and only asks the gateway when told to.
   *
   * Absent means no compaction: the loop behaves exactly as it did in Phase 3.
   */
  context?: ContextManager;
  /** `stream` unless the caller asks for the batch path. */
  turnMode?: TurnMode;
  /** Called when a compaction actually replaced messages. */
  onCompact?: (report: ContextReport) => void;
  /** Cancels an in-flight provider request and any running tool. */
  signal?: AbortSignal;
  /** Streamed to the caller as they happen: text, thinking, usage, stop. */
  onEvent?: (event: TurnEvent) => void;
  /** Called before each tool runs — the Phase 5 permission hook lives here. */
  onToolStart?: (call: ToolUseBlock) => void;
  /** Called after a tool returns, success or failure. */
  onToolEnd?: (call: ToolUseBlock, result: ToolResultBlock) => void;
  /**
   * Called when the provider waits before retrying a retryable failure. The
   * return value is not used; this exists so a CLI can say "rate limited, 12s".
   */
  onRetry?: (info: RetryInfo) => void;
  /**
   * Optional sink for a full execution trace: every request, every frame, every
   * event, every tool call. The loop does not care where it goes.
   */
  trace?: TraceSink;
}

export interface LoopResult {
  /**
   * The final conversation, ready to persist in Phase 6.
   *
   * When a compaction fired this is the *shortened* conversation, and the caller
   * must adopt it — the summary is now the only copy of the dropped turns. When
   * none fired it is the caller's history plus this turn, as in Phase 3.
   */
  messages: TurnMessage[];
  /** Text of the last assistant turn — what a CLI prints. */
  text: string;
  /** `stop` reason of the last provider turn. */
  stopReason: string;
  /**
   * Every compaction this turn performed, in order. Empty on a normal run.
   *
   * Returned rather than only traced because the caller has to act on it: a REPL
   * keeps its own `history` array, and a compaction that is not written back is
   * recomputed from the full history on the next turn — paying for the summary
   * twice and never actually shrinking. `context` is the last one, for a log line.
   */
  compactions: ContextReport[];
  /** How many provider calls this turn cost. */
  turns: number;
  /** Last usage figures seen, useful for a trace line. */
  usage: { inputTokens: number; outputTokens: number; estimated: boolean } | null;
  /** Which wire path answered, e.g. `stream` or `complete`. */
  wire: WirePath;
  /** The upstream model that actually answered, when the provider reported one. */
  model: string | null;
}

export type WirePath = "stream" | "complete";

/** Thrown when the model exceeds `maxTurns` without finishing. */
export class LoopLimitError extends Error {
  constructor(turns: number) {
    super(`agent loop hit maxTurns=${turns} without a final answer`);
    this.name = "LoopLimitError";
  }
}

interface AssistantDraft extends Draft {
  /** Kept for the trace only: the block that was open when the stream ended. */
  openIndex: number | null;
}

function newAssistantDraft(): AssistantDraft {
  return { ...newDraft(), openIndex: null };
}

/** See `events.ts`: the event grammar is shared with the batch wire path. */
function applyEventTo(draft: AssistantDraft, event: TurnEvent): void {
  if (event.type === "tool_use_start") draft.openIndex = event.index;
  applyEvent(draft, event);
}

export class AgentLoop {
  private readonly options: LoopOptions;
  private readonly tools: ToolRegistry;

  constructor(options: LoopOptions) {
    this.options = options;
    this.tools =
      options.tools instanceof ToolRegistry ? options.tools : new ToolRegistry(options.tools);
  }

  /**
   * Run one user turn to completion.
   *
   * `history` is copied, not mutated, so the caller can keep its own array and a
   * failed turn does not corrupt the session.
   */
  async run(history: TurnMessage[], userText: string, cwd: string): Promise<LoopResult> {
    const { model, system, maxTokens } = this.options;
    const maxTurns = this.options.maxTurns ?? 20;
    // `session` is what this turn has accumulated *including* the caller's
    // history. The caller's array is never mutated; `session` diverges from it
    // only when a compaction replaces messages, and the caller gets the new
    // version back in `LoopResult.messages`.
    let session: TurnMessage[] = [...history, { role: "user", content: userText }];
    const toolSpecs = this.tools.specs();

    let usage: LoopResult["usage"] = null;
    let turns = 0;
    let answeredBy: string | null = null;
    const compactions: ContextReport[] = [];

    const wire = this.chooseWire();
    const usingComplete = wire === "complete";

    this.trace("run.start", {
      model,
      cwd,
      maxTokens,
      maxTurns,
      historyLength: history.length,
      tools: toolSpecs.map((spec) => spec.name),
      system,
      userText,
      wire,
    });

    while (turns < maxTurns) {
      turns += 1;

      // Compact before *every* provider call, not once per user turn: the
      // request that actually overflows the budget is usually the one after a
      // chain of tool results, mid-turn. A manager that decides nothing changed
      // returns the same array, so the common path adds one local measurement.
      //
      // Reassigning `session` is the whole point: a compaction that is used for
      // the request but not written back would be recomputed on the next call,
      // paying for every summary twice and never actually shrinking anything.
      session = await this.prepareMessages(session, toolSpecs, compactions);

      const request: TurnRequest = {
        model,
        system,
        messages: session,
        tools: toolSpecs,
        maxTokens,
      };
      if (this.options.temperature !== undefined) request.temperature = this.options.temperature;
      if (this.options.signal !== undefined) request.signal = this.options.signal;
      if (this.options.trace !== undefined) request.trace = this.options.trace;
      if (this.options.onRetry !== undefined) request.onRetry = this.options.onRetry;

      // The full outgoing payload, before any provider sees it. This is the
      // single most useful record in the file: it is exactly what the model got.
      // `trace` is stripped first: structuredClone cannot clone a function, and a
      // sink is not part of what goes on the wire anyway.
      const { trace: _sink, onRetry: _retry, ...wireRequest } = request;
      this.trace("request", { turn: turns, wire, request: structuredClone(wireRequest) });

      const draft = newAssistantDraft();
      let stopReason = "other";

      for await (const event of this.turnEvents(request, usingComplete)) {
        // Per-event record. Noisy on purpose: the point is to see the stream.
        this.trace("event", { turn: turns, event });
        if (event.type === "usage") {
          usage = {
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            estimated: event.estimated,
          };
        } else if (event.type === "stop") stopReason = event.reason;
        else if (event.type === "model_info") answeredBy = event.model;
        else applyEventTo(draft, event);
        this.options.onEvent?.(event);
      }

      finalizeToolInputs(draft);
      const assistant: TurnMessage = { role: "assistant", content: draft.blocks };
      // Append to `session`, not to `request.messages`: when a compaction fired,
      // `messages` is the shortened copy. Building the next state on top of the
      // copy would keep the summary AND the full history, growing the file.
      session.push(assistant);
      this.trace("assistant", { turn: turns, stopReason, content: assistant.content });

      const toolCalls = draft.blocks.filter((b): b is ToolUseBlock => b.type === "tool_use");
      if (stopReason !== "tool_use" || toolCalls.length === 0) {
        this.trace("run.end", {
          turns,
          stopReason,
          usage,
          text: textOfLast(session),
          messageCount: session.length,
          wire,
          model: answeredBy,
        });
        return {
          messages: session,
          text: textOfLast(session),
          stopReason,
          turns,
          usage,
          compactions,
          wire,
          model: answeredBy,
        };
      }

      const results: ToolResultBlock[] = [];
      for (const call of toolCalls) {
        results.push(await this.runTool(call, cwd, turns));
      }
      session.push({ role: "user", content: results });
    }

    this.trace("run.limit", { turns, maxTurns });
    throw new LoopLimitError(maxTurns);
  }

  /**
   * `complete` only when the caller asked for it and the provider can do it.
   * Asking for `complete` from a streaming-only provider falls back rather than
   * failing at 2am.
   */
  private chooseWire(): WirePath {
    if (this.options.turnMode !== "complete") return "stream";
    const provider = this.options.provider;
    const canComplete =
      provider.capabilities?.completeTurn === true && typeof provider.completeTurn === "function";
    return canComplete ? "complete" : "stream";
  }

  /**
   * The two wire paths differ only in how many events arrive at once. A
   * non-streaming answer is a batch; replaying it through the same per-event
   * path keeps `applyEvent` the single place that knows the event grammar.
   */
  private async *turnEvents(
    request: TurnRequest,
    usingComplete: boolean,
  ): AsyncGenerator<TurnEvent> {
    const { provider } = this.options;
    if (usingComplete && typeof provider.completeTurn === "function") {
      const batch = await provider.completeTurn(request);
      yield* batch;
      return;
    }
    yield* provider.streamTurn(request);
  }

  private trace(kind: string, data: Record<string, unknown>): void {
    this.options.trace?.record(kind, data);
  }

  /**
   * Ask the memory manager what to send, and record what it decided.
   *
   * Every report is traced, including the ones where nothing happened — the
   * reason string is what tells "under budget" apart from "could not find a safe
   * cut". Only an actual compaction is pushed to `compactions` and announced,
   * because those are the ones a caller must act on.
   */
  private async prepareMessages(
    session: TurnMessage[],
    toolSpecs: ToolSpec[],
    compactions: ContextReport[],
  ): Promise<TurnMessage[]> {
    const context = this.options.context;
    if (context === undefined) return session;

    const result = await context.prepare({
      model: this.options.model,
      system: this.options.system,
      messages: session,
      tools: toolSpecs,
      ...(this.options.signal === undefined ? {} : { signal: this.options.signal }),
    });

    this.trace("context", { report: { ...result.report, summary: undefined } });
    if (!result.report.compacted) return session;

    compactions.push(result.report);
    this.trace("context.compacted", {
      tokensBefore: result.report.tokensBefore,
      tokensAfter: result.report.tokensAfter,
      droppedMessages: result.report.droppedMessages,
      tokenSource: result.report.tokenSource,
    });
    this.options.onCompact?.(result.report);
    return result.messages;
  }

  private async runTool(call: ToolUseBlock, cwd: string, turn: number): Promise<ToolResultBlock> {
    this.options.onToolStart?.(call);
    const startedAt = Date.now();
    this.trace("tool.start", { turn, name: call.name, id: call.id, input: call.input });

    let block: ToolResultBlock;
    const tool = this.tools.get(call.name);
    if (tool === undefined) {
      // The model asked for a tool that does not exist. Telling it is better than
      // throwing: it usually retries with a real tool name.
      block = {
        type: "tool_result",
        tool_use_id: call.id,
        content: `Unknown tool "${call.name}". Available: ${this.tools.names().join(", ")}`,
        is_error: true,
      };
    } else {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      this.options.signal?.addEventListener("abort", onAbort, { once: true });
      const context: ToolContext = { cwd, signal: controller.signal };
      try {
        const result = await tool.execute(call.input, context);
        const content = this.fitOutput(result.content);
        block = {
          type: "tool_result",
          tool_use_id: call.id,
          content,
          ...(result.isError === true ? { is_error: true } : {}),
        };
      } catch (error) {
        block = {
          type: "tool_result",
          tool_use_id: call.id,
          content: `Tool "${call.name}" threw: ${error instanceof Error ? error.message : String(error)}`,
          is_error: true,
        };
      } finally {
        this.options.signal?.removeEventListener("abort", onAbort);
      }
    }

    this.trace("tool.end", {
      turn,
      name: call.name,
      id: call.id,
      content: block.content,
      isError: block.is_error === true,
      // Measured, not estimated: Phase 3 records how long each tool actually took
      // so a later decision to run tools concurrently has data behind it.
      durationMs: Date.now() - startedAt,
    });
    this.options.onToolEnd?.(call, block);
    return block;
  }

  /**
   * Keep one tool's output inside the context budget.
   *
   * The head is kept and the notice says how much was dropped. Truncating
   * silently would hand the model a file that looks complete but is not — the
   * worst failure mode, because the model then "fixes" code it never saw. The
   * head is a defensible default: for a search, the first hits are the relevant
   * ones; for a file, it at least starts at the beginning.
   */
  private fitOutput(content: string): string {
    const limit = this.options.maxToolOutputChars ?? 16_000;
    if (content.length <= limit) return content;
    const kept = content.slice(0, limit);
    const dropped = content.length - limit;
    return (
      `${kept}\n… [truncated ${dropped} of ${content.length} chars. ` +
      "Read a narrower range or search for the part you need.]"
    );
  }
}

function textOfLast(messages: TurnMessage[]): string {
  const last = messages.at(-1);
  if (last === undefined || last.role !== "assistant") return "";
  if (typeof last.content === "string") return last.content;
  return last.content
    .filter((block) => block.type === "text")
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
}
