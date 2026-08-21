import {
  pgTable,
  index,
  uniqueIndex,
  check,
  foreignKey,
  text,
  jsonb,
  boolean,
  bigint,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { characterLineage } from "./character";
import { persona } from "./persona";
import { IMAGE_SCREEN_VERDICTS } from "../../lib/community/types";

// Community slice 2 — the private generated-image registry
// (docs/roadmap/community/architecture.md §3.3, image-generator.md §3).
//
// The BYTES live in Cloudflare R2 keyed by `hash` (src/lib/images/blobs.ts);
// this table is the source of truth, the recovery index, AND the §10.2
// provenance registry: an image may only go public if its hash is a row here.
// Avatars deliberately stay in the `bytea` store (§3.3) — kilobyte-scale and
// chat-critical; generated images invert every property that decision was made for.

const VERDICTS = IMAGE_SCREEN_VERDICTS.map((v) => `'${v}'`).join(", ");

export const generatedImage = pgTable(
  "generated_image",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts): the client-visible ref in /api/images/…
    // paths. The UUID PK stays the internal key (FKs, image_ids arrays);
    // resolution is userId-scoped, so a foreign ref 404s like an unknown one.
    shortId: text("short_id").notNull(),
    userId: text("user_id").notNull(),
    // Exactly one subject is set (CHECK below): generation is always rooted in a
    // character lineage or — for persona avatars — a persona (§10.2). Both FKs
    // cascade: the row is meaningless once its subject is gone.
    characterLineageId: text("character_lineage_id"),
    personaId: text("persona_id"),
    // sha256 hex of the bytes = the R2 key. NOT unique: identical bytes generated
    // by two users are two rows (ownership is per-row), one deduped object.
    hash: text().notNull(),
    modelId: text("model_id").notNull(),
    // The FINAL user-approved prompt (post-wand). The catalog's quality prefix and
    // default negatives are applied server-side and deliberately NOT stored here.
    prompt: text().notNull(),
    negative: text(),
    // { checkpoint, width, height, steps, guidance, sampler, seed } as generated —
    // zod-parsed on read (fragility rule 4), never `as T`.
    params: jsonb().notNull(),
    // Stamped from the screen verdict, never a user toggle (decision 15).
    explicit: boolean().notNull(),
    screenVerdict: text("screen_verdict").notNull(),
    screenReason: text("screen_reason"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    uniqueIndex("generated_image_short_id_uq").using("btree", table.shortId.asc().nullsLast()),
    // The provenance lookup (`hash` + `user_id`) and the /img/[hash] serving read.
    // Hash is high-cardinality, so one index on it covers both.
    index("generated_image_hash_idx").using("btree", table.hash.asc().nullsLast()),
    // The slice-2c LISTING read: a user's own images, newest first, optionally
    // narrowed to one subject. Without it that query seq-scans the whole table at
    // realistic scale (verified: Seq Scan, 200k rows, ~20 ms — fragility rule 14);
    // with it the leading `user_id` equality plus the DESC ordering makes it an
    // index scan that also satisfies the sort. Deliberately NOT per-subject: a
    // single user's image count is small, so filtering the user's slice in memory
    // is cheaper than a second index to maintain.
    index("generated_image_user_created_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.createdAt.desc().nullsLast(),
    ),
    foreignKey({
      columns: [table.characterLineageId],
      foreignColumns: [characterLineage.id],
      name: "generated_image_character_lineage_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.personaId],
      foreignColumns: [persona.id],
      name: "generated_image_persona_id_fkey",
    }).onDelete("cascade"),
    // Exactly one subject — the §10.2 rooting invariant, enforced by the DB so no
    // future write path can produce an unrooted image.
    check(
      "generated_image_one_subject",
      sql`(character_lineage_id IS NULL) <> (persona_id IS NULL)`,
    ),
    check("generated_image_verdict", sql.raw(`screen_verdict IN (${VERDICTS})`)),
  ],
);
