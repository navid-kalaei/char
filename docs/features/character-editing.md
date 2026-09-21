# Character Editing & Revisions — v1

> **Status:** Shipped — current truth (as of 2026-07). This is the standing
> feature doc for character editing; v1 is merged and live.

What shipped for **user-editable characters**. The design-of-record is
[`docs/roadmap/character-editing-and-revisions.md`](../roadmap/character-editing-and-revisions.md);
this file records what was actually built.

**Scope:** v1 = simple edit + automatic, quiet history with revert. Public characters are
read-only (edit = "make a copy to edit"). Named/titled "revisions" are **Phase 2** and were
not built.

**Verification:** `tsc`, `eslint`, and `drizzle-kit check` clean; the lineage
migration + edit suites (`test:lineage-migration`, `test:character-edit`) are green
from an empty DB, including forward + rollback migration round-trips, and run in
CI's database job.

---

## 1. The core idea

A character's identity used to **be** its content hash (`cardId`). Cards are immutable and
content-addressed, the store dedups identical cards, and ownership was a per-user
`character_pointer`. A naïve edit (new `cardId` + new pointer) would make the user see **two
characters**.

v1 introduces a **lineage** as the stable identity of "this character," surviving edits:

- **`lineageId` = identity** — what the library lists, what routes use, what a chat belongs
  to, what publish/Discover map to.
- **`cardId` = snapshot bytes** — the immutable card a chat composes against, the avatar, the
  pinned snapshot.

**The dedup trap (honored):** the store dedups, so `cardId → lineageId` is **not** a function
— a lineage is never derived from a card; `lineageId` is carried explicitly everywhere.
Resolution is one-directional: `lineageId → currentCardId`.

Each **save is a new immutable snapshot**; the lineage's `currentCardId` moves and a history
row is appended. Nothing is ever deleted, so "recover an earlier state" (revert) is nearly
free — the Google-Docs model, without named-checkpoint machinery.

---

## 2. Data model

New tables in `src/db/schema/character.ts`:

- **`character_lineage`** — `id` (lineageId, surrogate), `userId`, `currentCardId`, `source`
  (`created` | `imported` | `public`), `tagsOverride`, `addedAt`. Per-user: a public
  character and a user's clone are *different* lineages.
- **`character_lineage_history`** — append-only `(lineageId, cardId, seq, at)`, **PK
  `(lineageId, seq)`** — *not* `(lineageId, cardId)`, because revert re-points to an existing
  `cardId` and appends a **new** row (a cardId can recur in the chain).

New column:

- **`chat.lineage_id`** — the character identity a chat belongs to (groups its chats, drives
  "use latest"). The existing **`chat.characterId` is unchanged in meaning**: the immutable
  **pinned snapshot** the chat composes against.

`character_pointer` is **kept** as the per-snapshot entitlement layer (not removed in v1).
Edit/revert/clone add a pointer for the new `cardId` and keep the old ones, so a chat pinned
to an older snapshot can still load it.

---

## 3. Migrations

Followed the project's Drizzle workflow (`docs/operations/db-migrations.md`).

- **`0004_shocking_wrecker.sql`** (drizzle-kit generated): create the two lineage tables +
  `ALTER TABLE chat ADD COLUMN lineage_id`. Ships its `migrations/down/` inverse.
- **`0005_lineage_backfill.sql`** (hand-authored, idempotent DML; `--custom` migration): per
  existing pointer, insert one lineage + one seq-0 history row using the **deterministic** id
  `md5(user_id || ':' || card_id)`; re-key the identity-bearing side tables cardId →
  lineageId; set `chat.lineage_id` best-effort (NULL when the owner no longer has the
  character). Ships its `down/` inverse.

**Side tables re-keyed to lineageId on migrate** (their physical column names are kept — no
rename, to avoid drizzle-kit's interactive rename prompt; comments document the semantic):

| Table | Column (now holds a lineageId) |
|---|---|
| `chat_active` | `character_id` |
| `character_archive` | `item_id` |
| `character_imported` | `item_id` |
| `lorebook_character` | `character_id` |
| `published_character` | `source_character_id` |

> This re-key is **required**, not optional: if these stayed cardId-keyed while the identity
> seam flipped to lineageId, existing lorebook attachments would break, archived characters
> would un-archive, and imported characters would silently **launder** (a security
> regression) the moment the migration ran.

`published_character.public_id` deliberately **stayed a cardId** at this point, resolved to
the library account's lineage at runtime via the (since-removed) env-pinned
`PUBLIC_LIBRARY_USER_ID` — superseded by the self-contained catalog of migration `0019`
(see `publish-to-discover.md`).

The deterministic id makes the whole backfill self-consistent and idempotent (re-keys only
match rows still holding a cardId; inserts use `ON CONFLICT DO NOTHING`). Verified forward and
via a rollback round-trip on a throwaway scratch DB.

---

## 4. The identity-seam cutover

`Character.id` flipped from `cardId` → **`lineageId`**; added `Character.cardId` (resolved
snapshot, used for `avatarPath` + compose) and `Character.source`. Key pieces:

- **`src/lib/characters/character-store.ts`** — lineage ops: `createLineage`, `getLineage`,
  `listLineages`, `setLineageCurrent` (+ history append), `appendLineageHistory`,
  `listLineageHistory`, `lineageOwnsCard`, `findLineagesByCurrentCard`, `setLineageTags`,
  `deleteLineage`. Pointer ops retained.
- **`src/lib/characters/characters.ts`** — `listCharacters`/`getCharacter` resolve via lineage →
  current snapshot; `getCharacter` is **tolerant of legacy cardId values** (compat shim);
  `getCharacterSnapshot(userId, lineageId, cardId)` loads a chat's pinned snapshot;
  `updateCharacterCard` (edit), `revertCharacter`, `listCharacterHistory`,
  `characterToCardInput` (lossless edit pre-population), `Character.talkativeness`.
- **`src/lib/chat/chats.ts`** — chat grouping re-keyed to `lineageId` (active pointer, resume,
  list, activity, delete, `getActiveChatMap`); `ChatSession` carries `lineageId` + the pinned
  `characterId`; new chats pin to the current snapshot; `setChatToCurrentSnapshot` powers
  "use latest".
- **`src/lib/chat/prepare-chat-turn.ts` + `src/app/api/chats/[id]/messages/route.ts`** — resolve the chat first,
  **compose against its pinned snapshot**, log usage under the snapshot `cardId`, and key
  trust (`isImported`) by `lineageId`.
- **`src/lib/characters/public-library.ts` + `publish-map.ts` + `import.ts`** — publish creates/reuses a
  library-account lineage over the current snapshot (republish moves it → one Discover
  entry); `clonePublicCharacter` mints a **new per-user lineage** over the shared snapshot
  (idempotent for an un-edited copy); import mints an imported lineage and marks trust by
  lineageId.

### Chat pinning + "use latest"

Editing never disturbs a running chat — it stays on `chat.characterId` (its pinned snapshot).
The passive **"use latest" chip** is state-derived: shown only when `chat.characterId !==
lineage.currentCardId`, dismissable, and re-pins to the current snapshot when tapped.

---

## 5. API endpoints

- `PUT /api/characters/[id]` — edit (multipart `payload` + optional `avatar` + `baseCardId`;
  unchanged avatar reuses its blob). Optimistic concurrency: stale `baseCardId` → **409**
  (`CharacterEditConflict`). An `avatar` on a lineage with the creator's own LIVE
  publication → **422 `avatar_locked`** (checked before validation, nothing written): a
  public character's portrait is generated on Char (§10.2), so an upload could only
  surface as a refusal at the next republish. The editor hides the upload control for
  the same case and offers **Generate or pick…** (the shared `AvatarGenerationModal`)
  for every character; applying one is the §10.3 crossover (`POST /api/images/[id]/avatar`),
  whose response now carries the new `cardId` so the form advances its concurrency base
  instead of 409ing its next save.
- `GET /api/characters/[id]/history` — the snapshot history (newest-first).
- `POST /api/characters/[id]/history` — `{ cardId }` revert.
- `POST /api/characters/[id]/clone` — "make a copy to edit" (fork a public character →
  returns the new private lineageId).
- `use_latest` action on `POST /api/chats/[id]` — re-pin a chat to the current snapshot.

(`[id]` is a lineageId throughout; routes are tolerant of legacy cardId values.)

---

## 6. UI

- **`src/app/(app)/characters/character-form.tsx`** refactored into a shared shell with thin
  `CharacterForm` (create) and `EditCharacterForm` (edit) variants — composition over a
  boolean `mode`. The edit form is pre-populated, shows an "applies to new chats" / clone
  banner, a quiet collapsible **History · revert** list, and an unsaved-changes guard.
- **`src/app/(app)/characters/[id]/page.tsx`** — owner-only edit page (`?copied=1` shows
  the clone messaging).
- **Entry points:** "Edit" in the library card menu (`character-actions.tsx`) and the in-chat
  ⋯ menu (`chat-menu.tsx`).
- **"Use latest" chip** in the chat header (`chat-panel.tsx`), wired from `chat-room.tsx`.
- **"Make a copy to edit"** in the Discover peek dialog (`discover/character-peek.tsx`) for
  public characters.

---

## 7. Decisions (§11 of the spec — all adopted)

1. **Existing chats on edit** → passive, state-derived "use latest" chip (no per-edit
   prompts).
2. **Imported-card edits** → never launder; trust keyed by lineageId stays sticky-untrusted
   across edits (free, since the lineageId doesn't change).
3. **Republish** → publishes the current snapshot.
4. **Concurrent edit** → reject a save whose base `cardId` ≠ current (409 conflict prompt).

**Deliberate v1 limit:** `usage_event.character_id` stays a `cardId` (snapshot-grained);
re-keying the high-volume usage table + admin-analytics was out of scope.

---

## 8. Tests

- **`npm run test:lineage-migration`** — spins up its own scratch DB, bootstraps the full
  schema, inserts legacy cardId-keyed data, runs the backfill, and asserts the lineage layer +
  side-table re-keys + chat pinning are correct **and idempotent** (16 assertions). Skips
  cleanly where the role lacks CREATEDB.
- **`npm run test:character-edit`** — the edit lifecycle: edit → snapshot + history,
  identical-content no-op, unchanged-avatar blob reuse, stale-base 409, chat stays pinned +
  "use latest", revert (linear/append-only), sticky-untrusted across edits, clone-to-edit
  leaving the public original untouched (19 assertions).
- Updated existing suites for the new model: `characters-native`, `chat-store`,
  `public-library-native`, plus `wipeUsers` for the new tables.
- All wired into CI's database job (`.github/workflows/ci.yml`).

---

## 9. Post-cutover fixes (consumer joins)

The `Character.id` cardId→lineageId flip broke several runtime joins that `tsc` can't catch;
all fixed in `fix(discover): join by lineage/cardId correctly…`:

- **Discover** (`(public)/page.tsx`): owned-vs-public dedupe compared the viewer's lineageIds
  to the public library's lineageIds (never equal, §3.1) → everything showed unsaved; the
  usage-derived rankings (popularity / trending / engaging / segments, all keyed by `cardId`)
  were indexed by lineageId → empty shelves. Fixed: dedupe by cardId, resolve links via the
  viewer's own clone lineage, key the rankings by `character.cardId`.
- **Library + Chats** pages joined chats→characters by `chat.characterId` (the pinned cardId)
  against `character.id` (lineageId) → wrong counts, no active badge, broken nav. Fixed: join
  by `chat.lineageId`.

**The join rule going forward:** *cardId-keyed* = usage/popularity/trending/segments + avatars;
*lineageId-keyed* = resume/active/activity maps + chat grouping. Discover dedupes public-vs-own
by cardId, never by lineageId.

---

## 10. Commit sequence

| # | Commit |
|---|---|
| 1 | `feat(db): character_lineage + history tables, chat.lineage_id` |
| 2 | `feat(db): idempotent lineage backfill + side-table re-key` |
| 3 | `feat(characters): lineage store ops + Character.id=lineageId seam` |
| 4 | `refactor(chats): group chats by lineageId; pin compose to snapshot` |
| 5 | `feat(library): operate publish/clone/import by lineage` |
| 6 | `feat(characters): edit / revert / clone-to-edit endpoints` |
| 7 | `feat(ui): edit form, entry points, History·revert, use-latest chip` |
| 8 | `test(ci): run lineage edit + migration suites in CI` |
| 9 | `docs: track character editing & revisions spec (v1 built)` |
| 10 | `fix(discover): join by lineage/cardId correctly after the identity seam flip` |
| 11 | `fix(chat-export): resolve names by chat lineage, not the pinned cardId` (review #1) |
| 12 | `fix(chats): guard "use latest" re-pin by lineage ownership` (review #2) |
| 13 | `fix(characters): serialize edit/revert + map seq race to 409` (review #3) |
| 14 | `fix(chat): key lorebooks/chat checks by resolved lineageId, not raw id` (review #4) |
| 15 | `fix(characters): harden dedup-trap edges` (review #7, #8) |
| 16 | `docs(characters): clarify dedup-trap call sites + down/0005 wording` (review #5, #6, #9) |
| 17 | `docs(chats): clarify the null-lineage resume/activity skip` (review #10) |

---

## 11. Code-review pass (2026-06-26)

The post-build review ([`character-editing-code-review.md`](../archive/feature-plans/character-editing-code-review.md))
ran at high effort and found no happy-path data-corruption bugs. All ten findings are now
resolved on `feat/character-editing` (commits 11–17 above): #1–#4, #7, #8 fixed with
regression tests where constructible; #5, #9, #10 documented/clarified; #6 deferred with a
`TODO(review #6)` in code. `tsc` / `eslint` clean; `character-edit` (24) / `chat-store` (17) /
`public-library-native` (13) / `lineage-migration` (16) all green on a scratch DB.

---

## 12. Follow-ups / deferred

- **~~Review #6~~ (RESOLVED by the §10 A2 route split):** `unpublishCharacter` used
  to 404 when the library lineage's current snapshot had moved off the recorded
  `publicCard`. Unpublish is now addressed by the CATALOG public id
  (`archivePublishedByPublicId`), so the source lineage's snapshot is irrelevant —
  which is what "needs a lookup by a historical snapshot" was asking for. The
  lineage-scoped function is deleted.
- **Character deletion is a hard delete** (out of editing scope): `deleteCharacterCard` →
  `deleteChatsForCharacter` / `deleteLineage` remove chats + lineage + history outright. The
  owner's intended model is a **soft delete that propagates to revisions + chat sessions**.
- **Phase 2 (deferred):** named/titled revisions, restore semantics, a revisions panel,
  publish-a-chosen-revision (spec §10).
