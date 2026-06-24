// Content-addressed character store. Structured data (card records + per-user
// ownership pointers) lives in Postgres; the avatar IMAGES are content-addressed
// blobs on disk (avatars/<sha256>.png) — blobs deliberately do NOT go in the DB
// (see docs/DATA-STORAGE-BEST-PRACTICE.md §3). Realizes the ~200MB→~200KB win:
// one shared, immutable card record + one avatar blob, with ownership as a
// pointer row per user.
//
// Consumed by characters.ts (CRUD), public-library.ts (publish/clone), import.ts.

import { promises as fs } from "fs";
import { createHash } from "crypto";
import path from "path";
import { z } from "zod";
import { pgPool } from "./auth/db";
import { parseOrThrow } from "./validation";

// Card validation backstop. The card is an EXTERNAL V2/V3 interchange document
// (already metadata-allowlisted at import by card-sanitizer); this only enforces
// it's an object with string-typed known fields where present, and PRESERVES all
// other/extension fields (.passthrough) for lossless round-trip on export.
const CardSchema = z
  .object({
    name: z.string().optional(),
    description: z.string().optional(),
    personality: z.string().optional(),
    scenario: z.string().optional(),
    first_mes: z.string().optional(),
    mes_example: z.string().optional(),
    system_prompt: z.string().optional(),
    post_history_instructions: z.string().optional(),
    creator_notes: z.string().optional(),
    tags: z.array(z.string()).optional(),
    alternate_greetings: z.array(z.string()).optional(),
  })
  .passthrough();

const TagsOverrideSchema = z.array(z.string());

// ── Avatar blobs (content-addressed files; NOT the DB) ───────────────────────
const AVATAR_DIR = path.join(process.cwd(), "data", "char-store", "avatars");

export function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/** Store a PNG once, keyed by content hash. Returns the sha256. Idempotent. */
export async function putAvatar(bytes: Buffer): Promise<string> {
  const hash = sha256(bytes);
  const file = path.join(AVATAR_DIR, `${hash}.png`);
  if (!(await exists(file))) {
    await fs.mkdir(AVATAR_DIR, { recursive: true });
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, bytes);
    await fs.rename(tmp, file);
  }
  return hash;
}

/** Read an avatar blob by hash, or null if absent. */
export async function getAvatar(hash: string): Promise<Buffer | null> {
  if (!/^[a-f0-9]{64}$/.test(hash)) return null; // hash is path-safe by construction
  try {
    return await fs.readFile(path.join(AVATAR_DIR, `${hash}.png`));
  } catch {
    return null;
  }
}

// ── Schema (lazy, idempotent) ────────────────────────────────────────────────
const CREATE_CARD = `
  CREATE TABLE IF NOT EXISTS character_card (
    card_id     TEXT   PRIMARY KEY,
    card        JSONB  NOT NULL CONSTRAINT character_card_card_obj CHECK (jsonb_typeof(card) = 'object'),
    avatar_hash TEXT,
    created_at  BIGINT NOT NULL
  )`;
const CREATE_POINTER = `
  CREATE TABLE IF NOT EXISTS character_pointer (
    user_id       TEXT   NOT NULL,
    card_id       TEXT   NOT NULL,
    source        TEXT   NOT NULL,
    tags_override JSONB  CONSTRAINT character_pointer_tags_arr CHECK (tags_override IS NULL OR jsonb_typeof(tags_override) = 'array'),
    added_at      BIGINT NOT NULL,
    PRIMARY KEY (user_id, card_id)
  )`;
const IDX_POINTER = `CREATE INDEX IF NOT EXISTS character_pointer_user_idx ON character_pointer (user_id, added_at DESC)`;

let ensurePromise: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await pgPool.query(CREATE_CARD);
      await pgPool.query(CREATE_POINTER);
      await pgPool.query(IDX_POINTER);
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

// ── Card records (immutable, content-addressed) ──────────────────────────────

export interface CardRecord {
  cardId: string;
  /** The full V2/V3 card object (the embedded-JSON shape). */
  card: Record<string, unknown>;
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
  await ensureSchema();
  // Backstop: card must be a well-formed object (throws if not). We store the
  // ORIGINAL bytes — content-addressing hashes them, so validation must not
  // reorder/rewrite what gets persisted.
  parseOrThrow(CardSchema, card, "character_card.card");
  const cardId = computeCardId(card, avatarHash);
  await pgPool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at)
     VALUES ($1, $2, $3, $4) ON CONFLICT (card_id) DO NOTHING`,
    [cardId, JSON.stringify(card), avatarHash, createdAt]
  );
  return cardId;
}

/** Read a card record by id, or null if absent. */
export async function getCard(cardId: string): Promise<CardRecord | null> {
  await ensureSchema();
  const { rows } = await pgPool.query<{
    card_id: string;
    card: Record<string, unknown>;
    avatar_hash: string | null;
    created_at: string;
  }>(`SELECT card_id, card, avatar_hash, created_at FROM character_card WHERE card_id = $1`, [cardId]);
  const r = rows[0];
  return r
    ? { cardId: r.card_id, card: r.card, avatarHash: r.avatar_hash, createdAt: Number(r.created_at) }
    : null;
}

// ── Per-user ownership (pointer rows, not copies) ────────────────────────────

export type OwnedSource = "created" | "imported" | "public";

export interface OwnedCharacter {
  cardId: string;
  addedAt: number;
  source: OwnedSource;
  /** Per-pointer tag override; keeps the shared card record immutable + id stable. */
  tagsOverride?: string[];
}

interface PointerRow {
  card_id: string;
  source: OwnedSource;
  tags_override: string[] | null;
  added_at: string;
}
function rowToOwned(r: PointerRow): OwnedCharacter {
  return {
    cardId: r.card_id,
    source: r.source,
    addedAt: Number(r.added_at),
    ...(r.tags_override ? { tagsOverride: r.tags_override } : {}),
  };
}

/** The user's owned-character pointers (most-recent first). */
export async function listOwned(userId: string): Promise<OwnedCharacter[]> {
  await ensureSchema();
  const { rows } = await pgPool.query<PointerRow>(
    `SELECT card_id, source, tags_override, added_at FROM character_pointer
     WHERE user_id = $1 ORDER BY added_at DESC`,
    [userId]
  );
  return rows.map(rowToOwned);
}

/** A single owned pointer for a user, or null. */
export async function getOwned(userId: string, cardId: string): Promise<OwnedCharacter | null> {
  await ensureSchema();
  const { rows } = await pgPool.query<PointerRow>(
    `SELECT card_id, source, tags_override, added_at FROM character_pointer
     WHERE user_id = $1 AND card_id = $2`,
    [userId, cardId]
  );
  return rows[0] ? rowToOwned(rows[0]) : null;
}

/** Point a user at a card (no-op if already owned). The card record must exist. */
export async function addPointer(
  userId: string,
  cardId: string,
  source: OwnedSource,
  addedAt: number
): Promise<void> {
  await ensureSchema();
  await pgPool.query(
    `INSERT INTO character_pointer (user_id, card_id, source, added_at)
     VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, card_id) DO NOTHING`,
    [userId, cardId, source, addedAt]
  );
}

/** Drop a user's pointer to a card (the shared record/blob are untouched). */
export async function removePointer(userId: string, cardId: string): Promise<void> {
  await ensureSchema();
  await pgPool.query(`DELETE FROM character_pointer WHERE user_id = $1 AND card_id = $2`, [
    userId,
    cardId,
  ]);
}

/** Set (or clear, with undefined) a pointer's tag override. Keeps the card id stable. */
export async function setTagsOverride(
  userId: string,
  cardId: string,
  tags: string[] | undefined
): Promise<void> {
  await ensureSchema();
  // null = "no override" (use the card's own tags); [] = "override to no tags".
  const value = tags === undefined ? null : JSON.stringify(parseOrThrow(TagsOverrideSchema, tags, "tags_override"));
  await pgPool.query(
    `UPDATE character_pointer SET tags_override = $3 WHERE user_id = $1 AND card_id = $2`,
    [userId, cardId, value]
  );
}
