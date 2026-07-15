# Publish / Unpublish characters to the public Discover library

> **Status:** Shipped — current truth (as of 2026-07).

## Goal

An admin can publish a character from their own library to the public Discover
page — and unpublish or republish it — **without signing in as the public
library account**. An admin-only "Publish" action wires the card into the shared
library account server-side; there is no shared-account login step.

## Background: how public visibility works

There is no `isPublic` flag anywhere. "Public" means "owned by the dedicated
library account" whose char user id is pinned in the `PUBLIC_LIBRARY_USER_ID`
env var (`src/lib/public-library-user.ts` → `publicLibraryUserId()`). All
structured character data lives in Postgres, scoped per `userId`; the library
account is just one more pinned user id (never taken from request input). The
Discover page reads only that account:

- `src/lib/public-library.ts` — `buildPublicCharacters()`, `listPublicCharacters`
  (cached via `unstable_cache`, `revalidate: 300`, tag `PUBLIC_LIBRARY_TAG`),
  `fetchPublicAvatar()`, `clonePublicCharacter()`.
- Archived lineages in the library account are filtered out of the public set
  (`buildPublicCharacters` filters `c.archived`).

**This isolation model is load-bearing.** Nothing reads characters across user
accounts, and no visibility flag lives on users' own cards. Publishing works by
*pointing the library account* at the admin's existing content-addressed card —
the direction-reversed mirror of `clonePublicCharacter()` (which points a user
account at a public card).

## Character identity: the lineage model

Publishing operates over the **lineage** identity introduced by character
editing (see `docs/features/character-editing.md`), not raw card ids:

- A `lineageId` is the stable identity of "this character"; the immutable
  content-addressed `cardId` is the snapshot it currently points at.
- `publishCharacter`/`unpublishCharacter` take the admin's **lineageId** and act
  on that lineage's **current snapshot** (`source.cardId`). Republish publishes
  whatever the admin has now (§11 "republish publishes what I have").
- The publish map stores the published **cardId** as `public_id`; it is resolved
  back to the library account's lineage at runtime via `findLineagesByCurrentCard`
  (`libraryLineageForCard`).

## Avatars: content-addressed bytes in Postgres

Avatars are **not** copied and are **not** on disk. Card bytes are content-
addressed and stored in Postgres `bytea` — deduped in `character_avatar`
(`src/db/schema/avatar.ts`) with per-persona blobs in `persona.avatar_blob`.
Because the card is one shared record keyed by `cardId`, publishing a card
introduces **no** avatar copy. `buildPublicCharacters` rewrites each public
card's `avatarPath` to the auth-free `/api/public-avatar/<cardId>` route so
logged-out visitors can load it; `fetchPublicAvatar(cardId)` streams the bytes
via `fetchAvatar(cardId)` and withholds them when the library lineage for that
snapshot is archived (unpublished).

## How it works (shipped internals)

### 1. Publish mapping store — `src/lib/publish-map.ts`

A persistent mapping from the admin's source lineage → the published cardId in
the library account. Without it there is no way to render "Published" state or
know what to pull on unpublish.

- Backed by the `published_character` table (owned by Drizzle migrations,
  `migrations/0000_baseline.sql`), normalized one row per mapping:
  `(source_user_id, source_character_id, public_id)`. `set`/`remove` are
  single-row upserts/deletes (no whole-map read-modify-write), so concurrent
  publish/unpublish can't clobber each other.
- `isSafeId` guards every id.
- Exposes: `readPublishMap()`, `getPublishedId(sourceUserId, sourceId)`,
  `setPublished(sourceUserId, sourceId, publicId)`. (Unpublish keeps the row;
  see below — there is no `removePublished`.)

### 2. Publish library functions — `src/lib/public-library.ts`

```
publishCharacter(adminUserId, lineageId)   → { ok, publicId } | { ok: false, status, error }
unpublishCharacter(adminUserId, lineageId) → { ok, publicId } | { ok: false, status, error }
```

**publishCharacter** (mirror of `clonePublicCharacter`):
1. `publicLibraryUserId()` — returns a 503 outcome if unconfigured.
2. Resolve the source lineage in the admin's own library
   (`getCharacter(adminUserId, lineageId)`); 404 if absent. Publish its
   **current snapshot** `cardId`.
3. `addPointer(libraryId, cardId, "public", now)` — the library account gains an
   entitlement pointer to the shared card (no bytes copied).
4. **Idempotent republish:** if the map already has a `public_id` for this
   source, reuse the existing library lineage — move its `currentCardId` to the
   new snapshot (`setLineageCurrent`) and un-archive it (`removeFromArchive`), so
   republish updates one Discover entry instead of duplicating. Otherwise
   `createLineage` a fresh library lineage over the snapshot.
5. `setPublished(...)`; `revalidateTag(PUBLIC_LIBRARY_TAG, "max")`.

**unpublishCharacter**:
1. Look up the published cardId in the map (`getPublishedId`); 404 if not
   published.
2. Resolve the library lineage for that snapshot and **archive** it
   (`archiveCharacter(libraryId, libLineage.id)`) — instant, reversible, and
   `buildPublicCharacters` already filters archived lineages.
3. The map row is deliberately **kept**: the archived copy still exists, so a
   later republish must overwrite it rather than duplicate.
4. `revalidateTag(PUBLIC_LIBRARY_TAG, "max")`.

`editCharacterTags` and `listPublishedSourceIds` round out the module: the former
syncs an admin tag edit (incl. the reserved `nsfw` marker) onto the published
copy best-effort; the latter returns the admin's source lineageIds currently
**live** on Discover (mapped AND not archived) to drive the button state.

### 3. Admin API routes — `src/app/api/admin/publish/[id]/route.ts`

- `POST /api/admin/publish/[id]` → publish (or republish/update) lineage `[id]`.
- `DELETE /api/admin/publish/[id]` → unpublish.
- Both wrapped in **`withAdmin`** (admin + 2FA-enrolled). The lineage id comes
  from the path; the source account is **always the session admin's own** —
  a userId is never accepted from request input, preserving isolation.

### 4. Admin UI

Publish controls live in the library card menu
(`src/components/character-actions.tsx`, rendered from
`src/app/(app)/library/page.tsx`), visible only to admins:

- A **"Publish to Discover"** action when the card is unpublished.
- A **"Published"** state with republish/update and **"Unpublish"** actions when
  it is live (state from `listPublishedSourceIds`).
- Gating is server-side (`withAdmin` on the route), not just visual.

## Explicit non-goals / guardrails

- No `isPublic`/`visibility` field on characters. No cross-account reads.
- Don't claw back user copies: users who cloned a card via
  `clonePublicCharacter` keep their copy after unpublish. That is correct.
- Edits to the admin's original do **not** auto-propagate; propagation is the
  explicit "Update" (republish) action.
- `PUBLIC_LIBRARY_USER_ID` stays env-pinned and is never taken from request
  input.
- Every mutation of the library account must end with
  `revalidateTag(PUBLIC_LIBRARY_TAG)` — otherwise changes take up to 5 min to
  appear on Discover.

## Acceptance criteria

1. Admin clicks Publish on a card in their own library → card appears on the
   Discover page (immediately, cache busted) without anyone signing in as the
   library account.
2. Publish is idempotent: clicking Publish/Update again replaces the public
   copy (no duplicates on Discover).
3. Unpublish removes the card from Discover immediately; the public copy is
   archived (recoverable), not destroyed.
4. Published state survives restarts (the mapping is persisted in Postgres —
   the `published_character` table).
5. Non-admin users get 403 from the new endpoints and never see the buttons.
6. With `PUBLIC_LIBRARY_USER_ID` unset, publish fails with a clear error
   message (not a crash).
7. Existing flows untouched: per-user import/create, Discover listing,
   `clonePublicCharacter`, archive/restore of users' own cards.