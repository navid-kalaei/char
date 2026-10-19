# Image derivatives (WebP): the session prompts (2026-10-18)

Executes [`image-derivatives-webp-2026-10-18.md`](./image-derivatives-webp-2026-10-18.md)
(the requirement — read its §0 for the intent, §3 for the design, §4 for the
traps). Six prompts, run in order, each in a **fresh** Claude Code session.
Every prompt is self-contained: paste it as the first message. Each one
leaves `main` green, ticks its own row in §Status, writes its leftovers in
§Leftovers, commits, and merges into `main`.

**The owner's rule (carried over from Session 1, 2026-10-18): zero data loss,
zero breakage, on every environment and especially the local machine.** This
session is additive — new derived objects beside untouched masters, every
read falling back to what exists today — so no prompt contains a destructive
step against real data. The design decision every prompt protects: **the
identity of an image or avatar is the sha256 of its MASTER bytes**
(`generated_image.hash`, `character_card.avatar_hash`); no derivative's bytes
ever become a key, a hash, or a provenance lookup.

## Before Prompt 1 — the owner's two inputs

1. **Three defaults to confirm or override** (requirement §4.4): downloads
   stay the PNG master; the `/c/` hero and other ≥ 400 css px avatar surfaces
   stay on the master; the backfill is a separate later step (Prompt 6). The
   prompts below assume the defaults. If you change one, edit the affected
   prompt before pasting it.
2. **Cloudflare's cache key.** Every derivative is selected by a query flag
   (`?tile=1`, `?view=1`, `?s=160`). Read the zone's caching level
   (dashboard → Caching → Configuration, or
   `GET /zones/<id>/settings/cache_level`) and note whether it is "standard"
   (full URL incl. query string) or a cache rule keeps the query string.
   Write the answer into the blank in Prompt 5 before pasting it. Nothing
   pushes to `staging` before this is known (requirement §4.7 pitfall 8).

## Status

| # | prompt | model | effort | slash command | status |
| --- | --- | --- | --- | --- | --- |
| 1 | Store keys, encoders, the generated-image view end to end | Fable 5.1 | high | `/feature` | ✅ 2026-10-18 |
| 2 | Switch the generated-image surfaces (open views → view, master-fetching thumbs → tile) | Opus 5.5 | medium | `/feature` | ✅ 2026-10-18 |
| 3 | Avatar derivatives: store, routes, URL helpers, test sweeps | Fable 5.1 | high | `/feature` | ✅ 2026-10-18 |
| 4 | Switch the avatar surfaces (split single-`src` components first) | Opus 5.5 | medium | `/feature` | ✅ 2026-10-19 |
| 5 | Review against the requirement, Cloudflare + docs, visual gate | Fable 5.1 | high | `/code-review high` | ✅ 2026-10-18 |
| 6 | Backfill on dev + final end-to-end verification | Opus 5.5 | high | `/qa-only` | ✅ verified — 4 leftovers, 2026-10-19 |

Model ids: Fable 5.1 = `claude-fable-5-1`, Opus 5.5 = `claude-opus-5-5`.

## How to run a prompt (the same four steps every time)

1. **Fresh session.** Open a new Claude Code session in the repo (or `/clear`
   in the current one). Never run two prompts in one session.
2. **Model.** Type `/model` and pick the model named in the prompt's RUN box.
3. **Effort.** Type `/config`, set the reasoning effort to the value in the
   RUN box, close the panel.
4. **First message.** Type the slash command from the RUN box, then a space,
   then paste **everything between the `▼ COPY FROM HERE` and `▲ COPY TO
   HERE` markers** (the whole grey box), then send. For Prompts 5 and 6 the
   RUN box says to paste the box alone as the first message — the pasted
   text tells the agent which review/QA command to run and on what.

The agent reads this file itself and will tick its own row in §Status and
write §Leftovers when it is done. You read §Leftovers afterwards; if an
entry says "blocked", "STOP" or "🔴", resolve it before pasting the next
prompt.

## The environment that matters is the owner's machine

Staging and prod have no customers; **the dev machine holds months of real
work** — 3 599 generated images, 3 447 character avatars, their chats and
characters, all under `data/blobs` (25 GB on 2026-10-18) and the dev
Postgres under Colima. Every prompt treats it as production data:

- **Nothing is deleted, moved, renamed or re-encoded under `data/blobs`.**
  The only files any prompt creates there are NEW derivative objects
  (`<hash>.view`, `<hash>.avatar160`, `<hash>.avatar400`) written by
  `putBlob`'s tmp-then-rename beside their untouched masters. A master's
  bytes and name never change; Prompt 6 proves it by re-hashing every one.
- **Disk.** Derivatives add ≈ +1.2 GB to `data/blobs` (host disk, NOT the
  Colima VM — the VM filled to 100 % in Session 1 and PANICked Postgres;
  this session writes nothing into the VM). Every prompt that writes
  derivatives in bulk (Prompt 6, and the first `test:images` run after
  Prompt 1) checks `df -h .` first and STOPS below 10 GB free.
- **The running `next dev` stays up** throughout (CLAUDE.md: never kill it).
  Derivative files appear beside masters while it serves; the atomic rename
  means it never streams a half-written object. Verification servers get
  their own port and `NEXT_DIST_DIR`. The only server that may see a removed
  object is a scratch one on a scratch `CHAR_BLOB_DIR` (error-path tests).
- **Postgres is read-only for this session.** No migration, no new table or
  column, no row written by any prompt except the suites' own test rows
  (swept by `wipeTestFootprint`) and the characters/images the browser
  passes create on purpose.
- **Backfill order on dev:** `--only avatars` first (the visible win —
  Discover, the chat transcript), then `--only images`; each is `--dry-run`
  before `--write`, and a second `--write` must write 0.

Staging/prod: no migration, no env var, no boot hook; any `main` after any
prompt deploys in any order (an old server ignores new objects, a new one
falls back). Session 1's blocker still gates **prod** (`CHAR_R2_*`, R2 in no
backup — `avatars-to-r2-prompts-2026-10-18.md` §Leftovers › Prompt 4). The
backfill is run by hand per environment, when and if anyone cares.

## Contract (every prompt obeys this; it is repeated inside each prompt)

1. **Branch first.** `git switch -c feat/image-derivatives-<n>` from an
   up-to-date `main`. Never commit on `main` directly.
2. **Zero data loss, zero breakage.** Nothing deletes, truncates, overwrites
   or re-encodes a stored master, a row, or anything under `data/`. The ONE
   `deleteBlob` site that may change is inside `deleteBlobIfUnreferenced`
   (`src/lib/images/store.ts`), and only to add the view key. A verification
   server shares the dev database and `data/blobs` and must never mutate
   them destructively; an error-path test that removes a derivative runs on
   a scratch `CHAR_BLOB_DIR` (and, if it needs rows, a scratch database).
3. **The identity key is the source hash.** `putAvatar` returns
   `sha256(master bytes)`; `deliverRenderedImage` keys the PNG by its own
   sha256; a derivative is written under `<hash>.<suffix>` from those bytes
   and nothing is ever hashed, keyed or looked up by a derivative's bytes.
4. **Verify by running, not by reading.** `npm run typecheck` (never bare
   `npx tsc`), `npm run lint`, `npm run test:guards`, the named suites, then
   `npm run test:db-residue` last. Booted suites (`test:images`,
   `test:studio`, `test:creator-build`) never run in parallel with each
   other. Leave the running `next dev` alone; a verification server gets its
   own port and its own `NEXT_DIST_DIR`; never `next build` against the
   live `.next`. Every `sharp` import under `src/` goes through
   `@/lib/images/sharp` (lint-enforced) — and under `scripts/` too, by
   choice, so the 2-thread cap holds.
5. **Dev DB access**: `docker exec -i char-postgres psql "<DATABASE_URL from
   .env.local with 127.0.0.1:55432 replaced by localhost:5432>"`. Postgres
   runs under Colima (`colima start` if the container is down).
6. **Report honestly**: what ran, what passed, what was not tested. Never
   "perfect".
7. **Close out, in this order:**
   1. Edit THIS file: tick the prompt's row in §Status (`☐` → `✅ <date>`)
      and add a `### Prompt <n>` entry under §Leftovers — anything skipped,
      deferred, flaky or discovered, with file:line and absolute dates;
      "none" if none. Tick the matching step in the requirement's §11.3.
   2. Commit with the `git-committer` agent (Agent tool,
      `subagent_type: "git-committer"`), small Conventional Commits; the doc
      edit goes in the last commit.
   3. `git switch main && git merge --no-ff feat/image-derivatives-<n>` then
      `npm run typecheck && npm run lint && npm run test:guards` ON `main`.
      Do NOT push `staging` (it auto-deploys) before Prompt 5 has recorded
      the Cloudflare answer. Pushing `main` is allowed.
   4. Delete the branch.

---

## Prompt 1 — Store keys, encoders, the generated-image view end to end

| RUN BOX — Prompt 1 | |
| --- | --- |
| 1. Session | fresh session (`/clear`) |
| 2. `/model` | **Fable 5.1** (`claude-fable-5-1`) |
| 3. `/config` → effort | **high** |
| 4. First message | type **`/feature `** then paste the box below, send |

**▼ COPY FROM HERE ▼**

```
Read docs/roadmap/engineering/image-derivatives-prompts-2026-10-18.md §Contract
and docs/roadmap/engineering/image-derivatives-webp-2026-10-18.md §0, §1, §2,
§3.1, §4.1–4.3, §4.7 (pitfalls 3, 8, 10) and §6 — then do Prompt 1 from the
first file. Summary of the task:

GOAL. Every generated image delivered from now on gets a WebP "view"
derivative (~1200 px long edge, q85) written beside its PNG master and its
existing 400 px tile, and `/img/[hash]?view=1` serves it through the SAME
authorization as the PNG, falling back to the PNG when it is missing. No
user-visible surface changes in this prompt — the consumers switch in
Prompt 2. The master and its hash are untouched.

THE RULE. Zero data loss, zero breakage. Nothing re-encodes or deletes a
stored master. The identity key stays sha256(master bytes).

CHANGES.
1. src/lib/images/blobs.ts
   - `VIEW_SUFFIX = ".view"`, `VIEW_CONTENT_TYPE = "image/webp"`,
     `viewKey(hash)` validating with isImageHash exactly like `tileKey` (:88).
   - Widen `BLOB_KEY_RE` (:105) to
     /^[a-f0-9]{64}(\.tile|\.view|\.avatar(\d{2,4})?)?$/ and keep the
     traversal comment above it true (the regex is what keeps the local path
     join inside data/blobs).
   - `imageObjectKeys(hash): string[]` returning [hash, tileKey(hash),
     viewKey(hash)] — the ONE list of a generated image's objects. Avatar keys
     are deliberately NOT in it (requirement §1.6, §4.2).
   - Module comment (:15–32): the derived-objects list gains the view.
2. src/lib/images/tiles.ts → `git mv` to src/lib/images/derivatives.ts (fix
   every importer: deliver.ts, scripts/image-tests.ts:106, any test). Keep
   `TILE_WIDTH`, `TILE_QUALITY`, `encodeTile`, `putTile` as they are. Add
   `VIEW_LONG_EDGE = 1200`, `VIEW_QUALITY = 85`, `encodeView(bytes)` =
   sharp(bytes).resize({ width: 1200, height: 1200, fit: "inside",
   withoutEnlargement: true }).webp({ quality: 85 }).toBuffer(), and
   `putView(hash, bytes)` with the SAME best-effort shape as putTile (try →
   putBlob(viewKey(hash), webp, VIEW_CONTENT_TYPE); catch →
   reportError("images.view", err, { hash })). sharp comes from
   "@/lib/images/sharp" (the lint rule enforces it). Rewrite the module
   header: it now describes both derivatives and the fallback contract.
3. src/lib/images/deliver.ts:153 — after `await putTile(hash, bytes)`, `await
   putView(hash, bytes)`, inside the same `screen.verdict !== "refuse"`
   block. Sharing one decoded raster between the two encodes is optional.
4. src/lib/images/urls.ts — `IMAGE_VIEW_PARAM = "view"`, `imageViewPath(hash)`
   (withParam, like :41) and `imageViewUrl(hash)` (:46). Update the :35–38
   comment: tile = grids/strips, view = open views (lightbox, /i, viewer,
   chat gallery, studio), bare path = downloads / OG / the avatar crossover.
5. src/app/img/[hash]/route.ts — read `?view=1` beside `?tile=1` (:37) into
   ONE variant value ("tile" | "view" | null; both flags → "tile"). Pass it
   to `serve()` (:64): try the variant's key first, fall back to the PNG
   (:71–72). `Content-Type` (:87) follows the object actually served: WebP
   for a tile or view, PNG for the master. Every authorization branch, the
   404 family, nosniff, Content-Length and both Cache-Control branches are
   byte-for-byte unchanged. Update the route comment (:35–36).
6. The wire shape — ONE declaration: `viewUrl: z.string()` on
   GeneratedImageViewSchema (src/lib/validators.ts:396–399), set by all
   three builders: src/lib/images/library.ts:315–316,
   src/lib/community/gallery.ts:268–269,
   src/lib/community/published-images.ts:256–257 (+ the tile type's doc at
   :217). `viewUrl: imageViewPath(hash)`. Any TS error that appears is a
   fourth builder you have to update too — do not `as` past it.
7. Lifecycle — the two lists that must agree (requirement §4.7 pitfall 3):
   src/lib/images/store.ts:124 deletes `imageObjectKeys(hash)` (PNG + tile +
   view; still NEVER an avatar key — read the :100–104 comment and keep it
   true); src/lib/images/purge.ts:27 emits imageUrl, imageTileUrl AND
   imageViewUrl per hash (update the :26 comment: three entries).

TESTS (both paths).
- src/lib/images/derivatives.test.ts (vitest): encodeView of a 1248×1824 PNG
  → WebP (RIFF….WEBP magic), long edge exactly 1200, short edge ≤ 1200,
  smaller than the input; a 832×1216 input → 1200×… (long edge capped, no
  short-edge enlargement); a 1024×1024 input → 1024 (withoutEnlargement);
  a 1600×900 landscape → 1200×675. viewKey("not-a-hash") throws. The regex:
  `${h}.view` accepted, `${h}.view1`, `${h}.tile160`, `${h}.viewx` rejected —
  if BLOB_KEY_RE is not exported, test through putBlob/blobSize rejections
  the way scripts/image-tests.ts:458–472 does.
- scripts/image-tests.ts (DB-booted; run ALONE):
  a. `seedImage` (:299–310) gains a `view` option beside `tile`.
  b. A `?view=1` block mirroring the tile block (:636–657) line for line:
     owner 200 image/webp, body distinct from the PNG, nosniff, PRIVATE
     bounded Cache-Control; 🔒 another user 404; 🔒 stored minor 404; 🔒
     refused 404; 🔒 cookie-less 404 (not a redirect); row-without-bytes 404;
     NO VIEW STORED → 200 image/png with the exact master bytes; `?tile=1&view=1`
     → the tile.
  c. The purge check (:586–589): three URLs per hash, in the order
     imageUrl, imageTileUrl, imageViewUrl.
  d. The byte-deleter guard (:414–472): also write `putBlob(viewKey(hash),
     …)`; assert PNG, tile AND view are gone and ALL avatar keys
     (`.avatar`, `.avatar160`, `.avatar400` — write all three) keep their
     lengths. Prove the teeth once: add `deleteBlob(hash + ".avatar")`
     to deleteBlobIfUnreferenced, see the check fail, revert.
  e. The lifecycle check (:1519): the view is gone with the tile.
  f. A delivered image (whichever test goes through deliverRenderedImage —
     grep `deliverRenderedImage\|generateImage(` in the suite) has a view
     object whose blobSize is non-null and smaller than the master's.

INVARIANTS TO KEEP (CLAUDE.md): `@/lib/...` imports; no `any`, no `!`; a
failed putView is REPORTED and never fails the delivery; nothing new is
`eslint-disable`d; the route stays un-wrapped (it is a proxy public path
and authorizes per image — do not add withUser).

VERIFY (all of it; report each):
  df -h .                       (the suites below write derivatives into
                                 data/blobs for their own test images — a
                                 few MB; STOP below 10 GB free anyway)
  npm run typecheck && npm run lint && npm run test:guards
  npm test                      (vitest incl. the new derivatives.test.ts)
  npm run test:images           (ALONE; expect the old 354 + the new checks)
  npm run test:db-residue
Then boot a verification server on its own port + NEXT_DIST_DIR and, with
/browse signed in as the dev browser-pass account: open /images, pick one
image, GET its /img/<hash>?view=1 in the Network panel → image/webp, a few
hundred KB; the same for an image delivered BEFORE this prompt → image/png
(fallback). Nothing else looks different — that is the point of this prompt.

CLOSE OUT per the Contract: tick Prompt 1 in §Status, write §Leftovers ›
Prompt 1 (incl. the measured view size for one 1248×1824 image), tick step A
and B in the requirement's §11.3, commit via git-committer on
feat/image-derivatives-1 (store+encoders / delivery+route / wire shape /
lifecycle / tests as separate commits), merge --no-ff into main, re-run
typecheck+lint+guards on main, delete the branch.
```

**▲ COPY TO HERE ▲**

---

## Prompt 2 — Switch the generated-image surfaces

| RUN BOX — Prompt 2 | |
| --- | --- |
| 1. Session | fresh session (`/clear`) — Prompt 1 must be ✅ in §Status |
| 2. `/model` | **Opus 5.5** (`claude-opus-5-5`) |
| 3. `/config` → effort | **medium** |
| 4. First message | type **`/feature `** then paste the box below, send |

**▼ COPY FROM HERE ▼**

```
Read docs/roadmap/engineering/image-derivatives-prompts-2026-10-18.md §Contract,
§Leftovers › Prompt 1, and
docs/roadmap/engineering/image-derivatives-webp-2026-10-18.md §0, §3.3 (both
tables), §3.4, §4.5, §4.7 (pitfall 2) and §6 — then do Prompt 2 from the
first file. Prompt 1 is merged: `viewUrl` exists on GeneratedImageView and
`/img/[hash]?view=1` serves the WebP view with a PNG fallback.

GOAL. Every surface requests the tier it displays. Open views (the lightbox
stage and its prev/next preload, the viewer pages, the chat gallery
lightbox, the studio canvas, the image studio result) move from `url` to
`viewUrl`. Seven thumbs that fetch the MASTER today move to `tileUrl`.
Downloads keep `url` (the PNG master) — requirement §3.4 says why
(provenance on re-upload + the `.png` in imageDownloadName).

THE RULE. Zero breakage: a surface whose data shape has no `viewUrl` /
`tileUrl` yet gets the field added at its SERVER builder (one declaration),
never a hand-built `/img/…?view=1` string on the client (test:community-urls
in test:guards fails a hand-built path). No image may render blank: every
derivative URL falls back to the PNG on the server, so a missing derivative
is never a client concern.

OPEN VIEWS → viewUrl (requirement §3.3 first table):
  src/app/images/[ref]/page.tsx:194 (`view?.viewUrl ?? imageViewPath(owned.hash)`)
    and :266 src, :268–269 prev/next;
  src/app/(public)/i/[id]/page.tsx:323 src, :325–326 prev/next;
  src/app/chats/[id]/gallery-panel.tsx:163 (`src: img.viewUrl`; keep :164
    thumb = tileUrl) and the lightbox at :359;
  src/app/chats/[id]/chat-image-mode.tsx:936 lightbox src and :944 the
    lightbox `urls` array (the result-batch shape at :515 `{ id, url }`
    must carry viewUrl + tileUrl from its server builder);
  src/components/studio/studio-canvas.tsx:146 and :257 the stage, :265 the
    lightbox array (:187 download and :274 onReference keep `url`);
  src/components/images/image-library.tsx:311 the viewer, :386 the lightbox;
  src/components/images/image-studio.tsx:314, :321;
  src/components/community/character-hero-art.tsx:90 the lightbox array;
  src/app/(app)/ideas/build-portrait-rail.tsx:280 the lightbox array.
  Studio session shapes: src/lib/studio/sessions.ts:180,194 build `{ id,
  url }` — add tileUrl + viewUrl there (and to their zod schema in
  src/lib/studio/studio-schema.ts or wherever that shape is declared).

MASTER-FETCHING THUMBS → tileUrl (requirement §3.3 second table — these are
bugs today; each renders ≤ 400 css px):
  src/lib/discover/discover-cards.ts:94 — `url: t.tileUrl` (the gallery tile
    from listGalleryForCharacters already has it); check the wire type the
    Discover card reads so `discover-card.tsx:121` frames become tiles;
  the lightbox filmstrip: src/components/community/lightbox-stage.tsx:89
    FilmstripItem.url is fed `s.url` at src/app/(public)/i/[id]/page.tsx:424
    and src/app/images/[ref]/page.tsx:283 — feed `s.tileUrl` and fix the
    :89 comment (36×48 px thumbs, up to 200 of them);
  src/app/chats/[id]/chat-image-mode.tsx:895 the result grid;
  src/components/studio/studio-thread.tsx:291 the thread grid and :59 the
    32 px reference chip;
  src/components/studio/session-pill.tsx:156 `imagePath(s.thumbHash)` →
    `imageTilePath(s.thumbHash)`;
  src/app/chats/[id]/chat-header.tsx:202 the gallery strip;
  src/app/(app)/ideas/build-portrait-rail.tsx:48 the rail cell.

DOWNLOADS stay on `url`: gallery-panel.tsx:498, studio-canvas.tsx:187,
chat-image-mode.tsx:951, studio-library-modal.tsx:80 — do not touch. Fix in
passing: src/components/community/lightbox-menu.tsx:89 is a bare
`<a href={imageUrl} download>` (saves as the 64-char hash) — give it
`download={imageDownloadName(subjectName, hash)}`; thread the two values in
from the page that renders it, the way gallery-panel.tsx:499 does.

STAY on the master: OG (src/lib/community/og.ts — hashes the bytes it
receives), the publish screen, `applyImageAsAvatar`'s getBlob(image.hash),
the profile-avatar picker's apply call. Do not touch them.

TESTS. Update the component tests that assert `src` values
(src/app/chats/[id]/gallery-panel.test.tsx, chat-image-mode.test.tsx,
src/components/images/image-library.test.tsx, image-studio.test.tsx,
character-hero-art.test.tsx, lightbox-rail.test.tsx, discover tests — grep
each for `/img/` and `tileUrl`) so they assert the TIER, not just a URL:
the stage/lightbox `src` ends in `?view=1`, grid cells in `?tile=1`, the
download href has neither. Add one assertion per switched surface where a
test exists; where none exists, the browser pass below is the proof.

VERIFY (report each):
  npm run typecheck && npm run lint && npm run test:guards   (incl. test:image-strips, test:community-urls)
  npm test
  npm run test:studio      (ALONE — studio shapes changed)
  npm run test:db-residue
Browser pass (/browse, verification server on its own port + NEXT_DIST_DIR,
dev browser-pass account, desktop AND 390 px):
  1. /images → open an image: the stage request is `?view=1` image/webp
     < 300 KB; the filmstrip thumbs are `?tile=1`; ‹ › preloads are views;
     Download → a `.png`, bytes = the master (compare sha256 to the hash).
  2. A chat room with images → gallery panel grid = tiles, tap = view; the
     chat image-mode result grid = tiles, its lightbox = view.
  3. The studio: canvas stage = view, thread grid = tiles, reference chip =
     tile, session pill thumb = tile.
  4. Logged out: Discover card carousel frames (hover-cycle on desktop) are
     tiles; /i/<id> stage = view, filmstrip = tiles; the ⋯ download names
     the file `<slug>-<hash8>.png`.
  5. ERROR PATH on a scratch server (scratch DB + scratch CHAR_BLOB_DIR, one
     generated image seeded the way scripts/image-tests.ts seedImage does):
     remove its `.view` and `.tile` files → every surface above still renders
     the image from the PNG, no console error, no 404. Then remove the master
     too → the same surfaces show the broken-image state they show today and
     ONE `images.serve` report per request, no stack to the client.
Record the before/after transfer size of one lightbox open and one Discover
first load (Network panel, "transferred") in §Leftovers.

CLOSE OUT per the Contract: tick Prompt 2, write §Leftovers › Prompt 2 (incl.
the numbers and any surface you could not classify), tick step C in the
requirement's §11.3, commit via git-committer on feat/image-derivatives-2
(open views / thumbs / download filename / tests as separate commits), merge
--no-ff into main, re-run typecheck+lint+guards on main, delete the branch.
```

**▲ COPY TO HERE ▲**

---

## Prompt 3 — Avatar derivatives: store, routes, URL helpers, test sweeps

| RUN BOX — Prompt 3 | |
| --- | --- |
| 1. Session | fresh session (`/clear`) — Prompts 1–2 must be ✅ in §Status |
| 2. `/model` | **Fable 5.1** (`claude-fable-5-1`) |
| 3. `/config` → effort | **high** |
| 4. First message | type **`/feature `** then paste the box below, send |

**▼ COPY FROM HERE ▼**

```
Read docs/roadmap/engineering/image-derivatives-prompts-2026-10-18.md §Contract,
§Leftovers › Prompts 1–2, and
docs/roadmap/engineering/image-derivatives-webp-2026-10-18.md §0, §1.7, §3.2,
§4.1, §4.2, §4.6, §4.7 (pitfalls 1, 4, 6, 7, 9) and §6 — then do Prompt 3
from the first file. Prompts 1–2 are merged (`derivatives.ts`, `viewKey`,
`imageObjectKeys` exist).

GOAL. `putAvatar` writes two WebP derivatives — `<hash>.avatar160` and
`<hash>.avatar400` — beside the untouched PNG master, best-effort; both
avatar routes serve a requested size via `?s=160|400` with a master fallback
and a content type that follows the object served; the URL builders learn
the size; the test sweeps learn the new suffixes. No surface switches in
this prompt (Prompt 4). The identity key — the hash putAvatar returns — is
byte-for-byte what it is today.

THE RULE. Zero data loss, zero breakage. `putAvatar`'s master write stays
first and stays the only thing that can fail the save; a derivative failure
is reported and the avatar still saves. `character_card.avatar_hash` values
do not change for any existing or new card.

CHANGES.
1. src/lib/images/blobs.ts — `AVATAR_PEEK_WIDTH = 160`, `AVATAR_TILE_WIDTH =
   400`, `AVATAR_DERIVATIVE_CONTENT_TYPE = "image/webp"`, and either
   `avatarKey(hash, width?: 160 | 400)` or `avatarDerivativeKey(hash, width)`
   producing `<hash>.avatar<width>` (already accepted by BLOB_KEY_RE —
   verify, do not widen it). The widths are a closed set: export
   `AVATAR_SIZES = [160, 400] as const` and derive the type from it (fragility
   rule 5), so the route's zod enum and the key builder share ONE list.
2. src/lib/images/derivatives.ts — `AVATAR_DERIVATIVE_QUALITY = 80` (in the
   tile's band; requirement §4.7 pitfall 4 says why not lower) and
   `encodeAvatarDerivative(bytes, width)` = resize({ width,
   withoutEnlargement: true }).webp({ quality }).
3. src/lib/characters/character-store.ts:69 `putAvatar` — after the master
   putBlob, for each width: try encode + putBlob(avatarKey(hash, width), …,
   AVATAR_DERIVATIVE_CONTENT_TYPE) catch reportError("avatars.derivative",
   err, { hash, width }). Return the SAME hash as before. Update the :65–68
   doc comment. `getAvatarStream(hash, size?)` (:83): try the derivative key
   when a size is given, fall back to the master; return `{ stream, size,
   contentType, derived: boolean }` (extend BlobStream locally or wrap it —
   smallest diff). `getAvatar` (:76, buffered master for the publish
   screen) is unchanged.
4. src/lib/characters/characters.ts:1091 `fetchAvatar(id, size?)` — pass the
   size through; set `content-type` from the stream's contentType (:1104 no
   longer hardcodes png); expose `derived` to the routes (a header the
   route reads and strips, or return a small object instead of a Response —
   pick the smaller diff; `lengthHeader` (:1084) keeps working). The
   `/ \ ..` guard and the single `avatars.serve` report on a missing MASTER
   stay; a missing derivative is NOT reported (requirement §4.7 pitfall 6).
   src/lib/characters/public-library.ts:114 `fetchPublicAvatar(cardId,
   size?)` passes it through after the isCardPublished gate.
5. Routes. Parse `?s=` with a zod enum over AVATAR_SIZES (anything else or
   absent = master). src/app/api/avatars/[cardId]/route.ts: Content-Type
   from the object (:20); when a size was REQUESTED but the MASTER was served
   (derivative missing), Cache-Control is `private, max-age=3600` + Vary:
   Cookie — NOT the year-long immutable (:32) — so the backfill can reach
   that browser (requirement §4.7 pitfall 1); a served derivative and the
   plain master keep `private, max-age=31536000, immutable`. Update the
   :16–31 comments. src/app/api/public-avatars/[cardId]/route.ts: Content-Type
   from the object (:16); Cache-Control stays `public, max-age=86400` for
   every case (already bounded). withUser / proxy-public / isCardPublished
   are unchanged.
6. src/lib/api-urls.ts:116,122 — `characterAvatarUrl(cardId, size?)` and
   `publicAvatarApi(cardId, size?)` append `?s=<n>` via withParam
   (@/lib/url-params); add `avatarSized(path: string, size: AvatarSize)` =
   withParam(path, "s", String(size)) for consumers that hold a
   `Character.avatarPath` rather than a cardId. ONE param name constant.
   `Character.avatarPath` (characters.ts:410) stays the master URL.
7. Test sweeps (requirement §4.6): scripts/lib/test-cleanup.mjs
   `avatarHashPrefix`, scripts/lib/test-avatars.mjs:42
   `removeAvatarBlobsWithPrefix`, and scripts/lib/visual-flow.ts:189 must
   match `<hash>.avatar` AND `<hash>.avatar<digits>`. The bare-node mirror
   constant in test-avatars.mjs stays a `ponytail:`-noted mirror (add the
   digits pattern beside it). Fixture writers (test-avatars.mjs,
   seed-visual-fixtures) write masters only — they fall back; do not add
   derivatives there.

TESTS (both paths).
- scripts/character-store-tests.ts (DB suite): putAvatar(bytes) returns
  sha256(bytes) and the `.avatar` object equals bytes (unchanged
  assertions must still pass); `.avatar160` and `.avatar400` exist, are
  WebP (RIFF/WEBP magic), decode to width 160 / 400 for a 832-wide input
  and to the source width for a 100-wide input; the §10.3 crossover (the
  existing applyImageAsAvatar test) still yields avatar_hash = generation
  hash and `avatarIsGenerated` true for the owner / false for another user;
  deleting the generation (`deleteUserImage`) leaves ALL THREE avatar
  objects; fetchAvatar(cardId, 160) → image/webp + derived; fetchAvatar
  (cardId, 160) for a card whose derivative was never written (write the
  master with putBlob directly) → image/png, the master bytes, not derived;
  fetchAvatar(cardId) → master.
- Route checks: grep scripts/*.ts for "/api/avatars/" and extend the booted
  suite that already fetches it (if none does, scripts/image-tests.ts boots
  a server — put them there): `?s=160` signed-in 200 image/webp with
  `private, max-age=31536000, immutable`; the same on a derivative-less
  card → 200 image/png with `max-age=3600` and NO `immutable`; logged-out →
  401 (not 200); `/api/public-avatars/<cardId>?s=400` logged-out 200
  image/webp `public, max-age=86400`; unpublished → 404 for every size;
  `?s=999` and `?s=abc` → the master, 200 image/png. Assert Content-Type on
  every one (requirement §4.7 pitfall 7).
- derivatives.test.ts: encodeAvatarDerivative sizes + magic; AVATAR_SIZES
  drives both the key builder and the enum (a drift test: every size in
  AVATAR_SIZES produces an accepted key).

INVARIANTS TO KEEP: `putAvatar` callers (characters.ts:851,912,
import.ts:210, library.ts:502 → updateCharacterCard) are untouched;
character-store.ts keeps its `assertNotHeld` import and calls
(legal-hold.test.ts pins the file); no `any`, no `!`; `@/lib` imports;
`readValidatedImage` is untouched.

VERIFY (report each):
  npm run typecheck && npm run lint && npm run test:guards   (incl. test:route-guard — two routes changed)
  npm test
  npm run test:character-store; npm run test:characters-native;
  npm run test:creator-store; npm run test:short-ids; npm run test:csam-screen;
  npx vitest run src/lib/community/legal-hold.test.ts
  npm run test:images (ALONE); then npm run test:creator-build (ALONE — the
  creator's first portrait applies an avatar inside the 150 s portrait
  budget; note the suite's wall time before and after)
  npm run test:db-residue   (proves the sweeps catch `.avatar160`/`.avatar400`)
Then on a verification server (own port + NEXT_DIST_DIR): create a character
with an uploaded avatar → three objects exist (`ls data/blobs/<hash>.avatar*`),
`select avatar_hash` equals sha256 of the upload's re-encoded bytes exactly
as before; GET /api/avatars/<cardId>?s=160 → webp, and a Session-1 character
(ref 828yyvxpqt6z — no derivative yet) → png with max-age=3600. Pick a
generated image as an avatar → avatar_hash = the generation hash. Nothing
user-visible changes yet.

CLOSE OUT per the Contract: tick Prompt 3, write §Leftovers › Prompt 3 (incl.
the derivative sizes for one creator avatar and test:creator-build's wall
time delta), tick step D in the requirement's §11.3, commit via
git-committer on feat/image-derivatives-3 (store / routes+fetch / urls /
sweeps / tests as separate commits), merge --no-ff into main, re-run
typecheck+lint+guards on main, delete the branch.
```

**▲ COPY TO HERE ▲**

---

## Prompt 4 — Switch the avatar surfaces

| RUN BOX — Prompt 4 | |
| --- | --- |
| 1. Session | fresh session (`/clear`) — Prompts 1–3 must be ✅ in §Status |
| 2. `/model` | **Opus 5.5** (`claude-opus-5-5`) |
| 3. `/config` → effort | **medium** |
| 4. First message | type **`/feature `** then paste the box below, send |

**▼ COPY FROM HERE ▼**

```
Read docs/roadmap/engineering/image-derivatives-prompts-2026-10-18.md §Contract,
§Leftovers › Prompts 1–3, and
docs/roadmap/engineering/image-derivatives-webp-2026-10-18.md §0, §3.3 (the
avatar tier lists), §3.4, §4.4, §4.7 (pitfalls 2, 9) and §6 — then do
Prompt 4 from the first file. Prompts 1–3 are merged: `?s=160|400` works on
both avatar routes with a master fallback, and `avatarSized(path, size)` /
`characterAvatarUrl(cardId, size)` / `publicAvatarApi(cardId, size)` exist.

GOAL. Every avatar surface requests the tier it displays: peek boxes
(16–80 css px) ask `?s=160`; card/tile boxes (≤ ~300 css px) ask `?s=400`;
open views, the /c/ hero, the editor's large preview, downloads, email, OG
and the publish screen stay on the master. First, split every component
that feeds ONE `src` to both a thumb and a lightbox.

THE RULE. Zero breakage: a derivative URL always falls back to the master
server-side, so no avatar can go blank. But a WRONG TIER is a silent
regression — a 400 px avatar in a full-screen lightbox is worse than today
and no suite can see it. Classify by the CSS box; when a box is ambiguous,
take the LARGER tier.

STEP 1 — split the single-`src` components (requirement §4.7 pitfall 2):
  src/components/character-portrait.tsx:84 renders `src` in the grid and
  :140 opens the lightbox on `gallery?.urls[i] ?? src`. Add `lightboxSrc?:
  string` (default = src) and use it at :140; gallery.urls stays full-size.
  Then audit every component that takes one URL for two tiers:
  src/components/discover/discover-card.tsx:121 (`frames` — does the card
  open a lightbox or only cycle? if it only cycles, the frames are tiles),
  src/app/(app)/ideas/build-ready-portrait.tsx, portrait-painting.tsx,
  src/app/chats/[id]/character-sheet.tsx:99,105 vs :237 (small vs full),
  src/components/community/character-hero-art.tsx:101,173 (hero — master).

STEP 2 — classify every consumer. `grep -rn "avatarPath\|characterAvatarUrl\|
publicAvatarApi" src --include='*.tsx'` (~45 files) and put each hit in
one of three tiers; record the final table in §Leftovers.
  Peek `?s=160` (known): src/app/chats/[id]/message-row.tsx:440 (24 px
    reply avatar — the highest-volume one), chat-header.tsx:57,283,
    src/components/studio/studio-character-picker.tsx:95,118,207 (28 px),
    src/app/chats/(index)/chat-list-row.tsx:30 (48 px),
    src/components/community/lightbox-stage.tsx:196 (36×44 — fed from
    i/[id]/page.tsx and images/[ref]/page.tsx), discover-resume-row.tsx:96,
    studio-tile.tsx:41, character-sheet.tsx:99,105, sidebar/nav rows,
    persona-picker rows are PERSONA (skip), discover-card.tsx:407 is the
    PROFILE avatar via /img (skip).
  Tile `?s=400` (known): discover-card.tsx:218 (frames[0], the card's own
    portrait), src/app/(app)/characters/(index)/library-grid.tsx:137
    (CharacterPortrait src; lightboxSrc = master), character-peek.tsx:148,
    story-card.tsx:90, studio-home / studio-community-browse tiles,
    studio-finder rows if ≤ 300 px.
  Master (do not touch): character-hero-art.tsx:101,173, the editor's
    preview, character-sheet.tsx:237, CharacterPortrait lightboxSrc,
    src/lib/email/templates.ts:61 (mail clients: no WebP — requirement §4.7
    pitfall 9), og.ts, published-characters.ts:322, the publish-flow
    preview that shows what goes public.
  Server-built shapes (discover-cards.ts, chat-list-page.ts,
  library-page.ts, studio-picker.ts, peek-data.ts …) that already carry an
  `avatarPath` keep carrying the MASTER path; the client applies
  `avatarSized(path, n)` at the render site, OR the server adds a sized
  field — pick ONE convention for the whole prompt and write it in the
  api-urls.ts comment. Never hand-build `/api/avatars/…?s=` on the client
  (test:community-urls).

TESTS. Component tests that assert avatar `src` values (message-row,
chat-header, character-sheet, discover-card, library-grid, creator-cast,
character-portrait — grep each for `/api/avatars` or `avatarPath`) assert
the tier: peek `?s=160`, tile `?s=400`, lightbox/hero no `?s=`. Add a
CharacterPortrait test: with `lightboxSrc`, the grid img uses `src` and the
lightbox img uses `lightboxSrc`.

VERIFY (report each):
  npm run typecheck && npm run lint && npm run test:guards
  npm test
  npm run test:db-residue (if any DB suite ran)
Browser pass (/browse, own port + NEXT_DIST_DIR, desktop AND 390 px coarse
pointer; dev browser-pass account, then logged out, then admin):
  1. A chat room with 30+ replies: every reply avatar request is `?s=160`
     image/webp and ONE request per distinct card (the browser caches it);
     the header avatar `?s=160`; open the character sheet → the full
     portrait is the master.
  2. /characters: grid portraits `?s=400`; the expand control opens the
     MASTER in the lightbox (compare the request URL — this is pitfall 2).
  3. Discover logged out: card portraits `?s=400` via /api/public-avatars,
     each < 60 KB; the hover-cycle frames are tiles; open a card → the /c/
     hero is the master. Record Discover's first-load "transferred" total
     next to Prompt 2's and the requirement's 30.9 MB baseline.
  4. The studio: picker rows `?s=160`, tiles `?s=400`.
  5. ERROR PATH on a scratch server: a card whose `.avatar160` was removed →
     the peek row renders the master (png) with max-age=3600, no error; a
     card whose MASTER was removed → the initials fallback and one
     `avatars.serve` report, as today.
  6. A pre-Session-2 character (refs 828yyvxpqt6z, mwts8xezcvaw) renders in
     every surface above — no derivative exists for it yet, everything is
     the fallback.

CLOSE OUT per the Contract: tick Prompt 4, write §Leftovers › Prompt 4 (the
tier table, the numbers, any surface left on the master because its box
was ambiguous), tick step E in the requirement's §11.3, commit via
git-committer on feat/image-derivatives-4 (split components / peek tier /
tile tier / tests as separate commits), merge --no-ff into main, re-run
typecheck+lint+guards on main, delete the branch.
```

**▲ COPY TO HERE ▲**

---

## Prompt 5 — Review against the requirement, Cloudflare + docs, visual gate

| RUN BOX — Prompt 5 | |
| --- | --- |
| 0. Before pasting | fill the **Cloudflare blank** inside the box (see §Before Prompt 1, item 2) |
| 1. Session | fresh session (`/clear`) — Prompts 1–4 must be ✅ in §Status |
| 2. `/model` | **Fable 5.1** (`claude-fable-5-1`) |
| 3. `/config` → effort | **high** |
| 4. First message | paste the box below **alone** (no slash command in front) and send — the text tells the agent to run `/code-review high` on the merged range |

**▼ COPY FROM HERE ▼**

```
Read docs/roadmap/engineering/image-derivatives-prompts-2026-10-18.md (all of
it, including §Leftovers) and
docs/roadmap/engineering/image-derivatives-webp-2026-10-18.md §2, §3, §4
(all of it), §8 and §9 — then do Prompt 5 from the first file. This is a
review session: it deletes nothing and runs nothing destructive against the
dev DB or data/blobs.

THE OWNER'S CLOUDFLARE ANSWER (filled in before pasting): the zone's caching
level / query-string cache-key behaviour is: ______________________________
If this blank is empty, STOP and ask for it before anything else.

SCOPE. Prompts 1–4 are merged into main as four --no-ff merge commits whose
branch names start with feat/image-derivatives-. Find the first
(`git log --merges --oneline --grep='image-derivatives' | tail -1`) and
review from its first parent to HEAD: run `/code-review high` on that range.

REVIEW FOR, in this order (requirement §4):
  1. Identity key (§4.1) — grep every `putBlob(`, every `createHash("sha256")`
     and every `avatarKey(`/`viewKey(` in src/ and scripts/: no path hashes
     or keys derivative bytes; `putAvatar` returns sha256(master); og.ts
     still receives master bytes; `applyImageAsAvatar` still copies
     getBlob(image.hash); `readValidatedImage` is untouched.
  2. Copy semantics + legal hold (§4.2) — deleteBlobIfUnreferenced deletes
     exactly imageObjectKeys(hash) under the existing activeHoldForHash
     check and no `.avatar*`; the only `deleteBlob(` caller in src/ is that
     function; prove the guard's teeth once more (sabotage, fail, revert) on
     a scratch CHAR_BLOB_DIR.
  3. Authorization (§4.3) — /img branches unchanged; withUser on
     /api/avatars; isCardPublished on /api/public-avatars; proxy.ts
     untouched; no derivative flag reaches a different code path than the
     master.
  4. The two lists (§4.7 pitfall 3) — store.ts and purge.ts both derive from
     imageObjectKeys / the three URL builders; the suite asserts both.
  5. Cache headers (§4.7 pitfall 1) — signed-in avatar route: immutable only
     when the object requested was served; bounded on fallback; public route
     bounded always; /img private hour / public day unchanged. Content-Type
     per object everywhere (pitfall 7).
  6. Tiers (§3.3) — spot-check ten consumers against the §Leftovers › Prompt
     4 table; downloads on `url`; email on the master.
  7. Fragility guards — no `any`, no `!`, no named HTML entities, `@/lib`
     imports, sharp via the shared module in src/ AND scripts/, zod enum for
     the size, ONE declaration for viewUrl, no hand-built URL.
  8. Sweeps (§4.6) — the three globs match `.avatar<digits>`; run
     `npm run test:db-residue` after `test:character-store` and check
     data/blobs for leftover `<16-hex>*.avatar160` files.

CLOUDFLARE (requirement §4.7 pitfall 8). With the owner's answer above: if
the cache key includes the query string → write that into
docs/operations/cloudflare.md as a load-bearing setting ("three derivative
flags depend on it; never switch to Ignore Query String"). If it does NOT →
STOP, write it as a 🔴 leftover and in your final message: `main` must not
be pushed to staging until a cache rule keeps the query string on `/img/*`
and `/api/public-avatars/*`.

DOCS (requirement §8): src/lib/images/blobs.ts, derivatives.ts, urls.ts,
store.ts comments say what is true now; docs/architecture/community.md §3.3
(serving tiers + cache policies per route and flag);
docs/architecture/data-storage.md (object kinds per hash);
image-storage-format-and-avatar-store-2026-10-18.md §8 Session 2 — tick
the boxes that are now true, point the section at the requirement file.

VISUAL. Baselines were stale against main at the end of Session 1 (its
§Leftovers › Prompt 6). First `npm run seed:visual`, then
`npm run test:visual` — if the run shows pre-existing non-image drift, do
NOT bulk-accept: list the pages, and accept ONLY diffs that are image-pixel
differences on surfaces this session touched (a WebP render is not
pixel-identical to the PNG — that is expected). Any layout/size/position
diff is a regression → FIX. Record what was accepted, per page, in
§Leftovers. If the full run is too slow, the narrow crawl of discover,
/c/, /characters, chat-latest, /images, a lightbox, the studio at phone +
desktop is the minimum.

FIX what you find if it is small and clearly within the range; otherwise
write it in §Leftovers › Prompt 5 with file:line. Re-run typecheck, lint,
test:guards, the suite that covers the fix, test:db-residue after any fix.

REPORT: a table — finding, severity, fixed/left — plus the Cloudflare
verdict as the first line of the final message.

CLOSE OUT per the Contract: tick Prompt 5, write §Leftovers › Prompt 5, tick
step F in the requirement's §11.3, commit via git-committer on
feat/image-derivatives-5 (fixes / docs / visual acceptances as separate
commits), merge --no-ff into main, re-run typecheck+lint+guards on main,
delete the branch.
```

**▲ COPY TO HERE ▲**

---

## Prompt 6 — Backfill on dev + final end-to-end verification

| RUN BOX — Prompt 6 | |
| --- | --- |
| 0. Before pasting | `df -h .` yourself: ≥ 10 GB free on the disk holding `data/blobs`; `colima status` up; your `next dev` may stay running |
| 1. Session | fresh session (`/clear`) — Prompts 1–5 must be ✅ in §Status |
| 2. `/model` | **Opus 5.5** (`claude-opus-5-5`) |
| 3. `/config` → effort | **high** |
| 4. First message | paste the box below **alone** and send — the text tells the agent to run `/qa-only` for the browser/API half, and to fix only what its FIX list allows |

**▼ COPY FROM HERE ▼**

```
Read docs/roadmap/engineering/image-derivatives-prompts-2026-10-18.md (all of
it, including every §Leftovers entry) and
docs/roadmap/engineering/image-derivatives-webp-2026-10-18.md §0, §3.5, §4.1,
§4.7 (pitfalls 1, 5), §6 and §9 — then do Prompt 6 from the first file.
Prompts 1–5 are merged. This prompt (a) ships and runs the optional
backfill on dev and (b) proves the whole of Session 2 works as one thing on
real dev data, from a clean checkout — and above all that NOTHING WAS LOST
OR CHANGED in any master.

PRECONDITIONS. `git switch main && git pull --ff-only`, clean tree, Colima +
char-postgres up, `.env.local` present. If §Leftovers › Prompt 5 says the
Cloudflare key does NOT include the query string, that is a staging
blocker, not a dev blocker — proceed, and repeat it in your final message.

PART 1 — THE BACKFILL SCRIPT (requirement §3.5, §4.7 pitfall 5).
  scripts/image-derivatives-backfill.ts, npm script
  `images:derivatives:backfill` (same loader line as the other scripts/*.ts
  entries). Modes `--dry-run` (default) and `--write`; `--only images|avatars`.
  - Images: keyset over distinct non-refused `generated_image.hash`
    (`select hash from generated_image where screen_verdict <> 'refuse'
    group by hash order by hash` paged by hash); for each: if
    blobSize(viewKey) and blobSize(tileKey) both non-null → skipped; else
    getBlob(hash) — if null → `missingMaster` (counted, NOT a failure: the
    master's absence is a Session-1-era inconsistency the script must not
    try to fix); else encode the missing derivative(s) and putBlob them.
  - Avatars: distinct `character_card.avatar_hash` of REACHABLE cards — a
    card is reachable when ANY of these points at it: `character_lineage.
    current_card_id`, `character_lineage_history`, `published_character.
    card_id`, `chat.character_id` (a chat stays pinned to its snapshot —
    Session 1 found two pinned cards older than their lineage's current
    one), `published_chat.character_card_id`. Grep src/db/schema for any
    other `card_id`/`cardId` FK onto character_card and include it. The dev
    DB also has ~3 100 orphan hashes with no master (suite residue, Session
    1 §Leftovers › Prompt 3); an unreachable card is skipped silently and a
    reachable one with no master is `missingMaster`, never a failure. Same
    skip/encode/put per width.
  - ONE master in memory at a time; concurrency 2; sharp from
    "@/lib/images/sharp"; NEVER putAvatar, NEVER putBlob under the bare hash,
    NEVER a DB write, NEVER deleteBlob, NEVER a persona table. Progress every
    100; summary {written, skipped, missingMaster, failed}; non-zero exit if
    failed > 0. Idempotent: a second `--write` writes 0. The script refuses
    to start below 10 GB free on the blob dir's filesystem (`df`), and
    refuses blobs.ts's local fallback when `CHAR_ENV` is not dev (the same
    guard Session 1's migrate script had).
  - A unit-ish test in a DB suite is optional; the proof is the run below
    plus the invariant check in Part 2.
  Run it on dev, with the owner's `next dev` left running: `df -h .` (STOP
  below 10 GB free); `du -sh data/blobs`; `ls data/blobs | wc -l`;
  `--dry-run` (record counts); `--only avatars --write`; `--only images
  --write` (record each summary and wall time — expect ~3 400 + ~3 600
  encodes, tens of minutes, the machine busy on two cores); `--write`
  again (expect written 0); `du -sh data/blobs` after (expect ≈ +1.2 GB);
  `ls data/blobs | grep -vc '\.'` before and after must be IDENTICAL (no
  master appeared, moved or vanished), and so must the `.avatar$` count.

PART 2 — NOTHING CHANGED: the master ledger. For every reachable
  `character_card.avatar_hash` and every non-refused `generated_image.hash`
  that has a master object: sha256(master bytes) === the key (a read-only
  node script in the scratchpad against data/blobs; ~9 000 reads, minutes).
  Report rows / matched / mismatched; mismatched must be 0. Compare the
  avatar half to Session 1's `data/avatars-migration/baseline-2026-10-18.csv`
  lengths: every baseline hash still has a master of the same length.

PART 3 — THE GATE, as CI runs it. `npm run ci:local` (note: Session 1 left it
  red for non-image reasons — catalog template, NEXT_PUBLIC wiring,
  env-contract, test:langfuse; it is fail-fast, so run the later phases by
  hand past a known failure). The booted suites ONE AT A TIME: test:images,
  test:studio (on a scratch DB if the dev `next dev` makes it flaky),
  test:creator-build; then test:route-guard, test:character-store;
  test:db-residue LAST. `npm run check:env .env.production.example` —
  nothing image-related may have appeared or been dropped.

PART 4 — THE STORE, end to end (own server, own NEXT_DIST_DIR). The ten
  oldest and five newest characters with an avatar: /api/avatars/<cardId>
  → png, sha256 == avatar_hash, immutable; `?s=160` → webp, decodes to
  width 160, immutable (post-backfill); `?s=400` → webp 400. Every live
  published card: /api/public-avatars/<cardId>?s=400 logged-out 200 webp
  max-age=86400. The ten oldest and five newest generated images:
  /img/<hash> → png sha256 == hash; `?view=1` → webp long edge ≤ 1200;
  `?tile=1` → webp width 400. Zero 404s. Record sizes: master / view / tile
  / avatar160 / avatar400 for one creator portrait.

PART 5 — THE BROWSER (/qa-only): logged-out, the dev browser-pass account,
  the admin account; desktop and 390 px coarse pointer.
  1. Session 1's five characters (828yyvxpqt6z, mwts8xezcvaw, 5zkwnvvfzswy,
     xj72y9p8xpw3, a8v2438n4zty) and chats 66h6hens5uc5, 9w9cgwyybam7:
     every avatar and image renders in /characters, the editor, the chat
     header, the transcript, the gallery panel, Discover, /c/ — scroll both
     chats to the top. 0 console errors. This is the "nothing broke" check.
  2. Network totals (transferred): logged-out Discover first load (the
     requirement's baseline is 30.9 MB of avatars) — expect < 1 MB of
     avatars; a reload → 0 avatar requests; one lightbox open < 300 KB; a
     chat room with 30 replies: ONE `?s=160` request per distinct card.
  3. Create a character with an uploaded avatar → renders at every tier;
     edit without upload → avatar kept. Generate one image (a few cents) →
     view + tile exist within seconds of delivery; "Use as avatar" → new
     card, avatar_hash = generation hash, `.avatar`/`.avatar160`/`.avatar400`
     exist; delete that image from the studio → master + tile + view purged,
     all three avatar objects intact, avatar still renders (§1.3 semantics).
     Publish the character → the gate passes on the crossover avatar. If no
     image provider is configured, apply an existing image and SKIP the
     delete — never delete pre-existing data; say so.
  4. Downloads: lightbox ⋯ → Download and the studio download → `.png`,
     sha256 == hash.
  5. Error paths on a SCRATCH server (scratch DB + scratch CHAR_BLOB_DIR,
     seeded like scripts/image-tests.ts): remove `.view` → lightbox renders
     the PNG, no error, header bounded; remove `.avatar160` → peek renders
     the master with max-age=3600; remove the master → today's broken state
     + one `images.serve` / `avatars.serve` report each, no stack to the
     client.
  6. An email preview (CHAR_FAKE_EMAIL_LOG / the dev mail sink) that embeds a
     character: the `<img src>` is the bare /api/public-avatars URL (no
     `?s=`).
  Record pass/fail per step with the URL; screenshots for 1, 2 and 5.

PART 6 — VISUAL. `npm run test:visual` (or the narrow crawl Prompt 5 used)
  must be clean against Prompt 5's accepted baselines. Any diff now is a
  regression.

FIX — only these, each its own commit: a failing suite whose cause is in
the Session 2 range; a stale comment or doc line; a missing error report on
a missing-master path; the backfill script's own bugs. Anything larger —
and ANY master mismatch in Part 2 — goes to §Leftovers › Prompt 6 with
file:line and the exact reproduction, the status box becomes "✅ verified —
N leftovers", and a master mismatch is the FIRST line of the final message.

REPORT. One table per PART (check, result, evidence); the ledger line
(rows / matched / mismatched); the backfill summary and the data/blobs
delta; the before/after transfer numbers next to the requirement's §0
baseline; screenshots (absolute scratchpad paths); what was NOT tested and
why. No "everything works" without the table behind it.

CLOSE OUT per the Contract: tick Prompt 6, write §Leftovers › Prompt 6, tick
step G in the requirement's §11.3 and fill its §9 "done when" with the
measured numbers, commit via git-committer on feat/image-derivatives-6
(script / fixes / docs as separate commits), merge --no-ff into main,
re-run typecheck+lint+guards on main, delete the branch. Remind the owner
in the final message: staging and prod get the backfill by running
`npm run images:derivatives:backfill -- --write` in the app container
after the deploy; prod is still blocked on `CHAR_R2_*`.
```

**▲ COPY TO HERE ▲**

---

## Leftovers

Each session appends its own entry. Keep file:line references; convert
relative dates to absolute. Prompt 2 and 4 record the per-surface tier
tables and the transfer numbers; Prompt 5 records the Cloudflare verdict
and the visual acceptances; Prompt 6 records the backfill summary, the
master ledger and the final numbers against the requirement's §0 baseline.

### Prompt 1

Done 2026-10-18 on `feat/image-derivatives-1` (merged `--no-ff` into `main`).
What shipped: `viewKey` / `VIEW_CONTENT_TYPE` / `imageObjectKeys` and the
widened `BLOB_KEY_RE` in `src/lib/images/blobs.ts`; `tiles.ts` → `derivatives.ts`
with `encodeView` / `putView` (1200 px long edge, q85, best-effort);
`putView` after `putTile` in `deliver.ts`; `IMAGE_VIEW_PARAM` /
`imageViewPath` / `imageViewUrl`; `/img/[hash]?view=1` through the unchanged
authorization (`Variant` in `route.ts`, both flags → tile); `viewUrl` on
`GeneratedImageViewSchema` + `GalleryTile` + `GalleryImage`, set by the three
builders; `store.ts` deletes `imageObjectKeys(hash)`, `purge.ts` emits three
URLs. Verified: typecheck, lint, `test:guards`, `npm test` (2082 pass, 1
pre-existing fail — below), `test:images` 380/380 (354 before + 26 new),
sabotage proof (adding `deleteBlob(hash + ".avatar")` to the deleter failed 3
checks, reverted), `test:db-residue` clean, browser pass on a port-3030 server
(new image → `?view=1` image/webp RIFF; pre-prompt image → image/png fallback;
`/images` and the viewer unchanged, 0 console errors).

- **Measured view size (real masters, `encodeView` on `data/blobs`,
  1248×1824 → 821×1200 WebP q85):** 54 804 B / 79 068 B / 108 598 B for
  masters of 4 437 971 / 4 888 208 / 5 165 871 B (≈ 1.2–2.1 % of the PNG,
  well under the requirement's ~300 KB estimate; the tiles were 13.6 / 18.7 /
  30.6 KB). The fake-provider image in the browser pass is a 4 784 B PNG, so
  its view (1 856 B) does not show the "few hundred KB" scale — the numbers
  above do.
- **A fourth `GalleryTile` builder exists on the client:**
  `src/app/(public)/u/[handle]/profile-tabs.tsx:235` hand-assembles a
  `GalleryTile` from a `GalleryImage` (now passes `viewUrl` through; no
  hand-built URL). Prompt 2 should know the profile images tab goes through
  it.
- **Pre-existing, not from this prompt:** `npm test` has one red file,
  `src/lib/env-contract.test.ts` — `DISCORD_BOT_TOKEN` is documented in
  `.env.production.example:116` but not forwarded by
  `docker-compose.prod.yml`. Nothing on this branch touches either file
  (Session 1 already listed env-contract as red in `ci:local`).
- **Blob residue (pre-existing class, now 3 objects per orphan instead of
  2):** after the two `test:images` runs `data/blobs` holds 32 `<hash>.view`
  files with a master and tile beside them and NO `generated_image` row —
  deliveries some suite does not push into `deliveredHashes`. The same class
  already existed for tiles (7 848 `.tile` vs 5 443 masters on 2026-10-18).
  `test:db-residue` is DB-only and stays green. Not touched under the
  zero-data-loss rule; a future orphan sweep (or the Prompt 6 ledger) is the
  place to count them.
- **The private viewer's filmstrip fetches ~24 bare masters (~1.4 MB each)
  per open** — visible in the port-3030 Network list on `/images/<ref>`.
  Expected today; Prompt 2 switches it to `tileUrl`.
- The booted verification server appended `.next-verify-derivs/types` lines
  to `tsconfig.json` (known own-server trap); restored with `git checkout`
  before committing. Not tested: R2 (`usingR2()` branch) — dev is the on-disk
  fallback, as for the tile.

### Prompt 2

Done 2026-10-18 on `feat/image-derivatives-2` (merged `--no-ff` into `main`).

**Wire shapes (one declaration each, filled server-side by ONE builder,
`imageTierUrls(hash)` in `src/lib/images/urls.ts`).** `tileUrl` + `viewUrl`
added to `GeneratedImageDeliveredSchema` (`validators.ts` — the POST
`/api/images` body and the render-task poll, `render-tasks.ts`); a new
`studioImageWireSchema` (`studio-schema.ts`) replaces the three inline
`{ id, url }` shapes (turn images, turn reference, the turn-image POST),
built in `sessions.ts` `turnToWire` and `turns.ts`; the client's
`StudioReference` is now that type. `Neighbour` (`image-neighbourhood.ts`)
carries `tileUrl` + `viewUrl` instead of `url` (no consumer needed the
master). Discover's `CardGallery.images` and its zod twin
(`discover-search-row.ts`) carry `{ publicId, tileUrl, viewUrl }`.
`HeroImage.url` → `viewUrl`. Nothing on the client builds a tier URL —
`session-pill.tsx` calls `imageTilePath()` on a hash the server sent, as
the prompt specified.

**Per-surface tier table (after).**

| surface | file | tier |
| --- | --- | --- |
| private viewer stage + ‹ › preload | `images/[ref]/page.tsx` | view |
| private viewer filmstrip | same, `lightbox-stage.tsx` | tile |
| `/i` stage + ‹ › preload | `(public)/i/[id]/page.tsx` | view |
| `/i` filmstrip | same | tile |
| `/i` ⋯ Download | `lightbox-menu.tsx` | master, now named `imageDownloadName(character, hash)` |
| chat gallery panel grid / lightbox / ⋯ Download | `gallery-panel.tsx` | tile / view / master |
| chat image-mode result grid / lightbox / Download | `chat-image-mode.tsx` | tile / view / master |
| chat header strip | `chat-header.tsx` | tile |
| **mobile gallery door thumb (44 px)** — not on the list | `chat-panel.tsx:1139` → `MobileGalleryPill` | tile |
| studio canvas stage + lightbox / Download / ↪ | `studio-canvas.tsx` | view / master / the wire image |
| **studio mobile fullscreen viewer** — not on the list | `studio-room.tsx:374,380` | view |
| studio thread grid, thread + composer reference chips | `studio-thread.tsx`, `studio-composer.tsx` | tile |
| studio session pill thumb | `session-pill.tsx` | tile |
| image-library viewer modal | `image-library.tsx` | view |
| image studio result + lightbox | `image-studio.tsx` | view |
| publish confirm preview (72×96) | `publish-image.tsx` via its 3 callers | view — the tier the stage already shows, so a cache hit |
| `/c/` hero lightbox | `character-hero-art.tsx` | view |
| **`/c/` Gallery section grid (300×400)** — not on the list | `character-profile.tsx:796` | tile |
| **sidebar "YOUR LATEST"** — not on the list | `nav-images.tsx:190` | tile |
| creator portrait rail cell | `build-portrait-rail.tsx:280` | tile |
| **cast Ready card cells + its lightbox** — not on the list | `build-ready-portrait.tsx:295,91` | tile / view |
| Discover card carousel frames | `discover-card.tsx` | tile; the 2×2 **spotlight** takes view (its box outgrows 400 px — §3.3 "ambiguous → larger") |

Deviations from the prompt text, each deliberate: (1) the chat gallery
panel keeps `src` = the master and gains a `view` field instead of
`src: img.viewUrl` — `src` is the image's IDENTITY there (`img.src ===
currentPortrait`, `onUsePortrait(viewing.src)`), so swapping it would have
broken "Use as chat portrait". Card art has no view and falls back to `src`.
(2) `build-portrait-rail.tsx:48` is the card AVATAR (`detail.character.
avatarUrl`), Prompt 4's tier — untouched; the rail CELL was :280 and there
is no lightbox in that file. (3) `image-library.tsx:386` is the publish
preview, not a lightbox — it takes `viewUrl` (cache hit on the open view).

**Not touched, on purpose:** downloads (`gallery-panel.tsx`,
`studio-canvas.tsx`, `chat-image-mode.tsx`, `studio-library-modal.tsx`),
OG, the publish screen, `applyImageAsAvatar`, the profile-avatar picker; the
creator avatar rail and avatar-generation modal (avatars — Prompt 4).

**Verified.** `typecheck`, `lint`, `test:guards` (exit 0, incl.
`test:image-strips` 7 picker rows + `test:community-urls`) clean; `npm test`
2086 pass + the pre-existing `env-contract` red (Prompt 1's). Tier
assertions added: `gallery-panel.test.tsx` (grid = tile, lightbox = view,
Download = master + `mirelle-aaaaaaaa.png`; card art falls back),
`chat-image-mode.test.tsx` (result grid = tile; lightbox = view, Download =
master), `image-library.test.tsx` (cell = tile, viewer = view),
`image-studio.test.tsx` (result = view), `character-hero-art.test.tsx`
(viewer = view), `build-portrait-rail.test.tsx` (cell = tile),
`studio-thread.test.tsx` (grid + reference chip = tile),
`studio-composer.reference.test.tsx` (chip = tile), `chat-header.test.tsx`
(strip = tile), new `lightbox-menu.test.tsx` (Download = master,
`kayla-brandt-cccccccc.png`). `test:studio` **211/4 on the dev DB** — the
same four queue/wallet checks Session 1 recorded as the dev-DB collision —
and **215/0 on scratch DB `char_imgd2_scratch`**; `test:db-residue` clean
on both.

**Browser pass** (`$B` headless — Aside is not installed; own server
:3031 + `.next-verify-d2`, dev DB + `data/blobs`; QA account). Every
surface above was read off the DOM + Resource Timing: stages/preloads
`?view=1` `image/webp`, cells `?tile=1` `image/webp`, zero bare `/img/` on
any page except Download hrefs; 0 app console errors (only the HMR socket
of a restarted server). Desktop 1280 and 390 px (`/i` and the private
viewer, screenshots render the view). Download bytes = master: sha256 of
the served Download href equals the hash for the studio canvas, the chat
gallery ⋯ (`image/png`, 832×1216) and `/i` ⋯ (`amara-sterling-3f95a0b5.png`).
Live delivery through the new wire shape exercised in chat image mode with
`CHAR_FAKE_IMAGE=1` (2 rows; deleted after with `deleteUserImage`, blobs gone).
**The private viewer has no Download control** — the prompt's check 1
Download was proven on the other three instead.

**Error path** (scratch server :3032, scratch DB + scratch `CHAR_BLOB_DIR`,
two real masters copied in and seeded like `seedImage`): with one image's
`.view` + `.tile` removed, the viewer stage, ‹ › preload, filmstrip and the
`/images` grid all render it from the PNG (200, 4 792 591 B, naturalWidth
1248), 0 console errors from `/img/`. With the master removed too: the stage
is the broken-image state, 404 with a 9-byte body, no stack; GlitchTip got
**exactly one `images.serve` event per request** (1 for the browser's stage
request, 3 for three curls bare/`?view=1`/`?tile=1` — the derivative miss is
never reported). The only other 404 was the seed character's avatar (fixture
had none). Scratch DB dropped, scratch blobs removed.

**Numbers** (transferred, Resource Timing `encodedBodySize`; "before" = the
master of every image the same page requested — the old code fetched the
bare path for each — de-duplicated by hash):

- **One lightbox open** (`/images/fa7gp4axkx5q`, a 1248×1824 render, 3 views
  + 57 lazy filmstrip cells): **138.9 MB → 1.76 MB** (1.3 %). Stage alone
  4 792 591 B PNG → 86 614 B WebP.
- **One Discover first load** (logged out, 15 cards): **unchanged by this
  prompt — 39.5 MB total, 32.4 MB of it avatar masters** (Prompt 4's
  surface). Gallery frames load only on hover; a hover-cycle frame was a
  1.69 MB / 2.08 MB PNG and is now a 17.0 KB / 14.2 KB tile.

**Leftovers / discovered.**
- 🟡 **Most dev images have no view yet**, so on dev a `?view=1` request
  falls back to the PNG until Prompt 6's backfill. To measure the real tier
  this pass WROTE views (additive, `putView`, masters only read) for the QA
  account's 107 images, plus tile + view for the two live published images
  (`3f95a0b5…`, `adeb3d12…`), which had **no `.tile` at all** (published
  2026-08-09/24) — so **Prompt 6's backfill should write missing tiles too**,
  not only views; it will find these 111 objects already present and skip
  them.
- 🟡 **A pre-backfill fallback is cached under the tier URL**: `/img/<h>?tile=1`
  served as the PNG fallback carries the route's normal `public,
  max-age=86400` (owner: `private, max-age=3600`), so a browser/edge keeps the
  PNG under the tile URL for up to a day after the derivative appears (seen
  live: the `/i` filmstrip kept the cached PNG). Bounded and self-healing — the
  generated-image analogue of requirement §4.7 pitfall 1; Prompt 5 may want a
  shorter max-age on fallback responses.
- `chat-image-mode.tsx:951`'s Download is a bare `<a download>` (saves as the
  64-char hash) — the same bug fixed in `lightbox-menu.tsx`, left because the
  prompt said not to touch it. One-line fix: `download={imageDownloadName(characterName, viewing.hash)}`
  (the batch image would need `hash`).
- The thread-bubble reference chip (`studio-thread.tsx:59`) renders only
  after sending a turn; its tier is proven by `studio-thread.test.tsx`, not
  the browser pass.
- No surface left unclassified.

### Prompt 3

Done 2026-10-18 on `feat/image-derivatives-3` (merged `--no-ff` into `main`).

**What shipped.** `AVATAR_SIZES = [160, 400]` / `AvatarSize` /
`AVATAR_PEEK_WIDTH` / `AVATAR_TILE_WIDTH` / `AVATAR_DERIVATIVE_CONTENT_TYPE`,
`avatarKey(hash, width?)` and the `?s=` parser (`AvatarSizeSchema` =
`z.coerce.number().pipe(z.literal(AVATAR_SIZES))`, `parseAvatarSize`) all in
`src/lib/images/blobs.ts` — ONE list; `BLOB_KEY_RE` was not widened (it already
took `.avatar\d{2,4}`). `encodeAvatarDerivative` (q80) + `putAvatarDerivatives`
(per-width best-effort, `reportError("avatars.derivative", …, { hash, width })`)
in `derivatives.ts`; `putAvatar` calls it AFTER the master `putBlob` and still
returns `sha256(master)`. `getAvatarStream(hash, size?)` returns
`AvatarStream = BlobStream & { contentType, derived }`; `fetchAvatar(id, size?)`
and `fetchPublicAvatar(cardId, size?)` now return that object instead of a
`Response` (`lengthHeader` takes `{ size }`), so both routes set `Content-Type`
from the object served. `/api/avatars` answers `private, max-age=3600` (+
`Vary: Cookie`) when a size was requested but the master was served, else the
year-long immutable; `/api/public-avatars` stays `public, max-age=86400` for
every case. `characterAvatarUrl(cardId, size?)`, `publicAvatarApi(cardId,
size?)`, `AVATAR_SIZE_PARAM = "s"` and `avatarSized(path, size)` in
`api-urls.ts` (which gained its first imports: `withParam` and a type import —
both client-safe). No surface passes a size yet; `Character.avatarPath` is the
master URL.

- **A fourth reader of `fetchAvatar` exists**: `src/lib/community/og.ts:152`
  `characterArt` buffered `fetchPublicAvatar`'s Response. It now buffers the
  returned stream — still the MASTER (no size), per §4.1. (`grep fetchAvatar`
  misses it because the call is `fetchPublicAvatar`.)
- **Derivative sizes, one real creator avatar** (the §10.3 crossover of
  generation `4b9e37ae…`, a 4 311 409 B PNG master): `.avatar160` **5 336 B**,
  `.avatar400` **33 876 B** — 0.12 % / 0.79 % of the master. The uploaded
  832×1216 noise PNG of the browser pass (3 041 801 B) gave 9 914 / 108 374 B
  (noise is the worst case for WebP; a real portrait is the first pair).
- **`test:creator-build` wall time**: 12.55 s before → 12.51 s / 10.95 s after
  (two runs; 331/0 both). No change worth noting — the suite's portraits are the
  fake provider's small PNGs, so both derivative encodes are milliseconds.
- **Sweeps**: `removeAvatarBlobsWithPrefix` / `removeAvatarBlobs`
  (`scripts/lib/test-avatars.mjs`, `isAvatarObjectName` = `.avatar` or
  `.avatar\d+`), `wipeTestFootprint`'s `avatarHashPrefix` (through it) and
  `visual-flow.ts` `deleteFlowUser` now take master + derivatives. Two suites
  had their OWN hand-rolled avatar deletes that the prompt did not list and that
  left derivatives on the first run: `scripts/creator-build-tests.ts:2503` (70
  `.avatar<width>` objects per run — it deleted exactly `<hash>` and
  `<hash>.avatar`, so its tiles/views were ALSO residue; now `imageObjectKeys` +
  the three avatar keys, and a run leaves 0 objects, measured 17 336 → 17 336)
  and `scripts/image-tests.ts` `testCardPortrait`, whose `/portrait` render was
  one of the Prompt 1 "deliveries no suite pushes into `deliveredHashes`" (now
  pushed into both lists). `test:images` 401/0 twice; the dev blob dir's
  `.avatar` / `.avatar\d+` counts are unchanged across a run (3 515 / 6).
  The 70 orphans from the one pre-fix run were removed by hand after a per-hash
  check that the master was already gone (the suite had deleted it) — nothing
  with a live master was touched. `test:db-residue` is DB-only, so it cannot
  prove a blob sweep; the counts above are the proof.
- 🟡 **`test:studio` writes avatar derivatives it never sweeps**
  (`scripts/studio-tests.ts:1834` `applyImageAsAvatar` on a fake-provider
  render; its cleanup is `wipeTestFootprint` with no `avatarHashPrefix` and no
  blob loop). Pre-existing for the master and the render's PNG/tile/view; now
  two more objects per run. Not run in this prompt (not on its list; Session 1
  recorded it flaky on the dev DB). Fix when it is next touched: push the
  applied hash into a swept list, as image-tests does.
- 🟡 **Orphan `character_card` rows keep orphan avatar objects "referenced".**
  creator-build (and `image-tests`' crossover/import cards) leave content-
  addressed card rows with no lineage behind; a "does any card reference this
  hash" orphan check therefore says yes for objects whose master the suite
  already deleted. Prompt 6's ledger / a future orphan sweep should count a
  master-less derivative as an orphan regardless of card rows.
- The six `.avatar\d+` objects that remain on dev belong to two cards with live
  masters (`Marker`, a 2026-10-08 orphan card re-put by some suite each run, and
  one `Imported Portrait <RUN>` from the pre-fix `test:images` run) — left under
  the zero-data-loss rule; Prompt 6 can count them.
- Browser pass (own server :3033 + `.next-verify-d3`, QA account via the cookie
  trick): create with an uploaded avatar → `select avatar_hash` =
  `sha256(<hash>.avatar)` exactly, three objects, `.avatar160`/`.avatar400`
  RIFF/WEBP at 160/400 px; `?s=160` → `image/webp`, `private, max-age=31536000,
  immutable`; bare → `image/png` immutable; Session-1 character `828yyvxpqt6z`
  (card `581089a6…`, no derivative) `?s=160` → `image/png` 1 788 785 B,
  `private, max-age=3600`; logged-out → 401; `?s=999` → master; applying
  generated image `dsx6ku3krg82` → `avatar_hash` = its hash and three objects
  beside it; a live published card `?s=400` logged-out → `image/png` fallback,
  `public, max-age=86400`; the unpublished new card → 404. The throwaway
  character was soft-deleted through `DELETE /api/characters/<ref>` after (its
  avatar objects stay — content-addressed, no deleter, by design). The server
  appended `.next-verify-d3/types` to `tsconfig.json` again; restored.
- `npm test`: 2 092 pass + the pre-existing `env-contract` red (Prompt 1's).
  `Vary` on the signed-in route is `Cookie` plus Next's RSC members, so the
  suite asserts `includes("cookie")` like the `/img` block does.
- Not tested: R2 (`usingR2()`) — dev is the on-disk fallback; `test:studio`
  (above). Prompt 4 note: `AVATAR_PEEK_WIDTH` / `AVATAR_TILE_WIDTH` live in
  `blobs.ts` (server-only — it imports the S3 client), so a `"use client"`
  surface passes the literal `160` / `400` typed as `AvatarSize` (type import,
  erased) or the constants move to a pure module; `avatarSized` itself is
  client-safe.

### Prompt 4

Done 2026-10-19 on `feat/image-derivatives-4` (merged `--no-ff` into `main`;
run on Fable 5.1, not the Opus 5.5 the run box named).

**The convention (ONE, written on `avatarSized` in `src/lib/api-urls.ts`):**
every wire shape keeps carrying the MASTER avatar URL (`Character.avatarPath`,
`ChatRow.characterAvatar`, the Discover / library / studio-picker rows); the
component that renders the box applies the tier at the `<img>` with
`avatarSized(path, AVATAR_PEEK_WIDTH | AVATAR_TILE_WIDTH)`, or passes `size` to
`characterAvatarUrl` / `publicAvatarApi` when it builds the URL from a cardId
itself. The server never ships a sized field. The one wrinkle: a polymorphic
`imageUrl` (an inbox row, a favorites cell — an avatar OR a generated image) is
sized where it is BUILT (`notifications.ts`, `favorites.ts`), because only the
builder knows it is an avatar and the row type fixes the box. The widths moved
to a PURE module, `src/lib/images/avatar-sizes.ts` (`AVATAR_PEEK_WIDTH`,
`AVATAR_TILE_WIDTH`, `AVATAR_SIZES`, `AvatarSize`, the `?s=` parser);
`blobs.ts` re-exports them so every server reader kept its import, and a
`"use client"` file imports the width from there (the store pulls in the S3
client). `CharacterPortrait` gained `lightboxSrc` (default = `src`) —
pitfall 2's split; `discover-card.tsx`'s frames turned out to be TILES (the
card only cycles; the /c/ page owns the open view), the spotlight's portrait
stays on the master (its 2×2 box outgrows 400 px and an avatar has no view
tier). `build-ready-portrait.tsx` / `portrait-painting.tsx` /
`creator-cast.tsx` were audited and left on the master (below).

**Tier table (every `avatarPath` / `characterAvatarUrl` / `publicAvatarApi`
render site in `src/`; classified by the box's LARGER side — ≤ 80 css px peek,
≤ ~300 tile, else master; ambiguous → larger).**

| tier | surface | file:line | box |
| --- | --- | --- | --- |
| peek `?s=160` | reply avatar | `chats/[id]/message-row.tsx:444` | 24 px |
| peek | chat list row | `chats/(index)/chat-list-row.tsx:34` | 48 px |
| peek | studio picker rows + trigger | `studio/studio-character-picker.tsx:97,120,209` | 28 / 24 / 36×44 |
| peek | studio finder rows | `studio/studio-finder.tsx:406` | 28 px |
| peek | studio tile (home, community shelf, both modals) | `studio/studio-tile.tsx:43` | 52 px |
| peek | studio room phone avatar | `studio/studio-room.tsx:195` | 40 px |
| peek | guest studio header | `studio/guest-studio.tsx:76` | 80 px |
| peek | lightbox funnel header | `lightbox-stage.tsx:196` via `images/[ref]/page.tsx:135` + `(public)/i/[id]/page.tsx:450` | 36×44 |
| peek | Discover resume row thumb | `discover/discover-resume-row.tsx:98` | 44×56 |
| peek | character peek modal title | `discover/character-peek.tsx:149` | 32×40 (prompt said tile) |
| peek | character sheet blur-fill | `chats/[id]/character-sheet.tsx:102` | a blurred smear |
| peek | story rows | `community/story-rows.tsx:122` | 40×50 |
| peek | fork / branch confirm | `community/fork-chat.tsx:287` | 28×36 |
| peek | story page message avatar + CharacterChip | `(public)/s/[id]/[[...slug]]/page.tsx:501,672` | 24–30 / 32×42 |
| peek | /c/ remix-source chip | `(public)/c/[id]/[[...slug]]/character-profile.tsx:1272` | 22×28 |
| peek | publish-chat PreviewAvatar (both uses) | `chats/[id]/publish-chat.tsx:944` | 22–28 px |
| peek | creator suggestion faces | `(app)/ideas/creator-suggestions.tsx:611` | 36 px |
| peek | inbox lead/trail art | built in `community/notifications.ts:381,580` | 40 / 36×48 |
| tile `?s=400` | Discover card portrait (`frames[0]`) | `discover/discover-card.tsx:127` | 180–300 px; spotlight = master |
| tile | library grid (`CharacterPortrait src`; `lightboxSrc` = master) | `(app)/characters/(index)/library-grid.tsx:138` | 2–4 cols |
| tile | archived grid, same split | `(app)/characters/(index)/page.tsx:175` | 2–4 cols |
| tile | character sheet header art (contained) | `chats/[id]/character-sheet.tsx:110` | 340×176 (prompt said peek) |
| tile | story card portrait | `community/story-card.tsx:93` | 72×96 (prompt's tile) |
| tile | studio canvas empty-state ghost | `studio/studio-canvas.tsx:294` | 92 px |
| tile | /t/[tag] character cell | `(public)/t/[tag]/page.tsx:302` | 2–4 col masonry |
| tile | /u/[handle] characters tab | `(public)/u/[handle]/profile-tabs.tsx:178` | 120–150 tall |
| tile | /p/[id] story cards | `(public)/p/[id]/[[...slug]]/page.tsx:486` | 240×120 |
| tile | /c/ remixes rail | `character-profile.tsx:1187` | 144×96 |
| tile | favorites cell | built in `community/favorites.ts:175` | 200×150 |
| master | /c/ hero + phone banner (`CharacterHeroArt`/`Banner`) | `character-profile.tsx:398,485` | 222 / 390 px wide, opens the viewer |
| master | chat desktop portrait panel + mobile art strip | `chats/[id]/chat-header.tsx:57,283` | 300–400 px column / full-width 210 px (prompt said peek) |
| master | character sheet lightbox | `character-sheet.tsx:242` | open view |
| master | `CharacterPortrait.lightboxSrc`, zen cinematic backdrop | `character-portrait.tsx`, `chat-panel.tsx:1085` | open view |
| master | cast Ready card portrait + skeleton + `BuildReadyPortrait` | `creator-cast.tsx:609`, `portrait-painting.tsx:168`, `build-ready-portrait.tsx:83` | 300 px column / phone-width square — ambiguous → larger |
| master | editor preview, chat gallery card art (`cardArt` is the image's identity) | `characters/[id]/page.tsx:117`, `chat-panel.tsx:1547` | — |
| master | publish-flow previews (what goes public; remix-collision compare) | `character-publish-flow.tsx:289,812`, `publish-chat.tsx:335` | — |
| master | email, OG, publish screen, `published-characters.ts:300`, `library.ts` apply responses, admin moderation thumb | — | by rule / identity |
| skip | persona avatars, Discover profile avatar (`/img`) | — | not character avatars |

**Also fixed in passing (generated-image masters in thumbs, Prompt 2's
class, two lines):** the inbox's image-target thumb (`notifications.ts:425`,
`imagePath` → `imageTilePath`) and the favorites image cell (`favorites.ts:236`,
the ABSOLUTE `imageUrl` → relative `imageTilePath` — the same wrong-origin bug
the inbox comment already named).

**Verified.** `typecheck`, `lint`, `test:guards` exit 0; `npm test` 2 104 pass
+ the pre-existing `env-contract` red (Prompt 1's); `test:db-residue` clean (no
DB suite ran — only vitest). New tier tests: `character-portrait.test.tsx`
(grid = `src`, viewer = `lightboxSrc`, gallery outranks both, tapToExpand),
`discover-card.test.tsx` (grid = tile, spotlight = master), and assertions in
`message-row` (peek), `chat-header` (both headers master), `character-sheet`
(blur peek / art tile / lightbox master), `creator-cast` (Ready card master, no
`?s=`), `studio-character-picker`, `studio-home`, `studio-finder` (peek).

**Browser pass** (`$B` headless; own server :3034 + `.next-verify-d4`, dev DB
+ `data/blobs`; QA account, logged out, admin; 1280 and 390 px). To measure
the real tier the pass WROTE `.avatar160`/`.avatar400` additively for the 58
live-published + QA-owned current cards and the chat's card (masters only
read) — Prompt 6's backfill will find them present. The two pre-Session-2
refs were deliberately left without derivatives.

1. **Chat room** (`/chats/k8u8tjrpe38j/prs9iv3eiu35`, 71 messages, 34 reply
   avatars): all 34 `<img>` are `?s=160`; **ONE** request, `image/webp`,
   **3 066 B**, `private, max-age=31536000, immutable` (the same card's
   master is 1 998 273 B); the two art headers (desktop panel + mobile strip)
   request the master once. Page encoded total 7.15 MB → 5.16 MB; the reply
   avatar's share 1 998 273 → 3 066 B. 390 px identical. Character sheet:
   header imgs `[?s=160 (blur), ?s=400]`, the lightbox opens the bare master.
   0 console errors.
2. **/characters** (24 cards, 22 distinct avatars): every grid `<img>` is
   `?s=400` — 21 × `image/webp` (max 33 876 B) + the pre-Session-2 card's
   `image/png` fallback (1 414 659 B, `max-age=3600`), 1.83 MB in all; the
   expand control opens the MASTER (`/api/avatars/b59f…` with no `?s=`,
   grid was `…?s=400` — pitfall 2 proven on the request URL). The 54 QA
   masters average 2.14 MB, so the same page was ~47 MB before. 390 px same.
3. **Discover logged out, cold cache** (15 cards): 14 tiles `?s=400` via
   `/api/public-avatars` — 13 × `image/webp`, **max 46 854 B** (< 60 KB),
   0.32 MB together — plus the pre-Session-2 card's PNG fallback (1.41 MB,
   `public, max-age=86400`) and the spotlight's master (3.32 MB PNG). **First
   load transferred: 6.64 MB** (page total; 5.06 MB of it avatars) vs
   Prompt 2's 39.5 MB and the requirement's 30.9 MB baseline; with that one
   card backfilled it is ~3.6 MB, **3.3 MB of which is the spotlight master**
   (below). Open a card → the `/c/` hero `<img>` is the bare master at 222 px
   (desktop) / 390 px (phone banner). 390 px Discover: same tiers.
4. **Studio**: home tiles + finder rows + community shelf all `?s=160`
   `image/webp`, 8 distinct, 35 702 B together (max 5 926 B); the room's
   picker trigger/rows `?s=160`, the empty-canvas ghost `?s=400`.
5. **Error path** (scratch server :3035, `CHAR_BLOB_DIR` = an APFS clone of
   `data/blobs`, dev DB read-only): card A with `.avatar160` removed → the
   studio tile's `?s=160` served the master, `image/png` 4 311 409 B,
   `private, max-age=3600`, **no console error, no report**; `?s=400` still
   `image/webp`. Card B with all three objects removed → 404, the library
   grid shows the initials fallback ("SA"), and GlitchTip issue 953
   (`character_card avatar_hash has no stored object`) received **exactly 4
   events for 4 requests** (tile, grid, two curls — all `cardId` B), none for
   A's derivative miss. Scratch dir + servers removed; `data/blobs` count
   unchanged apart from the additive derivatives.
6. **Pre-Session-2 refs**: `mwts8xezcvaw`'s chat room — 1 `?s=160` img →
   `image/png` 1 414 659 B `max-age=3600`, headers master, 0 errors; the same
   card on /characters (`?s=400` PNG fallback) and on Discover (it is live
   published) above; `828yyvxpqt6z`'s studio room — picker `?s=160` and
   ghost `?s=400` both PNG fallbacks `max-age=3600`, 0 errors.
7. **Admin** (2FA cookie): `/admin/moderation` and `/characters` render, 0
   console errors (the admin account owns no characters, so no avatar
   requests to classify; the moderation thumb is untouched master).

**Leftovers / discovered.**
- 🟡 **The Discover spotlight is now the page's biggest transfer**: a 3.3 MB
  master for a 2×2 cell that renders ~400–600 css px wide. Requirement §4.4
  (2) defers a third avatar tier; Prompt 5/6 should weigh a ~1200 px avatar
  view (the generated-image `view` machinery already exists) against
  accepting it. The same applies to the `/c/` hero and the chat art headers
  (1.4–4 MB each, master by rule).
- 🟡 **Pitfall 1 seen live**: the browser kept the PNG fallback under
  `?s=160` for the full `max-age=3600` after the derivative was written (the
  first chat-room probe showed `image/png` for `?s=160` with the object on
  disk); only a daemon restart showed the WebP. Prompt 5's shorter fallback
  `max-age` idea stands.
- The hover-cycle (frames 1..n are `tileUrl`, Prompt 2) could not be driven
  in the headless driver — neither Playwright `hover` nor a synthetic
  `mouseover` advanced the frame on a card with one gallery image (the
  stretched card link intercepts; a real pointer is needed). The frame
  TIERS are pinned by `discover-card.test.tsx` and by the code (`tileUrl` /
  `viewUrl`), not by this pass.
- `chat-header.tsx` (both art headers) and `character-peek.tsx` deviate from
  the prompt's grep list, by box (table above). `character-sheet.tsx:110` is
  a tile, not the prompt's peek: 176 css px tall, 352 device px at 2×.
- The own server appended `.next-verify-d4/types` lines to `tsconfig.json`
  again; restored before committing. Probe scripts live in the gitignored
  `.gstack/tmp/`.
- Not tested: R2 (`usingR2()` branch); `test:visual` (Prompt 5's gate — image
  pixels change on every avatar surface, so expect deliberate acceptances).

### Prompt 5

Done 2026-10-18 on `feat/image-derivatives-5` (merged `--no-ff` into `main`). A
review session: nothing deleted, nothing destructive against the dev DB or
`data/blobs` (the one sabotage proof ran on a scratch `CHAR_BLOB_DIR` and was
reverted inside the same command).

**Cloudflare verdict (requirement §4.7 pitfall 8): ✅ the edge cache key
includes the query string — and the two derivative routes are not edge-cached
at all today.** The owner's blank was empty ("you investigate that yourself"),
and no token with `Zone Settings:Read` exists in the repo (the purge token has
`Cache Purge` only; both `.enc` env files carry it blank), so it was measured
from outside: a `_next/static` chunk on `char.chat` with `?cfprobe=a` went
`MISS` → `HIT`, then `?cfprobe=b` → `MISS` (caching level "Standard", full URL);
`/img/<hash>?tile=1`, `?view=1`, `/api/public-avatars/<cardId>` and `?s=160`
answered `cf-cache-status: DYNAMIC` on BOTH `char.chat` and
`staging.char.chat` (extension-less paths with no cache rule are never
eligible). Written into `docs/operations/cloudflare.md` § "Cache — the query
string is LOAD-BEARING" with the re-verify commands. Two consequences recorded
there: never "Ignore Query String" / never a cache rule on those paths that
drops the query; and `purgeImageCache` is a no-op in effect until a cache rule
exists (nothing at the edge to purge — safe, just not load-bearing yet).
**`main` may be pushed to staging.**

**Review: `/code-review high` on `e368809b9..HEAD` (28 commits, 105 files,
+3 672 / −337) plus the §4 checklist, in order.**

| # | finding | severity | fixed / left |
| --- | --- | --- | --- |
| 1 | Identity key (§4.1): every `putBlob(` in `src/` is either a master keyed by its own sha256 (`deliver.ts:150` ← `:98`, `character-store.ts:80` ← `:65`) or a derivative key fed MASTER bytes (`derivatives.ts:51,75,98`); every `createHash("sha256")` in the image path hashes master bytes — `og.ts:129` hashes what `fetchPublicAvatar(cardId)` (no size → master) streams; `applyImageAsAvatar` copies `getBlob(image.hash)` (`library.ts:515`); `image-validation.ts` and `proxy.ts` are not in the range | — | ✓ holds |
| 2 | Copy semantics + legal hold (§4.2): the only `deleteBlob(` caller in `src/` is `store.ts:125`, after the `activeHoldForHash` probe, over exactly `imageObjectKeys(hash)`. Teeth proven on a scratch blob dir: 6/6 (PNG+tile+view gone, `.avatar`/`.avatar160`/`.avatar400` kept) → with `deleteBlob(hash + ".avatar")` added, 5/6 FAILED → reverted (`git status` clean on `store.ts`) | — | ✓ holds |
| 3 | Authorization (§4.3): `/img` — one `serve()` behind the three unchanged branches; `/api/avatars` `withUser`; `fetchPublicAvatar` gates `isCardPublished` BEFORE the size; `fetchAvatar` keeps the `/ \ ..` guard and the once-per-request `avatars.serve` report with a derivative miss never reported; `proxy.ts` untouched | — | ✓ holds |
| 4 | The two lists (§4.7 pitfall 3): `store.ts` deletes `imageObjectKeys(hash)`; `purge.ts` emits `imageUrl/imageTileUrl/imageViewUrl`; `image-tests.ts:446` pins the key list and `:612–618` the three purge URLs in order | — | ✓ holds |
| 5 | Cache headers (pitfall 1/7): `/api/avatars` `immutable` only when `!fallback` (`size !== undefined && !derived` → `private, max-age=3600`); `/api/public-avatars` `public, max-age=86400` always; `/img` private hour / public day unchanged by the flag; `Content-Type` from the object in all three routes | — | ✓ holds |
| 6 | Tiers (§3.3): 12 consumers spot-checked against the Prompt 4 table — `message-row:444`, `chat-list-row:34`, `studio-tile:43`, `character-peek:149`, `notifications.ts:381,580` (peek); `discover-card:127` (tile; spotlight master), `library-grid:138` (tile + `lightboxSrc` master), `story-card:93`, `favorites.ts:175` (tile); `chat-header`, `character-hero-art` (no `avatarSized` → master); downloads on `url` (`gallery-panel:504`, `studio-canvas:190`, `lightbox-menu:94`); `email/templates.ts:61` bare `publicAvatarApi` | — | ✓ holds |
| 7 | Fragility guards: `typecheck`, `lint`, `test:guards` green before and after the fixes; no named entity in any changed `.tsx`; no hand-built tier URL outside `urls.ts`/`api-urls.ts` (comments only); `?s=` is `z.literal(AVATAR_SIZES)`; `viewUrl` is declared once per WIRE SHAPE (`GeneratedImageView`, `GeneratedImageDelivered`, `studioImageWire`, `discover-search-row`), every one filled by `imageTierUrls`; `sharp` in `src/` only via `@/lib/images/sharp` | 🟡 | **left:** six `scripts/` files import `sharp` directly, all pre-existing and outside the range — `character-store-tests.ts:18`, `legal-hold-tests.ts:27`, `card-sanitizer-tests.ts:32`, `e2e-smoke.mjs:22`, `photodna-preflight.mjs:21`, `evals/images.ts:45`; the Contract's "scripts too, by choice" is a one-line import swap each, best done as one sweep |
| 8 | Sweeps (§4.6): `test-cleanup.mjs` → `removeAvatarBlobsWithPrefix` → `isAvatarObjectName` (`.avatar` or `.avatar\d+`), `test-avatars.mjs:22–24`, `visual-flow.ts:193` all three match the digits; `test:character-store` 103/0 → `test:db-residue` clean; `data/blobs` `.avatar160` count 64 → 64 across the run | — | ✓ holds |
| 9 | `chat-image-mode.tsx:952` Download was a bare `<a download>` (saves as the 64-char hash — Prompt 2's leftover) | 🟡 | **fixed:** `Batch.images` carries `hash`, `download={imageDownloadName(characterName, viewing.hash)}`; test asserts `mirelle-11111111.png` |
| 10 | Stale "~300 KB" view estimate in `blobs.ts`, `derivatives.ts`, `validators.ts`, `community.md` (measured 55–109 KB) | 🟢 | **fixed** (comments/docs) |
| 11 | Review: `library.ts:314`, `gallery.ts:270`, `published-images.ts:258` hand-spelled `url/tileUrl/viewUrl` beside the `imageTierUrls` helper built for them | 🟢 | **fixed:** `...imageTierUrls(hash)` in all three; `render-tasks.ts:187` `RenderTaskView.image` now `{ id } & ReturnType<typeof imageTierUrls>` (rule 11) |
| 12 | Review: `character-sheet.tsx:102` fetched `?s=160` for the blur-fill AND `?s=400` for the contained art — two requests (four R2 reads pre-backfill) for one 176 px box | 🟢 | **fixed:** both layers request the tile → one URL, one request; `character-sheet.test.tsx` updated; the Prompt 4 table's "character sheet blur-fill = peek" row is now "tile" |
| 13 | Review: a `?s=` request on a pre-backfill avatar costs two sequential store GETs and streams the master, permanently until the backfill; proposal: encode-on-miss in `getAvatarStream` | 🟡 | **left by requirement §2 (2)** ("never on the serving path, no per-request sharp" — a decision not to reopen); the window closes with Prompt 6's backfill, which is why it exists |
| 14 | Review: `putTile`/`putView` and the two avatar widths encode sequentially, each decoding the PNG again | 🟢 | **left:** requirement §3.1 calls the shared raster "an optimisation, not a requirement"; libvips is capped at 2 threads so `Promise.all` buys little; revisit if delivery latency is measured as a problem |
| 15 | Review: `TILE_WIDTH` (derivatives) and `AVATAR_TILE_WIDTH` (avatar-sizes) are two `400`s; `TILE_/VIEW_/AVATAR_DERIVATIVE_CONTENT_TYPE` are three `"image/webp"`s | 🟢 | **left:** they are per-object names on purpose — the generated-image tile and the avatar tile may diverge (§4.4 (4) keeps the tile's width out of scope), and a tier that moves to AVIF changes one constant and the route's ternary stays correct |
| 16 | Review: `putAvatar` re-encodes both derivatives on an idempotent re-put of bytes that already exist; a fake (non-image) avatar in a suite sends two `avatars.derivative` reports per put | 🟡 | **left:** prod bytes always decode (`readValidatedImage` / crossover / import re-encode), so the reports are suite-only noise; skipping the encode needs `putBlob` to say whether it created (a HEAD per put) — do it with Prompt 6 if GlitchTip noise from suites matters |
| 17 | Review: `session-pill.tsx:156` calls `imageTilePath(s.thumbHash)` on the client instead of the server shipping a `thumbTileUrl` | 🟢 | **left:** it imports the ONE builder (no hand-built string; `test:community-urls` green), so the param cannot drift — the reviewer's failure scenario does not apply; done exactly as Prompt 2 specified |
| 18 | Prompt 2/4's 🟡 "a PNG fallback is cached under the tier URL for the route's full TTL" | 🟡 | **left:** `/img` private is already an hour; public is a day, which requirement §4.7 pitfall 1 accepts as bounded, and §3.1 says the cache-control branches are unchanged by the flag; the avatar route's bounded fallback is the one place the requirement asked for it, and it is there |
| 19 | Prompt 4's 🟡 Discover spotlight / `/c/` hero / chat art headers on 1.4–4 MB masters | 🟡 | **left:** requirement §4.4 (2) — a ~1200 px avatar tier is the owner's call after Prompt 6's numbers |

**Docs (requirement §8):** `blobs.ts` / `derivatives.ts` / `urls.ts` / `store.ts`
comments re-read and true (the view size corrected); `docs/architecture/community.md`
§3.3 gained the serving-tiers + cache-policies table per route and flag;
`docs/architecture/data-storage.md` §3/§5/§6 list the object kinds per hash;
`image-storage-format-and-avatar-store-2026-10-18.md` §8 Session 2 ticked and
pointed at the requirement with the measured numbers; `cloudflare.md` above.

**Visual (`npm run seed:visual` → `npm run test:visual`, the pinned Linux
browser, 1.4 h): 691 failed / 46 passed / 8 skipped / 330 did not run (the
flow + inbox-last projects depend on the crawl projects and were skipped).
Nothing was accepted.** The committed baselines date from 2026-10-01
(`1ba340e66`) and 262 `src` commits landed between them and this range's base
`e368809b9`, so 140 of the crawl's page-states fail in every viewport for
pre-existing reasons — the three inspected diffs are the Terms copy rewritten
(October 2026 update + a "Prepaid credit" section), the `/characters` page
redesigned (13 560 → 4 722 px tall) and Discover's sort/tab labels changed;
none is an image-pixel diff, and every touched surface carries that chrome
drift too, so no page qualifies for the "image pixels only" acceptance rule.
**What this range changed on screen was proven directly instead:** the
prompt's minimum set — Discover (guest + rich), `/c/`, `/i`, the `/i` lightbox,
`/characters`, chat-latest, `/images`, the private viewer, the studio home and
a studio session — rendered by a `next dev` of the base commit (`e368809b9`,
a nested worktree) and of HEAD against the SAME `char_visual` fixtures,
`.visual/blobs` and local Chromium, at phone 430×932 and desktop 1440×900,
captured back to back: **22 of 22 pairs pixel-identical** (same dimensions,
0 differing pixels — script and PNGs in the session scratchpad,
`base-vs-head.mjs` + `bvh/`). The fixture avatars/images are masters only,
so both sides render the PNG fallback; a WebP-vs-PNG pixel diff therefore
cannot appear on the gate until Prompt 6's backfill runs on `.visual/blobs`
(expected and deliberate, as this prompt's text says).

Captures that PASS against the stale baselines (the full-viewport open
views — exactly the surfaces this session switched to `?view=1`): **guest** (5): eighteen-plus, forgot-password, login, reset-password, signup; **rich** (1): eighteen-plus.

Failing page-states, by auth state (pre-existing drift; re-baseline is an
owner decision, a session of its own): **admin** (27): admin-analytics, admin-analytics-character, admin-analytics-characters, admin-analytics-engagement, admin-analytics-model, admin-analytics-models, admin-analytics-models-cost, admin-billing, admin-billing-user, admin-models, admin-moderation, admin-moderation-audit, admin-moderation-audit-30d, admin-moderation-item, admin-moderation-resolved, admin-promo, admin-promo-campaign, admin-prompt, admin-prompt-flows, admin-prompts, admin-usage, admin-usage-7d, admin-user, admin-user-chat, admin-user-chats, admin-users, admin-users-name; **empty** (22): achievements, billing, billing-payments, billing-usage, characters, characters-new, chats, chats-import, connection, favorites, ideas, ideas-new, images, inbox, lorebooks, lorebooks-new, personas, personas-new, settings, settings-account, studio, usage; **guest** (19): character, character-comments-new, discover, discover-sort, gallery, gallery-junk-sort, gallery-trending, image-landscape, image-portrait, persona, profile, profile-images, start-images-guest, stories, stories-week, story, tag, tag-images, terms; **rich** (72): achievements, billing, billing-payments, billing-usage, billing-usage-90d, cast-member-viscastaazzz, cast-member-viscastabzzz, cast-member-viscastaczzz, character, character-comments-new, character-editor-vischaraazzz, character-editor-vischarabzzz, character-editor-vischaraczzz, character-editor-vischaradzzz, character-editor-vischaraezzz, character-lore, characters, characters-az, characters-new, chat-latest, chat-vischataazzz, chat-vischatabzzz, chat-vischataczzz, chats, chats-archived, chats-drafts, chats-import, connection, discover, discover-sort, favorites, favorites-images, gallery, gallery-junk-sort, gallery-trending, idea, idea-cast, idea-spark, ideas, ideas-cast, ideas-new, image-landscape, image-portrait, images, images-az, lorebook-editor-visbkaazzzzz, lorebooks, lorebooks-new, my-image-landscape, my-image-portrait, my-image-square, persona, persona-editor-vispersaazzz, persona-editor-vispersabzzz, persona-editor-vispersaczzz, personas, personas-new, profile, profile-images, settings, settings-account, stories, stories-week, story, studio, studio-visstudaazzz, studio-visstudabzzz, tag, tag-images, terms, usage, usage-7d.

The gate also WROTE 15 new baselines for rows that had none (`achievements`,
`start-images-guest`, …) — untouched pages, so they were not committed
(`git clean`); the next gate run will write them again.

**Verified:** `typecheck`, `lint`, `test:guards` exit 0 (before and after the
fixes); vitest on the touched files (`character-sheet`, `chat-image-mode`,
`src/lib/community`, `src/lib/images`: 25 files / 260 pass);
`test:character-store` 103/0; `test:db-residue` clean. Not run: `test:images`,
`test:studio`, `test:creator-build` (no change to anything they boot — the
builder spread is type-identical and the delivered shapes are pinned by vitest);
not tested: R2 (`usingR2()`), as in every prompt.


### Prompt 6

Done 2026-10-19 on `feat/image-derivatives-6` (merged `--no-ff` into `main`; run on
Fable 5.1, not the Opus 5.5 the run box named). The owner's `next dev` was NOT
running when the session started (nothing listened on :3000), so the backfill ran
against an idle dev; the verification servers were :3036 (dev DB + `data/blobs`,
`.next-verify-d6`) and a scratch :3037 (`char_p6_scratch` + a scratch
`CHAR_BLOB_DIR`, both dropped/removed after). Colima was down at the start and was
started (`colima start`, `docker compose up -d postgres`). The Cloudflare key
INCLUDES the query string (Prompt 5), so nothing here blocks staging.

**Part 1 — the backfill script.** `scripts/image-derivatives-backfill.ts`, npm
`images:derivatives:backfill` (`--dry-run` default, `--write`, `--only
images|avatars`). Reachable = every FK onto `character_card` in `src/db/schema`:
`character_lineage.current_card_id`, `character_lineage_history.card_id`,
`published_character.card_id`, `published_character_version.card_id`,
`character_pointer.card_id`, `character_card_label.card_id`, `chat.character_id`,
`published_chat.character_card_id` (`usage.card_id` is a nullable analytics pin with
no FK and no rendering surface — excluded). Images also get a missing TILE (Prompt
2's leftover: 174 of them). One master per worker, concurrency 2, `sharp` via
`@/lib/images/derivatives` → `@/lib/images/sharp`; a dry run only `blobSize`s the
master. Guards: `CHAR_ENV≠dev` without `CHAR_R2_*` refuses; `statfs` < 10 GB free
refuses. Dev run (`df -h .` 55 GiB avail, `statfs` 70.6 GB free; `du -sh data/blobs`
25G before and after):

| run | written | skipped | missingMaster | failed | objects | wall |
| --- | --- | --- | --- | --- | --- | --- |
| `--dry-run` | images 3 538 · avatars 3 325 | 66 · 61 | 0 · 0 | 0 · 0 | 3 669 · 6 650 | 1.5 s |
| `--only avatars --write` | 3 324 | 61 | 0 | **1** | 6 648 | 94.8 s |
| `--only images --write` | 3 538 | 66 | 0 | 0 | 3 669 | 126.7 s |
| `--write` (second) | 0 · 0 | 3 604 · 3 385 | 0 · 0 | 0 · 1 | 0 | 1.4 s |

Far below the "tens of minutes": a real master decodes in ~15 ms here. The ONE
failure is `10203ae4…`, a 2-byte `AV` master (seven suite-fixture cards: Dyne / Aria /
Cira / Bram / Char A / Char B / M1 Greeting Probe, reachable through a pointer or
label row) that sharp cannot decode — correct behaviour (`Input buffer contains
unsupported image format`, exit 1, the route keeps serving the 2-byte master), but
it means a second `--write` on dev exits 1 forever; see 🟡 below.
`ls data/blobs | grep -vc '\.'` 5 514 → 5 514; `.avatar` 3 516 → 3 516; the full
name+size listing before vs after: **0 entries in before-not-after, 10 317 in
after-not-before** (3 495 `.view`, 174 `.tile`, 3 324 `.avatar160`, 3 324
`.avatar400`); bytes 26 546 400 688 → 26 874 580 428 = **+313.0 MB**, not the
predicted +1.2 GB (a view is 50–135 KB, Prompt 1's number, not §3.5's 300 KB).

**Part 2 — the master ledger** (read-only node script in the scratchpad, sha256 of
every master vs its key, 23.8 s): **images rows 3 604 / withMaster 3 604 / matched
3 604 / mismatched 0 · avatars rows 3 386 / withMaster 3 386 / matched 3 386 /
mismatched 0.** Session 1 baseline `baseline-2026-10-18.csv`: 3 494 rows, 3 493
same length, 0 different, **1 missing** — `a29f5f5f…` (91 B, a suite fixture
referenced by 44 orphan `character_card` rows, none reachable). It was ALREADY
absent in the listing taken before this session's first write (`blobs-before.txt`)
and was present in Session 1's post-prune ledger, so it vanished between
2026-10-18 05:57 and 2026-10-19 12:52 — a suite's prefix sweep, not Session 2's
code (nothing in the Session 2 range deletes an avatar key; Prompt 5 proved the
deleter's teeth). Not a master mismatch.

**Part 3 — the gate as CI runs it.** `npm run ci:local --no-db`: actionlint ✓,
drizzle-kit check ✓, typecheck ✓, lint ✓, route-guard 194/0 ✓, **✗ catalog
template** (pre-existing LLM-catalog errors: `char-flash` contextWindow 1 000 000 >
384 000, `char-prime`/`char-rp`/`char-screen` single ineligible host — nothing
image-related). By hand past it: `check:nextpublic` ✗
`NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS` missing from `.env.production.example`
(pre-existing), `npm test` 2 104 pass / 1 fail (`env-contract`, `DISCORD_BOT_TOKEN`,
Prompt 1's), `test:evals` 98/0. Booted suites ONE AT A TIME: **`test:images` 395/6
with the :3036 verification server up** — all six are the queue collision (the
server's own image worker delivered the suite's job first: `sweep delivers the
completed job — polled 0`), **401/0 with no server on the dev DB**; `test:studio`
211/4 on the dev DB (the same four Session 1 recorded), **215/0 on
`char_p6_scratch`** with a scratch `CHAR_BLOB_DIR`; `test:creator-build` 331/0;
`test:route-guard` 194/0; `test:character-store` 103/0; `test:db-residue` clean
(last); `test:guards` exit 0. `npm run check:env .env.production.example`: 22 ok ·
10 warnings · 9 errors, every error a blank secret of the EXAMPLE file (incl. the
known `CHAR_R2_*` prod blocker) — no image-related var appeared or was dropped.

**Part 4 — the store end to end** (own server :3036, QA cookie; the node probe is in
the scratchpad): 10 oldest + 5 newest current cards with an avatar — `/api/avatars/
<cardId>` 200 `image/png`, sha256 == `avatar_hash`, `private, max-age=31536000,
immutable` ×15; `?s=160` 200 `image/webp` decoding to width 160, immutable ×15;
`?s=400` width 400 ×15. Every LIVE published card (15; `archived_at IS NULL AND
removed_at IS NULL` — a first list that forgot `archived_at` produced the archived
Prompt-3 probe card's correct 404) `/api/public-avatars/<cardId>?s=400` logged out →
200 `image/webp`, `public, max-age=86400`; one of them (`Pip`, a `seed:visual`
fixture) is a 1×1 PNG master and therefore a 96 B 1×1 WebP (`withoutEnlargement`,
correct). QA's 10 oldest + 5 newest images: `/img/<hash>` 200 `image/png` sha256 ==
hash; `?view=1` `image/webp` 821×1200; `?tile=1` 400×585 — ×15 each. **0 404s.**
One creator portrait (generation `4b9e37ae…`, the Prompt 3 crossover): master
4 311 409 B / view 134 300 / tile 31 376 / `.avatar` 4 311 409 / `.avatar160` 5 336
/ `.avatar400` 33 876.

**Part 5 — the browser** (`$B` headless + the repo's Playwright for the 390 px
coarse-pointer pass; screenshots in the session scratchpad
`/private/tmp/claude-501/-Users-navid-typescript-loob/d4582f41-7e5e-42c3-9b26-96867b8ebb5c/scratchpad/p5-*.png`).

| step | result | evidence |
| --- | --- | --- |
| 5.1 nothing broke | ✅ | `/characters` (22 distinct `?s=400` WebP, 443 KB, max 33.9 KB), the five editors `/characters/{828yyvxpqt6z,mwts8xezcvaw,5zkwnvvfzswy,xj72y9p8xpw3,a8v2438n4zty}` (editor preview = master, gallery = tiles), chats `/chats/828yyvxpqt6z/66h6hens5uc5` + `/chats/mwts8xezcvaw/9w9cgwyybam7` scrolled to top with the gallery panel open (reply avatar `?s=160`, art header master, panel = tiles), Discover (guest/QA/admin), `/c/za7eyux3ac4r` + `/c/nf5n5xj37m85` (hero master, gallery tile); 1280 and 390 coarse; **0 console errors, 0 broken `<img>` on every page**; admin `/admin/moderation` + `/characters` render. Wren / Elara / Idris are not on the library's first page (the editors prove they render). |
| 5.2 network | ✅ with the known spotlight | logged-out Discover cold: **15 avatar requests, 14 tiles = 347 KB (max 46.9 KB) + the spotlight master 3.32 MB → 3.67 MB avatars, 5.26 MB page** (requirement §0 baseline 30.9 MB; Prompt 4 6.64 MB; the pre-Session-2 card's 1.4 MB PNG fallback is gone); **reload → 0 network image requests, 15 from cache**; one open view (`/images/dsx6ku3krg82`) stage `?view=1` **134 300 B** (< 300 KB), 1280 and 390; the 71-message room: 34 `?s=160` `<img>` → **ONE** request; `/images` grid 48 tiles 1.24 MB. |
| 5.3 create / edit / generate / crossover / delete / publish | ✅ (publish needed a second generation) | upload → card `28b6b5b4…`, `avatar_hash` = sha256(`.avatar`) `327dad64…`, `.avatar160` 160×234 / `.avatar400` 400×585; renders tile (`/characters` 400 natural), master (editor 832), peek + ghost (studio room `?s=160` / `?s=400`); PUT without upload → new card, avatar kept. Real generation (studio, `lustify-v8`, 17 s, ~6.5 ¢): tile 14 918 B + view 56 738 B beside a 4 269 335 B master; Set avatar → new card, `avatar_hash` = the generation hash, three avatar objects; Delete image → master + tile + view gone, row gone, **all three avatar objects intact**, `/api/avatars/<card>` bare/160/400 all 200. Publish then → **`avatar_not_generated` — by design** (a crossover whose generation was deleted is no longer provenance-eligible; Prompt 3's suite pins it), so a second generation (`wai-illustrious`) → Set avatar → `POST /api/community/characters` 200, version `screen_verdict=allow`, logged-out `?s=400` 200 WebP 26 498 B. Cleaned up after: images deleted (bytes gone), character deleted (the publication tombstoned `removed_kind=author`); the content-addressed avatar objects of the throwaway cards stay, as in Prompt 3. |
| 5.4 downloads | ✅ | studio `Download image` → `/img/<hash>` `download="p6-qa-avatar-aa25a944.png"`, bytes sha256 == hash; `/i/fziyr4yfincf` ⋯ → Download `senna-voss-adeb3d12.png`, sha256 == hash. |
| 5.5 error paths (scratch :3037) | ✅ | `.view` removed → `?view=1` 200 `image/png` `private, max-age=3600`, viewer renders 832×1216, 0 console errors, 0 reports; `.avatar160` removed → `?s=160` 200 `image/png` `private, max-age=3600`, 0 reports; masters removed → `/img` bare + `?view=1` 404 `not found` (9 B, no stack), `/api/avatars` bare 404, `?s=400` still 200 WebP (the derivative exists); GlitchTip issue 36 `images.serve` **5 events for 5 requests**, issue 953 `avatars.serve` **3 for 3**, none for the derivative hit; the viewer shows the broken-image alt and the library tile still shows the `.avatar400`. |
| 5.6 email | ✅ | `emailCharacter()` for the live Amara card → `welcomeEmail` / `lowBalanceNoticeEmail` `<img src>` = `…/api/public-avatars/ebdb1bec…` with **no `?s=`** (`templates.ts:61`); that URL serves `image/png` 1.7 MB logged out. (`npm run email:preview` uses a data-URI stand-in, so it cannot show this.) |

**Part 6 — visual.** `npm run seed:visual` then the narrow gate `npm run test:visual -- --grep "discover|character|chat|images|image-|studio|gallery" --project=desktop --no-deps` (8.0 min): **50 failed / 9 passed; all 50 are on Prompt 5's pre-existing failing list (the stale 2026-10-01 baselines — Terms copy, the `/characters` redesign, Discover labels), 0 failures that Prompt 5 did not already record**, and the 9 that PASS against the committed baselines are exactly the open-view surfaces this session switched to `?view=1` (guest + rich `image-landscape` / `image-portrait`, rich `my-image-landscape` / `-portrait` / `-square`, both studio sessions). Nothing was accepted; the gate again wrote one baseline for a row that had none (`start-images-guest`), removed with `git clean`. This branch changes no file under `src/` (`git diff main --stat` = the script, `package.json`, docs), so the rendering code the gate sees is Prompt 5's to the byte; the `.visual/blobs` fixtures are masters only and were NOT backfilled, so the gate still renders PNG fallbacks on every tier.

**Leftovers / discovered.**
- 🟡 **The dev backfill exits 1 on every run because of one undecodable 2-byte
  fixture master** (`10203ae4…`, above). Either drop the seven fixture cards'
  pointer/label rows (suite residue, not product data — not done under the
  zero-data-loss rule) or teach the script to count `unsupported image format` as a
  fourth bucket. `scripts/image-derivatives-backfill.ts` `one()`; a real
  undecodable master on staging/prod SHOULD fail the run, so the exit code stays.
- 🟡 **A running dev server on the dev DB steals the booted suites' render jobs**
  (`test:images` 395/6, `test:studio` 211/4 with :3036 up; 401/0 and 215/0 without).
  Not a Session 2 regression (Session 1 Prompt 6 saw the studio half) but the owner's
  "leave `next dev` running" and "run `test:images`" cannot both hold; the suites
  should boot with the server's worker disabled by env, or the sweeper should skip
  rows whose task was enqueued by a different process. `scripts/image-tests.ts:255`,
  `src/lib/images/render-tasks.ts`.
- 🟡 **Suite blob residue grew by 41 masters (+tile +view) this session** — one
  `test:images` run leaves ~15 orphan masters with no `generated_image` row (Prompt
  1's class, 16 per run then); `test:db-residue` is DB-only. A blob orphan sweep
  (master with no row AND no card) is still the missing guard.
- 🟡 Discover's spotlight master (3.3 MB of the 3.67 MB of avatars on a cold guest
  load) is now **90 % of the page's image bytes** — requirement §4.4 (2) is the
  owner's call (Prompt 4/5's leftover, unchanged).
- The Session 1 baseline hash `a29f5f5f…` (91 B fixture) is gone — see Part 2;
  recorded, not restored (nothing to restore it from).
- `usage.card_id` is not treated as reachability (no FK, analytics only).
- The own servers appended `.next-verify-d6{,s}/types` lines to `tsconfig.json`;
  restored with `git checkout` before committing.
- Not tested: R2 (`usingR2()` — the script's R2 branch is `blobSize`/`getBlob`/
  `putBlob`, the same calls every suite exercises on disk only); the hover-cycle
  frames (Prompt 4's driver limitation); `test:ci:db` in full on a throwaway
  container (the named suites ran instead); the `/qa-only` report scaffolding
  (charters/REPORT_DIR) was not produced — the table above is the report.

---

*Written 2026-10-18 from source at `e368809b9`. Companion:
`image-derivatives-webp-2026-10-18.md` (the requirement this executes),
`image-storage-format-and-avatar-store-2026-10-18.md` (the analysis),
`avatars-to-r2-prompts-2026-10-18.md` (Session 1, whose contract and
close-out shape this file reuses).*
