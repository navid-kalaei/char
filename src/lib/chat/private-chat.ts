// Private (zero-access) chats — the ONE predicate, and the constants every
// sink shares (docs/roadmap/engineering/private-encrypted-chats.md §5.3).
//
// A private chat's text must never be written or sent anywhere except the
// model call that answers it. Every place that would persist or forward chat
// text — traces, summaries, embeddings, extraction, previews, search, the
// admin viewer, export, publishing, image prompts, logs — branches on
// `isPrivateChat`, and nothing reads `chat.private` directly. A sink that
// forgets is caught by `npm run test:private-chat-leak`, not by review.
//
// Pure and client-safe except `privateChatsEnabled` (server env).

import { truthyEnv } from "@/lib/env-flags";

/** The one read of `chat.private`. Accepts anything carrying the column. */
export function isPrivateChat(chat: { private: boolean } | null | undefined): boolean {
  return chat?.private === true;
}

/** Launch switch (`CHAR_PRIVATE_CHATS`). Off: no NEW private chat can be
 *  created or bought. It never affects reading an existing one. Server-only. */
export function privateChatsEnabled(): boolean {
  return truthyEnv(process.env.CHAR_PRIVATE_CHATS);
}

/** Unadvertised abuse ceiling on private chats per user (owner decision 12). */
export const PRIVATE_CHAT_CEILING = 1000;

/** What a redacted trace/log field holds in place of private chat text. */
export const PRIVATE_REDACTED = "[private]";

/** Error code of every route that refuses to run on a private chat. */
export const PRIVATE_CHAT_CODE = "private_chat";

/** Error code of a managed private turn refused because its model has no
 *  (known) zero-data-retention route. One spelling for the server and the
 *  chat room's error banner. */
export const PRIVATE_MODEL_UNAVAILABLE_CODE = "model_unavailable_private";

/** Whether a managed model can serve a private chat. `unknown` = the provider
 *  roster could not be loaded — a failed load, never shown as "ineligible"
 *  (hygiene rule 13); turns still fail closed on it. */
export const PRIVATE_ELIGIBILITY = ["eligible", "ineligible", "unknown"] as const;
export type PrivateEligibility = (typeof PRIVATE_ELIGIBILITY)[number];

/** The ONE response of a sink route (memory, export, image anchor, token
 *  count…) asked to operate on a private chat. */
export function privateChatResponse(what = "This"): Response {
  return Response.json(
    { error: `${what} isn't available in a private chat.`, code: PRIVATE_CHAT_CODE },
    { status: 409 },
  );
}
