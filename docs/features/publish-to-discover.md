# Publish / Unpublish characters to the public Discover library

> **Status:** Shipped — current truth (as of 2026-07). **Rearchitected 2026-07-18**
> from a shared "public-library user account" to a self-contained catalog table
> (see "History" at the bottom).

## Goal

An admin can publish a character from their own library to the public Discover
page — and unpublish or republish it — with an admin-only "Publish" action. There
is **no shared library account** and no shared-account login step.

## Background: how public visibility works

There is no `isPublic` flag on any character. "Public" means "there is a live row
for this card in the **`published_character` catalog**" — a standalone table over
the content-addressed `character_card` store, with **no owning user account**.
Publishing inserts a catalog row referencing the shared card; Discover reads the
catalog. All of a user's *own* characters remain per-`userId`-scoped as before; the
catalog is separate, global, public data.

- `src/lib/characters/published-catalog.ts` — the catalog data layer:
  `listCatalog()`, `getCatalogEntry(publicId)`, `isCardPublished(cardId)`,
  `upsertPublished(...)`, `archivePublishedByPublicId(publicId)`, `setCatalogTags(...)`,
  `listPublishedSourceLineageIds(...)`.
- `src/lib/characters/public-library.ts` — the app-facing surface over it:
  `buildPublicCharacters()` / `listPublicCharacters` (cached via `unstable_cache`,
  `revalidate: 300`, tag `PUBLIC_LIBRARY_TAG`), `fetchPublicAvatar()`,
  `clonePublicCharacter()`, `publishCharacter()`,
  `editCharacterTags()`, `listPublishedSourceIds()`.

**Why the rearchitecture (the resilience guarantee).** The old model OWNED the
published characters in a `user` account pinned by `PUBLIC_LIBRARY_USER_ID`.
Nothing protected that account: a DB reseed / account-cleanup deleted it, the env
kept pointing at a now-nonexistent id, and Discover **silently emptied** — no
error. The catalog has no such dependency: `published_character` rows have no
foreign key (like every `character_*` table) and are not touched by the
account-cleanup hook, so **a catalog entry survives the publishing admin's
deletion**. A user/account delete can never empty Discover again.

## The `published_character` catalog table

`migrations/0019_discover_catalog.sql`, schema `src/db/schema/character.ts`:

| Column | Notes |
|---|---|
| `public_id` (PK) | Stable Discover identity + clone target (the `/start/[id]` id). Random UUID minted on first publish; **reused on republish** (never changes). |
| `card_id` | The current published content-addressed snapshot. Discover joins `character_card`. |
| `source_user_id`, `source_lineage_id` | The publishing admin (attribution + "Published ✓" badge + republish key). **No FK** → survives the admin's deletion. `UNIQUE(source_user_id, source_lineage_id)` = one entry per source lineage. |
| `tags_override` | Admin tag edits sync here so Discover reflects them without forking the card. |
| `archived_at` | Unpublish sets it; `listCatalog` filters `archived_at IS NULL`. Row **kept** so republish reuses the id. |
| `published_at` | For "newest" ordering. |

## Character identity: the lineage model

Publishing operates over the **lineage** identity (see
`docs/features/character-editing.md`), not raw card ids:

- `publishCharacter` takes the admin's **lineageId** and acts on that lineage's
  **current snapshot** (`source.cardId`). Republish publishes whatever the admin
  has now. Unpublish is catalog-addressed instead — see below.
- The catalog's `public_id` is the Discover/clone identity; `clonePublicCharacter`
  takes it and mints the cloner a fresh per-user lineage over the shared `card_id`
  (no bytes copied — the dedup win). It returns BOTH ids of that lineage,
  `{ lineageId, ref }`: the uuid for the store calls that follow, the humane ref
  for the URL the caller redirects to — so nothing re-reads the row to find it.

## Avatars: content-addressed bytes in the blob store

Avatars are content-addressed and deduped in the blob store (`<hash>.avatar`, R2 /
`data/blobs`), reached by `cardId` — publishing copies nothing. `buildPublicCharacters` rewrites each entry's
`avatarPath` to the auth-free `/api/public-avatars/<cardId>` route so logged-out
visitors can load it; `fetchPublicAvatar(cardId)` streams the bytes via
`fetchAvatar(cardId)` **only when the card is live in the catalog**
(`isCardPublished`) — unpublish closes the avatar gate too.

## How it works (shipped internals)

### Publish / unpublish — `src/lib/characters/public-library.ts`

```
publishCharacter(adminUserId, lineageId)   → { ok, publicId } | { ok: false, status, error }
archivePublishedByPublicId(publicId)       → boolean
```

**publishCharacter:** resolve the source lineage in the admin's own library
(`getCharacterById`; 404 if absent) → `upsertPublished({sourceUserId, sourceLineageId,
cardId, tagsOverride})`. Idempotent per source lineage: first publish mints a
`public_id`; republish UPDATES the same row's `card_id` (+ tags) and clears
`archived_at`, keeping the `public_id`. → `revalidateTag(PUBLIC_LIBRARY_TAG)`.

**Unpublish** (`archivePublishedByPublicId`, called by the DELETE route): sets
`archived_at` on the live catalog row, returning false when nothing matched (the
route turns that into a 404). The row is kept so a later republish reuses its
`public_id`; the route does the `revalidateTag(PUBLIC_LIBRARY_TAG)`.

It is addressed by the CATALOG public id, not by the admin's own lineage — that
changed with the §10 A2 route split (finding F6). Unpublishing names the thing
that is public, so an admin can take down a character they did not publish; that
is the same reach moderation-remove already had, not new authority.

`editCharacterTags` writes the admin's source tags (authoritative) then best-effort
`setCatalogTags` (no-op when not published). `listPublishedSourceIds` returns the
admin's source lineageIds currently live (`listPublishedSourceLineageIds`) for the
"Published ✓" badge.

### Admin API routes — `src/app/api/admin/community/characters/{route.ts,[id]/route.ts}`

`POST /api/admin/community/characters` publishes the admin's OWN character, named
in the body as `{characterRef}` — the same collection-POST shape the user-facing
door uses. `PATCH`/`DELETE /api/admin/community/characters/[id]` feature and
unpublish a live CATALOG entry, both keyed by the catalog public id. All
`withAdmin` (admin + 2FA). The publish source is always the session admin's own
account — never request input; unpublish is catalog-addressed, so an admin can
take down something they did not publish (the same reach moderation-remove
already had). Tag edits: `PATCH /api/admin/characters/[id]/metadata`.

### Admin UI

Publish controls live in the library card menu (`character-actions.tsx`, from
`src/app/(app)/characters/(index)/page.tsx`), admin-only; state from `listPublishedSourceIds`.
Server-gated by `withAdmin`, not just visual.

### Migration / backfill

`0019` restructures `published_character` (clean DROP+CREATE; the old mapping rows
were not the Discover source). A one-time boot bridge
(`backfillPublishedCatalogIfNeeded()`, gated on the transitional
`PUBLIC_LIBRARY_USER_ID` env) seeded the catalog from the old shared library
account — `public_id` = the old library lineage id, so existing `/start/<id>` links
and clones kept resolving. Cutover confirmed; the env var and bridge were removed
on 2026-07-21.

## Explicit non-goals / guardrails

- No `isPublic`/`visibility` field on characters. No cross-account reads. Cloning
  still writes a normal per-user lineage (isolation preserved).
- Don't claw back user copies: cloners keep their copy after unpublish.
- Edits don't auto-propagate; propagation is the explicit "Update" (republish).
- Every publish/unpublish/tag-edit ends with `revalidateTag(PUBLIC_LIBRARY_TAG)`
  or changes take up to 5 min to appear on Discover.
- **User self-publishing is out of scope** — publishing is admin-only (`withAdmin`).

## Acceptance criteria

1. Admin clicks Publish on a card → it appears on Discover immediately (cache
   busted), no shared-account login.
2. Publish is idempotent: Publish/Update again updates the same catalog entry (no
   Discover duplicates); the `public_id` is stable across republish.
3. Unpublish removes it from Discover immediately and closes the public-avatar
   gate; the entry is archived (recoverable), not destroyed.
4. Published state survives restarts (persisted in `published_character`).
5. Non-admin users get 403 from the endpoints and never see the buttons.
6. **Resilience:** deleting the publishing admin's account does NOT remove their
   published characters from Discover (the catalog is account-independent).
7. Existing flows untouched: per-user import/create, Discover listing,
   `clonePublicCharacter`, archive/restore of users' own cards.

## History

Originally (pre-decoupling) "public" meant "owned by the `PUBLIC_LIBRARY_USER_ID`
account", a SillyTavern-era model where publishing handed a card to a shared user.
Rearchitected 2026-07-18 to the self-contained `published_character` catalog after
that account was deleted in a reseed and silently emptied Discover — the failure the
catalog's account-independence (AC6) exists to prevent. Test:
`npm run test:public-library-native`.
