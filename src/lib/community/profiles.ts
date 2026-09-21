/**
 * Public-profile reads + the display-name write — the data layer behind
 * `/u/[handle]` and creator attribution (community architecture §2, §3.1).
 *
 * Isolation posture: everything here returns ONLY public identity fields
 * (id / name / handle / joined date). No email, no birthdate, no gender, and no
 * join into any private table — a profile page structurally cannot leak what
 * this module never selects.
 */

import { cache } from "react";
import { and, eq, sql } from "drizzle-orm";
import { db, generatedImage } from "@/db/index";
import { user } from "@/db/schema/auth";
import { imagePath, isImageHash } from "@/lib/images/urls";
import type { Attribution } from "@/components/community/attribution-chip";

/** The public identity surface of one user — everything `/u/[handle]` renders. */
export interface PublicProfile {
  id: string;
  name: string;
  handle: string;
  /** ISO timestamp string (Better Auth `createdAt`) — the "Joined …" date. */
  createdAt: string;
  /**
   * The picked profile avatar's content hash (§10.2 pick-only), or null for the
   * initials avatar. Provenance is re-verified AT READ: the hash counts only
   * while a non-refused `generated_image` row with it still belongs to this
   * user — deleting the image cleanly reverts the profile to initials.
   */
  avatarHash: string | null;
  /**
   * The profile bio (slice 3b). Columns landed dormant in 1a and the UI waited
   * for THIS slice on purpose (§2): a bio is public UGC, and public UGC must
   * never exist before it is reportable. Empty string is normalized to null so
   * "no bio" is one state, not two.
   */
  bio: string | null;
  bioLink: string | null;
}

/** SQL fragment: `user.avatar_image_hash` if it still provenance-passes, else NULL.
 *  Outer columns are qualified via the TABLE (`${user}."col"`), not `${user.col}`:
 *  drizzle renders a column interpolation UNQUALIFIED here, and inside the
 *  correlated subquery the bare `"id"` then resolved to generated_image.id —
 *  silently making the EXISTS always false (rule 15: caught by execution, not tsc). */
const verifiedAvatarHash = sql<string | null>`CASE WHEN EXISTS (
    SELECT 1 FROM ${generatedImage} gi
    WHERE gi.hash = ${user}."avatar_image_hash"
      AND gi.user_id = ${user}."id"
      AND gi.screen_verdict <> 'refuse'
  ) THEN ${user}."avatar_image_hash" ELSE NULL END`;

/**
 * Resolve a profile by handle, or null for unknown/banned. `handle` must already
 * be schema-normalized (lowercase — `checkHandle`); the comparison still goes
 * through `lower(handle)` because that's the only indexed form (the unique index
 * is functional+partial; `lower()` is strict so Postgres proves the NULL
 * predicate — see `takenHandles`).
 *
 * Banned accounts 404: §5 treats a ban as the account-deletion tombstone, so a
 * banned user's profile must stop resolving (their attribution elsewhere flattens
 * to "deleted user" via `attributionUsers`). A lapsed temp ban resolves again
 * once Better Auth clears the flag.
 *
 * React `cache()` is safe here (unlike `getSession` — see current-user.ts): the
 * key is the handle argument and the row is public data, so a leak across
 * requests could only ever share what every visitor sees anyway. It exists so
 * `generateMetadata` + the page body share one query per request.
 */
export const getPublicProfile = cache(async (handle: string): Promise<PublicProfile | null> => {
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      handle: user.handle,
      createdAt: user.createdAt,
      avatarHash: verifiedAvatarHash,
      bio: user.bio,
      bioLink: user.bioLink,
    })
    .from(user)
    .where(and(sql`lower(${user.handle}) = ${handle.toLowerCase()}`, sql`${user.banned} IS NOT TRUE`))
    .limit(1);
  const row = rows[0];
  // handle is nullable in the mirror; the WHERE guarantees it, but narrow instead
  // of asserting (rule 10 — no cast past a nullable boundary).
  if (!row || typeof row.handle !== "string") return null;
  return {
    id: row.id,
    name: row.name,
    handle: row.handle,
    createdAt: row.createdAt,
    avatarHash: row.avatarHash,
    bio: row.bio?.trim() || null,
    bioLink: row.bioLink?.trim() || null,
  };
});

/**
 * Set (or clear, with null) the caller's public profile avatar — §10.2
 * PICK-ONLY: the image must be one of the caller's own non-refused generated
 * images; there is no upload path and no byte copy (the hash is a pointer,
 * /img/[hash] serves the bytes). Foreign, unknown, and refused images are the
 * same miss (isolation rule 6).
 */
export async function setProfileAvatar(
  userId: string,
  imageRef: string | null,
): Promise<{ ok: true; avatarUrl: string | null } | { ok: false }> {
  if (imageRef === null) {
    await db.update(user).set({ avatarImageHash: null }).where(eq(user.id, userId));
    return { ok: true, avatarUrl: null };
  }
  const rows = await db
    .select({ hash: generatedImage.hash })
    .from(generatedImage)
    .where(
      and(
        // §10 A2: the picker lists images by their humane short ref, so the
        // pick names one by the same id it was shown.
        eq(generatedImage.shortId, imageRef),
        eq(generatedImage.userId, userId),
        sql`${generatedImage.screenVerdict} <> 'refuse'`,
      ),
    )
    .limit(1);
  const hash = rows[0]?.hash;
  if (!hash) return { ok: false };
  await db.update(user).set({ avatarImageHash: hash }).where(eq(user.id, userId));
  return { ok: true, avatarUrl: imagePath(hash) };
}

/**
 * The /img/[hash] public branch's question: is this hash some non-banned user's
 * CURRENT profile avatar (with provenance still intact)? One probe over the
 * partial `user_avatar_image_hash_idx`; the join re-verifies the generated_image
 * row so a deleted/refused image can never keep serving through a stale pointer.
 */
export async function isPublicProfileAvatar(hash: string): Promise<boolean> {
  if (!isImageHash(hash)) return false;
  const rows = await db
    .select({ one: sql`1` })
    .from(user)
    .innerJoin(
      generatedImage,
      and(eq(generatedImage.userId, user.id), eq(generatedImage.hash, sql`${user.avatarImageHash}`)),
    )
    .where(
      and(
        eq(user.avatarImageHash, hash),
        sql`${user.banned} IS NOT TRUE`,
        sql`${generatedImage.screenVerdict} <> 'refuse'`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The profile page's headline counts.
 *
 * ponytail: the zeros left here are the content types with no table to count yet
 * (images — slice 5c). Slices 3a/4a/5b replaced theirs with the real query; each
 * later slice does the same, and the page never hand-writes a count.
 */
export interface ProfileCounts {
  characters: number;
  chats: number;
  images: number;
  personas: number;
  reactions: number;
  /**
   * H5, the "look what I started" number: LIVE published remixes of this
   * creator's characters, at any depth. Rendered only when non-zero — a "0
   * remixes" on every profile is the fake-stat problem, and this one is a
   * celebration or nothing.
   */
  remixes: number;
}

export function profileCounts(): ProfileCounts {
  return { characters: 0, chats: 0, images: 0, personas: 0, reactions: 0, remixes: 0 };
}

/**
 * The ONE `AttributionUser` → `Attribution` variant mapping (community §3.1/§5):
 * missing or banned → deleted; no handle yet → legacy, name only; otherwise a
 * linked user. Anonymity is the CALLER's decision (a masked publisher id never
 * reaches this function), so `anonymous` is not produced here.
 */
export function toAttribution(creator: AttributionUser | undefined): Attribution {
  if (!creator || creator.banned) return { kind: "deleted" };
  if (!creator.handle) return { kind: "legacy", name: creator.name };
  return { kind: "user", name: creator.name, handle: creator.handle, avatarUrl: creator.avatarUrl };
}

/** What creator attribution needs to know about a user — nothing more. */
export interface AttributionUser {
  name: string;
  handle: string | null;
  banned: boolean;
  /**
   * The chip's avatar as a ready `/img/[hash]` PATH, or null for the initials
   * fallback. A URL rather than the raw hash so the ONE place that knows how a
   * profile avatar is addressed stays here — a caller can't accidentally build a
   * different URL shape, and none of them has to import the image helpers.
   *
   * Provenance is re-verified AT READ (same `verifiedAvatarHash` fragment as
   * `getPublicProfile`): a deleted or refused image cleanly reverts every chip
   * that person appears in to initials.
   */
  avatarUrl: string | null;
}

/**
 * Batch lookup for creator attribution (Discover cards today, every public
 * surface later): userId → the fields the chip variants branch on. `banned` is
 * included so callers can flatten a banned creator to the "deleted user" variant
 * (§5) instead of rendering a live named link to a 404 profile.
 *
 * PK lookup via ONE array param (`= ANY($1::text[])` through `sql.param`), NOT
 * `inArray`: `inArray` renders n bind placeholders, and the wire protocol
 * hard-fails past ~4.5k of them (measured in `takenHandles`, handles.ts — same
 * shape, same reasons). Today's input is a handful of unique creators; slice 5
 * opens user publishing, and the homepage must not 500 the day Discover crosses
 * a few thousand distinct creators. The array MUST go through `sql.param()` — a
 * bare `${arr}` in a sql template expands into n placeholders, compiling to the
 * invalid `ANY(($1,$2)::text[])` (rule 15; executed + EXPLAINed, not just typed).
 */
export async function attributionUsers(ids: string[]): Promise<Map<string, AttributionUser>> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      handle: user.handle,
      banned: user.banned,
      avatarHash: verifiedAvatarHash,
    })
    .from(user)
    .where(sql`${user.id} = ANY(${sql.param(unique)}::text[])`);
  return new Map(
    rows.map((r) => [
      r.id,
      {
        name: r.name,
        handle: r.handle,
        banned: r.banned === true,
        avatarUrl: r.avatarHash ? imagePath(r.avatarHash) : null,
      },
    ])
  );
}

/**
 * Update the caller's display name (`user.name` — the existing mutable Better
 * Auth column; §2 adds no display-name column). Scoped by the verified session
 * userId, validated by DisplayNameSchema at the route. HTTP callers must expire
 * the session-data cookie afterwards (same gotcha as `claimHandle` — the 5-min
 * cookie cache otherwise serves the old name).
 */
export async function updateDisplayName(userId: string, name: string): Promise<void> {
  await db.update(user).set({ name }).where(eq(user.id, userId));
}

/**
 * Write the caller's public bio (slice 3b). Both fields are always written
 * together — the editor edits them together, so a partial write would let a
 * cleared bio keep its orphaned link. Empty normalizes to NULL (one "no bio"
 * state). Validated by `BioSchema`/`BioLinkSchema` at the route; the link is
 * http(s)-only there, which is what keeps `javascript:`/`data:` out of an
 * anchor rendered on a public page.
 */
export async function updateBio(
  userId: string,
  fields: { bio: string; bioLink: string },
): Promise<void> {
  await db
    .update(user)
    .set({ bio: fields.bio.trim() || null, bioLink: fields.bioLink.trim() || null })
    .where(eq(user.id, userId));
}
