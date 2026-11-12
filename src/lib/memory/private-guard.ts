// "Is this chat private?" for memory code that holds only a chat id. Reads the
// flag scoped by userId and answers through the ONE predicate, `isPrivateChat`.
// Private chats have no server-side memory: nothing is embedded, summarised,
// extracted or queued for them (private-encrypted-chats.md §5.3).

import { and, eq } from "drizzle-orm";
import { db, chat as chatTable } from "@/db/index";
import { isPrivateChat } from "@/lib/chat/private-chat";

/** True when `chatId` is the caller's private chat. A missing/foreign chat is
 *  false (there is nothing to protect, and the callers 404 on their own). */
export async function isChatPrivateById(userId: string, chatId: string): Promise<boolean> {
  const rows = await db
    .select({ private: chatTable.private })
    .from(chatTable)
    .where(and(eq(chatTable.id, chatId), eq(chatTable.userId, userId)))
    .limit(1);
  return isPrivateChat(rows[0]);
}
