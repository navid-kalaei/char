import type { ChatSession } from "@/lib/chat/chats";
import { applyTemplating } from "@/lib/prompts/templating";

/**
 * Last-message preview for chat lists, plus the "no real interaction yet"
 * flag — a chat holding only the character's opener counts as empty.
 */
export function previewFor(
  chat: Pick<ChatSession, "messages">,
  characterName: string,
  userName: string
): { preview: string; isEmpty: boolean } {
  const userMsg = [...chat.messages]
    .reverse()
    .find((m) => m.role === "user" || m.role === "character");
  const lastUser = chat.messages.find((m) => m.role === "user");
  const isEmpty = !lastUser; // only an opener, no real interaction
  if (!userMsg) return { preview: "", isEmpty };
  const prefix = userMsg.role === "user" ? "You: " : "";
  return {
    preview: `${prefix}${applyTemplating(userMsg.content, characterName, userName)}`,
    isEmpty,
  };
}
