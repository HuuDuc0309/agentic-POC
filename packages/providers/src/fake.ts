/**
 * Deterministic providers for tests.
 *
 * `FakeProvider` is the reason `core` never imports `providers`: the loop can be
 * tested turn by turn, offline, with no key and no network. `vitest.config.ts`
 * sets `AI_AGENT_TEST=1`; the real provider is never constructed in tests.
 */

import type { ModelProvider, ToolSpec, TurnEvent, TurnMessage, TurnRequest } from "@ai-agent/core";

export class FakeProvider implements ModelProvider {
  readonly id = "fake";

  /** One entry per `streamTurn` call, consumed in order. */
  private readonly script: TurnEvent[][];
  private callCount = 0;

  /** What the loop actually sent, so tests can assert on the conversation. */
  readonly requests: TurnRequest[] = [];

  constructor(script: TurnEvent[][]) {
    this.script = script;
  }

  get calls(): number {
    return this.callCount;
  }

  async *streamTurn(request: TurnRequest): AsyncIterable<TurnEvent> {
    this.requests.push(structuredClone(request));
    const events = this.script[this.callCount];
    this.callCount += 1;
    if (events === undefined) {
      throw new Error(`FakeProvider: no scripted turn #${this.callCount}`);
    }
    for (const event of events) yield event;
  }

  async countTokens(_model: string, messages: TurnMessage[], tools: ToolSpec[]): Promise<number> {
    return Math.ceil((JSON.stringify(messages).length + JSON.stringify(tools).length) / 4);
  }
}
