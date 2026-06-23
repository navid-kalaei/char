# Data storage — current state, best practice, and migration plan

> Goal: stop storing application data as loose JSON files and move to a proper,
> industry-standard storage layer. This doc states the target architecture, the
> reasoning, and the phased migration.

## 1. What's stored as raw files today

| Store | Path | Kind | Target |
|---|---|---|---|
| Provider API keys | `data/users/<id>/secrets.json` | structured, **secret** | **Postgres** (encrypted column) |
| User settings | `data/users/<id>/settings.json` | structured | **Postgres** |
| Personas | `data/users/<id>/personas.json` | structured | **Postgres** |
| Lorebooks | `data/users/<id>/lorebooks.json` | structured | **Postgres** |
| Character ownership pointers | `data/users/<id>/characters.json` | structured | **Postgres** |
| Archives / trash / trust registries | `archived-*.json`, `deleted-chats.json`, `imported-characters.json` | structured | **Postgres** |
| Chats + messages | `data/users/<id>/chats/<chatId>.json`, `active-chats.json` | structured (large) | **Postgres** |
| Publish map (Discover) | `data/<lib>/published-map.json` | structured | **Postgres** |
| Admin settings | `data/admin-settings.json` | config singleton | **Postgres** (1-row table) |
| Catalog health snapshot | `data/char-health.json` | ephemeral cache | **Postgres** (or Redis) |
| Managed catalog + keys | `data/char-models.yaml` | operator config, **secret-bearing** | stays a mounted config file (or secret manager) — see §4 |
| **Avatar images** | `char-store/avatars/<sha256>.png`, `persona-avatars/<id>.png` | **binary blobs** | **object storage / content-addressed files — NOT the DB** (see §3) |

## 2. Why files-for-structured-data is the smell (and the fix)

The per-user JSON files work but carry real, industry-recognised problems:

- **No transactions / lost updates.** Read-modify-write on a JSON file races under
  concurrency (the personas store already needed a hand-rolled mutex to paper over
  this). Postgres gives ACID + row locking for free.
- **No queryability.** "Most-chatted characters", "users with a key for provider
  X", analytics — all need scanning every file today. SQL answers them directly.
- **Two backup stories.** `data/` must be archived separately from `pg_dump`.
  One DB = one consistent backup/restore.
- **No referential integrity / cascade.** Deleting a user should remove their
  rows; today it's manual file cleanup. FKs with `ON DELETE CASCADE` do it.
- **Per-request file I/O** (read the whole library/chat on every navigation) vs a
  pooled, indexed DB.

**Fix:** structured data → **PostgreSQL** (already running, already holds Better
Auth + analytics + vector_memory). Use JSONB columns where a sub-document is
genuinely free-form (e.g. a chat's message array), real columns where we query/sort
(owner, createdAt, source, tags).

## 3. The important nuance — blobs do NOT belong in the DB

"No files at all" is **not** best practice. Large binary blobs (avatar PNGs) should
**not** be stored as Postgres `BYTEA`:
- bloats the DB and every `pg_dump`,
- evicts useful pages from the buffer cache,
- no HTTP range/streaming, no CDN edge-caching.

The industry pattern is **object storage** (S3 / MinIO / R2) holding the bytes,
with the **DB holding the key + metadata**. For a single-host self-hosted instance,
**content-addressed files on a mounted volume** (what the character store already
does: `avatars/<sha256>.png`) are a perfectly good, simpler equivalent.

**Plan:** keep avatars as files behind a small `BlobStore` interface
(`put(bytes)→key`, `get(key)`, `delete(key)`) with a filesystem implementation now
and an S3 implementation later — swappable by config. The DB stores the
`avatarKey`/hash, never the bytes.

## 4. Operator config

- `admin-settings.json` → a single-row `app_settings` table (or `settings(key,value)`).
  It's edited at runtime by admins, so a DB row beats a file (concurrent edits,
  no container-rebuild).
- `char-models.yaml` holds provider **API keys** + the managed catalog. This is
  operator-managed config, not user data. Best practice for the keys is a secret
  manager (Vault/Doppler/cloud SM) or DB-encrypted rows; a **read-only mounted
  config file** is an acceptable middle ground for self-host. Leave as a file for
  now, but treat it as a secret (already gitignored).
- `char-health.json` is a regenerable cache → a small DB table (or Redis if added).

## 5. Target architecture

```
PostgreSQL (structured, transactional, queryable)
  ├─ auth: user / session / account / verification / rateLimit   (Better Auth)
  ├─ analytics_event, usage_event, wallet_*, vector_memory       (already in PG)
  ├─ user_secret(user_id, secret_key, value_enc, label, updated_at)
  ├─ user_settings(user_id PK, data JSONB)                        (or columns)
  ├─ persona(id, user_id, name, description, lorebook, avatar_key, …)
  ├─ lorebook(id, user_id, name, data JSONB) + lorebook_entry…
  ├─ character_card(card_id PK, card JSONB, avatar_key, created_at) (shared, immutable)
  ├─ character_pointer(user_id, card_id, source, tags_override, added_at) [+ FK]
  ├─ chat(id, user_id, character_id, title, summary, …, created_at, updated_at)
  │     messages JSONB  (or a chat_message child table if we need per-message SQL)
  ├─ chat_state(user_id, character_id, active_chat_id), chat_trash, char_archive…
  ├─ publish_map(source_user_id, character_id, public_id)
  ├─ app_settings(id=1, data JSONB)  + char_health(checked_at, report JSONB)
  └─ ON DELETE CASCADE from user(id) everywhere

Object storage / content-addressed files (blobs only)
  └─ avatars/<sha256>.png, persona avatars  (BlobStore: fs now, S3 later)

Config (operator, read-only)
  └─ char-models.yaml (catalog + keys — gitignored; secret-manager later)
```

## 6. Engineering conventions ("good industry project")

- **Repository layer per entity** (`db/secrets.ts`, `db/chats.ts`, …) — the only
  place that touches SQL; routes/services call repositories, never `fs`/raw SQL.
- **Parameterized queries only** (`$1,$2`) — never string-concatenate SQL.
- **Validation at the boundary** — parse external/JSONB payloads with a schema
  (e.g. `zod`) before trusting them, so "parsing data" is explicit and safe.
- **Migrations** — the codebase currently uses lazy `CREATE TABLE IF NOT EXISTS`
  (analytics/vector/billing). Keep that for consistency *or* adopt a versioned
  migration tool (`node-pg-migrate` / kysely migrations — kysely is already a
  dep via Better Auth). Recommend a single `db/schema.ts` that ensures all tables
  once at startup, plus numbered migrations for changes.
- **At-rest encryption** for secrets stays (AES-256-GCM) — store ciphertext in the
  column; DB access control is defense-in-depth on top.
- **Keep blobs out of the DB** (§3).

## 7. Phased migration (each phase: repository + table + cutover + delete the file path)

Ordered by sensitivity / independence / size:

1. **Secrets** → `user_secret` (most sensitive, smallest, already behind the
   `secrets.ts` seam). ← starting here.
2. **Settings** → `user_settings`.
3. **Personas** (+ move persona avatars behind the BlobStore) → `persona`.
4. **Lorebooks** → `lorebook`.
5. **Character pointers + registries** (characters/archived/trash/imported/
   publish-map) → `character_pointer`, `character_card`, `publish_map`, etc.
6. **Chats + messages** → `chat` (the biggest; messages as JSONB to start).
7. **Admin settings + char-health** → `app_settings`, `char_health`.
8. **Avatars** → formalise the `BlobStore` seam (fs now); S3 impl optional.

Data-loss is acceptable for the cutover (consistent with the earlier ST
decoupling), so each phase can drop the old file path immediately after the
repository lands; no per-user file→row backfill is required.
