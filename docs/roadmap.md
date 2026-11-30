# Roadmap

Learning project for agentic AI. One runtime, built three times at three levels of
abstraction (raw loop → provider layer → Claude Agent SDK), plus real MCP servers.

**Budget:** 31h — Mon–Fri × 3h, Sat + Sun × 8h.

**Rule for every phase:** end the day at something that runs. If a phase overruns,
cut from Phase 9/10/11 — they sit behind Phase 8, so losing them breaks nothing earlier.

## Architecture

```
              ┌─────────────────────────────────────────┐
              │ apps/cli   REPL + 1-shot, /model /trace │
              └───────────────┬─────────────────────────┘
                              │
    ┌─────────────────────────┼───────────────────────────┐
    │         packages/core   AgentLoop                    │
    │   ┌───────────┐ ┌───────────┐ ┌──────────────┐       │
    │   │ToolRegistry│ │permissions│ │session + trace│      │
    │   └───────────┘ └───────────┘ └──────────────┘       │
    └──────────┬──────────────────────────┬───────────────┘
               │                          │
    ┌──────────▼──────────┐     ┌─────────▼──────────┐
    │ packages/providers  │     │   packages/mcp     │
    │  ModelProvider      │     │  client (stdio,http)│
    │   ├─ nineRouter     │     │  server helpers    │
    │   ├─ fake (tests)   │     └─────────┬──────────┘
    │   └─ claude-sdk     │               │
    └─────────────────────┘     ┌─────────▼──────────┐
               │                │ servers/fs-mcp     │
    ┌──────────▼──────────┐     │ 4 tools, 1 resource│
    │ packages/context    │     │ 1 prompt, stdio+http│
    │ history + compaction│     └────────────────────┘
    └─────────────────────┘

    packages/tools  ── 6 built-in tools (read/list/search/edit/write/shell)
                       registered like MCP tools will be, so `core` stays
                       free of filesystem knowledge
```

`core` never imports `providers`. That is the whole boundary: the loop knows
`ModelProvider`, not 9router.

## Phases

| # | Phase | h | Deliverable |
|---|---|---|---|
| 0 | Scaffold | 2 | ✅ `pnpm test` green, 6 packages resolve, seed repo in `sandbox/` |
| 1 | Raw SSE loop | 3.5 | ✅ `pnpm agent "..."` answers by calling 2 hardcoded tools |
| 2 | Provider layer | 3 | ✅ Offline tests; `high` streams and completes |
| 3 | Tool registry + 6 tools | 3.5 | ✅ Agent fixed the seeded bug in `sandbox/` (3/3 tests); trace shows 5–6 tool calls (it depends on how many files the model chooses to read) |
| 4 | Context + compaction | 2.5 | ✅ Compaction fired twice on a real run (1 947 → 1 809, 2 185 → 1 921 tokens) and the agent still fixed the bug, 3/3 tests. Documented failure: a budget below the 1 214-token floor compacted 18× in one turn |
| 5 | Permissions + hooks | 2.5 | `shell_exec` blocked until approved |
| 6 | Session + trace + evals | 2.5 | `--resume` continues; `pnpm eval` runs 5 tasks |
| 7 | MCP client | 2.5 | Same task, MCP tool instead of built-in tool |
| 8 | MCP server `fs-mcp` | 3 | Postman calls your server |
| 9 | HTTP + Docker + Claude Code host | 2.5 | Server in a container, used by Claude Code |
| 10 | Claude Agent SDK rebuild | 1.5 | Same task, 2 implementations, `docs/compare-raw-vs-sdk.md` |
| 11 | Subagents + wrap-up | 1 | Agent spawns an agent |

## Known constraints (measured, not assumed)

- **9router `high` is a combo.** It routes to `deepseek-v4.1-flash` here, emits
  `thinking` blocks nobody asked for, and reports `usage: 0` on the tool-use path.
  *(Phase 1 re-measured: on 2026-11-27 `high` returned real usage, 2561/58. The
  zero-usage behaviour depends on which upstream it routes to, so never trust the
  absolute numbers — the `estimated` flag is the only stable signal.)* The loop
  now records `model_info`, so the real upstream is visible instead of guessed.
- **`count_tokens` answers with SSE, not JSON.** `POST /v1/messages/count_tokens`
  returns `event: message_start` + `data: {"message":{"usage":{"input_tokens":N}}}`.
  `parseTokenCount` reads the frame; the `chars/4` fallback stays for the day a
  combo route fails.
  *(Phase 1 recorded `{"input_tokens": 3}` — that was `response.json()` silently
  landing in the `catch` of an estimator, not the endpoint's real reply.)*
- **`tool_use.id` survives the round trip.** Sending the same id back with a
  `tool_result` is accepted; the id is not rewritten between turns.
- **`stream: false` has two shapes, decided by the route.** `high` returns
  Anthropic `message` (real usage); Gemini-routed models return OpenAI
  `chat.completion` with `tool_calls[].function.arguments` as a JSON *string*.
  `normalizeCompletion` folds both into the same `TurnEvent` list.
- **`usage` is on the non-streaming body too** (`usage.input_tokens/output_tokens`
  in either shape), and can carry `"estimated": true` when the route guesses.
- **Rate limits arrive as 503 wrapping an upstream 429**, with `retry-after` on
  the response and `(reset after 1m 44s)` in the body. A 503 "model not found"
  body looks identical at the status line — read the quoted `[status]` in the body
  before deciding to retry.
- **`ag/claude-sonnet-4-6` is quota-blocked upstream** (as of 2026-11-28:
  `RESOURCE_EXHAUSTED`, reset ~118h). The combo `high` is the usable model; when
  it rate-limits, wait and retry rather than switching.
- **The combo emits parallel tool calls.** Measured: text at index 0, two
  `tool_use` blocks at indices 1 and 2 in a single turn, each with its own
  arguments. `SSE_PARALLEL_TOOL_USE` keeps the capture.
- **Tool results have a 16 000-char budget, and the model is told when it is hit.**
  Enforced in `AgentLoop` (`maxToolOutputChars`), not per tool, so MCP tools added
  in Phase 7 inherit it. *(Phase 3 measured: the largest real tool result was 478
  chars — the budget has never fired on a real run, only in tests.)*
- **Tools run sequentially, on purpose.** Two parallel edits to one file corrupt
  it, and Phase 5 needs a per-tool permission prompt. `tool.end.durationMs` is
  recorded so a later phase can decide with data: on `high`, a 5-call turn spent
  164 ms in `shell_exec` and 2–10 ms in each file tool.
- **Compaction has a floor you cannot summarise below.** `system` + the 6 tool
  schemas is ~1 214 tokens on this repo. A `CONTEXT_MAX_TOKENS` under that turns
  compaction into a loop: measured 18 summaries in one turn, every one paying a
  model call and none getting under budget. The compactor now refuses and says
  why. The floor rises with every tool added, so a budget calibrated today will
  stop working in Phase 7.
- **A summary is a model's account of evidence, and it can be both wrong and
  bigger than what it replaced.** Three guards, each from a measured failure:
  discard a note that does not shrink the request (measured 1 661 → 1 770);
  rewrite an earlier note instead of stacking a second one on top (stacking
  produced two contradictory notes and the model re-read `src/math.ts` 13 times);
  never flatten a `tool_use` block into the note's text (that orphans the
  matching `tool_result` and the API rejects the conversation).
- **`shell_exec` uses an allowlist, and `npm run <script>` is a known hole.**
  The prefix is allowed, the script body is whatever `package.json` says. Fine
  for our own fixture; Phase 5's permission layer must close it.
- The remote gateway at `160.187.229.104:20128` is plain HTTP, bind `0.0.0.0`.
  Fine for learning; never put a real key in git.
- **`corepack enable` needs admin on this machine.** `C:\Program Files\nodejs` is
  not writable, so the shims cannot be installed. Use `corepack pnpm <script>`
  instead; it resolves `packageManager` from `package.json` and works without shims.

## Done per phase

`docs/phases/NN-name.md` with exactly four sections — Mục tiêu / Cái đã học /
Cái còn bí ẩn / Lệnh demo — then `pnpm test` green, commit, `git tag phase-N`.

"Cái còn bí ẩn" is the important one. It is the input to the day-7 wrap-up.