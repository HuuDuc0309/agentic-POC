/**
 * Golden SSE capture from the remote 9router, model `ag/claude-sonnet-4-6`.
 *
 * Kept verbatim so the Phase 1 parser can be written against a real wire sample
 * rather than a guessed one. Do not "clean up" this file — its quirks are the
 * point. If it stops parsing, the parser regressed, not the fixture.
 */

export const SSE_TEXT_ONLY = `event: message_start
data: {"type":"message_start","message":{"id":"msg_01","type":"message","role":"assistant","model":"claude-sonnet-4-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":0,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"p"}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ong"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":2007,"output_tokens":91}}

event: message_stop
data: {"type":"message_stop"}

`;

/**
 * Golden SSE capture, model `ag/claude-sonnet-4-6` with one tool available.
 * Note the tool input arrives as `input_json_delta` fragments and must be
 * concatenated before JSON.parse.
 */
export const SSE_TOOL_USE = `event: message_start
data: {"type":"message_start","message":{"id":"msg_02","type":"message","role":"assistant","model":"claude-sonnet-4-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":0,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_vrtx_01YJoJiaALeSA27adA2iYdjG","name":"read_file","input":{}}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"src/index.ts\\"}"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":2565,"output_tokens":58}}

event: message_stop
data: {"type":"message_stop"}

`;

/**
 * Golden SSE capture from combo model `high` (upstream: deepseek-v4.1-flash).
 *
 * Two quirks the normalizer must survive:
 *   1. a `thinking` content block appears even though none was requested;
 *   2. `usage` comes back as zeros on the tool-use path.
 */
export const SSE_COMBO_THINKING = `event: message_start
data: {"type":"message_start","message":{"id":"17b96453-4b51-9c88-aca4-c98fd7dc04e7","type":"message","role":"assistant","model":"deepseek-v4.1-flash","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":0,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"We"}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":" need to read file."}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: content_block_start
data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_a5a3cd151c9e4e8991b1ff1a","name":"read_file","input":{}}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"src/index.ts\\"}"}}

event: content_block_stop
data: {"type":"content_block_stop","index":1}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":0,"output_tokens":0}}

event: message_stop
data: {"type":"message_stop"}

`;

/**
 * Golden non-streaming response: 9router returns OpenAI `chat.completion` when
 * `stream: false` and tools are present, even on the `/v1/messages` endpoint.
 * This is the Q18(b) second path — the adapter must normalize it too.
 */
export const NON_STREAM_OPENAI_SHAPE = {
  id: "chatcmpl--rUHa4hz9rPaug-XwIWRBg",
  object: "chat.completion",
  created: 1795667452,
  model: "gemini-3.8-flash-n",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        reasoning_content: "I should read the file.",
        tool_calls: [
          {
            id: "call_read_file_1795667452511_0",
            type: "function",
            function: { name: "read_file", arguments: '{"path":"src/index.ts"}' },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
  usage: {},
} as const;

/**
 * Golden SSE capture, model `high`, asking for two files in one turn.
 *
 * Captured 2026-11-28 from the real gateway, reducing the Phase 1 open question
 * "does the model ever issue two tool calls in one turn?" to a fixture. It does:
 * a text block at index 0, then `tool_use` at 1 and 2, and `usage.estimated` is
 * true because the upstream is a combo route. Note the two starts arrive
 * back-to-back, *before* either set of arguments.
 */
export const SSE_PARALLEL_TOOL_USE = `event: message_start
data: {"type":"message_start","message":{"id":"b7dd1f6f-4018-90a5-a3eb-08921f8a4c37","type":"message","role":"assistant","model":"deepseek-v4.1-flash","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":0,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I'll read both files"}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" for"}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" you."}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: content_block_start
data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_4b9f57e145d04bf78260cb21","name":"read_file","input":{}}}

event: content_block_start
data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"call_316d1e94581c4943abb78fb2","name":"read_file","input":{}}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"src/math.ts\\"}"}}

event: content_block_stop
data: {"type":"content_block_stop","index":1}

event: content_block_delta
data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"src/greet.ts\\"}"}}

event: content_block_stop
data: {"type":"content_block_stop","index":2}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":2142,"output_tokens":6,"estimated":true}}

event: message_stop
data: {"type":"message_stop"}

`;

/**
 * Golden non-streaming reply from model `high` (combo → deepseek), captured
 * 2026-11-28. Unlike the Gemini-routed `NON_STREAM_OPENAI_SHAPE`, `high` keeps
 * the Anthropic shape on the non-streaming path *and* reports real usage, so
 * both shapes have a real sample behind them.
 */
export const NON_STREAM_ANTHROPIC_TOOL = {
  id: "02c47677-cd54-984b-a15f-a62e57ec6ffa",
  type: "message",
  role: "assistant",
  model: "deepseek-v4.1-flash",
  content: [
    {
      type: "tool_use",
      id: "call_cafa3028c261461daa634cf2",
      name: "read_file",
      input: { path: "src/math.ts" },
    },
  ],
  stop_reason: "tool_use",
  stop_sequence: null,
  usage: { input_tokens: 2296, output_tokens: 42 },
} as const;

/**
 * The body `POST /v1/messages/count_tokens` actually returned on 2026-11-28,
 * despite the request being `stream: false`. The count is inside the
 * `message_start` frame, not a top-level `input_tokens` field.
 */
export const COUNT_TOKENS_SSE = `event: message_start
data: {"type":"message_start","message":{"id":"566a8583-4bbf-998a-98f5-f85bf89669da","type":"message","role":"assistant","model":"deepseek-v4.1-flash","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":37,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

`;

/**
 * Golden quota failure, captured 2026-11-28: HTTP 503 whose body wraps an
 * upstream 429, with `retry-after: 58` on the response and the upstream's own
 * reset time in the body. This is the shape the retry policy has to read.
 */
export const QUOTA_503_BODY = `{"error":{"message":"[antigravity/claude-sonnet-4-6] [429]: {\\n  \\"error\\": {\\n    \\"code\\": 429,\\n    \\"message\\": \\"Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 118h53m40s.\\",\\n    \\"status\\": \\"RESOURCE_EXHAUSTED\\"\\n  }\\n}\\n (reset after 1m 44s)"}}`;

/** A 503 that is really a permanent 404: retrying it would never help. */
export const NOT_FOUND_503_BODY = `{"error":{"message":"[gemini/gemini-3.8-flash-n] [404]: {\\n  \\"error\\": {\\n    \\"code\\": 404,\\n    \\"message\\": \\"models/gemini-3.8-flash-n is not found for API version v1beta\\"\\n  }\\n}\\n (reset after 1m 50s)"}}`;

/** Appends the same error frame to a text capture, for testing failure paths. */
export const SSE_ERROR_MID_STREAM = `${SSE_TEXT_ONLY}event: error
data: {"type":"error","error":{"type":"overloaded_error","message":"Upstream overloaded"}}

`;

/**
 * Text capture with Vietnamese and an emoji, so a test can verify that a
 * multi-byte character split across two TCP chunks survives decoding.
 */
export const SSE_MULTIBYTE = `event: message_start
data: {"type":"message_start","message":{"id":"msg_03","type":"message","role":"assistant","model":"claude-sonnet-4-6","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":10,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Xin chào 👋"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":10,"output_tokens":4}}

event: message_stop
data: {"type":"message_stop"}

`;
