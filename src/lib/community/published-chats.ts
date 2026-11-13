// Chat publishing (community slice 4a — architecture §3.2). The one write path
// across the isolation boundary for chats: a publish FREEZES the visible
// transcript (hidden messages and non-selected swipes excluded; `content` is
// already the selected swipe — the chats.ts invariant) into immutable
// `published_chat_message` rows. Unlike personas there are no versions: one
// chat publishes exactly once, forever — only title/description stay editable
// (decision 20), and deletion tombstones (§1.3).
//
// Gate order in publishChat (cheap → expensive; everything that can refuse
// without an LLM call runs BEFORE anything permanent or paid):
//   1. ownership       — chat scoped by userId (foreign/absent = same miss);
//                        a PRIVATE chat must bring its decrypted `transcript`
//                        (and only a private one may)
//   2. one-publication — the (publisher, source) unique pair; a removed
//                        publication never resurrects
//   3. speaker         — the persona is OPTIONAL (2026-09-18): a live-published
//                        active persona is pinned + linked; otherwise the story
//                        freezes a speaker label and pins nothing
//   4. freeze + budget — visible transcript; empty / too-long refuse here
//   5. character gate  — B1: the chat's PINNED card must be live in the public
//                        catalog. When it isn't and the caller asked
//                        (`publishCharacter`), the character is published HERE,
//                        in the same request — after the cheap chat gates, so a
//                        chat that was going to fail on "empty" never makes its
//                        character public for nothing
//   6. publish screen  — §10.1, CHUNKED for long transcripts, fail-closed
//                        (refuse blocks, any flag is stored as the queue trail)
//   7. insert          — public id mint + parent/message rows in one tx

import { isPrivateChat, type PublishTranscript } from "@/lib/chat/private-chat";
import { and, asc, desc, eq, gte, ilike, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import {
  db,
  chat as chatTable,
  chatMessage,
  characterLineage,
  publishedChat,
  publishedChatMessage,
  publishedCharacter,
} from "@/db/index";
import {
  listCharacterVersions,
  liveOnly as liveCharacter,
  publishedCharacterForCard,
} from "@/lib/characters/published-catalog";
import { isUniqueViolation } from "@/lib/db/errors";
import { assertNever } from "@/lib/utils";
import { applyTemplating } from "@/lib/prompts/templating";
import { PUBLISH_SCREEN_CONTENT_CAP } from "@/lib/prompts/tasks";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";
import { getCard } from "@/lib/characters/character-store";
import { getActivePersona } from "@/lib/personas/personas";
import { accountDisplayName } from "@/lib/auth/current-user";
import { ANONYMOUS_SPEAKER, resolveUserName } from "@/lib/prompts/speaker-names";
import { notify, notifyMany } from "@/lib/community/notifications";
import { publishedStateForPersona } from "@/lib/community/published-personas";
import {
  publishCharacter,
  type PublishCharacterCode,
} from "@/lib/community/published-characters";
import type { DistinctnessHit } from "@/lib/community/validators";
import { targetOwner } from "@/lib/community/targets";
import { screenPublishText } from "@/lib/community/publish-screen";
import { chatPublishMaxScreenChunks, publishScreenEnabled } from "@/lib/moderation-config";
import { randomUUID } from "node:crypto";
import { newPublicId, isPublicId } from "@/lib/short-id";
import type {
  RemovalKind,
  ImageScreenVerdict,
  PublishedChatSort,
  StoryIndexSort,
} from "@/lib/community/types";
import type { StoredRole } from "@/lib/inference/message-roles";
import { displayNowMs, nowMs } from "@/lib/now";
import { SEARCH_MAX_TERMS, escapeLike } from "@/lib/search-terms";

/** allow|flag — what a `published_chat` row may store (refuse never lands). */
type StoredVerdict = Exclude<ImageScreenVerdict, "refuse">;

// ── §10.1 chunking ───────────────────────────────────────────────────────────
// The screen model reads the whole transcript, but one call can't: a long chat
// (imports run to thousands of messages) would blow the screen model's context
// and fail closed on length, not content. So the transcript is packed into
// chunks of whole messages and screened sequentially: any refuse blocks the
// publish (and stops paying for further calls), any flag survives the merge.
// ~16k chars ≈ 4k tokens — comfortably inside every catalog model's context
// alongside the policy prompt. A single message longer than the budget gets a
// chunk of its own (MAX_MESSAGE_CHARS bounds native messages; imports may not).
const SCREEN_CHUNK_CHARS = 16_000;

// Ceiling on how many chunks ONE publish will screen. Every chunk is a
// platform-paid LLM call inside the user's HTTP request, so without a ceiling
// a megabyte-scale imported history means hundreds of sequential calls — the
// request times out after we've paid for a good chunk of them. Past the cap
// the publish fails FAST with a clear "too long" instead (the user can Hide
// messages to shrink the visible transcript, or publish a shorter chat).
// Knob, not constant: raising it trades request time for reach, and the owner
// may want to after seeing who hits it (every hit is reported to GlitchTip).
// MANDATORY, and read per CALL rather than into a module const: a const is
// evaluated at import time, before the boot gate runs, so a missing value would
// resolve to a default in the one place that must never have one.

// Chunks are screened a few at a time: sequential is too slow near the cap
// (12 chunks × a few seconds each brushes the proxy's request budget), full
// fan-out defeats refuse's early exit. 3 keeps worst-case wall time ~4 rounds
// while at most 2 extra in-flight calls are paid for after a refusal lands.
const SCREEN_CONCURRENCY = 3;

export function planScreenChunks(lines: readonly string[]): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (size > 0 && size + line.length > SCREEN_CHUNK_CHARS) {
      chunks.push(current.join("\n"));
      current = [];
      size = 0;
    }
    current.push(line);
    size += line.length + 1;
  }
  if (current.length > 0) chunks.push(current.join("\n"));
  return chunks;
}

/** Screen every chunk (SCREEN_CONCURRENCY at a time); refuse wins (and stops
 *  scheduling further chunks), else flag is sticky. THROWS on any screen
 *  failure — fail-closed, the caller blocks the publish. */
async function screenChunks(
  userId: string,
  chunks: readonly string[],
  flow?: { sessionId?: string; flowId?: string; flowName?: string },
): Promise<{ verdict: StoredVerdict } | { verdict: "refuse"; reason: string | null }> {
  let flagged = false;
  let refusal: { verdict: "refuse"; reason: string | null } | null = null;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (refusal === null) {
      const i = next;
      next += 1;
      const content = chunks[i];
      if (content === undefined) return;
      const result = await screenPublishText({ kind: "chat", userId, content, ...flow });
      if (result.verdict === "refuse") refusal = { verdict: "refuse", reason: result.reason };
      else if (result.verdict === "flag") flagged = true;
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(SCREEN_CONCURRENCY, chunks.length) }, () => worker()),
  );
  return refusal ?? { verdict: flagged ? "flag" : "allow" };
}

// ── Publish ──────────────────────────────────────────────────────────────────

export interface PublishChatInput {
  title: string;
  description: string;
  anonymous: boolean;
  /**
   * Publish the chat's character in the same request when its pinned card
   * isn't public yet (the modal's one-button flow). Ignored when the card is
   * already public. Runs the user-facing core with the §10.2 avatar gate ON —
   * this is the user's door, never the admin waiver.
   */
  publishCharacter?: { allowImageGeneration: boolean };
  /**
   * The visible transcript, decrypted by the browser — REQUIRED for a PRIVATE
   * source (the server cannot read its rows) and refused for a normal one
   * (whose rows are the truth). §11.3: what publishes is a plaintext COPY; the
   * private original stays private. Every other gate runs unchanged.
   */
  transcript?: PublishTranscript;
}

export type PublishChatResult =
  | { ok: true; publicId: string; title: string }
  | {
      ok: false;
      code:
        | "not_found"
        | "transcript_required"
        | "transcript_refused"
        | "empty_chat"
        | "already_published"
        | "removed"
        | "character_not_public"
        | "transcript_too_long"
        | "screen_refused"
        | "screen_unavailable";
      message: string;
    }
  | {
      ok: false;
      /** The combined publish stopped at the CHARACTER. Nothing was written for
       *  the chat; the inner code is `publishCharacter`'s own so the modal can
       *  route a resolvable gate (avatar, distinctness) to its existing step. */
      code: "character_publish_failed";
      message: string;
      inner: PublishCharacterCode;
      distinctness?: DistinctnessHit;
    };

/**
 * The ONE speaker-label rule for a frozen story (schema `speaker_name`). A
 * persona names the user's turns whether or not it is published; without one,
 * an attributed story uses the same name the live room does (`resolveUserName`
 * → account first name), and an anonymous story uses the generic label — the
 * account name is exactly what anonymity hides (ToS §5).
 */
export function speakerNameFor(
  persona: { name: string } | null,
  anonymous: boolean,
  accountName: string | null,
): string {
  if (persona) return resolveUserName(persona.name, accountName);
  if (anonymous) return ANONYMOUS_SPEAKER;
  return resolveUserName(null, accountName);
}

export async function publishChat(
  userId: string,
  chatId: string,
  input: PublishChatInput,
): Promise<PublishChatResult> {
  // 1. Ownership — direct userId-scoped row reads (NOT chats.ts's readChatById:
  // this module must stay import-acyclic with chats.ts, which calls our
  // tombstone hook from deleteChat; and the freeze needs no swipe hydration —
  // `chat_message.content` IS the selected swipe, by the chats.ts invariant).
  const chatRows = await db
    .select({
      characterId: chatTable.characterId,
      // The lineage is what `publishCharacter` is keyed by (the combined door).
      lineageId: chatTable.lineageId,
      // 4b: fork provenance rides from the private chat onto the publication —
      // this stamp, and nothing else, is what puts the story in the source's
      // Continuations shelf (§3.2).
      forkedFromPublishedChatId: chatTable.forkedFromPublishedChatId,
      forkedFromSeq: chatTable.forkedFromSeq,
      private: chatTable.private,
    })
    .from(chatTable)
    .where(and(eq(chatTable.id, chatId), eq(chatTable.userId, userId)))
    .limit(1);
  const chat = chatRows[0];
  if (!chat) return { ok: false, code: "not_found", message: "Chat not found." };
  // A private chat's rows are ciphertext: it publishes only the plaintext copy
  // the browser decrypted (§11.3), and a normal chat never takes one — its rows
  // are the truth, and a supplied transcript would let a caller publish text
  // the chat never held.
  if (isPrivateChat(chat) !== (input.transcript !== undefined)) {
    return isPrivateChat(chat)
      ? { ok: false, code: "transcript_required", message: "Unlock this private chat to publish a copy of it." }
      : { ok: false, code: "transcript_refused", message: "A transcript can only be sent for a private chat." };
  }

  // 2. One publication per chat, forever.
  const existing = await publishedStateForChat(userId, chatId);
  if (existing) {
    return existing.removed
      ? { ok: false, code: "removed", message: "This chat's public page was removed and can't be republished." }
      : { ok: false, code: "already_published", message: "This chat is already published." };
  }

  // 3. Speaker: the ACTIVE persona names the user's turns and is pinned when it
  // has a LIVE public page (a removed page is never resurrected as a link);
  // no persona is not a refusal — see `speakerNameFor`.
  const [persona, accountName] = await Promise.all([
    getActivePersona(userId),
    accountDisplayName(userId),
  ]);
  const personaState = persona ? await publishedStateForPersona(userId, persona.id) : null;
  const personaPin =
    personaState && !personaState.removed
      ? { publicId: personaState.publicId, seq: personaState.currentSeq }
      : null;
  const speakerName = speakerNameFor(persona, input.anonymous, accountName);
  const card = await getCard(chat.characterId);
  const characterName = (typeof card?.card.name === "string" && card.card.name) || "Character";

  // 4. Freeze: visible messages only — hidden rows excluded by the WHERE, and
  // non-selected swipes excluded by construction (`content` IS the selected
  // swipe; the alternates live only in message_swipe). Renumbered dense from 1:
  // source seqs have hidden-message gaps, and the public seq is a reaction/
  // report target id that must be stable and meaningless. {{char}}/{{user}}
  // macros render here because readers have no live template context (the live
  // room renders them the same way, chat-room.tsx).
  // A private source freezes the browser's decrypted copy instead (never a
  // row read — the rows are ciphertext).
  const sourceMessages =
    input.transcript ??
    (await db
      .select({ role: chatMessage.role, content: chatMessage.content })
      .from(chatMessage)
      .where(and(eq(chatMessage.chatId, chatId), eq(chatMessage.hidden, false)))
      .orderBy(asc(chatMessage.seq)));
  const frozen = sourceMessages.map((m, i) => ({
    seq: i + 1,
    // The chats layer only ever writes StoredRole values; narrow, don't cast wide.
    role: m.role as StoredRole,
    content: applyTemplating(m.content, characterName, speakerName),
  }));
  if (frozen.length === 0) {
    return { ok: false, code: "empty_chat", message: "There's nothing visible to publish yet." };
  }

  // The screen's transcript — title/description are going public too, so they
  // ride the first chunk. Built (and budget-checked) BEFORE the character gate:
  // "too long" must refuse without having made a character public.
  const speaker = (role: StoredRole) => (role === "user" ? speakerName : characterName);
  const lines = [
    `Title: ${input.title}`,
    ...(input.description ? [`Description: ${input.description}`] : []),
    ...frozen.map((m) => `${speaker(m.role)}: ${m.content}`),
  ];
  const chunks = planScreenChunks(lines);
  const maxScreenChunks = chatPublishMaxScreenChunks();
  // The screen budget (see maxScreenChunks). The per-chunk cap catches the
  // one shape the chunk count doesn't: a single imported message so large it
  // would fail the screen task's own content validation and read as an outage.
  // It is a SCREEN budget, so it lifts with the screen: with CHAR_PUBLISH_SCREEN
  // off there is no per-chunk call to pay for or time out, and refusing a
  // publish with "the content screen reviews up to ~N characters" would name a
  // screen that isn't running.
  if (
    publishScreenEnabled() &&
    (chunks.length > maxScreenChunks || chunks.some((c) => c.length > PUBLISH_SCREEN_CONTENT_CAP))
  ) {
    const chars = lines.reduce((sum, l) => sum + l.length, 0);
    // Owner visibility, not an exception: every hit lands in GlitchTip with the
    // SIZES (never content) so "who needs long-chat publishing" is answerable.
    reportError(
      "community.chat.publish-too-long",
      new Error("chat publish blocked: transcript exceeds the screen budget"),
      {
        userId,
        chatId,
        chars,
        messages: frozen.length,
        chunks: chunks.length,
        maxChunks: maxScreenChunks,
      },
    );
    const budget = (maxScreenChunks * SCREEN_CHUNK_CHARS).toLocaleString("en-US");
    return {
      ok: false,
      code: "transcript_too_long",
      message: `This chat is too long to publish — the content screen reviews up to ~${budget} characters of transcript per story. Hide messages you don't want in the story, or publish a shorter chat.`,
    };
  }

  // 5. B1 character gate: the pinned snapshot must be a published VERSION of a
  // live character (`publishedCharacterForCard` — the one predicate, widened in
  // slice 5a; see its doc comment for why equality against the CURRENT card was
  // wrong the moment characters gained versions). The refusal it keeps is the
  // deliberate one: a card that was never published — a private edit, an
  // unpublished remix — still fails, because a visitor could not resolve those
  // bytes from anywhere public.
  //
  // The combined door: when the caller asked, publish the lineage FIRST (its
  // own gates, screen and version row — permanent the moment it succeeds) and
  // re-run the predicate. Publishing the lineage makes its CURRENT card a
  // published version, which unlocks this chat only while the chat is pinned to
  // that card; a chat on an older snapshot still fails the re-check below and
  // says so (the room's version banner is the way forward there).
  let catalog = await publishedCharacterForCard(chat.characterId);
  if (!catalog && input.publishCharacter) {
    const published = await publishCharacter(userId, chat.lineageId, {
      avatarGate: true,
      allowImageGeneration: input.publishCharacter.allowImageGeneration,
    });
    if (!published.ok) {
      return {
        ok: false,
        code: "character_publish_failed",
        message: published.message,
        inner: published.code,
        ...(published.distinctness ? { distinctness: published.distinctness } : {}),
      };
    }
    catalog = await publishedCharacterForCard(chat.characterId);
  }
  if (!catalog) {
    return {
      ok: false,
      code: "character_not_public",
      message: "This chat's character isn't public, so the chat can't be published.",
    };
  }

  // 6. §10.1 screen. Fail-closed: an unavailable screen blocks the publish.
  let screen;
  try {
    // One flow trace per publish: the N chunk screens nest as one tree
    // (sessionId keeps it beside the chat's own turns in the session view).
    screen = await screenChunks(userId, chunks, {
      sessionId: `chat:${chatId}`,
      flowId: randomUUID(),
      flowName: "publish_chat",
    });
  } catch {
    return {
      ok: false,
      code: "screen_unavailable",
      message: "Publishing is temporarily unavailable — please try again shortly.",
    };
  }
  if (screen.verdict === "refuse") {
    return {
      ok: false,
      code: "screen_refused",
      message: screen.reason ?? "This chat can't be published under the content rules.",
    };
  }

  // 7. Insert. The loop absorbs both losable races: a public-id PK collision
  // (fresh id next pass) and a concurrent publish of the same chat (source
  // unique → next pass reports already_published).
  const now = nowMs();
  for (let attempt = 0; attempt < 3; attempt++) {
    const publicId = newPublicId();
    try {
      await db.transaction(async (tx) => {
        await tx.insert(publishedChat).values({
          publicId,
          sourceChatId: chatId,
          publisherUserId: userId,
          anonymous: input.anonymous,
          title: input.title,
          description: input.description,
          characterPublicId: catalog.publicId,
          characterCardId: chat.characterId,
          characterName,
          speakerName,
          personaPublicId: personaPin?.publicId ?? null,
          personaVersionSeq: personaPin?.seq ?? null,
          // Continuation provenance (4b) — copied verbatim from the private
          // chat's fork columns. Both or neither: the pair is written together
          // by the fork path and never edited.
          forkOfPublishedChatId: chat.forkedFromPublishedChatId,
          forkPointSeq: chat.forkedFromSeq,
          messageCount: frozen.length,
          screenVerdict: screen.verdict,
          publishedAt: now,
        });
        // Batched so a multi-thousand-message import stays well under the
        // wire-protocol parameter ceiling (4 params/row).
        const BATCH = 1000;
        for (let i = 0; i < frozen.length; i += BATCH) {
          await tx.insert(publishedChatMessage).values(
            frozen.slice(i, i + BATCH).map((m) => ({ publishedChatId: publicId, ...m })),
          );
        }
      });
      // Slice 6b: a published fork is news for the ORIGINAL story's author —
      // the Continuations shelf now has a new row, and this is what tells them.
      // An anonymous publisher stays anonymous here too (`anonymousActor`):
      // the source author is "the public" as far as ToS §5 is concerned.
      // The recipient is the SOURCE's author, but the entry points at the NEW
      // publication — the thing they'd actually want to open (their own story is
      // one tap away from it).
      if (chat.forkedFromPublishedChatId) {
        const author = await targetOwner("chat", chat.forkedFromPublishedChatId);
        if (author) {
          await notify({
            userId: author,
            kind: "fork_published",
            targetKind: "chat",
            targetId: publicId,
            actorUserId: userId,
            anonymousActor: input.anonymous,
          });
        }
      }
      // §10.4 fan-out (the `character_updated` holder shape, published-characters
      // `notifyPublish`): everyone whose lineage sits on ANY published version of
      // this character hears about the new story. Aggregated on the CHARACTER
      // target — three publishes fold into one "3 new stories" row, and the row
      // opens the character page's stories shelf, not one story. Recipients are
      // HOLDERS, deliberately not favoriters: "who favorited X" is a query the
      // favorites schema structurally forbids (Epic G). `notifyMany` swallows its
      // own errors and drops the publisher; anonymity rides `anonymousActor`.
      const versionCards = (await listCharacterVersions(catalog.publicId)).map((v) => v.cardId);
      if (versionCards.length > 0) {
        const holders = await db
          .selectDistinct({ userId: characterLineage.userId })
          .from(characterLineage)
          // ONE array param via sql.param — a bare `${arr}` renders n
          // placeholders and compiles to invalid SQL inside ANY() (rule 15).
          .where(sql`${characterLineage.currentCardId} = ANY(${sql.param(versionCards)}::text[])`);
        await notifyMany(
          holders.map((h) => h.userId),
          {
            kind: "story_published",
            targetKind: "character",
            targetId: catalog.publicId,
            actorUserId: userId,
            anonymousActor: input.anonymous,
          },
        );
      }
      return { ok: true, publicId, title: input.title };
    } catch (err) {
      if (isUniqueViolation(err)) {
        const raced = await publishedStateForChat(userId, chatId);
        if (raced) {
          return { ok: false, code: "already_published", message: "This chat is already published." };
        }
        continue; // public-id collision — mint a fresh one
      }
      throw err;
    }
  }
  throw new Error("publishChat: lost the publish race three times — giving up");
}

// ── Presentation edits (decision 20: title/description only) ────────────────

export type UpdateChatMetaResult =
  | { ok: true }
  | { ok: false; code: "not_found" | "screen_refused" | "screen_unavailable"; message: string };

/**
 * Edit the two mutable fields of a live publication. The new text is going
 * public, so it re-runs the §10.1 screen (one small call); a flag can only
 * WORSEN the stored verdict — the transcript's flag trail never clears.
 */
export async function updatePublishedChatMeta(
  userId: string,
  publicId: string,
  input: { title: string; description: string },
): Promise<UpdateChatMetaResult> {
  if (!isPublicId(publicId)) return { ok: false, code: "not_found", message: "Publication not found." };

  let screen;
  try {
    screen = await screenPublishText({
      kind: "chat",
      userId,
      content: `Title: ${input.title}\n\nDescription: ${input.description}`,
    });
  } catch {
    return {
      ok: false,
      code: "screen_unavailable",
      message: "Saving is temporarily unavailable — please try again shortly.",
    };
  }
  if (screen.verdict === "refuse") {
    return {
      ok: false,
      code: "screen_refused",
      message: screen.reason ?? "This title can't be published under the content rules.",
    };
  }

  const rows = await db
    .update(publishedChat)
    .set({
      title: input.title,
      description: input.description,
      ...(screen.verdict === "flag" ? { screenVerdict: "flag" satisfies StoredVerdict } : {}),
    })
    .where(
      and(
        eq(publishedChat.publicId, publicId),
        eq(publishedChat.publisherUserId, userId),
        liveOnly(),
      ),
    )
    .returning({ publicId: publishedChat.publicId });
  if (rows.length === 0) return { ok: false, code: "not_found", message: "Publication not found." };
  return { ok: true };
}

/** §5's per-table liveness predicate: every list read AND tombstone write
 *  filters through this, never an ad-hoc `removed_at IS NULL` — so a new read
 *  can't quietly ship without it. (Single-row stub reads deliberately don't:
 *  they render tombstones.) */
export const liveOnly = () => isNull(publishedChat.removedAt);

// ── Tombstones (§1.3 / §5 — never row deletion) ──────────────────────────────

/** "Delete story" from the manage modal: owner tombstone by public id. */
export async function tombstoneOwnPublishedChat(userId: string, publicId: string): Promise<boolean> {
  if (!isPublicId(publicId)) return false;
  const rows = await db
    .update(publishedChat)
    .set({ removedAt: nowMs(), removedKind: "author" satisfies RemovalKind })
    .where(
      and(
        eq(publishedChat.publicId, publicId),
        eq(publishedChat.publisherUserId, userId),
        liveOnly(),
      ),
    )
    .returning({ publicId: publishedChat.publicId });
  return rows.length > 0;
}

/** Deleting the private chat tombstones its publication too (same posture as
 *  deletePersona → tombstoneOwnPersona: a publication whose only management
 *  surface is gone must not stay live and unmanageable). */
export async function tombstonePublishedChatBySource(
  userId: string,
  chatId: string,
  /** The caller's transaction, so the unpublish commits only with its delete. */
  exec: Pick<typeof db, "update"> = db,
): Promise<void> {
  await exec
    .update(publishedChat)
    .set({ removedAt: nowMs(), removedKind: "author" satisfies RemovalKind })
    .where(
      and(
        eq(publishedChat.publisherUserId, userId),
        eq(publishedChat.sourceChatId, chatId),
        liveOnly(),
      ),
    );
}

/** §5 account deletion: tombstone ALL the user's published chats (hooked into
 *  retireDeletedUser beside tombstoneUserPersonas). Returns the public ids —
 *  the removal cascade's audit needs them, callers may just count. */
export async function tombstoneUserChats(userId: string): Promise<string[]> {
  const rows = await db
    .update(publishedChat)
    .set({ removedAt: nowMs(), removedKind: "account" satisfies RemovalKind })
    .where(and(eq(publishedChat.publisherUserId, userId), liveOnly()))
    .returning({ publicId: publishedChat.publicId });
  return rows.map((r) => r.publicId);
}

// ── Reads ────────────────────────────────────────────────────────────────────

/** The B1 character gate's question, for the client's gate display (the server
 *  re-derives it inside publishChat — this is UX state, never authority). The
 *  SAME predicate the gate uses: the two used to spell the WHERE separately, so
 *  widening one and not the other would have shown a green gate that then 422'd
 *  (fragility rule 3). */
export async function isCharacterCardPublic(cardId: string): Promise<boolean> {
  return (await publishedCharacterForCard(cardId)) !== null;
}

export interface PublishedChatRow {
  publicId: string;
  sourceChatId: string;
  publisherUserId: string | null;
  anonymous: boolean;
  title: string;
  description: string;
  characterPublicId: string;
  characterCardId: string;
  characterName: string;
  /** Frozen label for the user's turns — the ONE name the page renders. */
  speakerName: string;
  /** NULL = no live-published persona at publish time (chip is a plain snapshot). */
  personaPublicId: string | null;
  personaVersionSeq: number | null;
  messageCount: number;
  /** Denormalized: public AND private forks (4b) — the header stat. */
  forkCount: number;
  /** §4 view counter — real since slice 6a (0 for anything read only before). */
  viewCount: number;
  publishedAt: number;
  removedKind: RemovalKind | null;
}

/** The parent row by public id (tombstoned included — the page renders the stub). */
export async function getPublishedChat(publicId: string): Promise<PublishedChatRow | null> {
  if (!isPublicId(publicId)) return null;
  const rows = await db.select().from(publishedChat).where(eq(publishedChat.publicId, publicId)).limit(1);
  const r = rows[0];
  if (!r) return null;
  return {
    publicId: r.publicId,
    sourceChatId: r.sourceChatId,
    publisherUserId: r.publisherUserId,
    anonymous: r.anonymous,
    title: r.title,
    description: r.description,
    characterPublicId: r.characterPublicId,
    characterCardId: r.characterCardId,
    characterName: r.characterName,
    speakerName: r.speakerName,
    personaPublicId: r.personaPublicId,
    personaVersionSeq: r.personaVersionSeq,
    messageCount: r.messageCount,
    forkCount: r.forkCount,
    viewCount: r.viewCount,
    publishedAt: r.publishedAt,
    // The CHECK pins the column to the union; narrow, don't cast wide.
    removedKind: (r.removedKind as RemovalKind | null) ?? null,
  };
}

export interface FrozenMessage {
  seq: number;
  role: StoredRole;
  content: string;
}

/** The frozen transcript, in order. Callers only reach this for live parents
 *  (the tombstone stub renders no transcript). */
export async function listPublishedChatMessages(publicId: string): Promise<FrozenMessage[]> {
  if (!isPublicId(publicId)) return [];
  const rows = await db
    .select({
      seq: publishedChatMessage.seq,
      role: publishedChatMessage.role,
      content: publishedChatMessage.content,
    })
    .from(publishedChatMessage)
    .where(eq(publishedChatMessage.publishedChatId, publicId))
    .orderBy(publishedChatMessage.seq);
  // The role CHECK pins the column to StoredRole; narrow per row.
  return rows.map((r) => ({ seq: r.seq, role: r.role as StoredRole, content: r.content }));
}

/** The owner's publication state for one chat (null = never published) —
 *  drives the ⋯ menu entry, the Published badge and the manage modal. */
export async function publishedStateForChat(
  userId: string,
  chatId: string,
): Promise<{ publicId: string; title: string; description: string; anonymous: boolean; removed: boolean } | null> {
  const rows = await db
    .select({
      publicId: publishedChat.publicId,
      title: publishedChat.title,
      description: publishedChat.description,
      anonymous: publishedChat.anonymous,
      removedAt: publishedChat.removedAt,
    })
    .from(publishedChat)
    .where(and(eq(publishedChat.publisherUserId, userId), eq(publishedChat.sourceChatId, chatId)))
    .limit(1);
  const r = rows[0];
  return r
    ? {
        publicId: r.publicId,
        title: r.title,
        description: r.description,
        anonymous: r.anonymous,
        removed: r.removedAt !== null,
      }
    : null;
}

/** The owner's LIVE publications keyed by private chat id — the chat history
 *  page's badges + "View public" links (owner-only; includes anonymous ones,
 *  flagged so the owner sees they're unattributed). */
export async function livePublishedChatsBySource(
  userId: string,
): Promise<
  Map<
    string,
    { publicId: string; title: string; anonymous: boolean; viewCount: number; forkCount: number }
  >
> {
  const rows = await db
    .select({
      sourceChatId: publishedChat.sourceChatId,
      publicId: publishedChat.publicId,
      title: publishedChat.title,
      anonymous: publishedChat.anonymous,
      // The frozen stats ride along to the owner's chat list (§04) — same row,
      // no extra query.
      viewCount: publishedChat.viewCount,
      forkCount: publishedChat.forkCount,
    })
    .from(publishedChat)
    .where(and(eq(publishedChat.publisherUserId, userId), liveOnly()));
  return new Map(
    rows.map((r) => [
      r.sourceChatId,
      {
        publicId: r.publicId,
        title: r.title,
        anonymous: r.anonymous,
        viewCount: r.viewCount,
        forkCount: r.forkCount,
      },
    ]),
  );
}

export interface PublishedChatCard {
  publicId: string;
  title: string;
  description: string;
  characterName: string;
  /** The pinned character, so a shelf spanning MANY characters (the persona
   *  page's) can resolve each row's art. Frozen on the row already. */
  characterPublicId: string;
  messageCount: number;
  publishedAt: number;
  publisherUserId: string | null;
  /** 0 until slice 6 ships view counting (§3.2) — rendered, never faked. */
  viewCount: number;
  forkCount: number;
}

/**
 * The wireframe's Top | Most viewed | New chips, as ORDER BY clauses.
 *
 * "Top" is deliberately **forks, then length** rather than reactions: a story
 * has no reactions of its own (§4 — `chat` isn't a reaction target; only its
 * individual MESSAGES are, under composite `publicId:seq` ids that can't be
 * aggregated without slice 6's counting infrastructure). Forks are the honest
 * denormalized signal of "someone cared enough to take this somewhere", and
 * `fork_count` is already maintained by 4b.
 * <!-- ponytail: forks-as-Top; switch to the reaction aggregate when slice 6
 *      lands per-target counters -->
 *
 * "Most viewed" reads 0 for everything until slice 6 too, which is why
 * `published_at` breaks its ties — the chip is present and honest rather than
 * hidden and then bolted on.
 */
// `desc nulls last`, not drizzle's `desc()`: the /s index's partial indexes are
// built `DESC NULLS LAST` (drizzle-kit's spelling), and the planner refuses a
// NULLS LAST index for a bare-`DESC` (= NULLS FIRST) ordering even on NOT NULL
// columns — the mismatch cost a 23 ms top-N heapsort at 200k rows in EXPLAIN.
// All three columns are NOT NULL, so the results are identical either way.
const descNullsLast = (col: AnyColumn) => sql`${col} desc nulls last`;

function chatShelfOrder(sort: PublishedChatSort) {
  switch (sort) {
    case "top":
      return [
        descNullsLast(publishedChat.forkCount),
        descNullsLast(publishedChat.messageCount),
        descNullsLast(publishedChat.publishedAt),
      ];
    case "viewed":
      return [descNullsLast(publishedChat.viewCount), descNullsLast(publishedChat.publishedAt)];
    case "new":
      return [descNullsLast(publishedChat.publishedAt)];
    default:
      return assertNever(sort);
  }
}

/**
 * A user's LIVE published chats for their public profile. `anonymous` rows are
 * EXCLUDED here, not in the caller — an anonymous publication must never join
 * to a profile page (decision 1), and keeping the filter beside the query makes
 * that unforgeable by a future call site.
 */
export async function listPublishedChatsForUser(userId: string): Promise<PublishedChatCard[]> {
  return db
    .select(publishedChatCardCols)
    .from(publishedChat)
    .where(
      and(
        eq(publishedChat.publisherUserId, userId),
        eq(publishedChat.anonymous, false),
        liveOnly(),
      ),
    )
    .orderBy(desc(publishedChat.publishedAt));
}

/**
 * Live published chats pinning a persona — the persona page's shelf. Anonymous
 * rows are EXCLUDED: the pinned persona is almost always the publisher's own,
 * so listing an anonymous story on its persona's page would out the publisher
 * the same way a linked chip would (§3.4's B1 anonymity tension).
 */
export async function listPublishedChatsForPersona(
  personaPublicId: string,
  sort: PublishedChatSort,
  limit = 12,
): Promise<PublishedChatCard[]> {
  if (!isPublicId(personaPublicId)) return [];
  return db
    .select(publishedChatCardCols)
    .from(publishedChat)
    .where(personaShelfWhere(personaPublicId))
    .orderBy(...chatShelfOrder(sort))
    .limit(limit);
}

// The shelf predicates, shared between each list and its count so the header's
// total can never drift from what the shelf pages over (open question 22: the
// header must be the TRUE total, not the ≤12 rows shown).
const personaShelfWhere = (personaPublicId: string) =>
  and(
    eq(publishedChat.personaPublicId, personaPublicId),
    eq(publishedChat.anonymous, false),
    liveOnly(),
  );
const characterShelfWhere = (characterPublicId: string) =>
  and(eq(publishedChat.characterPublicId, characterPublicId), liveOnly());

/** True total behind {@link listPublishedChatsForPersona}'s first page. */
export async function countPublishedChatsForPersona(personaPublicId: string): Promise<number> {
  if (!isPublicId(personaPublicId)) return 0;
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(publishedChat)
    .where(personaShelfWhere(personaPublicId));
  return rows[0]?.n ?? 0;
}

/** True total behind {@link listPublishedChatsForCharacter}'s first page. */
export async function countPublishedChatsForCharacter(characterPublicId: string): Promise<number> {
  if (!isPublicId(characterPublicId)) return 0;
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(publishedChat)
    .where(characterShelfWhere(characterPublicId));
  return rows[0]?.n ?? 0;
}

const publishedChatCardCols = {
  publicId: publishedChat.publicId,
  title: publishedChat.title,
  description: publishedChat.description,
  characterName: publishedChat.characterName,
  characterPublicId: publishedChat.characterPublicId,
  messageCount: publishedChat.messageCount,
  publishedAt: publishedChat.publishedAt,
  // Decision 1 IN THE QUERY, not the caller: an anonymous row's publisher id
  // never leaves the database, so no shelf can resolve it to a handle. (The
  // identity shelves additionally exclude anonymous rows in their WHERE; on
  // the content shelves — character page, `/s` index — this CASE is what makes
  // the row render "Anonymous".)
  publisherUserId: sql<
    string | null
  >`case when ${publishedChat.anonymous} then null else ${publishedChat.publisherUserId} end`.as(
    "publisher_user_id",
  ),
  viewCount: publishedChat.viewCount,
  forkCount: publishedChat.forkCount,
};

/**
 * The character page's public-chats shelf (slice 5a, wireframe §01). ANONYMOUS
 * STORIES ARE INCLUDED here, unlike the profile and persona shelves: those are
 * identity joins (listing an anonymous story there would out its publisher),
 * while this is a content shelf about the CHARACTER — the row renders
 * "Anonymous", exactly as the wireframe draws it, and the publisher stays hidden.
 */
export async function listPublishedChatsForCharacter(
  characterPublicId: string,
  sort: PublishedChatSort,
  limit = 12,
): Promise<PublishedChatCard[]> {
  if (!isPublicId(characterPublicId)) return [];
  return db
    .select(publishedChatCardCols)
    .from(publishedChat)
    .where(characterShelfWhere(characterPublicId))
    .orderBy(...chatShelfOrder(sort))
    .limit(limit);
}

/* ── The `/s` stories index (the `/i` gallery shape applied to stories) ────── */

/** Flat cap, no cursor — gallery parity (`GALLERY_FEED_CAP`). */
export const STORIES_FEED_CAP = 240;

/** An index row: the shelf card plus the PINNED card id, so a shelf spanning
 *  many characters can resolve each row's art without a per-row lookup. */
export interface StoryIndexRow extends PublishedChatCard {
  characterCardId: string;
}

/**
 * The Trending score — `(forks × FORK_WEIGHT + views) / (age_hours + OFFSET) ^
 * GRAVITY`, the shape Hacker News and Reddit's "hot" made familiar: engagement
 * pushes a story up, age pulls it down, so the page turns over instead of being
 * frozen by whatever collected views first. A fork outweighs a view because it
 * is the stronger signal (someone took the story somewhere). OFFSET keeps a
 * story minutes old from dividing by ~0; GRAVITY 1.5 halves a score in roughly
 * a day and a half. Zero-engagement stories score 0 and tie-break by recency,
 * so a quiet index degrades to Newest, not to arbitrary order.
 * ponytail: built from the two all-time counters we already keep — there is no
 * per-event timestamp for views/forks to window on. Swap in a windowed count if
 * the counters ever move to an event table.
 */
export const TRENDING_FORK_WEIGHT = 5;
export const TRENDING_GRAVITY = 1.5;
export const TRENDING_AGE_OFFSET_HOURS = 2;
const MS_PER_HOUR = 3_600_000;

/** The `/s` ORDER BY for every StoryIndexSort. The three the character shelf
 *  also offers delegate to it, so shelf and index can never rank differently. */
function storyIndexOrder(sort: StoryIndexSort, now: number) {
  switch (sort) {
    case "top":
    case "viewed":
    case "new":
      return chatShelfOrder(sort);
    case "messages":
      return [descNullsLast(publishedChat.messageCount), descNullsLast(publishedChat.publishedAt)];
    case "trending": {
      // Cast to float8 BEFORE multiplying: `fork_count * 5` in int4 arithmetic
      // overflows past ~429M forks and turns the whole page into a 500 (the
      // suite found this with an extreme row — a rank must never be an error).
      // GREATEST(…, 0): a published_at in the future (clock skew) must not push
      // the base of power() negative — a fractional power of a negative number
      // is a query ERROR in Postgres, not a low score.
      const ageHours = sql`(greatest(${now}::bigint - ${publishedChat.publishedAt}, 0)::float8 / ${MS_PER_HOUR}::float8)`;
      return [
        sql`((${publishedChat.forkCount}::float8 * ${TRENDING_FORK_WEIGHT}::float8 + ${publishedChat.viewCount}::float8) / power(${ageHours} + ${TRENDING_AGE_OFFSET_HOURS}::float8, ${TRENDING_GRAVITY}::float8)) desc`,
        descNullsLast(publishedChat.publishedAt),
      ];
    }
    default:
      return assertNever(sort);
  }
}

/** What narrows the `/s` feed besides its sort. */
export interface StoryIndexFilter {
  /** Lower-cased search words (`searchTerms()`); every one must appear in the
   *  title, description or character name. */
  terms?: readonly string[];
  /** Oldest `published_at` to keep (`timeframeCutoff()`), or null/absent for any time. */
  since?: number | null;
  limit?: number;
}

/**
 * The global stories feed. A content shelf like the character shelf, so
 * ANONYMOUS ROWS ARE INCLUDED (they render "Anonymous"; the filter posture is
 * documented on {@link listPublishedChatsForCharacter}). The INNER JOIN on the
 * live catalog is the gallery's posture: a story whose character was archived
 * or removed stays readable at `/s/<id>` but stops headlining the browse
 * surface — and it guarantees every row's pinned-card art still resolves
 * through the public-avatar gate.
 *
 * Search matches title, description and character name — NOT the publisher's
 * handle: an anonymous row's publisher never leaves the database (decision 1),
 * so a handle search would either skip those rows or, worse, confirm who wrote
 * one. Each term is an escaped ILIKE `%term%` (see `escapeLike`), ANDed across
 * terms, so `100%` searches for "100%" and not everything.
 * EXPLAINed at 200k rows, ~196k live (rule 14): Trending ~31 ms and Most
 * messages ~27 ms (top-N heapsort over the live set — no index can order by a
 * computed score or an unindexed count; the same honest cost the gallery's
 * counted sorts carry), a time window on any sort under 1 ms (it rides
 * `published_chat_live_recent_idx`), and a search that MATCHES NOTHING ~94 ms
 * (it walks the whole live set in recency order; a query with hits stops at the
 * cap). Deliberately NOT cached — a publisher sees their story the moment it
 * lands.
 * ponytail: ILIKE cannot use a btree, so search scans the live set. Add a
 * pg_trgm GIN index on title/description/character_name (a migration that also
 * needs CREATE EXTENSION) when a search shows in slow-query logs.
 */
export async function listPublishedChats(
  sort: StoryIndexSort,
  { terms = [], since = null, limit = STORIES_FEED_CAP }: StoryIndexFilter = {},
): Promise<StoryIndexRow[]> {
  const termClauses = terms.slice(0, SEARCH_MAX_TERMS).map((term) => {
    const pattern = `%${escapeLike(term)}%`;
    return or(
      ilike(publishedChat.title, pattern),
      ilike(publishedChat.description, pattern),
      ilike(publishedChat.characterName, pattern),
    );
  });
  return db
    .select({ ...publishedChatCardCols, characterCardId: publishedChat.characterCardId })
    .from(publishedChat)
    .innerJoin(
      publishedCharacter,
      and(eq(publishedCharacter.publicId, publishedChat.characterPublicId), liveCharacter()),
    )
    .where(
      and(
        liveOnly(),
        since === null ? undefined : gte(publishedChat.publishedAt, since),
        ...termClauses,
      ),
    )
    .orderBy(...storyIndexOrder(sort, displayNowMs()))
    .limit(limit);
}

/** Nav threshold: the sidebar offers Stories once this many live stories exist. */
const STORIES_NAV_MIN = Math.max(1, numEnv(process.env.CHAR_STORIES_NAV_MIN, 5));

/**
 * Whether the sidebar offers Stories. The `galleryNavVisible()` shape minus the
 * launch flag (decision: the page is always live — its content is already
 * public via `/c` shelves — only the nav slot is volume-gated): an
 * `OFFSET n-1 LIMIT 1` existence probe, never a `count(*)`, because the shell
 * runs this on nearly every navigation. False on any failure — a nav entry for
 * an optional surface must not take the shell down (the gallery's documented
 * rule-7 exception).
 */
export async function storiesNavVisible(): Promise<boolean> {
  try {
    const rows = await db
      .select({ one: sql`1` })
      .from(publishedChat)
      .where(liveOnly())
      .limit(1)
      .offset(STORIES_NAV_MIN - 1);
    return rows.length > 0;
  } catch {
    return false;
  }
}

/* ── Story openings: the index card's blurb when the publisher wrote none ──── */

/**
 * How far into a transcript the opening may sit. The line we want is the
 * character's first reply AFTER the reader's first message (the default title
 * is that first user message, so the reply is what the title does not already
 * say); a story whose first exchange lies deeper than this is not a story
 * whose opening a blurb can carry. Bounds the per-story index range so the
 * LATERAL never walks a 500-message transcript.
 */
export const OPENING_WINDOW_SEQ = 40;

/**
 * The opening line of many stories in ONE query — `publicId → raw message
 * content` (markdown, macros already resolved at freeze time; run it through
 * `plainExcerpt` before showing it). Per story, preference order: the first
 * `character` message after the first `user` message, else the first
 * `character` message, else the first message at all — so a greeting-only
 * story still has a line. One LATERAL `LIMIT 1` per id over the PK's
 * `(published_chat_id, seq)` range, so only ONE content row per story is ever
 * fetched. Absent ids (removed stories) are simply missing from the map.
 */
export async function storyOpenings(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db.execute<{ id: string; content: string | null }>(sql`
    SELECT p.id, m.content
      FROM unnest(${sql.param(unique)}::text[]) AS p(id)
      LEFT JOIN LATERAL (
        SELECT m.content
          FROM ${publishedChatMessage} m
         WHERE m.published_chat_id = p.id
           AND m.seq <= ${OPENING_WINDOW_SEQ}
         ORDER BY
           (m.role = 'character' AND m.seq > COALESCE((
              SELECT min(u.seq) FROM ${publishedChatMessage} u
               WHERE u.published_chat_id = p.id AND u.role = 'user'
                 AND u.seq <= ${OPENING_WINDOW_SEQ}), 0)) DESC,
           (m.role = 'character') DESC,
           m.seq
         LIMIT 1
      ) m ON true
  `);
  const map = new Map<string, string>();
  for (const r of rows.rows) if (r.content) map.set(r.id, r.content);
  return map;
}
