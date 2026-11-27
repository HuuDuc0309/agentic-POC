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

import type { ContentBlock, ToolResultBlock, ToolUseBlock, TurnMessage } from "./messages.js";
import type { ModelProvider, TurnEvent, TurnRequest } from "./provider.js";
import type { Tool, ToolContext } from "./tools.js";
import type { TraceSink } from "./trace.js";

export interface LoopOptions {
  provider: ModelProvider;
  tools: Tool[];
  model: string;
  system: string;
  maxTokens: number;
  /** Hard ceiling on provider calls per turn. Defaults to 20. */
  maxTurns?: number;
  temperature?: number;
  /** Cancels an in-flight provider request and any running tool. */
  signal?: AbortSignal;
  /** Streamed to the caller as they happen: text, thinking, usage, stop. */
  onEvent?: (event: TurnEvent) => void;
  /** Called before each tool runs — the Phase 5 permission hook lives here. */
  onToolStart?: (call: ToolUseBlock) => void;
  /** Called after a tool returns, success or failure. */
  onToolEnd?: (call: ToolUseBlock, result: ToolResultBlock) => void;
  /**
   * Optional sink for a full execution trace: every request, every frame, every
   * event, every tool call. The loop does not care where it goes.
   */
  trace?: TraceSink;
}

export interface LoopResult {
  /** The final conversation, ready to persist in Phase 6. */
  messages: TurnMessage[];
  /** Text of the last assistant turn — what a CLI prints. */
  text: string;
  /** `stop` reason of the last provider turn. */
  stopReason: string;
  /** How many provider calls this turn cost. */
  turns: number;
  /** Last usage figures seen, useful for a trace line. */
  usage: { inputTokens: number; outputTokens: number; estimated: boolean } | null;
}

/** Thrown when the model exceeds `maxTurns` without finishing. */
export class LoopLimitError extends Error {
  constructor(turns: number) {
    super(`agent loop hit maxTurns=${turns} without a final answer`);
    this.name = "LoopLimitError";
  }
}

interface AssistantDraft {
  blocks: ContentBlock[];
  openIndex: number | null;
  jsonByIndex: Map<number, string>;
}

function newDraft(): AssistantDraft {
  return { blocks: [], openIndex: null, jsonByIndex: new Map() };
}

/**
 * Convert one provider turn's `TurnEvent`s into assistant content blocks.
 *
 * Order of operations matters: fragments are accumulated per index and parsed
 * only when the block closes. Parsing per-fragment would fail on every call,
 * because a fragment is almost never valid JSON by itself.
 */
function applyEvent(draft: AssistantDraft, event: TurnEvent): void {
  switch (event.type) {
    case "text_delta": {
      const last = draft.blocks.at(-1);
      if (last?.type === "text") last.text += event.text;
      else draft.blocks.push({ type: "text", text: event.text });
      return;
    }
    case "thinking_delta": {
      const last = draft.blocks.at(-1);
      if (last?.type === "thinking") last.thinking += event.thinking;
      else draft.blocks.push({ type: "thinking", thinking: event.thinking });
      return;
    }
    case "tool_use_start": {
      draft.blocks.push({ type: "tool_use", id: event.id, name: event.name, input: {} });
      draft.openIndex = event.index;
      draft.jsonByIndex.set(event.index, "");
      return;
    }
    case "tool_use_delta": {
      draft.jsonByIndex.set(
        event.index,
        (draft.jsonByIndex.get(event.index) ?? "") + event.partialJson,
      );
      return;
    }
    case "usage":
    case "stop":
      return;
  }
}

/** Parse accumulated JSON for each tool block. Empty input is `{}`, not an error. */
function finalizeToolInputs(draft: AssistantDraft): void {
  const toolBlocks = draft.blocks.filter((b): b is ToolUseBlock => b.type === "tool_use");
  // The provider numbers blocks by index across all block types, so pair the
  // tool blocks with their fragments in the order both arrived.
  const indices = [...draft.jsonByIndex.keys()].sort((a, b) => a - b);
  toolBlocks.forEach((block, i) => {
    const index = indices[i];
    const raw = index === undefined ? "" : (draft.jsonByIndex.get(index) ?? "");
    if (raw.trim() === "") {
      block.input = {};
      return;
    }
    try {
      block.input = JSON.parse(raw);
    } catch {
      // A malformed fragment is a model bug, not a crash. Record it in the tool
      // result path below by leaving input empty; validation will reject it.
      block.input = {};
    }
  });
}

export class AgentLoop {
  private readonly options: LoopOptions;
  private readonly toolsByName: Map<string, Tool>;

  constructor(options: LoopOptions) {
    this.options = options;
    this.toolsByName = new Map(options.tools.map((tool) => [tool.name, tool]));
  }

  /**
   * Run one user turn to completion.
   *
   * `history` is copied, not mutated, so the caller can keep its own array and a
   * failed turn does not corrupt the session.
   */
  async run(history: TurnMessage[], userText: string, cwd: string): Promise<LoopResult> {
    const { provider, tools, model, system, maxTokens } = this.options;
    const maxTurns = this.options.maxTurns ?? 20;
    const messages: TurnMessage[] = [...history, { role: "user", content: userText }];
    const toolSpecs = tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }));

    let usage: LoopResult["usage"] = null;
    let turns = 0;

    this.trace("run.start", {
      model,
      cwd,
      maxTokens,
      maxTurns,
      historyLength: history.length,
      tools: toolSpecs.map((spec) => spec.name),
      system,
      userText,
    });

    while (turns < maxTurns) {
      turns += 1;
      const request: TurnRequest = { model, system, messages, tools: toolSpecs, maxTokens };
      if (this.options.temperature !== undefined) request.temperature = this.options.temperature;
      if (this.options.signal !== undefined) request.signal = this.options.signal;
      if (this.options.trace !== undefined) request.trace = this.options.trace;

      // The full outgoing payload, before any provider sees it. This is the
      // single most useful record in the file: it is exactly what the model got.
      // `trace` is stripped first: structuredClone cannot clone a function, and a
      // sink is not part of what goes on the wire anyway.
      const { trace: _sink, ...wireRequest } = request;
      this.trace("request", { turn: turns, request: structuredClone(wireRequest) });

      const draft = newDraft();
      let stopReason = "other";

      for await (const event of provider.streamTurn(request)) {
        // Per-event record. Noisy on purpose: the point is to see the stream.
        this.trace("event", { turn: turns, event });
        if (event.type === "usage") {
          usage = {
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            estimated: event.estimated,
          };
        } else if (event.type === "stop") stopReason = event.reason;
        else applyEvent(draft, event);
        this.options.onEvent?.(event);
      }

      finalizeToolInputs(draft);
      const assistant: TurnMessage = { role: "assistant", content: draft.blocks };
      messages.push(assistant);
      this.trace("assistant", { turn: turns, stopReason, content: assistant.content });

      const toolCalls = draft.blocks.filter((b): b is ToolUseBlock => b.type === "tool_use");
      if (stopReason !== "tool_use" || toolCalls.length === 0) {
        this.trace("run.end", {
          turns,
          stopReason,
          usage,
          text: textOfLast(messages),
          messageCount: messages.length,
        });
        return { messages, text: textOfLast(messages), stopReason, turns, usage };
      }

      const results: ToolResultBlock[] = [];
      for (const call of toolCalls) {
        results.push(await this.runTool(call, cwd, turns));
      }
      messages.push({ role: "user", content: results });
    }

    this.trace("run.limit", { turns, maxTurns });
    throw new LoopLimitError(maxTurns);
  }

  private trace(kind: string, data: Record<string, unknown>): void {
    this.options.trace?.record(kind, data);
  }

  private async runTool(call: ToolUseBlock, cwd: string, turn: number): Promise<ToolResultBlock> {
    this.options.onToolStart?.(call);
    this.trace("tool.start", { turn, name: call.name, id: call.id, input: call.input });

    let block: ToolResultBlock;
    const tool = this.toolsByName.get(call.name);
    if (tool === undefined) {
      // The model asked for a tool that does not exist. Telling it is better than
      // throwing: it usually retries with a real tool name.
      block = {
        type: "tool_result",
        tool_use_id: call.id,
        content: `Unknown tool "${call.name}". Available: ${[...this.toolsByName.keys()].join(", ")}`,
        is_error: true,
      };
    } else {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      this.options.signal?.addEventListener("abort", onAbort, { once: true });
      const context: ToolContext = { cwd, signal: controller.signal };
      try {
        const result = await tool.execute(call.input, context);
        block = {
          type: "tool_result",
          tool_use_id: call.id,
          content: result.content,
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
    });
    this.options.onToolEnd?.(call, block);
    return block;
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
