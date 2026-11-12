import type { ChatSession } from "@/lib/chat/chats";
import { isPrivateChat } from "@/lib/chat/private-chat";
import { applyTemplating } from "@/lib/prompts/templating";

/**
 * Last-message preview for chat lists, plus the "no real interaction yet"
 * flag — a chat holding only the character's opener counts as empty.
 */
export function previewFor(
  chat: Pick<ChatSession, "messages" | "private">,
  characterName: string,
  userName: string
): { preview: string; isEmpty: boolean } {
  const userMsg = [...chat.messages]
    .reverse()
    .find((m) => m.role === "user" || m.role === "character");
  const lastUser = chat.messages.find((m) => m.role === "user");
  const isEmpty = !lastUser; // only an opener, no real interaction
  // A private chat's text never leaves the room itself — no list preview.
  if (!userMsg || isPrivateChat(chat)) return { preview: "", isEmpty };
  const prefix = userMsg.role === "user" ? "You: " : "";
  return {
    preview: `${prefix}${applyTemplating(userMsg.content, characterName, userName)}`,
    isEmpty,
  };
}
