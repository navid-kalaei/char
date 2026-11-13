import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readChatMetaById, resolveChatRef } from "@/lib/chat/chats";
import {
  CHARS_PER_TOKEN_CEILING,
  isPrivateChat,
  MAX_PRIVATE_TRANSCRIPT_CHARS,
  MAX_PRIVATE_TRANSCRIPT_MESSAGES,
  NOT_PRIVATE_CODE,
  type PrivateBudget,
} from "@/lib/chat/private-chat";
import { resolveTurnBudget } from "@/lib/chat/prepare-chat-turn";
import { readEffectiveSettings } from "@/lib/settings/settings";
import { isManagedSource } from "@/lib/connection/providers";
import { resolveCatalogModel } from "@/lib/billing/char-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /api/chats/[id]/private/budget` — how much history the next turn of this
 * PRIVATE chat can carry, so the browser trims before it sends (the platform
 * body ceiling truncates past it; spec §11.9 item 8). Numbers and the model id
 * only: it takes no text and reads no message row. The same derivation the turn
 * uses (`resolveTurnBudget`), so the two cannot disagree.
 *
 * 200 `PrivateBudget` · 404 unknown / not yours · 409 `not_private`.
 */
export const GET = withUser(async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!isPrivateChat(resolved)) {
    return NextResponse.json({ error: "This chat isn't private.", code: NOT_PRIVATE_CODE }, { status: 409 });
  }
  const [chat, settings] = await Promise.all([readChatMetaById(userId, resolved.id), readEffectiveSettings(userId)]);
  if (!chat) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // A managed model that doesn't resolve still answers with numbers (the
  // operator fallback window); the turn itself reports the misconfiguration.
  const catalogModel = isManagedSource(settings.connection.source)
    ? await resolveCatalogModel(settings.connection.model)
    : null;
  const { contextWindow, contextBudget } = await resolveTurnBudget({
    settings,
    catalogModel,
    replyTokensOverride: chat.replyTokensOverride,
  });
  const body: PrivateBudget = {
    model: settings.connection.model,
    contextWindow,
    inputBudgetTokens: contextBudget.inputBudget,
    charsPerTokenCeiling: CHARS_PER_TOKEN_CEILING,
    maxTranscriptMessages: MAX_PRIVATE_TRANSCRIPT_MESSAGES,
    maxTranscriptChars: MAX_PRIVATE_TRANSCRIPT_CHARS,
  };
  return NextResponse.json(body);
});
