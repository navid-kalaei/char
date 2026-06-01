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

interface PersonaStoreShape {
  activeId: string | null;
  defaultId: string | null;
  personas: Persona[];
}

const DATA_DIR = path.join(process.cwd(), "data");
const STORE_PATH = path.join(DATA_DIR, "personas.json");
const AVATAR_DIR = path.join(DATA_DIR, "persona-avatars");

const DEFAULT_STORE: PersonaStoreShape = {
  activeId: null,
  defaultId: null,
  personas: [],
};

const VALID_POSITIONS = new Set<number>([0, 1, 2, 3, 4, 9]);
const VALID_ROLES = new Set<number>([0, 1, 2]);

async function ensureDirs(): Promise<void> {
  await fs.mkdir(AVATAR_DIR, { recursive: true });
}

async function readStore(): Promise<PersonaStoreShape> {
  try {
    const raw = await fs.readFile(STORE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<PersonaStoreShape>;
    return {
      activeId: parsed.activeId ?? null,
      defaultId: parsed.defaultId ?? null,
      personas: Array.isArray(parsed.personas) ? parsed.personas : [],
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...DEFAULT_STORE };
    }
    throw err;
  }
}

async function writeStore(store: PersonaStoreShape): Promise<void> {
  await ensureDirs();
  const tmp = `${STORE_PATH}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), "utf-8");
  await fs.rename(tmp, STORE_PATH);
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
  return {
    id,
    ...fields,
    avatarPath: null,
    createdAt: now,
    updatedAt: now,
  };
}

export async function listPersonas(): Promise<{
  personas: Persona[];
  activeId: string | null;
  defaultId: string | null;
}> {
  const store = await readStore();
  return store;
}

export async function getPersona(id: string): Promise<Persona | null> {
  const store = await readStore();
  return store.personas.find((p) => p.id === id) ?? null;
}

export async function createPersona(input: PersonaInput): Promise<Persona> {
  const store = await readStore();
  if (!input.name?.trim()) {
    throw new PersonaError(400, "Persona name is required");
  }
  const persona = makePersona(input);
  store.personas.push(persona);
  if (store.activeId === null) store.activeId = persona.id;
  if (store.defaultId === null) store.defaultId = persona.id;
  await writeStore(store);
  return persona;
}

export async function updatePersona(
  id: string,
  input: PersonaInput
): Promise<Persona> {
  const store = await readStore();
  const idx = store.personas.findIndex((p) => p.id === id);
  if (idx < 0) throw new PersonaError(404, "Persona not found");
  const existing = store.personas[idx];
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
  const updated: Persona = {
    ...existing,
    ...fields,
    updatedAt: Date.now(),
  };
  if (!updated.name) throw new PersonaError(400, "Persona name is required");
  store.personas[idx] = updated;
  await writeStore(store);
  return updated;
}

export async function deletePersona(id: string): Promise<void> {
  const store = await readStore();
  const idx = store.personas.findIndex((p) => p.id === id);
  if (idx < 0) throw new PersonaError(404, "Persona not found");
  store.personas.splice(idx, 1);
  if (store.activeId === id) store.activeId = store.personas[0]?.id ?? null;
  if (store.defaultId === id) store.defaultId = store.personas[0]?.id ?? null;
  await writeStore(store);
  try {
    await fs.unlink(path.join(AVATAR_DIR, `${id}.png`));
  } catch {
    // ignore missing avatar file
  }
}

export async function setActivePersona(id: string | null): Promise<void> {
  const store = await readStore();
  if (id !== null && !store.personas.some((p) => p.id === id)) {
    throw new PersonaError(404, "Persona not found");
  }
  store.activeId = id;
  await writeStore(store);
}

export async function setDefaultPersona(id: string | null): Promise<void> {
  const store = await readStore();
  if (id !== null && !store.personas.some((p) => p.id === id)) {
    throw new PersonaError(404, "Persona not found");
  }
  store.defaultId = id;
  await writeStore(store);
}

export async function getActivePersona(): Promise<Persona | null> {
  const store = await readStore();
  if (!store.activeId) return null;
  return store.personas.find((p) => p.id === store.activeId) ?? null;
}

export async function saveAvatar(id: string, data: Uint8Array): Promise<Persona> {
  const persona = await getPersona(id);
  if (!persona) throw new PersonaError(404, "Persona not found");
  await ensureDirs();
  const target = path.join(AVATAR_DIR, `${id}.png`);
  await fs.writeFile(target, data);
  return updatePersona(id, {}).then(async (p) => {
    const store = await readStore();
    const idx = store.personas.findIndex((x) => x.id === id);
    // Version the URL by write time: the path is otherwise stable, so without
    // this a freshly uploaded avatar would be masked by the old cached image.
    // A new ?v= on every save makes the URL change, letting the route serve the
    // bytes as immutable (cached for a year) with zero staleness risk.
    store.personas[idx] = {
      ...p,
      avatarPath: `/api/personas/avatar/${id}?v=${Date.now()}`,
    };
    await writeStore(store);
    return store.personas[idx];
  });
}

// Persona ids are UUIDs, so a strict allowlist both validates the id and makes
// path traversal impossible regardless of URL-encoding tricks. The resolved
// path is also confined to AVATAR_DIR as belt-and-suspenders.
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

export async function readAvatar(id: string): Promise<Buffer | null> {
  if (!SAFE_ID.test(id)) return null;
  const target = path.resolve(AVATAR_DIR, `${id}.png`);
  if (path.dirname(target) !== path.resolve(AVATAR_DIR)) return null;
  try {
    return await fs.readFile(target);
  } catch {
    return null;
  }
}

export class PersonaError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
