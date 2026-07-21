// Char chat → SillyTavern .jsonl. The inverse of st-jsonl.ts, and the "no lock-in"
// half of the feature: what comes out here must go back into a real SillyTavern.
//
// ── What ST actually requires (read from the container's own import handler,
//    src/endpoints/chats.js, not guessed) ──
//
//   if (format === 'jsonl') {
//       const jsonData = JSON.parse(lines[0]);
//       if (!(jsonData.user_name !== undefined ||
//             jsonData.name !== undefined ||
//             jsonData.chat_metadata !== undefined)) → reject
//       … otherwise the file is stored VERBATIM …
//   }
//
// So the bar is: line 1 must be JSON carrying at least one of those three keys. We
// emit ST's own canonical header shape (`{chat_metadata, user_name, character_name}`
// — the literal object ST writes in importOobaChat) and then one message per line,
// exactly as ST persists them (`chatData.map(m => JSON.stringify(m)).join('\n')`).
//
// ── The one field we must NOT emit: `chat_metadata.integrity` ──
//
// ST's trySaveChat() runs checkChatIntegrity() whenever the chat carries an
// integrity slug, and THROWS IntegrityMismatchError when it doesn't match the file
// it's saving over. Emitting a slug we invented would hand the user a chat that ST
// imports fine and then refuses to save. So the header carries no integrity slug and
// ST simply skips the check.
//
// This is a SEPARATE serializer from src/lib/chat-export.ts on purpose. That one is
// the ADMIN export: it carries usage rollups, per-message `generations`, model names,
// token counts, and the acting admin's identity. None of that belongs in a file a
// user downloads about themselves — different audience, different document.

import type { z } from "zod";
import type { ChatMessage } from "@/lib/chat/chats";
import type { StHeaderSchema, StMessageSchema } from "@/lib/chat-import/st-jsonl";

export interface StExportOptions {
  /** Display name for the character's messages (ST's per-message `name`). */
  characterName: string;
  /** Display name for the user's messages — the active persona, or "You". */
  userName: string;
  /** Char's per-chat author's note → ST's `chat_metadata.note_prompt`. */
  authorsNote: string;
  /** Chat creation time (epoch ms), for the header's create_date. */
  createdAt: number;
}

/** ST's message line. Field order matches what ST itself writes, for a clean diff.
 *
 *  This is NOT the same type as st-jsonl.ts's `StMessageSchema` and can't be: the
 *  READER is deliberately loose (`unknown` flags, everything optional) so one odd
 *  field can't cost a stranger's message, while the WRITER must emit ST's exact
 *  canonical shape. What they must share is assignability — see StMessageOut. */
interface StMessageLine {
  name: string;
  is_user: boolean;
  is_system: boolean;
  send_date: string;
  mes: string;
  extra: Record<string, never>;
  swipes?: string[];
  swipe_id?: number;
}

interface StHeaderLine {
  user_name: string;
  character_name: string;
  create_date: string;
  chat_metadata: { note_prompt?: string };
}

// The drift guard for the round-trip this file's header promises. Every line we WRITE
// is additionally constrained to be a line OUR OWN READER accepts — change a field's
// type on either side and construction below stops compiling, instead of the export
// quietly ceasing to re-import. (`create_date` is writer-only on purpose: the reader
// derives a chat's title from the filename, not the header.)
type StMessageOut = StMessageLine & z.input<typeof StMessageSchema>;
type StHeaderOut = StHeaderLine & z.input<typeof StHeaderSchema>;

/**
 * Serialize one chat to SillyTavern-compatible JSONL.
 *
 * Pure — no DB, no IO. The caller resolves the names and is responsible for having
 * already proven the chat belongs to the session user.
 */
export function toStJsonl(messages: ChatMessage[], opts: StExportOptions): string {
  const header: StHeaderOut = {
    user_name: opts.userName,
    character_name: opts.characterName,
    // ST writes ISO-8601 here today; our own reader parses it (and epoch ms, and the
    // legacy "May 5, 2024 1:23pm" form) back out.
    create_date: new Date(opts.createdAt).toISOString(),
    chat_metadata: opts.authorsNote ? { note_prompt: opts.authorsNote } : {},
  };

  const lines: string[] = [JSON.stringify(header)];
  for (const m of messages) {
    const isUser = m.role === "user";
    const line: StMessageOut = {
      name: isUser ? opts.userName : opts.characterName,
      is_user: isUser,
      // Char's `hidden` means "kept out of the prompt" — precisely ST's is_system.
      is_system: m.hidden === true,
      send_date: new Date(m.at).toISOString(),
      mes: m.content,
      // Deliberately empty: `extra` is where ST keeps images, reasoning traces and
      // model metadata. We never imported those (out of scope) and we do not invent
      // them. An empty object is what ST's own importers emit.
      extra: {},
    };
    // Only genuine alternates are emitted. Char stores swipes only when there are
    // ≥2 of them, and `content === swipes[swipe_id]` is an invariant on our side, so
    // this round-trips without any repair needed.
    if (m.swipes && m.swipes.length >= 2) {
      line.swipes = m.swipes;
      line.swipe_id = m.swipe_id ?? 0;
    }
    lines.push(JSON.stringify(line));
  }
  return lines.join("\n");
}
