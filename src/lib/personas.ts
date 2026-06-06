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
import { userDataDir, userDataPath } from "./user-paths";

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

const storePath = (userId: string) => userDataPath(userId, "personas.json");
const avatarDir = (userId: string) => userDataPath(userId, "persona-avatars");

const VALID_POSITIONS = new Set<number>([0, 1, 2, 3, 4, 9]);
const VALID_ROLES = new Set<number>([0, 1, 2]);

async function ensureDirs(userId: string): Promise<void> {
  await fs.mkdir(avatarDir(userId), { recursive: true });
}

async function readStore(userId: string): Promise<PersonaStoreShape> {
  try {
    const raw = await fs.readFile(storePath(userId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<PersonaStoreShape>;
    return {
      activeId: parsed.activeId ?? null,
      defaultId: parsed.defaultId ?? null,
      personas: Array.isArray(parsed.personas) ? parsed.personas : [],
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      // A FRESH object with its OWN empty array every call. Returning
      // `{ ...DEFAULT_STORE }` would share DEFAULT_STORE.personas by reference;
      // createPersona's `store.personas.push(...)` would then mutate that shared
      // module-global array, leaking one user's personas to every other user
      // whose store doesn't exist on disk yet. (Single-user code got away with
      // it; multi-tenant must not.)
      return { activeId: null, defaultId: null, personas: [] };
    }
    throw err;
  }
}

async function writeStore(userId: string, store: PersonaStoreShape): Promise<void> {
  await fs.mkdir(userDataDir(userId), { recursive: true });
  const target = storePath(userId);
  // Unique tmp name: with a fixed `${target}.tmp`, two in-flight writes would
  // race each other's rename and one request would 500 on ENOENT.
  const tmp = `${target}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), "utf-8");
  await fs.rename(tmp, target);
}

// Per-user mutation lock. Every mutation is a read-modify-write of the whole
// personas.json; without serialization, two concurrent requests (double-click
// on Save, two open tabs) each read the same snapshot and the later write
// silently drops the earlier one's persona. Chaining mutations on a per-user
// promise makes the sequence atomic within this process (production runs a
// single Next instance; the tmp+rename above already guards torn files).
const storeLocks = new Map<string, Promise<unknown>>();

function withStoreLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = storeLocks.get(userId) ?? Promise.resolve();
  const next = prev.then(fn); // prev is stored pre-caught, so it never rejects
  storeLocks.set(userId, next.catch(() => {}));
  return next;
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

export async function listPersonas(userId: string): Promise<{
  personas: Persona[];
  activeId: string | null;
  defaultId: string | null;
}> {
  const store = await readStore(userId);
  return store;
}

export async function getPersona(userId: string, id: string): Promise<Persona | null> {
  const store = await readStore(userId);
  return store.personas.find((p) => p.id === id) ?? null;
}

export async function createPersona(userId: string, input: PersonaInput): Promise<Persona> {
  if (!input.name?.trim()) {
    throw new PersonaError(400, "Persona name is required");
  }
  return withStoreLock(userId, async () => {
    const store = await readStore(userId);
    const persona = makePersona(input);
    store.personas.push(persona);
    if (store.activeId === null) store.activeId = persona.id;
    if (store.defaultId === null) store.defaultId = persona.id;
    await writeStore(userId, store);
    return persona;
  });
}

export async function updatePersona(
  userId: string,
  id: string,
  input: PersonaInput
): Promise<Persona> {
  return withStoreLock(userId, async () => {
    const store = await readStore(userId);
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
    await writeStore(userId, store);
    return updated;
  });
}

export async function deletePersona(userId: string, id: string): Promise<void> {
  await withStoreLock(userId, async () => {
    const store = await readStore(userId);
    const idx = store.personas.findIndex((p) => p.id === id);
    if (idx < 0) throw new PersonaError(404, "Persona not found");
    store.personas.splice(idx, 1);
    if (store.activeId === id) store.activeId = store.personas[0]?.id ?? null;
    if (store.defaultId === id) store.defaultId = store.personas[0]?.id ?? null;
    await writeStore(userId, store);
  });
  try {
    await fs.unlink(path.join(avatarDir(userId), `${id}.png`));
  } catch {
    // ignore missing avatar file
  }
}

export async function setActivePersona(userId: string, id: string | null): Promise<void> {
  await withStoreLock(userId, async () => {
    const store = await readStore(userId);
    if (id !== null && !store.personas.some((p) => p.id === id)) {
      throw new PersonaError(404, "Persona not found");
    }
    store.activeId = id;
    await writeStore(userId, store);
  });
}

export async function setDefaultPersona(userId: string, id: string | null): Promise<void> {
  await withStoreLock(userId, async () => {
    const store = await readStore(userId);
    if (id !== null && !store.personas.some((p) => p.id === id)) {
      throw new PersonaError(404, "Persona not found");
    }
    store.defaultId = id;
    await writeStore(userId, store);
  });
}

export async function getActivePersona(userId: string): Promise<Persona | null> {
  const store = await readStore(userId);
  if (!store.activeId) return null;
  return store.personas.find((p) => p.id === store.activeId) ?? null;
}

export async function saveAvatar(
  userId: string,
  id: string,
  data: Uint8Array
): Promise<Persona> {
  return withStoreLock(userId, async () => {
    const store = await readStore(userId);
    const idx = store.personas.findIndex((p) => p.id === id);
    if (idx < 0) throw new PersonaError(404, "Persona not found");
    await ensureDirs(userId);
    const target = path.join(avatarDir(userId), `${id}.png`);
    await fs.writeFile(target, data);
    const now = Date.now();
    // Version the URL by write time: the path is otherwise stable, so without
    // this a freshly uploaded avatar would be masked by the old cached image.
    // A new ?v= on every save makes the URL change, letting the route serve the
    // bytes as immutable (cached for a year) with zero staleness risk.
    store.personas[idx] = {
      ...store.personas[idx],
      avatarPath: `/api/personas/avatar/${id}?v=${now}`,
      updatedAt: now,
    };
    await writeStore(userId, store);
    return store.personas[idx];
  });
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
  constructor(public status: number, message: string) {
    super(message);
  }
}
