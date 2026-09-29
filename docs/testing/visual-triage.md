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
| rich | 2026-09-28 | 365 | 1 | 17 | 22 | 18 |
| empty | 2026-09-28 | 105 | 0 | 3 | 11 | 3 |
| admin | — | | | | | |
| **total** | | **585** | **3** | **25** | **41** | **28** |

## Suspected systemic causes

Fix these at the root; each names the findings it explains.

- **S1 · The mobile tab bar's height is a hand-typed literal at every consumer.**
  **4 findings: VT-001, VT-002, VT-003 (guest), VT-034 (rich).** The tab bar is
  67.75 px (measured; `TAB_BAR_PX = 68` in `tab-bar-clearance.test.ts`), and
  the number is re-typed in every fixed or sticky mobile bar:
  - `68px` in `character-hero-ctas.tsx:137`, `use-persona.tsx:206` and the story band (`(public)/s/[id]/[[...slug]]/page.tsx:530`);
  - `64px` in `character-form.tsx:499`, `creator-suggestions.tsx:425`, `creator-build-panel.tsx:315` and `portrait-painting.tsx:100`;
  - `72px` in `AppFooter`, the only consumer the drift guard pins.

  There are two failure shapes:
  - **Guest** (broken): the three `68px` sites pick their offset from `signedIn`, and "guests have no tab bar" has been stale since the guest shell (2026-08-26) mounted `AppShell` for guests. So a guest's bar docks at `bottom-0`, under the tab bar (`app-nav.tsx:1052`, z-40).
  - **Rich** (cosmetic): the four `64px` sites sit ~4 px under it. The signed-in `68px` branch was verified to clear the bar.

  The root fix: one offset that follows "is AppNav's mobile bar mounted" (always, below `lg`, in `AppShell`), not `signedIn`, expressed once (a CSS variable or `@utility`), plus extending the drift guard to every consumer.
- **S2 · A row where a non-shrinking sibling starves or overflows its text.**
  **9 findings: VT-004 (guest); VT-016, VT-019, VT-020, VT-021, VT-022, VT-023,
  VT-024 (rich, broken/degraded); VT-039 (cosmetic).** Empty adds no new instance,
but VT-020, VT-021 and VT-039 recur there identically. One idiom with three
  spellings:
  - a grid or flex item with no `min-w-0`, so a `truncate` line sets the track's min-content (VT-004);
  - a `shrink-0` sibling (a price, a chip pair, an action row, a CTA) that never gives up width, so the `truncate` text beside it collapses to a letter (VT-020, VT-021, VT-022, VT-039), or the row itself runs past the viewport or gets clipped (VT-019, VT-024);
  - an `auto` grid track sized by wrapping hint text (VT-016), or a `min-w-0` button with no `max-w-full`, so `truncate` never engages (VT-023).

  Every one shows only at phone-sm or phone, and every one is a hand-rolled "text + trailing things" row. The fixes are local (wrap the trailing part below `sm`, `min-w-0`/`max-w-full`, cap the auto track), but the reliable check is the fixture: put the 84-char name (S3) and a realistic price, chip and action set into each such row. The next groups should grep for `shrink-0` siblings of `truncate` rather than wait for a capture.
- **S3 · Fixture shape, not product: a one-card public catalog and a stress case that never travels.**
  **Findings it hides or causes: VT-005 (guest); VT-041, VT-043 (rich, fixture-triggered); VT-059 (empty: the
studio's community grid hides below 4 generable public characters, and the fixture has 1).** Open items:
  - **Thin public catalog.** The Discover baselines show one card at every viewport, so they can't catch grid regressions (VT-005 is only reachable that way; open item 12 is the same gap for "Trending now"). Publishing ≥ 7 fixture characters would make `/`, `/t/…` and `/u/…` representative.
  - **The maximum-length stress case doesn't travel.** The 84-char `LONG_NAME` character is private, so no guest page shows it, and in rich it appears only on `/characters`, its own editor, the studio grid and the lorebook attach list. It has no chat (so no chat header or `/chats` row), no cast membership (so no Ready card), no usage rows and no favourite.
  - **Other rich gaps:**
    - no lore attached to any character (`character-lore` and every editor say "No books attached yet");
    - empty personality and scenario on the cast members;
    - null look lines (VT-041);
    - the fixture model `visual-fixture-model` isn't in the image roster (VT-043) and has an 8.2k window (VT-037's likely trigger);
    - no archived chat and no favourited image (those two tabs only ever show their empty states in rich);
    - no pending image tile anywhere (rule 18's "pending" seat is never exercised).

  All are seed changes for a fix round (D7 allows seed and fixture fixes).
- **S4 · A sideways-scrolling tab or pill row with its scrollbar hidden and no affordance.**
  **3 findings: VT-006 (guest), VT-025, VT-026 (rich); VT-025 recurs in empty.** There are three hand-rolled
  `overflow-x-auto` rows: `/i` sort pills (`(public)/i/page.tsx:139`), the
  settings tabs (`settings-tabs.tsx:23`) and the profile tabs (`profile-tabs.tsx:110`).
  None has an edge fade, and none scrolls the active item into view, so at 360 px
  a tab (sometimes the active one) is simply absent. Fix it once: one scroll-row
  primitive with an edge fade and `scrollIntoView({ inline: "nearest" })` for
  the active item, or wrap below `sm`.
- **S5 · `RailShell` below `lg` gives the page nothing: no chrome and no bounded height.**
  **2 findings: VT-017, VT-018 (rich); VT-017 recurs in empty, where the studio's
one tile is the only exit.** The rail variant renders no mobile
  header or tab bar (`app-nav.tsx:953-957`), and its content wrapper
  (`app-nav.tsx:1039`, `<div className="flex-1">`) has no `min-h-0`. So a rail
  page must draw its own back or nav AND bound its own height below `lg`. The chat
  room does both. The studio index does neither (it's a dead end on a phone). The
  studio session is bounded only from `lg` (its document grows, and the composer
  scrolls away). Decide at the shell: either the studio index isn't a rail page
  (give it `AppShell`, as `/chats` does for its index, see CLAUDE.md "/chats is
  the worked example"), or the rail supplies a minimal mobile header. Then
  `flex min-h-0` on the wrapper.
- **S6 · Touch assumed from width: hover-only reveals on `lg:` and caption-sized touch targets.**
  **4 findings: VT-007 (guest), VT-029, VT-032, VT-033 (rich).** The laptop viewport
  (1180, `hasTouch`) is what exposes the first half: `lg:opacity-0 lg:group-hover:…`
  (VT-029) hides an action from every touch device ≥ 1024 px. The second half is
  text buttons in art headers, sheets and footers with no touch height (VT-007,
  VT-032, VT-033). The codebase already has the idiom: Tailwind's
  `pointer-coarse:` variant (used across `ideas/*`, `favorites`). Use
  `pointer-fine:` for hover-reveal and `pointer-coarse:min-h-11` (or a padded
  hit area) for caption-sized triggers.

- **S7 · A failed load collapses into the empty state: `data?.x ?? []` with the query's `error` never read.**
  **3 findings: VT-030 (rich, empty); VT-057, VT-058 (empty, latent).** Fragility
  rules 7 and 13 are the invariant; these three break it in the same way:
  - the client keeps `data ?? []` (or `?? null`) and branches only on `loading`, so first paint and a failure both render the product's "nothing here" copy (VT-057's "No transactions yet.") or both copies at once (VT-058: "Failed to load usage." above "No usage recorded…");
  - or it shows the error and never leaves its loading branch (VT-030: an error plus "Loading sessions…" forever).

  The pages that get it right are on the same screens: `spend-overview.tsx`,
  `payments-table.tsx`, `my-images.tsx`, `ideas-index.tsx` (an explicit error branch
  with Retry, checked before the empty branch). The fix is local to each
  component: read `error`, and render error → loading → empty in that order. The
  check is a grep, not a capture: `useApiQuery` call sites whose `error` isn't
  destructured, and `?? []` feeding an `.length === 0` empty branch. Only a forced
  failure makes one visible (VT-030 surfaced because the harness 403s its API).
- **S8 · Empty-state copy written for a user who already has content.**
  **3 findings: VT-060, VT-061, VT-062 (empty).** The empty user is the real
  first-run user, and the copy tells them to open a character they don't have
  (`/images`, `/lorebooks`), to adjust filters they never set (`/settings/usage`),
  or to "expand a day" in an empty list (billing usage). A $0 balance line gives
  no way to add funds (`/connection`). Each page already knows the counts it would
  branch on. Every fix is copy (D7), so a fix round batches them for one
  escalation rather than one per page.
- **S9 · The footer renders outside the `min-h-screen` shell.**
  **2 findings: VT-055 (rich, AuthShell), VT-068 (empty, AppShell).** Both shells
  fill exactly one viewport, and the footer is a sibling after them, so every
  short page is one viewport plus the footer: a blank band and a forced scroll
  (+64 px at desktop, +176 px at phone-sm). Fix it once: make the shell a
  `min-h-dvh flex-col` that CONTAINS the footer (`mt-auto`), or subtract the
  footer from the page's minimum height.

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

- **H-5 · Tiles are crops of the full-page PNG, not scrolled screenshots.**
  `capture.ts:184-196` slices the one full-page image with sharp. So a `fixed` or
  `sticky` element appears only in tile 01, at its first-viewport position, and
  tiles 02+ show no tab bar and (at laptop and desktop) no sidebar. A tile can't
  show what covers content further down. That's the same blind spot as H-2,
  and the reason S1-class faults need "where is the primary action?" review. A
  per-tile `scrollTo` + viewport screenshot would close it (at a capture-time cost).
- **H-6 · A page that overflows sideways gets the wrong tile size and height.**
  `capture.ts:175-177` takes `scale = meta.width / vp.width` from the widened
  screenshot. On `character@phone-sm` (381 CSS px wide) the scale is 2.78, not
  2.625, so the tiles are ~846 CSS px tall and the row's `height` is wrong.
  Use the context's `deviceScaleFactor`.
- **H-7 · `--grep` doesn't filter dependency projects.** `--grep "rich "`
  without `--no-deps` runs the whole crawl (735 tests), because the `:last`
  projects depend on all five viewport projects, and Playwright runs a
  dependency's tests unfiltered. With `--no-deps`, rich's `/inbox` runs
  alongside the rest instead of last, which would clear the bell badge on
  later captures. A state filter that keeps `/inbox` last therefore costs a full
  crawl, or two invocations (`--grep "rich " --no-deps --project=<the 5>`, then
  `--grep "rich inbox" --no-deps --project=*:last`, each paying the warm-up).
- **H-8 · `targets` false positives.** (1) A `h-4 w-4` checkbox inside its own
  `<label>` is flagged, but the whole label row is its hit area (the lorebook,
  settings, persona and character-form checkboxes). (2) `row-name` in a chat
  room at phone-sm is flagged when the topmost message is scrolled under the art
  header, where the check measures a clipped rect. The check should measure a
  labelled input by its label's box and skip elements clipped by an
  `overflow` ancestor.
- **H-9 · `console` on the studio sessions is Stripe's iframe CSP.** Both
  `style-src` violations are raised inside `m.stripe.network`'s own document
  (Stripe.js is loaded for the in-sheet top-up), not by the app's CSP. Add an
  allowlist entry with that reason, the same shape as `REQUEST_ALLOWLIST`.
- **H-10 · Redundant rows.** `chat-latest` and `chat-vischataazzz` capture the
  same chat (byte-identical at all 5 viewports), and `gallery-trending` equals
  `gallery` (Trending is the default sort), like `discover-sort` (H-1). Point
  each duplicate at a state the others don't cover.
- **H-11 · `targets` counts the fixed tab bar as a neighbour.** A full-page
  capture measures at scroll 0, so a small control that happens to sit under the
  fixed tab bar (`billing@tablet`: the "Payments" link at y≈1063, bar 1065–1133;
  `settings@tablet`: a checkbox) is flagged for a neighbour it never has once
  scrolled clear. Exclude `position: fixed` elements from the neighbour set, or
  scroll each candidate into view before measuring.
- **H-12 · The warm-up doesn't warm API routes, so a filtered run's first
  captures can time out.** It warms every crawl PAGE. The APIs those pages fetch
  compile on first hit. In 6a (empty) the run's first two captures (`chats`,
  `chats-import` at phone-sm) failed `networkQuiet` after 20 s with
  `/api/images` and `/api/billing/balance` pending, and a re-run passed. Warm
  the API routes the shell and the pages fetch too (balance, images, notifications…).
- **H-13 · Coverage gaps the empty group can't reach.** A $0 user's top-up notice
  appears only after tapping a Generate or Spark button (402 → `creatorNotice`).
  The Import page's **Chats** tab for a user with zero characters isn't captured.
  Both are flow-spec states (8).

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

---

## 2026-09-28 · rich — public pages (signed-in shell) + chats, studio and the signed-in app

**Crawl:** `npm run test:visual:crawl -- --grep "rich "`: 73 page-states × 5
viewports = **365 captures** (including `/inbox`, which is captured last).
`--grep` does not filter dependency projects, so without `--no-deps` this ran
the whole crawl, all 735 tests (H-7): 727 passed and 8 skipped in 33.2 min
(a 629 s warm-up), and the side-effect check was unchanged. The machine checks
flagged **54** rich captures:

- 4 `overflow` (VT-004 again at phone-sm ×2, and VT-019 at phone-sm and phone);
- 43 `targets` (VT-032, VT-033; the checkbox and `row-name` flags are false positives, H-8);
- 10 `console` (both studio sessions at all 5 viewports: Stripe's own iframe CSP, H-9);
- 5 `requests` (`/settings/account` 403, open item 18);
- 0 `overlay`, 0 `navigation`.

Then a visual pass of all 73 page-states at all five viewports. Four parallel
reviewers split the pages (public · chats/studio/favorites/inbox ·
characters/ideas · images/personas/lorebooks/settings), working on a frozen
copy of the captures (5b's). The fresh crawl then matched it on **362 of 365** PNGs byte for byte, and on every
machine flag. The 3 that differ are `studio@laptop`/`@desktop` (§4.4.1's WebP
rescale, 0.6 AE) and `chat-vischatabzzz@phone-sm` (VT-031's race). Every broken and degraded finding below was then
re-checked against its PNG (and, where the cause was named, its source) by
the session itself.

### Broken

**VT-016 · Character editor: the Name input is squeezed to about 45 px on phones**
- Page: `/characters/<ref>` (all five `character-editor-*`) · state: rich · viewports: phone-sm, phone
- Severity: **broken**
- What: row 1 is `grid-cols-[auto_1fr]`, with the portrait column on the left. That `auto` column sizes to its widest content: the hint line, the Chat-crop preview and the slider. It takes about 235 of 328 px, and the required Name field is left about 45 px wide, reading "Sei", "Pip", "Ha". The "Name · required" label wraps. You can't read or check the name you're editing.
- Capture: `.visual/crawl/tiles/rich/character-editor-vischaraazzz--phone-sm--01.png` (right edge, y≈900–1150), and the same spot in `…--phone--01.png`
- Source: visual review
- Component: `src/app/(app)/characters/character-form.tsx:277` (systemic **S2**)
- Status: open

### Degraded

**VT-017 · `/studio`: no navigation at all below `lg`**
- Page: `/studio` (`studio`) · state: rich · viewports: phone-sm, phone, tablet
- Severity: **degraded**
- What: Studio is a tab-bar destination, but once you land on its index there is no top bar, no tab bar and no ←. The only way out is the browser's Back button, and an installed PWA has none. `studio/layout.tsx` wraps the whole tree in `RailShell`, and the rail variant renders no mobile chrome, on the assumption that the page draws its own header (the chat room and studio sessions do). `studio-home.tsx` doesn't.
- Capture: `.visual/crawl/rich/studio--phone-sm.png` (the whole page: heading, grids, nothing else)
- Source: visual review
- Component: `src/app/studio/layout.tsx:25`, `src/components/app-nav.tsx:953-957` (rail → no mobile header or tab bar), `src/components/studio/studio-home.tsx` (systemic **S5**)
- Status: open

**VT-018 · Studio session: the page grows past the viewport below `lg`, so the composer isn't pinned**
- Page: `/studio/<ref>/<ref>` (`studio-visstudaazzz`) · state: rich · viewports: phone-sm, phone
- Severity: **degraded**
- What: with a longer thread the document is 1106 CSS px tall at phone-sm (1067 at phone), not the viewport height. The header and composer scroll with the page, and the composer (the page's one action) starts about 300 px below the fold. `studio-room.tsx` is bounded only from `lg` up (`lg:h-dvh lg:overflow-hidden`). Below that, its parent, RailShell's content wrapper (`<div className="flex-1">`), has no `min-h-0` or flex, so it grows to its content. The short session (`studio-visstudabzzz`) and every chat room capture at exactly viewport height.
- Capture: `.visual/crawl/rich/studio-visstudaazzz--phone-sm.png` (2903 px device = 1106 CSS; the composer is at the very bottom)
- Source: visual review (page height)
- Component: `src/components/studio/studio-room.tsx:281`, `src/components/app-nav.tsx:1039` (systemic **S5**)
- Status: open

**VT-019 · Cast page: the Ready card's action row runs off-screen; the body scrolls sideways**
- Page: `/ideas/<ref>/cast` (`idea-cast`) · state: rich · viewports: phone-sm, phone
- Severity: **degraded**
- What: `scrollWidth` is 499 against 360 (534 against 430). On the published card the row "Edit · Publish update… · view public page ↗" is `-mr-2 flex shrink-0 flex-wrap`, so it never narrows and never wraps, and "view public page" sits past the viewport. "Publish…" is also truncated on the unpublished card.
- Capture: `.visual/crawl/rich/idea-cast--phone-sm.png` (1310 px wide instead of 945)
- Source: `overflow` (offender `div.flex.min-w-0 > div.flex.min-w-0 > div.-mr-2.flex`, right 499 / 534)
- Component: `src/app/(app)/ideas/build-ready.tsx:92` (systemic **S2**)
- Status: open

**VT-020 · Connection: model names collapse to nothing in the model list on phones**
- Page: `/settings/connection` (`connection`) · state: rich · viewports: phone-sm (worst), phone
- Severity: **degraded**
- What: each model row puts a `truncate` name beside a `shrink-0` one-line price. At 360 px the DeepSeek rows show no name at all, only the version chip jammed against the price ("0813~$4.00 in / $11.90 out…"). Others read "Z…" or "Mi…", and the selected row's name is invisible. The models can still be told apart by the "Runs on …" line, which is why this is degraded, not broken.
- Capture: `.visual/crawl/rich/connection--phone-sm.png` (y≈2720–3280, the rows under "Spendable balance")
- Source: visual review
- Component: `src/app/(app)/settings/connection/connection-form-sections.tsx:237-251` (systemic **S2**)
- Status: open

**VT-021 · Connection: the saved-connection row reads "D. C. Active Rename Delete"**
- Page: `/settings/connection` · state: rich · viewports: phone-sm, phone ("DeepS… Char…")
- Severity: **degraded**
- What: name and model share one flex row with the Active chip and two buttons, so both truncate to a single letter. The active connection can't be identified.
- Capture: `.visual/crawl/rich/connection--phone-sm.png` (y≈1240–1400)
- Source: visual review
- Component: `src/app/(app)/settings/connection/connection-saved.tsx:88-125` (systemic **S2**)
- Status: open

**VT-022 · `/chats`: a row's chips overflow into the action column and the title collapses**
- Page: `/chats` (`chats`) · state: rich · viewports: phone-sm (overlap), phone (collapsed title)
- Severity: **degraded**
- What: on the published Seraphina row, ACTIVE and PUBLISHED are both `shrink-0` in a non-wrapping row. The conversation title shrinks to 0 px (at phone it's "The …"), and PUBLISHED runs under the "View public" icon button's border. The name is also cut to "Seraphi…".
- Capture: `.visual/crawl/rich/chats--phone-sm.png` (y≈1310–1710)
- Source: visual review
- Component: `src/app/chats/(index)/chat-list-row.tsx:101` (chips at `:118`, `:133`) (systemic **S2**)
- Status: open

**VT-023 · Studio session header: the character name runs under the ⚙ button**
- Page: `/studio/<ref>/<ref>` (both sessions) · state: rich · viewport: phone-sm
- Severity: **degraded**
- What: "Seraphina of the Ninth Archiv" is cut by the settings gear, with no ellipsis, and the picker's ▾ is hidden. The picker button is `flex min-w-0` but has no `max-w-full`, so its `truncate` never engages. `session-pill.tsx:103` already has the fix.
- Capture: `.visual/crawl/rich/studio-visstudabzzz--phone-sm.png` (top 200 px)
- Source: visual review
- Component: `src/components/studio/studio-character-picker.tsx:72` (systemic **S2**)
- Status: open

**VT-024 · Ideas: the "6 more suggestions · ~$0.04" pill is clipped by the card at 360**
- Page: `/ideas`, `/ideas?sort=cast` · state: rich · viewport: phone-sm
- Severity: **degraded**
- What: the "Cast | ✦ 6 more suggestions · ~$0.04" row is `shrink-0`, and the list is `overflow-hidden`, so the spend pill loses its right border and the end of its price.
- Capture: `.visual/crawl/rich/ideas--phone-sm.png` (y≈1270–1360)
- Source: visual review
- Component: `src/app/(app)/ideas/ideas-index.tsx:304` (inside `ul.overflow-hidden` at `:243`) (systemic **S2**)
- Status: open

**VT-025 · Settings tabs: the active tab and "Usage" are off-screen, with no scroll hint**
- Page: every `/settings/*` page (settings, account, connection, billing ×4, usage ×2) · state: rich · viewports: phone-sm, phone
- Severity: **degraded**
- What: at 360 px the strip shows "Prompt · Connection · Account · Billi", and Usage is fully hidden. On `/settings/billing*` the active tab itself is cut. The row scrolls, but the scrollbar is hidden, there's no edge fade, and the active tab isn't scrolled into view.
- Capture: `.visual/crawl/rich/billing--phone-sm.png` (y≈400–480), `.visual/crawl/rich/billing-payments--phone.png`
- Source: visual review
- Component: `src/app/(app)/settings/settings-tabs.tsx:23` (systemic **S4**)
- Status: open

**VT-026 · Profile tabs: "Personas" is hidden with no scroll hint**
- Page: `/u/<handle>`, `?tab=images` (`profile`, `profile-images`) · state: rich (and guest) · viewports: phone-sm (hidden), phone (cut)
- Severity: **degraded**
- What: the strip shows "Characters 1 · Chats 1 · Images 24", and the fourth tab is scrolled out of view with no fade or arrow. At 430 px "Personas" is cut at the edge. It's the same shape as VT-006.
- Capture: `.visual/crawl/rich/profile--phone-sm.png` (y≈1430–1560)
- Source: visual review
- Component: `src/app/(public)/u/[handle]/profile-tabs.tsx:110` (systemic **S4**)
- Status: open

**VT-027 · Usage log: the table clips its Est. cost column even at desktop**
- Page: `/settings/usage`, `?range=7d` · state: rich · viewports: laptop, desktop
- Severity: **degraded**
- What: the table is `min-w-[720px]` inside the settings column (`max-w-3xl`), so it overflows its bordered card and scrolls sideways inside it. The header reads "EST / COS", the values "$0.01", and Character and Model wrap to 3–5 lines. At phone and tablet the card list is used and is fine.
- Capture: `.visual/crawl/rich/usage--desktop.png` (right edge of the table, y≈430–850)
- Source: visual review
- Component: `src/components/usage/usage-table.tsx:420-421`, container `src/app/(app)/settings/layout.tsx:24`
- Status: open

**VT-028 · Character editor: Save is about 2,500 px below the fields, past an uncapped image grid**
- Page: `/characters/<ref>` (worst on `vischaraazzz`, 27 images) · state: rich · viewports: tablet, laptop, desktop
- Severity: **degraded**
- What: the Images section renders every image in a 4-column grid with no cap and no `+N` door, and the Save bar is `sm:static`. At 744 px and up, saving an edit to the name means scrolling past 7 rows of 3:4 tiles. On phones the same library is a horizontal strip and the Save bar is sticky.
- Capture: `.visual/crawl/rich/character-editor-vischaraazzz--desktop.png` (Save at y≈4700 of 4828)
- Source: visual review
- Component: `src/components/images/image-library.tsx:203` (`sm:grid sm:grid-cols-4`), `src/app/(app)/characters/character-form.tsx:499` (`sm:static`)
- Status: open

**VT-029 · Story: "Branch from here" is invisible on a touch screen at `lg` and up**
- Page: `/s/<id>/<slug>` (`story`) · state: rich · viewport: laptop (1180, touch)
- Severity: **degraded**
- What: the per-message branch action is `lg:opacity-0 lg:group-hover:opacity-100`. It hides by width, not by input, so on a touch device ≥ 1024 px (an iPad in landscape) it's never shown, and only the "+" react button remains. It shows at tablet. The chat room uses the pointer instead (↻ shows at laptop).
- Capture: `.visual/crawl/tiles/rich/story--laptop--01.png` (under msg 1 and msg 3: "+" only), vs `.visual/crawl/rich/story--tablet.png`
- Source: visual review
- Component: `src/components/community/fork-chat.tsx:115` (systemic **S6**)
- Status: open

**VT-030 · Account: "Active sessions" shows an error AND "Loading sessions…" forever**
- Page: `/settings/account` (`settings-account`) · state: rich (and empty) · viewports: all five
- Severity: **degraded**
- What: when `listSessions()` fails, the card renders the raw Better Auth message ("Session is not fresh") in red and also "Loading sessions…", permanently, with no retry. That's a failed load shown as an endless loading state (fragility rule 13), plus an unclassified provider message. The harness triggers it here (open item 18), but the rendering fault is real product code, and a real user hits it whenever the call fails.
- Capture: `.visual/crawl/rich/settings-account--phone-sm.png` ("Active sessions" card)
- Source: `requests` (`403 /api/auth/list-sessions`, all 5 viewports) + visual review
- Component: `src/app/(app)/settings/account/account-form.tsx:129-131` (sets the error, leaves `sessions` null), `:251-255` (renders both)
- Status: open. D7: the friendly copy is a copy change. Hiding the loading line on error, and a retry, are not.

**VT-031 · Chat room: the last reply's Continue/Regenerate row is scrolled out of view at phone-sm**
- Page: `/chats/<ref>` and `/chats/<ref>/<ref>` (`chat-latest`, `chat-vischataazzz`, the long thread; intermittently `chat-vischatabzzz`, the 4-turn Halloran chat) · state: rich · viewport: phone-sm
- Severity: **degraded**
- What: the transcript's initial scroll-to-bottom stops about 70 px short, so only the top ~15 px of the two round action buttons shows above the "Older scenes are condensed…" notice. At phone and tablet the full row shows. It's intermittent: the Halloran chat showed the full row in the frozen review copy and hid it in the fresh crawl, which was the only rich capture to change apart from the known studio raster class. This is open item 19 (seen intermittently in 5b) as a product finding. The likely race is the pin running before the notice or coachmark mounts and shrinks the scroller.
- Capture: `.visual/crawl/rich/chat-latest--phone-sm.png` (y≈1550–2050 device px), `.visual/crawl/rich/chat-vischatabzzz--phone-sm.png` (y≈1500–1700)
- Source: visual review (and 5b's "changed" filter, open item 19)
- Component: `src/app/chats/[id]/chat-panel.tsx` (scroll pinning; the notice at `:1378-1379`)
- Status: open

**VT-032 · Rail headers: the history and session-title switchers are ~17 px touch targets**
- Pages: chat rooms (`history-dropdown-trigger`: "The blank quarter ⌄" / "Dockside ⌄"), phone-sm/phone/tablet; studio sessions ("Portrait plates for the folio ⌄"), phone-sm/phone/tablet/laptop · state: rich
- Severity: **degraded**
- What: both are caption-sized text buttons with no height, right next to a 44 px "+" (chat) or the picker (studio). They fail WCAG 2.5.8 on touch. The `lg`+ chip variant of the chat switcher is fine.
- Capture: `.visual/crawl/rich/chat-vischatabzzz--phone-sm.png` (y≈480 device px), `.visual/crawl/rich/studio-visstudaazzz--phone-sm.png` (y≈165)
- Source: `targets` (`button[data-attr="history-dropdown-trigger"]`; `div.min-w-0.pl-[46px] > … > button.flex.max-w-full`)
- Component: `src/app/chats/[id]/history-dropdown.tsx:110-114`, `src/components/studio/session-pill.tsx:103-105` (the `bare` branch) (systemic **S6**)
- Status: open

**VT-033 · Small touch targets: footer legal links, "open full editor", the Chat-crop slider**
- Pages: `/characters/new` and every `/characters/<ref>` at phone-sm/phone (the footer's Terms and helpline links, text-xs with `gap-y-1`, ~16 px tall, adjacent); `/ideas/<ref>/cast/<ref>` at phone-sm (the 11 px "open full editor" link in the sticky bar); `/characters/<ref>` at phone-sm (`input#edit-focal-y`, a bare native range) · state: rich
- Severity: **degraded**
- What: under 24 × 24, with neighbours inside the spacing circle. The footer is site-wide, but it's flagged only where the page ends near another target.
- Capture: `.visual/crawl/rich/characters-new--phone-sm.png` (footer), `.visual/crawl/rich/cast-member-viscastaazzz--phone-sm.png` (sticky bar)
- Source: `targets`
- Component: `src/components/app-footer.tsx:114-124`, `src/app/(app)/ideas/creator-build-panel.tsx:342`, `src/app/(app)/characters/character-form.tsx:413-426` (systemic **S6**)
- Status: open

### Cosmetic

**VT-034 · Four sticky mobile bars sit ~4 px under the tab bar (`bottom-[calc(64px+…)]`)**
- Pages: character editor Save bar, `/ideas/<ref>` "N of N picked" bar, cast-member Start-chat bar, `idea-cast` per-card Start-chat · state: rich · viewports: phone-sm, phone (the idea bar at tablet too)
- What: the tab bar is 67.75 px (`tab-bar-clearance.test.ts`), and these four use a `64px` literal. The idea bar visibly loses its bottom border and corners under the tab bar; on the others only padding is covered.
- Capture: `.visual/crawl/rich/idea--phone-sm.png` (y≈1620–1920)
- Source: visual review · Component: `src/app/(app)/characters/character-form.tsx:499`, `src/app/(app)/ideas/creator-suggestions.tsx:425`, `creator-build-panel.tsx:315`, `portrait-painting.tsx:100` (systemic **S1**) · Status: open

**VT-035 · Checkboxes shrink when their label wraps (8 hand-rolled copies)**
- Pages: lorebook editor (the long-name fixture's 3-line "Attach to characters" label), `/settings` ("Use names as stop strings…", "Semantic memory…") · state: rich · viewports: phone-sm, phone (lorebook also at tablet)
- What: `<label class="flex items-center gap-2"><input class="h-4 w-4">` with no `shrink-0`, so the box drops to ~13 px and the text shifts. The copies: `settings-form.tsx:523-528`, `lorebooks/[id]/editor.tsx:77-87, 111-113, 500`, `lorebooks/new/form.tsx:65`, `personas/persona-form.tsx:329`, `characters/character-form-sections.tsx:54`, `components/character-actions.tsx:242`. There's no shared checkbox in `components/ui/`.
- Capture: `.visual/crawl/rich/lorebook-editor-visbkaazzzzz--phone-sm.png` (y≈1330–1750)
- Source: visual review (the `targets` flags on these inputs are false positives, H-8) · Status: open

**VT-036 · Usage stat tiles: the numbers fill the tile at 360**
- Page: `/settings/usage`, `?range=7d` · state: rich · viewport: phone-sm
- What: "75,920" and "$0.480" run into the tile padding and touch the border (`grid-cols-3`, `p-4`, `text-2xl`). A 7-digit total would spill.
- Capture: `.visual/crawl/rich/usage--phone-sm.png` (y≈820–1080) · Source: visual review · Component: `src/components/usage/usage-table.tsx:194-211` · Status: open

**VT-037 · "Older scenes are condensed into memory" shows on a 5-message chat (needs a probe)**
- Pages: `chat-latest`, `chat-vischataazzz`, `chat-vischatabzzz` · state: rich · viewports: all
- What: the notice renders beside a readout of "≈381 / 8.2k". The seed writes no summary, so `condensed` can only come from `droppedForBudget > 0`, i.e. the composer is dropping history on a tiny chat. It's probably the fixture model's 8.2k window against a "0 = model max" reply reservation. If a probe (`POST /api/tokens/context` → `droppedForBudget`, `reservedReply`) shows the same for a real catalog model, this is a prompt-composition bug, not a visual one, and it goes through the prompt:ab bar, not a fix round.
- Capture: `.visual/crawl/rich/chat-vischatabzzz--laptop.png` (the notice at y≈551, the readout at y≈641)
- Source: visual review · Component: `src/app/api/tokens/context/route.ts:159-161`, `src/lib/prompts/prompt-composer.ts` · Status: open

**VT-038 · `/chats` row dates don't line up**
- Page: `/chats` · state: rich · viewports: tablet, laptop, desktop
- What: "3d ago" ends at x≈1317 and "Sep 5" at x≈1215 (desktop). The date is right-aligned in the text column, which the published row's extra button narrows. It's the same row as VT-022.
- Capture: `.visual/crawl/rich/chats--desktop.png` (y 261 vs 373) · Source: visual review · Component: `src/app/chats/(index)/chat-list-row.tsx:84`, `:173` · Status: open

**VT-039 · `/characters` header: the description wraps into a ~150 px column at 360**
- Page: `/characters`, `?sort=az` · state: rich · viewport: phone-sm (slightly at phone)
- What: the `shrink-0` "+ Create a character" button takes half the row, so "My characters" wraps and the description runs to six lines beside empty space.
- Capture: `.visual/crawl/tiles/rich/characters--phone-sm--01.png` (y≈230–700) · Source: visual review · Component: `src/app/(app)/characters/(index)/page.tsx:286` · Status: open

**VT-040 · Cast sheet: a stopped build still says "Painting the portrait…"**
- Page: `/ideas/<ref>/cast/viscastabzzz` · state: rich · viewports: all
- What: the header says STOPPED ("! Story"), but the portrait cell animates "Painting the portrait…", while the same member's card on `/cast` says "no portrait yet". The fixture's queued-portrait + failed-story combination may be rare in real use.
- Capture: `.visual/crawl/rich/cast-member-viscastabzzz--desktop.png` (portrait column, y≈260) · Source: visual review · Component: `src/app/(app)/ideas/build-portrait-rail.tsx:150, 168-171` · Status: open

**VT-041 · Cast sheet: finished members still read "the look line arrives with the description…"**
- Pages: `/ideas/<ref>/cast/viscastaazzz`, `…/viscastaczzz` · state: rich · viewports: all
- What: pending copy on a WRITTEN member with ✓ Portrait. The trigger is a null look line (fixture; see S3), but any finished character without one shows the same.
- Capture: `.visual/crawl/rich/cast-member-viscastaazzz--desktop.png` · Source: visual review · Component: `src/app/(app)/ideas/build-portrait-rail.tsx:446-451` · Status: open (D7: copy)

**VT-042 · Characters and editor: two wide-screen layout nits**
- Pages: `/characters` at desktop (the "Continue your story" row is `xl:grid-cols-4` with 2 items, so cards are half width and "Seraphina of the Ni…" truncates; laptop's 2 columns show it in full); `/characters/<ref>` at desktop (the History / Lore / Images rows span into the portrait column to x≈1407, while the fields end at x≈1124) · state: rich
- Capture: `.visual/crawl/rich/characters--desktop.png`, `.visual/crawl/tiles/rich/character-editor-vischaraazzz--desktop--02.png` · Source: visual review · Component: `src/app/(app)/characters/(index)/continue-strip.tsx:31`, `src/app/(app)/characters/character-form.tsx` · Status: open

**VT-043 · Private image viewer: "made with  Sep 1" when the model is unknown**
- Pages: `/images/<ref>` (all three) · state: rich · viewports: all
- What: the model name is null, so the lead-in "made with" dangles. The source comment promises "never a dangling separator". The fixture model isn't in the roster (S3), but a model leaving the roster does the same in production.
- Capture: `.visual/crawl/rich/my-image-portrait--phone-sm.png` (y≈1560) · Source: visual review · Component: `src/app/images/[ref]/page.tsx:302-308` · Status: open

**VT-044 · Image viewers: the "n / N" counter sits ~20 px right of centre**
- Pages: `/images/<ref>` (and guest `/i/<id>`) · state: rich · viewports: phone-sm, phone, tablet
- What: `justify-between` centres it between the 44 px close button and an empty right-hand div. It's in the same component as VT-011.
- Capture: `.visual/crawl/rich/my-image-landscape--phone-sm.png` (top bar) · Source: visual review · Component: `src/components/community/lightbox-stage.tsx:34-44` · Status: open

**VT-045 · `/personas` cards: unclamped description, ragged actions, "DO" initials**
- Page: `/personas` · state: rich · viewports: phone-sm, phone (the clamp at all)
- What: the 830-char description renders in full (a card ~850 px tall at 360). Edit | Make active / Set as default … Delete wraps unevenly, and at phone Delete lands alone on a third line. The avatar fallback takes the first two letters ("Doctor Ambrose" → "DO"). Aside: `persona-list-actions.tsx` nests a `<Button>` in a `<Link>`, which is invalid HTML.
- Capture: `.visual/crawl/rich/personas--phone-sm.png` · Source: visual review · Component: `src/app/(app)/personas/(index)/page.tsx:65, 108`, `(index)/persona-list-actions.tsx:70-106` · Status: open

**VT-046 · Lorebook editor: no heading and no way back**
- Page: `/lorebooks/<ref>` · state: rich · viewports: all
- What: the page opens straight into the "How does lore get into a chat?" disclosure, with no H1 and no "← Lore books", unlike every sibling page.
- Capture: `.visual/crawl/rich/lorebook-editor-visbkaazzzzz--desktop.png` · Source: visual review · Component: `src/app/(app)/lorebooks/[id]/page.tsx:20`, `[id]/editor.tsx:61-66` · Status: open

**VT-047 · Billing: raw locale timestamps, and day rows that don't look expandable**
- Pages: `/settings/billing`, `/settings/billing/payments` (rows read "9/5/2026, 12:00:00 AM · Top-up", with seconds, unlike the "Mon, Sep 14" used on the spending page); `/settings/billing/usage` (day rows are expand buttons with no chevron) · state: rich · viewports: all
- Capture: `.visual/crawl/rich/billing--desktop.png` · Source: visual review · Component: `settings/billing/billing-form.tsx:261`, `billing/payments/payments-table.tsx:60, 95`, `billing/usage/usage-history.tsx:184-197` · Status: open. Also check a bare `toLocaleString()` in a client component for a hydration timezone mismatch; the crawl pins `timezoneId: 'UTC'`, so it can't see one.

**VT-048 · Small copy and alignment nits (one bundle)**
- "Lore books" / "+ New lore book" on `/lorebooks` vs "Lorebooks" in the nav and "New lorebook" elsewhere (`lorebooks/(index)/page.tsx:46, 53`, D7 copy);
- character counters read "0 / 1,000,000" (persona description, Author's note);
- at phone-sm, clipped placeholders (lorebook "Optional — this book's entries jc", usage search "Search model, p") and a clipped native select ("Every few messages — recommende");
- `/images` at tablet: the Character filter is left, and Sort/Status wrap to their own right-aligned row (`src/app/images/(index)/my-images.tsx:245`, `ml-auto`).
- State: rich · Source: visual review · Status: open

**VT-049 · Profile "Reactions received" counts personas only, so it reads 0**
- Page: `/u/<handle>` · state: rich (and guest) · viewports: all
- What: the user's character has 2 reactions, their story 1 and their images 3, and the profile says "0". At phone-sm the lone "0" also wraps onto its own row. This is a documented deferral (`ponytail:` comment: chat-message and character reactions wait for the slice-6 counting infrastructure), so the fix is a feature (D7), not layout.
- Capture: `.visual/crawl/rich/profile--desktop.png` (stats row) · Source: visual review · Component: `src/app/(public)/u/[handle]/page.tsx:158-163, 185` · Status: open

**VT-050 · `/i/<id>` below `lg`: landscape art is cropped to about a third of its width**
- Pages: `image-landscape` (and `image-portrait`) · state: rich (and guest) · viewports: phone-sm, phone, tablet
- What: `object-cover object-top` edge to edge, so on a 360 × 800 screen about 31% of a 3:2 image's width is shown (45% on tablet), and tapping only lowers the sheet. The full-bleed look is deliberate per the source comment; the question is whether it should apply to landscape images.
- Capture: `.visual/crawl/rich/image-landscape--phone-sm.png` vs `…--desktop.png` · Source: visual review · Component: `src/app/(public)/i/[id]/page.tsx:328` · Status: open (confirm intent)

**VT-051 · Discover "Jump back in": the first card is flush to the screen edge on phones**
- Page: `/` · state: rich · viewports: phone-sm, phone
- What: the row is `-mx-4 px-4 snap-x` with `snap-start` items and no scroll padding, so snapping scrolls the gutter away. The card starts at x≈0, while the heading sits at 16 px.
- Capture: `.visual/crawl/rich/discover--phone-sm.png` · Source: visual review · Component: `src/components/discover/discover-resume-row.tsx:47` (`scroll-pl-4`) · Status: open

**VT-052 · Character hero: "+21" and "View all 24" against "Gallery 26"**
- Page: `/c/<id>/<slug>` · state: rich (and guest) · viewports: all
- What: the hero strip's count comes from the 24-item page, not the total, and the grid ends "Showing the 24 newest of 26." with no link to the other 2. The `+21` tile itself follows rule 18 (dashed, empty, last). This is the same root as VT-011.
- Capture: `.visual/crawl/tiles/rich/character--tablet--01.png`, `.visual/crawl/tiles/rich/character--phone-sm--05.png` · Source: visual review · Component: `src/components/community/character-hero-art.tsx:160-163`, `src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx:853-856` · Status: open

**VT-053 · Ranked image grids read top-to-bottom (CSS columns)**
- Pages: `/i` (all sorts), `/u/…?tab=images`, `/t/…` · state: rich (and guest) · viewports: all
- What: under Trending or Top, #1 and #2 stack in column 1, not side by side, and loading the next batch rebalances every column, so tiles the user already passed move. This is the known masonry trade-off; confirm it's accepted.
- Capture: `.visual/crawl/rich/gallery--desktop.png` · Source: visual review · Component: `src/components/community/image-masonry.tsx:98`, `profile-tabs.tsx:230`, `(public)/t/[tag]/page.tsx:203` · Status: open

**VT-054 · Story: the pinned Fork band takes about a quarter of a 360 px screen**
- Page: `/s/<id>/<slug>` · state: rich · viewport: phone-sm
- What: ~208 px (heading, 3 lines of copy, 2 full-width buttons). With the top bar and the tab bar, ~470 of 800 px is left for the transcript. Its offset matches the tab bar (not S1 for signed-in users).
- Capture: `.visual/crawl/tiles/rich/story--phone-sm--01.png` (y≈1370–1920) · Source: visual review · Component: `src/app/(public)/s/[id]/[[...slug]]/page.tsx:527-561` · Status: open

**VT-055 · AuthShell: the background glow ends in a hard edge above the footer**
- Page: `/eighteen-plus` (the shell is shared by the auth pages) · state: rich · viewports: all
- What: `<main>` is `min-h-dvh overflow-hidden`, and the site footer renders below it. The glow stops in a straight line, and the page scrolls 64–176 px for no reason.
- Capture: `.visual/crawl/rich/eighteen-plus--desktop.png` (y≈664–964, levels raised) · Source: visual review · Component: `src/components/auth/auth-ui.tsx:26` · Status: open

### Checked and clean (rich)

- **Signed-in sidebar** (laptop, desktop): the full nav with the balance, "YOUR LATEST" thumbs and account row, consistent across every full-shell page. The rail (chat rooms, studio, viewers) has the same icons, with the avatar at the bottom.
- **Mobile chrome:** the signed-in top bar (logo · bell · avatar) and the 5-tab bar, with the right tab active on every page. More is active on `/settings/*`.
- **S1, signed-in branch:** holds. The character page's sticky Start chat (`bottom-[68px]`, `sm:bottom-[84px]`), the persona page's Edit bar (`bottom-[68px]`) and the story band (`calc(68px + inset)`) all clear the tab bar. Only the four `64px` bars (VT-034) don't.
- **Maximum-length name** (`vischarabzzz`, 84 chars): it wraps cleanly in the editor title (4 lines), the persona editor heading and the lorebook attach list. It ellipsizes on `/characters` (all 5 widths) and on the studio character grid, and its 7 tags wrap. It never reaches a chat header, the cast Ready card, the usage log or any filter, because the fixture gives it no chat, no cast membership and no usage (S3).
- **Grids at tablet:** `/characters` 2 columns, `/images` 4, `/i` and `/u/…?tab=images` 3-column masonry, the studio grids 4 and 6. No dead gutters. The laptop band (1180) uses the sidebar layout everywhere, and nothing reflows wrongly.
- **Image strips (rule 18):** the chat portrait panel `[Make image] → thumbs → +25`, the studio session strip `thumbs → +23` (with a separate › scroll control) and canvas strip `… → +15`, the cast Ready card `thumbs → +24`, and the character hero `thumbs → +21`. Every `+N` is a dashed, empty terminator, and none is a thumb under a scrim. There were no pending tiles to order (PARKED/pending states are flow-spec work, 8).
- **Stacking:** the first-visit "Make an image of this scene" coachmark sits over the composer's top border and near the condensed notice, but covers no text or control. No capture opens a sheet or dialog, so the z-ladder remains a flow concern (8).
- **Pages with no finding:** `chats-drafts`, `chats-archived` (empty: nothing archived in the seed), `chats-import`, `chat-vischataczzz`, `favorites`, `favorites-images` (empty: no favourited image in the seed), `inbox` (read state), `characters-new`, `character-lore` (empty: no lore attached, S3), `ideas-new`, `idea-spark`, `personas-new`, the three `persona-editor-*`, `lorebooks`, `lorebooks-new`, `images`/`images-az`, `billing-usage-90d`, `stories`/`stories-week`, `tag`/`tag-images`, `persona`, `terms` (deliberately chrome-less, "← Back to Char"). Every empty state seen is a real empty state (right copy, no "couldn't load"), and the tab counts are consistent with real zeros.

---

## 2026-09-28 · empty — the signed-in groups for visual-empty

**Crawl:** `npm run test:visual:crawl -- --grep "empty " --no-deps`: 21
page-states × 5 viewports = **105 captures** (empty has no `/inbox`-last
constraint, so `--no-deps` is safe). The warm-up took 531 s, and 103 passed and 2 failed in
14.1 min. The two failures were the run's first captures, `chats` and
`chats-import` at phone-sm: `networkQuiet` timed out on the first-hit compile
of `/api/images` and `/api/billing/balance` (H-12). A re-run of those two
(`--grep "empty chats" --no-deps --project=phone-sm`) passed. All 105 fresh PNGs
are byte-identical to 5b's captures.

The machine checks flagged **9** empty captures:

- 5 `requests` (`/settings/account` 403 at every viewport: VT-030, open item 18);
- 4 `targets` (`characters-new@phone-sm` is the footer link, VT-033; `personas-new@tablet` and `settings@tablet` are the labelled-checkbox false positive, H-8; `billing@tablet` is the "Payments" link sitting under the fixed tab bar at scroll 0, H-11);
- 0 `overflow`, `console`, `overlay` or `navigation`.

Then a visual pass of all 21 page-states at all five viewports, split across three
parallel reviewers (chats/studio/favorites/inbox/images · characters/ideas/
personas/lorebooks · settings/billing). The session then re-checked every
degraded finding against its PNG and its source.

**The point of this group, empty states: every page holds.** No page shows a
blank body, an endless spinner or skeleton, or a "couldn't load" state. The
wallet's `$0.00` is a real loaded zero (the sidebar row renders no figure when
the balance can't load, `nav-wallet.tsx:50`, and billing shows "—"). The rule-7/13
faults found are **latent**: in source, not in any capture (VT-057, VT-058,
systemic **S7**). A capture can't show a failed load unless the harness forces
one, which is how VT-030 surfaced.

### Broken

None.

### Degraded

**VT-056 · `/inbox`: no tab is lit below `lg`**
- Page: `/inbox` (`inbox`) · state: empty (and rich) · viewports: phone-sm, phone, tablet
- Severity: **degraded**
- What: none of the five tabs (Discover · Chats · Characters · Studio · More) is active, and the top-bar bell has no active style or `aria-current`. This breaks the nav's own rule ("the bar never shows a state where no tab is current, which reads as 'you are nowhere'"). At laptop and desktop the sidebar's Notifications row lights correctly. The rich pass missed it (`.visual/crawl/rich/inbox--tablet.png` is the same).
- Capture: `.visual/crawl/empty/inbox--phone-sm.png`, `.visual/crawl/empty/inbox--tablet.png`
- Source: visual review
- Component: `src/components/app-nav.tsx:586-590` (`moreActive` lists only More-sheet items, and `/inbox` isn't one); the mobile bell at `:980-990` takes no active state
- Status: open

**VT-057 · Billing: a loading or failed ledger reads as "No transactions yet." (latent)**
- Page: `/settings/billing` (`billing`) · state: any · viewports: all
- Severity: **degraded** when triggered (fragility rules 7 and 13)
- What: `const ledger = ledgerData?.entries ?? []` makes both first paint and a fetch failure render the empty product state, and the query's `error` is never read. A failed balance fetch shows "—" forever, with no message and no retry. The sibling cards on the same page (`spend-overview.tsx`, `payments-table.tsx`) already have an error branch with Retry. It's not visible in any capture, because the empty user's ledger really is empty.
- Capture: none (`.visual/crawl/empty/billing--tablet.png` shows the true-zero render)
- Source: source review
- Component: `src/app/(app)/settings/billing/billing-form.tsx:61-71`, `:147`, `:254-255` (systemic **S7**)
- Status: open

**VT-058 · Usage log: a fetch error shows the error AND the empty state (latent)**
- Page: `/settings/usage` (`usage`) · state: any · viewports: all
- Severity: **degraded** when triggered (rule 13)
- What: on error the page renders "Failed to load usage." and then also the dashed "No usage recorded for these filters yet.", because `rows` falls back to `[]` and the empty branch checks only `!loading`. The tiles read "—". So "couldn't load" and "nothing here" show together.
- Capture: none (`.visual/crawl/empty/usage--desktop.png` shows the true-zero render)
- Source: source review
- Component: `src/components/usage/usage-table.tsx:363-366` with `:492-495` (systemic **S7**)
- Status: open

### Cosmetic

**VT-059 · `/studio` empty: one small, left-aligned tile and no explanation**
- Page: `/studio` · state: empty · viewports: all (worst at laptop and desktop)
- What: the page is the hero, the search, "MY CHARACTERS · 0" and a dashed "+ New character" tile, then about 75% empty viewport. Starters, Recent work and the community grid all hide. At tablet and up the lone tile is left-aligned (x≈24 / 198 / 328) under a centred hero. No copy says what the studio does or that it needs a character. The community grid hides below `COMMUNITY_SECTION_MIN` (4) generable characters, and a new instance can have fewer. Any explainer or CTA is copy (D7).
- Capture: `.visual/crawl/empty/studio--desktop.png`, `.visual/crawl/empty/studio--phone-sm.png`
- Source: visual review · Component: `src/components/studio/studio-home.tsx:45`, `:151-175` (**S3**; VT-017 also recurs here, worse: the tile is the only exit) · Status: open

**VT-060 · `/images` and `/lorebooks` empty states send a zero-character user to characters they don't have**
- Page: `/images`, `/lorebooks` · state: empty · viewports: all
- What: `/images` says "Open a character and use ✨ Image in the chat bar, or the studio." Its "Pick a character" CTA goes to `/characters`, which is itself empty, and "the studio" isn't a link. `/lorebooks` leads with "The easiest way to start is from a character — open one and attach lore there" (and the header repeats it), with no link. Its "+ Create a lore book" works. `/lorebooks` already loads `characters`, so it could branch. Copy (D7).
- Capture: `.visual/crawl/empty/images--phone.png`, `.visual/crawl/empty/lorebooks--phone-sm.png`
- Source: visual review · Component: `src/app/images/(index)/my-images.tsx:170-179`, `src/app/(app)/lorebooks/(index)/page.tsx:46-49`, `:58-61` (**S8**) · Status: open

**VT-061 · Empty-state copy nits: doubled or content-assuming lines**
- Page: `/chats`, `/settings/usage`, `/settings/billing/usage` · state: empty · viewports: all
- What: there are three.
  - `/chats`: the summary ("You haven't started a real conversation yet. Pick a character and say hello.") and the card below it ("No chats yet — pick a character to start one.") say the same thing, "real conversation" is odd for zero chats, and there's no pointer to Import.
  - `/settings/usage`: "No usage recorded for these filters yet." under the default, unfiltered view.
  - Billing usage: the description "Expand a day for the individual charges." sits above "No spending in this period."

  All are copy (D7).
- Capture: `.visual/crawl/empty/chats--laptop.png`, `.visual/crawl/empty/usage--phone-sm.png`, `.visual/crawl/empty/billing-usage--tablet.png`
- Source: visual review · Component: `src/app/chats/(index)/page.tsx:104-126`, `src/components/usage/usage-table.tsx:494`, `src/app/(app)/settings/billing/usage/page.tsx:26-27` (**S8**) · Status: open

**VT-062 · Connection: "Spendable balance: $0.00" with no way to add funds**
- Page: `/settings/connection` · state: empty · viewports: all
- What: under "Choose a model", the line sits above 17 priced managed models with no Add-funds link and no hint that a managed chat needs a balance. The Billing tab is the only route. Adding a link is copy/behaviour (D7).
- Capture: `.visual/crawl/tiles/empty/connection--phone-sm--02.png`, `.visual/crawl/empty/connection--desktop.png`
- Source: visual review · Component: `src/app/(app)/settings/connection/connection-form-sections.tsx:200-204` (**S8**) · Status: open

**VT-063 · Connection: the intro says "Bring your own key… paste your API key" above an active managed connection**
- Page: `/settings/connection` · state: empty (and rich) · viewports: all
- What: the header copy is unconditional, while two cards down the seeded managed "Char" connection says "no API key needed". A new user is told first that they need a key. Copy (D7).
- Capture: `.visual/crawl/tiles/empty/connection--phone--01.png`
- Source: visual review · Component: `src/app/(app)/settings/connection/page.tsx:35-38` · Status: open

**VT-064 · New persona: "Use as default persona" is unchecked, but a first persona becomes the default anyway**
- Page: `/personas/new` · state: empty · viewports: all
- What: `createPersona` always makes a user's first persona active and default (`src/lib/personas/personas.ts:181-188`), but the form opens unchecked, because `new/page.tsx` passes no `isDefault`. Unchecking the box does nothing. Pre-checking and locking it, or changing the copy, is behaviour or copy (D7).
- Capture: `.visual/crawl/empty/personas-new--laptop.png`
- Source: visual review + source · Component: `src/app/(app)/personas/new/page.tsx`, `src/app/(app)/personas/persona-form.tsx:59`, `:263-267` · Status: open

**VT-065 · `/personas` and `/lorebooks` headers drop their main button under the text at tablet and laptop**
- Page: `/personas`, `/lorebooks` · state: empty (and rich) · viewports: tablet, laptop
- What: each header is a hand-rolled `flex flex-wrap items-end justify-between`. At 744 and 1180 the description fills the row, so "+ New persona" / "+ New lore book" wraps below it, left-aligned, while `/characters` and `/ideas` (`ListPageHeader`) keep the action top-right at every width. Adopt `src/components/list-page-header.tsx`.
- Capture: `.visual/crawl/empty/personas--laptop.png` vs `.visual/crawl/empty/characters--laptop.png`; `.visual/crawl/empty/lorebooks--tablet.png`
- Source: visual review · Component: `src/app/(app)/personas/(index)/page.tsx:27-38`, `src/app/(app)/lorebooks/(index)/page.tsx:43-55` · Status: open

**VT-066 · New character: "every field, nothing generated" above seven Generate buttons**
- Page: `/characters/new` · state: empty (and rich) · viewports: all
- What: the subtitle means "nothing pre-filled" but reads as a contradiction next to Generate AI avatar, Enhance description, four "Generate …" chips and Generate entries. Copy (D7).
- Capture: `.visual/crawl/empty/characters-new--laptop.png`
- Source: visual review · Component: `src/app/(app)/characters/new/character-creator.tsx:303` · Status: open

**VT-067 · Usage tiles show "$0" where every other money figure shows "$0.00"**
- Page: `/settings/usage` · state: empty · viewports: all
- What: the EST. COST tile reads "$0"; the sidebar wallet, billing balance and connection page read "$0.00".
- Capture: `.visual/crawl/empty/usage--desktop.png`
- Source: visual review · Component: `src/components/usage/usage-table.tsx:71` (`if (n === 0) return "$0"`) · Status: open

**VT-068 · Every short full-shell page scrolls just to reveal the footer**
- Page: every short `AppShell` page (seen on `inbox`, `billing-payments`, `billing-usage`, `usage`, and most empty lists; rich's short pages too) · state: empty · viewports: all
- What: the shell is `flex min-h-screen`, and the footer renders after it, so the document is always one viewport plus the footer: 976 vs 800 at phone-sm, 1088 vs 932 at phone, 1269 vs 1133 at tablet, 884 vs 820 at laptop, 964 vs 900 at desktop. The result is a blank band, then a forced scroll. It's the same root as VT-055. Confirm the intent before changing it.
- Capture: `.visual/crawl/empty/billing-payments--desktop.png`, `.visual/crawl/empty/inbox--phone-sm.png` (report.json `height` 976)
- Source: visual review (page height) · Component: `src/components/app-nav.tsx:892`, footer placement `:1035-1039` (**S9**) · Status: open

**VT-069 · Small nits (one bundle)**
- Page: `/images`, `/favorites`, `/lorebooks*` · state: empty (and rich) · viewports: as noted
- What: there are three.
  - **`/images` gutter:** 16 px below `lg` against 23 px (phone-sm) and 31 px (tablet) on its siblings. It uses `px-4 max-w-[110rem]` where they use `container max-w-list` (`src/app/images/(index)/page.tsx:22`). Capture: `.visual/crawl/empty/images--tablet.png` vs `chats--tablet.png`.
  - **Favorites subtitle:** "Private to you" is 10 px mono at `text-muted-foreground/70`, which is hard to read (`src/app/(app)/favorites/page.tsx:52`).
  - **Naming drift (copy, D7):** "Lore books" / "+ New lore book" / "+ Create a lore book" on `/lorebooks`, against "Lorebooks" in the nav and "New lorebook" / "Create lorebook" on `/lorebooks/new`. Capture: `.visual/crawl/empty/lorebooks--desktop.png`, `.visual/crawl/empty/lorebooks-new--desktop.png`.
- Source: visual review · Status: open

### Recurs in empty (existing IDs)

- **VT-017** (S5): `/studio` has no chrome below `lg`, and here the "New character" tile is the only exit. `.visual/crawl/empty/studio--phone-sm.png`, `…--tablet.png`.
- **VT-020**: model names collapse at 360 ("0813~$4.00…", "De…", "Z…"). `.visual/crawl/tiles/empty/connection--phone-sm--02.png`, `--03.png`.
- **VT-021**: the seeded connection row reads "D. C. Active Rename Delete" (phone-sm), "DeepS… Char…" (phone). `.visual/crawl/tiles/empty/connection--phone-sm--01.png`.
- **VT-025** (S4): every settings page at phone-sm and phone. On `/settings/usage` at 360 the active tab isn't visible. `.visual/crawl/empty/usage--phone-sm.png`.
- **VT-027**: with zero rows, laptop and desktop still draw the header-only `min-w-[720px]` table, with "EST. COS" clipped, above a separate dashed empty box. `.visual/crawl/empty/usage--desktop.png`.
- **VT-030**: all five viewports ("Session is not fresh" plus a permanent "Loading sessions…"). `.visual/crawl/empty/settings-account--phone-sm.png`. It's now filed under S7 too.
- **VT-033**: the footer legal link (`characters-new@phone-sm`, the `targets` flag).
- **VT-035**: two settings checkboxes shrink at phone-sm. `.visual/crawl/tiles/empty/settings--phone-sm--02.png`.
- **VT-039** (S2): "+ Create a character" splits the H1 into "My / characters" at phone-sm. `.visual/crawl/empty/characters--phone-sm.png`.
- **VT-048**, at more viewports than it lists:
  - the persona "Lorebook (name or filename)" placeholder clips at phone-sm, tablet and laptop;
  - the usage search placeholder clips at **every** width ("Search model, pr" … "…provic");
  - the "0 / 1,000,000" counters and the clipped "Every few messages — recommende" select.

  `.visual/crawl/empty/personas-new--tablet.png`, `.visual/crawl/empty/usage--desktop.png`.

### Checked and clean (empty)

- **Sidebar** (laptop, desktop): full nav with "Wallet $0.00" in the low-balance amber (a real zero, and the row is the top-up path). There's no "YOUR LATEST" block and no hole where it would be. The right row is active on every page.
- **Mobile chrome:** the top bar (logo · bell · "EE") and the 5-tab bar. Chats is lit on `/chats`, Characters on `/characters*` and `/ideas*`, and More on import, favorites, images, personas, lorebooks and `/settings/*`. The one exception is `/inbox` (VT-056).
- **No first-visit coachmark or tip** appears on any empty page, even with empty localStorage (D8), and there's no stacking fault.
- **Empty states, page by page:**
  - `chats`: a dashed card and "Browse characters" → `/`, with no toolbar over nothing.
  - `chats-import`: content-independent.
  - `characters`: three working CTAs (create → `/ideas/new`, import, Discover), and no sort or count over nothing.
  - `ideas`: "No ideas yet. Type your first one." A real zero: a failed load renders "Couldn't load your ideas…" (`ideas-index.tsx:192-195`).
  - `ideas-new`: prices come from the server estimate, and the buttons are disabled until it arrives, so an unloaded price never shows as $0.00.
  - `favorites`: "Nothing saved yet" + "Browse Discover". A failure throws to the error boundary.
  - `inbox`: "You're all caught up".
  - `images`: "No images yet" only when loaded with nothing in flight, and an error shows "Couldn't load your images." + Retry.
  - `personas`, `lorebooks`: each has a create CTA.
  - `billing`: "$0.00 available", presets + Add funds, Redeem disabled while empty.
  - `billing-payments`: "No payments yet." + back link.
  - `usage`: 0 / 0 / $0 tiles, and no Character filter (the user has none).
  - `connection`: the seeded managed default, with Delete correctly disabled.
  - `settings`: a defaults-filled form, with Save reachable.
- **Forms** (`characters-new`, `personas-new`, `lorebooks-new`, `ideas-new`): each submit is in-flow and reachable at 360, with no S1 bar. There's no overflow anywhere in the group.
- **Not capturable here (flow specs, 8):** the $0 user's top-up notice after tapping a Generate or Spark button (a 402 → `creatorNotice`), and the Import page's **Chats** tab for a user with zero characters.
- **Aside (not visual, not filed):** `personas/new/page.tsx` and `lorebooks/new/page.tsx` don't call `requireUserId()` at the top, as security rule 3 asks. They're still gated by `(app)/layout.tsx` (`getSession` → `/login`), so there's no hole, but the convention is broken.
