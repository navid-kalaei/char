// The transcript a PRIVATE chat's publish sends (`POST COMMUNITY_CHATS_API`
// `transcript`, §11.3): the server cannot read the chat, so the browser hands
// it the decrypted text — exactly what `publishChat` (community/published-chats.ts)
// freezes from a normal chat: visible messages only (hidden excluded), each as
// its ACTIVE swipe (`content` is the selected swipe — the Message invariant
// `content === swipes[swipeId]`), in order, macros left for the server to
// render at freeze time like any other.

import type { Message } from "@/lib/chat/chat-message";
import type { PublishTranscript } from "@/lib/chat/private-chat";

export function publishTranscriptFor(
  messages: readonly Pick<Message, "id" | "role" | "content" | "hidden">[],
  /** Messages that did not decrypt (their `content` is "") — left out, never
   *  published as an empty line. */
  undecryptable: ReadonlySet<string> = new Set(),
): PublishTranscript {
  return messages
    .filter((m) => !m.hidden && !(m.id !== undefined && undecryptable.has(m.id)))
    .map((m) => ({ role: m.role, content: m.content }));
}
