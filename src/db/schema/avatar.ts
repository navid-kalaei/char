import { pgTable, text, bigint, customType } from "drizzle-orm/pg-core";

// Avatar image blobs moved OFF local disk INTO Postgres (fragility audit #16).
// A local-disk blob a second replica can't see means an upload on replica A
// 404s when a GET is load-balanced to replica B. bytea folds the bytes into
// pg_dump and makes them cross-replica. This deliberately reverses the earlier
// "no bytea, use a BlobStore" note in docs/architecture/data-storage.md §3 —
// avatars are small, there's no object store, and it keeps deploy + backups
// simple. See character-store.ts (putAvatar/getAvatar) and personas.ts
// (saveAvatar/readAvatar).

// node-postgres already returns a Buffer for bytea and accepts a Buffer on
// write, so no fromDriver/toDriver mapping is needed — dataType is enough.
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// character-store.ts — content-addressed, DEDUPED, SHARED avatar blobs. The key
// is sha256(bytes) (== character_card.avatar_hash), and distinct cards can share
// one hash, so this is a hash-keyed blob table (not a per-card column) to keep
// the dedup win. NOT per-user: character avatars are shared content, served by a
// public route (/api/public-avatars) for logged-out Discover — content-addressing
// itself prevents cross-user corruption (same bytes → same hash → an idempotent
// no-op write).
export const characterAvatar = pgTable("character_avatar", {
  hash: text().primaryKey().notNull(),
  bytes: bytea().notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
