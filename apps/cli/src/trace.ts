#!/usr/bin/env node

/**
 * Wire inspector — prints every raw SSE frame and every normalized TurnEvent
 * for one prompt, so you can see where the two disagree.
 *
 * Usage:
 *   corepack pnpm trace "Read src/math.ts and explain the bug"
 *   corepack pnpm trace "..." frames     # frames only
 *   corepack pnpm trace "..." events     # events only
 *
 * Nothing here is production code: it exists because "what did the gateway
 * actually send" is the first question when the loop misbehaves, and guessing
 * from documentation wastes more time than printing it.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TurnEvent } from "@ai-agent/core";
import { AgentLoop } from "@ai-agent/core";
import { NineRouterProvider, SseDecoder } from "@ai-agent/providers";

import { readFileTool, writeFileTool } from "./tools.js";

const prompt = process.argv[2] ?? "Say exactly: pong";
const mode = process.argv[3] ?? "both";

const maybeBaseUrl = process.env.NINE_ROUTER_BASE_URL;
const maybeApiKey = process.env.NINE_ROUTER_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN;
if (maybeBaseUrl === undefined || maybeApiKey === undefined) {
  console.error(
    "Missing NINE_ROUTER_BASE_URL / NINE_ROUTER_KEY. Run via `pnpm trace` (loads .env).",
  );
  process.exit(1);
}
// Narrowed once into consts: TypeScript drops narrowing of `let`/module bindings
// inside nested functions, so the narrowed values are copied here.
const baseUrl: string = maybeBaseUrl;
const apiKey: string = maybeApiKey;

const model = process.env.MODEL ?? "ag/claude-sonnet-4-6";
console.log(`model: ${model}\nurl:   ${baseUrl}/v1/messages\nprompt: ${prompt}\n`);

// Tool calls must run where the CLI runs them, or the trace exercises a different
// sandbox than the real agent and every path looks wrong.
const sandboxDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "sandbox");

if (mode !== "events") await showFrames();
if (mode !== "frames") await showEvents();

/** Raw layer: what bytes the gateway sent, grouped into frames. */
async function showFrames(): Promise<void> {
  console.log("── RAW SSE FRAMES ─────────────────────────────────────────\n");
  const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 512,
      stream: true,
      messages: [{ role: "user", content: prompt }],
      tools: [
        {
          name: "read_file",
          description: "Read a file",
          input_schema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    }),
  });

  if (!response.ok || response.body === null) {
    console.error(`HTTP ${response.status}: ${await response.text()}`);
    return;
  }

  const decoder = new SseDecoder();
  const text = new TextDecoder("utf-8", { fatal: false });
  let n = 0;
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    for (const frame of decoder.push(text.decode(chunk, { stream: true }))) {
      n += 1;
      console.log(`#${String(n).padStart(2)}  event=${frame.event}`);
      console.log(`    data=${frame.data}\n`);
    }
  }
  for (const frame of decoder.flush()) {
    n += 1;
    console.log(
      `#${String(n).padStart(2)}  event=${frame.event} (flushed)\n    data=${frame.data}\n`,
    );
  }
  console.log(`total frames: ${n}\n`);
}

/** Normalized layer: what the loop actually consumes. */
async function showEvents(): Promise<void> {
  console.log("── NORMALIZED TurnEvents ──────────────────────────────────\n");
  const provider = new NineRouterProvider({ baseUrl, apiKey });
  const log: TurnEvent[] = [];
  const loop = new AgentLoop({
    provider,
    tools: [readFileTool(), writeFileTool()],
    model,
    system: "You are a coding agent working in a sandbox.",
    maxTokens: 512,
    maxTurns: 3,
    onEvent: (event) => {
      log.push(event);
      if (event.type === "text_delta") return; // too noisy to print per delta
      console.log(JSON.stringify(event));
    },
    onToolStart: (call) =>
      console.log(`  → running tool ${call.name} ${JSON.stringify(call.input).slice(0, 90)}`),
    onToolEnd: (_call, result) =>
      console.log(
        `  ← result${result.is_error ? " (is_error)" : ""}: ${result.content.slice(0, 90)}`,
      ),
  });

  const result = await loop.run([], prompt, sandboxDir);
  console.log(
    `\nevents: ${log.length}  turns: ${result.turns}  stop: ${result.stopReason}\n` +
      `usage: ${JSON.stringify(result.usage)}\n`,
  );
}
