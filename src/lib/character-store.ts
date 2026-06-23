// Content-addressed character store — Phase 4 of the SillyTavern decoupling
// (docs/ST-DECOUPLING-AND-CHARACTER-STORAGE.md §4 + §5c). The storage layer that
// replaces ST's "every user gets a copy of the PNG" model and realizes the
// ~200MB → ~200KB win:
//
//   - AVATARS are content-addressed: avatars/<sha256>.png, written once. The
//     same image shared by 1,000 users (or by a fork that didn't change the
//     picture) is ONE file.
//   - CARD RECORDS are immutable + content-addressed too (cards/<cardId>.json,
//     cardId = hash of the card JSON + avatar hash). Identical public cards
//     collapse to one record.
//   - OWNERSHIP is a POINTER, not a copy: data/users/<id>/characters.json lists
//     {cardId,...}. A user "having" a public character is just a pointer — no
//     PNG/metadata duplication. Editing FORKS copy-on-write into a new record
//     (public cards stay immutable).
//
// This is Phase 4a: the storage primitives only. CRUD routes, the public
// library, and import are wired onto these in 4b/4c/4d, behind CHAR_NATIVE_CHARACTERS.

import { promises as fs } from "fs";
import { createHash } from "crypto";
import path from "path";
import { userDataDir, userDataPath } from "./user-paths";

const STORE_ROOT = path.join(process.cwd(), "data", "char-store");
const AVATAR_DIR = path.join(STORE_ROOT, "avatars");
const CARD_DIR = path.join(STORE_ROOT, "cards");

export function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function atomicWrite(file: string, data: Buffer | string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

// ── Avatars (content-addressed PNG blobs) ────────────────────────────────────

/** Store a PNG once, keyed by content hash. Returns the sha256. Idempotent. */
export async function putAvatar(bytes: Buffer): Promise<string> {
  const hash = sha256(bytes);
  const file = path.join(AVATAR_DIR, `${hash}.png`);
  if (!(await exists(file))) await atomicWrite(file, bytes);
  return hash;
}

/** Read an avatar blob by hash, or null if absent. */
export async function getAvatar(hash: string): Promise<Buffer | null> {
  if (!/^[a-f0-9]{64}$/.test(hash)) return null; // guard: hash is path-safe by construction
  try {
    return await fs.readFile(path.join(AVATAR_DIR, `${hash}.png`));
  } catch {
    return null;
  }
}

// ── Card records (immutable, content-addressed) ──────────────────────────────

export interface CardRecord {
  cardId: string;
  /** The full V2/V3 card object (the embedded-JSON shape). */
  card: Record<string, unknown>;
  /** Content hash of the avatar PNG, or null for a card with no image. */
  avatarHash: string | null;
  createdAt: number;
}

/** Deterministic id for a card: hash of its content + avatar. Identical cards collapse. */
export function computeCardId(card: Record<string, unknown>, avatarHash: string | null): string {
  return sha256(`${JSON.stringify(card)}|${avatarHash ?? ""}`).slice(0, 32);
}

/** Store a card record once (keyed by content). Returns the cardId. Idempotent. */
export async function putCard(
  card: Record<string, unknown>,
  avatarHash: string | null,
  createdAt: number
): Promise<string> {
  const cardId = computeCardId(card, avatarHash);
  const file = path.join(CARD_DIR, `${cardId}.json`);
  if (!(await exists(file))) {
    const record: CardRecord = { cardId, card, avatarHash, createdAt };
    await atomicWrite(file, JSON.stringify(record, null, 2));
  }
  return cardId;
}

/** Read a card record by id, or null if absent. */
export async function getCard(cardId: string): Promise<CardRecord | null> {
  if (!/^[a-f0-9]{1,64}$/.test(cardId)) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(CARD_DIR, `${cardId}.json`), "utf-8")) as CardRecord;
  } catch {
    return null;
  }
}

// ── Per-user ownership (pointers, not copies) ────────────────────────────────

export type OwnedSource = "created" | "imported" | "public";

export interface OwnedCharacter {
  cardId: string;
  addedAt: number;
  archived: boolean;
  /** How the user came to own it — created/imported (private) vs public (pointer). */
  source: OwnedSource;
  /**
   * Per-pointer tag override. Card records are immutable + content-addressed, so
   * a user's tag curation (e.g. marking NSFW) rides the pointer, not the shared
   * record — keeping the character's id stable instead of forking on every edit.
   */
  tagsOverride?: string[];
}

function ownedPath(userId: string): string {
  return userDataPath(userId, "characters.json");
}

/** The user's owned-character pointers (most-recent first). */
export async function listOwned(userId: string): Promise<OwnedCharacter[]> {
  try {
    const raw = await fs.readFile(ownedPath(userId), "utf-8");
    const list = JSON.parse(raw) as OwnedCharacter[];
    return Array.isArray(list) ? list : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

async function writeOwned(userId: string, list: OwnedCharacter[]): Promise<void> {
  await fs.mkdir(userDataDir(userId), { recursive: true });
  await atomicWrite(ownedPath(userId), JSON.stringify(list, null, 2));
}

/** Point a user at a card (no-op if already owned). The card record must exist. */
export async function addPointer(
  userId: string,
  cardId: string,
  source: OwnedSource,
  addedAt: number
): Promise<void> {
  const list = await listOwned(userId);
  if (list.some((o) => o.cardId === cardId)) return;
  list.unshift({ cardId, addedAt, archived: false, source });
  await writeOwned(userId, list);
}

/** Drop a user's pointer to a card (the shared record/blob are untouched). */
export async function removePointer(userId: string, cardId: string): Promise<void> {
  const list = await listOwned(userId);
  const next = list.filter((o) => o.cardId !== cardId);
  if (next.length !== list.length) await writeOwned(userId, next);
}

/** Toggle a pointer's archived flag (char-side hide; reversible). */
export async function setArchived(userId: string, cardId: string, archived: boolean): Promise<void> {
  const list = await listOwned(userId);
  const item = list.find((o) => o.cardId === cardId);
  if (item && item.archived !== archived) {
    item.archived = archived;
    await writeOwned(userId, list);
  }
}

/** Set (or clear, with undefined) a pointer's tag override. Keeps the card id stable. */
export async function setTagsOverride(
  userId: string,
  cardId: string,
  tags: string[] | undefined
): Promise<void> {
  const list = await listOwned(userId);
  const item = list.find((o) => o.cardId === cardId);
  if (!item) return;
  if (tags === undefined) delete item.tagsOverride;
  else item.tagsOverride = tags;
  await writeOwned(userId, list);
}

/** A single owned pointer for a user, or null. */
export async function getOwned(userId: string, cardId: string): Promise<OwnedCharacter | null> {
  return (await listOwned(userId)).find((o) => o.cardId === cardId) ?? null;
}

/**
 * Copy-on-write fork: store an edited card as a NEW record (reusing the avatar
 * blob when the image is unchanged), point the user at the new record, and drop
 * the old pointer. Public/source records stay immutable. Returns the new cardId.
 */
export async function fork(
  userId: string,
  oldCardId: string | null,
  newCard: Record<string, unknown>,
  avatarHash: string | null,
  now: number
): Promise<string> {
  const newId = await putCard(newCard, avatarHash, now);
  if (oldCardId && oldCardId !== newId) await removePointer(userId, oldCardId);
  await addPointer(userId, newId, "created", now);
  return newId;
}
