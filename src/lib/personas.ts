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
} from "./persona-types";
import { userDataPath } from "./user-paths";
import { pgPool } from "./auth/db";

export {
  PERSONA_POSITION,
  PERSONA_ROLE,
  type Persona,
  type PersonaInput,
  type PersonaPosition,
  type PersonaRole,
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

let ensured: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!ensured) {
    ensured = pgPool
      .query(
        `CREATE TABLE IF NOT EXISTS persona (
           id                TEXT    PRIMARY KEY,
           user_id           TEXT    NOT NULL,
           name              TEXT    NOT NULL,
           description       TEXT    NOT NULL DEFAULT '',
           title             TEXT    NOT NULL DEFAULT '',
           position          INT     NOT NULL DEFAULT 0,
           depth             INT     NOT NULL DEFAULT 2,
           role              INT     NOT NULL DEFAULT 0,
           lorebook          TEXT    NOT NULL DEFAULT '',
           lock_to_character BOOLEAN NOT NULL DEFAULT false,
           lock_to_chat      BOOLEAN NOT NULL DEFAULT false,
           avatar_path       TEXT,
           created_at        BIGINT  NOT NULL,
           updated_at        BIGINT  NOT NULL
         )`
      )
      .then(() => pgPool.query(`CREATE INDEX IF NOT EXISTS persona_user_idx ON persona (user_id)`))
      .then(() =>
        pgPool.query(
          `CREATE TABLE IF NOT EXISTS persona_pref (
             user_id    TEXT PRIMARY KEY,
             active_id  TEXT REFERENCES persona(id) ON DELETE SET NULL,
             default_id TEXT REFERENCES persona(id) ON DELETE SET NULL
           )`
        )
      )
      .then(() => undefined)
      .catch((err) => {
        ensured = null;
        throw err;
      });
  }
  return ensured;
}

interface PersonaRow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  title: string;
  position: number;
  depth: number;
  role: number;
  lorebook: string;
  lock_to_character: boolean;
  lock_to_chat: boolean;
  avatar_path: string | null;
  created_at: string;
  updated_at: string;
}

function rowToPersona(r: PersonaRow): Persona {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    title: r.title,
    position: r.position as PersonaPosition,
    depth: r.depth,
    role: r.role as PersonaRole,
    lorebook: r.lorebook,
    lockToCharacter: r.lock_to_character,
    lockToChat: r.lock_to_chat,
    avatarPath: r.avatar_path,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

async function ensureDirs(userId: string): Promise<void> {
  await fs.mkdir(avatarDir(userId), { recursive: true });
}

function normaliseInput(input: PersonaInput): Required<PersonaInput> {
  const position = input.position ?? PERSONA_POSITION.IN_PROMPT;
  const role = input.role ?? PERSONA_ROLE.SYSTEM;
  return {
    name: (input.name ?? "").trim(),
    description: (input.description ?? "").trim(),
    title: (input.title ?? "").trim(),
    position: VALID_POSITIONS.has(position) ? (position as PersonaPosition) : 0,
    depth: Number.isFinite(input.depth) ? Math.max(0, Math.floor(input.depth!)) : 2,
    role: VALID_ROLES.has(role) ? (role as PersonaRole) : 0,
    lorebook: (input.lorebook ?? "").trim(),
    lockToCharacter: Boolean(input.lockToCharacter),
    lockToChat: Boolean(input.lockToChat),
  };
}

function makePersona(input: PersonaInput, id = randomUUID()): Persona {
  const now = Date.now();
  const fields = normaliseInput(input);
  return { id, ...fields, avatarPath: null, createdAt: now, updatedAt: now };
}

async function insertPersona(userId: string, p: Persona): Promise<void> {
  await pgPool.query(
    `INSERT INTO persona
       (id, user_id, name, description, title, position, depth, role, lorebook,
        lock_to_character, lock_to_chat, avatar_path, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      p.id, userId, p.name, p.description, p.title, p.position, p.depth, p.role,
      p.lorebook, p.lockToCharacter, p.lockToChat, p.avatarPath, p.createdAt, p.updatedAt,
    ]
  );
}

async function readPref(userId: string): Promise<{ activeId: string | null; defaultId: string | null }> {
  const { rows } = await pgPool.query<{ active_id: string | null; default_id: string | null }>(
    `SELECT active_id, default_id FROM persona_pref WHERE user_id = $1`,
    [userId]
  );
  return { activeId: rows[0]?.active_id ?? null, defaultId: rows[0]?.default_id ?? null };
}

export async function listPersonas(userId: string): Promise<{
  personas: Persona[];
  activeId: string | null;
  defaultId: string | null;
}> {
  await ensureSchema();
  const [{ rows }, pref] = await Promise.all([
    pgPool.query<PersonaRow>(`SELECT * FROM persona WHERE user_id = $1 ORDER BY created_at ASC`, [userId]),
    readPref(userId),
  ]);
  return { personas: rows.map(rowToPersona), ...pref };
}

export async function getPersona(userId: string, id: string): Promise<Persona | null> {
  await ensureSchema();
  const { rows } = await pgPool.query<PersonaRow>(
    `SELECT * FROM persona WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  return rows[0] ? rowToPersona(rows[0]) : null;
}

export async function createPersona(userId: string, input: PersonaInput): Promise<Persona> {
  if (!input.name?.trim()) throw new PersonaError(400, "Persona name is required");
  await ensureSchema();
  const persona = makePersona(input);
  await insertPersona(userId, persona);
  // First persona for this user becomes the active + default; later creates
  // no-op (ON CONFLICT) so concurrent first-creates can't fight over the pref.
  await pgPool.query(
    `INSERT INTO persona_pref (user_id, active_id, default_id) VALUES ($1, $2, $2)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId, persona.id]
  );
  return persona;
}

export async function updatePersona(
  userId: string,
  id: string,
  input: PersonaInput
): Promise<Persona> {
  await ensureSchema();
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
    lockToCharacter: input.lockToCharacter ?? existing.lockToCharacter,
    lockToChat: input.lockToChat ?? existing.lockToChat,
  });
  if (!fields.name) throw new PersonaError(400, "Persona name is required");
  const updatedAt = Date.now();
  await pgPool.query(
    `UPDATE persona SET name=$3, description=$4, title=$5, position=$6, depth=$7,
       role=$8, lorebook=$9, lock_to_character=$10, lock_to_chat=$11, updated_at=$12
     WHERE id=$1 AND user_id=$2`,
    [
      id, userId, fields.name, fields.description, fields.title, fields.position,
      fields.depth, fields.role, fields.lorebook, fields.lockToCharacter,
      fields.lockToChat, updatedAt,
    ]
  );
  return { ...existing, ...fields, updatedAt };
}

export async function deletePersona(userId: string, id: string): Promise<void> {
  await ensureSchema();
  // The first remaining persona (ordered as listPersonas does) inherits an
  // active/default slot the deleted persona held — matching the old behavior.
  const { rows: remaining } = await pgPool.query<{ id: string }>(
    `SELECT id FROM persona WHERE user_id = $1 AND id <> $2 ORDER BY created_at ASC LIMIT 1`,
    [userId, id]
  );
  const fallback = remaining[0]?.id ?? null;
  const del = await pgPool.query(`DELETE FROM persona WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (del.rowCount === 0) throw new PersonaError(404, "Persona not found");
  // The FK SET NULL already cleared any slot pointing at the deleted persona;
  // COALESCE re-points a now-null slot at the fallback (null if none remain).
  await pgPool.query(
    `UPDATE persona_pref
       SET active_id = COALESCE(active_id, $2), default_id = COALESCE(default_id, $2)
     WHERE user_id = $1`,
    [userId, fallback]
  );
  try {
    await fs.unlink(path.join(avatarDir(userId), `${id}.png`));
  } catch {
    // ignore missing avatar file
  }
}

async function setSlot(userId: string, slot: "active_id" | "default_id", id: string | null): Promise<void> {
  await ensureSchema();
  if (id !== null) {
    const exists = await getPersona(userId, id);
    if (!exists) throw new PersonaError(404, "Persona not found");
  }
  await pgPool.query(
    `INSERT INTO persona_pref (user_id, ${slot}) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET ${slot} = EXCLUDED.${slot}`,
    [userId, id]
  );
}

export async function setActivePersona(userId: string, id: string | null): Promise<void> {
  await setSlot(userId, "active_id", id);
}

export async function setDefaultPersona(userId: string, id: string | null): Promise<void> {
  await setSlot(userId, "default_id", id);
}

export async function getActivePersona(userId: string): Promise<Persona | null> {
  await ensureSchema();
  const { activeId } = await readPref(userId);
  return activeId ? getPersona(userId, activeId) : null;
}

export async function saveAvatar(
  userId: string,
  id: string,
  data: Uint8Array
): Promise<Persona> {
  await ensureSchema();
  const existing = await getPersona(userId, id);
  if (!existing) throw new PersonaError(404, "Persona not found");
  await ensureDirs(userId);
  await fs.writeFile(path.join(avatarDir(userId), `${id}.png`), data);
  // Version the URL by write time so a freshly uploaded avatar isn't masked by
  // the old cached image (the route serves bytes as immutable for a year).
  const now = Date.now();
  const avatarPath = `/api/personas/avatar/${id}?v=${now}`;
  await pgPool.query(`UPDATE persona SET avatar_path = $3, updated_at = $4 WHERE id = $1 AND user_id = $2`, [
    id,
    userId,
    avatarPath,
    now,
  ]);
  return { ...existing, avatarPath, updatedAt: now };
}

// Persona ids are UUIDs, so a strict allowlist both validates the id and makes
// path traversal impossible regardless of URL-encoding tricks. The resolved
// path is also confined to the user's avatar dir as belt-and-suspenders.
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

export async function readAvatar(userId: string, id: string): Promise<Buffer | null> {
  if (!SAFE_ID.test(id)) return null;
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
