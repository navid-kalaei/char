// Persona publishing (community slice 3a — architecture §3.4). The one write
// path across the isolation boundary for personas: a publish SNAPSHOTS the
// private persona into `published_persona` (+ an immutable, append-only
// `published_persona_version` row); republish appends the next version to the
// SAME public identity, never a new one. Rows here are never deleted —
// deletion tombstones (`removed_at`/`removed_kind`) so pinned snapshots and
// attribution chains keep rendering.
//
// Gate order in publishPersona (cheap → expensive):
//   1. ownership        — persona scoped by userId (foreign/absent = same miss)
//   2. avatar gate      — §10.2 provenance: bytes must hash-match an owned,
//                         non-refused generated image, or the caller publishes
//                         avatar-less (explicit `avatarless`, never silent)
//   3. publish screen   — §10.1, fail-closed (refuse blocks, flag is stored)
//   4. versioned upsert — first publish mints a §7.1 public id; republish
//                         atomically increments current_seq + appends

import { createHash } from "crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
// Relative-safe alias (see personas.ts): also loaded by scripts/ts-register.mjs.
import { db, publishedPersona, publishedPersonaVersion, persona as personaTable } from "@/db/index";
import { isUniqueViolation } from "@/lib/db/errors";
import { ownsGeneratedHash } from "@/lib/images/provenance";
import { screenPublishText } from "@/lib/community/publish-screen";
import { newPublicId, isPublicId } from "@/lib/short-id";
import type { RemovalKind } from "@/lib/community/types";
import { nowMs } from "@/lib/now";

export type PublishPersonaResult =
  | { ok: true; publicId: string; seq: number; name: string }
  | {
      ok: false;
      code: "not_found" | "avatar_not_generated" | "screen_refused" | "screen_unavailable" | "removed";
      message: string;
    };

export async function publishPersona(
  userId: string,
  personaId: string,
  opts: { avatarless?: boolean } = {},
): Promise<PublishPersonaResult> {
  // 1. Ownership — read the row directly (the Persona view type omits the
  // avatar bytes, which the gate and the version copy both need).
  const rows = await db
    .select({
      name: personaTable.name,
      description: personaTable.description,
      avatarBlob: personaTable.avatarBlob,
    })
    .from(personaTable)
    .where(and(eq(personaTable.id, personaId), eq(personaTable.userId, userId)))
    .limit(1);
  const source = rows[0];
  if (!source) return { ok: false, code: "not_found", message: "Persona not found." };

  // 2. §10.2 avatar gate — before the screen, so a gate miss costs no LLM call.
  // `avatarless: true` is the explicit "publish without my avatar" choice; the
  // gate never silently strips bytes.
  let versionAvatar: Buffer | null = null;
  if (source.avatarBlob && !opts.avatarless) {
    const hash = createHash("sha256").update(source.avatarBlob).digest("hex");
    if (!(await ownsGeneratedHash(userId, hash))) {
      return {
        ok: false,
        code: "avatar_not_generated",
        message: "Public avatars must be generated on Char. Generate one, or publish without an avatar.",
      };
    }
    versionAvatar = source.avatarBlob;
  }

  // 3. §10.1 publish screen — fail-closed: an unavailable screen blocks the
  // publish rather than letting anything through unscreened.
  let screen;
  try {
    screen = await screenPublishText({
      kind: "persona",
      userId,
      content: `${source.name}\n\n${source.description}`,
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
      message: screen.reason ?? "This persona can't be published under the content rules.",
    };
  }

  const now = nowMs();
  const versionFields = {
    name: source.name,
    description: source.description,
    avatarBlob: versionAvatar,
    screenVerdict: screen.verdict,
    publishedAt: now,
  };

  // 4. Versioned upsert. The loop absorbs both losable races: a concurrent
  // first publish of the same persona (unique source pair → next pass takes the
  // republish branch) and a public-id PK collision (→ next pass mints a fresh
  // id). Two consecutive losses are already astronomically unlikely; three
  // attempts is paranoia, not load-bearing.
  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await db
      .select({ publicId: publishedPersona.publicId, removedAt: publishedPersona.removedAt })
      .from(publishedPersona)
      .where(
        and(eq(publishedPersona.sourceUserId, userId), eq(publishedPersona.sourcePersonaId, personaId)),
      )
      .limit(1);

    if (existing[0]) {
      if (existing[0].removedAt !== null) {
        // A removed publication never resurrects (moderation removals must not
        // be republish-around-able; author tombstones are the permanence the
        // user agreed to).
        return { ok: false, code: "removed", message: "This persona's public page was removed and can't be republished." };
      }
      const publicId = existing[0].publicId;
      // Republish: atomic increment + append inside one tx — the UPDATE's row
      // lock serializes concurrent republishes, so seq can never double-assign.
      const seq = await db.transaction(async (tx) => {
        const bumped = await tx
          .update(publishedPersona)
          .set({ currentSeq: sql`${publishedPersona.currentSeq} + 1` })
          .where(and(eq(publishedPersona.publicId, publicId), isNull(publishedPersona.removedAt)))
          .returning({ seq: publishedPersona.currentSeq });
        const next = bumped[0]?.seq;
        if (next === undefined) return null; // tombstoned between read and update
        await tx.insert(publishedPersonaVersion).values({ publicId, seq: next, ...versionFields });
        return next;
      });
      if (seq === null) {
        return { ok: false, code: "removed", message: "This persona's public page was removed and can't be republished." };
      }
      return { ok: true, publicId, seq, name: source.name };
    }

    const publicId = newPublicId();
    try {
      await db.transaction(async (tx) => {
        await tx.insert(publishedPersona).values({
          publicId,
          sourceUserId: userId,
          sourcePersonaId: personaId,
          currentSeq: 1,
          publishedAt: now,
        });
        await tx.insert(publishedPersonaVersion).values({ publicId, seq: 1, ...versionFields });
      });
      return { ok: true, publicId, seq: 1, name: source.name };
    } catch (err) {
      if (isUniqueViolation(err)) continue;
      throw err;
    }
  }
  throw new Error("publishPersona: lost the publish race three times — giving up");
}

/** §5's per-table liveness predicate for `published_persona` list reads and
 *  tombstone writes — never an ad-hoc `removed_at IS NULL`. */
export const liveOnly = () => isNull(publishedPersona.removedAt);

/** Author tombstone, hooked into deletePersona: deleting the private persona
 *  leaves the permanent, attributed public stub (§1.3 / wireframe §05). */
export async function tombstoneOwnPersona(userId: string, personaId: string): Promise<void> {
  await db
    .update(publishedPersona)
    .set({ removedAt: nowMs(), removedKind: "author" satisfies RemovalKind })
    .where(
      and(
        eq(publishedPersona.sourceUserId, userId),
        eq(publishedPersona.sourcePersonaId, personaId),
        liveOnly(),
      ),
    );
}

/**
 * Account-deletion tombstone (§5: "account deletion → tombstone ALL the user's
 * published content"). Hooked into `retireDeletedUser`, because Better Auth's
 * deleteUser removes the private `persona` rows by DB cascade — app-level
 * `deletePersona` (and therefore `tombstoneOwnPersona`) never runs, so without
 * this a deleted account's persona pages would stay LIVE with their attribution
 * flattened to "deleted user". Same shape as the author tombstone, different
 * kind: the `account` variant renders its own copy on the page.
 *
 * Returns the tombstoned public ids — the removal cascade's audit (slice 7a)
 * records them; callers that only log may just count.
 */
export async function tombstoneUserPersonas(userId: string): Promise<string[]> {
  const rows = await db
    .update(publishedPersona)
    .set({ removedAt: nowMs(), removedKind: "account" satisfies RemovalKind })
    .where(and(eq(publishedPersona.sourceUserId, userId), liveOnly()))
    .returning({ publicId: publishedPersona.publicId });
  return rows.map((r) => r.publicId);
}

// ── Reads ───────────────────────────────────────────────────────────────────

export interface PublishedPersonaRow {
  publicId: string;
  sourceUserId: string | null;
  sourcePersonaId: string;
  currentSeq: number;
  publishedAt: number;
  removedKind: RemovalKind | null;
}

/** The parent row by public id (tombstoned included — the page renders the stub). */
export async function getPublishedPersona(publicId: string): Promise<PublishedPersonaRow | null> {
  if (!isPublicId(publicId)) return null;
  const rows = await db
    .select()
    .from(publishedPersona)
    .where(eq(publishedPersona.publicId, publicId))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return {
    publicId: r.publicId,
    sourceUserId: r.sourceUserId,
    sourcePersonaId: r.sourcePersonaId,
    currentSeq: r.currentSeq,
    publishedAt: r.publishedAt,
    // The CHECK constraint pins the column to the union; narrow, don't cast wide.
    removedKind: (r.removedKind as RemovalKind | null) ?? null,
  };
}

export interface PersonaVersionMeta {
  seq: number;
  publishedAt: number;
}

/** Version timeline, newest first (the page's history section). */
export async function listVersionMeta(publicId: string): Promise<PersonaVersionMeta[]> {
  if (!isPublicId(publicId)) return [];
  return db
    .select({ seq: publishedPersonaVersion.seq, publishedAt: publishedPersonaVersion.publishedAt })
    .from(publishedPersonaVersion)
    .where(eq(publishedPersonaVersion.publicId, publicId))
    .orderBy(desc(publishedPersonaVersion.seq));
}

export interface PersonaVersionContent {
  seq: number;
  name: string;
  description: string;
  hasAvatar: boolean;
  publishedAt: number;
}

/** One frozen version's content (no bytes — `hasAvatar` drives the URL). */
export async function getVersionContent(
  publicId: string,
  seq: number,
): Promise<PersonaVersionContent | null> {
  if (!isPublicId(publicId) || !Number.isInteger(seq) || seq < 1) return null;
  const rows = await db
    .select({
      seq: publishedPersonaVersion.seq,
      name: publishedPersonaVersion.name,
      description: publishedPersonaVersion.description,
      hasAvatar: sql<boolean>`${publishedPersonaVersion.avatarBlob} IS NOT NULL`,
      publishedAt: publishedPersonaVersion.publishedAt,
    })
    .from(publishedPersonaVersion)
    .where(and(eq(publishedPersonaVersion.publicId, publicId), eq(publishedPersonaVersion.seq, seq)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Version-avatar bytes for the public serving route. Served for live AND
 * author-tombstoned personas (pinned snapshots in published chats keep
 * rendering — §3.4); a MODERATION removal scrubs the imagery too (§5: the chip
 * flattens to neutral), so it 404s here.
 */
export async function readPublishedPersonaAvatar(
  publicId: string,
  seq: number,
): Promise<Buffer | null> {
  if (!isPublicId(publicId) || !Number.isInteger(seq) || seq < 1) return null;
  const rows = await db
    .select({ avatarBlob: publishedPersonaVersion.avatarBlob })
    .from(publishedPersonaVersion)
    .innerJoin(publishedPersona, eq(publishedPersona.publicId, publishedPersonaVersion.publicId))
    .where(
      and(
        eq(publishedPersonaVersion.publicId, publicId),
        eq(publishedPersonaVersion.seq, seq),
        sql`(${publishedPersona.removedKind} IS NULL OR ${publishedPersona.removedKind} <> 'moderation')`,
      ),
    )
    .limit(1);
  return rows[0]?.avatarBlob ?? null;
}

/** The publisher's own editor state for one persona (null = never published). */
export async function publishedStateForPersona(
  userId: string,
  personaRef: string,
): Promise<{ publicId: string; currentSeq: number; removed: boolean } | null> {
  // `source_persona_id` is the uuid FK (§10 A2 keeps internal FKs on the PK), so
  // a ref-keyed read joins through the private row. Every caller holds a LIVE
  // persona, which is what the inner join requires.
  const rows = await db
    .select({
      publicId: publishedPersona.publicId,
      currentSeq: publishedPersona.currentSeq,
      removedAt: publishedPersona.removedAt,
    })
    .from(publishedPersona)
    .innerJoin(personaTable, eq(personaTable.id, publishedPersona.sourcePersonaId))
    .where(
      and(eq(publishedPersona.sourceUserId, userId), eq(personaTable.shortId, personaRef)),
    )
    .limit(1);
  const r = rows[0];
  return r ? { publicId: r.publicId, currentSeq: r.currentSeq, removed: r.removedAt !== null } : null;
}

/** The owner's LIVE publications keyed by private persona REF (what `Persona.id`
 *  carries) — drives the roster's "published" badges and the stronger delete
 *  warning. A publication whose private row is gone is a tombstone by
 *  definition, so the inner join drops exactly the rows `liveOnly` already does. */
export async function livePublishedBySource(
  userId: string,
): Promise<Map<string, { publicId: string; currentSeq: number }>> {
  const rows = await db
    .select({
      personaRef: personaTable.shortId,
      publicId: publishedPersona.publicId,
      currentSeq: publishedPersona.currentSeq,
    })
    .from(publishedPersona)
    .innerJoin(personaTable, eq(personaTable.id, publishedPersona.sourcePersonaId))
    .where(and(eq(publishedPersona.sourceUserId, userId), liveOnly()));
  return new Map(rows.map((r) => [r.personaRef, { publicId: r.publicId, currentSeq: r.currentSeq }]));
}

export interface PublishedPersonaCard {
  publicId: string;
  name: string;
  hasAvatar: boolean;
  currentSeq: number;
  publishedAt: number;
}

/** A user's LIVE published personas (profile page tab). Public data only —
 *  reads `published_*` rows, never the private persona table. */
export async function listPublishedForUser(userId: string): Promise<PublishedPersonaCard[]> {
  const rows = await db
    .select({
      publicId: publishedPersona.publicId,
      currentSeq: publishedPersona.currentSeq,
      publishedAt: publishedPersona.publishedAt,
      name: publishedPersonaVersion.name,
      hasAvatar: sql<boolean>`${publishedPersonaVersion.avatarBlob} IS NOT NULL`,
    })
    .from(publishedPersona)
    .innerJoin(
      publishedPersonaVersion,
      and(
        eq(publishedPersonaVersion.publicId, publishedPersona.publicId),
        eq(publishedPersonaVersion.seq, publishedPersona.currentSeq),
      ),
    )
    .where(and(eq(publishedPersona.sourceUserId, userId), liveOnly()))
    .orderBy(desc(publishedPersona.publishedAt));
  return rows;
}
