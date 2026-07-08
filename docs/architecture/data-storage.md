# Data storage — current state, best practice, and migration plan

> Goal: stop storing application data as loose JSON files and move to a proper,
> industry-standard storage layer. This doc states the target architecture, the
> reasoning, and the phased migration.
>
> **STATUS — DONE (2026-06-23).** Every structured store below has been migrated
> to Postgres. The only things left on disk are binary blobs (avatar PNGs) and
> one operator config file (`char-models.yaml`) — both by design (§3, §4). See
> the Status column and §7.
>
> **Follow-up — normalized (2026-06-23):** the stores that were relational data
> in a JSONB doc were moved to proper relational tables — registries, publish
> map, personas, lorebooks, the active-chat pointer, chat metadata (now real
> columns), chat messages, and message swipes. JSONB columns went 9 → 6; the
> survivors are only the genuinely schemaless / external / whole-document ones:
> `analytics_event.props`, `wallet_ledger.meta`, `character_card.card`,
> `character_pointer.tags_override` (null-vs-empty semantics), `user_settings`,
> `app_settings`. See `STORAGE-NORMALIZATION-PLAN.md`.
>
> **Follow-up — validated (2026-06-23):** every remaining JSONB column now has a
> zod schema (types derive from it via `z.infer`). The repository seam validates
> — throw on write / fail-safe on read / lenient for telemetry — and a coarse
> Postgres CHECK constraint backstops each column. So JSONB here is typed,
> validated, and consistent, not opaque. See `ZOD-VALIDATION-PLAN.md`.

## 1. What was stored as raw files, and where it lives now

| Store | Old path | Kind | Now |
|---|---|---|---|
| Provider API keys | `data/users/<id>/secrets.json` | structured, **secret** | ✅ `user_secret` (AES-256-GCM `value_enc`) |
| User settings | `data/users/<id>/settings.json` | structured | ✅ `user_settings` (JSONB doc) |
| Personas | `data/users/<id>/personas.json` | structured | ✅ `persona` + `persona_pref` (normalized rows) |
| Lorebooks | `data/users/<id>/lorebooks.json` | structured | ✅ `lorebook` + `lorebook_entry` + `lorebook_character` (normalized) |
| Character ownership pointers | `data/users/<id>/characters.json` | structured | ✅ `character_pointer` + `character_card` |
| Archives / trash / trust registries | `archived-*.json`, `deleted-chats.json`, `imported-characters.json` | structured | ✅ junction tables `character_archive` / `chat_archive` / `chat_deleted` / `character_imported` |
| Chats + messages | `data/users/<id>/chats/<chatId>.json`, `active-chats.json` | structured (large) | ✅ `chat` (columns) + `chat_message` + `message_swipe` + `chat_active` (all relational) |
| Publish map (Discover) | `data/<lib>/published-map.json` | structured | ✅ `published_character` (normalized rows) |
| Admin settings | `data/admin-settings.json` | config singleton | ✅ `app_settings` (singleton doc) |
| Catalog health snapshot | `data/char-health.json` | ephemeral cache | ✅ `char_health` (singleton doc) |
| Account-deletion tombstone | `data/users/<id>/deleted-account.json` | audit record | ✅ `deleted_account_audit` |
| Managed catalog + keys | `data/char-models.yaml` (now **seed-only**) | operator config, **secret-bearing** | ✅ `char_catalog` (singleton doc; keys **encrypted at rest**). Item #17 — Postgres is the source of truth so admin edits propagate to every replica; the YAML seeds an empty catalog once + is a runtime fallback. |
| **Avatar images** | `char-store/avatars/<sha256>.png`, `persona-avatars/<id>.png` | **binary blobs** | ⏸ content-addressed files — NOT the DB (see §3) |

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
- `char-models.yaml` is now the **seed file** for the managed catalog, whose source
  of truth is the `char_catalog` singleton row (item #17). The provider **API keys**
  are stored **DB-encrypted at rest** (AES-256-GCM, same key as `user_secret`) — the
  DB-encrypted-rows best practice. The YAML seeds an empty catalog once and stays a
  runtime fallback; keep it gitignored + treat it as a secret.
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
  ├─ char_catalog(id='global', data JSONB — catalog plaintext + credentials_enc)
  └─ ON DELETE CASCADE from user(id) everywhere

Object storage / content-addressed files (blobs only)
  └─ avatars/<sha256>.png, persona avatars  (BlobStore: fs now, S3 later)

Config seed (operator, read-only)
  └─ char-models.yaml (SEED for char_catalog — gitignored; keys DB-encrypted after seed)
```

## 6. Engineering conventions ("good industry project")

- **Repository layer per entity** (`db/secrets.ts`, `db/chats.ts`, …) — the only
  place that touches SQL; routes/services call repositories, never `fs`/raw SQL.
- **Parameterized queries only** (`$1,$2`) — never string-concatenate SQL.
- **Atomic read-modify-write** — doc mutations go through `mutateDoc` (doc-store)
  and chat-tree mutations through `withChatTx` (`chat-locks.ts`); both hold a
  transaction-scoped advisory lock keyed on (table/chat, key) so concurrent writers
  can't lose updates across instances. No in-process mutex remains. (doc-store:
  hardening Phase 1; chat tree: item #15 — see `storage-guarantees.md`.)
- **Validation at the boundary** — parse external/JSONB payloads with a schema
  (e.g. `zod`) before trusting them, so "parsing data" is explicit and safe.
  *(Hardening Phase 3 — not yet implemented; `readDoc` still casts.)*
- **Migrations** — the codebase currently uses lazy `CREATE TABLE IF NOT EXISTS`
  (analytics/vector/billing). Keep that for consistency *or* adopt a versioned
  migration tool (`node-pg-migrate` / kysely migrations — kysely is already a
  dep via Better Auth). Recommend a single `db/schema.ts` that ensures all tables
  once at startup, plus numbered migrations for changes.
- **At-rest encryption** for secrets stays (AES-256-GCM) — store ciphertext in the
  column; DB access control is defense-in-depth on top.
- **Keep blobs out of the DB** (§3).

## 7. Phased migration — COMPLETE

Each phase: repository + table + cutover + delete the old file path. All landed;
data-loss was accepted for the cutover (consistent with the earlier ST
decoupling), so no per-user file→row backfill was needed.

1. ✅ **Secrets** → `user_secret` (encrypted column; `secrets.ts` seam unchanged).
2. ✅ **Settings** → `user_settings`.
3. ✅ **Personas** → `user_personas` (persona avatar PNGs stay blob files).
4. ✅ **Lorebooks** → `user_lorebooks`.
5. ✅ **Character pointers + registries** → `character_pointer` / `character_card`,
   `user_archived_characters`, `user_archived_chats`, `user_deleted_chats`,
   `user_imported_characters`, `publish_map`.
6. ✅ **Chats + messages** → `chat` (row + messages JSONB) + `user_chat_active`.
7. ✅ **Admin settings + char-health + deletion tombstone** → `app_settings`,
   `char_health`, `deleted_account_audit`.
8. ⏸ **Avatars** — still content-addressed files (by design, §3). A `BlobStore`
   seam (fs now / S3 later) remains the optional next step; not required for the
   "no raw structured files" goal.

### Implementation notes (how it actually shipped)

- Most stores use a generic **doc-store** seam (`src/lib/db/doc-store.ts`):
  `(id TEXT PK, data JSONB, updated_at BIGINT)` with `readDoc` / `writeDoc` /
  `deleteDoc` and a `^[a-z_][a-z0-9_]*$` table-name guard. This kept each store's
  public API identical while swapping the backing file for a row. `user_secret`,
  `character_pointer`, `character_card`, and `chat` use purpose-built schemas
  (real columns + indexes) because they're queried/joined, not just fetched by key.
- Schema is created lazily via `CREATE TABLE IF NOT EXISTS` on first use, matching
  the existing analytics/billing/vector convention (§6).
- `src/lib/user-paths.ts` is now the per-user **blob** root only (persona avatars);
  its `userDataDir`/`USERS_ROOT_DIR` structured-data exports were removed.
- Tests became Postgres integration tests sharing `scripts/test-support.ts`
  (`ensureDatabaseUrl()` + `wipeUsers()`); see the `test:*` suites.
