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

function rowToPersona(r: PersonaRow): Persona {
  return {
    id: r.id,
    shortId: r.shortId,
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

function makePersona(input: PersonaInput, id = randomUUID()): Persona {
  const now = Date.now();
  const fields = normaliseInput(input);
  // Minted here so the create API's response already carries the URL ref.
  return { id, shortId: newPublicId(), ...fields, avatarPath: null, createdAt: now, updatedAt: now };
}

async function insertPersona(userId: string, p: Persona): Promise<void> {
  await db.insert(personaTable).values({
    id: p.id,
    shortId: p.shortId ?? newPublicId(),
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
  return { personas: rows.map(rowToPersona), ...pref };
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

export async function getPersona(userId: string, id: string): Promise<Persona | null> {
  const rows = await db
    .select()
    .from(personaTable)
    .where(and(eq(personaTable.id, id), eq(personaTable.userId, userId)))
    .limit(1);
  return rows[0] ? rowToPersona(rows[0]) : null;
}

export async function createPersona(userId: string, input: PersonaInput): Promise<Persona> {
  if (!input.name?.trim()) throw new PersonaError(400, "Persona name is required");
  const persona = makePersona(input);
  await insertPersona(userId, persona);
  // First persona for this user becomes the active + default; later creates
  // no-op (ON CONFLICT) so concurrent first-creates can't fight over the pref.
  await db
    .insert(personaPref)
    .values({ userId, activeId: persona.id, defaultId: persona.id })
    .onConflictDoNothing();
  return persona;
}

export async function updatePersona(
  userId: string,
  id: string,
  input: PersonaInput
): Promise<Persona> {
  const existing = await getPersona(userId, id);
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
    .where(and(eq(personaTable.id, id), eq(personaTable.userId, userId)));
  return { ...existing, ...fields, updatedAt };
}

export async function deletePersona(userId: string, id: string): Promise<void> {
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

async function setSlot(userId: string, slot: "active" | "default", id: string | null): Promise<void> {
  if (id !== null) {
    const exists = await getPersona(userId, id);
    if (!exists) throw new PersonaError(404, "Persona not found");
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

export async function setActivePersona(userId: string, id: string | null): Promise<void> {
  await setSlot(userId, "active", id);
}

export async function setDefaultPersona(userId: string, id: string | null): Promise<void> {
  await setSlot(userId, "default", id);
}

export async function getActivePersona(userId: string): Promise<Persona | null> {
  const { activeId } = await readPref(userId);
  return activeId ? getPersona(userId, activeId) : null;
}

export async function saveAvatar(
  userId: string,
  id: string,
  data: Uint8Array
): Promise<Persona> {
  const existing = await getPersona(userId, id);
  if (!existing) throw new PersonaError(404, "Persona not found");
  // Bytes now live ON the user-scoped persona row (fragility audit #16 — off
  // local disk so a second replica can serve them). Version the URL by write
  // time so a freshly uploaded avatar isn't masked by the old cached image (the
  // route serves bytes as immutable for a year).
  const now = Date.now();
  const avatarPath = personaAvatarApi(id, now);
  await db
    .update(personaTable)
    .set({ avatarBlob: Buffer.from(data), avatarPath, updatedAt: now })
    .where(and(eq(personaTable.id, id), eq(personaTable.userId, userId)));
  return { ...existing, avatarPath, updatedAt: now };
}

// Persona ids are UUIDs, so a strict allowlist both validates the id and makes
// path traversal impossible regardless of URL-encoding tricks. The resolved
// path is also confined to the user's avatar dir as belt-and-suspenders.
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

export async function readAvatar(userId: string, id: string): Promise<Buffer | null> {
  if (!SAFE_ID.test(id)) return null;
  // Isolation boundary: the blob is scoped to (id AND user_id) — user B can't
  // read user A's avatar even with a valid persona id.
  const rows = await db
    .select({ avatarBlob: personaTable.avatarBlob })
    .from(personaTable)
    .where(and(eq(personaTable.id, id), eq(personaTable.userId, userId)))
    .limit(1);
  if (rows[0]?.avatarBlob) return rows[0].avatarBlob;
  // ROLLOUT FALLBACK — remove once the backfill is confirmed on all envs. A
  // persona avatar written to disk before the cutover (and not yet backfilled)
  // is served from disk so a mid-deploy GET never 404s. Both traversal guards
  // (SAFE_ID above + the dir-containment check) still apply.
  const dir = avatarDir(userId);
  const target = path.resolve(dir, `${id}.png`);
  if (path.dirname(target) !== path.resolve(dir)) return null;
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
