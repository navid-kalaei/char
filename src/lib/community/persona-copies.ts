/**
 * "Use this persona" — the idempotent copy, and the upstream update offer
 * (community architecture §3.4, persona wireframe §03/§04; slice 3b).
 *
 * The copy crosses the isolation boundary the OTHER way from publishing: a
 * public snapshot becomes a private, fully-owned `persona` row. Two rules:
 *
 *  1. **Provenance is the dedup** (decision in the brief): the copy carries
 *     `based_on_public_id`, and the CTA's state is simply "do I already have a
 *     persona with this `based_on_public_id`". There is no separate
 *     "copied" table and no client-side guard — a second tap OPENS the copy the
 *     user already has, it never mints a duplicate.
 *  2. **Upstream updates are OFFERED, never pushed** (§10.4). A published
 *     persona's new version changes nothing about anyone's copy until they pick
 *     an option, and an EDITED copy can never be overwritten by the one-tap
 *     path — that requires the explicit `overwrite` choice.
 *
 * `based_on_seq` means "the source version this copy is RECONCILED with", not
 * "the version whose bytes are in here". That one definition is what lets
 * "Keep mine" dismiss the badge with no extra column: dismissing advances the
 * seq without touching content, so the offer returns on the NEXT publish.
 */

import { randomUUID } from "crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, persona as personaTable, publishedPersona, publishedPersonaVersion } from "@/db/index";
import { setActivePersona } from "@/lib/personas/personas";
import { isPublicId, newPublicId } from "@/lib/short-id";
import type { UpstreamMode } from "@/lib/community/types";
import { nowMs } from "@/lib/now";
import { personaAvatarApi } from "@/lib/api-urls";

/** One live published persona's current version — the bytes a copy takes. */
interface SourceVersion {
  publicId: string;
  seq: number;
  name: string;
  description: string;
  avatarBlob: Buffer | null;
}

async function loadCurrentVersion(publicId: string): Promise<SourceVersion | null> {
  if (!isPublicId(publicId)) return null;
  const rows = await db
    .select({
      publicId: publishedPersona.publicId,
      seq: publishedPersona.currentSeq,
      name: publishedPersonaVersion.name,
      description: publishedPersonaVersion.description,
      avatarBlob: publishedPersonaVersion.avatarBlob,
    })
    .from(publishedPersona)
    .innerJoin(
      publishedPersonaVersion,
      and(
        eq(publishedPersonaVersion.publicId, publishedPersona.publicId),
        eq(publishedPersonaVersion.seq, publishedPersona.currentSeq),
      ),
    )
    .where(and(eq(publishedPersona.publicId, publicId), isNull(publishedPersona.removedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/** The avatar URL shape personas.ts uses — versioned so a changed blob isn't
 *  masked by the year-long immutable cache on the serving route. */
function avatarPathFor(personaRef: string, at: number): string {
  return personaAvatarApi(personaRef, at);
}

export type CopyPersonaResult =
  | { ok: true; personaRef: string; seq: number; name: string; alreadyHad: boolean }
  | { ok: false; code: "not_found" };

/**
 * Copy the current version of a published persona into the caller's own
 * personas (wireframe §03 state A → B), and make it active — the toast says
 * "Added to your personas · now active", so the write has to match the copy.
 *
 * Idempotent under a double tap: the existence check and the insert run inside
 * ONE advisory-locked transaction keyed by (user, source). A plain read-then-
 * insert is not enough — under READ COMMITTED two concurrent taps can both see
 * "no copy yet" and both insert (the same class of bug the chat-tree locks
 * exist for; there is no unique index to lean on here because the §04
 * "save as a separate copy" branch deliberately allows a SECOND copy of the
 * same source).
 */
export async function copyPublishedPersona(
  userId: string,
  publicId: string,
): Promise<CopyPersonaResult> {
  const source = await loadCurrentVersion(publicId);
  if (!source) return { ok: false, code: "not_found" };

  const outcome = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`persona-copy:${userId}:${publicId}`}, 0))`,
    );
    const existing = await tx
      .select({ ref: personaTable.shortId, name: personaTable.name })
      .from(personaTable)
      .where(
        and(eq(personaTable.userId, userId), eq(personaTable.basedOnPublicId, source.publicId)),
      )
      .limit(1);
    const had = existing[0];
    if (had) return { personaRef: had.ref, name: had.name, alreadyHad: true };

    const id = randomUUID();
    const ref = newPublicId();
    const now = nowMs();
    await tx.insert(personaTable).values({
      id,
      shortId: ref,
      userId,
      name: source.name,
      description: source.description,
      title: "",
      position: 0,
      depth: 2,
      role: 0,
      lorebook: "",
      // The avatar is a BYTE copy, like a published version's (§10.3): the
      // copy's avatar must not break if the creator later deletes the source.
      avatarBlob: source.avatarBlob,
      avatarPath: source.avatarBlob ? avatarPathFor(ref, now) : null,
      basedOnPublicId: source.publicId,
      basedOnSeq: source.seq,
      createdAt: now,
      updatedAt: now,
    });
    return { personaRef: ref, name: source.name, alreadyHad: false };
  });

  // Outside the tx: a fresh copy becomes the active persona (and, for a user's
  // FIRST persona, seeds the pref row). Never on the already-had path — that tap
  // is "open what I have", not "switch my identity".
  if (!outcome.alreadyHad) await setActivePersona(userId, outcome.personaRef);

  return { ok: true, seq: source.seq, ...outcome };
}

// ── The upstream update offer (§10.4 offer-never-push, wireframe §04) ────────

export interface UpstreamOffer {
  /** The caller's own persona (the copy), by its short ref — §10 A2's id. */
  personaRef: string;
  publicId: string;
  /** The version this copy is reconciled with. */
  basedOnSeq: number;
  /** The source's current version. */
  currentSeq: number;
  /** True when the copy's name/description no longer match the version it came
   *  from — the difference between a one-tap update and a three-way choice. */
  edited: boolean;
  /** Hi-fi §04's "what changes" panel: the fields that actually differ between
   *  the version this copy sits on and the one being offered. Empty when the
   *  creator republished without touching name or description (possible — a new
   *  avatar alone is a new version). */
  changes: UpstreamChange[];
}

export interface UpstreamChange {
  field: "Name" | "Description";
  from: string;
  to: string;
}

/**
 * Every copy in this user's roster that has a newer source version. Drives the
 * quiet "Update available" badge; an empty map is the common case, so the whole
 * thing is one join and a per-offer baseline lookup (a roster is a handful of
 * rows — this is not a scan surface).
 */
export async function upstreamOffersFor(userId: string): Promise<Map<string, UpstreamOffer>> {
  // Keyed by the same ref `Persona.id` carries, so the page can pair the two.
  return new Map((await loadOffers(userId)).map((o) => [o.personaRef, o]));
}

/**
 * The one offer query. ONE round trip whether the caller wants the whole roster
 * or a single copy (`personaRef`), because the "have you edited it?" baseline is
 * a second join — not a lookup per row.
 *
 * Both version joins are LEFT, and each selects only `name`/`description`: the
 * comparison needs two strings, and `published_persona_version` also carries the
 * avatar BYTE COPY (megabytes). Selecting the row wholesale to compare two
 * columns would drag every offer's avatar across the wire on every roster paint.
 *
 * The SECOND join is the offered version — the same table aliased, because §04's
 * "what changes" panel is baseline-vs-offered, and asking for it separately would
 * be one round trip per offer.
 */
const offeredVersion = alias(publishedPersonaVersion, "offered_version");

/** The uuid rides along INSIDE this module only — `applyUpstream` writes by PK,
 *  every exported shape speaks refs. */
type OfferRow = UpstreamOffer & { rowId: string };

async function loadOffers(userId: string, personaRef?: string): Promise<OfferRow[]> {
  const rows = await db
    .select({
      rowId: personaTable.id,
      personaRef: personaTable.shortId,
      publicId: publishedPersona.publicId,
      basedOnSeq: personaTable.basedOnSeq,
      currentSeq: publishedPersona.currentSeq,
      name: personaTable.name,
      description: personaTable.description,
      baselineName: publishedPersonaVersion.name,
      baselineDescription: publishedPersonaVersion.description,
      offeredName: offeredVersion.name,
      offeredDescription: offeredVersion.description,
    })
    .from(personaTable)
    .innerJoin(publishedPersona, eq(publishedPersona.publicId, personaTable.basedOnPublicId))
    .leftJoin(
      publishedPersonaVersion,
      and(
        eq(publishedPersonaVersion.publicId, personaTable.basedOnPublicId),
        eq(publishedPersonaVersion.seq, personaTable.basedOnSeq),
      ),
    )
    .leftJoin(
      offeredVersion,
      and(
        eq(offeredVersion.publicId, publishedPersona.publicId),
        eq(offeredVersion.seq, publishedPersona.currentSeq),
      ),
    )
    .where(
      and(
        eq(personaTable.userId, userId),
        personaRef === undefined ? undefined : eq(personaTable.shortId, personaRef),
        isNull(publishedPersona.removedAt),
        sql`${personaTable.basedOnSeq} < ${publishedPersona.currentSeq}`,
      ),
    );

  const offers: OfferRow[] = [];
  for (const row of rows) {
    if (row.basedOnSeq === null) continue; // both based_on columns are written together
    const changes: UpstreamChange[] = [];
    // Baseline-vs-offered, NOT copy-vs-offered: the panel answers "what did the
    // creator change", which is the question the one-tap update turns on. An
    // edited copy's own drift is the OTHER modal's subject.
    if (row.baselineName !== null && row.offeredName !== null && row.baselineName !== row.offeredName) {
      changes.push({ field: "Name", from: row.baselineName, to: row.offeredName });
    }
    if (
      row.baselineDescription !== null &&
      row.offeredDescription !== null &&
      row.baselineDescription !== row.offeredDescription
    ) {
      changes.push({
        field: "Description",
        from: row.baselineDescription,
        to: row.offeredDescription,
      });
    }
    offers.push({
      rowId: row.rowId,
      personaRef: row.personaRef,
      publicId: row.publicId,
      basedOnSeq: row.basedOnSeq,
      currentSeq: row.currentSeq,
      changes,
      // A missing baseline (impossible today — version rows are append-only and
      // never deleted) reads as EDITED: the safe side of a data surprise is the
      // one that refuses to overwrite the user's copy.
      edited:
        row.baselineName === null ||
        row.baselineName !== row.name ||
        row.baselineDescription !== row.description,
    });
  }
  return offers;
}

export type UpstreamResult =
  | { ok: true; mode: UpstreamMode; personaRef: string; seq: number }
  | { ok: false; code: "not_found" | "no_update" | "edited" };

/**
 * Apply one answer. Every branch re-derives the offer server-side (the client's
 * view can be stale), so `update` on a copy that was edited in another tab is
 * refused, not applied.
 */
export async function applyUpstream(
  userId: string,
  personaRef: string,
  mode: UpstreamMode,
): Promise<UpstreamResult> {
  // Scoped to THIS persona — acting on one copy must not read (and compute the
  // edited-state of) the caller's entire roster.
  const offer = (await loadOffers(userId, personaRef))[0];
  if (!offer) {
    // Either the persona isn't the caller's (isolation: a foreign ref is the same
    // miss as an absent one), or there is genuinely nothing to update.
    const own = await db
      .select({ id: personaTable.id })
      .from(personaTable)
      .where(and(eq(personaTable.shortId, personaRef), eq(personaTable.userId, userId)))
      .limit(1);
    return { ok: false, code: own[0] ? "no_update" : "not_found" };
  }
  const rowId = offer.rowId;

  if (mode === "update" && offer.edited) return { ok: false, code: "edited" };

  const latest = await loadCurrentVersion(offer.publicId);
  // The source was tombstoned between the offer read and now.
  if (!latest) return { ok: false, code: "not_found" };
  const now = nowMs();

  if (mode === "separate") {
    const id = randomUUID();
    const ref = newPublicId();
    await db.insert(personaTable).values({
      id,
      shortId: ref,
      userId,
      name: latest.name,
      description: latest.description,
      title: "",
      position: 0,
      depth: 2,
      role: 0,
      lorebook: "",
      avatarBlob: latest.avatarBlob,
      avatarPath: latest.avatarBlob ? avatarPathFor(ref, now) : null,
      basedOnPublicId: latest.publicId,
      basedOnSeq: latest.seq,
      createdAt: now,
      updatedAt: now,
    });
    // The original is reconciled too — it keeps its content, but it has now
    // ANSWERED this version, so the badge clears instead of nagging forever.
    await reconcile(userId, rowId, latest.seq, now);
    return { ok: true, mode, personaRef: ref, seq: latest.seq };
  }

  if (mode === "dismiss") {
    await reconcile(userId, rowId, latest.seq, now);
    return { ok: true, mode, personaRef, seq: latest.seq };
  }

  // update / overwrite: same write, different gate above.
  await db
    .update(personaTable)
    .set({
      name: latest.name,
      description: latest.description,
      avatarBlob: latest.avatarBlob,
      avatarPath: latest.avatarBlob ? avatarPathFor(personaRef, now) : null,
      basedOnSeq: latest.seq,
      updatedAt: now,
    })
    .where(and(eq(personaTable.id, rowId), eq(personaTable.userId, userId)));
  return { ok: true, mode, personaRef, seq: latest.seq };
}

/** Advance the reconciled-with marker without touching content. */
async function reconcile(userId: string, personaId: string, seq: number, at: number): Promise<void> {
  await db
    .update(personaTable)
    .set({ basedOnSeq: seq, updatedAt: at })
    .where(and(eq(personaTable.id, personaId), eq(personaTable.userId, userId)));
}

/** The persona page's CTA state: the caller's existing copy of this source, if
 *  any (wireframe §03 A vs B). Public-id keyed, own-rows only. */
export async function existingCopyOf(
  userId: string,
  publicId: string,
): Promise<{ personaRef: string } | null> {
  if (!isPublicId(publicId)) return null;
  const rows = await db
    .select({ ref: personaTable.shortId })
    .from(personaTable)
    .where(and(eq(personaTable.userId, userId), eq(personaTable.basedOnPublicId, publicId)))
    .limit(1);
  const row = rows[0];
  return row ? { personaRef: row.ref } : null;
}
