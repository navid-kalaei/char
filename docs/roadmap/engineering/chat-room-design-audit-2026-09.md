# Chat room design audit — 2026-09-14

> ✅ **SHIPPED (2026-09-15).** A design review of the chat room (`/chats/[id]`), not a build
> plan. Every finding has a stable ID (`H1`, `T3`, …) so fix sessions can
> reference it; tick the checkbox and note the commit when one ships. Every
> finding shipped across Sessions 1–9 ([execution log](chat-room-design-execution-sessions.md)).

**Method.** Code read of `src/app/chats/[id]/*`, `src/app/chats/chat-room.tsx`,
`src/components/memory-drawer.tsx`, `src/components/token-count.tsx`, then a
signed-in browser pass (QA account, character *Sander Yeo*, 69 messages, 41
gallery images) at 1440×900 and 390×844. Evidence screenshots live in
[`chat-room-design-audit-2026-09/`](chat-room-design-audit-2026-09/). Checked
against the Vercel Web Interface Guidelines (`web-design-guidelines` skill).

**Scope.** UI/UX only. No data-model, billing or prompt changes are proposed.
Every recommendation must keep the invariants in `CLAUDE.md` (isolation, the
`ph-no-capture` replay block on the whole room, the ONE-generate-door rule for
images, `AppShell`/`RailShell` as the only shell mounts).

---

## 0. Summary and suggested order

The bones are right: portrait column, transcript, composer. The problems are
(a) the header speaks four visual vocabularies at once, (b) two important
features (zen, character sheet) have no visible door, (c) images generate in
place from some tiles and navigate to the studio from others, (d) up to three
notice strips stack above the first message, and (e) the mobile art crop shows
forehead instead of face.

Suggested order (each step is roughly one session):

1. **Header vocabulary** — H1–H7. Resolves owner points 1, 4, 5, 6, 7 together.
2. **One image rule** — I1–I3.
3. **Mobile art focal point + banner compaction** — M1, B1–B2.
4. **Character sheet in the right-hand slot with a visible door** — S1–S3.
5. **Zen reading surface** — Z1–Z7.
6. **Menu grouping, shared popover primitive, per-message overflow** — N1–N3, T1–T2, A2.

---

## 1. Owner-reported points

Each item: the owner's observation, what the code does today, the recommendation.

### P1 · Zen mode is hidden behind ⋯  → **H1**
- [x] **Status:** resolved 2026-09-14 (Session 1) — zen header/scrim button + Cmd/Ctrl+. shortcut (`ee19af668`, `fdc2176c4`)
- **Today.** `chat-menu.tsx` "Zen mode" row is the only entry; exit is the
  floating pill in `chat-panel.tsx` (`Minimize2`). Two clicks and a menu read.
- **Recommend.** A first-class icon button in the header beside ⋯ (desktop) and
  on the art-header scrim (mobile). Keyboard shortcut (`Cmd/Ctrl+.` or `z` when
  the composer is unfocused) with the hint in the tooltip. Keep the menu row as
  the secondary door. Entry/exit become a symmetrical pair.

### P2 · Character info is not reachable from the chat  → **S1, S2, S3**
- [x] **Status:** resolved 2026-09-14 (Session 5) — sheet in the desktop right-hand slot (no scrim, transcript reflows beside it), "View character" portrait overlay, mobile "About" pill, "About {name}" row in ⋯, editor link kept (`9a5ae5a1a`, `c39113cd8`)
- **Today.** `character-sheet.tsx` exists (tags, description, personality,
  scenario, lorebooks, editor link) but the only doors are the portrait and the
  name, and the only hint is a 14px chevron. In the screenshots the portrait
  reads as a poster, not a button. On desktop the sheet is a modal drawer over a
  black scrim, so the scenario cannot be read beside the last reply.
- **Recommend.**
  - **S1** Visible affordance: hover state on the portrait ("View character")
    and a persistent small "About" pill on the scrim; an "About {name}" row in ⋯.
  - **S2** Desktop: render the sheet in the same right-hand slot memory and
    gallery use (`openPanel` gains `"sheet"`), no scrim, so the conversation
    stays readable. Mobile keeps the bottom sheet.
  - **S3** Keep the footer "Open in editor →" as the door to the full page.

### P3 · Image generation behaves two ways  → **I1, I2, I3**
- [x] **Status:** resolved 2026-09-14 (Session 3) — gallery Generate tile + lightbox "Regenerate here"/"Make an image" flip the composer bar in place, "Open in Studio ↗" links, filled "Make image" filmstrip tile (`e653ed384`, `6515d8809`)
- **Today (confirmed in code).**
  - *In-place composer bar* (`useChatImageMode.visualize`): composer ✨ Image,
    filmstrip ✨ tile, message-row "image" action, "Visualize this moment" nudge.
  - *Navigates to `/studio`*: gallery panel "Generate" tile
    (`gallery-panel.tsx` → `studioHref`), lightbox "✨ More like this" /
    "✨ Generate" pill.
- **Recommend.** One rule, stated in the UI: **inside the room, generation
  happens in place; the studio is reached only through an explicit "Open in
  Studio" link.**
  - **I1** Gallery "Generate" tile calls `visualize` (close the panel, flip the
    bar) exactly like the filmstrip tile.
  - **I2** Lightbox pill becomes "Regenerate here" (prompt prefilled via the
    existing `onRegenerate` path) with a small secondary "Open in Studio ↗".
  - **I3** The filmstrip ✨ tile is a dashed empty box with a 14px icon and reads
    as a placeholder. Fill it violet and label it ("Make image") or drop the
    dash.

### P4 · "New chat" is inside the history dropdown  → **H2**
- [x] **Status:** resolved 2026-09-14 (Session 1) — split history chip with a glued `+` (`e018562d9`)
- **Today.** `history-dropdown.tsx`: "+ New chat" is a row under the list.
- **Recommend.** Split control: the title chip opens history; a `+` icon button
  glued to its right starts a new chat (calls the same `newChat`). Mobile: the
  `+` goes on the scrim next to the title line. Keep the dropdown row too.

### P5 · Context / token ⓘ in the header  → **H3**
- [x] **Status:** resolved 2026-09-14 (Session 1) — readout in the composer hint line, "Context…" row in ⋯, one-line condensed notice (`2293e8278`, `fdc2176c4`)
- **Today.** `ContextInfoButton` is a header peer of Memory and Gallery on both
  breakpoints; its real job is the condensed/near-window warning.
- **Recommend.** No header button. Desktop: a tiny "≈1.4k / 8k" readout in the
  composer hint line (the "Enter to send" line, which currently wastes that
  space). A "Context…" row in ⋯ opens the existing popover. When the condensed
  note fires, show a one-line notice above the composer, not a dot on an icon.

### P6 · Header buttons are inconsistent  → **H4, H5**
- [x] **Status:** resolved 2026-09-14 (Session 1) — one `IconButton` header/scrim vocabulary, neutral gallery door + pill (`20159780f`, `fdc2176c4`)
- **Today.** Desktop header, left to right: text pill "+ persona" · bare icon ⓘ
  · violet labelled outline "▤ Gallery 41" · bare brain icon · "⋯" glyph. The
  violet reads as the page's primary CTA, but Gallery is not a generate action.
- **Recommend.**
  - **H4** One icon-button style for every header control (persona = avatar
    only, gallery, memory, zen, ⋯): same size, same hover, tooltip on each,
    optional count badge in the **neutral** accent. `IconButton` from
    `components/ui` already exists.
  - **H5** Reserve violet (`remix`) strictly for ✨ generation surfaces
    (composer button, filmstrip tile, nudge, "Another"). The 8px "new" dot on
    Gallery stays but neutral.

### P7 · Memory button is too small  → **H6, H7**
- [x] **Status:** resolved 2026-09-14 (Session 2) — labelled "Memory" button with the live entity count, scene chip under the title as the panel door (`e948fbde9`)
- **Today.** 36px `Brain` icon with a 6px status dot; invisible unless you know
  it exists.
- **Recommend.**
  - **H6** Labelled button ("Memory", brain icon, live entity count as badge)
    on desktop; 44px icon with badge on mobile.
  - **H7** A live signal that is visible every turn: the scene line from the
    drawer ("Skerry Point lighthouse · night") as a subtle chip under the chat
    title, itself the door to the panel.

### P8 · Zen mode could be much better  → **Z1–Z7**
- [x] **Status:** resolved 2026-09-14 (Session 6) — `zen:` Tailwind variant on the existing `<html data-zen>`: 36rem centred measure (~72 chars), 15px/1.7 body, faded labels/avatars, dimmed one-line notices, borderless composer + hidden hint line, hover/scroll-up/focus top strip (name · swipe pill · cinematic · exit; always on touch and under reduced motion), persisted cinematic backdrop, 300ms enter/leave fade (`a99dbf9a4`, `ecc5b9e23`, `709f737c0`)
- **Today.** Zen only removes chrome (`zen ? null : …` in `chat-panel.tsx`);
  the transcript, banners and composer are unchanged. The version banner is the
  loudest element on the zen screen (`desktop-zen.png`).
- **Recommend.**
  - **Z1** Narrow the measure to ~65–72 characters and centre it (`max-w-4xl`
    at 1440 is a long line).
  - **Z2** Type: one step larger, line-height ~1.7; speaker labels and
    timestamps faded to near-invisible.
  - **Z3** Banners/notices collapse to a single dimmed one-liner (or hide until
    hover).
  - **Z4** Composer: borderless, blends into the background, expands on focus;
    no "Enter to send" hint.
  - **Z5** A hover-revealed thin top strip: name · exit, so the reader is never
    trapped. (The strip's copy of the swipe pill was dropped 2026-09-27 —
    redundant with the last row's own pill.)
  - **Z6** Optional "cinematic" variant: the portrait as a blurred full-bleed
    background at low opacity.
  - **Z7** Persist per browser (already done via `useZenMode`); honour
    `prefers-reduced-motion` on the enter/leave fade; exit button at full
    opacity for keyboard focus (partly done).

### P9 · The ⋯ menu and the overall page  → **N1, N2**
- [x] **Status:** resolved 2026-09-14 (Session 7) — grouped + labelled ⋯ menu (Zen · This chat · Character · Share) on the shared DropdownMenu, catalog display name on the Connection & model hint (`c0b2d9feb`, `dd715b1e6`)
- **Today.** Ten rows across five concerns, no group labels; "Connection &
  model…" shows the internal id `char-deep-0813`.
- **Recommend.**
  - **N1** Group and label: **This chat** (Rename, Reply length, Download,
    Delete) · **Character** (About, Edit, Connection & model) · **Share**
    (Publish / Manage story). After H1 and H3 the menu loses Zen and gains
    Context, net shorter.
  - **N2** Show the catalog display name for the model, never the id.
  - Overall page: see §2. The layout is sound; the fixes are header vocabulary,
    banner stacking, and the mobile crop.

---

## 2. Additional findings

### Header and banners
- [x] **B1** (✅ `2161a1d73` — one-sentence strip, "Use latest"/"Chat with vN →" text button, ✕; one line from sm, two at most on a phone) The version banner ("You're on v6 — v7 is available…") sits between
  header and transcript on every load until dismissed; ~110px tall on mobile.
  Make it a compact one-liner with a single "Use latest" text link, or fold it
  into the history chip as a badge.
- [x] **B2** (✅ `2161a1d73` — `NoticeStack`: version > upstream > fork > summary, one visible, the rest behind a "+N more" chip) "Story so far (auto-summary)" `<details>`, the fork strip and the
  version/upstream banners stack, so one chat can carry three strips above the
  first message. Cap at one visible strip; the rest go behind the chat title.
- [x] **B3** (✅ `03530de2c` — a `1fr auto 1fr` header grid: title + scene chip centred, sliding left only when a long title needs the room; the `+` never shrinks) At 1440 the title chip is far left and the controls far right,
  leaving a dead centre. Centre the title or move the persona chip beside it.
- [x] **B4** (✅ `d76c77203` — a one-line last-message preview under each row's title, macros applied and clipped in `chat-room.tsx`) History dropdown rows show only title + "2d". Add a first-line
  preview or message count so same-titled sessions are distinguishable.

### Portrait column and sheet
- [x] **C1** (✅ `c39113cd8` — de-emphasised to one line of plain muted text: the tags sit inside the portrait's sheet button, so they could never be links, and a tag jump would leave the room mid-chat; the sheet still lists every tag) Portrait tag chips look clickable but are not. Either link to
  Discover by tag or reduce their visual weight.
- [x] **C2** (✅ `6515d8809`, via I3) See I3 (filmstrip ✨ tile reads as a placeholder).
- [x] **C3** (✅ `9a5ae5a1a`, via S2) See S2 (sheet as a right-hand slot panel, not a modal).

### Transcript
- [x] **T1** (✅ `0da37b04c` — regenerate · continue · image labelled, then a per-message ⋯ on the shared `DropdownMenu` with Edit · Remember · Hide/Show · Delete from here; the long-press sheet uses the same primary-then-overflow order) Hover bar carries six labelled actions plus two icon buttons
  (regenerate · edit · continue · image · remember · hide · delete). Split into
  primary (regenerate, continue, image) and a per-message ⋯ for the rest; keep
  the same order in the mobile long-press sheet.
- [x] **T2** (✅ `45a676472` — the shared `SwipePill` drops the counter and ‹ while `count ≤ 1`, so the transcript and zen-strip copies both show only ›) The swipe pill shows "1 / 1" with one alternative. Hide the counter
  until `count > 1`; show the "generate another" arrow alone.
- [x] **T3** (✅ `0da37b04c` — the row avatar is `lg:hidden`; name row kept on every reply; phones keep the 24px avatar) The 32px avatar repeats on every reply beside a 300px portrait of
  the same face. On desktop drop it (name only) or show it only when consecutive
  speakers differ.
- [x] **T4** (✅ `1dc3dfafb` — models wrap dialogue in `*…*`, so the italic came from the surrounding `<em>`; the `<q>` span is now `not-italic`, once, in `MessageContent`) Whole paragraphs of dialogue are amber *italic*. Keep the colour,
  drop the italic (reserve italic for action beats).
- [x] **T5** (✅ `5f557bdcd` — until the user's first turn: an "Opening 1…N" picker when the card has alternate greetings, and three starters that fill and focus the composer, never send) Empty state is one grey line ("Say hi to {name}…"). Offer the
  greeting picker and two or three starter prompts.

### Composer
- [x] **K1** (✅ `5f557bdcd` — the sentence hides after the first composer send in this browser, `localStorage` `char.chat.sentOnce`; the context readout stays) "Enter to send, Shift+Enter for newline" is permanent. Show once
  per browser or on focus only; use the line for the H3 context readout.
- [x] **K2** (✅ `097ae274f` — the typing/third-generation collapse is below `lg` only) The ✨ Image label collapses after three generations even at `lg+`,
  where space is not scarce. Keep the label at `lg+` always.
  *Superseded 2026-09-26:* the label is gone at every width. The ✨ is now a
  ghost icon in Send's geometry (no border/fill/label; violet only on hover and
  in the pressed image-mode state) so the row reads tool · field · primary Send
  and the button no longer competes with Send. Discoverability is the tooltip,
  the one-time mobile coach mark and the rail's labeled "Make image" tile.
- [x] **K3** (✅ `5f557bdcd` — a non-empty draft is shown greyed above the image bar; Esc returns to the untouched draft) In image mode the chat draft disappears from view. Keep it visible
  (greyed) above the bar so users trust it survived.

### Mobile
- [x] **M1** (✅ `d869dceb5` `ed92b6862` `b8008c2a3` — nullable `character_lineage.avatar_focal_y`, "Chat crop" slider in the editor, default 0.35) Art header crops with `object-[center_20%]`; on this card that is
  forehead and hair only (`mobile.png`). Use a per-avatar focal point saved in
  the editor, or default to `center 35%`.
- [x] **M2** (✅ already satisfied by Session 1; measured no overflow at 360px) Top scrim row holds five controls on 390px (back, persona, ⓘ,
  gallery, ⋯) and the persona pill dominates. After H3/H4: back · persona
  avatar · memory · zen · ⋯.
- [x] **M3** (✅ `b8008c2a3` — the pill rides in flow beside the title column, so the reserved space is its own width) The gallery pill overlaps the name/title line when the title is
  long. Give the bottom scrim right padding equal to the pill width.
- [x] **M4** (✅ `a207da6f1` — "Remember" / "Set scene" row under the memory drawer header) The composer hint is hidden on mobile, so the typed
  `(remember: …)` / `(scene: …)` / `(forget: …)` commands are undiscoverable
  there. Make them rows (memory drawer or ⋯), not incantations.

### States, accessibility, primitives
- [x] **A1** (✅ `06e2a8a1b` — the failed state carries Retry; the reading is zod-parsed, so a malformed one fails too; verified with a 500 at 1440 and 390) Context popover: verify the `failed` state renders with a retry
  (code has the flag; the live pass only showed "Counting…").
- [x] **A2** (✅ `49e2baaca` `dd715b1e6` — shadcn `ui/dropdown-menu` (Radix) for all three; Rename/Reply length moved to small `Modal`s) ⋯ menu, history dropdown and persona picker are hand-rolled with a
  `fixed inset-0` backdrop, each with slightly different Escape/outside-click
  behaviour and no focus trap. Replace all three with one shadcn
  `DropdownMenu`/`Popover`. Fixes the inconsistency and the keyboard gaps
  together.
- [x] **A3** (✅ `dd715b1e6`) "Delete chat" uses `window.confirm`; `ConfirmDialog` already exists
  (gallery uses it). Use it, and keep the published-story warning text.
- [x] **A4** (✅ `ecc5b9e23` — the exit lives in the zen strip, which is fully opaque on `focus-within`, under `prefers-reduced-motion` and on coarse pointers; tooltip names Esc + Ctrl/⌘ .) Zen exit button is 60% opacity at rest; full opacity on
  `focus-visible` and under `prefers-reduced-motion`, shortcut in the tooltip.
- [x] **A5** (✅ `dd715b1e6` — a failed `+` opens the dropdown on the error row) History dropdown `newChat` failure is `alert("Failed to start a new
  chat")`. Inline error in the dropdown instead.

---

## 3. Master checklist (by ID)

| ID | Area | Change | Owner point | Done |
|----|------|--------|-------------|------|
| H1 | Header | Zen as a header icon button + shortcut | P1 | ✅ `ee19af668` `fdc2176c4` |
| H2 | Header | `+` new-chat button split from the history chip | P4 | ✅ `e018562d9` |
| H3 | Header | Context ⓘ out of the header; readout in hint line; row in ⋯ | P5 | ✅ `2293e8278` `fdc2176c4` |
| H4 | Header | One icon-button style for every header control | P6 | ✅ `20159780f` `fdc2176c4` |
| H5 | Header | Violet only for ✨ generation surfaces | P6 | ✅ `fdc2176c4` |
| H6 | Header | Memory as a labelled button with live count | P7 | ✅ `e948fbde9` |
| H7 | Header | Scene chip under the title as the memory door | P7 | ✅ `e948fbde9` |
| I1 | Images | Gallery "Generate" tile → in-place bar | P3 | ✅ `e653ed384` |
| I2 | Images | Lightbox pill → "Regenerate here" + "Open in Studio" | P3 | ✅ `e653ed384` |
| I3 | Images | Filmstrip ✨ tile filled + labelled | P3 | ✅ `6515d8809` |
| S1 | Sheet | Visible "About" affordance on portrait/scrim + ⋯ row | P2 | ✅ `9a5ae5a1a` `c39113cd8` |
| S2 | Sheet | Desktop sheet in the right-hand slot, no scrim | P2 | ✅ `9a5ae5a1a` |
| S3 | Sheet | Keep editor link as the full-page door | P2 | ✅ `9a5ae5a1a` |
| Z1–Z7 | Zen | Reading surface: measure, type, dimmed chrome, hover strip, cinematic, motion | P8 | ✅ `a99dbf9a4` `ecc5b9e23` `709f737c0` |
| N1 | Menu | Grouped + labelled ⋯ menu | P9 | ✅ `dd715b1e6` |
| N2 | Menu | Model display name, not id | P9 | ✅ `c0b2d9feb` |
| B1–B4 | Banners | Compact version banner, one strip max, centred title, richer history rows | — | ✅ B1 B2 `2161a1d73` · B3 `03530de2c` · B4 `d76c77203` |
| C1 | Portrait | Tag chips: link or de-emphasise | — | ✅ `c39113cd8` (de-emphasised) |
| T1–T5 | Transcript | Action split, swipe pill, avatar repeat, italic dialogue, empty state | — | ✅ `45a676472` `1dc3dfafb` `0da37b04c` `5f557bdcd` |
| K1–K3 | Composer | Hint once, label at lg+, draft visible in image mode | — | ✅ `097ae274f` `5f557bdcd` |
| M1–M4 | Mobile | Focal point, scrim row, pill overlap, memory commands | — | ✅ M1 `d869dceb5` `ed92b6862` `b8008c2a3` · M2 (Session 1) · M3 `b8008c2a3` · M4 `a207da6f1` |
| A1–A5 | A11y/primitives | Context failed state, shared popover, ConfirmDialog, zen exit focus, inline error | — | ✅ A1 `06e2a8a1b` · A2 A3 A5 `49e2baaca` `dd715b1e6` · A4 `ecc5b9e23` |

---

## 4. Verification recipe for fix sessions

- `/browse` pass at 1440×900 and 390×844 using the QA account
  (memory `dev-browser-pass-account`), character `k8u8tjrpe38j`; screenshot the
  header, ⋯ menu, history, memory, gallery, sheet, zen, hover bar and mobile
  scrim, and compare against the folder next to this file.
- Any change to the image tiles: `npx vitest run src/app/chats/[id]/chat-image-mode.test.tsx`
  and `chat-menu.test.tsx`, and the ONE-generate-door comment in
  `chat-image-mode.tsx` still holds.
- Any change to the shell/rail: `src/components/app-shell-mounts.test.ts`.
- `npm run typecheck && npm run lint && npm run test:guards`.
