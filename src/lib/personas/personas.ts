import { promises as fs } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import {
  PERSONA_POSITION,
  PERSONA_ROLE,
  type Persona,
  type PersonaInput,
  type PersonaPosition,
  type PersonaRole,
} from "@/lib/personas/persona-types";
import { userDataPath } from "@/lib/user-paths";
import { newPublicId, type ResolvedRef } from "@/lib/short-id";
import { and, asc, eq, sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import. `persona` is aliased to `personaTable`
// to avoid colliding with local `persona` variables below.
import { db, persona as personaTable, personaPref } from "@/db/index";
import { tombstoneOwnPersona } from "@/lib/community/published-personas";
import { personaAvatarApi } from "@/lib/api-urls";
import { assertNotHeld } from "@/lib/community/legal-hold";

export {
  type Persona,
  type PersonaInput,
};

// Mirrors SillyTavern's persona model.
// See st/public/scripts/personas.js — persona_description_positions enum,
// power_user.persona_descriptions schema.
//
// Normalized: one row per persona in `persona`, plus a tiny `persona_pref` row
// holding the user's active/default selection (FK to persona with ON DELETE SET
// NULL, so a deleted persona can't leave a dangling selection). Avatar IMAGES
// stay content-addressed blob files under the user's persona-avatars/ dir.
const avatarDir = (userId: string) => userDataPath(userId, "persona-avatars");

const VALID_POSITIONS = new Set<number>([0, 1, 2, 3, 4, 9]);
const VALID_ROLES = new Set<number>([0, 1, 2]);

// Schema (persona + persona_pref + index, FK SET NULL) is owned by drizzle
// migrations (migrations/0000_baseline.sql); the tables are guaranteed to exist
// by the boot-time migrator. Row types come from the schema
// (personaTable.$inferSelect) — no hand-maintained row interface.

type PersonaRow = typeof personaTable.$inferSelect;

// §10 A2: `Persona.id` IS the humane short ref. The uuid PK never leaves this
// module — the handful of callers that hold one (an image's persona FK, a
// published copy's sourcePersonaId) read through `getPersonaById`.
function rowToPersona(r: PersonaRow): Persona {
  return {
    id: r.shortId,
    name: r.name,
    description: r.description,
    title: r.title,
    position: r.position as PersonaPosition,
    depth: r.depth,
    role: r.role as PersonaRole,
    lorebook: r.lorebook,
    avatarPath: r.avatarPath,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function normaliseInput(input: PersonaInput): Required<PersonaInput> {
  const position = input.position ?? PERSONA_POSITION.IN_PROMPT;
  const role = input.role ?? PERSONA_ROLE.SYSTEM;
  return {
    name: (input.name ?? "").trim(),
    description: (input.description ?? "").trim(),
    title: (input.title ?? "").trim(),
    position: VALID_POSITIONS.has(position) ? position : 0,
    depth: typeof input.depth === "number" && Number.isFinite(input.depth) ? Math.max(0, Math.floor(input.depth)) : 2,
    role: VALID_ROLES.has(role) ? role : 0,
    lorebook: (input.lorebook ?? "").trim(),
  };
}

/** A fresh row: the uuid PK plus the wire-shaped persona whose `id` is its ref. */
function makePersona(input: PersonaInput): { rowId: string; persona: Persona } {
  const now = Date.now();
  const fields = normaliseInput(input);
  return {
    rowId: randomUUID(),
    // Minted here so the create API's response already carries the URL ref.
    persona: { id: newPublicId(), ...fields, avatarPath: null, createdAt: now, updatedAt: now },
  };
}

async function insertPersona(userId: string, rowId: string, p: Persona): Promise<void> {
  await db.insert(personaTable).values({
    id: rowId,
    shortId: p.id,
    userId,
    name: p.name,
    description: p.description,
    title: p.title,
    position: p.position,
    depth: p.depth,
    role: p.role,
    lorebook: p.lorebook,
    avatarPath: p.avatarPath,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  });
}

async function readPref(userId: string): Promise<{ activeId: string | null; defaultId: string | null }> {
  const rows = await db
    .select({ activeId: personaPref.activeId, defaultId: personaPref.defaultId })
    .from(personaPref)
    .where(eq(personaPref.userId, userId))
    .limit(1);
  return { activeId: rows[0]?.activeId ?? null, defaultId: rows[0]?.defaultId ?? null };
}

export async function listPersonas(userId: string): Promise<{
  personas: Persona[];
  activeId: string | null;
  defaultId: string | null;
}> {
  const [rows, pref] = await Promise.all([
    db
      .select()
      .from(personaTable)
      .where(eq(personaTable.userId, userId))
      .orderBy(asc(personaTable.createdAt)),
    readPref(userId),
  ]);
  // The pref row holds uuids (it's an FK); the wire wants refs, and every
  // persona it can point at is already in `rows`.
  const refById = new Map(rows.map((r) => [r.id, r.shortId]));
  return {
    personas: rows.map(rowToPersona),
    activeId: pref.activeId ? (refById.get(pref.activeId) ?? null) : null,
    defaultId: pref.defaultId ? (refById.get(pref.defaultId) ?? null) : null,
  };
}

/**
 * Resolve a /personas/[id] URL ref — the humane short id, the ONLY form URLs
 * accept — to the caller's OWN persona. Scoped by userId (fragility rule 6).
 */
export async function resolvePersonaRef(userId: string, ref: string): Promise<ResolvedRef | null> {
  const rows = await db
    .select({ id: personaTable.id, shortId: personaTable.shortId })
    .from(personaTable)
    .where(
      and(eq(personaTable.userId, userId), eq(personaTable.shortId, ref)),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** By the wire ref (§10 A2). userId-scoped, so a foreign ref reads exactly like
 *  an unknown one — null, never an existence oracle (A10). */
export async function getPersona(userId: string, ref: string): Promise<Persona | null> {
  const rows = await db
    .select()
    .from(personaTable)
    .where(and(eq(personaTable.shortId, ref), eq(personaTable.userId, userId)))
    .limit(1);
  return rows[0] ? rowToPersona(rows[0]) : null;
}

/** By the uuid PK — for the few callers that hold an internal FK (a generated
 *  image's `personaId`, a published copy's `sourcePersonaId`), never a URL. */
export async function getPersonaById(userId: string, id: string): Promise<Persona | null> {
  const rows = await db
    .select()
    .from(personaTable)
    .where(and(eq(personaTable.id, id), eq(personaTable.userId, userId)))
    .limit(1);
  return rows[0] ? rowToPersona(rows[0]) : null;
}

export async function createPersona(userId: string, input: PersonaInput): Promise<Persona> {
  if (!input.name?.trim()) throw new PersonaError(400, "Persona name is required");
  const { rowId, persona } = makePersona(input);
  await insertPersona(userId, rowId, persona);
  // First persona for this user becomes the active + default; later creates
  // no-op (ON CONFLICT) so concurrent first-creates can't fight over the pref.
  await db
    .insert(personaPref)
    .values({ userId, activeId: rowId, defaultId: rowId })
    .onConflictDoNothing();
  return persona;
}

export async function updatePersona(
  userId: string,
  ref: string,
  input: PersonaInput
): Promise<Persona> {
  const existing = await getPersona(userId, ref);
  if (!existing) throw new PersonaError(404, "Persona not found");
  const fields = normaliseInput({
    name: input.name ?? existing.name,
    description: input.description ?? existing.description,
    title: input.title ?? existing.title,
    position: input.position ?? existing.position,
    depth: input.depth ?? existing.depth,
    role: input.role ?? existing.role,
    lorebook: input.lorebook ?? existing.lorebook,
  });
  if (!fields.name) throw new PersonaError(400, "Persona name is required");
  const updatedAt = Date.now();
  await db
    .update(personaTable)
    .set({
      name: fields.name,
      description: fields.description,
      title: fields.title,
      position: fields.position,
      depth: fields.depth,
      role: fields.role,
      lorebook: fields.lorebook,
      updatedAt,
    })
    .where(and(eq(personaTable.shortId, ref), eq(personaTable.userId, userId)));
  return { ...existing, ...fields, updatedAt };
}

export async function deletePersona(userId: string, ref: string): Promise<void> {
  // L1: the FK cascade would silently take this persona's generated images.
  await assertNotHeld(userId, "deletePersona");
  const resolved = await resolvePersonaRef(userId, ref);
  if (!resolved) throw new PersonaError(404, "Persona not found");
  const id = resolved.id;
  // The first remaining persona (ordered as listPersonas does) inherits an
  // active/default slot the deleted persona held — matching the old behavior.
  const remaining = await db
    .select({ id: personaTable.id })
    .from(personaTable)
    .where(and(eq(personaTable.userId, userId), sql`${personaTable.id} <> ${id}`))
    .orderBy(asc(personaTable.createdAt))
    .limit(1);
  const fallback = remaining[0]?.id ?? null;
  const del = await db
    .delete(personaTable)
    .where(and(eq(personaTable.id, id), eq(personaTable.userId, userId)))
    .returning({ id: personaTable.id });
  if (del.length === 0) throw new PersonaError(404, "Persona not found");
  // Community §1.3: if this persona was published, its public page becomes a
  // permanent, attributed tombstone — here in the shared delete path, so every
  // caller (route today, account cleanup later) gets the same semantics.
  await tombstoneOwnPersona(userId, id);
  // The FK SET NULL already cleared any slot pointing at the deleted persona;
  // COALESCE re-points a now-null slot at the fallback (null if none remain).
  await db
    .update(personaPref)
    .set({
      activeId: sql`coalesce(${personaPref.activeId}, ${fallback})`,
      defaultId: sql`coalesce(${personaPref.defaultId}, ${fallback})`,
    })
    .where(eq(personaPref.userId, userId));
  try {
    await fs.unlink(path.join(avatarDir(userId), `${id}.png`));
  } catch {
    // ignore missing avatar file
  }
}

/** `ref` is the wire ref; the pref columns are uuid FKs, so it resolves here —
 *  and the userId scope makes a foreign ref a 404, same as an unknown one. */
async function setSlot(userId: string, slot: "active" | "default", ref: string | null): Promise<void> {
  let id: string | null = null;
  if (ref !== null) {
    const resolved = await resolvePersonaRef(userId, ref);
    if (!resolved) throw new PersonaError(404, "Persona not found");
    id = resolved.id;
  }
  // Explicit per-slot branches (not a dynamic ${column}) so the upsert stays
  // a typed, parameterised builder call.
  if (slot === "active") {
    await db
      .insert(personaPref)
      .values({ userId, activeId: id })
      .onConflictDoUpdate({ target: personaPref.userId, set: { activeId: id } });
  } else {
    await db
      .insert(personaPref)
      .values({ userId, defaultId: id })
      .onConflictDoUpdate({ target: personaPref.userId, set: { defaultId: id } });
  }
}

export async function setActivePersona(userId: string, ref: string | null): Promise<void> {
  await setSlot(userId, "active", ref);
}

export async function setDefaultPersona(userId: string, ref: string | null): Promise<void> {
  await setSlot(userId, "default", ref);
}

export async function getActivePersona(userId: string): Promise<Persona | null> {
  // The pref column is the uuid FK, so this is a by-id read, not a ref one.
  const { activeId } = await readPref(userId);
  return activeId ? getPersonaById(userId, activeId) : null;
}

export async function saveAvatar(
  userId: string,
  ref: string,
  data: Uint8Array
): Promise<Persona> {
  const existing = await getPersona(userId, ref);
  if (!existing) throw new PersonaError(404, "Persona not found");
  // Bytes now live ON the user-scoped persona row (fragility audit #16 — off
  // local disk so a second replica can serve them). Version the URL by write
  // time so a freshly uploaded avatar isn't masked by the old cached image (the
  // route serves bytes as immutable for a year).
  const now = Date.now();
  const avatarPath = personaAvatarApi(ref, now);
  await db
    .update(personaTable)
    .set({ avatarBlob: Buffer.from(data), avatarPath, updatedAt: now })
    .where(and(eq(personaTable.shortId, ref), eq(personaTable.userId, userId)));
  return { ...existing, avatarPath, updatedAt: now };
}

export async function readAvatar(userId: string, ref: string): Promise<Buffer | null> {
  // Isolation boundary: the blob is scoped to (short_id AND user_id) — user B
  // can't read user A's avatar even with a valid persona ref. The old
  // path-traversal allowlist is gone with the uuid currency: the disk filename
  // below is now the uuid this query RETURNED, never client-supplied text.
  const rows = await db
    .select({ id: personaTable.id, avatarBlob: personaTable.avatarBlob })
    .from(personaTable)
    .where(and(eq(personaTable.shortId, ref), eq(personaTable.userId, userId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.avatarBlob) return row.avatarBlob;
  // ROLLOUT FALLBACK — remove once the backfill is confirmed on all envs. A
  // persona avatar written to disk before the cutover (and not yet backfilled)
  // is served from disk so a mid-deploy GET never 404s.
  const dir = avatarDir(userId);
  const target = path.resolve(dir, `${row.id}.png`);
  try {
    return await fs.readFile(target);
  } catch {
    return null;
  }
}

export class PersonaError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
