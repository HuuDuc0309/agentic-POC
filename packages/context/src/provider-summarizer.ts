/**
 * The provider side of compaction: how a `Summarize` function is actually built.
 *
 * `compactor.ts` deliberately knows nothing about providers — it accepts a
 * `Summarize` callback. This file is where that callback is implemented, and it
 * is the only place in `@ai-agent/context` that imports a `ModelProvider`.
 *
 * Why a sum of events instead of `provider.countTokens` alone:
 *
 *   The summary call is a *turn* — system + one user message — and it needs the
 *   same streaming machinery as any other turn. Reusing `streamTurn` means the
 *   summarizer inherits Phase 2's retry and error policy for free, and inherits
 *   the local `FakeProvider` in tests, so compaction is testable offline.
 *
 * Two hard rules that live here:
 *
 *   - **No tools.** A summarizer that can call `shell_exec` would run commands
 *     with the user out of the loop. The request carries `tools: []`.
 *   - **A floor on max_tokens.** A summary capped at 50 tokens is a summary that
 *     gets cut mid-sentence, and a cut summary still replaces real messages.
 */

import type { ModelProvider, TurnMessage } from "@ai-agent/core";

import { Compactor, type CompactorOptions, type Summarize } from "./compactor.js";

export interface SummarizerConfig {
  model: string;
  /** Ceiling for the note. Raised to at least 256 — see the module comment. */
  maxTokens: number;
}

const MIN_SUMMARY_TOKENS = 256;

export async function summarizeWithProvider(
  provider: ModelProvider,
  request: SummarizerConfig & { system: string; prompt: string; signal?: AbortSignal },
): Promise<string> {
  const messages: TurnMessage[] = [{ role: "user", content: request.prompt }];
  const events = provider.streamTurn({
    model: request.model,
    system: request.system,
    messages,
    tools: [],
    maxTokens: Math.max(request.maxTokens, MIN_SUMMARY_TOKENS),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  });

  let text = "";
  for await (const event of events) {
    if (event.type === "text_delta") text += event.text;
    // `thinking_delta` is dropped on purpose: a combo model emits it
    // unrequested, and it must never end up inside the handover note.
  }
  return text;
}

export interface CreateCompactorOptions {
  model: string;
  maxTokens: number;
  keepFraction?: number;
  summaryMaxTokens?: number;
  /**
   * Ask the gateway for an exact token count.
   *
   * **Off by default, and that is the important decision.** `countTokens` is an
   * HTTP round trip to `/v1/messages/count_tokens`. The loop asks the manager
   * before *every* provider call, so wiring the remote counter in unconditionally
   * doubles the number of requests in a session — paying a network wait to decide
   * whether to save tokens is a poor trade.
   *
   * The local estimate is free and its error is a roughly constant offset
   * (measured ~2 000 tokens here, mostly the structural part of the request).
   * A constant offset does not change *whether* a threshold was crossed unless
   * the budget is set right at the boundary, so the estimate is good enough for
   * a threshold decision. Turn this on when you need to calibrate the threshold.
   */
  remoteCount?: boolean;
}

/**
 * The wiring the CLI uses: a real provider in, a `ContextManager` out.
 *
 * The counter is passed through so the compactor's threshold is based on a real
 * number when the gateway can give one, and its `tokenSource` stays honest when
 * it cannot.
 */
export function createCompactor(
  provider: ModelProvider,
  options: CreateCompactorOptions,
): Compactor {
  const summarize: Summarize = (request) =>
    summarizeWithProvider(provider, {
      model: options.model,
      maxTokens: options.summaryMaxTokens ?? 512,
      system: request.system,
      prompt: request.prompt,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });

  const compactorOptions: CompactorOptions = {
    summarize,
    maxTokens: options.maxTokens,
    ...(options.keepFraction === undefined ? {} : { keepFraction: options.keepFraction }),
    ...(options.remoteCount === true
      ? { counter: (messages, tools) => provider.countTokens(options.model, messages, tools) }
      : {}),
  };
  return new Compactor(compactorOptions);
}
