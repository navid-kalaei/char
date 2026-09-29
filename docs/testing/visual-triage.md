# Visual triage — the fix list

The ONE list the fix rounds (prompt 7) work from. Each 6a session triages one
state group of the crawl (guest, rich, empty, admin) and appends a dated
section. 6b and 8 append their own sections.

- **IDs** are stable and never reused: `VT-NNN`, continuing from the highest ID
  already here. A fix round changes a finding's **status**, never its ID.
- **Severity** is the §8 rubric in [`visual-regression.md`](visual-regression.md#8-triage-rubric):
  **broken** (the page can't do its job at that viewport) → **degraded**
  (usable, clearly wrong) → **cosmetic**.
- **Status** is `open`, `fixed — <one line>`, or `won't fix — <reason>`.
- **Paths** are relative to the repo root. `.visual/` is gitignored: re-run the
  crawl (`npm run test:visual:crawl -- --grep "<state> <name>" --no-deps`) to
  regenerate a capture. Full-page PNGs are `.visual/crawl/<state>/<name>--<viewport>.png`;
  pages taller than 3 viewports also have viewport-height tiles in
  `.visual/crawl/tiles/<state>/<name>--<viewport>--NN.png` (numbered from 01).
- **Source** is the machine check that flagged it (`overflow`, `console`,
  `requests`, `overlay`, `targets`, `navigation`, §4.4.2) or `visual review`.
- **D7:** a fix that changes copy or what a user can do escalates (see
  `visual-decisions.md` D7/D12). Findings where that applies say so.

## Counts

| group | triaged | captures | broken | degraded | cosmetic | open (broken + degraded) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| guest | 2026-09-28 | 115 | 2 | 5 | 8 | 7 |
| rich | — | | | | | |
| empty | — | | | | | |
| admin | — | | | | | |
| **total** | | **115** | **2** | **5** | **8** | **7** |

## Suspected systemic causes

Fix these at the root; each names the findings it explains.

- **S1 · "Guests have no mobile tab bar" — stale since the guest shell (2026-08-26).**
  **3 findings: VT-001, VT-002, VT-003.** Three fixed/sticky mobile CTA bars
  choose their bottom offset from `signedIn`: signed-in docks at `bottom-[68px]`
  above AppNav's tab bar, a guest docks at `bottom-0`. Since `PublicShell`
  mounts `AppShell` for guests too, a guest ALSO has the `fixed bottom-0 z-40`
  tab bar (`app-nav.tsx:1052`), so each guest bar renders underneath it (z-30).
  The sites: `character-hero-ctas.tsx:132-137` (`docked = remix?.signedIn ?? true`),
  `use-persona.tsx:206` (`StickyBar`), and the story band's inline `bottom`
  in `(public)/s/[id]/[[...slug]]/page.tsx:530`. The literal `68px` is typed in
  all three, outside the drift guard `tab-bar-clearance.test.ts`, which pins only
  `AppFooter`'s clearance. The root fix is one offset that follows "is AppNav's
  mobile bar mounted" (always, below `lg`, in `AppShell`), not `signedIn`, plus
  extending that guard to every consumer of the number.
- **S2 · A grid/flex item without `min-w-0` holding `truncate` text.** **1 finding: VT-004.**
  A grid item's `min-width: auto` lets its longest unbreakable line (here a
  `truncate` line, which only truncates once its box is constrained) widen the
  track past the viewport. The check names only one offender today. Look for
  the same idiom when the rich and empty groups are triaged.
- **S3 · Fixture shape, not product: a one-card public catalog.** 1 finding
  (VT-005) is only reachable with a nearly empty catalog, and the Discover
  baselines show one card at every viewport, so they can't catch grid
  regressions (open item 12 in `visual-regression.md` is the same gap for
  "Trending now"). Publishing ≥ 7 fixture characters (enough to fill two rows
  beside the 2×2 spotlight at `md`) would make `/`, `/t/…` and `/u/…`
  representative. The same gap hides the maximum-length stress case: the seed's
  84-char `LONG_NAME` character (7 tags, doubled description) is **private**,
  so no guest surface (the Discover card, `/c/…` hero, lightbox sheet, story
  chip, tag and profile grids) is ever captured with it. Publishing it is the
  cheapest way to put the stress case on every public page. Both are seed
  changes for a fix round, not product fixes.

## Harness notes (not product findings; for the sessions that own the crawl)

- **H-1 · `discover-sort` captures the default sort.** `crawl.urls.ts:96` uses
  `?sort=new`, but the keys are `DISCOVER_SORTS` in `lib/discover/discover-rank.ts`
  (`newest`, not `new`). `parseDiscoverSort` falls back to `recommended`, so the
  row duplicates `discover` (the select reads "Recommended"). Use `newest`, or
  better a sort that reorders the fixtures.
- **H-2 · Fixed chrome hides what's under it in a full-page PNG.** A full-page
  capture paints `position: fixed` bars once, at their first-viewport position,
  over whatever sits there. VT-001/002 were found by asking "where is the
  primary CTA?", not by the machine checks. None of the checks see an element
  that is covered, as opposed to one that is off-screen. A (g) check "a
  `fixed`/`sticky` element's box is fully covered by a higher one" would have
  flagged all of S1.
- **H-3 · `/i` captures its infinite-scroll sentinel.** The gallery loads 24 of
  26 images and renders "loading more…". That's deterministic, because the
  screenshot never scrolls, so it's not a bug; the scrolled end state belongs to
  a flow spec (8).
- **H-4 · Filtering by state.** `--grep "^guest "` matches nothing: Playwright
  greps the full title path (`[project] › crawl.spec.ts › guest › guest discover`).
  Use `--grep "guest "`.

---

## 2026-09-28 · guest — public pages (guest shell) + auth/entry

**Crawl:** `npm run test:visual:crawl -- --grep "guest " --no-deps`: 23
page-states × 5 viewports = **115 captures**. The machine checks flagged 8
captures (2 `overflow`, 6 `targets`; no `console`, `requests`, `overlay` or
`navigation`). All 8 were confirmed against their PNGs and are VT-004 and VT-007.
Then a visual pass of every page at all five viewports.

### Broken

**VT-001 · Character page: guests can't reach Start chat or Remix on a phone**
- Page: `/c/<id>/<slug>` (`character`, `character-comments-new`) · state: guest · viewports: phone-sm, phone
- Severity: **broken**
- What: below `sm` the hero has no in-flow CTA by design, and the fixed Start-chat bar is the page's only Start chat / Remix. For a guest it docks at `bottom-0 z-30`, fully under the guest tab bar (`bottom-0 z-40`, 68 px). The page's primary action is nowhere on screen at any scroll position.
- Capture: `.visual/crawl/tiles/guest/character--phone-sm--01.png`, `.visual/crawl/tiles/guest/character--phone--01.png` (stats → reactions, and no CTA row between them; compare `character--tablet.png`, where the in-flow row shows)
- Source: visual review
- Component: `src/components/community/character-hero-ctas.tsx:122-137` (systemic **S1**)
- Status: open

**VT-002 · Persona page: guests can't reach "Use this persona" on a phone**
- Page: `/p/<id>/<slug>` (`persona`) · state: guest · viewports: phone-sm, phone
- Severity: **broken**
- What: the same shape as VT-001. The mobile `StickyBar` holds the page's one action and docks at `bottom-0 z-30` for guests, under the tab bar. At tablet the in-flow "Use this persona" button shows.
- Capture: `.visual/crawl/guest/persona--phone-sm.png`, `.visual/crawl/guest/persona--phone.png` (vs `persona--tablet.png`)
- Source: visual review
- Component: `src/components/community/use-persona.tsx:198-211` (systemic **S1**)
- Status: open

### Degraded

**VT-003 · Story page: the pinned Fork band is half under the tab bar for guests**
- Page: `/s/<id>/<slug>` (`story`) · state: guest · viewports: phone-sm, phone
- Severity: **degraded**
- What: the "Want to see where it goes?" band is `sticky` with `bottom: env(safe-area-inset-bottom)` for guests, so its lower 68 px, including "Start your own chat", sits under the tab bar while it's pinned. "Fork & continue" stays visible, and the second button is reachable only where the band releases into flow.
- Capture: `.visual/crawl/tiles/guest/story--phone-sm--01.png`, `.visual/crawl/tiles/guest/story--phone--01.png` (Fork & continue's lower edge is already under the tab bar)
- Source: visual review
- Component: `src/app/(public)/s/[id]/[[...slug]]/page.tsx:527-533` (systemic **S1**)
- Status: open

**VT-004 · Character page: a Message-highlights card overflows the viewport by 21 px**
- Page: `/c/<id>/<slug>` (`character`, `character-comments-new`) · state: guest · viewport: phone-sm
- Severity: **degraded**
- What: `scrollWidth 381 > 360`, so the body scrolls horizontally. The highlight card (`section#highlights > ul.grid > li`) is wider than its column: its "from <chat title>" `truncate` line and its action row (reaction pill · Read in context · Branch from here) set the grid item's min-content width, and the item has no `min-w-0`.
- Capture: `.visual/crawl/tiles/guest/character--phone-sm--05.png` (the card's right edge and "Branch from here" run past the page gutter)
- Source: `overflow` (offender `section#highlights > ul.grid.gap-3 > li.flex.flex-col`, right 381)
- Component: `src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx:946-990` (systemic **S2**)
- Status: open

**VT-005 · Discover: the spotlight card loses its art when it's alone**
- Page: `/` (`discover`, `discover-sort`) · state: guest · viewports: all five
- Severity: **degraded**
- What: the spotlight card's art is `flex-1` inside an `h-full` card in a `col-span-2 row-span-2` cell. The grid's auto rows are sized only by the ordinary 3:4 cards beside it, so with no neighbours the rows are content-height and the art collapses to 0 px. The card renders as a text-only box with no portrait. Production has a full catalog, so this shows only on a near-empty or new instance, but that's exactly a first deploy.
- Capture: `.visual/crawl/guest/discover--phone-sm.png`, `.visual/crawl/guest/discover--desktop.png`
- Source: visual review
- Component: `src/components/discover/discover-card.tsx:202` (`spotlight ? "flex-1" : "aspect-3/4"`), `src/components/discover/discover-feed.tsx:201` (fixture gap: **S3**)
- Status: open

**VT-006 · Gallery: two sort tabs are hidden with no scroll affordance at phone-sm**
- Page: `/i` (`gallery`, `gallery-trending`, `gallery-junk-sort`) · state: guest · viewport: phone-sm
- Severity: **degraded**
- What: the sort pills sit in an `overflow-x-auto` row with the scrollbar hidden, and at 360 px the fourth pill ("Most viewed") ends exactly at the gutter. "Most chatted" and "Most commented" are fully off-screen, with no clipped pill or fade to show that the row scrolls. The rubric's "overflow-scrolled where it should wrap". At tablet all six show.
- Capture: `.visual/crawl/guest/gallery--phone-sm.png`
- Source: visual review
- Component: `src/app/(public)/i/page.tsx:139`
- Status: open

**VT-007 · Image lightbox: two touch targets under 24 × 24**
- Page: `/i/<id>` (`image-portrait`, `image-landscape`) · state: guest · viewports: phone-sm, phone (2 targets), tablet (1)
- Severity: **degraded**
- What: the bottom sheet's drag handle (`div.cursor-grab`, an 8 px-tall hit area) and the publisher link (`@visualrich`, `a.block.truncate`, one line of 10 px mono) are below WCAG 2.5.8's 24 px with neighbours inside the spacing circle.
- Capture: `.visual/crawl/guest/image-portrait--phone-sm.png`
- Source: `targets` (`main.fixed.inset-0 > aside.flex.min-h-0 > div.flex-none.cursor-grab`, `div.flex.items-center > div.min-w-0.flex-1 > a.block.truncate`)
- Component: `src/components/community/lightbox-rail.tsx:96` (handle); the publisher row in the same rail
- Status: open

### Cosmetic

**VT-008 · Discover search placeholder says "Search 1 characters"**
- Page: `/` · state: guest (and every signed-in state with one public character) · viewports: all
- What: the count isn't pluralised. It's a copy change (D7): trivial, but it's user-visible text.
- Capture: `.visual/crawl/guest/discover--desktop.png`
- Source: visual review · Component: `src/components/discover/discover-toolbar.tsx:55` · Status: open

**VT-009 · Character hero: the ⋯ menu is smaller than, and top-aligned against, ☆ and Share**
- Page: `/c/<id>/<slug>` · state: guest · viewports: all (most visible at phone-sm and phone, over the portrait)
- What: `ReportMenu`'s wrapper gets the chip background, but its trigger carries `-m-1.5`, so the chip draws about 22 px next to the 36–44 px ☆/Share buttons and hugs the top of the row. At tablet and up it's borderless beside bordered buttons.
- Capture: `.visual/crawl/tiles/guest/character--phone--01.png`
- Source: visual review · Component: `src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx:444-451`, `src/components/community/report-modal.tsx:77` · Status: open

**VT-010 · Image lightbox: the top-bar buttons don't match**
- Page: `/i/<id>` · state: guest · viewports: phone-sm, phone, tablet (sizes), laptop, desktop (☆ borderless, Share and ⋯ bordered)
- What: ☆ is a 36 px dark chip, and Share and ⋯ are 44 px translucent chips in the same cluster.
- Capture: `.visual/crawl/guest/image-portrait--phone.png`, `.visual/crawl/guest/image-landscape--laptop.png`
- Source: visual review · Component: `src/app/(public)/i/[id]/page.tsx` (the lightbox top bar) · Status: open

**VT-011 · Image lightbox counter reads "1 / 24" when the gallery holds 26**
- Page: `/i/<id>` · state: guest · viewports: phone-sm, phone, tablet
- What: the counter's denominator is the loaded page (24, the gallery page size), not the published total, while `/i` and `/t/…` say "26 images". Confirm the intent before changing it.
- Capture: `.visual/crawl/guest/image-portrait--tablet.png`
- Source: visual review · Component: `src/components/community/lightbox-stage.tsx:40` · Status: open

**VT-012 · Login: "New to char?" lowercases the brand**
- Page: `/login` · state: guest · viewports: all
- What: it should read "Char" (copy, D7).
- Capture: `.visual/crawl/guest/login--phone-sm.png`
- Source: visual review · Component: `src/components/auth-form.tsx:358` · Status: open

**VT-013 · `/eighteen-plus` shows a logged-out visitor the minor-lockout copy and "Sign out"**
- Page: `/eighteen-plus` · state: guest · viewports: all
- What: the page is written for a signed-in stored minor ("our records indicate…", "your account data…", "Sign out"). A guest reaches it only by typing the URL, so the impact is low. Any change is copy or behaviour (D7).
- Capture: `.visual/crawl/guest/eighteen-plus--phone-sm.png`
- Source: visual review · Component: `src/app/eighteen-plus/page.tsx` · Status: open

**VT-014 · Story transcript: "Branch from here" wraps to two lines beside a reaction pill**
- Page: `/s/<id>/<slug>` · state: guest · viewport: phone-sm
- What: on a user message with a reaction, the action row (⋯ · Branch from here · 😮 1 · +) is too narrow, and the label breaks as "Branch from / here".
- Capture: `.visual/crawl/tiles/guest/story--phone-sm--02.png`
- Source: visual review · Component: the story transcript's message action row, `src/app/(public)/s/[id]/[[...slug]]/page.tsx` · Status: open

**VT-015 · Discover card: the tag row clips mid-word at phone-sm**
- Page: `/` · state: guest · viewport: phone-sm
- What: the third tag reads "myster" and is cut at the card edge with no fade or "+N". The clip is intended, but a hard mid-word cut reads as broken.
- Capture: `.visual/crawl/guest/discover--phone-sm.png`
- Source: visual review · Component: `src/components/discover/discover-card.tsx:342` (`TagRow`) · Status: open

### Checked and clean (guest)

- **Guest sidebar** (laptop, desktop): Discover · Chats · My characters · Studio · Gallery · Stories, then Create account / Sign in pinned to the bottom. It's consistent on every public page, and the teaser rows render.
- **Mobile chrome:** the guest top bar (logo · Sign in) and the 5-tab bar (Discover · Chats · Characters · Studio · More). More is active on `/i`, `/s` and `/s/…`, as designed. The More sheet itself is a flow state (8), so the crawl doesn't open it.
- **Maximum-length name: not exercised in this group** (see S3). The only public character is the hero, "Seraphina of the Ninth Archive" (30 chars). It wraps cleanly in the character hero at every width, truncates with an ellipsis in the Discover card, stories row, tag grid, profile grid and persona chat card, and shows in full in the lightbox sheet. The 84-char `LONG_NAME` fixture is private to visual-rich.
- **Grids at tablet** (`/i`, `/t/…?tab=images`, `/u/…?tab=images`): 3-column masonry, no dead gutters. The laptop band (1180) uses the sidebar layout and wraps nothing.
- **Auth pages** (`/login`, `/signup`, `/forgot-password`, `/reset-password` with no token = "Link expired"): centred card at every width, nothing clipped at 360 px.
- **Image strips:** the only guest strip is the character hero's `[thumbs] → +21` (a dashed empty `OverflowTile`, not a thumb under a scrim; rule 18 holds) and the lightbox filmstrip (a scroll track).
- **Stacking:** no guest capture shows a sheet or dialog open, so the z ladder is a flow-spec concern (8). The only stacking fault found is S1.
- **Open item 21** (the `get-session` storm on `character-comments-new`): not reproduced in 27 guest loads at phone-sm. Every load made exactly 1 `get-session` request. `visual-regression.md` open item 21 has the details.
