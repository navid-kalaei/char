// Test helpers for the chat stream wire protocol. The client (use-message-streaming)
// reads res.body as raw text chunks and accumulates them, applying decodeLiveText /
// decodeError from @/lib/inference/protocol. These builders produce that raw stream
// so tests drive the exact bytes the pump would emit — no SSE framing at this layer.
import {
  ERROR_MARKER,
  ERROR_SEP,
  FINAL_MARKER,
  encodeNotice,
  type TruncationNotice,
} from "@/lib/inference/protocol";

const enc = new TextEncoder();

/** A ReadableStream that emits each string as its own Uint8Array chunk, then closes. */
function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ch of chunks) controller.enqueue(enc.encode(ch));
      controller.close();
    },
  });
}

/** A streamable 200 Response from raw text chunks (what the chat message stream — POST /api/chats/[id]/messages — returns). */
export function streamResponse(chunks: string[], init?: ResponseInit): Response {
  return new Response(streamFrom(chunks), { status: 200, ...init });
}

/** The FINAL_MARKER + canonical cleaned reply the server appends once generation ends. */
export function finalChunk(cleaned: string): string {
  return FINAL_MARKER + cleaned;
}

/** A mid-stream classified error payload (HTTP is already 200 by then). */
export function errorChunk(code: string, message: string): string {
  return ERROR_MARKER + code + ERROR_SEP + message;
}

/** The FINAL_MARKER + reply + truncation-notice suffix (§11.19) the pump emits
 * when a non-droppable source was shortened this turn. */
export function finalWithNoticeChunk(cleaned: string, notice: TruncationNotice): string {
  return FINAL_MARKER + cleaned + encodeNotice(notice);
}
