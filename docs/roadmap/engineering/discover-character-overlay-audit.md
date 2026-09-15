# Discover character overlay — audit & fix reference (2026-09-14)

**Status:** ✅ SHIPPED (2026-09-15) — see the execution sessions
([`discover-character-overlay-execution-sessions.md`](discover-character-overlay-execution-sessions.md)):
Sessions 1–5 fixed every ID below, Session 6 triaged their leftovers (L1–L28) and
re-verified §4 in the browser. Findings verified on `main` at `eed8441a4` against the local dev
server, as a **logged-out guest**, at 1280×900 and 375×812, plus a simulated
signed-in header (guest strip hidden via DOM). The findings below describe `main`
as it was at audit time, before any fix.
This file is the source of truth for the fix slice: each finding says exactly
what was observed, why it happens (with file references), and the recommended
fix. Where a finding was NOT measured and is derived from reading code alone, it
says so.

Related current-truth docs: [`features/discover-page.md`](../../features/discover-page.md)
(the card → sheet flow), [`features/character-publishing.md`](../../features/character-publishing.md)
(`/c/[id]` itself), [`features/community-social.md`](../../features/community-social.md)
(reactions), [`features/character-remix.md`](../../features/character-remix.md).

---

## 0. How the overlay works today (what every finding builds on)

| Piece | Where |
|---|---|
| The character sheet body — ONE server component for page and overlay | `src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx` (`presentation: "page" \| "overlay"`) |
| The full page (hard load, shared link, crawler) | `src/app/(public)/c/[id]/[[...slug]]/page.tsx` → `PublicShell` |
| The overlay route (Next **intercepting route** in a **parallel slot**) | `src/app/(public)/@modal/(.)c/[id]/[[...slug]]/page.tsx` |
| The slot's fallback (renders `null`) | `src/app/(public)/@modal/default.tsx` |
| The overlay shell: backdrop, panel, ✕, Escape, focus trap, scroll lock | `src/components/community/route-modal.tsx` (`RouteModal`, `RouteModalClose`) |
| The layout that mounts `{children}{modal}` | `src/app/(public)/layout.tsx` |
| Sticky Start-chat bar + Remix | `src/components/community/character-hero-ctas.tsx`, `remix-character.tsx` |
| Reaction pills + the "+" picker | `src/components/community/reaction-bar.tsx` |
| Shared dialog behaviour (Escape, scroll lock, focus) | `src/lib/hooks/use-dialog-chrome.ts`, `use-popover-dismiss.ts`, `use-escape-to-close.ts` |
| Portal dialogs used inside the sheet | `src/components/ui/modal.tsx` (Remix, Report, Share-narrow, Branch-from-here), `ui/confirm-dialog.tsx` |

Mechanics that matter:

- A Discover card is a `<Link href="/c/…">` (`discover-card.tsx`, `data-attr="discover:card"`).
  A **soft** navigation to `/c/…` from any page inside the `(public)` route group
  makes Next render the intercepting route into the `modal` slot, over the still-
  mounted grid. A **hard** load of the same URL renders the real page with the shell.
- `RouteModal` closes with `router.back()` — Escape, the backdrop and the ✕ all
  call it. The overlay only ever exists on a soft navigation, so "back" is assumed
  to be the grid.
- `RouteModal` is `position: fixed; z-index: 60` and is **its own scroll
  container** (`overflow-y-auto`). The panel deliberately carries no transform, so
  the profile's `position: fixed` CTA bar stays viewport-relative.
- `useDialogChrome` puts a `keydown` listener on `document` for Escape and Tab,
  sets `body.style.overflow = "hidden"`, moves focus to `[data-autofocus]` (the ✕)
  and restores it on close.

---

## 1. Root causes (three structural bugs that explain most symptoms)

### RC1 — Links to other `(public)` pages navigate *behind* the open sheet

**Observed (verified).** Inside the overlay, clicking a tag chip changed the URL
to `/t/scholar`, the tag page rendered underneath, and the sheet stayed open.
Clicking the creator chip did the same with `/u/navid`. `history.length` grew by
one each time.

**Why.** Next parallel routes: on a *soft* navigation, a slot that does not match
the new URL **keeps its previously active content**. `@modal/default.tsx` only
applies on a *hard* load. So every `<Link>` inside the sheet that points at a
`(public)` page other than `/c/…` swaps the page under the modal and leaves the
modal up:

| Link | Target | Source |
|---|---|---|
| Tag chips (+ the "+N more" reveal) | `/t/[tag]` | `tag-chip.tsx` via `character-profile.tsx` |
| Creator chip | `/u/[handle]` | `attribution-chip.tsx` |
| Gallery tiles | `/i/[id]` | `character-profile.tsx` Gallery section |
| Story rows, "Read in context ›" | `/s/[id]…` | `story-rows.tsx`, Highlights section |
| Remix shelf / lineage chain nodes | `/c/[other]` | re-matches the intercept → the sheet re-renders with the other character (works, but stacks history — see F8) |

Links that leave `(public)` (`/start/[id]`, `/login`, `/studio/…`, the editor)
unmount the whole layout and are fine.

**Fix direction (pick one, apply to ALL rows above).**
1. *Close on navigate* — in `RouteModal`, read `usePathname()` and, when it
   changes to anything that is not `/c/…`, the sheet must not stay mounted. The
   cleanest form is to make those links close first: a client wrapper that calls
   `router.back()` and then `router.push(href)` once the pop has landed, or
   `router.replace(href)` so the modal history entry is consumed. Beware: a plain
   `router.replace` from `/c/…` to `/t/…` leaves the Discover entry behind it, so
   Back returns to the grid — that is the expected mobile-native behaviour.
2. *Render-side guard* — have the intercepting page (or `RouteModal`) render
   `null` when the current pathname no longer starts with `/c/`. Simpler, but the
   modal history entry stays and Back then re-opens the sheet over the wrong
   page. Option 1 is preferred.

Whichever is chosen, `default.tsx` must stay (removing it 404s the tree).

### RC2 — Every nested dialog renders *under* the overlay

**Observed (verified).** After clicking Remix in the sheet, the DOM held two
`role="dialog"` elements: `aria-label="Character"` at `z-index: 60` and
`aria-label="Remix Gianna Moretti"` at `z-index: 50`, portaled to `body`. A hit
test (`elementFromPoint`) on the Remix dialog's title returned the guest strip of
the overlay — the Remix dialog was not reachable. To the user the backdrop
darkens a second time and nothing appears.

**Why.** `RouteModal` is `z-60` (`route-modal.tsx:53`). Everything that uses a
`createPortal(…, document.body)` at `z-50` therefore sits below it in the root
stacking context:

| Dialog | File | z |
|---|---|---|
| `Modal` — Remix confirm, Report modal, Share (narrow), Branch-from-here | `ui/modal.tsx:67` | 50 |
| `ConfirmDialog` | `ui/confirm-dialog.tsx:65` | 50 |
| Touch reaction picker `PickerSheet` (coarse pointers) | `reaction-bar.tsx:367` | 50 |
| Radix `DropdownMenuContent` (portaled) | `ui/dropdown-menu.tsx:35` | 50 |

Popovers rendered *inside* the panel with `position: absolute` are fine (Share
desktop popover `z-30`, Report menu `z-20`, Favorite popover `z-30`, the desktop
reaction picker `z-30`), because they live inside the overlay's stacking context.

**Fix direction.** One shared layering rule, not a per-dialog patch:
- Lower `RouteModal` below the dialogs (it is a *page*, not a dialog; the sidebar
  overlay rail is `z-50` too, so it cannot simply drop to 40 — check
  `app-nav.tsx:935/1052/1092` first), **or**
- Raise every portal dialog above it via ONE token (e.g. a `--z-dialog` /
  `z-dialog` utility used by `ui/modal`, `ui/confirm-dialog`, `PickerSheet`,
  `dropdown-menu`), with the route overlay defined as one step below, **or**
- Portal nested dialogs into the overlay panel instead of `body`.

The consent gate is `z-[100]` (`consent-gate.tsx:71`) and must stay on top of all
of these.

### RC3 — Escape closes the overlay together with whatever is open inside it

**Observed (verified).** With the Remix dialog open, one Escape returned the
browser to `/` (overlay gone, dialog gone). With the desktop reaction "+" picker
open, one Escape also returned to `/`.

**Why.** Three hooks each add their own `keydown` listener on `document` and none
stops propagation: `use-dialog-chrome.ts:94`, `use-popover-dismiss.ts:42`,
`use-escape-to-close.ts:14`. `RouteModal`'s listener calls `router.back()` on
every Escape regardless of what is on top.

**Fix direction.** Escape must belong to the *topmost* dialog only. Options:
- A small module-level dialog stack: `useDialogChrome`/`usePopoverDismiss` push on
  open and pop on close; only the top entry acts on Escape.
- Or inner handlers call `e.stopImmediatePropagation()` and are registered after
  the outer one (fragile: depends on mount order).
The first is the robust one and also fixes the double focus-trap (F12).

---

## 2. Findings (F1–F18)

Severity: **P1** = a flow is broken, **P2** = wrong/confusing behaviour,
**P3** = polish. "Verified" = reproduced in the browser pass; "Code" = derived
from reading the source, not exercised.

### F1 · P1 · Remix / Report / Share / Branch dialogs are unreachable in the overlay
RC2. Verified for Remix. Report, Share-narrow, Branch-from-here and ConfirmDialog
share the same `Modal`/portal and are Code-derived. The touch reaction picker is
the same class on phones.

### F2 · P1 · Escape from a nested dialog or popover dismisses the whole sheet
RC3. Verified for Remix and the reaction picker.

### F3 · P1 · Tag chip navigates behind the sheet
RC1. Verified (`/t/scholar` loaded underneath, overlay stayed). Expected: the
sheet closes and the tag page shows.

### F4 · P1 · Creator chip "does nothing"
RC1. Verified (`/u/navid` loaded underneath). Note a second cause on the same
control: when the creator has no handle, `AttributionChip` renders the
`legacy` variant, which is deliberately **not a link** and gives no hint — so
"nothing happens" there too. Fix RC1; consider a `title`/tooltip on the legacy
variant ("no public profile yet").

### F5 · P1 · Gallery tiles, story rows and "Read in context" open behind the sheet
RC1. Code-derived (the test character had no images or stories). Same fix.

### F6 · P2 · The ✕ collides with the header
Measured at 1280×900. The ✕ is `absolute right-3 top-3` on the panel
(`route-modal.tsx:65`, 36×36 at x 1039–1075, y 45–81). The profile's `<main>`
only pads `pt-4 sm:pt-8` (`character-profile.tsx:322`), so:
- **Guest:** the strip's Sign-in link sits at x 998–1038, y 76–92 — the ✕ hangs
  over the strip's top-right corner, immediately beside the link.
- **Signed in (strip hidden):** the "More options" ⋯ button measures x 1029–1061,
  y 67–99 — the ✕ overlaps it by ~22 px horizontally and ~14 px vertically.
Fix: reserve a top row for the ✕ in overlay presentation (extra `pt` on the panel
or on `<main>` when `presentation === "overlay"`), or move the ✕ into the header
row of the hero.

### F7 · P2 · Guest strip: unclear purpose and wrong wording in a sheet
The strip reads "You're browsing as a guest — the page is fully readable. Sign in"
(`character-profile.tsx:325–340`). Problems: (a) inside an overlay "the page" is
wrong; (b) it is a third sign-in on screen next to the guest sidebar's Sign in and
Create account; (c) it competes with the hero and causes F6. Recommendation:
render it only in `presentation === "page"`, or drop it entirely — every gated
action in the sheet (react, favorite, comment, remix, Start chat) already has its
own in-place sign-in prompt. If a strip is kept, word it as the reason to sign in
("Sign in to chat, react and comment"), never as a status line.

### F8 · P2 · Sort switches stack history, so closing needs several presses
Verified: clicking "New" on Public chats pushed `/c/…?stories=new#stories`
(`history.length` +1); one Escape then returned to the unsorted sheet, **not** to
Discover. Same for Highlights and Comments (`sort-switch.tsx`, `comments.tsx`).
Users learn "Escape closes it" and it stops being true after one sort. Fix: the
sort `<Link>`s use `replace` in overlay presentation (or always — a sort is a view
state, not a destination). The remix-shelf / lineage links to another `/c/…` have
the same stacking property but there a Back-per-character is arguably correct.

### F9 · P2 · The reaction "+" reads as a leftover
On a character with no reactions the bar shows only a dashed "+" circle
(`reaction-bar.tsx`, "Add a reaction"), no pills and no text. The component
already supports `emptyHint` (line 71; the lightbox passes it, the profile does
not). Fix: pass an `emptyHint` such as "React" from `character-profile.tsx:594`,
or give the "+" a visible label when `shown.length === 0`.

### F10 · P2 · Sticky bar: Remix is an unlabelled icon
The pinned bar renders `<RemixCta … square />` (`character-hero-ctas.tsx:114`):
a 44 px square with only `aria-label`. The bar is `max-w-md`, so there is room
for the word. Fix: use the labelled variant in the bar too (or at minimum a
tooltip); keep the square only below `sm` if width forces it.

### F11 · P2 · Sticky bar overhangs the panel's bottom edge on desktop
Measured at 1280×900, sheet scrolled to the end: bar y 818–884 (fixed,
`bottom-4`), panel bottom y 868, comments section bottom y 755. So the bar does
**not** cover the comments (the `pb-28` on `<main>` reserves the room) but it
straddles the panel's rounded edge and hangs over the backdrop. On 375×812 the
bar docks at y 747–812 and comments end at y 700 — no overlap. Fix: in overlay
presentation make the bar `position: sticky; bottom: 0` inside the panel instead
of `fixed`, so it can never leave the sheet. (The `overlay` prop already exists
on `CharacterHeroCtas` for exactly this branch.)

### F12 · P2 · Nested dialogs run two focus traps at once
Code-derived. `useDialogChrome` in `RouteModal` traps Tab inside the panel; a
portaled `Modal` is outside that panel, so on every Tab the outer trap yanks
focus back to the ✕ and the inner trap then pulls it to its own first control.
Keyboard order inside Remix/Report is therefore wrong even once F1 is fixed. The
dialog-stack fix in RC3 resolves this (only the top dialog traps).

### F13 · P2 · On phones keyboard focus never enters the sheet
Verified at 375×812: after opening, `document.activeElement` was `<body>`. The
✕ carries `data-autofocus` but is `hidden sm:flex`, so `initial.focus()` fails
silently and the `node.focus()` fallback is never reached
(`use-dialog-chrome.ts`, the `initial ? … : node?.focus()` branch). Fix: pick the
first *visible* focusable (reuse `focusablesIn`'s `offsetParent` filter for the
autofocus target too), or give the mobile "‹" control `data-autofocus` as well.

### F14 · P2 · No feedback between tapping a card and the sheet appearing
Measured: 375 ms warm on dev (first open after a cold compile took ~15 s). The
overlay route is `force-dynamic` and runs ~12 queries; there is no
`loading.tsx` in the `@modal` slot, and `<Link>` does not prefetch a dynamic
route, so the card shows no pending state until the whole response arrives. In
production on a cold cache this is a visible dead tap. Fix: add
`src/app/(public)/@modal/(.)c/[id]/[[...slug]]/loading.tsx` rendering the
`RouteModal` frame with a skeleton hero, so the backdrop and panel appear
instantly.

### F15 · P3 · Dialog is announced as "Character"
`RouteModal` receives `label="Character"` for every character
(`@modal/(.)c/…/page.tsx`). Screen readers announce nothing distinguishing. Fix:
pass the resolved name (the intercepting page can `await resolveCharacter` /
`resolveCard`, both `cache()`d, at no extra query cost) or set
`aria-labelledby` to the sheet's `<h1>`.

### F16 · P3 · Guest actions leave Discover and never come back to the sheet
Every guest gate — the strip, comment composer, favorite star, reactions, Remix,
Start chat — links to `/login?next=/c/…`. After login the user lands on the
**full page**, not on the grid with the sheet open. Acceptable, but the
`?next=` could carry the grid URL with a hash/param that re-opens the sheet if
that ever matters for conversion.

### F17 · P3 · Reload turns the sheet into a page
Inherent to the intercepting-route pattern: refresh, a pasted link, a
pre-hydration click, or opening in a new tab all render the shell page. Not a
bug; document it so nobody files it as one. (The audit's own first attempt hit
the pre-hydration case.)

### F18 · P3 · Analytics masking is missing on the whole profile surface
`grep ph-no-capture` finds no hit under `src/app/(public)` or
`src/components/community`. The profile renders character description,
personality, the opening line and highlight quotes — persona/prompt text that
`docs/features/behavior-tracking.md` says must be masked. Applies to page and
overlay alike. Fix: `ph-no-capture` on the profile `<main>` (and remember the
portal caveat: nested `Modal`s escape the parent's block, so the Remix/Report
dialogs need it on their own root if they show character text).

### Also noted (not blocking)
- **Backdrop-click on the scrollbar.** The backdrop is both the scroll container
  and the click-to-close target (`route-modal.tsx`, `onClick={close}` on the
  scroller). Firefox dispatches `click` on scrollbar-track clicks, so dragging the
  scrollbar can dismiss the sheet. Not measured in this pass (headless Chromium).
  Cheap fix: close on `mousedown`+`mouseup` on the same target, or ignore events
  whose `clientX` falls in the scrollbar gutter.
- **"1 VIEW" on a fresh character.** The zero-drop rule hides empty stats, but
  the viewer's own visit is counted during render, so every fresh character shows
  a lone "1 view" column. Consider a floor of 2 for the views stat or excluding
  the current render's own hit from the displayed number.
- **Tagline truncation.** The hero tagline ends in "…" with no way to expand it;
  the full text appears again in About, so this is cosmetic.

---

## 3. Recommended order of work

1. **RC2 + RC3 together** — one z-index token and one Escape/focus owner. They
   touch the same three hook/shell files and fix F1, F2 and F12.
2. **RC1** — close-on-navigate for tag / creator / gallery / story links (F3, F4, F5).
3. **F6 + F11 + F8** — the ✕ padding, `sticky` bar in overlay mode, `replace` on
   sort links.
4. **F13 + F14 + F15** — mobile autofocus, `loading.tsx`, the dialog label.
5. **F7, F9, F10** — copy and labels (owner decisions on wording).
6. **F18** — `ph-no-capture` (independent; can ship any time).

## 4. How to re-verify (the exact checks used)

All with the dev server on `127.0.0.1:3000`, the consent gate accepted, and a
**hydrated** Discover page (wait for network idle before clicking, or the click
is a hard navigation and you get the page, not the sheet).

```text
open   : click a[data-attr='discover:card'] → wait [data-route-modal]
RC1    : click [data-route-modal] a[data-attr='gallery:tag-chip'] → location.pathname is /t/… AND [data-route-modal] still exists  ⇒ bug
RC2    : click the Remix button → two [role=dialog]; document.elementFromPoint(<Remix h2 rect>) is NOT inside the Remix dialog  ⇒ bug
RC3    : with Remix (or the "+" picker) open, press Escape → location.pathname is /  ⇒ bug
F6     : rect of [data-route-modal] button[aria-label=Close] intersects the "More options" button (hide the guest strip first when logged out)  ⇒ bug
F8     : click a[data-attr='gallery:sort:new'] → history.length +1; Escape returns to the unsorted sheet, not Discover  ⇒ bug
F11    : scroll [data-route-modal] to bottom → the fixed bar's bottom (884) is below the panel's bottom (868) at 1280×900
F13    : at 375×812 after open, document.activeElement === document.body  ⇒ bug
```

**Re-verified 2026-09-15 (Session 6)** — own server :3030, Amara Sterling (one
published story + one highlight reaction seeded for the pass and deleted after),
1280×900 and 375×812, guest AND signed in. No check reproduced its bug:

- `open` — pass in all four runs: a script click on the hydrated grid's card →
  `[data-route-modal]`, dialog label "Amara Sterling".
- `RC1` — pass ×4: tag chip → `/t/dollification`, no `[data-route-modal]`, body
  `overflow` `""`; Back → `/` at the grid's pre-open `scrollY` (400).
- `RC2` — pass ×4: the Remix dialog is `z-index` 70 over the sheet's 60 and
  `elementFromPoint` on its `<h2>` lands inside it. Same for Share at 375 (masked)
  and Branch from here, signed in at 1280 and 375 (masked).
- `RC3` — pass: Escape with Remix open closes only Remix (×4, pathname stays
  `/c/…`); with the "+" picker open (7 menuitems) closes only the picker (×3).
- `F6` — pass: ✕ at x 1039–1075, y 45–81; signed in, "More options for this
  character" at x 1029–1061, y 99–131, no intersection. No guest strip in the
  overlay (F7), and the ✕ intersects no link, button or heading in `<main>`, also
  over a deleted character's stub (`8mdsvmjdgxqy`) in the overlay.
- `F8` — pass ×4: `gallery:sort:new` leaves `history.length` unchanged; ONE Escape → `/`.
- `F11` — pass: at 1280 the sticky dock is 777–843, inside the panel's bottom (868);
  at 375 it is 747–812 and the comments end at 723.
- `F13` — pass: at 375 focus is on "Back to Discover", guest and signed in
  (Close at 1280).
- Also checked: at 375 a real click on the visible Remix square, then Escape,
  puts focus back on that square (L4). The "React" hint measures 7.25:1 in dark
  mode (L23). A soft push to a bad id shows the 404, not a stuck skeleton. One
  observation became leftover L28 (the Discord nudge ordering).

Add these as assertions to the fix slice's `test:*` suite (a jsdom test can cover
RC3 and F13 with the hooks; RC1/RC2 need the `/browse` pass or Playwright).

## 5. Status checklist (ticked by the execution sessions)

Execution is packaged in
[`discover-character-overlay-execution-sessions.md`](discover-character-overlay-execution-sessions.md);
the session that owns each ID ticks it here when it lands on `main`. The three
"also noted" items get IDs here so they can be ticked too: **N1** backdrop-click
on the scrollbar, **N2** the lone "1 view" stat, **N3** the truncated tagline.

| ID | Finding | Session | Done |
|---|---|---|---|
| RC2 | Portal dialogs stack under the `z-60` overlay | 1 | [x] |
| RC3 | Stacked Escape listeners close everything at once | 1 | [x] |
| F1 | Remix / Report / Share / Branch dialogs unreachable in the overlay | 1 | [x] |
| F2 | Escape from a nested dialog or popover dismisses the sheet | 1 | [x] |
| F12 | Two focus traps run at once | 1 | [x] |
| RC1 | Links to other `(public)` pages navigate behind the sheet | 2 | [x] |
| F3 | Tag chip navigates behind the sheet | 2 | [x] |
| F4 | Creator chip "does nothing" (RC1 + the unlinked `legacy` variant) | 2 (link) · 4 (legacy hint) | [x] link · [x] legacy hint |
| F5 | Gallery tiles, story rows, "Read in context" open behind the sheet | 2 | [x] |
| F6 | ✕ collides with the guest strip / the ⋯ button | 3 | [x] |
| F8 | Sort switches stack history; closing needs several presses | 3 | [x] |
| F11 | Fixed CTA bar overhangs the panel's bottom edge | 3 | [x] |
| F13 | Keyboard focus never enters the sheet on phones | 3 | [x] |
| F14 | No feedback between the tap and the sheet (no `loading.tsx`) | 3 | [x] |
| F15 | Dialog announced as "Character" | 3 | [x] |
| F7 | Guest strip: purpose and wording | 4 | [x] |
| F9 | Reaction "+" reads as a leftover | 4 | [x] |
| F10 | Sticky-bar Remix is an unlabelled icon | 4 | [x] |
| N2 | Lone "1 view" stat on a fresh character | 4 | [x] (no change — never self-counted) |
| N3 | Truncated hero tagline with no expand | 4 | [x] ("more" → About) |
| F18 | `ph-no-capture` missing on the profile surface | 5 | [x] |
| N1 | Backdrop click on the scrollbar can dismiss the sheet (Firefox) | 5 | [x] (manual Firefox check still open — triage L24) |
| F16 | Guest sign-in lands on the full page, not back on the sheet | 5 (documented, not built) | [x] (documented) |
| F17 | Reload turns the sheet into a page (by design; document it) | 5 | [x] |
