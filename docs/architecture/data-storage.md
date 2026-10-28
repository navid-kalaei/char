# Data storage — current state, best practice, and migration plan

> Goal: stop storing application data as loose JSON files and move to a proper,
> industry-standard storage layer. This doc states the target architecture, the
> reasoning, and the phased migration.
>
> **STATUS — DONE (2026-06-23).** Every structured store below has been migrated
> to Postgres. **Avatar blobs also moved into Postgres `bytea` (2026-07-08,
> fragility audit #16 — §3).** The only thing left on disk is one operator config
> file (`char-models.yaml`, §4) plus pre-cutover avatar files kept only as a
> rollout read-fallback until backfilled. See the Status column and §7.
>
> **Follow-up — normalized (2026-06-23):** the stores that were relational data
> in a JSONB doc were moved to proper relational tables — registries, publish
> map, personas, lorebooks, the active-chat pointer, chat metadata (now real
> columns), chat messages, and message swipes. JSONB columns went 9 → 6; the
> survivors are only the genuinely schemaless / external / whole-document ones:
> `analytics_event.props`, `wallet_ledger.meta`, `character_card.card`,
> `character_pointer.tags_override` (null-vs-empty semantics), `user_settings`,
> `app_settings`. See [`../archive/data-migrations/storage-normalization.md`](../archive/data-migrations/storage-normalization.md).
>
> **Follow-up — validated (2026-06-23):** every remaining JSONB column now has a
> zod schema (types derive from it via `z.infer`). The repository seam validates
> — throw on write / fail-safe on read / lenient for telemetry — and a coarse
> Postgres CHECK constraint backstops each column. So JSONB here is typed,
> validated, and consistent, not opaque. See [`./zod-validation.md`](./zod-validation.md).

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
| Managed catalog + keys | `data/char-models.yaml` (now **seed-only**) | operator config, **secret-bearing** | ✅ `char_catalog` (singleton doc; keys **encrypted at rest**). Item #17 — Postgres is the source of truth so admin edits propagate to every replica; the YAML seeds an empty catalog once + is a runtime fallback. Since 2026-10-12 every `deploy.sh` run force-re-imports the env's encrypted YAML, so git wins over admin edits; dev uses `npm run catalog:local`. |
| **Avatar images** | was `char-store/avatars/<sha256>.png`, `persona-avatars/<id>.png` | **binary blobs** | ✅ character avatars: blob store (R2 / `data/blobs`, `<hash>.avatar`, deduped by hash — 2026-10); persona avatars: Postgres `bytea` `persona.avatar_blob` (item #16). See §3. |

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

## 3. Avatar blobs — now in Postgres `bytea` (was: on-disk files)

> **Character avatars moved again, 2026-10: into the blob store (R2 /
> `data/blobs`) as `<hash>.avatar`; the `character_avatar` table is dropped.**
> Beside each master, `putAvatar` writes three best-effort WebP derivatives
> (`<hash>.avatar160`, `.avatar400`, `.avatar1200`, served via `?s=` with a master
> fallback — `docs/roadmap/engineering/image-derivatives-webp-2026-10-18.md`).
> Persona avatars are still `bytea` as described below. See
> `docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md`.

> **DECISION REVERSED 2026-07-08 (fragility audit #16).** Avatars are now stored in
> Postgres `bytea`, not on local disk. The multi-replica correctness win outweighed
> the `pg_dump`-size cost for our small avatars. What follows records both the
> original reasoning and why it was overridden.

**Original reasoning (still true in the general case):** large binary blobs should
generally **not** live in Postgres `BYTEA` — it bloats every `pg_dump`, evicts useful
pages from the buffer cache, and gives up HTTP range/streaming + CDN edge-caching.
The industry pattern is **object storage** (S3 / MinIO / R2) for the bytes with the
**DB holding the key + metadata**; content-addressed files on a mounted volume are a
simpler single-host equivalent.

**Why we overrode it here:** on-disk blobs are invisible to a second replica — an
upload lands on replica A's disk and a `GET` load-balanced to replica B `fs.readFile`s
a missing path → **404 / broken image** (the last multi-replica data-loss coupling).
There is no object store today, and Char's avatars are small (a few hundred KB, ≤10 MB
capped), so `bytea` is the pragmatic fix: the bytes become cross-replica for free, fold
into the existing `pg_dump` backup (simplifying it — no separate blob archive), and add
no new env var or external service. If avatars ever grow large or need CDN edge-caching,
migrate to object storage behind a `BlobStore` seam — the store functions
(`character-store.putAvatar/getAvatar`, `personas.saveAvatar/readAvatar`) are the single
swap point.

**Shape:**
- **Character avatars** — content-addressed + **deduped**: a hash-keyed
  `character_avatar(hash PK, bytes bytea, created_at)` table so distinct cards still
  share one blob. Not per-user (shared content, served publicly for Discover); the
  content hash prevents cross-user corruption (same bytes → same hash → idempotent
  no-op write).
- **Persona avatars** — bytes on the user-scoped `persona.avatar_blob` column (natural
  `WHERE id = ? AND user_id = ?` per-user isolation).
- **Rollout:** reads fall back to the on-disk file until the row exists, and an
  idempotent one-shot (`npm run avatars:backfill`, also best-effort at boot) copies
  pre-cutover disk blobs into PG — so no GET 404s mid-deploy and no downtime. Serving
  routes/URLs and the `image/png` content-type are unchanged. Migration `0014`.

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
  ├─ user_achievement(user_id, key, unlocked_at, seen_at)          (0103; docs/features/celebrations.md)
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

Blob store (R2 in prod, `data/blobs/` in dev — `src/lib/images/blobs.ts`; every key is sha256 of the bytes DELIVERED + a suffix —
            the stored WebP for anything since 2026-10-27, the original PNG for objects re-encoded in place that day; never recomputed from stored bytes)
  ├─ generated image  <hash>            WebP q95 master (identity; downloads, OG, the avatar crossover) — `encodeMaster`, `MASTER_CONTENT_TYPE`
  │                   <hash>.tile       400 px WebP   — `/img/<hash>?tile=1`  (grids, strips)
  │                   <hash>.view       1200 px WebP  — `/img/<hash>?view=1`  (open views)   ← ONE lifecycle: `imageObjectKeys`
  ├─ character avatar <hash>.avatar     WebP master, a COPY keyed by SOURCE hash (= character_card.avatar_hash; 2026-10) — `putAvatar(bytes, key)`
  │                   <hash>.avatar160  WebP — `/api/avatars|public-avatars/<cardId>?s=160` (peek boxes)
  │                   <hash>.avatar400  WebP — `…?s=400` (card / tile boxes)
  │                   <hash>.avatar1200 WebP — `…?s=1200` (spotlight, /c/ hero, chat art headers) ← never deleted by lib/images
  └─ persona.avatar_blob bytea                            (per-user, on the persona row; item #16)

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
- **Blobs:** character avatars live in the blob store (R2 / `data/blobs`,
  `<hash>.avatar` + the `.avatar160` / `.avatar400` / `.avatar1200` WebP derivatives — 2026-10,
  §3; generated images are `<hash>` + `.tile` + `.view` — the object kinds per
  hash are drawn in §5); persona avatars stay in Postgres `bytea` for
  cross-replica correctness (item #16). The `bytea` choice is a deliberate exception
  to the general "keep large blobs out of the DB" guidance — justified only while
  the blobs are small (persona avatars are bytes), and there is no
  object store; revisit if they ever grow or need CDN edge-caching.

## 7. Phased migration — COMPLETE

Each phase: repository + table + cutover + delete the old file path. All landed;
data-loss was accepted for the cutover (consistent with the earlier ST
decoupling), so no per-user file→row backfill was needed.

1. ✅ **Secrets** → `user_secret` (encrypted column; `secrets.ts` seam unchanged).
2. ✅ **Settings** → `user_settings`.
3. ✅ **Personas** → `user_personas` (persona avatar bytes later moved to
   `persona.avatar_blob` bytea — see item 8 / §3).
4. ✅ **Lorebooks** → `user_lorebooks`.
5. ✅ **Character pointers + registries** → `character_pointer` / `character_card`,
   `user_archived_characters`, `user_archived_chats`, `user_deleted_chats`,
   `user_imported_characters`, `publish_map`.
6. ✅ **Chats + messages** → `chat` (row + messages JSONB) + `user_chat_active`.
7. ✅ **Admin settings + char-health + deletion tombstone** → `app_settings`,
   `char_health`, `deleted_account_audit`.
8. ✅ **Avatars** → Postgres `bytea` (2026-07-08, fragility audit #16 — §3;
   character avatars moved on to the blob store 2026-10 and `character_avatar`
   was dropped by migration 0106 — see the §3 note). A
   hash-keyed `character_avatar` (deduped, shared) + `persona.avatar_blob`
   (per-user). Migration `0014`; idempotent disk→PG backfill
   (`npm run avatars:backfill`) + read-fallback for a zero-downtime rollout. The
   `BlobStore`/S3 seam remains the future option if avatars ever grow. They did:
   character avatars moved to the blob store in 2026-10 (migration `0106`
   dropped `character_avatar`; persona avatars stay here).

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

## 8. Creator cast members — workflow identity vs. character storage (2026-08-19)

`creator_cast_member` (0058) is the creator's workflow row for one character
being built: own `id` + `short_id` (the URL's `[memberRef]`), FK'd to its
`creator_idea` and — as pure STORAGE — to the `character_lineage` the pipeline
writes into (card snapshots, lorebook rows and portraits all live on the
lineage from the first write; the member holds only workflow state: sections,
charge, look, blueprint, lease columns).

**Birth-at-ready** is a visibility rule, not a second store: a lineage is
UNBORN while a draft member references it, and the ONE predicate
(`unbornLineageIds` / `unbornSheetRefs`, creator-store.ts) gates
`listCharacters`, the chat pages (redirect to the sheet) and the publish core.
A lineage with no member row is born by construction — blank-editor and
imported characters are visible immediately. This keeps one card store and one
`generated_image` subject model while making a half-written character
unaddressable product-wide.

**Origin idea on the character's own surfaces (2026-09-26).** The same member
row is also the character's provenance: `originIdeasByLineage` /
`originIdeaForLineage` (creator-store.ts) join member → idea, scoped by userId
on BOTH tables, and hand a surface `{ ideaRef, text }`. The library peek
dialog, the chat character sheet and the editor header show it under an
"Original idea" heading through ONE component
(`components/creator/origin-idea.tsx`), whose doors are the idea page (the
priced "more suggestions" picker) and Spark (edit the sentence). Owner-only by
construction — public surfaces (`/c/[id]`, Discover) do NOT carry it: the
sentence is private and `published_character` outlives its publisher, so
exposing it is a deliberate copy at publish time, not a join — and since the
same day it IS copied: `published_character.origin_idea_text` (0092), see
community.md §10.5.
