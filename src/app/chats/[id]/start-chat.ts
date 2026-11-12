// The ONE client door for "start a new chat" — the history dropdown, the empty
// chat's Private option and character history's "Chat →" all call it, so a
// private start (`private: true`) and its refusals read the same everywhere.

import { apiSend, ApiError } from "@/lib/api-client";
import { chatUrl } from "@/lib/app-urls";
import { characterChatsApi } from "@/lib/api-urls";
import { ChatStartedResponseSchema } from "@/lib/validators";

/** Create a chat for `characterRef` and return its URL. Throws `ApiError`. */
export async function startChat(
  characterRef: string,
  opts: { private?: boolean; cardId?: string } = {},
): Promise<string> {
  // §10 A2: the route projects through `chatToWire`, so `id` IS the ref.
  const data = await apiSend(
    "POST",
    characterChatsApi(characterRef),
    {
      action: "new",
      ...(opts.cardId ? { cardId: opts.cardId } : {}),
      ...(opts.private ? { private: true } : {}),
    },
    ChatStartedResponseSchema,
  );
  return chatUrl(characterRef, data.chat.id);
}

/** What to say next to the control when a start fails. A private start's
 *  403 `private_unavailable` / 409 `private_chat_limit` carry their own server
 *  sentence; anything else is the generic retry line. */
export function startChatErrorMessage(err: unknown, wasPrivate: boolean): string {
  if (
    wasPrivate &&
    err instanceof ApiError &&
    (err.code === "private_unavailable" || err.code === "private_chat_limit")
  ) {
    return err.message;
  }
  return wasPrivate ? "Couldn’t start a private chat. Try again." : "Couldn’t start a new chat. Try again.";
}
