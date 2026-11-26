/**
 * Conversation primitives.
 *
 * These mirror the Anthropic Messages API on purpose: 9router speaks that
 * protocol for `stream: true`, so the internal shape and the wire shape stay
 * close enough that a bug in translation is obvious rather than buried.
 *
 * Named `TurnMessage` (not `Message`) to avoid colliding with the DOM/global
 * `Message` when this is imported into a browser-adjacent context later.
 */

export type Role = "user" | "assistant";

export interface TextBlock {
  type: "text";
  text: string;
}

/**
 * Extended thinking. 9router's combo models (e.g. `high`) emit these even when
 * no thinking budget was requested, so the runtime must accept and drop them
 * rather than crash. See docs/phases/01-raw-loop.md.
 */
export interface ThinkingBlock {
  type: "thinking";
  thinking: string;
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  /** Set when the tool failed. The model is told, so it can recover. */
  is_error?: boolean;
}

export type ContentBlock = TextBlock | ThinkingBlock | ToolUseBlock | ToolResultBlock;

export interface TurnMessage {
  role: Role;
  content: string | ContentBlock[];
}

/** Narrowing helper — avoids `as` casts at every call site. */
export function isToolUseBlock(block: ContentBlock): block is ToolUseBlock {
  return block.type === "tool_use";
}

export function isToolResultBlock(block: ContentBlock): block is ToolResultBlock {
  return block.type === "tool_result";
}

export function isTextBlock(block: ContentBlock): block is TextBlock {
  return block.type === "text";
}

/** Flatten a assistant message's text blocks. Thinking is never included. */
export function textOf(message: TurnMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join("");
}
