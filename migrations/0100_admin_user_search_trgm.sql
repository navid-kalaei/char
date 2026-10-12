-- The admin billing account picker searches EVERY user by substring of email,
-- name or short_id (`searchUsersForAdmin`, src/lib/auth/user-refs.ts). A
-- `%term%` ILIKE cannot use a btree, so without this the search walks the whole
-- table. One trigram GIN over the SAME concatenated expression the query spells
-- (ADMIN_SEARCH_HAYSTACK) — change one, change both, or the planner stops using
-- it. pg_trgm is a trusted contrib extension (PG13+), shipped in the pgvector
-- image every environment runs.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_admin_search_trgm" ON "user" USING gin (("email" || ' ' || coalesce("name", '') || ' ' || "short_id") gin_trgm_ops);
