# Character Editing — code review findings

Review of the character-editing diff (`git diff 7c906196b^..HEAD`) on
`feat/character-editing`, run at high effort (recall-biased). Companion to
[`character-editing.md`](../../features/character-editing.md).

**Overall: solid and mergeable after addressing the top few.** The diff honors the §3.1
data model and the dedup trap, separates concerns cleanly (shared form shell + variants;
store / lib / route layers), is well-commented, and is backed by real tests (130 assertions
incl. a migration round-trip) with `tsc` / `eslint` / `drizzle-kit check` all clean. The
findings are mostly **edge cases and consistency gaps from the large `cardId → lineageId`
identity flip** — no happy-path data-corruption bugs. Two are genuine bugs worth fixing
before merge; one is a robustness gap.

**Recommendation:** fix #1, #2, #3 before landing. #4–#8 are low-severity edge cases (fix now
or file as follow-ups). #9–#10 are nits.

---

## Resolution (2026-06-26)

Worked through on `feat/character-editing` in seven commits; `tsc` / `eslint` clean and all
DB suites green on a throwaway scratch DB (`character-edit` 24, `chat-store` 17,
`public-library-native` 13, `lineage-migration` 16). Each finding's status is marked inline
below.

| # | Status | Commit |
|---|---|---|
| 1 | ✅ Fixed (+ test) | `fix(chat-export): resolve names by chat lineage…` |
| 2 | ✅ Fixed (+ test) | `fix(chats): guard "use latest" re-pin by lineage ownership` |
| 3 | ✅ Fixed (+ test) | `fix(characters): serialize edit/revert + map seq race to 409` |
| 4 | ✅ Fixed | `fix(chat): key lorebooks/chat checks by resolved lineageId…` |
| 5 | ✅ Documented (no behavior change) | `docs(characters): clarify dedup-trap call sites…` |
| 6 | ⏳ Deferred — `TODO(review #6)` left in code | (see below) |
| 7 | ✅ Fixed | `fix(characters): harden dedup-trap edges (review #7, #8)` |
| 8 | ✅ Fixed | `fix(characters): harden dedup-trap edges (review #7, #8)` |
| 9 | ✅ Fixed | `docs(characters): … + down/0005 wording` |
| 10 | ✅ Confirmed as-designed (comment only) | `docs(chats): clarify the null-lineage resume/activity skip` |

New regression tests added to `scripts/character-edit-tests.ts`: export name after
edit+revert (#1), `use_latest` cross-character rejection (#2), concurrent-edit → exactly one
wins + loser is a 409 not a raw error + single consistent history append (#3).

---

## Findings (ranked, most severe first)

### 1. `chat-export` resolves names with the pinned cardId (bug)
- **✅ Fixed:** `characterName` now resolves by `chat.lineageId` → `getCharacterSnapshot(user,
  lineageId, chat.characterId)` (the exact pinned name), cached per `(lineageId, cardId)`;
  null-lineage chats fall back to the tolerant cardId shim. Covered by the export-after-
  edit+revert test.
- **File:** `src/lib/chat-export.ts:223,238`
- **Issue:** `characterName(chat.characterId)` → `getCharacter(targetUser.id, chat.characterId)`
  passes the pinned **cardId** to a now **lineage**-keyed function.
- **Failure scenario:** Owner edits/reverts a character (the chat stays pinned to the old
  snapshot). The chat's `characterId` is a *historical* cardId, not any lineage's
  `currentCardId`, so the compat shim (`findLineagesByCurrentCard`) returns null and
  `getCharacter` returns null → every exported chat for an edited character shows
  `characterName: null`. Pre-flip this always resolved (chat.characterId was the live card).
- **Fix:** resolve by `chat.lineageId` (use `getCharacterSnapshot(user, chat.lineageId,
  chat.characterId)` for the exact pinned name, or `getCharacter(user, chat.lineageId)` for
  the current name).

### 2. `use_latest` re-pins without a lineage-ownership guard (bug)
- **✅ Fixed:** `setChatToCurrentSnapshot` now takes the caller's resolved `lineageId` and
  rejects when `chat.lineageId !== lineageId` ("Chat belongs to a different character"),
  mirroring `setActiveChat`; the route threads `lineageId` through. Covered by the cross-
  character re-pin rejection test.
- **File:** `src/lib/chats.ts` `setChatToCurrentSnapshot` + `src/app/api/chats/[characterId]/route.ts` `use_latest` branch
- **Issue:** `setChatToCurrentSnapshot(userId, chatId, currentCardId)` only scopes by `userId`
  (via `mutateChat`); it never checks `chat.lineageId === lineageId`. `setActiveChat` still
  enforces the equivalent guard ("Chat belongs to a different character") — this path dropped it.
- **Failure scenario:** User owns lineage A (current `aaa`) and lineage B with chat `chat-B`.
  They POST `/api/chats/<lineageA>` with `{action:"use_latest", chatId:"chat-B"}`. The route
  resolves `character` = A, then sets `chat-B.characterId = aaa` → chat-B now composes against
  character A while still grouped under lineage B (wrong persona/greeting/avatar; later trips
  `chat.lineageId !== lineageId` / `getCharacterSnapshot` mismatches). Self-inflicted, but a
  removed invariant.
- **Fix:** in `setChatToCurrentSnapshot` (or the route), reject when `chat.lineageId !==
  lineageId`.

### 3. Lineage edit/revert path has no lock — concurrent-edit race (robustness)
- **✅ Fixed (cross-process, no lock):** `setLineageCurrent` is a single transaction (pointer
  move + history append can't half-write), and the append-only history log's
  `UNIQUE(lineageId, seq)` constraint rejects the loser of any concurrent edit/revert — mapped
  to `CharacterEditConflict` (409) via `cstore.isUniqueViolation`. This is the DURABLE
  cross-process guard; the optimistic `baseCardId` check catches the common case first. Covered
  by the concurrent-edit test (one wins, loser is a 409, single history row).
- **Update (item #15, 2026-07-05):** the interim `withLock(lockKey(userId, lineageId))` wrapper
  was **removed** — it was an in-process mutex that couldn't serialize across replicas anyway,
  and the unique-constraint backstop above already makes edit/revert correct at any replica
  count (a same-instance race now costs at most one redundant, content-addressed `putCard`
  before the 409). See `docs/architecture/storage-guarantees.md` (chat-tree section).
- **File:** `src/lib/character-store.ts` `nextSeq` / `appendLineageHistory` (invoked by
  `setLineageCurrent`); `src/lib/characters.ts` `updateCharacterCard` / `revertCharacter`
- **Issue:** `nextSeq` is a read-then-insert with no lock/transaction; the edit path isn't
  wrapped in `withLock` (unlike every pointer op in `chats.ts`). The only backstop is the
  history PK `(lineageId, seq)`.
- **Failure scenario:** Two concurrent edits to the same character (two tabs / double-click
  Save) both pass the optimistic `baseCardId` check, both compute the same `nextSeq`, both
  `INSERT seq=N` → the second violates the PK and throws a raw unique-violation that the PUT
  route maps to a generic **502 instead of the intended 409** — and `currentCardId` may
  already have moved without its history row.
- **Fix:** wrap edit/revert in `withLock` (per-lineage key), and/or make `setLineageCurrent`
  + history append a single transaction and map the unique-violation to `CharacterEditConflict`
  (409).

### 4. Inference + token-count paths query lorebooks by the raw client id (low)
- **✅ Fixed:** both paths recompute `lineageId = current.id` and use it for the lorebook
  query, chat-ownership check, snapshot entitlement and trust lookup (no longer the raw client
  id), so a bare-cardId caller matches the 0005-re-keyed `lorebook_character` rows. (No
  dedicated test — exercising the compat-shim cardId path needs heavy integration setup; fix is
  small and mechanical.)
- **File:** `src/lib/prepare-chat-turn.ts:170`, `src/app/api/tokens/context/route.ts:51,66`
- **Issue:** `lorebooksForCharacter(userId, characterId)` / the chat check use the raw client
  id instead of the recomputed `current.id` (`chat-room.tsx` does it right).
- **Failure scenario:** Normal clients send a lineageId, so it matches. But `getCharacter` is
  a deliberate tolerant shim for legacy `/chat/<cardId>` requests; for a bare-cardId caller,
  `lorebook_character` rows (re-keyed to lineageId by 0005) no longer match → character-attached
  lorebooks silently stop injecting; the token route returns a spurious 404. Transitional/low.
- **Fix:** recompute `lineageId = current.id` and use it for the lorebook query + chat check.

### 5. `findLineagesByCurrentCard(...)[0]` treats cardId→lineage as a function (low)
- **✅ Documented (no behavior change):** the lookup is already deterministic
  (`findLineagesByCurrentCard` orders by `addedAt desc`), so both call sites now carry a comment
  stating the dedup-trap limitation and that they accept the most-recent match as a
  good-enough tie-break (`lineageForCard` is legacy-URL-only; `clonePublicCharacter` further
  filters to a `public`-sourced lineage). Deferred a true disambiguation as gold-plating.
- **File:** `src/lib/characters.ts` `getCharacter` shim (`lineageForCard`);
  `src/lib/public-library.ts` `clonePublicCharacter` idempotency check
- **Issue:** Both pick `[0]` from a non-unique lookup — the exact dedup trap the schema
  comment warns about (the store dedups, so multiple lineages can share a `currentCardId`).
- **Failure scenario:** A user owns two lineages with the same `currentCardId` (e.g. an
  un-edited public clone + a separately-edited char that deduped to the same bytes). A legacy
  `/chat/<cardId>` URL resolves to the wrong lineage; a re-clone reuses the wrong lineage.
  Edge.
- **Fix:** disambiguate (prefer source/most-recent deterministically) or document the
  limitation explicitly at the call sites.

### 6. `unpublishCharacter` hard-404s when the library lineage can't be resolved (low)
- **⏳ Deferred (`TODO(review #6)` in code):** a correct fix needs to find the library lineage
  by a *historical* snapshot (the publish map records only a `cardId`, and `libraryLineageForCard`
  matches on the *current* snapshot only) — there's no store query for that yet, so it isn't a
  quick clearly-correct change. Left a TODO at the call site documenting the failure mode.
- **File:** `src/lib/public-library.ts` `unpublishCharacter`
- **Issue:** Returns 404 "not published" when `libraryLineageForCard(libraryId, publicCard)`
  is null; the old version archived by `publicId` unconditionally.
- **Failure scenario:** The publish map has an entry but the library lineage's `currentCardId`
  no longer equals the recorded `publicCard` (after a republish that moved it, or a lost row)
  → the character stays live on Discover with no way to pull it via this endpoint.
- **Fix:** fall back to archiving by the recorded `publicCard` lineage, or look up the library
  lineage by the publish-map record rather than by current snapshot.

### 7. `listPublishedSourceIds` bridge Map collapses shared snapshots (low)
- **✅ Fixed:** the bridge is now a multimap (`cardId → lineageId[]`); a source counts as live
  if *any* library lineage sharing that snapshot is unarchived, so two published library
  lineages on the same snapshot no longer collapse to one badge.
- **File:** `src/lib/public-library.ts` `listPublishedSourceIds`
- **Issue:** `new Map(libLineages.map(l => [l.currentCardId, l.id]))` keys by `currentCardId`,
  which isn't unique → two published library lineages sharing a snapshot collapse to one.
- **Failure scenario:** The dropped lineage's source shows the wrong "Published ✓" badge in
  the admin library. Edge (requires deduped library lineages).

### 8. Edit silently drops the avatar if the current card record is missing (low)
- **✅ Fixed:** `updateCharacterCard` now throws when `currentRec` is null and no new avatar was
  uploaded ("current snapshot is missing; cannot edit without re-uploading an avatar") rather
  than persisting `avatarHash = null` and losing the image. (No dedicated test — constructing an
  orphaned/GC'd current-card record in the suite isn't clean; the guard is small and explicit.)
- **File:** `src/lib/characters.ts` `updateCharacterCard`
- **Issue:** `avatarHash = currentRec?.avatarHash ?? null` — when `currentRec` is null, an edit
  without a new upload stores `avatarHash = null`.
- **Failure scenario:** A lineage whose `currentCardId` points at an orphaned/GC'd card record
  → editing any field loses the character's image with no warning. Edge.
- **Fix:** treat a missing current record as an error (or preserve the avatar via the lineage
  history's last known card).

### 9. `down/0005` "idempotent" wording is misleading after edits (nit)
- **✅ Fixed:** header reworded — the down migration is re-runnable (running it twice yields the
  same result) but NOT a round-trip-exact inverse once edits/reverts exist (it writes the
  current snapshot, not the pre-migration cardId); exact only for a fresh backfill.
- **File:** `migrations/down/0005_lineage_backfill.sql`
- **Issue:** Header says "idempotent," but the reverse re-keys write `current_card_id`
  (post-edit), not the pre-migration value → not round-trip-exact once edits have happened
  (the body comment already admits "best-effort afterwards").
- **Fix:** tighten the header wording to match the body caveat.

### 10. Orphaned (null-lineage) chats drop out of resume/recently-used (nit / by-design)
- **✅ Confirmed as-designed (comment only):** the owner confirmed the skip is correct. Runtime
  chats always carry a `lineageId` (set at creation), and deleting a character hard-deletes its
  chats, so the only nulls are legacy pre-lineage chats the 0005 backfill couldn't map — there's
  no character to resume into, and the maps are keyed by lineageId regardless. Comments updated
  to document the guard as a backfill artifact, not a routine orphan state.
- **File:** `src/lib/chats.ts` `getResumeChatMap`, `getCharacterActivityMap`
- **Issue:** `if (!c.lineageId) continue` excludes chats whose `lineage_id` backfilled to NULL
  (owner no longer has the character) from list-view resume + "recently used."
- **Note:** Correct for removed-character chats; confirm it's intended. Low.

---

## Refuted

- **Analytics `character_id` became snapshot-grained / fragments dashboards.** Refuted:
  pre-flip `character.id` was already the cardId, so logging `character.cardId` here
  *preserves* the prior per-snapshot semantics rather than changing them.

## Verified clean

`getOrCreateActiveChat` / `startNewChat` / `setActiveChat` / `getResumeChatId` /
`listChatsForCharacter` callers pass the resolved `lineageId` + `current.cardId` correctly;
`clonePublicCharacter` is idempotent and `/start/[id]` handles the public-lineageId input; the
`createCharacterCard` / `updateCharacterCard` form contract (`payload` / `avatar` /
`baseCardId`) matches the PUT route; `computeCardId` includes `avatarHash` (avatar-only edits
aren't lost to dedup); `import.ts` trust-rollback deletes the lineage *and* removes the pointer
(fail-closed preserved).

## Open follow-ups (out of scope for this review)

- **#6** unpublish-by-historical-snapshot — see the `TODO(review #6)` in
  `unpublishCharacter`. Needs a store query to find a library lineage by a snapshot in its
  history (not just its current), or storing the library lineageId in the publish map.
- **Character deletion is a hard delete.** Surfaced while confirming #10: `deleteCharacterCard`
  → `deleteChatsForCharacter` removes chat rows outright and `deleteLineage` drops the lineage +
  history. The owner's intended model is a **soft delete that propagates to revisions + chat
  sessions** (reversible, nothing truly removed). Not part of the editing scope; logged as a
  future task.
