#!/usr/bin/env node
/**
 * CLI entry point. Phase 0 is a stub: it proves the workspace resolves, the
 * env file loads, and the process can talk TS directly (Node 24 type stripping).
 *
 * Phase 1 replaces the body with the raw SSE loop.
 */

const model = process.env.MODEL ?? "(unset)";
const baseUrl = process.env.NINE_ROUTER_BASE_URL ?? "(unset)";
const hasKey = Boolean(process.env.NINE_ROUTER_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN);

console.log("ai-agent — Phase 0 scaffold");
console.log(`  model    : ${model}`);
console.log(`  baseUrl  : ${baseUrl}`);
console.log(`  api key  : ${hasKey ? "present" : "MISSING — copy .env.example to .env"}`);
