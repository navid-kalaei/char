# Chat scene images — chunk 2: the in-thread result card fills the width

**Model:** Sonnet 5 · **Effort:** low · **Mode:** delegate (paste and let it run;
small, self-verifying UI change).

Paste everything in the block below into a clean session opened in
`/Users/navid/typescript/loob`.

```text
Repo: /Users/navid/typescript/loob (Next.js App Router + Tailwind v4, "Char").
CLAUDE.md and the project memory load automatically — follow them. Do NOT
commit. Leave the running `next dev` alone (memory: dont-kill-dev-server).
Uncommitted changes already exist in src/app/chats/[id]/ — they are intended;
leave them.

## The change

On the chat page, generating images from the composer's image mode inserts a
result card into the transcript: `ImageResultCard` in
src/app/chats/[id]/chat-image-mode.tsx (~line 746). Today its wrapper is
`mx-auto flex w-full max-w-[330px] flex-col gap-2` and its tiles sit in
`grid grid-cols-2 gap-2`, so a 4-image batch becomes two rows of two, in a
narrow column. The owner wants the card to FILL the transcript width, with the
columns following the batch size so four images make ONE row.

Spec:
- Remove the 330px cap. The card spans the transcript's content width (respect
  whatever max-width the transcript column already applies to messages — match
  it, don't exceed it).
- Columns = min(total tiles, 4), where total tiles = delivered images + pending
  placeholders. 1 → 1 column, 2 → 2, 3 → 3, 4 → 4. Tiles keep their 3:4 aspect
  and rounded/border styling.
- A lone tile must not balloon to the full transcript width: cap a single tile
  at roughly the old card width (~330px) while still centered.
- Narrow viewports (below Tailwind `sm`): 2 columns max is fine so tiles stay
  readable; 4 across on a 390px phone is too small. Use responsive classes, no
  JS measuring.
- Do not touch the lightbox, the "✎ Edit prompt"/"Another" row, or the
  filmstrip (`GalleryFilmstrip` in chat-header.tsx) — those are separate.
- Keep Tailwind class strings static and complete (no `grid-cols-${n}` string
  interpolation — the v4 scanner can't see it). A small map from count to class
  is fine; keep it beside the component, not in a new file.

## Verify

- `npm run typecheck` and `npm run lint` clean; run the existing
  src/app/chats/[id]/chat-image-mode.test.tsx via vitest and update any layout
  assertion it makes.
- A /browse pass on a real chat (memory: dev-browser-pass-account for the
  signed-in cookie trick): generate 1, then 3, then 4 images and screenshot each
  card at desktop width AND at a phone width. Generating spends a little real
  image credit; allowed. Also confirm a batch that is still rendering (pending
  placeholders) lays out in the same grid as the finished one.

## Report

The diff, the screenshots, and what was tested vs. not.
```
