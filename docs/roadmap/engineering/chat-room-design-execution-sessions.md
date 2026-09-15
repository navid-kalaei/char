# Chat room design audit — execution sessions

Source spec: `docs/roadmap/engineering/chat-room-design-audit-2026-09.md` (the
audit). Each session below is a **self-contained prompt** to paste into a clean
Claude Code session. The audit's finding IDs (H1, I2, Z4, …) are the stable
anchors: the audit's text is the spec, this document only packages it into
sessions and records what each one left behind.

**Rules for every session** (baked into each prompt; listed here for the human):

- **Run the sessions in order, one at a time, on `main`.** Almost every session
  edits `src/app/chats/[id]/chat-panel.tsx`, so parallel worktrees will conflict.
  Session 1 must land before 2, 7 and 8 (they build on the new header).
- **How to start a session.** Open a fresh Claude Code session in the repo,
  select the model and effort from the status board (`/model`), and paste the
  prompt. Every prompt begins with `/feature`, which loads the project's
  definition-of-done skill. Where the board says **plan mode → /feature**, the
  prompt itself tells the agent to enter plan mode first and wait for your
  approval before writing code.
- The agent verifies with a real `/browse` pass (both viewports, the QA account
  from memory `dev-browser-pass-account`), commits through the `git-committer`
  agent on a branch, merges into `main`, ticks the finding checkboxes in the
  audit doc, flips this board to ✅, and writes its leftovers under its prompt.
  It never pushes.
- The agent may boot its own dev server but must **never** touch a running
  `next dev`: separate port (Cursor holds 3002–3019 on this machine, so use
  3030+) and `NEXT_DIST_DIR=.next-<session>`, deleted afterwards.
- No session changes billing, prompts, isolation, or the ONE-generate-door rule
  in `chat-image-mode.tsx`. Every image action inside the room must keep going
  through `useChatImageMode`.

## Status board

| # | Session | IDs | Model | Effort | Mode | Status |
|---|---------|-----|-------|--------|------|--------|
| 1 | Header vocabulary | H1 H2 H3 H4 H5 | Opus 5 | high | plan mode → /feature | ✅ |
| 2 | Memory prominence + scene chip | H6 H7 M4 | Sonnet 5 | medium | /feature | ✅ |
| 3 | One image rule | I1 I2 I3 | Sonnet 5 | medium | /feature | ✅ |
| 4 | Mobile art crop + banner compaction | M1 M2 M3 B1 B2 | Opus 5 | medium | /feature | ✅ |
| 5 | Character sheet door + right-hand slot | S1 S2 S3 C1 | Opus 5 | medium | plan mode → /feature | ✅ |
| 6 | Zen reading surface | Z1 Z2 Z3 Z4 Z5 Z6 Z7 A4 | Fable 5.1 | high | plan mode → /feature | ✅ |
| 7 | ⋯ menu + shared popover primitive | N1 N2 A2 A3 A5 | Opus 5 | medium | /feature | ✅ |
| 8 | Transcript density + composer | T1 T2 T3 T4 T5 K1 K2 K3 | Sonnet 5 | medium | /feature | ✅ |
| 9 | Sweep | B3 B4 A1 | Sonnet 5 | low | /feature | ✅ |
| 10 | Leftover follow-ups | L1 L2 L3 L4 L5 L6 | Opus 5 | medium | /feature | ✅ |

Legend: ⬜ not started · 🔄 in progress · ✅ DONE.

Leftover markers used below: ✅ fixed (with the session and commit) · **→ L#** picked
up by Session 10 · everything else is either a record of what shipped or is
listed under "Leftover triage" as left out, with the reason.

---

## Session 1 — Header vocabulary (H1 H2 H3 H4 H5) — ✅

**Model:** Opus 5 · **Effort:** high · **Mode:** plan mode → /feature

```text
/feature Chat room header restructure — findings H1, H2, H3, H4, H5 of
docs/roadmap/engineering/chat-room-design-audit-2026-09.md. Read that doc's §1
(P1, P4, P5, P6) and §3 first; it is the spec. Look at the screenshots in
docs/roadmap/engineering/chat-room-design-audit-2026-09/ (desktop.png,
desktop-menu.png, mobile.png) so you know what "today" looks like.

Enter plan mode before writing any code. Present the plan (files, the new header
composition on desktop AND on the mobile art-header scrim, what moves where) and
wait for my approval.

What must be true when you are done:
- H4: every desktop header control (persona, gallery, memory, zen, ⋯) is the SAME
  icon-button style (reuse components/ui/icon-button), same size, same hover,
  each with a tooltip/aria-label; counts are neutral badges, not violet. The
  persona control is an avatar-only button (keep the "+ persona" dashed link when
  the user has no personas). The mobile scrim row gets the same treatment.
- H5: the violet `remix` colour is used ONLY by ✨ generation surfaces (composer
  ✨ Image, filmstrip ✨ tile, the nudge, "Another"). The GalleryDoor loses its
  violet; its unseen dot becomes the neutral accent.
- H1: zen mode is a first-class header icon button (desktop) and a scrim button
  (mobile), with a keyboard shortcut (Cmd/Ctrl+. — pick one, document it in the
  tooltip) that works when the composer is not focused and does not fire while a
  dialog is open. Keep the "Zen mode" row in the ⋯ menu as the secondary door.
- H2: the history chip becomes a split control: title opens history, a `+`
  icon button glued to its right starts a new chat via the existing newChat
  path in history-dropdown.tsx. On mobile the `+` sits on the scrim beside the
  title line. Keep "+ New chat" inside the dropdown as well.
- H3: ContextInfoButton leaves BOTH headers. Desktop: a small "≈1.4k / 8k"
  readout in the composer hint line (the "Enter to send" line) that opens the
  existing popover UPWARD. A "Context…" row in the ⋯ menu opens the same
  popover on both breakpoints. When the condensed note fires, show a one-line
  notice above the composer instead of a dot on an icon. Keep the paused /
  failed / counting states (rule 13: a failed fetch is never rendered as a
  count).
- The mobile art-header scrim row after this session reads: back · persona
  avatar · memory · zen · ⋯ (five controls, all 44px on touch).

Constraints: no changes to chat-image-mode.tsx behaviour; the whole room stays
under ph-no-capture; no new hand-rolled popovers (if you need one, use the
shadcn primitive already in components/ui); update chat-menu.test.tsx and add
tests for the shortcut guard and the split chip.

Verify: npm run typecheck && npm run lint && npm run test:guards, the vitest
files under src/app/chats/[id]/, then a /browse pass at 1440x900 and 390x844
signed in as the QA account (memory dev-browser-pass-account; character short
id k8u8tjrpe38j has 69 messages and 41 images). Boot your own server on port
3030+ with NEXT_DIST_DIR=.next-s1 and delete that dir after; never touch a
running next dev. Screenshot the header, the split chip, the ⋯ menu, the
context popover from the hint line, and the mobile scrim, and include an error
path (context fetch failing).

When everything passes: create a branch, commit with the git-committer agent
(small Conventional Commits), merge the branch into main (do not push), then
1) tick H1–H5 in §3 of the audit doc and mark P1/P4/P5/P6 resolved in §1,
2) flip Session 1 to ✅ in the status board AND its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md,
3) under "Leftovers" for Session 1 in that file write anything you skipped,
deferred, or discovered (one bullet each, with file paths), or "none".
Commit the doc updates too. Report honestly what is tested vs not.
```

**Leftovers:** (shipped 2026-09-14 as `20159780f`…`fdc2176c4`, merged to `main`)

- ✅ *(Session 4, `b8008c2a3`)* **M3 partly done, needs Session 4's check.** The mobile `+` beside the title sat under the gallery pill, so the bottom scrim now gets a fixed `pr-24` whenever the pill renders (`src/app/chats/[id]/chat-header.tsx`, `MobileArtHeader`). The padding is a constant, not the pill's measured width. Session 4 should check a 3-digit count and a pill with no thumb.
- **Discovered + fixed: the condensed note could never show.** `ContextInfoButton` defaulted its per-chat `char:condensed-seen:*` flag to `"1"`, so the "older scenes condensed" dot was unreachable. The new hook defaults to unseen, and `src/components/token-count.test.tsx` pins that. There is no SSR flash, because the note also needs the fetched reading.
- ✅ *(Session 3, `6515d8809`)* **H5 reached past the header door.** The filmstrip NEW ring and tag and the mobile gallery pill moved from violet to neutral or `primary` (`chat-header.tsx`, `gallery-panel.tsx`). The gallery panel's own "Generate" tile and "✨ More like this" pill stay violet: they generate. Session 3 decides their final shape.
- ✅ *(Session 7, `49e2baaca`)* **No shadcn Popover/DropdownMenu exists in `src/components/ui`**, so nothing was replaced (that is A2, Session 7).
  - The ⋯ menu, history dropdown and persona picker keep their hand-rolled backdrops.
  - The context popover was moved, not rebuilt (`ContextPopover` in `src/components/token-count.tsx`). It is `role="dialog"` (non-modal) so the room's Escape-exits-zen guard yields to it.
- **Two zen guards, two predicates.** The Cmd/Ctrl+. shortcut refuses under `[aria-modal="true"]` (`isZenShortcut`, `src/lib/hooks/use-zen-mode.ts`). The Esc exit in `src/app/chats/[id]/chat-panel.tsx` refuses under any visible `role="dialog"`. The shortcut deliberately ignores the non-modal memory and gallery panels, because entering zen closes them. Session 6 may unify the two.
- **44px on touch is not measured in a real touch browser.** The browse daemon's CDP allowlist refuses touch emulation. What was verified instead:
  - the compiled `(pointer: coarse)` rule (`height: calc(var(--spacing) * 11)`);
  - the `pointer-coarse:h-11/w-11` classes on all five scrim controls.
  Worth a real-phone look.
- ✅ *(Session 9, `03530de2c` — `pointer-coarse:` 44px hit box, not measured on a phone)* **The no-persona "+ persona" dashed link is kept, as the spec says.** It is 26px tall, not 44px, on the mobile scrim (`src/app/chats/[id]/persona-picker.tsx`).
- ✅ *(Session 8, `3a67e1d12` — K1 kept the readout; the line is `hidden sm:flex zen:hidden` in `chat-panel.tsx`)* **The context readout is desktop-only** (the composer hint line is `hidden sm:flex`). On phones the popover is reachable only via ⋯ → Context… The K1 hint-line rework (Session 8) should keep the readout.
- **Pre-existing, untouched:**
  - ✅ *(Session 7, `dd715b1e6`)* `newChat` failure is still `alert()` (A5, Session 7). Verified live that it alerts and does not navigate.
  - ✅ *(Session 9, `06e2a8a1b`)* The context fetch still uses `as ContextTokens` with no zod `safeParse` (fragility rule 4) in `src/components/token-count.tsx`.

---

## Session 2 — Memory prominence + scene chip (H6 H7 M4) — ✅

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** /feature

```text
/feature Make memory visible in the chat room — findings H6, H7, M4 of
docs/roadmap/engineering/chat-room-design-audit-2026-09.md. Read §1 P7 and §2
"Mobile" M4; that doc is the spec. Session 1 (header vocabulary) has already
landed: keep its icon-button style, do not reintroduce a different one.

What must be true when you are done:
- H6: on desktop the memory control is a labelled button ("Memory" + brain icon)
  whose badge is the LIVE entity count (cast + places + facts from the memory
  view the drawer already fetches), not only the authored-lore dot. Fetch the
  count where chat-panel.tsx already fetches lore, so the badge shows without
  opening the panel; a failed fetch shows no number (rule 13), never 0. Mobile:
  44px icon with the same badge.
- H7: a subtle scene chip under the chat title ("Skerry Point lighthouse ·
  night", from the scene state the drawer renders as SCENE) on desktop, and on
  the mobile scrim title line when it fits. The chip is a button that opens the
  memory panel. Absent (not empty) when there is no scene yet.
- M4: the typed memory commands "(remember: …)", "(forget: …)", "(scene: …)"
  become discoverable on mobile: a "Remember / set scene" row in the memory
  drawer header (or a ⋯ row) that opens the same inline forms the drawer already
  has. Do not remove the typed commands.

Constraints: memory reads stay scoped by userId through the existing
/api/chats/[ref]/memory routes (no new routes unless needed; if you add one it
is withUser + zod + a cross-user isolation test); no changes to extraction; the
room stays ph-no-capture.

Verify: npm run typecheck && npm run lint && npm run test:guards, the
memory-drawer.test.tsx suite, then a /browse pass at 1440x900 and 390x844 as
the QA account (memory dev-browser-pass-account; character k8u8tjrpe38j has a
scene and cast). Own server on port 3030+ with NEXT_DIST_DIR=.next-s2, deleted
after; never touch a running next dev. Screenshot the badge, the scene chip,
the panel opening from the chip, and the error state (memory fetch failing shows
no count).

When everything passes: branch, commit with the git-committer agent, merge into
main (do not push), tick H6/H7/M4 in the audit doc §3 (and P7 in §1), flip
Session 2 to ✅ in the board and its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md, write your
leftovers under Session 2 (or "none"), commit the doc updates. Report honestly
what is tested vs not.
```

**Leftovers:** (shipped 2026-09-14 as `e948fbde9`, `a207da6f1`, merged to `main` in `ec01d98ef`)

- ✅ *(Session 10, `109c0ec32` `964a00c75` — one delayed re-read, see Session 10)* **The count can lag one turn behind extraction.** `chat-panel.tsx` re-reads the memory view when a reply settles (`pending` → false), on an SWR focus revalidate, and after typed-verb captures. Extraction runs off the reply path, so an entity it writes a few seconds later shows on the next turn. Marked `ponytail:` in `src/app/chats/[id]/chat-panel.tsx`. Add a delayed re-read or a poll if the lag is noticed.
- **Two GETs of the same view when the drawer opens.** The header query (SWR) and the drawer's own `load()` both hit `/api/chats/[ref]/memory`. The drawer hands each loaded view up (`onView`) so the badge follows its edits, but it does not read from the parent's cache. It is a cheap read (four parallel queries), left as is.
- ✅ *(Session 9, `db131b1a9`)* **Pre-existing: the drawer flashes "No scene tracked yet" + "Loading…" while it opens.** The drawer starts from an `EMPTY` view with `scene: null`, so a real scene reads as absent for the first fetch (`src/components/memory-drawer.tsx`, `SceneCard`). Now that the parent holds the view, seed the drawer from it. Seen in the browse pass at 1440×900.
- ✅ *(Session 4, `b8008c2a3`)* **Mobile scrim title line is cramped at 390px.** With the scene chip on the title line, both the chat title and the chip truncate ("Hello Sander — what… ⌄ + 📍 Skerry Point…"). The chip hides under a 15rem container (`@min-[15rem]`), which a 390px phone clears. Session 4 (M2/M3 scrim work) should decide whether the chip moves to its own line under the title or the threshold goes up.
- **A failing fetch also hides the chip, and drops a previously good count.** `memory = memoryError ? undefined : memoryData`, so a stale success is not shown while the latest fetch fails (rule 13, stricter than SWR's keep-stale default).
- **A loaded empty memory shows "0".** It is how "nothing remembered" stays distinct from "couldn't load" (no badge). Pinned in `src/app/chats/[id]/chat-header.test.tsx`.
- **The Remember/Set scene row shows at every breakpoint**, not only mobile, and is hidden when memory is off in Settings. "Forget" stays per row (hover ⋯ / long-press), not in the row.
- **44px on touch is not measured in a real touch browser** (same CDP limit as Session 1). The scrim memory button uses `IconButton variant="scrim"` (`pointer-coarse:h-11 w-11`); the row buttons add `pointer-coarse:h-11`.
- **Error path verified by patching `window.fetch`**, not a real outage: desktop via a focus revalidate, mobile via `window.next.router.push` into the room. Both showed "Memory" with no number and no scene chip.

---

## Session 3 — One image rule (I1 I2 I3) — ✅

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** /feature

```text
/feature One image-generation behaviour inside the chat room — findings I1, I2,
I3 of docs/roadmap/engineering/chat-room-design-audit-2026-09.md. Read §1 P3;
that doc is the spec. Read the header comment of
src/app/chats/[id]/chat-image-mode.tsx first: the composer bar is the ONE
generator in the room and every door must call `visualize`, never a second
generator. Also read docs/architecture/image-generation-flows.md.

The rule to implement, stated in the UI: inside the room, generation happens in
place; the studio is reached only through an explicit "Open in Studio" link.

What must be true when you are done:
- I1: the gallery panel's "Generate" tile (gallery-panel.tsx, currently a Link
  to studioHref) closes the panel and calls the chat's `visualize` (flip the
  composer bar in place), exactly like the filmstrip ✨ tile. Add an explicit
  "Open in Studio ↗" text link in the gallery footer so the studio is still one
  click away.
- I2: the lightbox bottom pill in the gallery becomes "Regenerate here" for the
  viewer's own images (prefills the composer bar with that image's prompt via
  the existing onRegenerate-style path: setPrompt + setSuggestion(null) +
  active) and "Make an image" for card art; a small secondary "Open in Studio ↗"
  link sits beside it. The per-image ⋯ menu is unchanged.
- I3: the filmstrip ✨ tile in chat-header.tsx is no longer a dashed empty box:
  filled violet with a short label ("Make image") so it reads as an action.
  Keep the row as ONE row of quarter tiles.
- The violet colour rule from Session 1 holds: these tiles are generation
  surfaces, so violet is correct here.

Constraints: no new generation path, no spend outside the existing
useChatImageMode; do not fire a real generation during verification (the wand
auto-derive on entering image mode IS metered — entering the bar once is fine,
pressing Generate is not).

Verify: npm run typecheck && npm run lint && npm run test:guards, then
npx vitest run src/app/chats/[id]/chat-image-mode.test.tsx and extend it (or
gallery tests) to assert the gallery tile and lightbox pill call visualize and
never navigate. /browse pass at 1440x900 and 390x844 as the QA account (memory
dev-browser-pass-account; character k8u8tjrpe38j has 41 images): open the
gallery, click Generate, confirm the bar flips and the URL did not change; open
a thumb, confirm the pill; screenshot both. Own server on port 3030+ with
NEXT_DIST_DIR=.next-s3, deleted after; never touch a running next dev.

When everything passes: branch, commit with the git-committer agent, merge into
main (do not push), tick I1/I2/I3 in the audit doc §3 (and P3 in §1), flip
Session 3 to ✅ in the board and its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md, write your
leftovers under Session 3 (or "none"), commit the doc updates. Report honestly
what is tested vs not.
```

**Leftovers:** (shipped 2026-09-14 as `e653ed384`, `6515d8809`, merged to `main` in `1aa942aab`)
- ✅ *(Session 9, `190d5ce99`)* **Two generate-tile looks now.** The gallery grid's Generate tile keeps its dashed neutral box with a violet wand (the spec only changed its behaviour). The filmstrip tile is filled violet with a label. One shared tile style would be a small follow-up.
- **Spend per door, as designed.** The gallery Generate tile and the card-art "Make an image" pill enter the bar with an empty field, so the wand auto-derive runs. That is `image_prompt_from_scene`, metered, the same as the composer ✨ and the filmstrip tile. "Regenerate here" prefills the prompt, so the wand does not auto-start. Verified in the DB: the whole browse pass recorded exactly one task run (573 µUSD), from the single desktop Generate-tile entry.
- **Not verified live:** the studio `?prompt=` deep link behind "Open in Studio ↗" (the href is asserted in tests and read in the DOM, but it was never clicked); real touch (390×844 was viewport emulation only); that the wand's derived text lands in the field (the screenshot caught the bar before the derive returned); pressing Generate (by rule).
- **Unchanged, worth knowing:** the filmstrip is desktop-only and absent when the character has no images. On a phone, the in-room doors are the composer ✨, the "Visualize this moment" pill, and the gallery pill → Generate. Generating closes the gallery panel, and the user reopens it from the door to see the result.
- **Browse gotcha (saved to memory `dev-browser-pass-account`):** drive an own dev server at `localhost:<port>`, not `127.0.0.1`. Next 16 blocks HMR from that origin, so the room never hydrates and every click silently does nothing.

---

## Session 4 — Mobile art crop + banner compaction (M1 M2 M3 B1 B2) — ✅

**Model:** Opus 5 · **Effort:** medium · **Mode:** /feature

```text
/feature Mobile art header and banner stacking in the chat room — findings M1,
M2, M3, B1, B2 of docs/roadmap/engineering/chat-room-design-audit-2026-09.md.
Read §2 "Header and banners" and "Mobile"; that doc is the spec. Look at
mobile.png in docs/roadmap/engineering/chat-room-design-audit-2026-09/: the art
crop shows forehead and hair only, and the version banner is ~110px tall.
Session 1 has landed, so the scrim row already holds back · persona · memory ·
zen · ⋯ (M2 may already be satisfied; verify and record it).

What must be true when you are done:
- M1: the mobile art header (MobileArtHeader in chat-header.tsx) no longer
  hard-codes `object-[center_20%]`. Implement the cheapest correct fix: a
  per-avatar focal point. Preferred: an optional `focalY` (0–1) on the avatar
  record, set in the character editor with a simple slider/preview, defaulting
  to 0.35, and read by the art header and by the desktop portrait scrim. If the
  avatar store cannot carry it without a migration you are not comfortable
  writing, ship the 0.35 default now and write the focal-point editor as a
  leftover with the exact schema you would add. State which you did.
- M2: confirm the scrim row after Session 1 is five 44px controls; fix any
  overflow at 390px and at 360px.
- M3: the gallery pill no longer overlaps a long character name / chat title:
  the bottom scrim reserves right padding equal to the pill width, and the name
  truncates.
- B1: the version banners ("You're on v6 — v7 is available…" and the upstream
  "The creator published v…") become a compact single line on every breakpoint:
  one sentence, one "Use latest" (or "Chat with vN →") text button, one ✕. On
  mobile they must be at most two lines.
- B2: at most ONE strip is visible above the transcript. Priority: error/credit
  (already below the transcript, leave them) > version/upstream > "Forked from" >
  "Story so far". Lower-priority strips collapse into a single small "1 more
  notice" chip that expands them, or move behind the history chip as a badge.
  The fork provenance must stay reachable (it is the only way back to the
  story).

Constraints: gates and layouts untouched; nothing new mounts AppNav; the room
stays ph-no-capture; a schema change follows docs/operations/db-migrations.md
with a reviewed Drizzle migration and a test.

Verify: npm run typecheck && npm run lint && npm run test:guards (plus
test:migration-checksums if you added a migration), then a /browse pass at
390x844 and 360x780 and 1440x900 as the QA account (memory
dev-browser-pass-account; character k8u8tjrpe38j currently shows the v6/v7
banner — do NOT click "Use latest", you need the banner). Screenshot the art
header with the face in frame, the compact banner, the collapsed second strip,
and a long-title pill overlap check. Own server on port 3030+ with
NEXT_DIST_DIR=.next-s4, deleted after; never touch a running next dev.

When everything passes: branch, commit with the git-committer agent, merge into
main (do not push), tick M1/M2/M3/B1/B2 in the audit doc §2 and §3, flip
Session 4 to ✅ in the board and its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md, write your
leftovers under Session 4 (or "none"), commit the doc updates. Report honestly
what is tested vs not.
```

**Leftovers:** (shipped 2026-09-14 as `d869dceb5`, `ed92b6862`, `b8008c2a3`, `2161a1d73`, merged to `main` in `4b01388c3`)

- **M1 shipped the full focal point, not the default-only fallback.** Migration 0088 adds a nullable `character_lineage.avatar_focal_y` (real, CHECK 0–1). Null means `DEFAULT_AVATAR_FOCAL_Y` = 0.35 (`src/lib/characters/avatar-focal.ts`).
  - It lives on the lineage, not the card, so moving the crop never creates a version (no "v7 is available" banner). It is not on `character_avatar` either: those hash-keyed blobs are shared across users.
  - Written only through `PATCH /api/characters/[id] { avatarFocalY }` → `setLineageAvatarFocalY`. That setter is owner-scoped and refuses tombstones. Tests: `test:character-store` (cross-user, range, tombstone, no history row) and `test:e2e:smoke` (400 range/type, 401, 404).
  - The editor's "Chat crop" slider saves with the form's Save button. When only the crop changed, the PUT reports `changed: false` and the form says "Saved the chat crop."
- **Where the focal point does not follow.**
  - A clone or a public catalog view (`publicCardToCharacter`) starts at null. The crop is the viewer's own lineage preference.
  - ✅ *(Session 10, `4e87070df` — a new image resets it to null)* Replacing the avatar keeps the old value.
  - A gallery image picked as the portrait (`portraitOverride`) uses the default crop.
  - The desktop portrait column also reads it, but that column mostly crops horizontally, so the y value rarely shows.
- **Migration gotcha.** drizzle-kit also emitted a drop/re-add of `image_render_task_origin`. 0086/0087 were hand-written with no snapshot, so it diffed against 0085. The DDL was removed from 0088 (it is already live); the 0088 snapshot is now current, so the next generate starts clean.
- **The editor slider on phones is not verified.** The crop preview sits in the portrait column, which is `w-24` below `sm`, so the preview is ~96px wide there. The browse pass covered the editor at 1440 only. The crop preview block itself was checked by DOM `objectPosition` (35% → 60% → the room read `50% 60%`), not by a screenshot of the preview.
- **M2 needed no change.** Measured at 360×780: top row `scrollWidth − clientWidth = 0`; controls are back · "+ persona" · memory · zen · ⋯.
  - The QA account has no persona, so the dashed "+ persona" link (79×26) is what renders, not the avatar button.
  - 44px is still only proven by the `pointer-coarse:` classes (no touch emulation on the browse CDP allowlist).
- **M3: the pill no longer floats.** `MobileGalleryPill` lost its `absolute` offsets; the art header's bottom scrim is a flex row `[title column min-w-0 flex-1][pill shrink-0]`. At 360px the title column ends at 266px and the pill starts at 274px. A name injected at ~60 characters truncates. The old fixed `pr-24` is gone.
- **Scene chip threshold 15rem → 20rem (the Session 2 leftover's decision).** With the pill in flow a phone's title column is ~17rem, so the chip is now hidden on phones and shows on tablets; the memory door is on the top row either way.
- **B1 wording.** Each strip is one sentence. The version strip's second clause ("Your messages so far stay the same…") moved into the sentence's `title` tooltip.
  - It is one line at 1440 (measured 34px) and at 390 (screenshot, not measured). At 360px "You're on v6 — v7 is available." wraps to two lines (45px), which is within the phone limit.
  - The text buttons are 28px (36px on coarse pointers), not 44.
- **B2 notes.**
  - The "+N more" chip sits in the first strip's actions. Expanding shows the rest below it and the chip reads "Hide".
  - ✅ *(Session 9, `e94cad929`)* The expanded state is not reset when a strip is dismissed.
  - Both version strips still share one `updateDismissed` (pre-existing).
  - Verified live with a seeded summary (restored to `''` after). The fork strip was **not** seen live: the QA account has no forked chat. `notice-stack.test.tsx` covers folding and expanding with generic strips, not the real fork markup.
- ✅ *(Session 6, `ecc5b9e23`)* **Zen still renders the stack.** Z3 (dim or hide the banners in zen) is Session 6's call.

---

## Session 5 — Character sheet door + right-hand slot (S1 S2 S3 C1) — ✅

**Model:** Opus 5 · **Effort:** medium · **Mode:** plan mode → /feature

```text
/feature Character sheet reachable from the chat room — findings S1, S2, S3, C1
of docs/roadmap/engineering/chat-room-design-audit-2026-09.md. Read §1 P2 and
§2 "Portrait column and sheet"; that doc is the spec. Look at desktop-sheet.png
in docs/roadmap/engineering/chat-room-design-audit-2026-09/ (today: a modal
drawer over a black scrim, so the scenario cannot be read beside the last
reply).

Enter plan mode before writing code. Present the plan (how the sheet joins the
`openPanel` right-hand slot in chat-panel.tsx beside memory and gallery, how
mobile keeps the bottom sheet, what the doors are) and wait for my approval.

What must be true when you are done:
- S2: on desktop (lg+) the character sheet renders in the SAME right-hand slot
  the memory drawer and gallery panel use — below the header, no scrim, one
  panel open at a time — so the conversation stays readable beside it. Mobile
  keeps the existing bottom sheet + scrim. The sheet payload stays the curated
  whitelist in chat-room.tsx (no prompt-side fields cross to the client).
- S1: visible doors. Desktop portrait: a hover overlay with "View character"
  and the chevron the name already carries; the whole portrait stays the
  button. Mobile scrim: a small persistent "About" pill next to the name (44px
  on touch). ⋯ menu: an "About {name}" row on both breakpoints.
- S3: the sheet footer keeps "Open in editor →" as the full-page door.
- C1: the four tag chips on the portrait either link to Discover filtered by
  that tag (use the existing url builders in lib/app-urls or community/urls;
  hand-built paths fail test:community-urls) or are de-emphasised to plain text.
  Pick one and say why.

Constraints: the sheet stays ph-no-capture (it portals); Escape/focus handling
goes through the existing useDialogChrome or the slot's existing pattern, not a
third hand-rolled variant; the character-sheet aria-label must still carry the
name for tests.

Verify: npm run typecheck && npm run lint && npm run test:guards, the vitest
files under src/app/chats/[id]/ (extend the sheet tests for the slot behaviour
and for "opening the sheet closes memory/gallery"), then a /browse pass at
1440x900 and 390x844 as the QA account (memory dev-browser-pass-account;
character k8u8tjrpe38j). Screenshot: hover overlay, the sheet in the slot with
the transcript readable, the mobile About pill and bottom sheet, the ⋯ row.
Own server on port 3030+ with NEXT_DIST_DIR=.next-s5, deleted after; never
touch a running next dev.

When everything passes: branch, commit with the git-committer agent, merge into
main (do not push), tick S1/S2/S3/C1 in the audit doc §2 and §3 (and P2 in
§1), flip Session 5 to ✅ in the board and its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md, write your
leftovers under Session 5 (or "none"), commit the doc updates. Report honestly
what is tested vs not.
```

**Leftovers:** (shipped `9a5ae5a1a` `c39113cd8`, merged)
- **Beyond the spec, say so:** the slot wrapper now pads `lg:pr-[340px]` while ANY
  panel is open, so the transcript and composer reflow beside memory and gallery
  too, not just the sheet. Without it the sheet (like memory/gallery before) sat
  over the transcript and cut reply lines off at 1440, so it wasn't "readable beside it".
- ✅ *(Session 10, `964a00c75` — overlay below `xl`)* At exactly `lg` (1024px) with a panel open the transcript column is ~320px and
  the composer placeholder wraps to two lines. Usable, but tight: consider
  overlaying instead of reflowing below `xl`, or narrowing the panels there.
- The About pill's 44px touch target is checked via the `pointer-coarse:` rules in
  the live stylesheet (browse can't emulate a coarse pointer), not a real tap.
- Sheet tags are still non-link chips. Linking them to `/t/[tag]` via `TagChip` is
  a one-line swap if wanted (the portrait can't, it's inside a button).
- Commit `9a5ae5a1a`'s `chat-panel.test.tsx` clicks the About pill that lands in
  `c39113cd8`, so that one test only passes from the second commit on (bisect note).
- The sheet has no network error path (a server-rendered whitelist), so the browse
  pass covered the close paths (Escape, scrim, ✕, panel swap) rather than an error state.


---

## Session 6 — Zen reading surface (Z1–Z7, A4) — ✅

**Model:** Fable 5.1 · **Effort:** high · **Mode:** plan mode → /feature

```text
/feature Redesign zen mode in the chat room as a reading surface — findings Z1,
Z2, Z3, Z4, Z5, Z6, Z7 and A4 of
docs/roadmap/engineering/chat-room-design-audit-2026-09.md. Read §1 P8; that doc
is the spec. Look at desktop-zen.png in
docs/roadmap/engineering/chat-room-design-audit-2026-09/: today zen only removes
chrome, and the version banner is the loudest element on screen. Read
src/lib/hooks/use-zen-mode.ts (the <html data-zen> attribute the rail reads) and
the `zen ?` branches in src/app/chats/[id]/chat-panel.tsx. Load the
web-design-guidelines skill before designing.

Enter plan mode before writing code. Present the design as a short spec (type
scale, measure, what dims, the hover strip, the cinematic variant, motion) and
wait for my approval. Keep it small: this is CSS and a few conditional classes,
not a new component tree.

What must be true when you are done:
- Z1: in zen the transcript measure is ~65–72ch and centred (not max-w-4xl).
- Z2: one type step larger, line-height ~1.7, speaker labels and timestamps at
  low opacity until the row is hovered.
- Z3: every banner/notice strip collapses to a single dimmed one-liner in zen
  (hidden until hover is acceptable on desktop, never on touch).
- Z4: composer is borderless in zen, blends into the background, gains its
  border on focus; the "Enter to send" hint line is hidden (the context readout
  from Session 1 stays reachable from the ⋯ menu).
- Z5: a thin top strip appears on hover / on scroll-up with: character name ·
  the swipe pill for the last reply · exit. The reader never has to leave zen
  to regenerate. On touch the strip is always visible but compact.
- Z6: a "cinematic" toggle inside zen (persisted next to the zen flag in
  localStorage, initializeWithValue:false like the house rule) that paints the
  portrait as a blurred, low-opacity full-bleed background. Off by default.
- Z7 + A4: enter/leave fade honours prefers-reduced-motion; the exit button is
  full opacity under focus-visible and under reduced motion; the tooltip names
  the shortcut from Session 1.
- The Session 1 zen header button and shortcut toggle this same state.

Constraints: the rail stays hidden via the existing data-zen hook (do not mount
AppNav anywhere new); ph-no-capture on the room is unchanged; no message text in
any aria-label you add.

Verify: npm run typecheck && npm run lint && npm run test:guards, the vitest
files under src/app/chats/[id]/, a test for the cinematic flag persistence, then
a /browse pass at 1440x900, 1920x1080 and 390x844 as the QA account (memory
dev-browser-pass-account; character k8u8tjrpe38j). Screenshot zen plain, zen
cinematic, the hover strip, the collapsed banner, and confirm Escape exits and
does not steal Escape from an open dialog. Own server on port 3030+ with
NEXT_DIST_DIR=.next-s6, deleted after; never touch a running next dev.

When everything passes: branch, commit with the git-committer agent, merge into
main (do not push), tick Z1–Z7 and A4 in the audit doc §2 and §3 (and P8 in
§1), flip Session 6 to ✅ in the board and its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md, write your
leftovers under Session 6 (or "none"), commit the doc updates. Report honestly
what is tested vs not.
```

**Leftovers:** (shipped 2026-09-14 as `a99dbf9a4` `ecc5b9e23` `709f737c0`, merged to `main` as `79b32474c`)

- **Zen is one Tailwind variant, not a component tree.** `@custom-variant zen (&:is([data-zen] *))` in `src/app/globals.css` keys on the `<html data-zen>` attribute the rail already reads (`src/lib/hooks/use-zen-mode.ts`). `:is`, not `:where`, so a `zen:` class outranks `lg:`/base utilities whatever the emission order. New zen styling is a `zen:` class on the existing element.
- **The measure is `36rem`, not `70ch`.** `ch` is the COLUMN's own font's "0" (the system font's ≈10px), not the 15px body text, so `max-w-[70ch]` measured 705px / ~95 characters. `ZEN_MEASURE` in `src/app/chats/[id]/chat-panel.tsx` is 36rem, measured at 72 characters per line at 1440 and 1920 (46 at 390).
- **Discovered + fixed: the transcript's `lg:leading-[1.7]` never applied.** `MessageContent`'s `<p>` sets its own `leading-relaxed` (1.625), so the caller's line-height never reached paragraphs, in or out of zen. Zen's leading now lives on the `p` (`src/components/message-content.tsx`); the non-zen 1.625 is left as it was (Session 8's density pass can decide).
- **Entering/leaving zen re-pins to the latest message** (`onZenChange` in `chat-panel.tsx`): the reflow to a narrower, taller column left `scrollTop` mid-history on the first pass.
- **The strip's reveal band covers the top 40px of the transcript** (`ZenStrip`, `absolute inset-x-0 top-0`): hovering the top edge is what reveals it, so a click in that band while it is hidden lands on the strip, not on a message. The transcript gets `zen:pt-[calc(3rem+env(safe-area-inset-top))]` so nothing sits under it at scroll 0. On scroll the "revealed" signal is `!atBottom && !headerCollapsed` from `useChatScroll` (the same one that re-shows the header); at the bottom the last reply's own pill does the job.
- **Error and credit notices are NOT dimmed in zen** (`ChatErrorBanner`, `ChatCreditNotice`): a failed turn or an empty wallet must surface (fragility rule 7). Dimmed: `NoticeStrip` (version/upstream/fork), the "Story so far" details and the truncation notice, via `ZEN_DIM_NOTICE` in `src/app/chats/[id]/notice-stack.tsx` (50%, full on hover/focus, never hidden, so touch still reads it).
- **The two zen guards are still two predicates** (Session 1 leftover): the chord refuses under `[aria-modal="true"]`, the Esc exit under any visible `role="dialog"`. Verified live that Esc under an open dialog and under ✨ image mode does not exit zen, and the next Esc does. Not unified: they guard different things (the sheet and side panels are non-modal dialogs that the chord may close through).
- **Touch not measured in a real touch browser** (same as Session 1): the `(pointer: coarse)` and `(prefers-reduced-motion: reduce)` `opacity: 1` rules for the strip were verified by walking `document.styleSheets`; the always-visible compact strip on a phone is CSS-proven, not seen. The 390 screenshots show the strip hovered.
- ✅ *(Session 8, `45a676472`)* **The strip's swipe pill still says "1 / 1"** with one alternative (T2, Session 8) — it is the shared `SwipePill`, so T2 fixes both copies at once.
- **A 300ms fade also plays on every room mount** (the "leave" keyframe is the base state, so a hard load or chat switch fades in once). Deliberate: one `<section>` animation instead of mount/unmount choreography; `motion-reduce:animate-none` skips it.
- ✅ *(Session 9, `04e019fdd`)* **Pre-existing, untouched:** tabbing out of the strip lands on the first (opacity-0) hover-bar button at the top of history and scrolls there; `useChatScroll`'s focus order is Session 8/9 territory.

---

## Session 7 — ⋯ menu + shared popover primitive (N1 N2 A2 A3 A5) — ✅

**Model:** Opus 5 · **Effort:** medium · **Mode:** /feature

```text
/feature Chat room ⋯ menu grouping and one popover primitive — findings N1, N2,
A2, A3, A5 of docs/roadmap/engineering/chat-room-design-audit-2026-09.md. Read
§1 P9 and §2 "States, accessibility, primitives"; that doc is the spec. Sessions
1, 2 and 5 have landed, so the menu already has Context… and About {name} rows
and no longer needs Zen as a primary door (keep the Zen row). Load
vercel-composition-patterns and web-design-guidelines before refactoring.

What must be true when you are done:
- A2: the ⋯ menu (chat-menu.tsx), the history dropdown (history-dropdown.tsx)
  and the persona picker (persona-picker.tsx) all use ONE shadcn primitive from
  components/ui (DropdownMenu or Popover, whichever the repo already has; add it
  via the shadcn CLI if missing) instead of three hand-rolled `fixed inset-0`
  backdrops. Escape, outside-click, focus trap and arrow-key navigation then
  behave identically. The Rename and Reply-length inline forms keep working
  inside the menu (or become small dialogs via the existing Modal — your call,
  say why). Keep data-testid="history-dropdown-trigger" and data-attr="chat:zen"
  for the tests and analytics.
- N1: the ⋯ menu is grouped with labels: "This chat" (Rename, Reply length…,
  Context…, Download chat, Delete chat) · "Character" (About {name}, Edit
  character, Connection & model…) · "Share" (Publish chat… / View public page /
  Manage story… / the removed-story note). Zen mode stays as the first row above
  the groups. Same grouping on mobile.
- N2: the right-hint on "Connection & model…" shows the model's catalog display
  name (the label the model picker dialog shows), never an internal id like
  char-deep-0813. Pass it from chat-room.tsx / the connection object rather than
  re-deriving on the client.
- A3: "Delete chat" uses components/ui/confirm-dialog (as the gallery does)
  instead of window.confirm; the published-story warning text is preserved.
- A5: history-dropdown newChat failure renders an inline error row inside the
  dropdown instead of alert().

Constraints: the DESIGN-DEVIATION comment in chat-menu.tsx explains why Publish
is in the menu — keep the feature and the comment; every menu action keeps its
existing API call and zod body; the room stays ph-no-capture.

Verify: npm run typecheck && npm run lint && npm run test:guards, then
chat-menu.test.tsx (extend for grouping, the ConfirmDialog path, and the model
display name) and any persona/history tests, then a /browse pass at 1440x900
and 390x844 as the QA account (memory dev-browser-pass-account; character
k8u8tjrpe38j). Screenshot the grouped menu on both breakpoints, the delete
confirm (cancel it), a persona popover, and keyboard navigation (Tab/arrows/
Escape) working. Own server on port 3030+ with NEXT_DIST_DIR=.next-s7, deleted
after; never touch a running next dev.

When everything passes: branch, commit with the git-committer agent, merge into
main (do not push), tick N1/N2/A2/A3/A5 in the audit doc §2 and §3 (and P9 in
§1), flip Session 7 to ✅ in the board and its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md, write your
leftovers under Session 7 (or "none"), commit the doc updates. Report honestly
what is tested vs not.
```

**Leftovers:**

- **Primitive:** `src/components/ui/dropdown-menu.tsx` (shadcn → `radix-ui`, `components.json` at the root). The CLI imported `cn` from an npm package named `cn` and added it as a dependency. That was fixed to `@/lib/utils` and uninstalled; watch for it on the next `shadcn add`.
- **Rename and Reply length are small `Modal`s now**, not inline panes. A `role="menu"` may only own menu items, and Radix typeahead swallows keys typed into an input inside one.
- ✅ *(Session 9, `44c78e2b6` `d76c77203` — ⋯ and history menus now assert it)* **Found live, not by tests:** the Radix content portals to `<body>` and escaped the room's `ph-no-capture`. Every menu content and the Rename modal now carry the class. The unit tests don't pin this.
- **History on mobile is an anchored dropdown now, not the old bottom sheet.** Radix positions its content wrapper, so the sheet shape didn't carry over. Rows keep 44px on coarse pointers (`pointer-coarse:min-h-11` on the item class). Touch sizes are not measured in a real touch browser.
- **N2 covers the managed catalog only.** A BYOK model shows its provider id, which is what the picker shows too when a listing has no name. OpenRouter's cached catalog does have names, but the server doesn't read it for the hint. After a switch the name comes from the picker's own list.
- ✅ *(Session 9, `44c78e2b6` — the name has its own hint line)* **The model hint truncates at the menu's 18rem width** ("DeepSeek: Dee…"); the full name is in the row's `title` tooltip. Consider shortening the catalog name or widening the menu.
- **Delete, Rename and Reply length now show an inline error on failure.** Before, Rename and Delete failed silently.
- **Not verified live:** the published-story delete warning (the QA chat isn't published; unit-tested), the removed-story note (unit-tested), and a real delete.
- **Commit `c0b2d9feb` doesn't typecheck on its own:** the `chat-panel.test.tsx` fixture for `activeModelName` landed in `dd715b1e6`. The merge is green.
- ✅ *(Session 10, `d42c7a8d1` — context popover only; Studio's three stay)* **Still hand-rolled:** the Studio popovers (`session-pill`, `studio-settings-pill`, `studio-character-picker`) and the context popover still use `useEscapeToClose`. Session 8 can move them onto the primitive.

---

## Session 8 — Transcript density + composer (T1–T5, K1–K3) — ✅

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** /feature

```text
/feature Chat room transcript and composer polish — findings T1, T2, T3, T4, T5,
K1, K2, K3 of docs/roadmap/engineering/chat-room-design-audit-2026-09.md. Read
§2 "Transcript" and "Composer"; that doc is the spec. Look at desktop-hover.png
in docs/roadmap/engineering/chat-room-design-audit-2026-09/ (the hover bar with
six labelled actions plus two icons). Session 1 has landed, so the composer hint
line already carries the context readout (K1 must keep it).

What must be true when you are done:
- T1: the desktop hover bar (HoverActionBar in message-row.tsx) shows only the
  primary actions (regenerate · continue · image, whichever apply) plus a
  per-message ⋯ that holds edit, remember, hide/show, delete-from-here (use the
  shadcn primitive Session 7 introduced). The mobile long-press ActionSheet
  keeps every action, in the same order as primary-then-overflow.
- T2: the swipe pill is hidden while count === 1; only the "next → generates"
  arrow shows. Swipe gestures on touch unchanged.
- T3: on lg+ the 32px avatar on character rows is dropped (name only); below lg
  it stays. Consecutive replies from the same speaker keep their name row.
- T4: quoted dialogue keeps its colour but is no longer italic; action beats
  (*asterisk* text) keep italic. Find where MessageContent styles quotes and
  change it once.
- T5: the empty-chat state offers the greeting picker (alternate greetings are
  already passed to the panel) and 2–3 starter prompts that fill the composer
  (not send). Absent when the chat has any message.
- K1: the "Enter to send, Shift+Enter for newline" sentence shows only until
  the user has sent once in this browser (localStorage,
  initializeWithValue:false); the context readout stays.
- K2: the ✨ Image label never collapses at lg+ (typing/third-generation
  collapse applies below lg only).
- K3: while image mode is active, a non-empty chat draft is shown greyed above
  the image bar so the user can see it survived; Esc restores it exactly.

Constraints: no changes to send(), streaming, swipes data, or
chat-image-mode.tsx's generator; the room stays ph-no-capture; no message text
in aria-labels; touch targets stay 44px.

Verify: npm run typecheck && npm run lint && npm run test:guards, the vitest
files under src/app/chats/[id]/ (extend for T1 overflow, T2 hiding, T5 starter
fill, K3 draft survival), then a /browse pass at 1440x900 and 390x844 as the
QA account (memory dev-browser-pass-account; character k8u8tjrpe38j; start a
new chat there for T5 and delete it afterwards). Screenshot the hover bar, the
per-message ⋯, the empty state, and the greyed draft in image mode. Do not
press Generate. Own server on port 3030+ with NEXT_DIST_DIR=.next-s8, deleted
after; never touch a running next dev.

When everything passes: branch, commit with the git-committer agent, merge into
main (do not push), tick T1–T5 and K1–K3 in the audit doc §2 and §3, flip
Session 8 to ✅ in the board and its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md, write your
leftovers under Session 8 (or "none"), commit the doc updates. Report honestly
what is tested vs not.
```

**Leftovers:** (shipped 2026-09-15 as `45a676472` `1dc3dfafb` `0da37b04c` `097ae274f` `5f557bdcd`, merged to `main` as `3a67e1d12`)

- **T5 "empty" means "no user turn yet", not zero messages.** A new chat always seeds the greeting, so `messages.length === 0` would never show the starters. `EmptyChatStarters` (`src/app/chats/[id]/empty-chat-starters.tsx`) renders while the chat is at most the greeting and hides while a reply is pending or the character is deleted. The starters are three fixed strings (`STARTER_PROMPTS`), not per-character.
- ✅ *(Session 10, `964a00c75` — the pill hides while the picker shows)* **On a new chat the greeting's own pill ("1 / 3") and the Opening picker page the same set.** Deliberate for now: the picker is the empty-state door, the pill is the swipe control that stays after the first turn. Drop one if it reads as noise.
- ✅ *(Session 9, `5157a1064` — reverts and shows an error)* **A failed greeting-picker save diverges silently.** Verified live with a rejected PATCH: the optimistic swap stays, no banner, the server keeps the old greeting. That is `swipeTo`'s existing best-effort contract (`src/lib/hooks/use-chat-messages.ts`), unchanged here.
- **K1 is marked by a composer send only** (`sendFromComposer` wraps `send()`, which is untouched). Retry/regenerate never set it. The hint renders on the first frame and hides once the stored flag lands (`initializeWithValue: false`); no layout shift, because the readout keeps the line.
- **T1 covers reply rows only.** User rows still show three 24px hover icons (edit · hide · delete); a ⋯ there too would make the two row types match.
- **The ⋯ menu keeps the bar visible via `has-[[data-state=open]]:opacity-100`**, because the Radix content portals out of the row and hover/focus-within both leave it. The content carries `ph-no-capture` (Session 7's portal rule).
- **Not measured in a real touch browser** (same CDP limit as Sessions 1 and 6): the long-press sheet order is unit-tested (`message-row.test.tsx`), not seen; the opening chips and starters use `pointer-coarse:` 44px classes that were not measured.
- **Entering image mode in the browse pass auto-derives a prompt** (a metered `image_prompt_from_scene` run) — twice on the QA account. Generate was never pressed.
- **Dev-only:** at 390px the Next dev-tools badge sits on the composer ✨, so a Playwright click times out (noted in memory `dev-browser-pass-account`). Not an app bug.

---

## Session 9 — Sweep (B3 B4 A1 + all leftovers) — ✅

**Model:** Sonnet 5 · **Effort:** low · **Mode:** /feature

```text
/feature Chat room design audit sweep — findings B3, B4, A1 of
docs/roadmap/engineering/chat-room-design-audit-2026-09.md PLUS every bullet
written under "Leftovers" in
docs/roadmap/engineering/chat-room-design-execution-sessions.md by Sessions
1–8. Read both docs first; the audit is the spec, the leftovers are the
backlog. Triage each leftover: fix it here if it is under ~1 hour, otherwise
leave it and say why in this session's Leftovers.

What must be true when you are done:
- B3: at lg+ the header no longer has a dead centre: either the title chip
  (with its scene chip from Session 2) is centred, or the persona control sits
  beside it. Pick the one that keeps the split `+` chip readable.
- B4: history dropdown rows show a one-line preview (last message, macros
  applied, clipped) or the message count beside the relative time, so
  same-titled sessions are distinguishable. Whatever you add is computed in
  chat-room.tsx (server), not fetched by the client.
- A1: the context popover has a rendered failed state with a Retry (the
  component already tracks `failed`); verify by making /api/tokens/context
  return 500 in the browse pass.
- Every leftover from Sessions 1–8 is either fixed (tick it in place) or
  re-listed under Session 9 Leftovers with a reason.

Verify: npm run typecheck && npm run lint && npm run test:guards, the vitest
files under src/app/chats/[id]/, then a /browse pass at 1440x900 and 390x844 as
the QA account (memory dev-browser-pass-account; character k8u8tjrpe38j) with
the context-fetch error path. Own server on port 3030+ with
NEXT_DIST_DIR=.next-s9, deleted after; never touch a running next dev.

When everything passes: branch, commit with the git-committer agent, merge into
main (do not push), tick B3/B4/A1 in the audit doc §2 and §3, flip Session 9
to ✅ in the board and its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md, write your
leftovers under Session 9 (or "none"). If every checkbox in the audit doc is
now ticked, change its header from "⚠ OPEN" to "✅ SHIPPED (date)" and add one
line to docs/README.md saying so. Commit the doc updates. Report honestly what
is tested vs not.
```

**Leftovers:** (shipped 2026-09-15 as `03530de2c` `d76c77203` `06e2a8a1b` `04e019fdd` `db131b1a9` `e94cad929` `190d5ce99` `44c78e2b6` `5157a1064`, merged to `main` as `76e636ec4`)

Fixed here, ticked in place above: context reading zod-parsed (S1), "+ persona" coarse hit box (S1), memory drawer flash (S2), one generate-tile look (S3), NoticeStack re-folds after a dismiss (S4), Tab out of the zen strip (S6), ⋯ model hint truncation + portal `ph-no-capture` pinned in tests (S7), failed greeting/swipe pick reverts with an error (S8). Bullets that only record what a session shipped, or that a later session already resolved (marked), need no action.

- **B3 is centred by construction, off-centre by design when the title is long.** Header = `grid-cols-[1fr_auto_1fr]`, title block `max-w-md`. At 1440 this chat's 404px title sits 32px left of centre, because the controls column needs more than half the leftover. A short title was not measured. The "+ persona" link needed `whitespace-nowrap`: the grid's controls column wrapped it to two lines (caught in the browse pass).
- **B4 preview = `previewFor` (the `/chats` list helper):** last user or character message, "You: " prefix, macros applied, clipped to 90 chars on the server. It includes hidden-from-prompt messages, same as `/chats`. Only one row was seen live (the QA account has one non-empty Sander chat); the same-titled pair is unit-tested, not seen.
- **A1 was verified with a patched `fetch` that returns a real `500` Response** for `/api/tokens/context`, at 1440 (readout → popover) and 390 (⋯ → Context…), after a `/chats` round trip so the room remounts with no reading. It was not a server-side 500. With a reading already landed, a later failure still keeps the last good numbers (unchanged, by design).
- **Swipe/greeting revert is unit-tested only** (`use-chat-messages.test.ts`), not seen live.
- **Re-listed, not fixed:**
  - 44px touch targets (S1, S2, S4, S5, S6, S8, and this session's "+ persona" class): the browse CDP allowlist has no touch emulation. Needs a real phone.
  - Two zen guards (S1/S6): kept deliberately; they guard different dialogs.
  - Memory count lags one turn (S2): no report of the lag; the `ponytail:` note stands.
  - Two GETs when the drawer opens (S2): the drawer now paints the parent's view first. Dropping its own fetch means moving its load/edit flow onto the parent's SWR cache (over an hour).
  - Studio `?prompt=` deep link never clicked (S3), editor crop slider at phone width (S4), fork strip live (S4), published-story delete warning live (S7): still unverified live; the QA data doesn't have them.
  - B1 strip buttons 28/36px, not 44 (S4): a 44px button doubles the one-line strip B1 exists to keep compact. The 24px WCAG 2.5.8 minimum is met.
  - Both version strips share `updateDismissed` (S4): no change needed, since only one of the two can render (upstream is asked only when the local banner is down).
  - Transcript ~320px at exactly `lg` with a panel open (S5): overlay-below-xl vs reflow is an owner call, not a defect.
  - Sheet tags not links (S5): kept, for C1's reason (a tag jump leaves the room mid-chat).
  - BYOK model hint shows the provider id (S7): needs the server to read OpenRouter's cached catalog, which is connection code with its own tests (over an hour).
  - Studio popovers + the context popover still hand-rolled (S7): `ui/` has no Popover primitive, only DropdownMenu. Adding one and moving four surfaces is over an hour, and the Studio three are outside the room.
  - Greeting pill and Opening picker page the same set (S8), user rows keep three hover icons (S8): owner calls. T1 targeted the seven-action reply bar, and a ⋯ over three actions adds a click.
- **Browse pass cost:** no metered runs (image mode never entered, nothing generated).

---

## Leftover triage (2026-09-14, after Session 9)

Every "Leftovers" bullet above was re-checked against `main` at `e84b8cd61`.
Nothing landed after Session 9's merge (`76e636ec4`) except its doc commit, and
there are no unmerged branches, so no leftover was quietly fixed elsewhere. Each
✅ above was confirmed in the code (zod-parsed context reading, `pointer-coarse`
persona link, drawer seeded from `initialView`, `ph-no-capture` on the Radix
portals, the swipe revert, the 44px scrim controls, and so on). One tick was
missing and is now added: Session 8 kept the context readout (S1).

### To do → Session 10

| ID | From | What | Why it is worth doing |
|----|------|------|-----------------------|
| ✅ L1 (`4e87070df`) | S4 | Replacing the avatar keeps the old `avatar_focal_y` | A new image with the previous image's crop is a wrong crop by construction; reset to null (= default) on replace. Small, and the only correctness bug left. |
| ✅ L2 (`964a00c75`) | S5 | Transcript ~320px at exactly `lg` with a side panel open | iPad landscape and small laptops are `lg`. Overlay the panel below `xl`, reflow at `xl+` (`chat-panel.tsx`, the `lg:pr-[340px]` wrapper). |
| ✅ L3 (`964a00c75`) | S8 | Greeting swipe pill and the Opening picker page the same set on a new chat | Two controls for one choice on the first screen a new user sees. Hide the greeting row's pill while `EmptyChatStarters` renders. One condition. |
| ✅ L4 (`109c0ec32` `964a00c75`) | S2 | Memory badge lags one turn behind extraction | H6 promised a LIVE count. One extra revalidate after the reply settles (or on the extraction job's completion, if there is a signal) closes it. |
| ✅ L5 (`d42c7a8d1`) | S7 | The context popover is the last hand-rolled popover inside the room | A2's goal was identical Escape/outside-click/focus behaviour for every in-room popover. `radix-ui` is already installed, so `shadcn add popover` adds no dependency. Low priority; Studio's three stay out (below). |
| ✅ L6 (verified live 2026-09-15, no code change) | S3 S4 S7 S9 | Paths never seen live because the QA account lacks the data | Unit-tested only: studio `?prompt=` deep link, the fork strip, published-story delete warning and removed-story note, B4 same-titled rows, B3 with a short title, the swipe/greeting revert, the editor crop slider at phone width. Seed the data on the dev DB and look once. |

### Left out, with the reason

- **44px touch targets on a real phone** (S1, S2, S4, S5, S6, S8, S9). Not an
  agent task: neither the browse daemon nor the repo has touch emulation (no
  Playwright dependency). The `pointer-coarse:` rules are verified in the
  compiled CSS. Owner check on a phone: scrim controls, About pill, memory rows,
  opening chips/starters, the zen strip, history rows.
- **Two zen guards** (S1, S6). Kept on purpose; the chord and the Esc exit guard
  different dialogs (S6 verified both live).
- **Two GETs when the memory drawer opens** (S2). The drawer paints the parent's
  view first, so nothing flashes; removing the second read means moving the
  drawer's load/edit flow onto the parent's SWR cache for no visible gain.
- **A failing memory fetch hides the chip and drops a good count; a loaded empty
  memory shows "0"** (S2). Both are rule 13 by design and pinned by tests.
- **BYOK model hint shows the provider id** (S7, N2). For BYOK that id is the
  public model id the user picked and the picker shows; N2 was about internal
  managed ids. A name needs the server to read OpenRouter's cached catalog:
  connection code with its own tests, for a cosmetic gain.
- **Studio popovers still hand-rolled** (S7). Outside the chat room and this
  audit; belongs to a Studio design pass.
- **User rows keep three hover icons** (S8, T1). T1 targeted the seven-action
  reply bar; a ⋯ over three actions adds a click for nothing.
- **Sheet tags are plain text** (S5, C1). Decided in Session 5: a tag jump
  leaves the room mid-chat.
- **B1 strip buttons are 28/36px** (S4). A 44px button doubles the one-line
  strip B1 exists to keep compact; the WCAG 2.5.8 24px minimum is met.
- **Both version strips share `updateDismissed`** (S4). Only one of the two can
  render, so one flag is correct.
- **Scene chip hidden on phones** (S4). H7 said "when it fits"; a 390px title
  column is ~17rem and it does not. The memory door is on the top row.
- **Focal point starts at null on a clone or public view; a gallery image picked
  as portrait uses the default crop** (S4). The crop is the viewer's lineage
  preference by design; the portrait override is a session-only pick.
- **B3 title sits 32px off centre at 1440 with a long title** (S9). Centred by
  construction (`grid-cols-[1fr_auto_1fr]`); the offset is the controls column
  needing its width. Cosmetic.
- **History on mobile is an anchored dropdown, not a bottom sheet** (S7). Works,
  44px rows; only change it if the owner prefers the sheet.
- **300ms fade on every room mount** (S6), **K1 marked by composer send only**
  (S8), **starters are three fixed strings** (S8), **entering image mode
  auto-derives a metered prompt** (S3, S8), **generating from the gallery pill
  on a phone closes the panel** (S3), **with a reading landed a later context
  failure keeps the last good numbers** (S9). All deliberate and recorded; none
  has a report against it.
- **Records only** (no action possible): the S1 condensed-note fix, S3 spend per
  door and the `localhost` browse gotcha, S4 M1/M2/M3/B1/B2 notes and the
  drizzle snapshot gotcha, S5 `lg:pr-[340px]` and the bisect note, S6 zen
  variant/measure/leading/re-pin/strip notes, S7 `cn` dependency gotcha and the
  Modal decision, S8 T5 definition and the dev-tools badge, S9 A1/B4 method notes.

---

## Session 10 — Leftover follow-ups (L1 L2 L3 L4 L5 L6) — ✅

**Model:** Opus 5 · **Effort:** medium · **Mode:** /feature

```text
/feature Chat room design audit follow-ups — items L1–L6 in the "Leftover
triage" section of
docs/roadmap/engineering/chat-room-design-execution-sessions.md. Read that
section and the Session 2/4/5/7/8 leftovers it points at (the "→ L#" bullets)
first; they carry the file paths and the measurements. The audit
(docs/roadmap/engineering/chat-room-design-audit-2026-09.md) is shipped; do not
reopen its findings.

What must be true when you are done:
- L1: replacing a character's avatar resets the lineage's avatar_focal_y to
  null (the 0.35 default) in the same write. The replace path is the multipart
  PUT in src/app/api/characters/[id]/route.ts (the `avatar` field, ~line 108)
  → the store in src/lib/characters; do the reset in the store, owner-scoped,
  not in the route. Extend test:character-store: replace the
  avatar on a lineage with a focal point set, assert null after; assert a
  different user's replace attempt changes nothing.
- L2: with a right-hand panel open (memory, gallery, sheet) the transcript
  reflows only at xl+ ; below xl the panel overlays the transcript (no scrim,
  still one panel at a time, still closable by Escape/✕). Measure the
  transcript column at 1024 and 1280 with a panel open and record both.
- L3: while EmptyChatStarters renders, the greeting row does not also render
  its swipe pill; after the first user turn the pill is back. Extend
  chat-panel.test.tsx (or message-row.test.tsx).
- L4: the memory badge re-reads once more after a reply settles, so an entity
  written by extraction shows on the same turn. Prefer a completion signal if
  one exists on the extraction job; otherwise ONE delayed revalidate with a
  named constant, and keep the ponytail: note in chat-panel.tsx honest. A
  failed re-read still shows no number (rule 13).
- L5: the context popover (ContextPopover in src/components/token-count.tsx)
  moves onto a shadcn Popover from components/ui (add it with the shadcn CLI;
  radix-ui is already a dependency — watch for the CLI adding a stray `cn`
  package, see Session 7). Keep role="dialog" semantics so the room's Escape
  guard still yields to it, keep ph-no-capture on the portal content, keep the
  failed state + Retry (A1). Leave the Studio popovers alone.
- L6: seed what the QA account lacks on the DEV database only (a forked chat,
  a published story on a throwaway chat, a persona, a second chat with the same
  title) and verify live, screenshotting each: the fork strip, the
  published-story delete warning (cancel it) and the removed-story note, B4
  same-titled rows, B3 with a short title, the studio "Open in Studio ↗"
  ?prompt= deep link (click it; do not press Generate), a rejected greeting
  pick reverting with an error (patch fetch), and the editor "Chat crop"
  slider at 390px. Remove the seeded rows afterwards. If a seed is not possible
  through the app or a script under scripts/, say so and skip that item.

Constraints: no changes to billing, prompts, isolation, send(), or the ONE
generate door in chat-image-mode.tsx; the room stays ph-no-capture; nothing new
mounts AppNav; no message text in aria-labels; 44px stays on the touch
surfaces (pointer-coarse: classes; you cannot measure touch, say so).

Verify: npm run typecheck && npm run lint && npm run test:guards, the vitest
files under src/app/chats/[id]/, npm run test:character-store, then a /browse
pass at 1440x900, 1024x768 and 390x844 as the QA account (memory
dev-browser-pass-account; character k8u8tjrpe38j). Own server on port 3030+
with NEXT_DIST_DIR=.next-s10, deleted after; never touch a running next dev.
Do not press Generate anywhere.

When everything passes: branch, commit with the git-committer agent, merge into
main (do not push), tick L1–L6 in the triage table (✅ + commit), flip Session
10 to ✅ in the board and its heading in
docs/roadmap/engineering/chat-room-design-execution-sessions.md, write your
leftovers under Session 10 (or "none"), commit the doc updates. Report honestly
what is tested vs not.
```

**Leftovers:** (shipped 2026-09-15 as `4e87070df` `d42c7a8d1` `109c0ec32` `964a00c75`, merged to `main` as `5d4807ed1`)

- **L1 covers every path that goes through `updateCharacterCard`:** the editor PUT, Studio's §10.3 "Set avatar" (`src/lib/images/library.ts`), and the creator cast-card route.
  - The reset rides the lineage pointer's compare-and-swap UPDATE, scoped by `user_id` (`setLineageCurrent(…, { userId })` in `src/lib/characters/character-store.ts`).
  - Re-uploading identical bytes hashes the same and keeps the crop.
  - ✅ *(follow-up, 2026-09-15)* **`revertCharacter` now resets it too.** Reverting to a version whose image differs nulls the focal point; a version with the same image keeps it. Pinned in `test:character-store` (including another user's revert changing nothing).
- **L2 measured with memory open (330px panel):**

  | Width | Panel | Slot padding | Transcript column | Text column |
  |-------|-------|--------------|-------------------|-------------|
  | 1024 | overlays (x=694) | 0 | 660px | 612px |
  | 1280 | reflows beside | 340px | 536px | 488px |
  | 1440 | reflows beside | 340px | 696px | 648px |

  Between `lg` and `xl` the panel covers the right third of the reply lines, with no scrim, by design. Escape closed it live at 1024. Below `lg` nothing changed (full-screen sheets).
- **L4 is a timer, not a signal.** Per-turn extraction is fire-and-forget after the stream closes (`scheduleMemoryMaintenance` in `src/app/api/chats/[id]/messages/route.ts`); nothing reaches the client when it finishes.
  - `useRereadOnSettle` (`src/lib/hooks/use-reread-on-settle.ts`) re-reads once when the turn settles and once more after `MEMORY_REREAD_AFTER_REPLY_MS` = 15s.
  - The 15s comes from dev `usage_event` extraction timings (n=78: p50 4.4s, p90 22.5s, max 114s). A slower extraction still shows on the next turn.
  - Unit-tested with fake timers only. **Not seen live:** that needs a sent message, which is a metered turn.
- **L5 behaviour changes with the primitive.** Radix moves focus into the popover on open (the hand-rolled one did not), and it portals to `<body>` (`ph-no-capture` is on the content, verified live).
  - Verified live at 1440: readout toggle, Escape, the ⋯ "Context…" row, the 500 failed state, and Retry.
  - **Not exercised live:** "the zen Escape guard yields to it". In zen neither the readout nor ⋯ renders, so the popover cannot be opened there.
  - The shadcn CLI added the `cn` npm package again; it was uninstalled and the import fixed (Session 7's gotcha, still live).
- **L6 seeding had to leave the QA account for three items.** The QA account is `emailVerified=false`, so publish and fork are refused (`emailVerifiedGate`), and verification mail goes through real Resend.
  - The fork strip, the published-story delete warning and the removed-story note were seen as `visual-rich@local.dev` (the `seed:visual` fixture). Seeds went through the app: publish character → new chat → publish story → self-fork → delete story.
  - The own server ran with the `CHAR_FAKE_INFERENCE` seam, so the publish screen made no model call.
  - The other items (persona, same-titled chat, B3, greeting revert, studio link, crop) used the QA account.
  - Everything seeded was removed afterwards in one SQL transaction (the app only tombstones), and both accounts' active-chat pointers were restored.
- **L6 results, all seen live with screenshots:**
  - **Fork strip:** "Forked from S10 QA throwaway · @visualrich" at 1440 and 390, no horizontal overflow; after the story was deleted it reads "· removed".
  - **Delete warning:** "Its published story is removed too — a permanent tombstone stays at the public link." Cancel left the chat and story untouched (DB-checked).
  - **Removed-story note:** in ⋯ Share, "This chat’s published story was removed; it can’t be republished."
  - **B4:** the two same-titled rows are told apart by the time and a preview line.
  - **B3:** a short title ("Fog") sits 18px left of the header centre at 1440.
  - **Rejected greeting pick:** reverts to Opening 1 with "Couldn’t switch to that version — try again."; the PATCH never left the browser.
  - **Studio link:** "Open in Studio ↗" lands on `/studio/k8u8tjrpe38j/<session>` with the prompt in the composer; Generate was not pressed. **Clicking it creates a `studio_session` row.**
  - **Chat crop at 390:** the slider is 263px wide and the preview 261×140 (full width, not the ~96px Session 4 feared). It moved the preview to `50% 80%`; not saved.
- **44px on touch is still only the `pointer-coarse:` classes.** No touch emulation is available; nothing new was measured.
- ✅ *(follow-up, 2026-09-14)* **L3 in zen:** the zen strip carried the last reply's swipe pill while the opening picker showed, because L3 gated the greeting row only. Both sites now read one `swipePill` in `chat-panel.tsx`; the L3 test enters zen while the picker shows and asserts no pill.
