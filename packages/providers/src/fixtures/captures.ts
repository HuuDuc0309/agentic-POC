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
