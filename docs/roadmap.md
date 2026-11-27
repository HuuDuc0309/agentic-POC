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
```

`core` never imports `providers`. That is the whole boundary: the loop knows
`ModelProvider`, not 9router.

## Phases

| # | Phase | h | Deliverable |
|---|---|---|---|
| 0 | Scaffold | 2 | ✅ `pnpm test` green, 6 packages resolve, seed repo in `sandbox/` |
| 1 | Raw SSE loop | 3.5 | ✅ `pnpm agent "..."` answers by calling 2 hardcoded tools |
| 2 | Provider layer | 3 | Offline tests; both `high` and `ag/claude-sonnet-4-6` work |
| 3 | Tool registry + 6 tools | 3.5 | Agent fixes the seeded bug in `sandbox/` |
| 4 | Context + compaction | 2.5 | 30-turn conversation, `/trace` shows the compaction |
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
  Use `ag/claude-sonnet-4-6` when debugging the loop.
  *(Phase 1 re-measured: on 2026-11-27 `high` returned real usage, 2561/58. The
  zero-usage behaviour depends on which upstream it routes to, so never trust the
  absolute numbers — the `estimated` flag is the only stable signal.)*
- **`count_tokens` works on this gateway** for both models and returns
  `{"input_tokens": N}`. Still guarded by a `chars/4` fallback because a combo
  model has no single stable upstream.
- **`tool_use.id` survives the round trip.** Sending the same id back with a
  `tool_result` is accepted; the id is not rewritten between turns.
- **`stream: false` + tools returns OpenAI `chat.completion`** from the
  `/v1/messages` endpoint. Both shapes are normalized in Phase 2.
- **`usage` only exists on the streaming path** (`message_delta`), and can carry
  `"estimated": true`.
- The remote gateway at `160.187.229.104:20128` is plain HTTP, bind `0.0.0.0`.
  Fine for learning; never put a real key in git.
- **`corepack enable` needs admin on this machine.** `C:\Program Files\nodejs` is
  not writable, so the shims cannot be installed. Use `corepack pnpm <script>`
  instead; it resolves `packageManager` from `package.json` and works without shims.

## Done per phase

`docs/phases/NN-name.md` with exactly four sections — Mục tiêu / Cái đã học /
Cái còn bí ẩn / Lệnh demo — then `pnpm test` green, commit, `git tag phase-N`.

"Cái còn bí ẩn" is the important one. It is the input to the day-7 wrap-up.