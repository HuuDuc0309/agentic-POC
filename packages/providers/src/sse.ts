/**
 * SSE (Server-Sent Events) decoding — the raw layer.
 *
 * Why hand-written: Phase 1 is about seeing the wire format, not hiding it behind
 * an SDK. The two things that bite everyone here:
 *
 *   1. TCP chunks do not align with SSE frames. A `read()` can stop in the middle
 *      of `data:` or between `\r` and `\n`. The decoder must keep the leftovers.
 *   2. A frame ends at a *blank line*, not at every `data:` line. Multi-line
 *      `data:` is joined with `\n` before it is handed to JSON.parse.
 *
 * The decoder is separated from the stream reader so tests can push one byte at
 * a time and prove the buffering is correct without starting a server.
 */

export interface SseFrame {
  /** Defaults to `"message"` when the frame has no `event:` line (e.g. OpenAI). */
  event: string;
  /** All `data:` lines joined with `\n`. Empty string when the frame had none. */
  data: string;
  id?: string;
  retry?: number;
}

const DEFAULT_EVENT = "message";

interface PendingFrame {
  event: string | undefined;
  data: string[];
  id: string | undefined;
  retry: number | undefined;
}

function emptyPending(): PendingFrame {
  return { event: undefined, data: [], id: undefined, retry: undefined };
}

export class SseDecoder {
  private buffer = "";
  private pending: PendingFrame = emptyPending();

  /** Feed a text chunk; returns every frame that became complete. */
  push(chunk: string): SseFrame[] {
    this.buffer += chunk;
    const frames: SseFrame[] = [];
    for (let line = this.extractLine(); line !== null; line = this.extractLine()) {
      const frame = this.acceptLine(line);
      if (frame !== null) frames.push(frame);
    }
    return frames;
  }

  /**
   * End of stream. Emits a trailing line with no terminator (some servers omit
   * the final newline) and any frame still waiting for its blank line.
   */
  flush(): SseFrame[] {
    const frames: SseFrame[] = [];
    // The held-back CR turns out to have been a terminator after all.
    if (this.buffer.endsWith("\r")) this.buffer = this.buffer.slice(0, -1);
    if (this.buffer.length > 0) {
      const line = this.buffer;
      this.buffer = "";
      const frame = this.acceptLine(line);
      if (frame !== null) frames.push(frame);
    }
    const frame = this.dispatch();
    if (frame !== null) frames.push(frame);
    return frames;
  }

  /**
   * Returns the next complete line without its terminator, or null when more
   * bytes are needed. Handles `\n`, `\r\n` and lone `\r`. A trailing `\r` is
   * always treated as incomplete: it may be the first half of `\r\n`.
   */
  private extractLine(): string | null {
    for (let i = 0; i < this.buffer.length; i++) {
      const ch = this.buffer[i];
      if (ch === "\n") {
        const line = this.buffer.slice(0, i);
        this.buffer = this.buffer.slice(i + 1);
        return line;
      }
      if (ch === "\r") {
        if (i === this.buffer.length - 1) return null;
        const line = this.buffer.slice(0, i);
        this.buffer =
          this.buffer[i + 1] === "\n" ? this.buffer.slice(i + 2) : this.buffer.slice(i + 1);
        return line;
      }
    }
    return null;
  }

  /** Returns a frame when the line closes one (i.e. is blank). */
  private acceptLine(line: string): SseFrame | null {
    if (line === "") return this.dispatch();
    if (line.startsWith(":")) return null; // comment / keep-alive

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1); // exactly one leading space is stripped

    switch (field) {
      case "event":
        this.pending.event = value;
        break;
      case "data":
        this.pending.data.push(value);
        break;
      case "id":
        this.pending.id = value;
        break;
      case "retry": {
        const n = Number(value);
        if (Number.isInteger(n)) this.pending.retry = n;
        break;
      }
      default:
        // Unknown fields are ignored, per the SSE spec.
        break;
    }
    return null;
  }

  private dispatch(): SseFrame | null {
    const pending = this.pending;
    this.pending = emptyPending();

    const hasData = pending.data.length > 0;
    const hasEvent = pending.event !== undefined;
    if (!hasData && !hasEvent) return null; // a lone blank line between frames

    const frame: SseFrame = {
      event: pending.event ?? DEFAULT_EVENT,
      data: pending.data.join("\n"),
    };
    if (pending.id !== undefined) frame.id = pending.id;
    if (pending.retry !== undefined) frame.retry = pending.retry;
    return frame;
  }
}

/**
 * Read an HTTP response body as SSE frames.
 *
 * `TextDecoder(..., { stream: true })` is not optional: one multi-byte character
 * (Vietnamese text, emoji) can be split across two chunks, and decoding each
 * chunk independently would corrupt it.
 */
export async function* parseSseStream(
  body: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<SseFrame> {
  const decoder = new SseDecoder();
  const text = new TextDecoder("utf-8");

  for await (const chunk of body) {
    const decoded = typeof chunk === "string" ? chunk : text.decode(chunk, { stream: true });
    yield* decoder.push(decoded);
  }
  yield* decoder.push(text.decode());
  yield* decoder.flush();
}

/** Wrap a web ReadableStream as an AsyncIterable without relying on lib.dom types. */
export async function* readBody(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value !== undefined) yield value;
    }
  } finally {
    reader.releaseLock();
  }
}
