# Spec: Publish / Unpublish characters to the public Discover library

## Goal

Let an admin publish a character from their own library to the public Discover
page — and unpublish or republish it — **without signing in as the public
library account**. Today, curating the public library requires logging in as a
dedicated shared account; this feature replaces that workflow with an
admin-only "Publish" action that copies cards server-side.

## Background: how public visibility works today

There is no `isPublic` flag anywhere. Characters live in per-user isolated
SillyTavern (ST) accounts (`src/lib/auth/st-provision.ts`), and "public" means
"owned by the dedicated library account" whose loob user id is pinned in the
`PUBLIC_LIBRARY_USER_ID` env var. The Discover page reads only that account:

- `src/lib/public-library.ts` — `publicLibraryUserId()`, `buildPublicCharacters()`,
  `listPublicCharacters` (cached via `unstable_cache`, `revalidate: 300`,
  tag `PUBLIC_LIBRARY_TAG`), `fetchPublicAvatar()`, `clonePublicCharacter()`.
- Archived cards in the library account are filtered out of the public set
  (`buildPublicCharacters` filters `c.archived`).

**Do NOT change this isolation model.** Never read characters across user
accounts or add a visibility flag to cards in users' own accounts. Publishing
must work by *copying* the card into the library account — the same
direction-reversed pattern as `clonePublicCharacter()` (which copies
public → user).

## What already exists (reuse these)

| Building block | Where | Notes |
|---|---|---|
| Copy a card between accounts | `src/lib/public-library.ts:97` `clonePublicCharacter()` | Pattern to mirror: fetch card PNG (embeds full V2/V3 data) from source account, `importCardFile()` into target account. |
| Fetch a card's PNG from any account | `src/lib/characters.ts:393` `fetchAvatarFromSt(userId, id)` | Works for any userId, including the admin's own. |
| Import a card into any account | `src/lib/import.ts:50` `importCardFile(userId, buffer, filename, fileType)` | Returns `{ ok, characterId }` — the clone gets a **new id** in the target account. |
| Delete a card | `src/lib/characters.ts:308` `deleteCharacterCard()` | |
| Archive / restore (loob-side hide) | `src/lib/character-archive.ts` `archiveCharacter()` / `restoreCharacter()` | Per-user JSON store under the user's data dir; atomic tmp+rename writes. Good template for the new mapping store. |
| Admin auth guards | `src/lib/auth/current-user.ts:43` `requireAdmin()`, `:70` `requireAdminApi()` | Use for all new routes/pages. |
| Cache busting | `PUBLIC_LIBRARY_TAG` in `src/lib/public-library.ts:11` | Call `revalidateTag(PUBLIC_LIBRARY_TAG)` after every mutation of the library account. |
| Per-user metadata storage helpers | `src/lib/auth/user-paths.ts` (`userDataDir`, `userDataPath`) | Used by character-archive; reuse for the publish mapping store. |

Existing admin surface: `src/app/api/admin/users/route.ts` and admin UI pages
under `src/app/(app)/admin/` and `src/app/(app)/users/` — follow their
conventions for the new endpoint and UI.

## What does NOT exist (build these)

### 1. Publish mapping store — `src/lib/publish-map.ts` (new)

A persistent mapping from the admin's source card id → the published copy's id
in the library account. Without it there is no way to render "Published" state
or know what to remove on unpublish (the copy gets a new id on import).

- Model it on `src/lib/character-archive.ts`: JSON file, `isSafeId` guard,
  atomic tmp+rename write.
- Store it under the **library account's** data dir (e.g.
  `userDataPath(publicLibraryUserId(), "published-map.json")`), keyed by
  `sourceUserId:sourceCharacterId → publicCharacterId`. Keeping it on the
  library account makes it a single global registry and survives multiple
  admins.
- Expose: `readPublishMap()`, `getPublishedId(sourceUserId, sourceId)`,
  `setPublished(sourceUserId, sourceId, publicId)`,
  `removePublished(sourceUserId, sourceId)`.

### 2. Publish library functions — extend `src/lib/public-library.ts`

```
publishCharacter(adminUserId, characterId) → { ok, publicId } | error
unpublishCharacter(adminUserId, characterId) → { ok } | error
```

**publishCharacter** (mirror of `clonePublicCharacter`):
1. `publicLibraryUserId()` — error clearly if unconfigured.
2. Verify the source card exists: `getCharacter(adminUserId, characterId)`.
3. **Republish-as-overwrite (idempotent):** if the mapping already has a
   public id for this source card, delete that existing public copy first
   (`deleteCharacterCard` on the library account), so re-publishing updates
   the public card instead of duplicating it.
4. `fetchAvatarFromSt(adminUserId, characterId)` → buffer →
   `importCardFile(publicId, buffer, "<characterId>.png", "png")`.
5. Record the mapping; `revalidateTag(PUBLIC_LIBRARY_TAG)`.

**unpublishCharacter**:
1. Look up the public copy id in the mapping; error if not published.
2. Default action: **archive** the copy in the library account
   (`archiveCharacter(publicLibraryUserId(), publicCopyId)`) — instant,
   reversible, and `buildPublicCharacters` already filters archived cards.
   (Permanent delete of the public copy can be a follow-up; archive is the
   required behavior now.)
3. Keep the mapping entry on archive-unpublish — if the mapping were removed
   while the archived copy remains, a later republish would create a
   duplicate. Republish should restore+overwrite the same entry.
4. `revalidateTag(PUBLIC_LIBRARY_TAG)`.

### 3. Admin API routes (new)

- `POST /api/admin/publish/[id]` → publish (or republish) card `[id]` from the
  calling admin's library.
- `DELETE /api/admin/publish/[id]` → unpublish.
- Both guarded with `requireAdminApi()` (see existing
  `src/app/api/admin/users/route.ts` for the convention). The character id
  comes from the path; the source account is **always the session admin's** —
  never accept a userId from request input.

### 4. Admin UI

In the character detail/library UI (under `src/app/(app)/library/` /
character view), visible only to admins:

- A **"Publish to Discover"** button when the card is unpublished.
- A **"Published ✓"** state with **"Update"** (republish) and **"Unpublish"**
  actions when it is published (state from the mapping store).
- Follow the existing admin-gating pattern used elsewhere in the app — gate
  server-side, not just visually.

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
4. Published state survives restarts (mapping is persisted on disk).
5. Non-admin users get 403 from the new endpoints and never see the buttons.
6. With `PUBLIC_LIBRARY_USER_ID` unset, publish fails with a clear error
   message (not a crash).
7. Existing flows untouched: per-user import/create, Discover listing,
   `clonePublicCharacter`, archive/restore of users' own cards.