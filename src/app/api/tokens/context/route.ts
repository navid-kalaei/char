import { z } from "zod";
import { NextResponse } from "next/server";
import { accountDisplayName, withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { getCharacterById, getCharacterSnapshot } from "@/lib/characters/characters";
import { isImported } from "@/lib/characters/character-trust";
import { readChatById, resolveChatRef, type ChatMessage } from "@/lib/chat/chats";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { lorebookByRef, lorebooksForCharacter } from "@/lib/lorebooks/lorebooks";
import { getActivePersona } from "@/lib/personas/personas";
import { compose } from "@/lib/prompts/prompt-composer";
import { readEffectiveSettings } from "@/lib/settings/settings";
import { getModelContextLimit, preloadTokenizer } from "@/lib/prompts/tokenizer";
import { resolveCatalogModel, catalogTokenizerId } from "@/lib/billing/char-catalog";
import { isManagedSource } from "@/lib/connection/providers";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { isPrivateChat, privateChatResponse } from "@/lib/chat/private-chat";
import { resolveReplyCap } from "@/lib/billing/reply-cap";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ContextTokensRequestSchema = z.object({
  /** The character's humane ref — the one id currency on the wire (§10 A2). */
  characterRef: z.string().optional(),
  /** Chat whose history/summary to count, by ref. Omit for a fresh-chat preview. */
  chatRef: z.string().optional(),
  /** Unsent message draft — counted as the next user turn. */
  draft: z.string().optional(),
});

/**
 * Live token count for the prompt the next turn would send: runs the same
 * composer as /api/chat (same lorebook selection, summary dedup, budget
 * trimming) but with NO side effects — nothing is persisted, no summarisation
 * runs, and vector recall is skipped (it would cost an embedding call per
 * keystroke; the composer reserves no memory budget without it, so the count
 * is a tight floor of the real prompt).
 *
 * Returns ONLY numbers and tokenizer metadata — never prompt text, so it is
 * safe without the CHAR_PROMPT_INSPECTOR gate that protects dry-run.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, ContextTokensRequestSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;
  const { characterRef, chatRef } = body;
  if (!characterRef) {
    return NextResponse.json({ error: "characterRef required" }, { status: 400 });
  }

  // The ref resolves under THIS user, so someone else's ref is the same 404 as
  // one that never existed (§10 A10). Everything below is lineageId-keyed —
  // lorebook attachments, chat grouping, snapshot entitlement, trust — so the
  // uuid is what travels inward, never the ref the client named.
  const resolved = await resolveLineageRef(userId, characterRef);
  if (!resolved) {
    return NextResponse.json({ error: "Character not found" }, { status: 404 });
  }
  const lineageId = resolved.id;
  const [current, persona, settings] = await Promise.all([
    getCharacterById(userId, lineageId),
    getActivePersona(userId),
    readEffectiveSettings(userId),
  ]);
  if (!current) {
    return NextResponse.json({ error: "Character not found" }, { status: 404 });
  }
  const characterBooks = await lorebooksForCharacter(userId, lineageId);

  // Same persona→lorebook merge as the chat route, so the counted prompt
  // matches what generation will actually assemble.
  const personaBook = await lorebookByRef(userId, persona?.lorebook);
  const lorebooks =
    personaBook && !characterBooks.some((b) => b.id === personaBook.id)
      ? [...characterBooks, personaBook]
      : characterBooks;

  const chatRow = chatRef ? await resolveChatRef(userId, chatRef) : null;
  // The counter composes the full prompt (history + unsent draft) per keystroke:
  // a private chat's text is never composed server-side outside the turn itself.
  if (isPrivateChat(chatRow)) return privateChatResponse("Live token counting");
  const chat = chatRow ? await readChatById(userId, chatRow.id) : null;
  if (chatRef && (!chat || chat.lineageId !== lineageId)) {
    return NextResponse.json({ error: "Chat session not found" }, { status: 404 });
  }
  // Count against the chat's pinned snapshot when one exists; else the current.
  const character = chat
    ? (await getCharacterSnapshot(userId, lineageId, chat.characterId)) ?? current
    : current;

  // Per-chat author's note wins over the settings default (chat-route parity).
  if (chat?.authorsNote.trim()) {
    settings.authorsNote = chat.authorsNote;
  }

  const history: ChatMessage[] = chat ? [...chat.messages] : [];
  if (typeof body.draft === "string" && body.draft.trim()) {
    history.push({ role: "user", content: body.draft.trim(), at: 0 });
  }

  // Item 13 SITE B — mirror the chat route's tokenizer resolution so the displayed
  // count matches the real budget: a managed turn's branded id resolves to the
  // catalog tokenizer instead of silently dropping to char/4.
  const charModel = isManagedSource(settings.connection.source)
    ? await resolveCatalogModel(settings.connection.model)
    : null;
  const turnTokenizerId = charModel ? catalogTokenizerId(charModel) : null;
  await preloadTokenizer(settings.connection.model, turnTokenizerId);

  // Mirror the chat route: imported cards' overrides are demoted, so the counted
  // prompt matches what generation will actually assemble.
  const cardOverridesTrusted = !(await isImported(userId, lineageId));

  // Same reply-cap resolution as the chat route (per-chat override included), so
  // the readout reserves exactly what generation will.
  const reservedReply = resolveReplyCap({
    userMaxTokens: settings.connection.maxTokens,
    chatOverride: chat?.replyTokensOverride ?? null,
    maxContextTokens: settings.maxContextTokens,
    modelMaxOutput: null,
    charModel,
  }).visible;

  const composed = compose({
    character,
    persona,
    // Mirror the chat route's resolution exactly — the inspector must read out
    // the prompt generation will actually send, names included.
    userName: resolveUserName(persona?.name, await accountDisplayName(userId)),
    settings,
    lorebooks,
    history,
    summary: chat?.summary ?? "",
    summarisedThrough: chat?.summarisedThrough ?? 0,
    maxContextTokens: settings.maxContextTokens,
    reservedReplyTokens: reservedReply,
    model: settings.connection.model,
    tokenizer: turnTokenizerId ?? undefined,
    cardOverridesTrusted,
  });

  const model = settings.connection.model;
  const modelContextLimit = getModelContextLimit(model);
  // What the prompt must fit inside: the model's real window when we know it,
  // otherwise the configured budget ceiling.
  const windowTokens = modelContextLimit ?? settings.maxContextTokens;

  return NextResponse.json({
    model,
    tokenizer: composed.budget.tokenizer,
    exact: composed.budget.tokenizer !== "heuristic",
    total: composed.budget.estimatedTokens,
    budgetLimit: settings.maxContextTokens,
    modelContextLimit,
    reservedReply,
    remaining: Math.max(0, windowTokens - composed.budget.estimatedTokens - reservedReply),
    includedHistory: composed.budget.includedHistory,
    droppedForBudget: composed.budget.droppedForBudget,
    // True once the chat no longer fits verbatim: a summary has replaced older
    // turns or the budget trimmed history. Drives the chat UI's gentle
    // "older scenes are condensed" note (instead of a numeric countdown).
    condensed:
      composed.budget.droppedForBudget > 0 ||
      (Boolean(chat?.summary.trim()) && (chat?.summarisedThrough ?? 0) > 0),
  });
});
