# Image derivatives: WebP views for generated images and avatars (2026-10-18)

The requirement for **Session 2** of
[`image-storage-format-and-avatar-store-2026-10-18.md`](./image-storage-format-and-avatar-store-2026-10-18.md)
(§2.2, §3, §5.2, §5.3, §5.4–5.6, §6.1, §8 Session 2), written so it can be
executed without that document open. Everything below was re-read from source
on 2026-10-18 at `main` = `e368809b9`; `file:line` references are to that tree.

Session 1 (character avatars Postgres → blob store) is **complete on dev**:
`character_avatar` is dropped (migration `0106`), avatar masters live as
`<hash>.avatar` objects, and the owner's rule from that session carries over
unchanged — **zero data loss, zero breakage, on every environment and
especially the local machine.** This session is purely additive (new derived
objects beside existing ones; every read falls back to what exists today), so
it has no destructive step and no migration.

---

## 0. Intent — what this solves and for whom

**The platform ships megabyte PNGs to render centimetre-wide pictures.**
Every image the app stores is a lossless PNG master, and with one exception
(the 400 px WebP tile on grid surfaces) every surface serves that master
regardless of how large it draws it. Two consequences, both user-facing:

1. **Discover — the acquisition page — costs ~31 MB before it is readable.**
   Measured 2026-10-18 on dev: the 15 live characters' avatar masters sum to
   32 355 490 bytes (avg 2.06 MB; the 16th has no reachable avatar), fetched
   one by one as `/api/public-avatars/<cardId>` by a logged-out visitor who
   has not yet decided to sign up. On a phone on mobile data that is the
   difference between a grid that appears and one that fills in over tens of
   seconds. The day-long edge cache helps the second visit, not the first,
   and every new character or re-picked portrait is a cold URL.
2. **Opening an image downloads the master.** The lightbox, the `/i/[id]`
   page, the private viewer, the chat gallery, the studio canvas and thread
   each stream the full PNG: 1248×1824 and ~6 MB for 88 % of the generated
   images on dev (the default model returns 1.5× the requested 832×1216),
   ~1.3 MB for the rest; a 200-object sample of masters in `data/blobs`
   averages 2.58 MB. A viewport can show at most ~1200 px of that long edge.
   Meanwhile character avatars have **no small form at all**: the 24 px reply
   avatar beside every message, the 28–48 px peek rows and the 36×44 lightbox
   header all fetch the same multi-megabyte master a creator render produced.

The cost is the **format and the missing sizes, not the dimensions**: the
same pixels as WebP q85 are ~300 KB (an ~85–90 % cut on every open view); a
160 px WebP avatar is ~10–15 KB; the existing tile is already 9.3 KB on
average against a 2.58 MB master — a 280× gap that this session extends to
the two tiers that do not have it yet. The intent is therefore:

- **Make the first Discover load, a chat room and an open view cheap on a
  phone** — the surfaces a new user meets in their first five minutes.
- **Stop paying egress and process time for pixels nobody sees.** Masters
  are streamed through the Node process (`/img`, `/api/avatars`); views
  vastly outnumber generations, so serving bytes, not encoding them, is the
  steady-state load (design §6.2). R2 storage is ~$0.015/GB-month; egress and
  request time are where the money and the latency go.
- **Do it without touching a single stored master or hash**, because the
  master's sha256 is the provenance anchor every publish gate and explicit
  lookup depends on (§4.1), and because the owner's rule from Session 1 still
  holds: zero data loss, zero breakage, in every intermediate state.

The fix is three pre-rendered WebP derivatives written once at delivery
(~1200 px view for generated images; 160 px and 400 px for avatars) beside
the untouched masters, with every surface asking for the tier it displays
and falling back to the master when the derivative does not exist yet.

Measured on dev (2026-10-18):

| | |
| --- | --- |
| `generated_image` rows | 3 599 — 3 170 at 1248×1824 (~6 MB PNG), 421 at 832×1216 (~1.3 MB) |
| master vs tile, 200-object samples in `data/blobs` | 2.58 MB avg vs 9.3 KB avg (≈ 280×) |
| existing WebP tile (`<hash>.tile`, 400 px wide, q78) | written at delivery since slice 2a — the pattern this session extends |
| character avatar masters (`<hash>.avatar`) | 3 447 reachable; 94 % are byte copies of a generation |
| logged-out Discover first load, 15 live avatars | **30.9 MB** of avatar masters, 2.06 MB avg |
| what a Discover tile / a peek row display | ~180–300 css px / 16–48 css px |

---

## 1. What exists today (the code this builds on)

### 1.1 Blob store and keys — `src/lib/images/blobs.ts`

- Content-addressed: the key is the sha256 of the master's bytes. Prod = R2
  (S3 API), dev/test = `data/blobs/<key>` on disk (refused under
  `NODE_ENV=production`). `CHAR_BLOB_DIR` re-roots the dev dir (the visual
  server uses `.visual/blobs`).
- Derived objects are **suffixes** on the hash, never prefixes (the dev dir is
  flat): `TILE_SUFFIX = ".tile"` (`:86`), `AVATAR_SUFFIX = ".avatar"` (`:93`).
- `BLOB_KEY_RE = /^[a-f0-9]{64}(\.tile|\.avatar(\d{2,4})?)?$/` (`:105`) is the
  **only** key validator and is also what keeps the local path join inside
  `data/blobs`. The optional digits were reserved in Session 1 for
  `<hash>.avatar160`-style derivatives, so avatar derivatives need **no regex
  change**; a new suffix for the generated-image view **does**.
- `putBlob(key, bytes, contentType = "image/png")` (`:126`; local branch is
  tmp + rename), `getBlob` (buffered), `getBlobStream` (streamed, carries
  `size`), `deleteBlob` (missing = success), `blobSize` (HEAD / stat),
  `blobExists`.

### 1.2 Delivery — `src/lib/images/deliver.ts`

`deliverRenderedImage` runs screen → store → record → settle. After the
screen passes: `putBlob(hash, bytes)` (`:150`) then `putTile(hash, bytes)`
(`:153`). `withDecodedDims` (`:77`) has already decoded the bytes once for
the real dimensions. The tile is **best-effort by contract** — `putTile`
(`src/lib/images/tiles.ts:28`) catches, `reportError("images.tile")`, and
the image still delivers. `TILE_WIDTH = 400`, `TILE_QUALITY = 78` (`:19–20`);
`encodeTile` is `sharp(bytes).resize({ width, withoutEnlargement: true
}).webp({ quality })`.

Every encoder imports `sharp` from `src/lib/images/sharp.ts` (concurrency 2,
cache off; an eslint `no-restricted-imports` rule in `eslint.config.mjs:186–195`
forbids a direct `"sharp"` import anywhere else under `src/`).

### 1.3 Serving generated images — `src/app/img/[hash]/route.ts`

The ONE authorization choke point for generated bytes. Deliberately not
`withUser`: it is a `src/proxy.ts` public path (`proxy.ts:116`) and
authorizes **per image**: owner branch (`findOwnedImage`, non-minor
session), then two public branches (`isPublicProfileAvatar`,
`isPublishedImageHash`); everything else is the same 404.
`?tile=1` (`IMAGE_TILE_PARAM`, `:37`) changes **only which object is
streamed** — `serve()` (`:64`) tries `tileKey(hash)` then falls back to the
PNG (`:71–72`); `Content-Type` is forced to WebP or PNG by which object was
found (`:87`), `nosniff`, `Content-Length` forwarded, `Cache-Control`
`private, max-age=3600` + `Vary: Cookie` (owner) or `public, max-age=86400`
(public).

### 1.4 Image URLs — `src/lib/images/urls.ts`

`imagePath(hash)` = `/img/<hash>`; `imageTilePath(hash)` adds `?tile=1` via
`withParam` (`:41`); `imageUrl` / `imageTileUrl` are the absolute forms the
Cloudflare purge and OG need. `imageDownloadName(subject, hash)` (`:58`)
returns `<slug>-<hash8>.png` — **the extension is hardcoded**.

### 1.5 The wire shape — `GeneratedImageView`

`src/lib/validators.ts:396–399` declares `url` and `tileUrl` once; built in
`src/lib/images/library.ts:315–316`, `src/lib/community/gallery.ts:268–269`,
`src/lib/community/published-images.ts:256–257`. Every client surface reads
one of these two fields (fragility rule 11: ONE declaration for a wire shape).

### 1.6 Byte lifecycle — purge and delete

- `deleteBlobIfUnreferenced` (`src/lib/images/store.ts:109`) is the ONE byte
  deleter: when no non-refused `generated_image` row, no live
  `published_image` row and no legal hold references the hash, it deletes
  **exactly** `hash` and `tileKey(hash)` (`:124`). It never deletes an avatar
  key — that asymmetry is what keeps a card version's avatar alive after its
  source image is purged (community §10.3 copy semantics; pinned by
  `scripts/image-tests.ts:414–472` "Avatar key survives the byte deleter").
- `purgeImageCache` (`src/lib/images/purge.ts:27`) purges the Cloudflare edge
  for **two URLs per hash** (`imageUrl`, `imageTileUrl`); called by the
  removal cascade through `purgeRemovedImages` (`published-images.ts:442`).

### 1.7 Avatars — store, routes, URLs

- `putAvatar(bytes)` (`src/lib/characters/character-store.ts:69`): `hash =
  sha256(bytes)`, `putBlob(avatarKey(hash), bytes, "image/png")`, returns the
  hash. Three callers: `characters.ts:851,912` (create/update with an upload —
  bytes from `readValidatedImage`, already re-encoded to PNG ≤ 2048 px, or
  verbatim when the upload IS one of this user's generations),
  `characters/import.ts:210` (sanitized card PNG), and the §10.3 crossover
  `applyImageAsAvatar` (`src/lib/images/library.ts:502`) → `updateCharacterCard`
  with `getBlob(image.hash)` verbatim. **The avatar's identity is the sha256
  of the bytes `putAvatar` received** — for a crossover avatar that is the
  `generated_image.hash`, which is what `avatarIsGenerated` →
  `ownsGeneratedHash` (publish gate) and `isExplicitGeneratedHash` (OG blur)
  look up. `getAvatar` (`:76`, buffered) and `getAvatarStream` (`:83`).
- `fetchAvatar(cardId)` (`src/lib/characters/characters.ts:1091`): rejects
  `/ \ ..`, reads the card, streams `getAvatarStream(rec.avatarHash)`, forces
  `content-type: image/png` (`:1104`), reports `avatars.serve` on a missing
  object. `fetchPublicAvatar(cardId)` (`public-library.ts:114`) gates on
  `isCardPublished` then calls `fetchAvatar`.
- Routes: `src/app/api/avatars/[cardId]/route.ts` (`withUser`;
  `Content-Type: image/png` `:20`; `Cache-Control: private,
  max-age=31536000, immutable` + `Vary: Cookie` `:32–33` — the cardId is a
  content hash so the URL can never change meaning) and
  `src/app/api/public-avatars/[cardId]/route.ts` (proxy-public `proxy.ts:61`;
  `image/png` `:16`; `public, max-age=86400` `:26` — BOUNDED so an unpublish
  falls out of caches; the removal cascade purges `/img/` URLs only).
- URL builders — `src/lib/api-urls.ts:116` `characterAvatarUrl(cardId)` and
  `:122` `publicAvatarApi(cardId)`. The `Character` view carries ONE string,
  `avatarPath` (`characters.ts:410`), consumed by ~70 files (`grep -rl
  "avatarPath\|characterAvatarUrl\|publicAvatarApi" src`).
- Two server-side **readers of the avatar master bytes** that must stay on
  the master: the character publish screen (`published-characters.ts:322`,
  multimodal classification of the exact bytes going public) and the OG
  renderer (`src/lib/community/og.ts:152` `characterArt` → `artFrom`, `:127`,
  which **sha256s the bytes it is handed** to call `isExplicitGeneratedHash`).

---

## 2. Decisions already made (do not reopen)

1. ~~**The PNG master stays, untouched, for every image and avatar.**~~
   **Superseded 2026-10-27:** the master is a full-size **WebP q95**
   (`encodeMaster`, `MASTER_CONTENT_TYPE`), for new images AND, re-encoded in
   place, for every existing one. This decision protected provenance hashes of
   masters already in R2 — and when the format changed there were none (prod
   had no image store; staging held 12 disposable objects; the only PNG store
   was the dev machine's 40 GB). The provenance anchor survives unchanged
   because the KEY never changed: it is sha256 of the bytes delivered, and no
   reader recomputes it from stored bytes (community §3.3; the two that did,
   `og.ts` and the crossover, now take the row's hash). Derivatives are still
   never a source of identity.
2. **Derivatives are pre-rendered at delivery, never on the serving path.**
   No per-request `sharp`, no Cloudflare Image Resizing. The serve routes
   only stream.
3. **Three display tiers, not six:** ~400 px (grids — exists as the tile),
   ~1200 px (open views — new), ~160 px (avatar peeks — new). Discover
   character tiles use a 400 px **avatar** derivative.
4. **Best-effort, like the tile.** A failed derivative encode is reported and
   the image/avatar still delivers; every reader falls back to the master.
   That is also what makes every pre-existing image and avatar keep working
   with no backfill.
5. **Leave alone:** `MAX_OUTPUT_EDGE = 2048` (`image-validation.ts:55`, an
   upload ceiling — sharp never enlarges), the catalog's requested provider
   dimensions, the card-import PNG re-encode, persona avatars (still
   `bytea`, out of scope), the profile avatar (`user.avatar_image_hash`,
   served via `/img/[hash]` — it is a generated image and gets the view/tile
   like any other).
6. **WebP is good enough** (design §3): for AI renders WebP q85 is SSIM
   0.98–0.99 / PSNR 40+ dB — invisible side by side; only one lossy hop; the
   user's real destination (phone, Discord) re-encodes anyway. Card export
   (a future route) must still emit PNG, which is `sharp(stored).png()` at
   export time and constrains nothing here.

---

## 3. Requirement

### 3.1 A "view" derivative for every generated image

**Key.** `<hash>.view`. Add `VIEW_SUFFIX = ".view"`, `viewKey(hash)` (validates
with `isImageHash` like `tileKey`) and `VIEW_CONTENT_TYPE = "image/webp"` to
`blobs.ts`; widen `BLOB_KEY_RE` to
`/^[a-f0-9]{64}(\.tile|\.view|\.avatar(\d{2,4})?)?$/` and keep the traversal
note beside it accurate.

**Encode.** Long edge **1200 px**, `withoutEnlargement: true`, WebP **q85**.
Named constants (`VIEW_LONG_EDGE`, `VIEW_QUALITY`) in the same module as the
tile encoder (`tiles.ts`, grown into the one derivative module — rename to
`derivatives.ts` if that reads better; the implementer picks, but there is
ONE module and it imports `@/lib/images/sharp`). Use `resize({ width: 1200,
height: 1200, fit: "inside", withoutEnlargement: true })` so a landscape
1024² or a portrait 1248×1824 both land under 1200 on the long edge.

**Write.** In `deliverRenderedImage`, beside `putTile` (`deliver.ts:153`):
`putView(hash, bytes)` → `putBlob(viewKey(hash), webp, VIEW_CONTENT_TYPE)`
(the content type reaches R2's object metadata; our route forces its own
header, so this is hygiene, not correctness), same best-effort shape
(`try / reportError("images.view")`), only when `screen.verdict !== "refuse"`. The two encodes can share one
decoded raster (one `sharp(bytes)` pipeline cloned twice) — an optimisation,
not a requirement.

**Serve.** `/img/[hash]` gains `IMAGE_VIEW_PARAM = "view"` beside
`IMAGE_TILE_PARAM` in `urls.ts`, read in the route exactly like `?tile=1`
(`route.ts:37`) and passed through the **same `serve()` and the same three
authorization branches**. Object selection: tile if `?tile=1`, else view if
`?view=1`, else the PNG; a missing derivative falls back to the PNG with
`Content-Type: image/png`. `Content-Type` follows the object served (the
existing ternary at `:87` becomes a three-way), `nosniff` and the
cache-control branches are unchanged. Both flags set → tile wins (no caller
sends both; the rule just has to be stated and tested).

**URLs.** `imageViewPath(hash)` / `imageViewUrl(hash)` in `urls.ts`, built
with `withParam` like the tile pair. `GeneratedImageView` gains `viewUrl:
z.string()` (`validators.ts`, ONE declaration) and the three builders set it
(`library.ts:315`, `gallery.ts:268`, `published-images.ts:256`); the gallery
tile type in `published-images.ts:217` likewise.

**Lifecycle.** `deleteBlobIfUnreferenced` (`store.ts:124`) deletes
`viewKey(hash)` alongside `hash` and `tileKey(hash)` — and still never an
avatar key. `purgeImageCache` (`purge.ts:27`) emits **three** URLs per hash.

### 3.2 Avatar derivatives

**Keys.** `<hash>.avatar160` and `<hash>.avatar400` — already accepted by
`BLOB_KEY_RE`. Add `avatarKey(hash, width?)` (or `avatarDerivativeKey`) and
the two width constants (`AVATAR_PEEK_WIDTH = 160`, `AVATAR_TILE_WIDTH =
400`) next to `AVATAR_SUFFIX` in `blobs.ts`. 160 px wide covers every peek
box (16–80 css px at 2× DPR: the 24 px reply avatar, 28 px studio picker
rows, 36×44 lightbox funnel header, 48 px chat-list row). 400 px is the
existing tile convention and covers Discover / library cards (≤ ~300 css px
at 1×, phones at 2×) — the same trade the tile already makes.

**Encode and write.** In `putAvatar` (`character-store.ts:69`): after the
master `putBlob`, write both derivatives, **best-effort** (catch →
`reportError("avatars.derivative", …, { hash, width })`, the avatar still
saves), resized by width with `withoutEnlargement`, WebP (quality in the
same q78–85 band as the tile; one named constant). The master write stays
first and stays the only thing that can fail the save. **The returned hash
is still `sha256(master bytes)` — nothing here touches the identity key.**
All three `putAvatar` callers (upload, import, crossover) are covered by
construction; `applyImageAsAvatar` needs no change.

**Serve.** The avatar routes take a size flag the same way `/img` takes
`?tile=1`: `?s=160` / `?s=400` (one param, a closed set — parse it with a zod
enum, anything else = master). `fetchAvatar(cardId, size?)` →
`getAvatarStream(hash, size?)` → `getBlobStream(avatarKey(hash, size))`,
falling back to the master on a miss; it returns the content type with the
stream so both routes stop hardcoding `image/png` (`avatars/[cardId]/route.ts:20`,
`public-avatars/[cardId]/route.ts:16`, `characters.ts:1104`) and set it from
the object served. `nosniff`, `inline`, `Content-Length`, both `Cache-Control`
policies and the `isCardPublished` gate are unchanged — the query string
makes each size its own cache entry, and the cardId is still the identity.
`fetchPublicAvatar` passes the size through. **One exception to "unchanged":
when a size was requested but the MASTER is what gets served (derivative
missing — every pre-backfill avatar), the signed-in route must NOT answer
`immutable` for that response; use the bounded `private, max-age=3600` of
`/img`'s owner branch instead.** Otherwise the browser pins the 6 MB master
under the `?s=160` URL for a year and the backfill never reaches that client
(§4.7 pitfall 1). The route knows which object it served (the content type
tells it), so this is one conditional on the header.

**URLs.** `characterAvatarUrl(cardId, size?)` and `publicAvatarApi(cardId,
size?)` (`api-urls.ts:116,122`) append `?s=<n>` via `withParam`. The
`Character.avatarPath` string stays the master URL (it is the compatibility
default and the "open" size); surfaces that display a peek or a tile derive
the sized URL from it with ONE helper (e.g. `avatarSized(path, 160)` in
`api-urls.ts` — `withParam` on the existing path) rather than rebuilding the
path from a cardId they may not have. `avatarPathOrNull` (`characters.ts:490`)
is unchanged.

### 3.3 The consumers switch

The rule: **a surface requests the tier it displays.** Open views → `viewUrl`;
grid cells and strips → `tileUrl` (several still fetch the master — fix
them in the same pass); peek avatars → `?s=160`; card/tile avatars →
`?s=400`; downloads, OG and the publish screen → master.

Generated images — open views (`url` → `viewUrl`):

| surface | file:line | today |
| --- | --- | --- |
| private viewer stage | `src/app/images/[ref]/page.tsx:194,266` | `view?.url ?? imagePath(hash)` |
| public image page stage | `src/app/(public)/i/[id]/page.tsx:323` | `image.url` |
| lightbox prev/next preload | `images/[ref]/page.tsx:268–269`, `i/[id]/page.tsx:325–326` | `prev.url` / `next.url` |
| chat gallery lightbox | `src/app/chats/[id]/gallery-panel.tsx:163,359` | `src: img.url` |
| chat image-mode lightbox + gallery array | `src/app/chats/[id]/chat-image-mode.tsx:936,944` | `img.url` |
| studio canvas stage + lightbox array | `src/components/studio/studio-canvas.tsx:146,257,265` | `shown.url` |
| image library viewer + lightbox | `src/components/images/image-library.tsx:311,386` | `image.url` |
| image studio result | `src/components/images/image-studio.tsx:314,321` | `result.url` |
| character hero lightbox array | `src/components/community/character-hero-art.tsx:90` | `img.url` |
| creator portrait rail lightbox | `src/app/(app)/ideas/build-portrait-rail.tsx:280` | `img.url` |

Generated images — thumbs that fetch the **master today** and must move to
`tileUrl` (found while reading; each is a grid/strip cell ≤ 400 css px):

| surface | file:line | rendered at |
| --- | --- | --- |
| **Discover card carousel frames** | `src/lib/discover/discover-cards.ts:94` (`t.url`) → `discover-card.tsx:121` | the card tile — a browse surface cycling ~6 MB PNGs on hover |
| lightbox filmstrip | `src/components/community/lightbox-stage.tsx:89,118` (`FilmstripItem.url`), fed by `i/[id]/page.tsx:424`, `images/[ref]/page.tsx:283` (`s.url`) | 36×48 px, up to 200 items |
| chat image-mode result grid | `chat-image-mode.tsx:895` | grid cell |
| studio thread grid + reference chip | `studio-thread.tsx:291,59` | 3:4 cell / 32 px |
| studio session pill thumb | `src/components/studio/session-pill.tsx:156` (`imagePath(s.thumbHash)`) | pill thumb |
| chat header gallery strip | `src/app/chats/[id]/chat-header.tsx:202` | strip cell |
| creator portrait rail cells | `build-portrait-rail.tsx:48` | rail cell |

Already on the tile (no change): `image-library.tsx:85,493`,
`gallery-panel.tsx:164,314` (grid), `character-hero-art.tsx:218`, the `/i`
masonry, My images.

Avatars — peek tier (`?s=160`): `message-row.tsx:440` (24 px),
`chat-header.tsx:57,283`, `persona-picker` is persona (skip),
`studio-character-picker.tsx:95,118,207` (28 px), `chat-list-row.tsx:30`
(48 px), `lightbox-stage.tsx:196` (36×44), `discover-resume-row.tsx:96`,
`studio-tile.tsx:41`, `character-sheet.tsx:99,105` (the small ones), sidebar
rows. Avatars — tile tier (`?s=400`): `discover-card.tsx:218` (the card's
own portrait, `frames[0]`), `library-grid.tsx:137` (`CharacterPortrait` in
the grid), `character-peek.tsx:148`, `story-card.tsx:90`, `studio-home` /
`studio-community-browse` tiles. Avatars — stay on the master: the `/c/`
hero (`character-hero-art.tsx:101,173` — up to ~500 css px; see §4.4),
`CharacterPortrait`'s lightbox `src` (an open view), the editor's large
preview, `character-sheet.tsx:237` (full portrait), card export, the
publish screen, OG.

The full list is `grep -rn "avatarPath\|characterAvatarUrl\|publicAvatarApi"
src --include='*.tsx'`; classify each hit by the CSS box it renders into.
A surface whose box is ambiguous takes the **larger** tier.

### 3.4 Downloads, OG and the publish screen stay on the master

- **Download controls** (`gallery-panel.tsx:498`, `studio-canvas.tsx:187`,
  `chat-image-mode.tsx:951`, `studio-library-modal.tsx:80`) keep `href =
  url` (the PNG master), so `imageDownloadName`'s `.png` stays truthful. This
  resolves design §5.6 ("is the full PNG ever a regular view?") as: **the
  master is served only as an explicit download**, never as a view. There is
  a provenance reason beyond the extension: `readValidatedImage`
  (`image-validation.ts:134`) hashes a raw upload and stores it verbatim when
  the sha256 is one of the user's generations — so a user who downloads
  their own image and re-uploads it as an avatar keeps publish eligibility
  **only if the download is the master's bytes**. A WebP download re-uploaded
  would be re-encoded as a foreign image and the publish gate would call it
  "unverified". If the owner later wants WebP downloads, that path breaks
  deliberately and `imageDownloadName` must take the extension from the
  object, not hardcode it. Found while reading, fix in
  passing: `src/components/community/lightbox-menu.tsx:89` is a bare `<a
  download>` with no filename (saves as the 64-char hash), contrary to
  `urls.ts:50–57`'s contract that every download control uses
  `imageDownloadName`.
- **OG** (`og.ts:127–131`) base64-embeds the master and hashes the bytes it
  is given for the explicit lookup — it stays on the master (§4.1 trap).
- **Publish screen** (`published-characters.ts:322`) classifies the exact
  bytes going public — master.

### 3.5 Optional backfill (owner's call; not required for correctness)

Pre-existing images (3 599 on dev) and avatars (3 447) have no derivatives;
the PNG fallback keeps every one of them working, so **nothing is required**.
The served-bytes win on existing content only arrives with a backfill:
`scripts/image-derivatives-backfill.ts` — iterate non-refused
`generated_image.hash` (distinct) and distinct **reachable**
`character_card.avatar_hash` (reachable = pointed at by a lineage's current
card, lineage history, a live `published_character`, a `chat.character_id`
pin or a `published_chat.character_card_id` pin — chats stay pinned to old
snapshots, so "current card" alone misses avatars that render every day);
for each, skip when `blobExists(derivedKey)`, else `getBlob` master → encode
→ `putBlob`; one image in memory at a time, concurrency 2 (libvips is
already pinned to 2 threads); `--dry-run` default, `--write`, `--only
images|avatars`; summary `{written, skipped, missingMaster, failed}`;
idempotent. It **never** deletes or rewrites a master, never writes
Postgres, never touches a persona table, and does not go behind a boot hook
(an operator runs it once per environment; on dev it is ~7 000 decodes,
tens of minutes on two cores, ≈ +1.2 GB on the host disk beside the 25 GB
`data/blobs`). It refuses to start below 10 GB free on that filesystem.
The 3 112 orphan `character_card.avatar_hash` values on dev with no master
(Session 1 suite residue) are unreachable and skipped; a REACHABLE card
with no master is `missingMaster`, counted and reported, never `failed`.

**On the owner's machine this is the step that delivers the win on existing
content** — every pre-existing character, chat and image is served from the
master until it runs — and it is the only bulk write of the session, so it
runs with `next dev` left up (the tmp-then-rename in `putBlob` keeps a
concurrent reader off a half-written file) and is proven afterwards by
re-hashing every master against its key (prompts file, Prompt 6 Part 2).

---

## 4. Invariants and traps

### 4.1 The identity key is the SOURCE hash — the one thing that breaks silently

An avatar's `character_card.avatar_hash` and a generated image's
`generated_image.hash` are the sha256 of the **master** bytes. Nothing in
this session may key a row, a URL or a lookup by a derivative's bytes.
Concretely:

- `putAvatar` returns `sha256(master)` before and after this change.
- `og.ts` `artFrom` hashes whatever bytes it receives. Feeding it a derivative
  makes `isExplicitGeneratedHash` return `false` and an explicit avatar renders
  **unblurred** on a public OG card. OG stays on the master, or is refactored
  to take the source hash explicitly — not both.
- The crossover `applyImageAsAvatar` copies `getBlob(image.hash)` — the
  master — and must keep doing so.
- `readValidatedImage`'s verbatim branch (an upload whose sha256 is one of the
  user's generations) is still matched against master bytes — a user
  re-uploading a downloaded WebP view is correctly treated as a foreign
  upload (re-encoded, not provenance-eligible). That is by design.

### 4.2 Copy semantics survive — and so does the legal hold

`deleteBlobIfUnreferenced` grows to delete the view key and **still deletes
no `.avatar*` key**. Extend the existing guard (`image-tests.ts:414–472`) so
it writes all five objects and asserts: PNG, tile and view gone; `.avatar`,
`.avatar160`, `.avatar400` intact at their written lengths. The view key is
deleted under the SAME `activeHoldForHash` check that already guards the
PNG and tile (`store.ts:122`) — this session adds no new destructive door,
so `legal-hold.test.ts`'s door list is unchanged; the backfill (§3.5) only
writes.

### 4.3 Same authorization, same 404 family

A derivative flag changes which object is streamed and nothing else. The
owner / public / 404 branches of `/img/[hash]`, `withUser` on `/api/avatars`,
`isCardPublished` on `/api/public-avatars` and `proxy.ts`'s allowlists are
untouched. A missing derivative is **not** a reported error (it is the
normal state of every pre-cutover object); a missing master still is
(`images.serve` / `avatars.serve`).

### 4.4 Open decisions for the owner (state the assumption, proceed)

1. **Downloads keep the PNG master** (§3.4). Assumed unless told otherwise.
2. **The `/c/` hero and other ≥ 400 css px avatar surfaces stay on the
   master.** A third avatar tier (~1200) is possible with the same machinery
   but is not in this requirement; add it if the hero's transfer size is
   measured as a problem.
   **Decided 2026-10-19, after Prompt 6 measured it:** the spotlight master
   was 3.3 MB of a 3.7 MB logged-out Discover load, so `AVATAR_VIEW_WIDTH =
   1200` joined `AVATAR_SIZES` (`<hash>.avatar1200`, `?s=1200`, width-based
   like the other two) and the Discover spotlight, the `/c/` hero + phone
   banner and the chat art headers request it; avatar lightboxes, downloads,
   email, OG and the publish screen stay on the master. Branch
   `feat/avatar-view-tier`.
3. **Backfill now or later** (§3.5). Assumed: ship the derivatives first,
   run the backfill as a separate step per environment.
4. **Tile quality.** The tile stays q78; new derivatives default to q85
   (view) and the tile's band for avatars. Changing the tile's quality or
   width is out of scope.

### 4.5 Fragility guards that apply (CLAUDE.md)

- Single-source constants (rule 3): widths, qualities and suffixes are named
  once in `blobs.ts` / the derivative module; URL params once in `urls.ts`;
  the test mirror `scripts/lib/test-avatars.mjs` has its own
  `AVATAR_SUFFIX` by design (bare-node) — if it learns derivative suffixes,
  they are `ponytail:`-noted mirrors like the existing one.
- One wire declaration (rule 11): `viewUrl` is added to
  `GeneratedImageViewSchema` and nowhere else.
- Closed sets (rule 5): the avatar size param is a zod enum of the two
  widths, not a free integer.
- `sharp` only via `@/lib/images/sharp` (lint-enforced).
- Rule 13: a failed derivative never renders as "no image" — the fallback is
  the master, and the master's miss is the only 404.
- `ph-no-capture`: the lightbox already carries it (`image-lightbox.tsx:293`);
  no new surface renders user content, so nothing new to mark.
- Thumbnail strips (rule 18): the reading-order and shared-cell rules are
  untouched; only `src` values change. `npm run test:image-strips` must stay
  green.

### 4.6 Test cleanup must sweep derivatives

`wipeTestFootprint`'s `avatarHashPrefix` (`scripts/lib/test-cleanup.mjs`) and
`removeAvatarBlobsWithPrefix` (`scripts/lib/test-avatars.mjs:42`) match files
by `endsWith(".avatar")`; `scripts/lib/visual-flow.ts:189` removes exactly
`<hash>.avatar`. Once `putAvatar` also writes `.avatar160` / `.avatar400`,
each sweep must match `.avatar` **and** `.avatar\d+`, or `test:db-residue`'s
blob-dir counterparts and the visual fixture dir accumulate residue. Seeded
fixtures that bypass `putAvatar` (`test-avatars.mjs`, `seed-visual-fixtures`)
need no derivatives — they fall back.

### 4.7 Pitfalls found in the read (each one is a wrong-but-green outcome)

1. **A cached fallback outlives the backfill.** `/api/avatars` answers
   `immutable` for a year. The first request for `?s=160` against a
   pre-backfill avatar serves the master; if that response carries
   `immutable`, that browser keeps the 6 MB master under the derivative URL
   until the cardId changes. Cloudflare has the same problem for a day on
   the public route (acceptable — bounded). Fix is in §3.2: the fallback
   response is bounded, the real derivative is immutable. Test it: request
   `?s=160` on an avatar with no derivative → `max-age=3600`, no
   `immutable`; write the derivative → `immutable`.
2. **One `src` feeding both the thumb and the lightbox.** `CharacterPortrait`
   (`src/components/character-portrait.tsx:84,140`) renders the grid art from
   `src` AND opens the lightbox on `gallery?.urls[i] ?? src`. Switching the
   library grid (`library-grid.tsx:137`) to `?s=400` without splitting the
   prop puts a 400 px upscale in the full-screen viewer — visually worse than
   today, and `test:visual` cannot tell. Any component that takes one URL for
   two tiers needs a second prop (`lightboxSrc`, or `gallery.urls` built from
   the master/view) — check `CharacterPortrait`, `discover-card.tsx:121`'s
   `frames`, `build-ready-portrait.tsx`, `portrait-painting.tsx`. The
   already-split ones (`gallery-panel.tsx:163–164` src/thumb,
   `character-hero-art.tsx:90,218`) are the pattern.
3. **The byte deleter and the purge are two lists that must agree.**
   `store.ts:124` and `purge.ts:27` each enumerate an image's objects/URLs by
   hand. Adding the view to one and not the other leaves either an orphan
   object in R2 forever or a removed image alive at the edge for a day. The
   `test:images` purge check (`:586–589`) and the deleter guard (`:414–472`)
   both have to grow in the same change; better, derive both lists from ONE
   `imageObjectKeys(hash)` in `blobs.ts`.
4. **Two lossy hops for a JPEG upload.** An uploaded JPEG is re-encoded to
   PNG (lossless, no loss) and then to WebP (one loss) — two lossy generations
   in total, counting the user's own JPEG. Within §3's quality argument at
   q80+, but it is why the avatar derivatives should not go below the tile's
   q78; a crossover avatar (PNG from the provider) has exactly one.
5. **The backfill hashes nothing.** `scripts/image-derivatives-backfill.ts`
   writes derived keys from the master and must never call `putAvatar` (which
   would mint a key from derivative bytes) or `putBlob(hash, …)` with
   re-encoded bytes. It imports `sharp` from `@/lib/images/sharp` so the
   2-thread cap holds (the lint rule exempts `scripts/`; the knob matters more
   there, not less).
6. **A derivative request must not double-report a missing master.**
   `fetchAvatar` reports `avatars.serve` when the master is gone; a card with
   no object requested at `?s=160` and again at full size is one
   inconsistency, not two issues. Report once per request as today; the
   derivative miss itself is never reported.
7. **The avatar routes force `image/png` in three places** (`characters.ts:1104`,
   both route files). Missing one leaves a WebP body labelled PNG with
   `nosniff` — browsers still decode it (they sniff image bytes regardless of
   `nosniff` for `<img>`), so it renders and every test that checks only the
   status passes. The route tests must assert `Content-Type` per size.
8. **The edge cache key must include the query string — and nothing in the
   repo says it does.** Every derivative is selected by `?tile=1` / `?view=1`
   / `?s=`. Cloudflare's default caching level ("Standard") keys on the full
   URL, but "Ignore Query String" is one zone setting away, and
   `docs/operations/cloudflare.md` records neither the level nor a cache
   rule. Under "ignore", a tile request could poison the master's edge entry
   for a day (a 400 px WebP served as the full image, with the wrong
   `Content-Type`) — the existing `?tile=1` already carries this exposure
   unverified. Before this ships to staging: read the zone's caching level
   (dashboard or `GET /zones/:id/settings/cache_level`), confirm "standard"
   or a cache rule that keeps the query string, and **write it into
   `cloudflare.md`** as a load-bearing setting.
9. **Email cannot take WebP.** `src/lib/email/templates.ts:61,162` embeds
   `publicAvatarApi(cardId)` at 56 px, fetched by the mail client with no
   session. Outlook for Windows (and some webmail proxies) do not render
   WebP, so the email avatar **stays on the master URL** (no `?s=`). That
   leaves a ~6 MB fetch per character row per email — acceptable at today's
   volume; the fix, if it ever matters, is a small PNG derivative
   (`.avatar160` encoded as PNG for this one consumer), not WebP. `og:image`
   is unaffected: it always points at our own `/og/` renderer
   (`lib/community/urls.ts:288`), which emits PNG.
10. **The derivative is not a row.** No column, no schema change, no
    `params` field records that a derivative exists or its dimensions (design
    §5.1 ruled out dims/content-type columns). Existence is answered by the
    object store (`blobSize`) and nothing else, so the DB and the store can
    never disagree about it.

---

## 5. Resource impact

Per delivered image on one core, 1248×1824 source (design §6.1): decode
~150–250 ms (already paid for `withDecodedDims`), view encode ~100–180 ms,
tile ~40 ms (exists), avatar derivatives ~10 + 40 ms when picked as a
portrait. ≈ 0.5 s CPU and 40–60 MB transient per delivery, bounded by
`CHAR_IMAGE_MAX_CONCURRENT` (16) and in practice by provider latency, with
libvips capped at 2 threads. Storage: ~+300 KB (view) + ~40 KB (tile, exists)
per image, ~+55 KB per avatar → ≈ +1.2 GB for dev's current content, R2 at
$0.015/GB-month. Serving: open views drop from ~6 MB to ~300 KB, peek
avatars from ~6 MB to ~15 KB; the public tiers are `public, max-age=86400`
so Cloudflare serves them once per day per URL.

---

## 6. Tests (both paths — happy and failure/security)

- **Unit (vitest):** the view encoder — output decodes as WebP, long edge
  ≤ 1200, a 832×1216 input is not enlarged on the short edge, a 1024² input
  lands at ≤ 1200 either way, output smaller than input; the avatar
  encoders — width exactly 160 / 400 for a wider source, unchanged width for
  a narrower one (`withoutEnlargement`). Key builders: `viewKey("not-a-hash")`
  throws; `BLOB_KEY_RE` accepts `.view`, rejects `.view1`, `.tile160`,
  `.viewx`.
- **`npm run test:images` (DB-booted, run alone):** mirror the `?tile=1`
  block (`image-tests.ts:636–657`) for `?view=1` — owner 200 `image/webp`,
  distinct from the PNG, `nosniff`, PRIVATE bounded cache; another user 404;
  stored minor 404; refused 404; cookie-less 404; row-without-bytes 404;
  **no view stored → PNG fallback with `image/png` and exact bytes**; both
  flags → tile. `seedImage` grows a `view` option like `tile` (`:302,310`).
  Purge returns **three** URLs per hash (`:586–589`). `deleteBlobIfUnreferenced`
  removes PNG + tile + view and keeps all avatar keys (`:414–472`, `:1519`).
- **`npm run test:character-store`:** `putAvatar` writes the master
  verbatim (returned hash = sha256 of input, master bytes equal input) plus
  `.avatar160` and `.avatar400` as WebP at the expected widths; the §10.3
  crossover still passes `avatarIsGenerated` for the owner and fails for
  another user; `isExplicitGeneratedHash` follows the source row; deleting
  the source image (`deleteUserImage`) leaves all three avatar objects;
  `fetchAvatar(cardId, 160)` streams WebP with the right content type;
  **derivative missing → master with `image/png`**; a bad `?s=` value →
  master.
- **Routes:** `/api/avatars/<cardId>?s=160` signed-in 200 `image/webp` + the
  immutable private headers, logged-out 401 (not 200); the same URL on an
  avatar with no derivative → 200 `image/png`, `max-age=3600`, **no
  `immutable`** (§4.7 pitfall 1); `/api/public-avatars/<cardId>?s=400`
  logged-out 200 `public, max-age=86400`; unpublished → 404 for every size;
  `?s=999` → the master.
  `npm run test:route-guard` (routes changed), `npm run test:2fa` is not
  affected (no auth change) but `test:guards` runs anyway.
- **Static:** `npm run typecheck`, `npm run lint`, `npm run test:guards`
  (includes `test:image-strips`, `test:upload-seam`, `test:community-urls`).
  `npm run test:db-residue` last after any DB suite.
- **The other booted suites that exercise the changed seams**, one at a
  time, never in parallel with each other or with `test:images`:
  `test:studio` (studio turns deliver through `deliverRenderedImage`, so
  every studio render now writes a view) and `test:creator-build` (the
  creator's first portrait applies an avatar through the crossover, so every
  build now writes avatar derivatives inside the portrait gate's 150 s
  budget). Both must stay green with no timing change worth noting; a dev
  `next dev` sharing the DB makes `test:studio` flaky (Session 1 Prompt 6) —
  run it on a scratch DB if it fails.
- **Record the numbers**, before and after, in §Leftovers: bytes transferred
  for one lightbox open, one Discover first load, one chat room with 30
  replies, one `/c/` page; the `data/blobs` size delta on dev after the
  optional backfill. The "done when" thresholds are only meaningful next to
  the before.
- **Visual:** `npm run test:visual` for the open-view surfaces, Discover,
  `/c/`, `/characters`, the chat room and the studio. A WebP q85 render is
  **not** pixel-identical to the PNG, so the gate will flag genuine but
  expected diffs on image pixels; accept them deliberately per
  `docs/testing/visual-regression.md` (never bulk), and treat any layout
  diff as a regression. Session 1 left the baselines stale against `main`;
  re-baselining first is its own step.
- **Browser pass (`/browse`, own port + own `NEXT_DIST_DIR`):** Network panel
  on a lightbox open shows the `?view=1` request as `image/webp` and the
  transfer under 300 KB; a Discover reload shows avatar requests with `?s=400`
  and peek rows with `?s=160`, each under 20 KB; a chat room's reply avatars
  are WebP. **Error path:** on a scratch `CHAR_BLOB_DIR`, remove one image's
  `.view` object → the lightbox still renders it (PNG fallback, no console
  error, no reported error); remove an avatar's `.avatar160` → the peek row
  still renders from the master. Download an image → a `.png` named by
  `imageDownloadName`, bytes = the master.

---

## 7. Rollout

**The environment this is for is the owner's dev machine** (months of real
work; staging and prod hold no customers). There the whole session is: merge
each step, keep `next dev` running, run the §3.5 backfill once with the disk
check, and prove by re-hashing that no master changed. Nothing under
`data/blobs` is deleted, moved or re-encoded; the only new files are
derivative objects beside their masters; Postgres is read-only for the
session (no migration, no column, no boot hook).

Elsewhere: no new env var, no destructive statement. The change is additive
and backward compatible in both directions: an old server ignores the new
objects, a new server falls back to the old ones. Deploy order between
environments does not matter. Per environment, optionally run
the §3.5 backfill after deploy. Session 1's open blocker still stands and
gates **prod** for this session too: prod has no `CHAR_R2_*` configured and R2
is in no backup (prompts file §Leftovers › Prompt 4) — nothing in this
session changes that, and a prod deploy of any post-Session-1 `main` is
blocked on it regardless.

---

## 8. Docs to update in the same change

- `src/lib/images/blobs.ts` module comment (the derived-objects list),
  `tiles.ts`/`derivatives.ts` header, `urls.ts:35–38` (which consumers use
  which flag), `store.ts:109` comment (three objects deleted).
- `docs/architecture/community.md` §3.3 (the serving tiers and cache
  policies), `docs/architecture/data-storage.md` §3/§7 (object kinds per
  hash), `docs/operations/backups.md` only if the backfill script lands.
- `docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md`
  §8 Session 2 — tick the boxes, record what was measured.
- `docs/operations/cloudflare.md`: the zone's caching level / cache-key rule
  for query strings, once verified (§4.7 pitfall 8) — a load-bearing setting
  three derivative flags depend on.
- This file: §11.3 Status and §11.4 Leftovers at each step's close-out.

---

## 9. Done when

- Every `/img/[hash]` open view transfers **< 300 KB** (`image/webp`) and
  every peek-row avatar **< 20 KB**, measured in the browser against a
  verification server on real dev data, with the PNG fallback proven on a
  removed derivative.
  **Measured 2026-10-19 (Prompt 6, post-backfill):** open view 134 300 B
  (`image/webp`, 821×1200); the 71-message room's reply avatar 3 350–9 370 B
  (one `?s=160` request for 34 `<img>`); Discover tiles max 46 854 B; fallbacks
  proven on a scratch server (removed `.view` → PNG `max-age=3600`, removed
  `.avatar160` → PNG `max-age=3600`, 0 reports).
- Every pre-existing image and avatar renders exactly as before whether or
  not the backfill has run (zero 404s on the Session 1 characters and chats:
  refs `828yyvxpqt6z`, `mwts8xezcvaw`, `5zkwnvvfzswy`, `xj72y9p8xpw3`,
  `a8v2438n4zty`; chats `66h6hens5uc5`, `9w9cgwyybam7`).
  **Measured:** 0 404s and 0 console errors on all five editors, both chats
  (scrolled to top, gallery open), `/characters`, Discover and both `/c/` pages,
  at 1280 and 390 px coarse, before and after the backfill; 6 990 masters
  re-hash to their keys (0 mismatches).
- `putAvatar`'s returned hash and the master bytes are byte-identical to
  today's for upload, import and crossover; `avatarIsGenerated` and
  `isExplicitGeneratedHash` behave identically (suite-proven).
  **Measured:** upload → `avatar_hash` = sha256(`.avatar`); crossover →
  `avatar_hash` = the generation hash; `test:character-store` 103/0.
- The byte deleter removes PNG + tile + view and no avatar object; the edge
  purge names three URLs per hash.
  **Measured:** studio delete → master + tile + view gone, all three avatar
  objects intact and serving; `test:images` 401/0.
- No surface listed in §3.3 fetches a master it does not display at open
  size; downloads, OG and the publish screen still read the master.
  **Measured:** studio and `/i` downloads are the PNG master (sha256 == hash,
  named by `imageDownloadName`); the email `<img src>` is the bare public URL.
- `typecheck`, `lint`, `test:guards`, `test:images` (alone),
  `test:character-store`, `test:route-guard`, `test:db-residue` green;
  `test:visual` diffs on image pixels accepted deliberately, none on layout.
  **Measured:** all green on 2026-10-19 with no dev server sharing the DB
  (`test:studio` 215/0 on a scratch DB); the narrow visual gate shows only
  Prompt 5's pre-existing stale-baseline failures (0 new) and the open-view
  surfaces pass. Logged-out Discover cold load: 5.26 MB page, 3.67 MB avatars
  of which 3.32 MB is the spotlight master (14 tiles = 347 KB) — vs the §0
  30.9 MB; `data/blobs` +313 MB after the backfill.

---

## 10. Out of scope

Persona avatars (`persona.avatar_blob`, `published_persona_version.avatar_blob`
— 198 bytes, `bytea`, per-row columns; same shape later); a card-export
route (PNG + `tEXt` chunk at export time — a constraint, not a session);
changing the tile's width/quality; a ≥ 1200 avatar tier; a PNG email
derivative; on-the-fly CDN resizing; AVIF; re-encoding any existing master;
the saturation telemetry (design Session 3); provider dimensions and
`MAX_OUTPUT_EDGE`.

---

## 11. Execution

**Paste-ready prompts** (model, effort and slash command per prompt, the
close-out contract, and the running Status/Leftovers record):
[`image-derivatives-prompts-2026-10-18.md`](./image-derivatives-prompts-2026-10-18.md).
Its six prompts map onto the steps below as 1 = A+B, 2 = C, 3 = D, 4 = E,
5 = F, 6 = G.

### 11.1 Suggested cut (each step leaves `main` green and every surface working)

- [x] **A. Store + encoders.** `viewKey`, `VIEW_*`, `avatarKey(hash, width)`,
      the regex, `imageObjectKeys(hash)`; the encoders in the one derivative
      module; vitest for encoders and key builders. No caller yet.
- [x] **B. Generated-image view.** `putView` in delivery; `?view=1` in
      `/img/[hash]`; `imageViewPath/Url`; `viewUrl` on `GeneratedImageView`
      and its three builders; deleter + purge grow (pitfall 3);
      `test:images` additions (view block, purge = 3, deleter guard).
- [x] **C. Open views switch** to `viewUrl`; the seven master-fetching thumbs
      switch to `tileUrl` (§3.3 second table); the `lightbox-menu` download
      gets its filename. Browser pass on each surface.
- [x] **D. Avatar derivatives.** `putAvatar` writes `.avatar160`/`.avatar400`;
      `fetchAvatar(cardId, size)` + both routes (content type per object, the
      bounded fallback header); `?s=` URL helpers; test-sweep globs (§4.6);
      `test:character-store` + route checks.
- [x] **E. Avatar surfaces switch** per the §3.3 tier lists, splitting any
      single-`src` component first (pitfall 2). Browser pass incl. a chat
      room, Discover, `/characters`, the studio.
- [x] **F. Cloudflare check + docs** (pitfall 8; §8). Visual gate with
      deliberate acceptance.
- [x] **G. Optional backfill script**, run on dev, numbers recorded.

A and B+C can be one session; D+E another; F closes. Cutting it finer than
that buys nothing — every step above is independently deployable.

### 11.2 Contract (the Session 1 contract, restated)

1. **Branch first**: `git switch -c feat/image-derivatives-<step>` from an
   up-to-date `main`; never commit on `main`.
2. **Zero data loss, zero breakage.** This session has no destructive step.
   The only `deleteBlob` call that may change is the one inside
   `deleteBlobIfUnreferenced`, and only to add the view key. No `DELETE`,
   `DROP`, `TRUNCATE` or `rm` under `data/`. A verification server shares
   the dev DB and `data/blobs` and must never mutate them destructively;
   anything destructive (removing a derivative to test the fallback) runs
   on a scratch `CHAR_BLOB_DIR`.
3. **The identity key is the source hash** (§4.1). Never re-encode before
   hashing; never key anything by a derivative's bytes.
4. **Verify by running** (`npm run typecheck`, never bare `npx tsc`; `lint`;
   `test:guards`; the named suites; `test:db-residue` last). Booted suites
   never in parallel. Leave the running `next dev` alone; a verification
   server gets its own port and `NEXT_DIST_DIR`; never `next build` against
   the live `.next`.
5. **Dev DB access**: `docker exec -i char-postgres psql "<DATABASE_URL from
   .env.local with 127.0.0.1:55432 replaced by localhost:5432>"`; Postgres
   runs under Colima.
6. **Report honestly**: what ran, what passed, what was not tested. Never
   "perfect".
7. **Close out, in this order**: tick the step in §11.1 and add a `### Step
   <x>` entry under §Leftovers (file:line, absolute dates, "none" if none);
   commit via the `git-committer` agent in small Conventional Commits with
   the doc edit last; `git switch main && git merge --no-ff <branch>`;
   `npm run typecheck && npm run lint && npm run test:guards` on `main`; do
   **not** push `staging` (it auto-deploys) until pitfall 8 is verified and
   written down; delete the branch.

### 11.3 Status

| step | status |
| --- | --- |
| A — store + encoders | ✅ 2026-10-18 (Prompt 1) |
| B — generated-image view | ✅ 2026-10-18 (Prompt 1) |
| C — open views + master-fetching thumbs | ✅ 2026-10-18 (Prompt 2) |
| D — avatar derivatives + routes | ✅ 2026-10-18 (Prompt 3) |
| E — avatar surfaces | ✅ 2026-10-19 (Prompt 4) |
| F — Cloudflare check + docs + visual | ✅ 2026-10-18 (Prompt 5) |
| G — backfill (optional) | ✅ 2026-10-19 (Prompt 6) |

### 11.4 Leftovers

Each step appends its own entry: anything skipped, deferred, flaky or
discovered; the before/after numbers from §6; file:line references;
absolute dates.

### Steps A + B (Prompt 1, 2026-10-18)

See `image-derivatives-prompts-2026-10-18.md` §Leftovers › Prompt 1 for the
full record. Headlines: the view of a real 1248×1824 master is 55–109 KB
(1.2–2.1 % of the PNG), far under this document's ~300 KB estimate; a fourth
`GalleryTile` builder lives at `src/app/(public)/u/[handle]/profile-tabs.tsx:235`;
`derivatives.ts` is the one derivative module (renamed from `tiles.ts`).

### Step C (Prompt 2, 2026-10-18)

See `image-derivatives-prompts-2026-10-18.md` §Leftovers › Prompt 2 for the
full record and the per-surface tier table. Headlines: one lightbox open
138.9 MB → 1.76 MB; Discover first load unchanged here (avatars are step E);
five master-fetching surfaces beyond §3.3's table also switched (mobile
gallery door, studio mobile viewer, `/c/` Gallery grid, sidebar "YOUR
LATEST", cast Ready card); the two live published images on dev had no tile,
so step G's backfill should cover tiles as well as views.

### Step D (Prompt 3, 2026-10-18)

See `image-derivatives-prompts-2026-10-18.md` §Leftovers › Prompt 3 for the
full record. Headlines: a real creator avatar's derivatives are 5.3 KB (160)
and 33.9 KB (400) against a 4.3 MB master; `fetchAvatar` / `fetchPublicAvatar`
return an `AvatarStream` object (content type + `derived`) rather than a
`Response`, and `og.ts` was the fourth reader that had to follow; the
pre-backfill fallback on `/api/avatars?s=` is `private, max-age=3600`;
`test:creator-build` timing unchanged (12.5 s); two suites with hand-rolled
avatar deletes (`creator-build-tests`, `image-tests`' `/portrait` render) were
leaving derivatives and now sweep all objects; `test:studio` still does not
(§4.6 follow-up).

### Step E (Prompt 4, 2026-10-19)

See `image-derivatives-prompts-2026-10-18.md` §Leftovers › Prompt 4 for the
full record and the per-surface tier table. Headlines: wire shapes keep the
MASTER URL and the rendering box applies the tier (`avatarSized`, the
convention written in `api-urls.ts`); the widths live in the pure
`lib/images/avatar-sizes.ts`; `CharacterPortrait.lightboxSrc` is pitfall 2's
split. A 71-message chat room's reply avatars went 1 998 273 B → one 3 066 B
WebP; logged-out Discover first load 39.5 MB → 6.64 MB (3.3 MB of it the
spotlight's master, the next candidate for a view-sized avatar tier — §4.4
(2)); every pre-backfill surface falls back to the PNG with `max-age=3600`
and a missing master still reports exactly once per request.

### Step F (Prompt 5, 2026-10-18)

See `image-derivatives-prompts-2026-10-18.md` §Leftovers › Prompt 5 for the
full record (the 19-row finding table). Headlines: **the Cloudflare cache key
includes the query string (caching level "Standard", measured on a static
chunk) and `/img/*` + `/api/public-avatars/*` are not edge-cached at all today
(`cf-cache-status: DYNAMIC` on prod and staging)** — recorded as load-bearing
in `docs/operations/cloudflare.md`, so `main` may go to staging; every §4
invariant held under the greps and the sabotage proof; three small review
fixes (the three builders spread `imageTierUrls`, the character sheet's two
avatar requests became one, the chat image-mode Download got its filename);
six pre-existing `scripts/` files still import `sharp` directly (🟡, outside
the range); the pre-backfill double-GET on `?s=` stays by §2 (2) until step G.

### Step G (Prompt 6, 2026-10-19)

See `image-derivatives-prompts-2026-10-18.md` §Leftovers › Prompt 6 for the
full record (the per-part tables). Headlines: `scripts/image-derivatives-backfill.ts`
(`npm run images:derivatives:backfill -- --write`) ran on dev — avatars 3 324
written / 61 skipped / 0 missing masters / 1 failed (a 2-byte suite-fixture master
sharp cannot decode), images 3 538 / 66 / 0 / 0 (incl. 174 missing tiles), 95 s +
127 s, a second `--write` writes 0; `data/blobs` **+313 MB** (not +1.2 GB — a view
is 50–135 KB); **every one of the 6 990 masters re-hashes to its key (0
mismatches)**, 0 masters appeared, moved or vanished. Logged-out Discover cold:
14 tiles = 347 KB + the 3.3 MB spotlight master (§4.4 (2), still the owner's
call); reload → 0 image requests; one open view 134 KB; a 71-message room's 34
reply avatars → ONE 160 px request; zero 404s on the Session 1 refs; every error
path reports exactly once per request. Dev suites all green when no dev server
shares the DB (a running `next dev`'s worker steals `test:images`/`test:studio`
jobs — the one new 🟡). Staging/prod: run the backfill in the app container after
the deploy; prod still blocked on `CHAR_R2_*`.

---

*Written 2026-10-18 from source at `e368809b9`. Companion:
`image-storage-format-and-avatar-store-2026-10-18.md` (the analysis),
`avatars-to-r2-prompts-2026-10-18.md` (Session 1's execution record and the
close-out contract this session reuses).*
