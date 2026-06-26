# Storage normalization plan — JSONB doc-stores → relational tables

> Goal: move the stores that are *relational data wearing a JSON costume* off the
> generic `(id, data JSONB)` doc-store into proper tables with real relations.
> Keep the genuinely document-shaped ones (settings, char_health) as JSONB.
> See `DATA-STORAGE-BEST-PRACTICE.md` §2-3 for the principle.
>
> **Principle:** columns/rows when you filter, join, index, or count by the data;
> JSONB only when you read/write the whole document and never query inside it.
>
> **Invariant for every phase:** each store's PUBLIC API stays identical (same
> exported functions, same return shapes), so routes and callers never change —
> exactly how the file→Postgres migration kept blast radius tiny. Only the store's
> internals swap from doc-store to tables.

## Scope

| Store | Today | Target | Phase |
|---|---|---|---|
| archive / trash / trust registries | `{ ids: [] }` JSONB doc | junction tables `(user_id, item_id)` | **N1** |
| `publish_map` | `{ published: {} }` JSONB doc | table `(source_user_id, source_character_id, public_id)` | **N1** |
| personas | `{ activeId, defaultId, personas[] }` JSONB | `persona` + `persona_pref` | **N2** |
| lorebooks | `{ lorebooks[] }` (nested entries) JSONB | `lorebook` + `lorebook_entry` + `lorebook_character` | **N3** |
| chat | `chat.data` JSONB (messages[] + swipes) | `chat` + `chat_message` (swipes JSONB on row) | **N4 (optional)** |
| `user_settings`, `app_settings`, `char_health` | JSONB | **stays JSONB** (correct — sparse/whole-doc) | — |

Dev DB note: all target tables are currently **empty** (the file→PG cutover was
never backfilled). So backfill is near-free here; production may differ.

---

## Phase N1 — Registries + publish_map → junction tables (highest value)

The registries (`character-archive`, `chat-archive`, `chat-trash`,
`character-trust`) all go through one shared helper, `db/id-set-store.ts`. That's
the leverage: **reimplement the helper over a junction table and all four
registry files + their callers stay unchanged.**

**DDL** (one per registry; `publish_map` similar):
```sql
CREATE TABLE character_archive (
  user_id      TEXT   NOT NULL,
  item_id      TEXT   NOT NULL,
  added_at     BIGINT NOT NULL,
  PRIMARY KEY (user_id, item_id)
);
CREATE INDEX ON character_archive (item_id);   -- reverse lookup ("who archived X")
```

**Helper swap** (`id-set-store.ts`, same `readSet/has/add/remove` interface):
- `add` → `INSERT … ON CONFLICT DO NOTHING` (no read-modify-write)
- `remove` → `DELETE WHERE user_id=$1 AND item_id=$2`
- `has` → `SELECT 1 …`, `readSet` → `SELECT item_id WHERE user_id=$1`
- **Deletes the `mutateDoc`/advisory-lock path for these stores** — concurrent
  adds are independent idempotent inserts that can't race.

**publish_map** (`publish-map.ts`): swap its `mutateDoc` internals for table
ops; keep `readPublishMap/getPublishedId/setPublished/removePublished`.

**Backfill** (per table, idempotent):
```sql
INSERT INTO character_archive (user_id, item_id, added_at)
SELECT id, jsonb_array_elements_text(data->'archivedIds'), 0
FROM user_archived_characters
ON CONFLICT DO NOTHING;
```
(publish_map expands `data->'published'` via `jsonb_each_text`.) Then drop the
old doc tables.

**Tests:** `test:concurrency` must still pass (now proving INSERT-idempotency
instead of lock serialization); add a reverse-lookup assertion. Update
`test-support.ts` wipe list to the new table names.

**Effort:** ~half day. **Removes** code (advisory-lock paths for 4 stores).

---

## Phase N2 — personas → `persona` + `persona_pref`

**DDL:**
```sql
CREATE TABLE persona (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
  position INT NOT NULL DEFAULT 0, depth INT NOT NULL DEFAULT 2, role INT NOT NULL DEFAULT 0,
  lorebook TEXT NOT NULL DEFAULT '',
  lock_to_character BOOLEAN NOT NULL DEFAULT false, lock_to_chat BOOLEAN NOT NULL DEFAULT false,
  avatar_path TEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
);
CREATE INDEX ON persona (user_id);

CREATE TABLE persona_pref (
  user_id    TEXT PRIMARY KEY,
  active_id  TEXT REFERENCES persona(id) ON DELETE SET NULL,
  default_id TEXT REFERENCES persona(id) ON DELETE SET NULL
);
```
`ON DELETE SET NULL` replaces the hand-written "active persona deleted → clear
it" logic in `deletePersona`.

**`personas.ts`:** rewrite internals; keep all 10 exported functions. Mutations
become single-row INSERT/UPDATE/DELETE (no whole-array RMW → the persona
`mutateStore` goes away; `setActive/setDefault` are one-column upserts on
`persona_pref`). Avatar blob functions (`saveAvatar/readAvatar`) unchanged.

**Backfill:** expand `data->'personas'` array into `persona` rows;
`data->>'activeId'`/`'defaultId'` into `persona_pref`.

**Tests:** keep the concurrency create test (N parallel creates = N inserts).
**Effort:** ~half–1 day.

---

## Phase N3 — lorebooks → `lorebook` + `lorebook_entry` + `lorebook_character`

**DDL:**
```sql
CREATE TABLE lorebook ( id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  globally_enabled BOOLEAN NOT NULL DEFAULT false,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL );
CREATE INDEX ON lorebook (user_id);

CREATE TABLE lorebook_entry ( id TEXT PRIMARY KEY,
  lorebook_id TEXT NOT NULL REFERENCES lorebook(id) ON DELETE CASCADE,
  keys TEXT[] NOT NULL DEFAULT '{}', secondary_keys TEXT[] NOT NULL DEFAULT '{}',
  content TEXT NOT NULL DEFAULT '', priority INT, position INT, depth INT,
  scan_depth INT, probability INT, use_probability BOOLEAN, constant BOOLEAN,
  selective_logic INT, enabled BOOLEAN, case_insensitive BOOLEAN, match_whole_word BOOLEAN,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL );
CREATE INDEX ON lorebook_entry (lorebook_id);

CREATE TABLE lorebook_character (
  lorebook_id TEXT NOT NULL REFERENCES lorebook(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL, PRIMARY KEY (lorebook_id, character_id) );
```
`keys`/`secondaryKeys` as `TEXT[]` (good enough; not worth a 4th table).
`characterIds[]` → the junction. `deleteLorebook` becomes one DELETE (cascade
clears entries + links).

**`lorebooks.ts`:** rewrite internals; keep all exports. `selectEntries` (pure)
and `lorebookByRef`/`lorebooksForCharacter` (now JOIN queries) unchanged in
signature. Whole-book reads do a 2-query load (book + its entries).

**Backfill:** expand the nested JSONB (`lorebooks[] → lorebook`, each
`.entries[] → lorebook_entry`, each `.characterIds[] → lorebook_character`).

**Effort:** ~1 day. Nested backfill is the fiddly part.

---

## Phase N4 — chat → `chat` + `chat_message` — ✅ DONE (2026-06-23)

**Shipped.** Messages moved from `chat.data` JSONB to `chat_message` rows
(seq-ordered, swipes JSONB on the row, FK ON DELETE CASCADE, UNIQUE(chat_id,seq)).
The win was keeping the surface tiny: nearly every mutation funnels through
`readChatById → mutate → persistChat`, so only those two functions changed —
`persistChat` writes metadata to `chat.data` (messages stripped) + syncs message
rows in one transaction; `readChatById`/`listChatRows` reassemble. The ~10
message-mutating functions (append/edit/swipe/truncate/hidden/clear/…) are
untouched. Metadata-only writes (summary, watermark, rename, author's note) pass
`syncMessages:false` to skip the message rewrite.

**Targeted row ops (the efficient version — landed).** Initially every mutation
went through a whole-session `persistChat` (replace-all), kept only to make the
N4 change small. That's now fixed: each mutation writes only the row(s) it
touches, atomically with a metadata bump (`commitMessageChange` + `withTransaction`):
- `appendMessage` → one `INSERT` (no rewrite of prior turns) — so extending an
  N-message chat is O(1)/turn, not O(N). The whole conversation is O(N), not O(N²).
- `editMessage`/`setMessageHidden`/`addSwipe`/`selectSwipe`/`setSwipes` → one
  `UPDATE … WHERE id`.
- `truncateMessages` → `DELETE … WHERE seq >= n`; `clearChat` → `DELETE … WHERE chat_id`.
- Whole-session `persistChat`/`replaceMessages` is kept only for new-chat seeding.

`test:chat-store` (16 checks) covers append/edit/swipes/hidden/truncate/ordering/
cascade/ownership AND proves append doesn't rewrite untouched rows (asserts the
seeded message's Postgres `ctid` is unchanged after an append). `test:chat-export`
seeds message rows; e2e smoke exercises the full chat path via real routes.

### (original notes)

Lower ROI: chats are loaded whole to compose a prompt, so JSONB already fits the
access pattern. Normalize only if you want SQL *inside* messages (search,
per-message analytics). The wrinkle: messages carry **swipes** (alternate
generations) — keep those as JSONB on the `chat_message` row (a hybrid) rather
than a third `message_swipe` table.

```sql
CREATE TABLE chat_message ( id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chat(id) ON DELETE CASCADE,
  seq INT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, at BIGINT NOT NULL,
  hidden BOOLEAN NOT NULL DEFAULT false, swipes JSONB, swipe_id INT,
  UNIQUE (chat_id, seq) );
```
This is the keystone (`chats.ts`, ~1000 lines) and the riskiest. Recommend
**defer** unless a concrete need for in-message SQL appears.

---

## Cross-cutting

- **Public APIs frozen.** No route/component changes in any phase.
- **Migration vehicle:** one-off idempotent backfill scripts (`scripts/normalize-*.ts`),
  not a migration framework — this is a one-time structural change. (If you'd
  rather, the deferred homegrown runner from the hardening plan could host them.)
- **Per-phase gate:** `tsc` + lint + full unit suite + `test:concurrency` +
  `test:e2e:smoke` all green before the next phase. Each phase is its own commit.
- **Verification of backfill:** assert old-doc count == new-row count before
  dropping the old table.
- **Order:** N1 → N2 → N3 → N4. All shipped.

## Outcome (2026-06-23) — COMPLETE

All four phases done; full scope including the chat keystone. Data-loss cutover
(old doc tables dropped, new tables created lazily under new names).

- **N1** ✅ registries + publish_map → junction tables; advisory-lock paths removed.
- **N2** ✅ personas → persona + persona_pref (FK SET NULL for active/default).
- **N3** ✅ lorebooks → lorebook + lorebook_entry + lorebook_character (cascade).
- **N4** ✅ chat → chat + chat_message (seq-ordered, swipes JSONB, cascade).
- **Stayed JSONB by design:** user_settings, app_settings, char_health.

Every store kept its public API, so no routes/components changed. New
integration tests: test:lorebook-store (14), test:chat-store (15); test:concurrency
+ test:chat-export updated; e2e smoke green. The only relational data still in a
JSONB blob is gone — what remains as JSONB is genuinely document-shaped.

## N5 (2026-06-23) — second normalization pass on the remaining JSONB

After review, the remaining JSONB columns were re-examined honestly: most *can*
be normalized. Did the ones where the result is a clean relational table:

- **N5a** ✅ `user_chat_active` doc → `chat_active(user_id, character_id, chat_id)`
  junction (the last doc-store map).
- **N5b** ✅ `chat.data` JSONB → real columns (title, summary, summarised_through,
  vector_indexed_through, authors_note). The `chat` table is now fully columnar.
- **N5c** ✅ `chat_message.swipes` JSONB → `message_swipe(message_id, idx, content)`
  child table (FK CASCADE).

**Deliberately left JSONB — normalizing would be *worse*, not impossible:**
- `analytics_event.props`, `wallet_ledger.meta` — keys vary per row; the only
  relational form is EAV (anti-pattern).
- `character_card.card` — external V2/V3 interchange format; needs lossless
  round-trip of unknown fields.
- `user_settings.data`, `app_settings.data` — one document read/written
  atomically; heterogeneous config bag.
- `character_pointer.tags_override` — `null` ("use card tags") vs `[]` ("override
  to none") is meaningful; a junction can't represent both without an extra flag
  column, which is messier than the nullable array.

JSONB columns went 9 → 6. Every survivor is schemaless, external, or a
whole-document unit — the correct, idiomatic use of JSONB.

## Decisions (locked 2026-06-23)
- **Existing data:** **data-loss cutover** — drop old doc tables, start fresh on
  the new schema. No backfill.
- **Scope:** **full, through N4** — including the chat normalization.
- **Vehicle:** none needed. New normalized tables are created lazily
  (`CREATE TABLE IF NOT EXISTS`) under **new names**; the old doc tables are
  dropped. No backfill scripts, no migration runner.

New table names (avoid schema collision with the dropped doc tables):
`character_archive`, `chat_archive`, `chat_deleted`, `character_imported`,
`published_character`, `persona` + `persona_pref`, `lorebook` + `lorebook_entry`
+ `lorebook_character`, `chat_message`.
