-- Down for 0106_drop_character_avatar (avatars-to-r2, design
-- docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md
-- §5.1 state 4). Applied by `npm run db:rollback` inside a transaction;
-- idempotent. Re-creates the EMPTY table exactly as 0014 made it — the bytes
-- are not restored (they live in the blob store; the pre-prune pg_dump is the
-- only copy of the old rows), and nothing reads this table any more.
CREATE TABLE IF NOT EXISTS "character_avatar" (
	"hash" text PRIMARY KEY NOT NULL,
	"bytes" "bytea" NOT NULL,
	"created_at" bigint NOT NULL
);
