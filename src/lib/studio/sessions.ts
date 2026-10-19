// Studio session store — per-character conversations with the studio assistant
// (docs/architecture/studio.md). Mirrors the chat store's discipline:
// every mutation runs under a per-user advisory lock (withChatTx), reads are
// userId-scoped everywhere (a foreign ref is the SAME miss as an absent one),
// and wire shapes come exclusively from studio-schema.ts.
//
// Deleting a session deletes the THREAD only: turns cascade off the session,
// but generated images are referenced by id (no FK) and always survive.

import { randomUUID } from "crypto";
import { visualIdentityPatchSchema, type VisualIdentityPatch } from "@/lib/images/visual-identity";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { studioActive, studioSession, studioTurn } from "@/db/schema/studio";
import { characterLineage } from "@/db/schema/character";
import { generatedImage } from "@/db/schema/images";
import { withChatTx, lockKey, type Tx } from "@/lib/chat/chat-locks";
import { newPublicId } from "@/lib/short-id";
import { nowMs } from "@/lib/now";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import { imageTierUrls } from "@/lib/images/urls";
import { findUserImage } from "@/lib/images/library";
import { hasLiveRenderTask } from "@/lib/images/render-tasks";
import {
  studioAssistantBlobSchema,
  imageIdListSchema,
  failureListSchema,
  orientationColumnSchema,
  type StudioTurnFailure,
  type StudioAssistantBlob,
  type StudioOrientation,
  type StudioImageWire,
  type StudioSessionListItem,
  type StudioSessionWire,
  type StudioTurnStatus,
  type StudioTurnWire,
} from "@/lib/studio/studio-schema";
import { z } from "zod";

/** Reserved per-user lock key for pointer/create races (chat's POINTERS_KEY twin). */
const STUDIO_POINTERS_KEY = "\x01studio-pointers";

/** Per-session lock key — serializes turn appends, image attaches, renames. */
export function studioLockKey(userId: string, sessionId: string): string {
  return lockKey(userId, `studio:${sessionId}`);
}

export interface StudioSessionRow {
  id: string;
  shortId: string;
  userId: string;
  characterLineageId: string;
  title: string;
  titleLocked: boolean;
  lowBalanceWarnedAt: number | null;
  /** The session-list thumbnail's preferred source — see studio.ts. */
  lastSelectedImageId: string | null;
  /** The LLM lore-hook opener, once generated — see studio.ts. */
  openerText: string | null;
  /** This session's trait override over the character's pinned visual identity
   *  ("give her silver hair") — layered at prompt time, never written to the
   *  character. Null = none. Parsed at the row boundary (rule 4). */
  visualOverride: VisualIdentityPatch | null;
  createdAt: number;
  updatedAt: number;
}

export interface StudioTurnRow {
  id: string;
  /** The turn's humane short ref — the ONLY id the client ever sees (§10 A2). */
  shortId: string;
  sessionId: string;
  userId: string;
  seq: number;
  userText: string;
  status: StudioTurnStatus;
  assistant: StudioAssistantBlob | null;
  imagePrompt: string | null;
  modelId: string | null;
  orientation: StudioOrientation | null;
  /** ↪ Reference init image id (server-only column; wire gets a derived {id,url}). */
  referenceImageId: string | null;
  imagesRequested: number;
  imageIds: string[];
  failures: StudioTurnFailure[];
  attempts: number;
  nextAttemptAt: number | null;
  /** Queue-runner ownership deadline (audit ST-F4); null = unleased. */
  leasedUntil: number | null;
  createdAt: number;
}

const statusSchema = z.enum(["queued", "ready", "declined", "failed"]);

type RawTurn = typeof studioTurn.$inferSelect;
type RawSession = typeof studioSession.$inferSelect;

export function toSessionRow(r: RawSession): StudioSessionRow {
  const override = visualIdentityPatchSchema.safeParse(r.visualOverride);
  return {
    ...r,
    titleLocked: r.titleLocked,
    visualOverride: override.success && Object.keys(override.data).length > 0 ? override.data : null,
  };
}

/** Record a studio trait change on THIS session only — the Studio explores, it
 *  never edits the character (creator_cast_member.visual is untouched). The
 *  canonical reference is not used while an override is active (turns.ts). */
export async function setSessionVisualOverride(
  userId: string,
  session: StudioSessionRow,
  patch: VisualIdentityPatch,
): Promise<void> {
  await db
    .update(studioSession)
    .set({ visualOverride: patch, updatedAt: nowMs() })
    .where(and(eq(studioSession.userId, userId), eq(studioSession.id, session.id)));
}

export function toTurnRow(r: RawTurn): StudioTurnRow {
  return {
    id: r.id,
    shortId: r.shortId,
    sessionId: r.sessionId,
    userId: r.userId,
    seq: r.seq,
    userText: r.userText,
    status: statusSchema.catch("failed").parse(r.status),
    assistant:
      r.assistant == null ? null : (studioAssistantBlobSchema.catch({
        reply: "",
        chips: [],
        decline: null,
        lowBalanceAside: false,
      }).parse(r.assistant) satisfies StudioAssistantBlob),
    imagePrompt: r.imagePrompt,
    modelId: r.modelId,
    orientation: orientationColumnSchema.parse(r.orientation),
    referenceImageId: r.referenceImageId,
    imagesRequested: r.imagesRequested,
    imageIds: imageIdListSchema.parse(r.imageIds),
    failures: failureListSchema.parse(r.failures),
    attempts: r.attempts,
    nextAttemptAt: r.nextAttemptAt,
    leasedUntil: r.leasedUntil,
    createdAt: r.createdAt,
  };
}

export function sessionToWire(s: StudioSessionRow): StudioSessionWire {
  return {
    // §10 A2: the wire id IS the ref — `s.id` (the uuid) never crosses.
    id: s.shortId,
    title: s.title,
    titleLocked: s.titleLocked,
    openerText: s.openerText,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

/** Wire projection of a turn. `imagePrompt`/`modelId`/`orientation` NEVER cross
 *  here — the product hides prompt engineering entirely. Image ids resolve to
 *  URLs through the caller-supplied hash map (deleted images silently drop). */
/**
 * `byId` maps the INTERNAL image id to the pair the wire needs: the bytes URL,
 * and the image's humane SHORT ref. Turn rows store internal ids (`image_ids`,
 * `reference_image_id`), but since §10 A2 the client only ever sees refs — so
 * the translation happens here, once, at the wire boundary.
 */
export function turnToWire(
  t: StudioTurnRow,
  byId: Map<string, { hash: string; ref: string }>,
  /** A live durable render task owns a missing image (`fillingTurnIds`). */
  liveTask = false,
): StudioTurnWire {
  const images: StudioImageWire[] = [];
  for (const id of t.imageIds) {
    const row = byId.get(id);
    if (row) images.push({ id: row.ref, ...imageTierUrls(row.hash) });
  }
  // Same resolution rule as images: not in the map (deleted / refused / not
  // included by the caller) → the wire simply carries no reference.
  const refRow = t.referenceImageId ? byId.get(t.referenceImageId) : undefined;
  return {
    id: t.shortId,
    seq: t.seq,
    userText: t.userText,
    status: t.status,
    assistant: t.assistant,
    imagesRequested: t.imagesRequested,
    images,
    failures: t.failures,
    reference: refRow ? { id: refRow.ref, ...imageTierUrls(refRow.hash) } : null,
    filling: t.status === "ready" && ((t.leasedUntil ?? 0) > nowMs() || liveTask),
    createdAt: t.createdAt,
  };
}

/** Which of these turns have a live durable render task (a 202'd image the
 *  sweeper will still attach). Only short READY turns can — usually none, so
 *  this is at most one cheap indexed read per such turn. */
export async function fillingTurnIds(userId: string, turns: StudioTurnRow[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const t of turns) {
    if (t.status !== "ready" || t.imageIds.length >= t.imagesRequested) continue;
    if (await hasLiveRenderTask(userId, "studio_turn", t.id)) out.add(t.id);
  }
  return out;
}

/** internal id → { hash, humane ref } for the OWNER's non-refused images
 *  (provenance discipline). */
export async function imageHashMap(
  userId: string,
  ids: string[],
): Promise<Map<string, { hash: string; ref: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: generatedImage.id, hash: generatedImage.hash, ref: generatedImage.shortId })
    .from(generatedImage)
    .where(
      and(
        eq(generatedImage.userId, userId),
        inArray(generatedImage.id, ids),
        sql`${generatedImage.screenVerdict} <> 'refuse'`,
      ),
    );
  return new Map(rows.map((r) => [r.id, { hash: r.hash, ref: r.ref }]));
}

// ── resolution ───────────────────────────────────────────────────────────────

/** Resolve a session URL ref — the humane short id, the ONLY form anything
 *  accepts since §10 A2 — UNDER this user. Foreign or unknown → null,
 *  indistinguishable (A10). The `OR id = ref` uuid tolerance this carried had
 *  zero callers: every one in `src/` and `scripts/` already passed a short id,
 *  and the page route redirected a uuid away before reaching here. */
export async function resolveStudioSession(
  userId: string,
  ref: string,
): Promise<StudioSessionRow | null> {
  const rows = await db
    .select()
    .from(studioSession)
    .where(
      and(
        eq(studioSession.userId, userId),
        eq(studioSession.shortId, ref),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? toSessionRow(row) : null;
}

/** The session whose turn produced this image (`studio_turn.image_ids` holds
 *  the image's internal id), while that session still exists — deleting a
 *  session cascades its turns, so a deleted one is simply not found. Null for
 *  every non-studio image too (chat, portraits, the form studio). Both tables
 *  userId-scoped (rule 6). */
export async function findStudioSessionForImage(
  userId: string,
  imageId: string,
): Promise<{ shortId: string; characterLineageId: string } | null> {
  const rows = await db
    .select({
      shortId: studioSession.shortId,
      characterLineageId: studioSession.characterLineageId,
    })
    .from(studioTurn)
    .innerJoin(studioSession, eq(studioSession.id, studioTurn.sessionId))
    .where(
      and(
        eq(studioTurn.userId, userId),
        eq(studioSession.userId, userId),
        sql`${studioTurn.imageIds} @> ${JSON.stringify([imageId])}::jsonb`,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

// ── CRUD ─────────────────────────────────────────────────────────────────────

export async function createStudioSession(
  userId: string,
  characterLineageId: string,
): Promise<StudioSessionRow> {
  const now = nowMs();
  const row: RawSession = {
    id: randomUUID(),
    shortId: newPublicId(),
    userId,
    characterLineageId,
    title: "",
    titleLocked: false,
    lowBalanceWarnedAt: null,
    lastSelectedImageId: null,
    openerText: null,
    visualOverride: null,
    createdAt: now,
    updatedAt: now,
  };
  await withChatTx(lockKey(userId, STUDIO_POINTERS_KEY), async (tx) => {
    await tx.insert(studioSession).values(row);
    await setStudioActiveTx(tx, userId, characterLineageId, row.id);
  });
  return toSessionRow(row);
}

async function setStudioActiveTx(
  tx: Tx,
  userId: string,
  characterLineageId: string,
  sessionId: string,
): Promise<void> {
  await tx
    .insert(studioActive)
    .values({ userId, characterLineageId, sessionId })
    .onConflictDoUpdate({
      target: [studioActive.userId, studioActive.characterLineageId],
      set: { sessionId },
    });
}

export async function setStudioActive(
  userId: string,
  characterLineageId: string,
  sessionId: string,
): Promise<void> {
  await withChatTx(lockKey(userId, STUDIO_POINTERS_KEY), (tx) =>
    setStudioActiveTx(tx, userId, characterLineageId, sessionId),
  );
}

/** The session a visit to this character resumes: the active pointer when it
 *  still resolves, else the most recently updated session, else null. */
export async function getActiveStudioSession(
  userId: string,
  characterLineageId: string,
): Promise<StudioSessionRow | null> {
  const ptr = await db
    .select({ sessionId: studioActive.sessionId })
    .from(studioActive)
    .where(
      and(
        eq(studioActive.userId, userId),
        eq(studioActive.characterLineageId, characterLineageId),
      ),
    )
    .limit(1);
  const pointed = ptr[0]?.sessionId;
  if (pointed) {
    const rows = await db
      .select()
      .from(studioSession)
      .where(and(eq(studioSession.userId, userId), eq(studioSession.id, pointed)))
      .limit(1);
    const row = rows[0];
    if (row) return toSessionRow(row);
  }
  const newest = await db
    .select()
    .from(studioSession)
    .where(
      and(
        eq(studioSession.userId, userId),
        eq(studioSession.characterLineageId, characterLineageId),
      ),
    )
    .orderBy(desc(studioSession.updatedAt))
    .limit(1);
  const row = newest[0];
  return row ? toSessionRow(row) : null;
}

/** Session list for the pill dropdown: newest first, with turn counts and a
 *  best-image thumb (the latest delivered image still in the library). */
export async function listStudioSessions(
  userId: string,
  characterLineageId: string,
): Promise<{ sessions: StudioSessionListItem[]; activeSessionRef: string | null }> {
  const rows = await db
    .select()
    .from(studioSession)
    .where(
      and(
        eq(studioSession.userId, userId),
        eq(studioSession.characterLineageId, characterLineageId),
      ),
    )
    .orderBy(desc(studioSession.updatedAt));
  if (rows.length === 0) return { sessions: [], activeSessionRef: null };

  const ids = rows.map((r) => r.id);
  const counts = await db
    .select({ sessionId: studioTurn.sessionId, n: sql<number>`count(*)::int` })
    .from(studioTurn)
    .where(inArray(studioTurn.sessionId, ids))
    .groupBy(studioTurn.sessionId);
  const countBy = new Map(counts.map((c) => [c.sessionId, c.n]));

  // Latest imaged turn per session (DISTINCT ON walks the (session_id, seq) key).
  const imaged = await db.execute<{ session_id: string; image_ids: unknown }>(sql`
    SELECT DISTINCT ON (session_id) session_id, image_ids
    FROM ${studioTurn}
    WHERE ${inArray(studioTurn.sessionId, ids)} AND jsonb_array_length(image_ids) > 0
    ORDER BY session_id, seq DESC
  `);
  const lastImageId = new Map<string, string>();
  for (const r of imaged.rows) {
    const list = imageIdListSchema.parse(r.image_ids);
    const last = list.at(-1);
    if (last) lastImageId.set(r.session_id, last);
  }
  // "Best image" (slice 5): prefer the image the user last deliberately
  // selected on the canvas over the latest-imaged-turn fallback above. Both
  // ids feed the SAME hash lookup — userId-scoped + refused-excluded, so a
  // foreign/deleted/refused selected id simply produces no hash, which IS the
  // fallback trigger below.
  const selectedIds = rows.map((r) => r.lastSelectedImageId).filter((id) => id != null);
  const hashes = await imageHashMap(userId, [...new Set([...lastImageId.values(), ...selectedIds])]);

  const active = await db
    .select({ sessionId: studioActive.sessionId })
    .from(studioActive)
    .where(
      and(
        eq(studioActive.userId, userId),
        eq(studioActive.characterLineageId, characterLineageId),
      ),
    )
    .limit(1);

  // `studio_active.session_id` is the uuid FK; the wire wants the ref, and the
  // session it points at is always one of `rows`.
  const refById = new Map(rows.map((r) => [r.id, r.shortId]));
  const activeId = active[0]?.sessionId;
  return {
    sessions: rows.map((r) => {
      const selectedHash = r.lastSelectedImageId ? hashes.get(r.lastSelectedImageId)?.hash : undefined;
      const imgId = lastImageId.get(r.id);
      return {
        ...sessionToWire(toSessionRow(r)),
        turnCount: countBy.get(r.id) ?? 0,
        thumbHash: selectedHash ?? (imgId ? (hashes.get(imgId)?.hash ?? null) : null),
      };
    }),
    activeSessionRef: activeId ? (refById.get(activeId) ?? null) : null,
  };
}

/** Persist the canvas's last-deliberately-selected image for a session (the
 *  session-list thumbnail's preferred source). No lock needed — a single
 *  independent column with no cross-field invariant to protect. */
export async function setLastSelectedImage(
  userId: string,
  session: StudioSessionRow,
  imageRef: string,
): Promise<void> {
  // The client names the image by its humane SHORT ref (§10 A2), but the column
  // is internal storage — the same tier as `studio_turn.image_ids` — so it is
  // resolved once here rather than storing whatever string arrived.
  //
  // An unresolvable ref (foreign, unknown, refused, since-deleted) CLEARS the
  // pointer rather than being ignored, which keeps the documented behaviour
  // ("validated at read time, falls back to LATEST") while never persisting a
  // client-supplied value: picking a dead image drops the stale thumbnail
  // instead of pinning the previous one forever.
  const image = await findUserImage(userId, imageRef);
  await db
    .update(studioSession)
    .set({ lastSelectedImageId: image?.id ?? null })
    .where(and(eq(studioSession.userId, userId), eq(studioSession.id, session.id)));
}

/** Full thread read for the studio page / polling. */
export async function getStudioSessionTurns(
  userId: string,
  session: StudioSessionRow,
): Promise<StudioTurnWire[]> {
  const raw = await db
    .select()
    .from(studioTurn)
    .where(eq(studioTurn.sessionId, session.id))
    .orderBy(studioTurn.seq);
  const turns = raw.map(toTurnRow);
  const live = await fillingTurnIds(userId, turns);
  const hashById = await imageHashMap(
    userId,
    turns.flatMap((t) =>
      t.referenceImageId ? [...t.imageIds, t.referenceImageId] : t.imageIds,
    ),
  );
  return turns.map((t) => turnToWire(t, hashById, live.has(t.id)));
}

export async function renameStudioSession(
  userId: string,
  session: StudioSessionRow,
  title: string,
): Promise<void> {
  await withChatTx(studioLockKey(userId, session.id), async (tx) => {
    await tx
      .update(studioSession)
      .set({ title, titleLocked: true, updatedAt: nowMs() })
      .where(and(eq(studioSession.userId, userId), eq(studioSession.id, session.id)));
  });
}

/** Deletes the THREAD only — turns cascade; images/library are untouched by
 *  construction (no FK from turns to images). Clears a pointing active row. */
export async function deleteStudioSession(
  userId: string,
  session: StudioSessionRow,
): Promise<void> {
  // Lifecycle: queued turns die with the session — that IS the user's cancel,
  // so read them before the cascade erases the evidence. Emitted post-commit.
  const queued = await db
    .select({ id: studioTurn.id })
    .from(studioTurn)
    .where(
      and(
        eq(studioTurn.userId, userId),
        eq(studioTurn.sessionId, session.id),
        eq(studioTurn.status, "queued"),
      ),
    );
  await withChatTx(lockKey(userId, STUDIO_POINTERS_KEY), async (tx) => {
    await tx
      .delete(studioSession)
      .where(and(eq(studioSession.userId, userId), eq(studioSession.id, session.id)));
    await tx
      .delete(studioActive)
      .where(and(eq(studioActive.userId, userId), eq(studioActive.sessionId, session.id)));
  });
  for (const t of queued) {
    emitJobEvent(userId, "job_canceled", {
      kind: "studio_turn",
      job_id: t.id,
      session_id: session.id,
      reason: "user_canceled",
    });
  }
}
