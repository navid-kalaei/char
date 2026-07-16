import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { getCharacter, getCharacterSnapshot } from "@/lib/characters/characters";
import { isImported } from "@/lib/characters/character-trust";
import { readChatById, type ChatMessage } from "@/lib/chat/chats";
import { lorebookByRef, lorebooksForCharacter } from "@/lib/lorebooks/lorebooks";
import { getActivePersona } from "@/lib/personas/personas";
import { compose } from "@/lib/prompts/prompt-composer";
import { readEffectiveSettings } from "@/lib/settings/settings";
import { getModelContextLimit, preloadTokenizer } from "@/lib/prompts/tokenizer";
import { resolveCatalogModel, catalogTokenizerId } from "@/lib/billing/char-catalog";
import { isManagedSource } from "@/lib/connection/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ContextTokensRequestSchema = z.object({
  characterId: z.string().optional(),
  /** Chat whose history/summary to count. Omit for a fresh-chat preview. */
  chatId: z.string().optional(),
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
  const { characterId, chatId } = body;
  if (!characterId) {
    return NextResponse.json({ error: "characterId required" }, { status: 400 });
  }

  // characterId is a lineageId; `current` is its live snapshot. A given chat is
  // counted against its PINNED snapshot (set below) for an accurate preview.
  const [current, persona, settings] = await Promise.all([
    getCharacter(userId, characterId),
    getActivePersona(userId),
    readEffectiveSettings(userId),
  ]);
  if (!current) {
    return NextResponse.json({ error: "Character not found" }, { status: 404 });
  }
  // Resolve the lineageId from `current` (getCharacter tolerates legacy cardId
  // values). Lorebook attachments, chat grouping, snapshot entitlement and trust
  // are all lineageId-keyed, so use it — not the raw client id — throughout.
  const lineageId = current.id;
  const characterBooks = await lorebooksForCharacter(userId, lineageId);

  // Same persona→lorebook merge as the chat route, so the counted prompt
  // matches what generation will actually assemble.
  const personaBook = await lorebookByRef(userId, persona?.lorebook);
  const lorebooks =
    personaBook && !characterBooks.some((b) => b.id === personaBook.id)
      ? [...characterBooks, personaBook]
      : characterBooks;

  const chat = chatId ? await readChatById(userId, chatId) : null;
  if (chatId && (!chat || chat.lineageId !== lineageId)) {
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

  const composed = compose({
    character,
    persona,
    settings,
    lorebooks,
    history,
    summary: chat?.summary ?? "",
    summarisedThrough: chat?.summarisedThrough ?? 0,
    maxContextTokens: settings.maxContextTokens,
    reservedReplyTokens: settings.connection.maxTokens,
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
    reservedReply: settings.connection.maxTokens,
    remaining: Math.max(
      0,
      windowTokens - composed.budget.estimatedTokens - settings.connection.maxTokens
    ),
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
