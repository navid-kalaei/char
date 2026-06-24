// Content-addressed character store. Structured data (card records + per-user
// ownership pointers) lives in Postgres; the avatar IMAGES are content-addressed
// blobs on disk (avatars/<sha256>.png) — blobs deliberately do NOT go in the DB
// (see docs/data/DATA-STORAGE-BEST-PRACTICE.md §3). Realizes the ~200MB→~200KB win:
// one shared, immutable card record + one avatar blob, with ownership as a
// pointer row per user.
//
// Consumed by characters.ts (CRUD), public-library.ts (publish/clone), import.ts.

import { promises as fs } from "fs";
import { createHash } from "crypto";
import path from "path";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import { db, characterCard, characterPointer } from "../db/index";
import { parseOrThrow } from "./validation";

// Card validation backstop. The card is an EXTERNAL V2/V3 interchange document
// (already metadata-allowlisted at import by card-sanitizer); this only enforces
// it's an object with string-typed known fields where present, and PRESERVES all
// other/extension fields (.passthrough) for lossless round-trip on export.
const CardSchema = z.looseObject({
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
});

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

// ── Schema ───────────────────────────────────────────────────────────────────
// character_card + character_pointer (+ CHECKs, index) are owned by drizzle
// migrations (migrations/0000_baseline.sql); the tables are guaranteed to exist
// by the boot-time migrator. The DB-side jsonb CHECK constraints
// (character_card_card_obj, character_pointer_tags_arr) still enforce shape.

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
  // Backstop: card must be a well-formed object (throws if not). We store the
  // ORIGINAL object — content-addressing hashes it, so validation must not
  // reorder/rewrite what gets persisted.
  parseOrThrow(CardSchema, card, "character_card.card");
  const cardId = computeCardId(card, avatarHash);
  await db
    .insert(characterCard)
    .values({ cardId, card, avatarHash, createdAt })
    .onConflictDoNothing({ target: characterCard.cardId });
  return cardId;
}

/** Read a card record by id, or null if absent. */
export async function getCard(cardId: string): Promise<CardRecord | null> {
  const rows = await db
    .select()
    .from(characterCard)
    .where(eq(characterCard.cardId, cardId))
    .limit(1);
  const r = rows[0];
  return r
    ? {
        cardId: r.cardId,
        card: r.card as Record<string, unknown>,
        avatarHash: r.avatarHash,
        createdAt: r.createdAt,
      }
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

function rowToOwned(r: {
  cardId: string;
  source: string;
  tagsOverride: string[] | null;
  addedAt: number;
}): OwnedCharacter {
  return {
    cardId: r.cardId,
    source: r.source as OwnedSource,
    addedAt: r.addedAt,
    ...(r.tagsOverride ? { tagsOverride: r.tagsOverride } : {}),
  };
}

// Pointer columns the owned-character views project.
const pointerCols = {
  cardId: characterPointer.cardId,
  source: characterPointer.source,
  tagsOverride: characterPointer.tagsOverride,
  addedAt: characterPointer.addedAt,
};

/** The user's owned-character pointers (most-recent first). */
export async function listOwned(userId: string): Promise<OwnedCharacter[]> {
  const rows = await db
    .select(pointerCols)
    .from(characterPointer)
    .where(eq(characterPointer.userId, userId))
    .orderBy(desc(characterPointer.addedAt));
  return rows.map(rowToOwned);
}

/** A single owned pointer for a user, or null. */
export async function getOwned(userId: string, cardId: string): Promise<OwnedCharacter | null> {
  const rows = await db
    .select(pointerCols)
    .from(characterPointer)
    .where(and(eq(characterPointer.userId, userId), eq(characterPointer.cardId, cardId)))
    .limit(1);
  return rows[0] ? rowToOwned(rows[0]) : null;
}

/** Point a user at a card (no-op if already owned). The card record must exist. */
export async function addPointer(
  userId: string,
  cardId: string,
  source: OwnedSource,
  addedAt: number
): Promise<void> {
  await db
    .insert(characterPointer)
    .values({ userId, cardId, source, addedAt })
    .onConflictDoNothing({ target: [characterPointer.userId, characterPointer.cardId] });
}

/** Drop a user's pointer to a card (the shared record/blob are untouched). */
export async function removePointer(userId: string, cardId: string): Promise<void> {
  await db
    .delete(characterPointer)
    .where(and(eq(characterPointer.userId, userId), eq(characterPointer.cardId, cardId)));
}

/** Set (or clear, with undefined) a pointer's tag override. Keeps the card id stable. */
export async function setTagsOverride(
  userId: string,
  cardId: string,
  tags: string[] | undefined
): Promise<void> {
  // null = "no override" (use the card's own tags); [] = "override to no tags".
  const value = tags === undefined ? null : parseOrThrow(TagsOverrideSchema, tags, "tags_override");
  await db
    .update(characterPointer)
    .set({ tagsOverride: value })
    .where(and(eq(characterPointer.userId, userId), eq(characterPointer.cardId, cardId)));
}
