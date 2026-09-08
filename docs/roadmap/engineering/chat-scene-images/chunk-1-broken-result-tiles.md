# Chat scene images — chunk 1: broken tiles in the in-thread result card

**Model:** Opus 5 · **Effort:** high · **Mode:** `/investigate` first (root cause
before any edit), then fix under the `/feature` definition of done.

Paste everything in the block below into a clean session opened in
`/Users/navid/typescript/loob`.

```text
Repo: /Users/navid/typescript/loob (Next.js App Router, "Char"). CLAUDE.md and
the project memory load automatically — follow them. Do NOT commit; leave the
running `next dev` alone (memory: dont-kill-dev-server); boot your own server on
another port with its own NEXT_DIST_DIR if you need one.

There are uncommitted changes in four files under src/app/chats/[id]/ (a ✨ tile
leading the portrait filmstrip, a NEW-tag border tweak, and the gallery panel
defaulting to the "Yours" segment). They are intended, part of this same
feature, and NOT the bug — leave them in place and do not revert them.

## The bug

On the chat page (/chats/<id>) the composer's ✨ flips the send bar into image
mode, pre-fills a prompt derived from the last few turns, and Generate renders
1–4 images into a centered "result card" inserted in the transcript. The owner
reports that after generating from the scene, SOME tiles in that in-thread
result card were broken (did not render an image) while others in the same
batch were fine. The filmstrip under the portrait and the gallery side panel
have NOT been checked yet — check them in the same pass.

## Where the code is

- src/app/chats/[id]/chat-image-mode.tsx — `useChatImageMode` (batch state,
  `onDelivered` appends each delivered image to its batch by tag) and
  `ImageResultCard` (~line 746): tiles are `<img src={img.url}>` in a 2-col grid,
  plus `PendingImageTile`s for images still rendering.
- src/components/images/use-image-generation.ts — the POST loop, one request per
  image, calls the delivered callback per image.
- src/app/api/images/route.ts → src/lib/images/generate.ts (render → screen →
  store) → src/lib/images/deliver.ts builds the response; `url` is
  `imagePath(hash)` = the /img/<hash> serving route at src/app/img/[hash]/route.ts
  (an AUTHORIZING route: it checks ownership, then streams bytes from R2).
- Same tiles elsewhere: src/components/images/image-library.ts (tiles/pending),
  src/app/chats/[id]/chat-header.tsx (`GalleryFilmstrip`),
  src/app/chats/[id]/gallery-panel.tsx.
- Existing unit test: src/app/chats/[id]/chat-image-mode.test.tsx.

## Method — reproduce, don't guess

1. Sign in with the dev browse account and drive the page with the gstack
   `/browse` skill (memory: dev-browser-pass-account — use the curl sign-in +
   `browse chain` cookie trick, not the login form). Pick one of that account's
   characters, open its chat, send/receive a couple of turns, tap ✨, set the
   count to 4, Generate. This spends a little real image credit; that is allowed.
2. Watch every tile's image request: status code, headers, timing, body size for
   /img/<hash>. Also check the server log for the render/screen/store stages and
   errors reported through src/lib/report-error.ts.
3. Distinguish the candidate causes with evidence, not by reading code alone —
   each has been a real bug class here:
   - /img/<hash> answering non-200 for a JUST-delivered image (ownership check,
     cache header, R2 read-after-write, wrong hash in the response).
   - Two deliveries sharing an `id`/`hash` → duplicate React keys → a tile
     dropped or mis-rendered; check the `key` on tiles and how batches append.
   - The screen ("image_screen") refusing/flagging an image but the client still
     rendering a tile for it (an empty url, or a url to purged bytes).
   - A stale `pending` count leaving a placeholder that never resolves.
   - A React 19 / Compiler memoisation issue — the batch array mutated in place.
4. State the root cause in one paragraph WITH the evidence (the failing request,
   the log line, the duplicate id) before editing anything.

## Fix bar

- Fix at the root, in the shared seam, not per surface: if the delivery payload
  or the /img route is wrong, every surface (result card, filmstrip, gallery,
  studio, My images) is wrong and gets fixed by the one change.
- CLAUDE.md fragility rules apply: zod safeParse at boundaries, no `!` past
  indexed access, no `any`, a failed load is its own state (a broken image must
  not read as "nothing generated").
- Add a regression test at the level the bug lives (extend
  chat-image-mode.test.tsx, scripts/image-tests.ts, or the /img route test), and
  run it plus `npm run typecheck`, `npm run lint`, `npm run test:guards`.
- Re-run the /browse reproduction after the fix: a 4-image batch with all four
  tiles loading, and a look at the filmstrip and the gallery panel showing the
  same images. Include an error path (e.g. a refused image) in the pass.

## Report

Root cause with evidence; the diff; what was tested vs. not; anything you saw
in the filmstrip/gallery that is a separate bug (do not fix unrelated things —
list them). Never claim it's perfect.
```
