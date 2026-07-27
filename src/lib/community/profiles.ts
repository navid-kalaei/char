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
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";

/** The public identity surface of one user — everything `/u/[handle]` renders. */
export interface PublicProfile {
  id: string;
  name: string;
  handle: string;
  /** ISO timestamp string (Better Auth `createdAt`) — the "Joined …" date. */
  createdAt: string;
}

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
    .select({ id: user.id, name: user.name, handle: user.handle, createdAt: user.createdAt })
    .from(user)
    .where(and(sql`lower(${user.handle}) = ${handle.toLowerCase()}`, sql`${user.banned} IS NOT TRUE`))
    .limit(1);
  const row = rows[0];
  // handle is nullable in the mirror; the WHERE guarantees it, but narrow instead
  // of asserting (rule 10 — no cast past a nullable boundary).
  if (!row || typeof row.handle !== "string") return null;
  return { id: row.id, name: row.name, handle: row.handle, createdAt: row.createdAt };
});

/**
 * The profile page's headline counts.
 *
 * ponytail: all zeros, deliberately — no publishable content type exists yet
 * (published chats/images/personas are slices 3–5; the Characters tab activates
 * with the character page in slice 5). Owner call 2026-07-26: tabs render
 * intentional empty states, no catalog-derived counts. Each later slice replaces
 * its zero with the real query; the page never hand-writes a count.
 */
export interface ProfileCounts {
  characters: number;
  chats: number;
  images: number;
  personas: number;
  reactions: number;
}

export function profileCounts(): ProfileCounts {
  return { characters: 0, chats: 0, images: 0, personas: 0, reactions: 0 };
}

/** What creator attribution needs to know about a user — nothing more. */
export interface AttributionUser {
  name: string;
  handle: string | null;
  banned: boolean;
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
    .select({ id: user.id, name: user.name, handle: user.handle, banned: user.banned })
    .from(user)
    .where(sql`${user.id} = ANY(${sql.param(unique)}::text[])`);
  return new Map(
    rows.map((r) => [r.id, { name: r.name, handle: r.handle, banned: r.banned === true }])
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
