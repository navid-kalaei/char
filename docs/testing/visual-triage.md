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
| guest | 2026-09-28 | 115 | 2 | 6 | 8 | 0 |
| rich | 2026-09-28 | 365 | 2 | 17 | 22 | 0 |
| empty | 2026-09-28 | 105 | 0 | 3 | 11 | 0 |
| admin | 2026-09-28 | 135 | 1 | 15 | 10 | 0 |
| real (6b) | 2026-09-29 | 80 (+30 scrolled) | 1 | 7 | 14 | 0 |
| flows (8) | 2026-09-29 | 467 (chat core 55, chat panels 63, studio 65, ideas/creator 70, images 91, community 58, lists 65) | 0 | 8 | 10 | 0 |
| **total** | | **1267** | **6** | **56** | **75** | **0** |

The severity columns count every finding ever filed; **open** subtracts the
fixed and won't-fix ones. Fix round 1 (session 7, 2026-09-28) fixed VT-001,
VT-002, VT-003, VT-016 and VT-096, plus VT-034 (cosmetic) for free. Fix round
2 (session 7, 2026-09-28) fixed VT-006, VT-025, VT-026, VT-071 (S4's rows) and
VT-030, and filed VT-118 (rich, broken, D12) while fixing VT-030. Fix round
3 (session 7, 2026-09-28) fixed S2's phone rows VT-004, VT-019, VT-020, VT-021
and VT-022. Fix round 4 (session 7, 2026-09-29) fixed S6 (VT-007, VT-029,
VT-032, VT-033) and VT-023, and answered H-21 (a harness defect: full-page
PNGs of touch viewports render with `pointer: fine`). Fix round 5 (session
7, 2026-09-29) fixed S7 in full (VT-057, VT-058, VT-084, VT-085) and VT-024.
Fix round 6 (session 7, 2026-09-29) fixed S5 (VT-017, VT-018), S2's admin
rows VT-075 and VT-078, and VT-076, plus VT-092 (cosmetic) for free.
Fix round 7 (session 7, 2026-09-29) fixed S11's two degraded rows (VT-097,
VT-098), VT-101 (S2), VT-031 and VT-056, applying S12's seed items 2 (in part)
and 4 so the fake-backed crawl reproduces the real-content ones.
Fix round 8 (session 7, 2026-09-29) fixed VT-102 and VT-103 (applying S12 item
3's desire and greeting fields to the ready cast member), VT-005, VT-027 and
VT-028, and filed VT-119 (guest, degraded: the Discover "Trending now" query
has failed on every run since 2026-06-24, and the shelf reads that as empty).
Every open row left needs an owner answer first (see "Owner questions after
round 8" below), except VT-099, which needs a scrolled-state capture.
The owner answered on 2026-09-29 (`visual-decisions.md` § 7). Fix round 9
(session 7, 2026-09-29) fixed VT-118, S10's tablet rows VT-072, VT-080 and
VT-082, and VT-073 (VT-074 with it, same root). It closed VT-070, VT-081 and
VT-083 as won't-fix (admin is desktop/tablet by design), and moved VT-099 to
session 8.
Fix round 10 (session 7, 2026-09-29) fixed the last four: VT-119 (with the
six Discover shelves' fail-soft made to report), VT-077, VT-079 and VT-100
(migration 0094, `user_prompt`), applying VT-100's seed change so the
fake-backed crawl reproduced it first.
Open now: **0 broken + 0 degraded = 0.** Cosmetic rows stay open (D9: optional);
VT-099 is session 8's.
Session 8's chat-core flow (2026-09-29) pinned VT-099. It was always open
(degraded), but it sat outside the open column while it waited for a capture;
it is counted now. The flow also filed VT-120 and VT-121 (degraded) and VT-122
(cosmetic). Open now: **0 broken + 3 degraded = 3** (VT-099, VT-120, VT-121).
The chat-panels flow filed VT-123 and VT-124 (degraded) and VT-125 (cosmetic);
the studio flow filed VT-126 and VT-127 (degraded) and VT-128 and VT-129
(cosmetic). The ideas/creator flow (2026-09-29) filed VT-130, VT-131 and VT-132,
all cosmetic. Open now: **0 broken + 7 degraded = 7** (VT-099, VT-120, VT-121,
VT-123, VT-124, VT-126, VT-127).
The chat-panels flow (session 8, 2026-09-29) filed VT-123 and VT-124
(degraded) and VT-125 (cosmetic). Open now: **0 broken + 5 degraded = 5**
(VT-099, VT-120, VT-121, VT-123, VT-124).
The studio flow (session 8, 2026-09-29) filed VT-126 and VT-127 (degraded)
and VT-128 and VT-129 (cosmetic). Open now: **0 broken + 7 degraded = 7**
(VT-099, VT-120, VT-121, VT-123, VT-124, VT-126, VT-127).
The images flow (session 8, 2026-09-29) filed VT-133 (degraded) and VT-134
(cosmetic). Open now: **0 broken + 8 degraded = 8** (VT-099, VT-120, VT-121,
VT-123, VT-124, VT-126, VT-127, VT-133).
The community flow (session 8, 2026-09-29) filed VT-135 (degraded) and VT-136
(cosmetic). Open now: **0 broken + 9 degraded = 9** (VT-099, VT-120, VT-121,
VT-123, VT-124, VT-126, VT-127, VT-133, VT-135).
The lists flow (session 8, 2026-09-29) filed VT-137 (cosmetic). The open count
is unchanged at 9.
The navigation & shells flow (session 8, 2026-09-29) filed nothing. The open
count is unchanged at 9.
The auth & onboarding flow (session 8, 2026-09-29) filed VT-138 (cosmetic). The
open count is unchanged at 9.
A follow-up on 2026-10-04 fixed VT-121, VT-123, VT-124 (S6) and VT-126. Open now:
**0 broken + 5 degraded = 5** (VT-099, VT-120, VT-127, VT-133, VT-135). The
touch-viewport baselines of the chat room and the sheet change with it and are
not regenerated yet (x86 only).
A second follow-up on 2026-10-04 fixed the last five: VT-099, VT-120, VT-127,
VT-133 and VT-135. Open now: **0 broken + 0 degraded = 0.** The flows gained a
`no-avatar` chat-core state (VT-120), and `topup-card`, `viewer-react` and
`comment-error` now assert their fix. Baselines that change with it
(chat-core, studio, images, community, plus Discover cards only where art
fails) are not regenerated yet (x86 only).

The real-content row counts VT-096…VT-117. Two of them (VT-096, VT-117) are
fake-visible and were found in this pass, not real-content only. The real row's
captures are not part of the crawl and are never baselines.

## Owner questions after round 8 — ANSWERED 2026-09-29

The answers are in `visual-decisions.md` § 7: (1) admin is desktop/tablet only,
so the phone rows close as won't-fix and the tablet halves are owed; (2) VT-118
lists sessions through our own `withUser` route, with `freshAge` unchanged; (3)
VT-100 shows the user's own words, never the composed prompt; (4) VT-073, VT-074,
VT-077, VT-079 and VT-119 are approved as bug fixes; (5) the cap is raised to 12
rounds, and VT-099 moves to session 8. The original questions follow.

Round 8 was the last of D9's eight. Of the 14 open rows, 13 wait on one of
these answers (D7/D12), so they are raised together, once:

1. **S10 scope: is admin supported below `lg`?** Decides VT-070 (broken),
   VT-072, VT-080, VT-081, VT-082, VT-083. "No" closes the phone rows as
   won't-fix and still owes VT-072's tablet overlap. "Yes" makes them all
   layout fixes, using admin's own card-below-`lg` lists.
2. **VT-118 (broken): "Active sessions" 403s for anyone signed in > 24 h.** An
   auth-posture choice (D12): raise Better Auth's `session.freshAge`, list
   sessions through our own `withUser` route, or ask for re-authentication.
3. **VT-100: the private viewer's "made with" shows the machine-composed
   provider prompt, and "Reuse this prompt" pastes it into Studio.** May the
   viewer show it, or should it show the user's own words? (D12: prompt
   contract.)
4. **Admin bug fixes that change what an admin sees (D7):** VT-073 (the studio
   free campaign's false "bug or tamper" alarm: use `parseCampaignConfig`'s
   exhaustive switch), VT-074 (label a code-less redemption by campaign kind,
   not "Top-up bonus"), VT-077 (the usage User column's email lookup keys on
   the ref, so it prints raw ids), VT-079 (zero-fill the analytics daily series
   so idle days show), and VT-119 (the "Trending now" shelf has never
   rendered since 2026-06-24: fix the query's parameter types, and make a
   failed query surface instead of reading as "nothing trending"). Approve all
   five as bug fixes?
5. **D9's round cap.** Another round is needed for whatever the answers above
   unlock, plus VT-099 (a scrolled-state capture, owed by flow 8 or a probe).
   Raise the cap, or move the rest to session 8?

## Suspected systemic causes

Fix these at the root; each names the findings it explains.

- **S1 · The mobile tab bar's height is a hand-typed literal at every consumer.**
  **FIXED in round 1 (session 7):** one `--tab-bar-clearance` in `globals.css`
  (`68px + inset`), every fixed/sticky mobile bar docks on
  `bottom-(--tab-bar-clearance)` regardless of `signedIn`, and
  `tab-bar-clearance.test.ts` fails on a hand-typed 60–89 px bottom offset
  anywhere in `src/` (AppFooter's pinned padding excepted).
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
  **Round 3 (session 7) fixed the five guest/rich phone rows: VT-004, VT-019,
  VT-020, VT-021, VT-022.** The shared move: let the trailing group WRAP
  (`flex-wrap`, never `shrink-0` on a wrapping group) and give the grid a real
  `grid-cols-1` track. Round 4 fixed VT-023; round 5 fixed VT-024. Still open in S2:
  VT-099, VT-101 (and VT-039, cosmetic).
  **9 findings: VT-004 (guest); VT-016, VT-019, VT-020, VT-021, VT-022, VT-023,
  VT-024 (rich, broken/degraded); VT-039 (cosmetic).** Round 7 fixed VT-101 (the shared `SignedAmount` is nowrap/`shrink-0`). Round 6 fixed the admin
  rows VT-075 and VT-078 (`min-w-0` on the shared `Card`) and VT-092 with them. Empty adds no new instance,
but VT-020, VT-021 and VT-039 recur there identically. **Admin adds 3:
  VT-075 (degraded), VT-078 (degraded), VT-092 (cosmetic).** One idiom with three
  spellings:
  - a grid or flex item with no `min-w-0`, so a `truncate` line sets the track's min-content (VT-004);
  - a `shrink-0` sibling (a price, a chip pair, an action row, a CTA) that never gives up width, so the `truncate` text beside it collapses to a letter (VT-020, VT-021, VT-022, VT-039), or the row itself runs past the viewport or gets clipped (VT-019, VT-024);
  - an `auto` grid track sized by wrapping hint text (VT-016), or a `min-w-0` button with no `max-w-full`, so `truncate` never engages (VT-023).
  - **admin:**
    - a no-wrap flex row with an unbreakable token pushes its `ml-auto` actions off the card (VT-075, VT-092);
    - an implicit `auto` grid track (`grid gap-4 lg:grid-cols-2`, no base column template) takes a table's min-content, because the grid item (`Card`) has no `min-w-0` (VT-078). `Card` in `components/charts/charts.tsx` is shared, so `min-w-0` there fixes every Card grid at once.

  - **real content (6b) adds 4:** VT-099 (degraded; the `shrink-0` "+ persona" pill starves the collapsed chat header's name), VT-101 (degraded; a `SignedAmount` with no `whitespace-nowrap` wraps its minus sign), VT-106 and VT-111 (cosmetic). Real two-word ledger labels and long derived titles are what trigger them. The fake's one-word strings never wrap.

  Except VT-075 (which also overflows at tablet), every one shows only at phone-sm or phone, and every one is a hand-rolled "text + trailing things" row. The fixes are local (wrap the trailing part below `sm`, `min-w-0`/`max-w-full`, cap the auto track), but the reliable check is the fixture: put the 84-char name (S3) and a realistic price, chip and action set into each such row. The next groups should grep for `shrink-0` siblings of `truncate` rather than wait for a capture.
- **S3 · Fixture shape, not product: a one-card public catalog and a stress case that never travels.**
  **Findings it hides or causes: VT-005 (guest); VT-041, VT-043 (rich, fixture-triggered); VT-059 (empty: the
studio's community grid hides below 4 generable public characters, and the fixture has 1).** Round 8
fixed VT-005 in the product (the spotlight's art has a 3:4 floor); the catalog is still one card, so a grid
with neighbours is never captured. Open items:
  - **Thin public catalog.** The Discover baselines show one card at every viewport, so they can't catch grid regressions (VT-005 is only reachable that way; open item 12 is the same gap for "Trending now"). Publishing ≥ 7 fixture characters would make `/`, `/t/…` and `/u/…` representative.
  - **The maximum-length stress case doesn't travel.** The 84-char `LONG_NAME` character is private, so no guest page shows it, and in rich it appears only on `/characters`, its own editor, the studio grid and the lorebook attach list. It has no chat (so no chat header or `/chats` row), no cast membership (so no Ready card), no usage rows and no favourite.
  - **Other rich gaps:**
    - ~~no lore attached to any character~~. **Corrected by 6b:** the seed DOES attach "The Ninth Astral Archive" to `vischaraazzz`. "No books attached yet" on `character-lore` and the editors is a product bug, **VT-096** (broken), not a fixture gap. The cast members still have no lore (VT-111);
    - empty personality and scenario on the cast members;
    - null look lines (VT-041);
    - the fixture model `visual-fixture-model` isn't in the image roster (VT-043) and has an 8.2k window (VT-037's likely trigger);
    - no archived chat and no favourited image (those two tabs only ever show their empty states in rich);
    - no pending image tile anywhere (rule 18's "pending" seat is never exercised).

  - **Admin gaps (VT-086 is fixture-triggered):**
    - wallet debits with no `meta.model`/`meta.characterId` (so billing's Top models and Top characters read "No inference yet.");
    - no audit entries and no resolved item (so the audit row with its fixed `w-[92px]` column, `moderation/ui.tsx:252`, and a resolved row are never captured);
    - no `redemption_code` campaign (so the codes panel, `codes-panel.tsx:226`, is never captured);
    - one prompt version and no task or flow runs (so version compare, recent runs and flow diffs are never captured);
    - two usage rows whose order doesn't change under `?sort=cost` (so `admin-analytics-models-cost` can't prove sorting, H-15).

  All are seed changes for a fix round (D7 allows seed and fixture fixes).
- **S4 · A sideways-scrolling tab or pill row with its scrollbar hidden and no affordance.**
  **Rows FIXED in round 2 (session 7):** one `ScrollRow` primitive
  (`src/components/ui/scroll-row.tsx`) — edge fade on the side that still hides
  items (the `edge-fade-*` utilities, now floored at 20% so a cut item peeks),
  the active item (`aria-current`/`aria-selected`) scrolled into view
  horizontally only, `*:shrink-0` so no tab wraps inside itself, and an
  `underline` rule drawn inside the clip (the old `border-b` + `-mb-px` left 1 px
  of vertical overflow: a 1 px-scrollable strip, a clipped active underline and
  grayscale text antialiasing below it). VT-006,
  VT-025, VT-026, VT-071 fixed. **The table form (VT-081–083) is still open** and
  waits on S10's "admin below `lg`?" answer. Any new tab/pill row that can be
  wider than 360 px uses `ScrollRow`, never a bare `overflow-x-auto`.
  **7 findings: VT-006 (guest), VT-025, VT-026 (rich); VT-025 recurs in empty;
  admin adds VT-081, VT-082, VT-083 (tables) and VT-071 (the admin tab nav,
  which doesn't scroll at all but should be this primitive).** Admin shows the
  table form of the same fault: a wide table in an `overflow-x-auto` box with
  no edge fade, where most columns are simply absent at 360 (the billing users
  table, promo redemptions, the prompts index, and VT-027's usage table at
  laptop). For tables, the codebase's own better answer is a card list below
  `lg`, which `/admin/promo`, `/admin/users` and the analytics lists already use.
  There are three hand-rolled
  `overflow-x-auto` rows: `/i` sort pills (`(public)/i/page.tsx:139`), the
  settings tabs (`settings-tabs.tsx:23`) and the profile tabs (`profile-tabs.tsx:110`).
  None has an edge fade, and none scrolls the active item into view, so at 360 px
  a tab (sometimes the active one) is simply absent. Fix it once: one scroll-row
  primitive with an edge fade and `scrollIntoView({ inline: "nearest" })` for
  the active item, or wrap below `sm`.
- **S5 · `RailShell` below `lg` gives the page nothing: no chrome and no bounded height.**
  **FIXED in round 6 (session 7):** both halves. The studio home is not a rail
  page any more: gates stay once in `studio/layout.tsx`, and the shells split
  the `/chats` way (`(index)/layout.tsx` = `AppShell`, `[characterRef]/layout.tsx`
  = `RailShell`), so `/studio` gets the header, the tab bar and the footer.
  RailShell's body wrapper is `min-h-0 flex-1`, so every rail page's `h-full`
  is bounded by the `h-dvh` row, and the studio session scrolls its thread,
  not the document. The chat room, both image viewers and the lightbox render
  unchanged.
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
  **FIXED in round 4 (session 7):** all four findings. The reveal hides only on
  `lg:pointer-fine:` (the only `lg:opacity-0` reveal in `src/`), and each caption
  trigger gets a 24 px box on touch (`pointer-coarse:min-h-6`, `py-1`, `h-6`).
  Caveat: a full-page PNG of a page taller than the viewport renders with
  `pointer: fine` (H-21), so these are verified by the `targets` check and a
  computed-style probe, not by the PNG.
  **4 findings: VT-007 (guest), VT-029, VT-032, VT-033 (rich).** The laptop viewport
  (1180, `hasTouch`) is what exposes the first half: `lg:opacity-0 lg:group-hover:…`
  (VT-029) hides an action from every touch device ≥ 1024 px. The second half is
  text buttons in art headers, sheets and footers with no touch height (VT-007,
  VT-032, VT-033). The codebase already has the idiom: Tailwind's
  `pointer-coarse:` variant (used across `ideas/*`, `favorites`). Use
  `pointer-fine:` for hover-reveal and `pointer-coarse:min-h-11` (or a padded
  hit area) for caption-sized triggers.

- **S7 · A failed load collapses into the empty state: `data?.x ?? []` with the query's `error` never read.**
  **FIXED in round 5 (session 7):** all four open findings (VT-030 was round
  2). Each renders error → loading → empty, pinned by `billing-form.test.tsx`
  and `usage-table.test.tsx`; the admin loaders pass `null` (VT-084) or throw
  (VT-085). The grep's other hits (`useApiQuery` with no `error`) were checked
  and left: each is ambient or has a fallback, not an empty-state branch — the
  nav image dot and wallet chip, the top-up sheet's saved cards (a new card
  still works), studio sessions (fall back to the server's list), balance
  reads that only gate a button, and the admin health badge.
  **5 findings: VT-030 (rich, empty); VT-057, VT-058 (empty, latent); VT-084,
  VT-085 (admin, latent).** Fragility rules 7 and 13 are the invariant; these
  break it in the same way:
  - the client keeps `data ?? []` (or `?? null`) and branches only on `loading`, so first paint and a failure both render the product's "nothing here" copy (VT-057's "No transactions yet.") or both copies at once (VT-058: "Failed to load usage." above "No usage recorded…");
  - or it shows the error and never leaves its loading branch (VT-030: an error plus "Loading sessions…" forever);
  - the server-side spelling (admin): a loader returns `null` or catches and returns empty buckets, and the page renders that as a real zero or an empty select (VT-084: `catalog?.catalog ?? []`; VT-085: `catch { return bucketDurations([]) }`). The rest of admin analytics throws to `analytics/error.tsx`, which is the right shape.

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
  **2 findings: VT-055 (rich, AuthShell), VT-068 (empty, AppShell); VT-068
  recurs on 17 of 27 admin page-states.** Both shells
  fill exactly one viewport, and the footer is a sibling after them, so every
  short page is one viewport plus the footer: a blank band and a forced scroll
  (+64 px at desktop, +176 px at phone-sm). Fix it once: make the shell a
  `min-h-dvh flex-col` that CONTAINS the footer (`mt-auto`), or subtract the
  footer from the page's minimum height.
- **S10 · Admin was built desktop-only, and nothing below `lg` was designed.**
  **10 findings: VT-070 (broken), VT-071, VT-072, VT-075, VT-078, VT-080,
  VT-081, VT-082, VT-083 (degraded), VT-092 (cosmetic).** Two source comments
  make it policy (`moderation/page.tsx:46` "Desktop-only by design (an internal
  tool): the row grid does not reflow"; `moderation/[kind]/[id]/page.tsx:59`).
  The rest of admin simply never got a small-screen pass:
  - the section nav is a 728 px no-wrap row mounted once in `admin/layout.tsx`, so one edit clears 54 flagged captures (VT-071);
  - fixed-track grids inside `overflow-hidden` cards (VT-070, VT-072);
  - no-wrap flex rows (VT-075, VT-092);
  - tables with no card fallback (VT-081–083), or a card fallback that dropped a control (VT-080).

  The first decision belongs to the owner: **is admin supported below `lg`?**
  - **If no:** the phone findings close "won't fix — desktop-only by design", and a fix round still owes the tablet ones (VT-072's overlap and VT-075's off-screen Edit are wrong at 744, which is a real iPad in portrait) plus VT-071, because a sideways-scrolling body is wrong at any width.
  - **If yes:** the fixes are layout only (D7-allowed), and the idioms already exist in admin itself: the card-below-`lg` lists on `/admin/users`, `/admin/promo` and analytics.

  This is a scope question under D12, so a fix round asks it once, not per finding.
  **Answered 2026-09-29: desktop and tablet only.** Round 9 closed the phone-only
  rows (VT-070, VT-081, VT-083) as won't-fix and fixed the tablet halves of
  VT-072, VT-080 and VT-082. The source comments now say "desktop and tablet".

- **S11 · Model text is not the fake's clean prose: speech, emphasis and markdown break on real replies.**
  **Round 7 (session 7) fixed the two degraded rows, VT-097 and VT-098,** and
  seeded their shapes (the Halloran chat, `vischatabzzz`: an untitled chat
  opened by a long `*action*`, and a last reply with speech across a paragraph
  break and a curly quote closed straight). The cosmetic VT-104, VT-105 and
  VT-117 are still open, and the seed doesn't carry their shapes yet (bold and
  italic inside speech, a `* ` paragraph).
  **5 findings (6b): VT-097, VT-098 (degraded); VT-104, VT-105, VT-117
  (cosmetic).** Real models write speech across paragraph breaks, mix curly and
  straight quotes, put `**names**` and `*stress*` inside speech, leave a
  narration `*` unclosed at the start of a paragraph, and open a chat with an
  `*action*`. The renderer assumes one-line matched quotes (`QUOTE_REGEX`,
  `message-content.tsx:37-42`), styles emphasis without regard to the
  surrounding speech (`:113-137`), and lets `* ` become a list. The title path
  stores the raw first message (`deriveTitle`), and the build sheet prints
  markdown as text. The fake reply is one clean sentence, so none of this can
  appear today. **The fix for the crawl is one seed:** a fixture character message
  that carries all five shapes (a multi-paragraph quote, a curly/straight
  mismatch, bold and italic inside speech, a `* ` paragraph), plus a chat whose
  title is derived from an `*action*` first turn. Then the renderer fixes
  (layout/CSS and parsing: D7-allowed) are provable by diff.
- **S12 · The fake payloads are too short, too uniform and too flat to exercise the layout.**
  **Findings it hides (6b): VT-099–VT-103, VT-106–VT-116, and the VT-019,
  VT-022, VT-031, VT-032, VT-050 recurrences.** Flat-colour images hide every
  `object-cover` crop (VT-050, VT-109). One-word ledger labels never wrap
  (VT-101). Two-word suggestion chips never wrap (VT-110). Empty personality,
  scenario, desire and lore fields never exercise their boxes (VT-102, VT-111,
  VT-112). A one-line greeting never needs its clamp (VT-103). The seed
  catalogue, in the order that clears the most:
  1. **Crop-revealing fake images:** an inset frame plus a "face" disc, drawn by `fakeImagePng` and the seed's `imageBytes` (VT-109, VT-050, every thumb).
  2. **One "real-shaped" character message:** ~1,800 words with S11's shapes, plus a scene-setting last turn (VT-107) and a `chat_scene_state` row (VT-032, VT-106).
  3. **Realistic card fields on `vischaraazzz` and `viscastaazzz`:** personality ~870 chars, scenario ~970, first message ~1,600 chars with 2 alternate greetings, desire lists, 6 lore entries on the cast member, an 18-char hyphenated tag, and a ~280-char look (VT-102, VT-103, VT-111–VT-114, VT-019).
  4. **Ledger rows with real labels and sub-cent amounts** (VT-101, VT-115).
  5. **Studio:** realistic chips, including one at the 160-char maximum, and a portrait as the newest library image (VT-108, VT-110). A composed booru prompt on studio-born images (VT-100).
  6. **A zero-persona chat owner** (VT-099), and a second idea built as-written with no suggestions (VT-116).

  **Applied in round 7:** item 4 (three real-labelled, sub-cent debits; the
  `visual-fixture-chat-0` debit gave up the same 136,900 µ, so the balance
  every sidebar shows is unchanged) and item 2's S11 shapes in a short reply
  (not the ~1,800-word message, and no scene state). Adding either needs
  `seed:visual -- --reset`; the seed refuses a database without them.

  **Applied in round 8:** item 3 in part, on the ready cast member Marisol
  (`vischaraezzz` / `viscastaazzz`) only: a 1,373-char first message in
  alternating `*action*` / `"dialogue"` paragraphs, 2 alternate greetings (235
  and 677 chars) and 3 × 3 desire phrases (VT-102, VT-103). Not the hero
  (`vischaraazzz`): it is published, so desire on it would change every guest
  `/c` capture. Personality, scenario, the 6 lore entries, the hyphenated tag
  and the ~280-char look are still to do (VT-111–VT-114, VT-019). Needs
  `seed:visual -- --reset`; `seedState()` reports a database without the
  desire block as stale.

  All of these are seed or fake-seam changes (D7-allowed). Items 1–3 alone make 12 of 6b's 22 findings reproducible without a provider (VT-096 and VT-117 need no seed; the fake already shows them).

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
- **H-14 · The seed's publish-screen usage rows keep the first seed's real time.**
  `converge()` keeps `usage_event` rows with `kind = 'screen'`
  (`seed-visual-fixtures.ts:1719`), and the first seed wrote them at its real
  run time (here "Sep 28, 02:47 AM"). That's 13 days after the pinned display
  clock (2026-09-15), so:
  - `/admin/usage` lists three rows from the display clock's future first;
  - the analytics "30 days" window runs 08-16 → 09-28 (44 days), because the ranges have no upper bound;
  - on a **fresh** `char_visual` (9b's CI) every admin usage and analytics capture will show a different date and window than the committed baseline.

  It's stable on one database (all 135 admin PNGs were byte-identical run to run), which is why no crawl pair caught it. The fix is to pin these rows' `created_at` in the seed's timestamp sweep, like the rest of the fixture.
- **H-15 · Weak admin variants.** `admin-analytics-models-cost` is byte-identical to `admin-analytics-models` at phone-sm, phone and tablet (VT-080), and at `lg+` only the header arrow moves, because the fixture's two rows keep the same order under both sorts. `admin-moderation-audit-30d` differs from `-audit` only in the active chip (both are empty). Point each at a state the others don't cover, or add fixture rows that reorder (**S3**).
- **H-16 · The users list and the user page disagree, because the seed bypasses the counters.** `/admin/users` shows Vivian with 1 chat and 1 message (`users/page.tsx:64-65` reads the denormalised `chatCount`/`messageCount`), while her detail page lists 3 chats with 5, 1 and 11 messages. That's a seed defect, not product: real writes maintain the counters. Recompute them in `converge()`.
- **H-17 · Check (a) can't see overflow clipped by an `overflow-hidden` card.** VT-070 and VT-072 clip whole columns inside `overflow-hidden rounded-xl border` cards, and check (a) correctly doesn't count them as page overflow. Admin's overflow rows flagged only the tab nav there. A (g) "content clipped by an `overflow: hidden` ancestor by more than N px" check would have caught both. It's the same blind-spot family as H-2.
- **H-18 · `VISUAL_CAPTURE_DIR` redirects `capture()`.** `tests/visual/paths.ts` honours it, so a non-crawl run (6b's real pass) writes its PNGs, tiles and `report.json` somewhere other than `.visual/crawl/`, and can't disturb the crawl's report or its `crawl-prev` rotation. Unset, nothing changes.
- **H-19 · The chat room captures at viewport height, so a long transcript is mostly invisible.** The transcript is an inner scroller, so a full-page PNG shows only the last screen. VT-098, VT-104 and VT-105 were found only in scrolled viewport shots (6b's scratch spec scrolled to a text anchor and shot the viewport). Flow spec 8 should add pinned scrolled states for the long-reply fixture (top, a mid anchor, end), or the S12 seed shapes will render off-screen.
- **H-20 · `POST /api/images` has no orientation.** Its schema is `modelId`, `subject`, `prompt`, so a standalone generation is always the catalog's native portrait. Landscape (1216×832, and 1824×1248 on `lustify-v8`, which stores at 1.5× the size) comes only from a studio turn, where the LLM picks it. A flow wanting a landscape standalone image has to seed one.
- **H-21 · Hover-reveal controls paint nothing on touch viewports (needs a probe).** The cast sheet's section ✎/↻ and the lore row's ✎/✕ are absent at phone-sm, phone and laptop, in both the real and the fake captures, although the compiled CSS has `@media (pointer: coarse){.pointer-coarse\:opacity-100{opacity:1}}` and the span holds its width. Either Chromium's emulated `hasTouch` doesn't match `pointer: coarse` in these contexts (a harness fact that would hide every S6 fix), or the reveal is broken. Check the computed opacity of `li.group\/row > span` at phone-sm before filing.
  **Answered in fix round 4 (session 7): a harness defect, not a product bug.**
  Chromium's beyond-viewport capture (Playwright `fullPage: true`, and raw CDP
  `Page.captureScreenshot` with `captureBeyondViewport`) drops touch emulation:
  on a page taller than the viewport, `(pointer: coarse)` and `(hover: none)`
  turn false for the screenshot and stay false after it, on phone (`isMobile`)
  and tablet/laptop alike (probed on Playwright 1.63). So every tall touch-viewport
  PNG paints the MOUSE layout: `pointer-coarse:` sizes and reveals are absent,
  and `pointer-fine:`/`lg:` hover-hides apply. Pages that fit the viewport (chat
  rooms, studio sessions) are unaffected, and the machine checks run before the
  screenshot, so `targets` is right. Not fixable by `Emulation.setEmulatedMedia`
  (the override doesn't hold) or by re-enabling touch afterwards. What keeps
  touch: `page.setViewportSize({ height: scrollHeight })` + a viewport screenshot,
  but that changes `vh`/`dvh` layout and where `fixed` chrome paints (H-2), so
  it's a contract change for the baseline session (9a), not a fix round.
  Until then, verify any `pointer-*` fix by the `targets` row or a computed-style probe.

---

- **H-22 · A `targets` hit on a target scrolled out of view (fixed, round 7).** A chat room's sender-name button sitting just above the transcript's top edge (hidden under the art header) was flagged: its 24×24 box touched the header's controls. It moved with the scroll position (it was on `chat-latest@phone-sm` before VT-031's pin fix, and on `chat-vischatabzzz@phone-sm/phone` after the Halloran reply got longer). `checks.ts` now skips a target whose centre lies outside a clipping ancestor's box.
- **H-23 · A `seed:visual -- --reset` re-rolls every public id and re-stamps the publish-screen usage rows.** `/c`, `/s`, `/p` and `/i` ids come from `newPublicId()`, so after a reset the story page's share URL (`char.chat/s/<id>/…`) and the moderation item's `item #<id>` render differently; a plain re-run keeps them. The three `kind='screen'` usage rows used to keep the seed's wall-clock time (on `/admin/usage`, and as the last point of the `/admin/analytics` axis); round 7 pins them at −1d in `spreadRecent`. **9a must baseline after its final reset**, or mask/pin the public ids.
- **H-24 · A filtered run left stale tiles when a page got shorter (fixed, round 8).** `capture()` overwrote `tiles/<state>/<name>--<viewport>--NN.png` but never removed old ones, so after VT-103 cut `cast-member-viscastaazzz@phone-sm` from 7,282 to 5,360 device px, a filtered run kept the unclamped `--02`…`--04` beside the new full-page PNG. A full crawl was unaffected (it rotates `crawl/`). `capture()` now deletes the row's `<name>--<viewport>--*` tiles before writing.
- **H-25 · The dev Postgres restarts under crawl load (environment, not fixed).** `char-postgres` runs Postgres 18 as PID 1 with no init, plus a `pg_isready` healthcheck every 5 s with a 3 s timeout. When a `docker exec`'d process (the healthcheck, or any `docker exec … psql` that fails) exits non-zero, Postgres reaps it as an "untracked child process exited with exit code 2", treats that as a crashed backend, and restarts every connection. It happened 9 times in round 8, mostly during a crawl warm-up, and killed four filtered runs (`warm-up … /admin/analytics/characters → 500` or a 180 s timeout). A retry passed each time. Two notes: never `docker exec char-postgres psql` with a wrong role (that alone restarted it once in round 8), and `init: true` on the compose service would stop the reaping. D11 keeps the container off-limits to this program, so this is for the owner.
- **H-26 · Three ledger rows tied at the anchor reshuffled on every `--reset` (fixed, round 8).** The top-up, the studio grant and one chat debit all sat at `2026-09-05 00:00`, listed `created_at DESC, id DESC` with random ids. The round-8 reset swapped them on `/settings/billing` and `/admin/users/<ref>/billing`. `spreadTies()` now places them a minute apart (credits first, then by `source`), so a reset no longer moves them.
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
- Status: fixed — the bar docks on the ONE `--tab-bar-clearance` (globals.css), for guests too; round 1 (S1)

**VT-002 · Persona page: guests can't reach "Use this persona" on a phone**
- Page: `/p/<id>/<slug>` (`persona`) · state: guest · viewports: phone-sm, phone
- Severity: **broken**
- What: the same shape as VT-001. The mobile `StickyBar` holds the page's one action and docks at `bottom-0 z-30` for guests, under the tab bar. At tablet the in-flow "Use this persona" button shows.
- Capture: `.visual/crawl/guest/persona--phone-sm.png`, `.visual/crawl/guest/persona--phone.png` (vs `persona--tablet.png`)
- Source: visual review
- Component: `src/components/community/use-persona.tsx:198-211` (systemic **S1**)
- Status: fixed — `StickyBar` docks on `--tab-bar-clearance` for every viewer; round 1 (S1)

### Degraded

**VT-003 · Story page: the pinned Fork band is half under the tab bar for guests**
- Page: `/s/<id>/<slug>` (`story`) · state: guest · viewports: phone-sm, phone
- Severity: **degraded**
- What: the "Want to see where it goes?" band is `sticky` with `bottom: env(safe-area-inset-bottom)` for guests, so its lower 68 px, including "Start your own chat", sits under the tab bar while it's pinned. "Fork & continue" stays visible, and the second button is reachable only where the band releases into flow.
- Capture: `.visual/crawl/tiles/guest/story--phone-sm--01.png`, `.visual/crawl/tiles/guest/story--phone--01.png` (Fork & continue's lower edge is already under the tab bar)
- Source: visual review
- Component: `src/app/(public)/s/[id]/[[...slug]]/page.tsx:527-533` (systemic **S1**)
- Status: fixed — the band pins at `max-sm:bottom-(--tab-bar-clearance)` for every viewer; round 1 (S1)

**VT-004 · Character page: a Message-highlights card overflows the viewport by 21 px**
- Page: `/c/<id>/<slug>` (`character`, `character-comments-new`) · state: guest · viewport: phone-sm
- Severity: **degraded**
- What: `scrollWidth 381 > 360`, so the body scrolls horizontally. The highlight card (`section#highlights > ul.grid > li`) is wider than its column: its "from <chat title>" `truncate` line and its action row (reaction pill · Read in context · Branch from here) set the grid item's min-content width, and the item has no `min-w-0`.
- Capture: `.visual/crawl/tiles/guest/character--phone-sm--05.png` (the card's right edge and "Branch from here" run past the page gutter)
- Source: `overflow` (offender `section#highlights > ul.grid.gap-3 > li.flex.flex-col`, right 381)
- Component: `src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx:946-990` (systemic **S2**)
- Status: fixed — the highlights grid is `grid-cols-1` (= `minmax(0,1fr)`), so the truncated "from <title>" line no longer sets the implicit `auto` track's minimum; round 3 (S2)

**VT-005 · Discover: the spotlight card loses its art when it's alone**
- Page: `/` (`discover`, `discover-sort`) · state: guest · viewports: all five
- Severity: **degraded**
- What: the spotlight card's art is `flex-1` inside an `h-full` card in a `col-span-2 row-span-2` cell. The grid's auto rows are sized only by the ordinary 3:4 cards beside it, so with no neighbours the rows are content-height and the art collapses to 0 px. The card renders as a text-only box with no portrait. Production has a full catalog, so this shows only on a near-empty or new instance, but that's exactly a first deploy.
- Capture: `.visual/crawl/guest/discover--phone-sm.png`, `.visual/crawl/guest/discover--desktop.png`
- Source: visual review
- Component: `src/components/discover/discover-card.tsx:202` (`spotlight ? "flex-1" : "aspect-3/4"`), `src/components/discover/discover-feed.tsx:201` (fixture gap: **S3**)
- Status: fixed — the spotlight art is `aspect-3/4` AND `flex-1`: it still grows to fill its 2×2 cell, but 3:4 is its floor, so a spotlight with no neighbours keeps its portrait (measured: rows with neighbours are unchanged); round 8

**VT-006 · Gallery: two sort tabs are hidden with no scroll affordance at phone-sm**
- Page: `/i` (`gallery`, `gallery-trending`, `gallery-junk-sort`) · state: guest · viewport: phone-sm
- Severity: **degraded**
- What: the sort pills sit in an `overflow-x-auto` row with the scrollbar hidden, and at 360 px the fourth pill ("Most viewed") ends exactly at the gutter. "Most chatted" and "Most commented" are fully off-screen, with no clipped pill or fade to show that the row scrolls. The rubric's "overflow-scrolled where it should wrap". At tablet all six show.
- Capture: `.visual/crawl/guest/gallery--phone-sm.png`
- Source: visual review
- Component: `src/app/(public)/i/page.tsx:139`
- Status: fixed — the sort pills are a `ScrollRow` (`components/ui/scroll-row.tsx`): the hidden edge fades and the active pill scrolls into view; round 2

**VT-007 · Image lightbox: two touch targets under 24 × 24**
- Page: `/i/<id>` (`image-portrait`, `image-landscape`) · state: guest · viewports: phone-sm, phone (2 targets), tablet (1)
- Severity: **degraded**
- What: the bottom sheet's drag handle (`div.cursor-grab`, an 8 px-tall hit area) and the publisher link (`@visualrich`, `a.block.truncate`, one line of 10 px mono) are below WCAG 2.5.8's 24 px with neighbours inside the spacing circle.
- Capture: `.visual/crawl/guest/image-portrait--phone-sm.png`
- Source: `targets` (`main.fixed.inset-0 > aside.flex.min-h-0 > div.flex-none.cursor-grab`, `div.flex.items-center > div.min-w-0.flex-1 > a.block.truncate`)
- Component: `src/components/community/lightbox-rail.tsx:96` (handle); the publisher row in the same rail
- Status: fixed — the sheet's drag handle is `py-2.5` (24 px) and the character-name link is `leading-6` (24 px); the flagged `a.block.truncate` was the name link, not `@visualrich`; round 4 (S6)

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
- Status: fixed — the mobile portrait track is `min-content` (its widest button), not `auto`; Name is ~128 px at phone-sm; round 1

**VT-118 · Account: "Active sessions" fails for every user signed in more than 24 h ago**
- Page: `/settings/account` (`settings-account`) · state: rich, empty (and every real user after a day) · viewports: all five
- Severity: **broken** (listing and revoking your other sessions is a security action, and it's unreachable)
- What: filed by fix round 2 while fixing VT-030. `GET /api/auth/list-sessions` runs Better Auth's `freshSessionMiddleware`, which 403s "Session is not fresh" when the session's `createdAt` is older than `session.freshAge` (default 1 day). Our sessions live 7 days and `updateAge` refreshes `expiresAt`, never `createdAt`. So from day 2 of a session until the user signs in again, the list never loads. The harness shows it because it restamps `createdAt` to the anchor (open item 18), but that only reproduces what real time does.
- Capture: `.visual/crawl/rich/settings-account--phone-sm.png` ("Session is not fresh" + Retry, after VT-030's fix)
- Source: `requests` (403 `/api/auth/list-sessions`) + reading `node_modules/better-auth/dist/api/routes/session.mjs:344-363`
- Component: `src/lib/auth/auth.ts` `session` config (no `freshAge`); `src/app/(app)/settings/account/account-form.tsx` (`loadSessions`)
- Status: fixed — as the owner chose (2026-09-29): the list comes from our own `GET /api/account/sessions` (`withUser`, `listActiveSessions(userId)` in `lib/auth/sessions.ts`, unexpired rows only, ISO dates); revoking stays on Better Auth's fresh-gated endpoint and `freshAge` is unchanged; `test:account-sessions` (cross-user isolation, in `ci-db-suites.mjs`), `test:route-guard`, `test:2fa` green; EXPLAIN at 200k rows = index scan; round 9

### Degraded

**VT-017 · `/studio`: no navigation at all below `lg`**
- Page: `/studio` (`studio`) · state: rich · viewports: phone-sm, phone, tablet
- Severity: **degraded**
- What: Studio is a tab-bar destination, but once you land on its index there is no top bar, no tab bar and no ←. The only way out is the browser's Back button, and an installed PWA has none. `studio/layout.tsx` wraps the whole tree in `RailShell`, and the rail variant renders no mobile chrome, on the assumption that the page draws its own header (the chat room and studio sessions do). `studio-home.tsx` doesn't.
- Capture: `.visual/crawl/rich/studio--phone-sm.png` (the whole page: heading, grids, nothing else)
- Source: visual review
- Component: `src/app/studio/layout.tsx:25`, `src/components/app-nav.tsx:953-957` (rail → no mobile header or tab bar), `src/components/studio/studio-home.tsx` (systemic **S5**)
- Status: fixed — the studio home is a full-`AppShell` page (header, tab bar with Studio lit, footer); the shells split the `/chats` way: gates in `studio/layout.tsx`, `AppShell` in `studio/(index)/layout.tsx`, `RailShell` in `studio/[characterRef]/layout.tsx`; round 6 (S5)

**VT-018 · Studio session: the page grows past the viewport below `lg`, so the composer isn't pinned**
- Page: `/studio/<ref>/<ref>` (`studio-visstudaazzz`) · state: rich · viewports: phone-sm, phone
- Severity: **degraded**
- What: with a longer thread the document is 1106 CSS px tall at phone-sm (1067 at phone), not the viewport height. The header and composer scroll with the page, and the composer (the page's one action) starts about 300 px below the fold. `studio-room.tsx` is bounded only from `lg` up (`lg:h-dvh lg:overflow-hidden`). Below that, its parent, RailShell's content wrapper (`<div className="flex-1">`), has no `min-h-0` or flex, so it grows to its content. The short session (`studio-visstudabzzz`) and every chat room capture at exactly viewport height.
- Capture: `.visual/crawl/rich/studio-visstudaazzz--phone-sm.png` (2903 px device = 1106 CSS; the composer is at the very bottom)
- Source: visual review (page height)
- Component: `src/components/studio/studio-room.tsx:281`, `src/components/app-nav.tsx:1039` (systemic **S5**)
- Status: fixed — RailShell's body wrapper is `min-h-0 flex-1`, so the room's `h-full` resolves to the h-dvh row: the thread scrolls inside and the composer is pinned (phone-sm 1106 → 800 CSS px, = the viewport); round 6 (S5)

**VT-019 · Cast page: the Ready card's action row runs off-screen; the body scrolls sideways**
- Page: `/ideas/<ref>/cast` (`idea-cast`) · state: rich · viewports: phone-sm, phone
- Severity: **degraded**
- What: `scrollWidth` is 499 against 360 (534 against 430). On the published card the row "Edit · Publish update… · view public page ↗" is `-mr-2 flex shrink-0 flex-wrap`, so it never narrows and never wraps, and "view public page" sits past the viewport. "Publish…" is also truncated on the unpublished card.
- Capture: `.visual/crawl/rich/idea-cast--phone-sm.png` (1310 px wide instead of 945)
- Source: `overflow` (offender `div.flex.min-w-0 > div.flex.min-w-0 > div.-mr-2.flex`, right 499 / 534)
- Component: `src/app/(app)/ideas/build-ready.tsx:92` (systemic **S2**)
- Status: fixed — the lifecycle doors lose `shrink-0` (now `min-w-0`), so they wrap under the name instead of pushing "view public page" past the viewport; the doors are `text-left`, and the link is a `min-h-9` (`pointer-coarse:min-h-11`) target now that it has its own line; round 3 (S2)

**VT-020 · Connection: model names collapse to nothing in the model list on phones**
- Page: `/settings/connection` (`connection`) · state: rich · viewports: phone-sm (worst), phone
- Severity: **degraded**
- What: each model row puts a `truncate` name beside a `shrink-0` one-line price. At 360 px the DeepSeek rows show no name at all, only the version chip jammed against the price ("0813~$4.00 in / $11.90 out…"). Others read "Z…" or "Mi…", and the selected row's name is invisible. The models can still be told apart by the "Runs on …" line, which is why this is degraded, not broken.
- Capture: `.visual/crawl/rich/connection--phone-sm.png` (y≈2720–3280, the rows under "Spendable balance")
- Source: visual review
- Component: `src/app/(app)/settings/connection/connection-form-sections.tsx:237-251` (systemic **S2**)
- Status: fixed — the name/price row wraps (`flex-wrap`): on a phone the price takes its own line under the name; round 3 (S2)

**VT-021 · Connection: the saved-connection row reads "D. C. Active Rename Delete"**
- Page: `/settings/connection` · state: rich · viewports: phone-sm, phone ("DeepS… Char…")
- Severity: **degraded**
- What: name and model share one flex row with the Active chip and two buttons, so both truncate to a single letter. The active connection can't be identified.
- Capture: `.visual/crawl/rich/connection--phone-sm.png` (y≈1240–1400)
- Source: visual review
- Component: `src/app/(app)/settings/connection/connection-saved.tsx:88-125` (systemic **S2**)
- Status: fixed — the saved-connection row wraps below `sm`: the switch button takes the first line (`basis-full sm:basis-0`, `min-h-9`) and Rename/Delete sit right-aligned under it; round 3 (S2)

**VT-022 · `/chats`: a row's chips overflow into the action column and the title collapses**
- Page: `/chats` (`chats`) · state: rich · viewports: phone-sm (overlap), phone (collapsed title)
- Severity: **degraded**
- What: on the published Seraphina row, ACTIVE and PUBLISHED are both `shrink-0` in a non-wrapping row. The conversation title shrinks to 0 px (at phone it's "The …"), and PUBLISHED runs under the "View public" icon button's border. The name is also cut to "Seraphi…".
- Capture: `.visual/crawl/rich/chats--phone-sm.png` (y≈1310–1710)
- Source: visual review
- Component: `src/app/chats/(index)/chat-list-row.tsx:101` (chips at `:118`, `:133`) (systemic **S2**)
- Status: fixed — the title/chip row wraps (`flex-wrap`, title `min-w-0 truncate`): the chips drop under the title instead of squeezing it to 0 px and running under the action column; round 3 (S2)

**VT-023 · Studio session header: the character name runs under the ⚙ button**
- Page: `/studio/<ref>/<ref>` (both sessions) · state: rich · viewport: phone-sm
- Severity: **degraded**
- What: "Seraphina of the Ninth Archiv" is cut by the settings gear, with no ellipsis, and the picker's ▾ is hidden. The picker button is `flex min-w-0` but has no `max-w-full`, so its `truncate` never engages. `session-pill.tsx:103` already has the fix.
- Capture: `.visual/crawl/rich/studio-visstudabzzz--phone-sm.png` (top 200 px)
- Source: visual review
- Component: `src/components/studio/studio-character-picker.tsx:72` (systemic **S2**)
- Status: fixed — `max-w-full` on the picker button, so its `truncate` engages and the ▾ shows; round 4 (S2)

**VT-024 · Ideas: the "6 more suggestions · ~$0.04" pill is clipped by the card at 360**
- Page: `/ideas`, `/ideas?sort=cast` · state: rich · viewport: phone-sm
- Severity: **degraded**
- What: the "Cast | ✦ 6 more suggestions · ~$0.04" row is `shrink-0`, and the list is `overflow-hidden`, so the spend pill loses its right border and the end of its price.
- Capture: `.visual/crawl/rich/ideas--phone-sm.png` (y≈1270–1360)
- Source: visual review
- Component: `src/app/(app)/ideas/ideas-index.tsx:304` (inside `ul.overflow-hidden` at `:243`) (systemic **S2**)
- Status: fixed — the Cast/deal action row `flex-wrap`s, so at 360 the deal button takes its own full-width line with its price intact; round 5

**VT-025 · Settings tabs: the active tab and "Usage" are off-screen, with no scroll hint**
- Page: every `/settings/*` page (settings, account, connection, billing ×4, usage ×2) · state: rich · viewports: phone-sm, phone
- Severity: **degraded**
- What: at 360 px the strip shows "Prompt · Connection · Account · Billi", and Usage is fully hidden. On `/settings/billing*` the active tab itself is cut. The row scrolls, but the scrollbar is hidden, there's no edge fade, and the active tab isn't scrolled into view.
- Capture: `.visual/crawl/rich/billing--phone-sm.png` (y≈400–480), `.visual/crawl/rich/billing-payments--phone.png`
- Source: visual review
- Component: `src/app/(app)/settings/settings-tabs.tsx:23` (systemic **S4**)
- Status: fixed — the settings strip is a `ScrollRow` (`components/ui/scroll-row.tsx`) with `whitespace-nowrap` tabs; the active tab is centred when cut ("onnection · Account · Billing · Usage" on `/settings/billing` at 360); round 2

**VT-026 · Profile tabs: "Personas" is hidden with no scroll hint**
- Page: `/u/<handle>`, `?tab=images` (`profile`, `profile-images`) · state: rich (and guest) · viewports: phone-sm (hidden), phone (cut)
- Severity: **degraded**
- What: the strip shows "Characters 1 · Chats 1 · Images 24", and the fourth tab is scrolled out of view with no fade or arrow. At 430 px "Personas" is cut at the edge. It's the same shape as VT-006.
- Capture: `.visual/crawl/rich/profile--phone-sm.png` (y≈1430–1560)
- Source: visual review
- Component: `src/app/(public)/u/[handle]/profile-tabs.tsx:110` (systemic **S4**)
- Status: fixed — the profile tablist is a `ScrollRow` (`components/ui/scroll-row.tsx`); the underline fades where "Personas" is hidden (its box starts at the row's edge, so only the border shows the cue); round 2

**VT-027 · Usage log: the table clips its Est. cost column even at desktop**
- Page: `/settings/usage`, `?range=7d` · state: rich · viewports: laptop, desktop
- Severity: **degraded**
- What: the table is `min-w-[720px]` inside the settings column (`max-w-3xl`), so it overflows its bordered card and scrolls sideways inside it. The header reads "EST / COS", the values "$0.01", and Character and Model wrap to 3–5 lines. At phone and tablet the card list is used and is fine.
- Capture: `.visual/crawl/rich/usage--desktop.png` (right edge of the table, y≈430–850)
- Source: visual review
- Component: `src/components/usage/usage-table.tsx:420-421`, container `src/app/(app)/settings/layout.tsx:24`
- Status: fixed — six columns, not eight: prompt · completion ride under Total, the table drops `min-w-[720px]`, and Est. cost is nowrap, so it fits the 704 px settings column; `/admin/usage` gets the same table; round 8

**VT-028 · Character editor: Save is about 2,500 px below the fields, past an uncapped image grid**
- Page: `/characters/<ref>` (worst on `vischaraazzz`, 27 images) · state: rich · viewports: tablet, laptop, desktop
- Severity: **degraded**
- What: the Images section renders every image in a 4-column grid with no cap and no `+N` door, and the Save bar is `sm:static`. At 744 px and up, saving an edit to the name means scrolling past 7 rows of 3:4 tiles. On phones the same library is a horizontal strip and the Save bar is sticky.
- Capture: `.visual/crawl/rich/character-editor-vischaraazzz--desktop.png` (Save at y≈4700 of 4828)
- Source: visual review
- Component: `src/components/images/image-library.tsx:203` (`sm:grid sm:grid-cols-4`), `src/app/(app)/characters/character-form.tsx:499` (`sm:static`)
- Status: fixed — the Save bar is sticky at every width (`lg:bottom-0` where there is no tab bar), so Save stays in reach past any image grid; the grid itself is unchanged (capping it with a `+N` door would change what the editor lets you open, D7); round 8

**VT-029 · Story: "Branch from here" is invisible on a touch screen at `lg` and up**
- Page: `/s/<id>/<slug>` (`story`) · state: rich · viewport: laptop (1180, touch)
- Severity: **degraded**
- What: the per-message branch action is `lg:opacity-0 lg:group-hover:opacity-100`. It hides by width, not by input, so on a touch device ≥ 1024 px (an iPad in landscape) it's never shown, and only the "+" react button remains. It shows at tablet. The chat room uses the pointer instead (↻ shows at laptop).
- Capture: `.visual/crawl/tiles/rich/story--laptop--01.png` (under msg 1 and msg 3: "+" only), vs `.visual/crawl/rich/story--tablet.png`
- Source: visual review
- Component: `src/components/community/fork-chat.tsx:115` (systemic **S6**)
- Status: fixed — the hide is `lg:pointer-fine:` (a wide screen WITH a mouse), so touch ≥ `lg` always shows it; the `/c` highlights override moved to the same variant (`lg:pointer-fine:opacity-100`, or tailwind-merge stops cancelling the hide). Verified by computed opacity at 1180 touch: the full-page PNG can't show it (H-21); round 4 (S6)

**VT-030 · Account: "Active sessions" shows an error AND "Loading sessions…" forever**
- Page: `/settings/account` (`settings-account`) · state: rich (and empty) · viewports: all five
- Severity: **degraded**
- What: when `listSessions()` fails, the card renders the raw Better Auth message ("Session is not fresh") in red and also "Loading sessions…", permanently, with no retry. That's a failed load shown as an endless loading state (fragility rule 13), plus an unclassified provider message. The harness triggers it here (open item 18), but the rendering fault is real product code, and a real user hits it whenever the call fails.
- Capture: `.visual/crawl/rich/settings-account--phone-sm.png` ("Active sessions" card)
- Source: `requests` (`403 /api/auth/list-sessions`, all 5 viewports) + visual review
- Component: `src/app/(app)/settings/account/account-form.tsx:129-131` (sets the error, leaves `sessions` null), `:251-255` (renders both)
- Status: fixed — a failed list renders the error with Retry and no "Loading sessions…"; a failed revoke keeps the loaded list. The raw message stays (copy, D7). The trigger is real product behaviour, now **VT-118**; round 2

**VT-031 · Chat room: the last reply's Continue/Regenerate row is scrolled out of view at phone-sm**
- Page: `/chats/<ref>` and `/chats/<ref>/<ref>` (`chat-latest`, `chat-vischataazzz`, the long thread; intermittently `chat-vischatabzzz`, the 4-turn Halloran chat) · state: rich · viewport: phone-sm
- Severity: **degraded**
- What: the transcript's initial scroll-to-bottom stops about 70 px short, so only the top ~15 px of the two round action buttons shows above the "Older scenes are condensed…" notice. At phone and tablet the full row shows. It's intermittent: the Halloran chat showed the full row in the frozen review copy and hid it in the fresh crawl, which was the only rich capture to change apart from the known studio raster class. This is open item 19 (seen intermittently in 5b) as a product finding. The likely race is the pin running before the notice or coachmark mounts and shrinks the scroller.
- Capture: `.visual/crawl/rich/chat-latest--phone-sm.png` (y≈1550–2050 device px), `.visual/crawl/rich/chat-vischatabzzz--phone-sm.png` (y≈1500–1700)
- Source: visual review (and 5b's "changed" filter, open item 19)
- Component: `src/app/chats/[id]/chat-panel.tsx` (scroll pinning; the notice at `:1378-1379`)
- Status: fixed — `useChatScroll` re-pins on a ResizeObserver (the scroller and its column) while pinned, so a notice/coachmark/late image mounting after the first pin can no longer leave the last reply short; never moves a reader in history; round 7

**VT-032 · Rail headers: the history and session-title switchers are ~17 px touch targets**
- Pages: chat rooms (`history-dropdown-trigger`: "The blank quarter ⌄" / "Dockside ⌄"), phone-sm/phone/tablet; studio sessions ("Portrait plates for the folio ⌄"), phone-sm/phone/tablet/laptop · state: rich
- Severity: **degraded**
- What: both are caption-sized text buttons with no height, right next to a 44 px "+" (chat) or the picker (studio). They fail WCAG 2.5.8 on touch. The `lg`+ chip variant of the chat switcher is fine.
- Capture: `.visual/crawl/rich/chat-vischatabzzz--phone-sm.png` (y≈480 device px), `.visual/crawl/rich/studio-visstudaazzz--phone-sm.png` (y≈165)
- Source: `targets` (`button[data-attr="history-dropdown-trigger"]`; `div.min-w-0.pl-[46px] > … > button.flex.max-w-full`)
- Component: `src/app/chats/[id]/history-dropdown.tsx:110-114`, `src/components/studio/session-pill.tsx:103-105` (the `bare` branch) (systemic **S6**)
- Status: fixed — both bare switchers are `pointer-coarse:min-h-6` (24 px; the rows grow 4 px in chat, 8 px in studio); round 4 (S6)

**VT-033 · Small touch targets: footer legal links, "open full editor", the Chat-crop slider**
- Pages: `/characters/new` and every `/characters/<ref>` at phone-sm/phone (the footer's Terms and helpline links, text-xs with `gap-y-1`, ~16 px tall, adjacent); `/ideas/<ref>/cast/<ref>` at phone-sm (the 11 px "open full editor" link in the sticky bar); `/characters/<ref>` at phone-sm (`input#edit-focal-y`, a bare native range) · state: rich
- Severity: **degraded**
- What: under 24 × 24, with neighbours inside the spacing circle. The footer is site-wide, but it's flagged only where the page ends near another target.
- Capture: `.visual/crawl/rich/characters-new--phone-sm.png` (footer), `.visual/crawl/rich/cast-member-viscastaazzz--phone-sm.png` (sticky bar)
- Source: `targets`
- Component: `src/components/app-footer.tsx:114-124`, `src/app/(app)/ideas/creator-build-panel.tsx:342`, `src/app/(app)/characters/character-form.tsx:413-426` (systemic **S6**)
- Status: fixed — footer items get `pointer-coarse:*:py-1` with `gap-y-0` (24 px rows), "open full editor" is `py-1`, the Chat-crop slider is `h-6`; round 4 (S6)

### Cosmetic

**VT-034 · Four sticky mobile bars sit ~4 px under the tab bar (`bottom-[calc(64px+…)]`)**
- Pages: character editor Save bar, `/ideas/<ref>` "N of N picked" bar, cast-member Start-chat bar, `idea-cast` per-card Start-chat · state: rich · viewports: phone-sm, phone (the idea bar at tablet too)
- What: the tab bar is 67.75 px (`tab-bar-clearance.test.ts`), and these four use a `64px` literal. The idea bar visibly loses its bottom border and corners under the tab bar; on the others only padding is covered.
- Capture: `.visual/crawl/rich/idea--phone-sm.png` (y≈1620–1920)
- Source: visual review · Component: `src/app/(app)/characters/character-form.tsx:499`, `src/app/(app)/ideas/creator-suggestions.tsx:425`, `creator-build-panel.tsx:315`, `portrait-painting.tsx:100` (systemic **S1**) · Status: fixed — all four bars dock on `--tab-bar-clearance` (fixed for free by S1); round 1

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
- Status: fixed — the mobile header bell (the route's only door below `lg`) takes `aria-current="page"` and the active style on `/inbox`; `app-nav.test.tsx` pins it; round 7

**VT-057 · Billing: a loading or failed ledger reads as "No transactions yet." (latent)**
- Page: `/settings/billing` (`billing`) · state: any · viewports: all
- Severity: **degraded** when triggered (fragility rules 7 and 13)
- What: `const ledger = ledgerData?.entries ?? []` makes both first paint and a fetch failure render the empty product state, and the query's `error` is never read. A failed balance fetch shows "—" forever, with no message and no retry. The sibling cards on the same page (`spend-overview.tsx`, `payments-table.tsx`) already have an error branch with Retry. It's not visible in any capture, because the empty user's ledger really is empty.
- Capture: none (`.visual/crawl/empty/billing--tablet.png` shows the true-zero render)
- Source: source review
- Component: `src/app/(app)/settings/billing/billing-form.tsx:61-71`, `:147`, `:254-255` (systemic **S7**)
- Status: fixed — the ledger renders error (with Retry) → Loading… → empty, and a failed balance says "Couldn't load your balance." with Retry; `billing-form.test.tsx`; round 5

**VT-058 · Usage log: a fetch error shows the error AND the empty state (latent)**
- Page: `/settings/usage` (`usage`) · state: any · viewports: all
- Severity: **degraded** when triggered (rule 13)
- What: on error the page renders "Failed to load usage." and then also the dashed "No usage recorded for these filters yet.", because `rows` falls back to `[]` and the empty branch checks only `!loading`. The tiles read "—". So "couldn't load" and "nothing here" show together.
- Capture: none (`.visual/crawl/empty/usage--desktop.png` shows the true-zero render)
- Source: source review
- Component: `src/components/usage/usage-table.tsx:363-366` with `:492-495` (systemic **S7**)
- Status: fixed — the dashed empty state requires `!error`, so a failed load shows only its error; `usage-table.test.tsx` (the admin usage page shares the component); round 5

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

## 2026-09-28 · admin — every /admin page (visual-admin, admin + 2FA)

**Crawl:** `npm run test:visual:crawl -- --grep "admin " --no-deps`: 27
page-states × 5 viewports = **135 captures**. The warm-up took 480 s, and all 135
passed in 12.6 min. The side-effect check was unchanged. All 135 fresh PNGs are
byte-identical to 5b's captures, which the reviewers read from a frozen copy.

The machine checks flagged **55** admin captures:

- 55 `overflow`:
  - every page at phone-sm and phone (54), from the admin tab nav (VT-071);
  - plus extra offenders on `admin-models` (VT-075, VT-076) and on the two analytics drill-downs (VT-078);
  - plus `admin-models@tablet` (817 vs 744, VT-075);
- 7 `targets`: all footer legal links (VT-033);
- 0 `console`, `requests`, `overlay` or `navigation`.

All were confirmed against their PNGs. Then came a visual pass of all 27
page-states at all five viewports, split across three parallel reviewers. One
of them was accidentally briefed without a page list and reviewed all 27, so
every page got two independent passes. The session re-checked the broken
finding and every degraded one against its PNG and its source.

**The shape of this group: admin was built for desktop.** Two source comments
say so: `moderation/page.tsx:46` ("Desktop-only by design (an internal tool):
the row grid does not reflow") and `moderation/[kind]/[id]/page.tsx:59`. Nothing
below `lg` was designed, and **9 of this group's 14 visible broken and degraded
findings show only below `lg`** (systemic **S10**). Laptop and desktop are
largely clean. The other five show at every width: VT-073 and VT-074 (the promo
campaign), VT-076 (the select clips everywhere), VT-077 (a data bug) and VT-079
(chart shape). VT-084 and VT-085 are latent.

### Broken

**VT-070 · Moderation item: the content pane gets 0 px on phones, and the headings overlap**
- Page: `/admin/moderation/<kind>/<id>` (`admin-moderation-item`) · state: admin · viewports: phone-sm, phone
- Severity: **broken**
- What:
  - The two panes are `grid-cols-[minmax(0,1fr)_392px]` inside an `overflow-hidden` card about 310 px wide, so the 392 px aside takes everything.
  - "CONTENT AS USERS SEE IT" becomes a zero-width, ~1000 px-tall empty column. Its label stacks one word per line under an overlapping "REPORTS" heading. The item preview and the "Open the live page…" note can't be seen.
  - The aside is clipped on the right: "1 open · ol…", the report text, and the author's "Re[cord →]".
  - The action bar (Dismiss · Remove story · Ban) is still reachable. Tablet and up are correct.
  - Documented as "desktop-only". A fix round either stacks the panes below `md`/`lg` (layout, D7-allowed) or closes it "won't fix — desktop-only by design". The owner decides which (**S10**).
- Capture: `.visual/crawl/admin/admin-moderation-item--phone-sm.png`, `.visual/crawl/admin/admin-moderation-item--phone.png`
- Source: visual review (the `overflow` flag shows only the tab nav: the card's `overflow-hidden` hides this from check (a))
- Component: `src/app/(app)/admin/moderation/[kind]/[id]/page.tsx:134` (the grid), `:101` (the clipping card), `:59` (the "desktop-only" note)
- Status: won't fix — admin is desktop/tablet by design (owner, 2026-09-29); every fault here is at phone widths only (tablet and up were already correct)

### Degraded

**VT-071 · The admin tab nav is 728 px wide, so every admin page body scrolls sideways on phones**
- Page: every `/admin/*` page (27 page-states) · state: admin · viewports: phone-sm, phone (54 captures)
- Severity: **degraded** (the rubric's "horizontally-scrolling body")
- What: `AdminTabs` is a `flex items-stretch gap-1` row of 8 tabs plus a group divider, with no wrap and no `overflow-x-auto`. It measures 728 px, so the document is 728 px wide at 360 and 430. Promo, Usage and part of Billing are reachable only by panning the whole page. At phone and tablet "Char models" also wraps to two lines inside its tab. This is the single root of 54 of the 55 flagged admin captures, and of 27 of 5b's 32 overflow page-states.
- Capture: `.visual/crawl/admin/admin-users--phone-sm.png` (every `admin/*--phone-sm.png` / `--phone.png`)
- Source: `overflow` (offender `div.container.mx-auto > nav.flex.items-stretch > div.flex.items-stretch`, right 403 at phone-sm, 496 at phone)
- Component: `src/app/(app)/admin/admin-tabs.tsx:27` (the nav), mounted once by `src/app/(app)/admin/layout.tsx:21`. It's one edit: a scroll row (and it's an **S4** candidate, so give it the edge fade), or wrap below `sm`.
- Status: fixed — `AdminTabs` is a `ScrollRow` (`components/ui/scroll-row.tsx`): the nav scrolls inside itself, tabs don't wrap, the active one is centred; tabs are `px-3` below `lg` so all eight fit at tablet. 48 of the 54 flagged admin phone captures are now clean; the other 6 overflow for their own reasons (`admin-models`: VT-075/076; the analytics character/model drill-downs: VT-078); round 2

**VT-072 · Moderation queue: the fixed row grid overlaps at tablet and clips four columns on phones**
- Page: `/admin/moderation` (`admin-moderation`; `-resolved` shares the grid but has no rows) · state: admin · viewports: tablet, phone-sm, phone
- Severity: **degraded**
- What:
  - The row grid is `grid-cols-[minmax(220px,300px)_96px_78px_minmax(0,1fr)_108px_96px]`, which needs about 698 px, inside an `overflow-hidden` card.
  - At 744 the `minmax(0,1fr)` Top reason track collapses to 0: the "Spam or scam" chip is drawn over "Sep 5", and the "TOP REASON" header runs into "OLDEST OPEN".
  - At 360 and 430 only "Reported item" and "Type" are visible. Reports, Top reason (the underage/non-consensual priority signal), Oldest open and Status are clipped with no scroll.
  - The whole row is a link, so an item can still be opened. The tablet overlap is a defect whatever the "desktop-only" decision (**S10**).
- Capture: `.visual/crawl/admin/admin-moderation--tablet.png` (y≈500–545), `.visual/crawl/admin/admin-moderation--phone-sm.png`
- Source: visual review
- Component: `src/app/(app)/admin/moderation/page.tsx:50-51` (`ROW_GRID`), `:131` (the clipping card), `:46` (the "desktop-only" note)
- Status: fixed — the tablet half: below `lg` the row grid uses tighter tracks (`minmax(160px,1fr) 80 64 minmax(120px,1fr) 88 80`, gap 8), so the row fits 744 px and Top reason keeps ≥ 120 px; desktop tracks unchanged; the phone half is won't fix — admin is desktop/tablet by design (owner, 2026-09-29); round 9

**VT-073 · Promo: the "Studio free first image" campaign shows a false "bug or tamper" alarm**
- Page: `/admin/promo/studio-first-free` (`admin-promo-campaign`) · state: admin · viewports: all
- Severity: **degraded** (stats, Pause and End all work; the Configuration panel is wrong)
- What: the panel reads "This campaign's stored configuration no longer parses — a bug or tamper signal. Redemptions fail closed; fix the stored config in the database…", and the edit form is replaced.
  - The cause is `campaign-detail.tsx`'s two-way ternary: `redemption_code` gets its schema, and **every other kind** gets `TopupBonusConfigSchema`. So `studio_first_free`, which `ensureStudioFreeCampaign` writes with config `'{}'` in every environment, fails the wrong schema.
  - `parseCampaignConfig` (`src/lib/billing/promo/promo-config.ts:76`) already switches over all three kinds and ends in `assertNever`. The component re-derived that switch by hand (fragility rule 1).
  - This is product, not fixture: production shows the same alarm on its one system campaign.
  - D7: behaviour (the panel renders; Edit appears or is suppressed on purpose for a system campaign). It's a bug fix, so escalate it in the fix round's batch.
- Capture: `.visual/crawl/admin/admin-promo-campaign--laptop.png`, `.visual/crawl/admin/admin-promo-campaign--phone-sm.png`
- Source: visual review
- Component: `src/app/(app)/admin/promo/[id]/campaign-detail.tsx:81-85` (the ternary); `src/lib/billing/promo/studio-free-grant.ts:66-72` (the `'{}'` insert)
- Status: fixed — `campaign-detail.tsx` parses the stored config with the exhaustive `parseCampaignConfig` (no hand-rolled two-way ternary), so the studio grant's `{}` parses; a system campaign (`studio_first_free`) gets no Edit, since its config has nothing to edit; round 9

**VT-074 · Promo redemptions label a studio free grant "Top-up bonus"**
- Page: `/admin/promo/studio-first-free` (`admin-promo-campaign`) · state: admin · viewports: all
- Severity: **degraded** (a wrong data label on an admin money surface)
- What: the SOURCE column is `r.code ?? "Top-up bonus"`, so every code-less redemption is called a top-up bonus, whatever the campaign kind. It's the same two-kinds-of-three root as VT-073. Key it on the campaign kind (`CAMPAIGN_KIND_LABEL`, `promo-ui.tsx:26`). Copy (D7).
- Capture: `.visual/crawl/admin/admin-promo-campaign--laptop.png` (the Redemptions row)
- Source: visual review
- Component: `src/app/(app)/admin/promo/[id]/redemptions-panel.tsx:107-112`
- Status: fixed — `RedemptionsPanel` takes the campaign `kind` and labels a code-less row with `CAMPAIGN_KIND_LABEL` ("Studio free first image"); same root as VT-073, fixed with it; `redemptions-panel.test.tsx`; round 9

**VT-075 · Char models: backend rows never wrap, so Edit lands off the card, and off the screen at tablet**
- Page: `/admin/models` (`admin-models`) · state: admin · viewports: phone-sm, phone, tablet (overflow); laptop, desktop (squeeze)
- Severity: **degraded**
- What:
  - Each backend is a no-wrap `li.flex.items-center`: priority, model slug, "via", credential, provider, COGS, routing summary, health, then `ml-auto` actions.
  - At tablet the DeepSeek V3.2 row's routing text holds the unbreakable token `mara,sambanova,streamlake,baidu,alibaba,venice` (`routingSummary` joins with `","` and no space), so the row ends at 817 px and its **Edit** sits at x≈792 on a 744 viewport.
  - At phone-sm and phone every backend row runs ~370 px past its card (the actions end at 709–710 px).
  - At every width the code chips break mid-slug ("deepseek/deepseek-↵v4-pro-0813", "or-↵primary").
- Capture: `.visual/crawl/tiles/admin/admin-models--tablet--02.png` (the V3.2 row), `.visual/crawl/tiles/admin/admin-models--phone-sm--01.png`, `.visual/crawl/tiles/admin/admin-models--desktop--02.png`
- Source: `overflow` (offenders `li.flex.items-center > span.ml-auto.flex`, right 709/710/817, and `> span.text-xs.text-muted-foreground`, right 447/449/759)
- Component: `src/app/(app)/admin/models/char-models-card.tsx:273` (the `li`), `:295-299` (the routing span), `:318` (actions), `:30-37` (`routingSummary`) (**S2**)
- Status: fixed — the backend `li` is `flex-wrap` and the routing/quarantine spans are `min-w-0 wrap-anywhere`, so Edit stays on the card at every width (no `overflow` flag at phone-sm, phone or tablet); round 6 (S2)

**VT-076 · Char models: the extraction and summary model selects clip their text at every width, and overflow the card on phones**
- Page: `/admin/models` (`admin-models`) · state: admin · viewports: all (text clip); phone-sm, phone (overflow)
- Severity: **degraded**
- What:
  - `className="h-8 w-auto text-sm"` overrides the shared Select's `h-10 … py-2`, leaving ~14 px of content box for a 20 px line. So "Mistral: Mistral Small 3 (char-extract) · hidden" and "None (reuse the turn model)" lose their descenders at every viewport.
  - `w-auto` sizes to the longest option: the right edge is at 439 px at phone-sm and 441 px at phone, past a ~336 px card.
  - These are the only two `<Select>`s with a short height override.
- Capture: `.visual/crawl/tiles/admin/admin-models--laptop--01.png`, `.visual/crawl/tiles/admin/admin-models--desktop--01.png` (y≈574–604), `.visual/crawl/tiles/admin/admin-models--phone-sm--01.png`
- Source: `overflow` (offender `section.rounded-lg.border > label.flex.flex-wrap > select.flex.rounded-md`) + visual review
- Component: `src/app/(app)/admin/models/char-models-view.tsx:242`, `:274`, against `src/components/ui/select.tsx:7`
- Status: fixed — the two selects drop the `h-8` override (the shared `h-10` fits the line) and use `w-auto max-w-full`, so they cap at the card; round 6

**VT-077 · Admin usage: the User column prints the raw internal user id on every row**
- Page: `/admin/usage`, `?range=7d` (`admin-usage`, `admin-usage-7d`) · state: admin · viewports: all
- Severity: **degraded**
- What: every row reads `5BUMQtsE0HelbGRJJfIPNnGrq4ZJFsW4`, not the account's email.
  - Since §10 A2, the page passes `users` whose `id` is the admin **ref** (`short_id`), because the `?user=` filter takes refs.
  - `UsageTable` builds `userEmail` keyed by `u.id` and looks it up with `r.userId`, the **internal** id, so it never matches, and `?? r.userId` prints the raw id.
  - The 250 px of id also squeezes Character and Model into 3–4 line wraps at laptop (VT-027 recurs, below).
  - Restoring the intended email label is a bug fix, but it changes what an admin sees (D7 note).
- Capture: `.visual/crawl/tiles/admin/admin-usage--desktop--01.png`, `.visual/crawl/tiles/admin/admin-usage--phone-sm--01.png`
- Source: visual review
- Component: `src/components/usage/usage-table.tsx:116-120` (the map), `:395`, `:446` (the renders); `src/app/(app)/admin/usage/page.tsx:34-46` (ids become refs)
- Status: fixed — `/api/admin/usage` maps each row's `userId` to the admin ref (`userRefsById`), like the billing stats/risk/integrity routes, so the table's email map matches; every viewport shows the email; round 10

**VT-078 · Analytics drill-downs: the Top users table widens every card to ~538 px on phones**
- Page: `/admin/analytics/characters/<name>`, `/admin/analytics/models/<model>` (`admin-analytics-character`, `admin-analytics-model`) · state: admin · viewports: phone-sm, phone
- Severity: **degraded**
- What: the card grid is `grid gap-4 lg:grid-cols-2`, so below `lg` it has one implicit `auto` column. The Card `<section>` keeps `min-width: auto`, so the 6-column Top users table's min-content (~474 px) widens the track. The table's own `overflow-x-auto` wrapper never engages. Models used, Audience, Top users, Top characters and Activity all end at 538–540 px, under a 360-wide stat grid, which leaves a ragged right edge. This would scroll the body even without VT-071.
- Capture: `.visual/crawl/admin/admin-analytics-character--phone-sm.png`, `.visual/crawl/admin/admin-analytics-model--phone-sm.png`
- Source: `overflow` (offender `main.container.mx-auto > div.grid.gap-4 > section.rounded-xl.border`, right 538/540)
- Component: `src/app/(app)/admin/analytics/characters/[character]/page.tsx:69`, `src/app/(app)/admin/analytics/models/[model]/page.tsx:57`; `Card` at `src/components/charts/charts.tsx:57-71`. Fix with `grid-cols-1` (= `minmax(0,1fr)`) or `min-w-0` on `Card`, which also fixes every other Card grid (**S2**'s grid spelling).
- Status: fixed — `min-w-0` on the shared `Card` (`charts.tsx`), so the Top users table scrolls in its own box and every Card grid is capped at its track; both drill-downs lost their `overflow` flag; round 6 (S2)

**VT-079 · Analytics line charts space points by index and never zero-fill, so idle days vanish**
- Page: `/admin/analytics` (Active users), `?tab=engagement` (Visitors over time), and both drill-downs (Activity over time) · state: admin · viewports: all
- Severity: **degraded** (the chart misstates the data)
- What: `dailySeries` returns only days that have rows (a `GROUP BY` with no `generate_series`), and `LineChart` places point *i* at `i / (n-1)` of the width. The Overview chart is a flat "peak 1" line from 08-16 to 09-28, drawn straight across the 13 empty days from 09-15 to 09-27. The per-user Spending chart on `/admin/billing` zero-fills and drops to baseline, so the two disagree. Zero-filling changes the chart's shape (D7 note: a bug fix).
- Capture: `.visual/crawl/admin/admin-analytics--laptop.png`, `.visual/crawl/admin/admin-analytics-engagement--laptop.png`
- Source: visual review + source
- Component: `src/lib/analytics/admin-analytics.ts:369-379` (and the other daily series, e.g. `:718`); `src/components/charts/charts.tsx:157-160`
- Status: fixed — `fillDailySeries` (`components/charts/charts.tsx`) is the ONE zero-fill every daily `LineChart` goes through (Overview, Visitors, Models, Images, Builds, both drill-downs, the admin user's visits), spanning `rangeDays(range)` (to today on the display clock); "Visitors over time" now shows its idle days; round 10

**VT-080 · Analytics Characters and Models lists can't be sorted below `lg`**
- Page: `/admin/analytics/characters`, `/admin/analytics/models`, `?sort=cost` · state: admin · viewports: phone-sm, phone, tablet
- Severity: **degraded**
- What: below `lg` the table becomes a card list with no sort control and no sign of the active sort. The sort links exist only in the desktop `<thead>`, so `models-cost` is byte-identical to `models` at phone-sm, phone and tablet. Adding a control is D7.
- Capture: `.visual/crawl/admin/admin-analytics-models-cost--tablet.png` vs `.visual/crawl/admin/admin-analytics-models--tablet.png`
- Source: visual review (byte compare)
- Component: `src/app/(app)/admin/analytics/ui.tsx:123-150` (the mobile list), `:161` (the sort links) (**S10**)
- Status: fixed — the tablet half: `AnalyticsTable` shows its table (whose headers are the only sort control) from `sm`, not `lg`, so a 744 px tablet can sort; the phone half is won't fix — admin is desktop/tablet by design (owner, 2026-09-29); round 9

**VT-081 · Admin billing: the "Users (last 30 days)" table shows 2 of 7 columns on phones, with no sign it scrolls**
- Page: `/admin/billing`, `?user=…` (`admin-billing`, `admin-billing-user`) · state: admin · viewports: phone-sm, phone
- Severity: **degraded**
- What: only USER and "Topped up" fit. "Promo" is cut to "Promc", "$0.(", and Spent, Margin, Balance and Turns sit off to the side in an `overflow-x-auto` with no edge fade.
- Capture: `.visual/crawl/tiles/admin/admin-billing--phone-sm--02.png`
- Source: visual review
- Component: `src/app/(app)/admin/billing/platform-overview.tsx:197` (**S4**, **S10**)
- Status: won't fix — admin is desktop/tablet by design (owner, 2026-09-29); the table is clipped only at phone widths

**VT-082 · Promo redemptions table: `min-w-[720px]` hides five columns on phones and WHEN at tablet**
- Page: `/admin/promo/<id>` (`admin-promo-campaign`) · state: admin · viewports: phone-sm, phone, tablet
- Severity: **degraded**
- What: at 360 the SOURCE cell reads "Top-up b", and AMOUNT, REMAINING, EXPIRES and WHEN sit past the edge of a sideways-scrolling box with no affordance. At 744 WHEN is past the edge. The campaign *list* already switches to cards below `lg` (`promo-campaigns.tsx:114`), and this table doesn't. `codes-panel.tsx:226` has the same pattern (not captured: no code campaign in the fixture).
- Capture: `.visual/crawl/admin/admin-promo-campaign--phone-sm.png`, `.visual/crawl/admin/admin-promo-campaign--tablet.png`
- Source: visual review
- Component: `src/app/(app)/admin/promo/[id]/redemptions-panel.tsx:89-90` (**S4**, **S10**)
- Status: fixed — the tablet half: the redemptions table's floor is 560 px, not 720 (its panel is ~630 px at 744), with tighter cells and nowrap dates, so WHEN shows; `codes-panel.tsx` gets the same floor (640→560); the phone half is won't fix — admin is desktop/tablet by design (owner, 2026-09-29); round 9

**VT-083 · Prompts index: Acceptance, Invalid output, Last edited and "Manage →" are hidden on phones**
- Page: `/admin/prompts` (`admin-prompts`) · state: admin · viewports: phone-sm, phone
- Severity: **degraded**
- What: at 360 only Task and Active version are visible. The rest sit inside an `overflow-x-auto` with no affordance. The task name is still a link, so each prompt stays reachable.
- Capture: `.visual/crawl/admin/admin-prompts--phone-sm.png`
- Source: visual review
- Component: `src/app/(app)/admin/prompts/page.tsx:39-40` (**S4**, **S10**)
- Status: won't fix — admin is desktop/tablet by design (owner, 2026-09-29); the columns are hidden only at phone widths

**VT-084 · Flow playground: an unloadable image catalog renders an empty Image-model select (latent)**
- Page: `/admin/prompts/flows`, "Image chain" tab · state: any admin · viewports: all
- Severity: **degraded** when triggered (rules 7 and 13)
- What: `loadImageCatalog()` returns `null` when the catalog is invalid or unconfigured, and `(catalog?.catalog ?? [])` turns that into `[]`. So the select renders with no options and no "couldn't load" line. It's not visible in any capture: the default tab is Creator build, and the fixture catalog loads. Any error copy is D7.
- Capture: none (`.visual/crawl/admin/admin-prompt-flows--desktop.png` shows the default tab)
- Source: source review
- Component: `src/app/(app)/admin/prompts/flows/page.tsx:14-15`, rendered at `flow-playground-view.tsx:190-196` (**S7**)
- Status: fixed — the page passes `null` for an unconfigured catalog, and the select says "No image catalog is configured." (or "No image model is enabled." for an empty one); round 5

**VT-085 · Engagement: a failed chat-run query reads as "0 chats with ≥2 messages" (latent)**
- Page: `/admin/analytics?tab=engagement`, and the per-user Activity tab · state: any admin · viewports: all
- Severity: **degraded** when triggered (rule 7)
- What: `chatRunStats` and `userChatRuns` catch every error and return empty buckets, so an outage renders as a real zero. The rest of analytics throws to `analytics/error.tsx` ("missing, not zero"). In this capture the zero is real: the fixture's messages share one timestamp, so every duration is 0.
- Capture: none (`.visual/crawl/admin/admin-analytics-engagement--laptop.png` shows the true zero)
- Source: source review
- Component: `src/lib/analytics/admin-analytics.ts:450-464` (**S7**)
- Status: fixed — `chatRunStats`/`userChatRuns` no longer catch: a failed query throws to `analytics/error.tsx` like every sibling read; round 5

### Cosmetic

**VT-086 · Admin billing: "Top models" and "Top characters" say "No inference yet." beside $3.10 of revenue**
- Page: `/admin/billing` (`admin-billing`, `-user`) · state: admin · viewports: all
- What: both lists group `wallet_ledger` debits by `meta.model` / `meta.characterId`. The fixture's debits carry neither key, so both are empty while Spent reads $3.10 and the user row shows 5 turns. The trigger is the fixture (**S3**), but the copy states a falsehood for any unattributed debit. "No attributed inference" would be D7.
- Capture: `.visual/crawl/admin/admin-billing--desktop.png`
- Source: visual review · Component: `src/lib/billing/wallet-analytics.ts:365-372`, `src/app/(app)/admin/billing/platform-overview.tsx:354`, `:360` · Status: open

**VT-087 · "Chat-run duration" draws a bar for every zero bucket**
- Page: `/admin/analytics?tab=engagement` · state: admin · viewports: all
- What: all five buckets are 0, but each draws a 2% stub (`Math.max(2, …)`), so it reads as non-zero. The caller's "No chats yet" label can never show, because there are always five buckets.
- Capture: `.visual/crawl/admin/admin-analytics-engagement--laptop.png`
- Source: visual review · Component: `src/components/charts/charts.tsx:125-126`; caller `src/app/(app)/admin/analytics/page.tsx:281-283` · Status: open

**VT-088 · Plurals: "1 users" and "1 redemptions"**
- Page: `/admin/analytics/characters/<name>` (the Audience subtitle "1 users · 1 with known gender"), `/admin/promo` ("1 redemptions · 1 users") · state: admin · viewports: all
- What: the Top characters list on the model page already pluralises ("1 user"). Copy (D7).
- Capture: `.visual/crawl/admin/admin-analytics-character--desktop.png`, `.visual/crawl/admin/admin-promo--phone-sm.png`
- Source: visual review · Component: `src/app/(app)/admin/analytics/characters/[character]/page.tsx:86-87`, `src/app/(app)/admin/promo/promo-campaigns.tsx:128` · Status: open

**VT-089 · Analytics overview at laptop: one tile's note sets the height of all six**
- Page: `/admin/analytics` · state: admin · viewports: laptop (and desktop, less)
- What: `lg:grid-cols-6` gives ~138 px tiles at 1180. "INFERENCE COST (EST.)" wraps to 2 lines and its note to 5, so all six tiles stretch to ~183 px and five are mostly empty. Use an `xl:` step for six columns.
- Capture: `.visual/crawl/admin/admin-analytics--laptop.png`
- Source: visual review · Component: `src/app/(app)/admin/analytics/page.tsx:125` · Status: open

**VT-090 · Admin billing: nine tiles in `lg:grid-cols-4` leave "Promo outstanding" alone on a row**
- Page: `/admin/billing` · state: admin · viewports: laptop, desktop (tablet's 3×3 is fine)
- Capture: `.visual/crawl/admin/admin-billing--desktop.png`
- Source: visual review · Component: `src/app/(app)/admin/billing/platform-overview.tsx:291` · Status: open

**VT-091 · Moderation filters: the group dividers dangle when the chips wrap**
- Page: `/admin/moderation`, `?status=resolved` · state: admin · viewports: all
- What: `Divider` is a sibling in a `flex-wrap` row, so it ends a line ("bio |" at desktop, "Other |" at laptop) or sits alone on one (tablet, phones).
- Capture: `.visual/crawl/admin/admin-moderation--desktop.png`, `.visual/crawl/admin/admin-moderation--tablet.png`
- Source: visual review · Component: `src/app/(app)/admin/moderation/page.tsx:102-104`, used in the wrap row at `:145` · Status: open

**VT-092 · Char models card header crushes at phone-sm**
- Page: `/admin/models` · state: admin · viewports: phone-sm, phone
- What: the name, id chip and tags are a no-wrap flex row. "Z.ai: GLM 5.2" and "hidden from users" break onto 3 lines each, and the chip "char-↵concept" onto 2.
- Capture: `.visual/crawl/tiles/admin/admin-models--phone-sm--06.png`
- Source: visual review · Component: `src/app/(app)/admin/models/char-models-card.tsx:127` (**S2**) · Status: fixed — the header is `min-w-0 flex-wrap`, so the tags wrap under the name instead of crushing it; round 6, free with VT-075

**VT-093 · Admin usage at phone-sm: "$0.510" runs into its tile's border**
- Page: `/admin/usage` · state: admin · viewports: phone-sm
- What: three `text-2xl` tiles in `grid-cols-3`. "EST. COST" wraps, and the figure overruns the tile padding by ~3 px.
- Capture: `.visual/crawl/tiles/admin/admin-usage--phone-sm--01.png`
- Source: visual review · Component: `src/components/usage/usage-table.tsx:194` · Status: open

**VT-094 · Three date formats across admin**
- Page: `/admin/users` ("Sep 5, 2026, 12:00 a.m."), `/admin/usage` ("Sep 28, 02:47 AM"), `/admin/billing?user=…` ledger ("9/5/2026, 12:00:00 AM", which wraps badly at 360) · state: admin · viewports: all
- Capture: `.visual/crawl/admin/admin-users--desktop.png`, `.visual/crawl/tiles/admin/admin-usage--desktop--01.png`, `.visual/crawl/tiles/admin/admin-billing-user--phone-sm--04.png`
- Source: visual review · Status: open

**VT-095 · Small admin nits (one bundle)**
- Page: as noted · state: admin
- What: there are three.
  - The "Char models" tab wraps to two lines at phone and tablet (`admin-tabs.tsx:40-48`: no `whitespace-nowrap`). Fold it into VT-071's fix.
  - The users table's "Tokens (↑in ↓out)" header wraps at laptop (`admin-users--laptop.png`).
  - On `/admin/prompts` at tablet and laptop the model name wraps as "char-↵flash" under the v1 badge (`src/app/(app)/admin/prompts/page.tsx:69-71`).
- Source: visual review · Status: open

### Recurs in admin (existing IDs)

- **VT-027**: the shared `UsageTable` at laptop. On `/admin/usage` the EST. COST column sits past the right edge of the table's scroll box, with no hint, and Character and Model wrap to 3–4 lines. It's made worse by VT-077's raw ids. `.visual/crawl/admin/admin-usage-7d--laptop.png`.
- **VT-033**: the footer legal links (all 7 `targets` flags: `admin-analytics`, `-engagement` and `-character` at phone-sm and phone, and `admin-user-chat@phone`).
- **VT-068 / S9**: 17 of 27 admin page-states are exactly one viewport plus the footer at desktop (`height` 964 = 900 + 64), with the blank band above the footer.

### Checked and clean (admin)

- **Gates and shell:** every page rendered as the admin at every viewport. There was no redirect (`navigation` 0) and no Next overlay. The sidebar's Admin row is lit at laptop and desktop, and "More" is lit in the mobile tab bar. The wallet row shows the admin's "$0.00" (no wallet row, which is canonical per the seed).
- **No unresolved state:** no skeleton, spinner or "couldn't load" in any capture. The layout has no `loading.tsx` on purpose (`admin/layout.tsx`), and every page blocked until it rendered. No `console` or `requests` flags.
- **Page by page** (beyond the findings and VT-071):
  - `admin-users`, `-name`: cards below `lg`, a table at `lg+`. "Last active" is empty on purpose (`data-visual="volatile"`).
  - `admin-user`: the header actions wrap cleanly at 360, and the chats/transcript split works at `md+`.
  - `admin-user-chats`, `admin-user-chat`: fine at every width. The 70vh transcript scroller works.
  - `admin-analytics`: tiles go 2 → 3 → 6 columns. The sub-nav wraps to 3 rows at 360 but reads fine.
  - `admin-analytics-characters`, `-models`, `-models-cost`: the card/table switch is fine, and at `lg+` the sort arrow moves to COST.
  - `admin-moderation-resolved`: a real "Nothing resolved yet" empty state with View open / Audit log, reachable at every width.
  - `admin-moderation-audit`, `-30d`: "No actions in this window", and the chips wrap cleanly at 360.
  - `admin-prompt` (`enhance_description`): "Edit → new version" is reachable at 360. The short page is real content.
  - `admin-prompt-flows`: "Run flow" is reachable at 360. The short page is real content.
  - `admin-promo`: stat cards, New campaign and "Pause all active (1)" all work. Cards below `lg`, a table at `lg+`.
  - `admin-billing-user`: the Spending chart (zero-filled), Payments, Transactions and Ledger integrity all render with data.
- **S7 sweep of admin:** the only client components are `analytics/error.tsx`, `moderation/moderation-actions.tsx`, the models and prompts editors, and the promo panels. The two `?? []` hits in analytics (`page.tsx:557`, a map lookup; `moderation/ui.tsx:238`, an optional cascade field) are not load paths. VT-084 and VT-085 are the only S7 shapes found.
- **S1:** there is no fixed or sticky action bar in admin, so there is nothing for the tab bar to cover.

---

## 2026-09-29 · real-content pass (6b) — real model text, real images, a real build

**Why:** fakes prove paths, not payloads. The crawl's replies are one fixed
short string, and its images are flat-colour PNGs. This pass drove the same
surfaces with real providers once, to find what only real-shaped content breaks.
For each finding it proposes the seed change that lets the fake-backed crawl
catch it from then on.

**Setup.**
- A second visual server on :3220 (`NEXT_DIST_DIR=.next-visual-real`), against `char_visual`.
- `CHAR_FAKE_INFERENCE`, `CHAR_FAKE_IMAGE` and `CHAR_FAKE_NOW` were all set to `""`. The moderation posture stayed on, so `image_screen` ran for real on the platform credential.
- A throwaway flow user (`createFlowUser("real")`), funded with $15 through the stripe rail.

**What was driven.**
- **Chat.** A clone of the public fixture character (Seraphina), on the managed `char-deep-0813` model (DeepSeek V4 Pro): 6 user turns.
  - One turn asked for ~900 words at reply length Max. It returned 1,286 words, and one Continue extended it to 1,781.
  - Two swipes: one mid-thread, then one on the last reply, so the 2/2 control renders.
- **Studio.** One session with 2 turns and 2 images each on `lustify-v8`. The turn-1 images are portrait, and the turn-2 images are landscape, stored at 1824×1248.
- **Standalone images.** Two via `POST /api/images`: `wai-illustrious` (Venice) and `realistic-v2` (Runpod, ~200 s cold start). Both are portrait: that API has no orientation field (H-20).
- **Creator.** One idea through `POST …/cast {"asWritten":true}` to a Ready character ("Verra Solenne"): 6 LLM stages and 1 portrait, done in about 20 s.

**Captures.**
- 16 pages × 5 viewports = **80 captures**, taken with the crawl's own `capture()` and machine checks, written to `.visual/real/real/` and `.visual/real/report.json` (`VISUAL_CAPTURE_DIR`, H-18). These are never baselines.
- Plus 30 viewport shots scrolled inside the chat transcript, in `.visual/real/scroll/` (H-19).
- All 80 captures passed; the machine checks flagged 16:
  - `targets`: VT-032's chat triggers, plus a new one (the scene chip), VT-033's footer links, and `input#edit-focal-y`;
  - `overflow`: `idea-cast` at phone-sm (396/360) and phone (431/430), which is VT-019 with a new trigger;
  - `console`: the studio session, Stripe's iframe CSP (H-9).

**Review.**
- Three parallel reviewers split the pages (chat · studio/images · creator/editor/billing) and compared each against its fake counterpart in `.visual/crawl/rich/`.
- The session re-checked every broken and degraded finding against its PNG (VT-098, VT-101, VT-102 by eye), or with a probe (VT-096 in-process, VT-037 over HTTP).

All findings are marked **real-content only** unless they say otherwise.
`.visual/real/` is gitignored and holds a flow user's content, which was wiped
at teardown. To regenerate it, re-run a real pass; the seed changes below are
what make the fake crawl show the same faults.

### Broken

**VT-096 · Character editor and its Lore page: attached lorebooks read as "No books attached yet"**
- Pages: `/characters/<ref>` (every `character-editor-*`), `/characters/<ref>/lore` (`character-lore`) · states: rich, real · viewports: all
- Severity: **broken** (the Lore page lists the attached book under "available" and offers to add it, so the one thing the page manages can't be seen or detached from there)
- What: both pages call `characterLoreView(userId, character.id)`. Since the URL redesign, `getCharacterById` returns the short ref as `character.id` (in-process probe: `character.id = "vischaraazzz"`), but the junction (`lorebook_character.character_id`) keys on the lineage uuid. Called with the lineage uuid, the same user's book is attached: `{"attached":[{"ref":"visbkaazzzzz",…,"entryCount":2}]}`. With `character.id` it isn't: `{"attached":[],"available":[{"ref":"visbkaazzzzz"…}]}`. The API route (`api/characters/[id]/lorebooks/route.ts:57`) passes `lineageId` and is right, and the lore still injects in chat. It's the two pages' display. The built character (6 entries, junction row present) shows the same.
- **Not real-content only.** It's fake-visible: the rich fixture DOES attach "The Ninth Astral Archive" to `vischaraazzz`. 6a read the message as a fixture gap (S3's "no lore attached" bullet, now corrected). The 6b reviewer found it on the built character, and the probe proved it on both.
- Capture: `.visual/real/tiles/real/character-editor-built--phone-sm--04.png` (bottom, "Lore — … No books attached yet"); `.visual/crawl/rich/character-lore--desktop.png`
- Source: visual review + in-process probe
- Component: `src/app/(app)/characters/[id]/page.tsx:56` and `src/app/(app)/characters/[id]/lore/page.tsx:36` (pass `lineageId`). The comment at `page.tsx:52-53` ("getCharacterById sets `id` to the lineageId") is stale.
- Seed change: none needed; the fixture already reproduces it. Suggest the character flow spec (8) assert "1 book attached" on `vischaraazzz`, since a PNG diff of a wrong-but-stable message can't catch a regression.
- Status: fixed — both pages pass `lineageId`; `lorebookRefsForCharacter` now throws on a humane ref (test:character-lorebook); round 1

### Degraded

**VT-097 · Chat title keeps the first message's raw markdown and is cut mid-word when stored**
- Pages: the chat room header's history chip, `/chats` rows · state: real · viewports: all
- Severity: **degraded**
- What: the title is the first user message saved verbatim and cut at 57 chars with a stored ellipsis: `*I push open the heavy archive door and shake the rain of…`. So it keeps the leading `*`, "off" becomes "of", and on `/chats` at desktop "rain of…" ends with about 600 px of free row after it. The preview line on the same row strips the markers correctly (`messageSnippet`).
- Capture: `.visual/real/real/chat-real--desktop.png` (chip, y≈27), `.visual/real/real/chats--desktop.png` (y≈281)
- Source: visual review
- Component: `src/lib/chat/chats.ts:380-386` (`deriveTitle`). Reuse `chat-snippet.ts`'s stripping, and truncate in CSS rather than in the stored string.
- Seed change: a chat whose title is left to `deriveTitle` (skip `renameChat`), and whose first user turn opens with an `*action*` longer than 57 chars, e.g. `*I push open the heavy archive door and shake the rain off my coat.* Evening. I was told you keep the records nobody else will touch.`
- Status: fixed — `deriveTitle` (chat, and the studio's twin) is the shared `messageSnippet` at a caller cap: markers stripped, cut on a word, sized to `CHAT_TITLE_MAX`; rows truncate in CSS. Seed: the Halloran chat (`vischatabzzz`) is untitled and opens with a long `*action*`; round 7

**VT-098 · Speech loses its amber colour when it spans a paragraph break or its quote marks don't match**
- Page: the chat room · state: real · viewports: all
- Severity: **degraded** (the reader can no longer tell speech from narration; it happened at least twice in one real reply)
- What:
  - `"Tentus Maible is a that. Or was.⏎⏎But she — … worn copy?"` renders both paragraphs as plain white upright text (desktop y≈155–340).
  - `“‘The watch did not go up Rookmantle … again.’"` opens curly and closes straight, so the whole paragraph is white.
- Capture: `.visual/real/scroll/swipe--desktop.png` (y≈155–340), `.visual/real/scroll/long-mid--desktop.png`
- Source: visual review
- Component: `src/components/message-content.tsx:37-42`. `QUOTE_REGEX` excludes `\n` and needs a matched pair; real models do both routinely (multi-paragraph speech is standard prose style).
- Seed change: a character message containing `"First line of speech.\n\nSecond paragraph of the same speech."` and `“Curly open, straight close."`.
- Status: fixed — `wrapQuotes` pairs the straight/curly/fullwidth double quotes with each other, and carries speech across a line break (opener at a word boundary, closer against a word; a paragraph's reopening mark is skipped; a mid-line opener aborts), wrapping each line in its own `<q>`. Seed: the Halloran chat's last reply carries both shapes; round 7

**VT-099 · Collapsed mobile chat header squeezes the character name to "Se…" for a user with no persona**
- Page: the chat room, after scrolling (collapsed header) · state: real · viewports: phone-sm ("Se…"), phone ("Seraphina of…")
- Severity: **degraded**
- What: the `shrink-0 whitespace-nowrap` "+ persona" pill grows to 44 px tall on touch. Beside three 44 px icons, it leaves the name about 30 CSS px. This is the S2 idiom.
- **Real-flow only**, not real-text: it comes from the account having zero personas. The rich fixture user always has Wren.
- Capture: `.visual/real/scroll/swipe--phone-sm.png` (y≈40–110)
- Source: visual review
- Component: `src/app/chats/[id]/chat-header.tsx:317-328`, `persona-picker.tsx:74-87` (systemic **S2**)
- Seed change: a chat owned by a fixture user with 0 personas (e.g. give `visual-empty` one character and one chat, or drop Wren's active flag on a second rich chat).
- Status: fixed — on the mobile art header the zero-persona door is a 44 px `UserPlus` icon button ("Create a persona") like its row-mates, not a never-shrinking text pill; the desktop header keeps the labelled pill (`persona-picker.tsx`)

**VT-100 · Private image viewer: "made with" shows the machine-composed provider prompt, and "Reuse this prompt" pastes it into Studio**
- Page: `/images/<ref>` (all three real rows) · state: real · viewports: all
- Severity: **degraded** · **D7**, and a contract question for the owner
- What: the source-prompt line shows the prompt sent to the provider, not what the user typed.
  - Studio images show a 548–716-char booru string ("1woman, adult woman, cartographer, and 1man, adult man, seen from behind…"). The user typed "Now a wide landscape shot: the two of us…".
  - Standalone generations show the injected age anchor ("adult, Seraphina the archivist…").
  - "Reuse this prompt in Studio →" puts the tag list into the natural-language composer through `?prompt=`.
  - `docs/architecture/studio.md` §Data model marks `studio_turn.image_prompt` "SERVER-ONLY — never serialized to a client". But `turns.ts:718` passes it to `generateImage` as the image's `prompt`, and the owner's viewer renders it. The public `/i` page doesn't show prompts.
  - The layout holds: the 2-line clamp ellipsizes at every width.
- Capture: `.visual/real/real/image-landscape--phone-sm.png` (y≈1500–1590 device px), `…--desktop.png` (rail, y≈155–180)
- Source: visual review
- Component: `src/app/images/[ref]/page.tsx:178, 310-319`; `src/lib/studio/turns.ts:718`
- Seed change: give studio-born fixture images a realistic composed prompt instead of `"<name>, plate N of the archive folio"` (`seed-visual-fixtures.ts:1109`): a ~700-char booru string that opens `1woman, adult woman, …`. Prefix standalone ones with `adult, `.
- Status: fixed — owner's answer (2026-09-29): migration 0094 adds `generated_image.user_prompt` (+ the render task's), written by the images route (the typed words) and the studio (the turn's `user_text`, backfilled for existing studio images); the wire's `prompt`, the viewer, the library and every reuse door serve only that, and show nothing when it's null. The seed change was applied first and reproduced it (`crawl-before10`); round 10

**VT-101 · Billing "Recent activity": the minus sign wraps onto its own line, apart from the amount**
- Page: `/settings/billing` · state: real · viewport: phone-sm
- Severity: **degraded** (a money figure reads as two fragments)
- What: on three debit rows, U+2212 "−" sits alone at the end of line 1 and "$0.12", "$0.0071" or "$0.01" drops to line 2 ("Character build" and both "Studio reply" rows). The real labels are two words and wrap; the fake's one-word "Image"/"Inference" labels never do. `SignedAmount` has no `whitespace-nowrap`/`shrink-0`, and the `<li>` has no gap (the fake shows the no-gap half: "Inference–$0.42").
- Capture: `.visual/real/tiles/real/billing--phone-sm--03.png` (y≈450–520, 960–1030, 1290–1360)
- Source: visual review
- Component: `src/app/(app)/settings/billing/billing-ui.tsx:47-53` (shared, so the payments table and usage history are exposed too), row at `billing-form.tsx:259-265` (systemic **S2**)
- Seed change: add `FIXTURE_LEDGER` debits with real labels and sub-cent amounts: `meta:{kind:"creator_build"}` at 120_000 µ, and `meta:{kind:"llm_task", task:"studio_turn"}` at 7_100 µ and 9_800 µ. The seed passes `meta` only for images today (`seed-visual-fixtures.ts:1037`).
- Status: fixed — `SignedAmount` is `shrink-0 whitespace-nowrap` (shared by the ledger and payments), the Recent-activity row has `gap-3`, and usage history's signed `usdFine` is nowrap. Seed: three real-labelled sub-cent debits (balance unchanged); round 7

**VT-102 · Character editor, "Into / not into": each chip group sits above the next group's input, so it reads as the wrong list**
- Page: `/characters/<ref>` · state: real · viewports: all, clearest at phone-sm, phone and tablet
- Severity: **degraded** (a user can remove a limit thinking it's a turn-on)
- What: `PhraseChips` renders its chips ABOVE its input, and the only label is the input's placeholder. The three groups are spaced about the same as chip-to-input, so under "Kinks — Enter to add" come the turn-ons ("a dreamer who talks in their sleep"…), and under "Turn-ons — Enter to add" come the turn-offs ("clients who refuse the tea"…). A full list also loses its label: the placeholder becomes "Up to 12".
- Capture: `.visual/real/tiles/real/character-editor-built--phone-sm--04.png` (y≈0–1030)
- Source: visual review
- Component: `src/app/(app)/characters/phrase-chips.tsx:38-76`, `character-review-fields.tsx:117-142`
- Seed change: the fixture has no desire data. Give `vischaraazzz` and the ready cast member `desire: {kinks:[3], turnOns:[3], turnOffs:[3]}`, 20–40 chars each. That also renders the INTO / NOT INTO blocks on the Ready card and the build sheet, which the fake never does.
- Status: fixed — each `PhraseChips` group is headed by its visible label (Kinks / Turn-ons / Turn-offs) above its chips, so no group's chips read as the input before them, and a full list keeps its name; seed: Marisol (`vischaraezzz`, the ready cast member) carries 3 × 3 desire phrases; round 8

**VT-103 · Cast sheet Voice card: the first message is never clamped, and the ◂ 1/3 ▸ pager moves as you page**
- Page: `/ideas/<ref>/cast/<ref>` · state: real · viewports: phone-sm, phone, tablet
- Severity: **degraded**
- What: Description, Personality and Story clamp to 6 lines behind "read all · N chars"; the Voice card renders the whole greeting. The real first message is about 1,600 chars in 6 paragraphs, about 1,000 CSS px at phone-sm, which pushes Portrait down by that much. The pager sits below text of variable length, so paging between greetings moves ◂ ▸ out from under the thumb. Sample dialogue IS clamped (`line-clamp-4`), so the card is inconsistent with itself.
- Capture: `.visual/real/tiles/real/idea-cast-member--phone-sm--03.png`, `…--04.png`, `.visual/real/tiles/real/idea-cast-member--tablet--02.png`
- Source: visual review
- Component: `src/app/(app)/ideas/build-voice-card.tsx:184-186` (no `CLAMP_CHARS` branch, unlike `build-section-card.tsx:29, 373-394`)
- Seed change: in `seedIdeas` `memberSpecs[0]`, a `firstMessage` of about 1,600 chars (alternating `*action*` and `"dialogue"` paragraphs) and `alternateGreetings` of 2 entries of about 300 and 900 chars. It's hard-coded `[]` at `:1398`.
- Status: fixed — the Voice card uses `ClampedProse`, the section cards' ONE 6-line clamp behind "read all · N chars" (reset per greeting), and its ◂ n/N ▸ pager leads the greeting; seed: Marisol's card has a 1,373-char first message and 2 alternates (235, 677); round 8

### Cosmetic

**VT-104 · Bold or italic words inside speech drop the amber colour**
- Page: the chat room · state: real · viewports: all
- What: `**Name**` inside a quote renders pure white ("Tentus Maible", "Tessie Mabelhave", "Candlefall Walk"…). `*word*` inside a quote renders in the grey narration colour ("expect", "someone who had been taught…"), so it reads as a change of speaker mid-sentence.
- Capture: `.visual/real/scroll/swipe--desktop.png` (y≈162, 414, 460, 545, 697), `chat-real--desktop.png` ("expect", y≈602)
- Source: visual review · Component: `message-content.tsx:113-137` (`em`/`strong` classes), `globals.css:413-415` (`--chat-strong`). Emphasis inside speech should inherit the amber.
- Seed change: `"The district between **Candlefall Walk** and the old *Linen Gate* had to be corrected."` in a character message.
- Status: open

**VT-105 · A model paragraph that starts with `* ` renders as a bullet-list item**
- Page: the chat room · state: real · viewports: all
- What: paragraph 43 of the long reply is `* She moves her hand toward the last page…` (a narration asterisk the model never closed). Markdown makes it a `•` list item, in upright body text, between two amber speech paragraphs.
- Capture: `.visual/real/scroll/long-bullet--phone.png` (y≈1160–1290)
- Source: visual review · Component: `src/components/message-content.tsx` (markdown pipeline). Chat prose arguably shouldn't parse `* ` as a list.
- Seed change: a character-message paragraph `* She moves her hand toward the last page, lets it rest.` with no closing asterisk.
- Status: open

**VT-106 · Desktop chat header: a long title chip touches "+ persona", and the icons sit lower than the chip**
- Page: the chat room · state: real · viewports: laptop, desktop
- What: at laptop the chip runs x 376–828 and "+ persona" starts at about 827 (a 0 px gap), and the chip sits about 170 px left of centre. With a scene line, the header grows to 76 px: the right-hand icons centre at y≈37, and the chip at y≈27.
- Capture: `.visual/real/real/chat-real--laptop.png`, `…--desktop.png` (top 80 px)
- Source: visual review · Component: `src/app/chats/[id]/chat-panel.tsx:1149-1180` (systemic **S2**)
- Seed change: VT-097's long derived title, plus a `chat_scene_state` row (see the VT-032 recurrence below), on a chat owned by a user with no persona.
- Status: open

**VT-107 · The "Visualize this moment" pill and the first-visit tooltip stack as two purple prompts for the same action**
- Page: the chat room · state: real · viewports: phone-sm, phone, laptop
- What: at phone and laptop the pill and the "Make an image of this scene" tooltip touch (laptop: pill y 651–692, tooltip 693–722). At phone-sm the tooltip covers the pill's bottom border. The fake crawl never shows the pill: it needs a last reply of 80+ chars matching 2+ scene-cue groups (`isSceneSetting`), and the fixed fake reply never does.
- Capture: `.visual/real/real/chat-built-greeting--phone.png`, `…--laptop.png`, `.visual/real/real/chat-real--phone-sm.png`
- Source: visual review · Component: `src/app/chats/[id]/chat-image-mode.tsx:367-374` (pill), `:559` (tooltip)
- Seed change: make a fixture chat's last character turn scene-setting, e.g. `She leans against the window as the rain streaks the glass, her coat still damp at the collar.`
- Status: open

**VT-108 · Studio canvas: a full-height portrait sits half under the floating action row**
- Page: the studio session · state: real · viewports: laptop, desktop (there's no canvas below `lg`)
- What: a portrait fills the canvas height from y=24, and the pill row sits at y 12–44, so "Set avatar" and "Publish" straddle the art's top edge (laptop: art x 223–670, "Set avatar" x 529–633). A landscape sits clear of the row, and the fake opens on one.
- Capture: `.visual/real/real/studio-session-real--laptop.png`, `…--desktop.png`
- Source: visual review · Component: `src/components/studio/studio-canvas.tsx:126` (`py-6`), `:153` (`absolute right-3 top-3`)
- Seed change: the canvas opens on the newest library image, which is `gallery-24` in the fake, and `galleryShape(24)` makes that a landscape. Swap the shapes of `gallery-24` and `gallery-12` (`seed-visual-fixtures.ts:1099-1101`), so the newest image is a portrait.
- Status: open

**VT-109 · A landscape turn in the studio thread renders as two portrait crops**
- Page: the studio session · state: real · viewports: all
- What: turn 2 asked for, and got, landscapes (1824×1248). They show as 3:4 tiles that keep about 51% of the width, with nothing telling the user the turn produced landscapes. The fake has the same crop (its turn 3 is landscape), but a flat colour makes it invisible.
- Capture: `.visual/real/real/studio-session-real--desktop.png` (y≈632–705), `…--phone-sm.png` (y≈1468–1610)
- Source: visual review · Component: `src/components/studio/studio-thread.tsx:291` (`aspect-[3/4] w-full object-cover`) · confirm intent (D7)
- Seed change (to the fake image seam, not the seed data): make `fakeImagePng` (`src/lib/images/providers/dispatch.ts:86`) and the seed's `imageBytes` (`seed-visual-fixtures.ts:541`) draw crop-revealing content: a contrasting inset frame about 4% from each edge, plus a disc in the top third as a "face". Any `object-cover` crop then visibly cuts the frame. It also exposes VT-050, and every thumb crop, in the fake crawl.
- Status: open

**VT-110 · Studio suggestion chips have no clamp; real ones wrap to 2 lines and double the composer area**
- Page: the studio session · state: real · viewports: all (worst at phone-sm)
- What: the real chips are 58 and 69 chars, and each wraps to 2 lines at phone-sm and in the 350 px `lg` panel. At phone-sm the composer area is about 181 CSS px tall, against about 102 in the fake. The schema allows chips up to 160 chars (`tasks.ts:2083`), about 4 lines each at 360. Once VT-018 pins the composer, this plus the header would take about 39% of a 360×800 screen.
- Capture: `.visual/real/real/studio-session-real--phone-sm.png` (bottom), `…--desktop.png` (y 723–900)
- Source: visual review · Component: `src/components/studio/studio-composer.tsx:122-141`
- Seed change: replace `["Add her, small", "Night version"]` (`seed-visual-fixtures.ts:1225`) with realistic chips: one of about 60 chars, and one at the 160-char schema maximum.
- Status: open

**VT-111 · Cast sheet lore rows: keys truncate mid-word beside about 76 px of blank space**
- Page: `/ideas/<ref>/cast/<ref>` · state: real · viewports: phone-sm (5 of 6 rows), phone (2 of 6)
- What: "guild · azimarre · exil…". Every ellipsis stops at the same x, because the row's ✎/✕ span holds its width while painting nothing in the touch captures (see H-21 for the reveal question).
- Capture: `.visual/real/tiles/real/idea-cast-member--phone-sm--02.png` (y≈1060–1910)
- Source: visual review · Component: `src/app/(app)/ideas/build-lore-card.tsx:178-199` (systemic **S2**)
- Seed change: the fake cast has no lore (S3). For `viscastaazzz`, create a lorebook bound to its lineage with 6 entries of 4 keys each (e.g. `["guild","azimarre","exile","forgery"]`), and set `creatorCastMember.loreBookId`/`loreEntryIds`. That also puts the "6 lore" chip on the Ready card (VT-019's new trigger).
- Status: open

**VT-112 · Character editor: long prose sits in 3–5-row boxes, cut mid-line, and a cut at a paragraph break reads as the whole text**
- Page: `/characters/<ref>` · state: real · viewports: all
- What: Personality (873 chars) and Scenario (968) render in `rows: 3`, with a half-clipped 4th line at the bottom edge. The Personality hint still says "A short list or sentence of defining traits" above an LLM-written paragraph. At laptop, First message (`rows: 5`) ends exactly at a paragraph break, so it reads as complete while about 2/3 of it is hidden.
- Capture: `.visual/real/tiles/real/character-editor-built--phone-sm--02.png` (y≈1000–1230, 1410–1630), `…--laptop--02.png` (y≈290–405)
- Source: visual review · Component: `src/lib/characters/character-fields.ts:55, 68, 83, 100, 120` (rows 8/3/3/6/5)
- Seed change: `seedRich` sets `personality: ""` and `scenario: ""` (`:907-908`). Give `vischaraazzz` a personality of about 870 chars, a scenario of about 970, and a first message of about 1,600 chars.
- Status: open

**VT-113 · Cast Ready card: a hyphenated tag wraps inside its pill at 360**
- Page: `/ideas/<ref>/cast` · state: real · viewport: phone-sm
- What: "dream-cartographer" breaks at the hyphen into a two-line lozenge (y≈550–600).
- Capture: `.visual/real/real/idea-cast--phone-sm.png`
- Source: visual review · Component: `src/app/(app)/ideas/build-ready-body.tsx:70` (chip has no `whitespace-nowrap`)
- Seed change: add an 18+ char hyphenated tag (e.g. `"dream-cartographer"`) to the ready member's tags (`["cartography","melancholy"]`, `:1405`).
- Status: open

**VT-114 · Cast sheet: the pinned look renders as 7–9 ragged, centred lines**
- Page: `/ideas/<ref>/cast/<ref>` · state: real · viewports: all
- What: `text-center` on a ~280-char comma list is hard to scan (7 lines at phone-sm, 9 in the laptop/desktop rail).
- Capture: `.visual/real/tiles/real/idea-cast-member--phone-sm--04.png` (y≈1390–1720), `.visual/real/real/idea-cast-member--laptop.png` (x≈900–1127, y≈176–345)
- Source: visual review · Component: `src/app/(app)/ideas/build-portrait-rail.tsx:457`
- Seed change: set the ready member's `look` to a ~280-char comma list with a valid `visual`, so the pinned branch renders. This also removes VT-041's fixture trigger.
- Status: open

**VT-115 · Billing: mixed precision in the amount column**
- Page: `/settings/billing` · state: real · viewports: all
- What: sub-cent amounts are NOT rounded to $0.00, which is good. But `usdFine` switches to 4 decimals only below 1¢, so "−$0.0071" sits among "−$0.01"s: the wider value breaks right-edge alignment, and a 1.02¢ reply shows less precision than a 0.71¢ one.
- Capture: `.visual/real/real/billing--desktop.png` (y≈1728)
- Source: visual review · Component: `src/app/(app)/settings/billing/billing-ui.tsx:39-44`
- Seed change: the same rows as VT-101 (7_100 µ beside 9_800 µ and 28_000 µ).
- Status: open

**VT-116 · Idea page offers "create a character straight from your sentence" right above "Cast · 1"**
- Page: `/ideas/<ref>` · state: real · viewports: all
- What: `built` counts only characters made from picked suggestions. A character made "from my sentence" leaves it at 0, so the no-suggestions empty state offers the action the user already took, directly under the Cast · 1 row. The button beside it says "6 more suggestions" when there are none.
- Capture: `.visual/real/real/idea--laptop.png`, `…--phone-sm.png`
- Source: visual review · Component: `src/app/(app)/ideas/creator-suggestions.tsx:609-614`, `creator-states.tsx:96` · **D7** (copy and state)
- Seed change: a second idea with zero `creator_suggestion` rows and one ready cast member created through the build-as-written path.
- Status: open

**VT-117 · Build sheet shows raw `*asterisks*` where the Ready card renders italics**
- Page: `/ideas/<ref>/cast/<ref>` (Voice text, Personality) · states: real, rich · viewports: all
- What: the sheet prints the card's markdown literally ("*my explorer*"), while the Ready card and the chat render it as italics. **Not real-content only:** the fake Voice shows "*She weights…*" too. 6a didn't file it.
- Capture: `.visual/real/tiles/real/idea-cast-member--phone-sm--03.png`; `.visual/crawl/rich/cast-member-viscastaazzz--desktop.png`
- Source: visual review · Component: `src/app/(app)/ideas/build-voice-card.tsx`, `build-section-card.tsx` (plain text where `MessageContent`-style rendering is expected)
- Seed change: none needed for the fake (it already shows it). VT-103's greeting seed makes it prominent.
- Status: open

### Recurs with real content (existing IDs)

- **VT-037: confirmed on the real model by probe.** It's not a fixture-model artifact.
  - `POST /api/tokens/context` on the real chat (managed `char-deep-0813`, ~5k tokens of history) returned `modelContextLimit: null`, `budgetLimit: 8192`, `reservedReply: 8192`, `includedHistory: 1`, `droppedForBudget: 12`, `condensed: true`.
  - The replies stayed coherent across turns, so the chat route itself sent the history. The meter route resolves no context limit for a managed catalog id and reserves the whole 8,192 budget for a Max reply.
  - So every managed chat at reply length Max (the new-user default) shows "Older scenes are condensed" and a false "≈1.1k / 8.2k".
  - Recommend upgrading VT-037 to **degraded** in the fix round. The fix is in the meter (`api/tokens/context/route.ts:140-160`, `getModelContextLimit`), not in layout.
- **VT-019: new trigger.** The real Ready card is UNPUBLISHED, but its "6 lore" chip widens the same `shrink-0` row: 396/360 at phone-sm and 431/430 at phone. At phone, "Publish…" crosses the card border by about 23 CSS px. VT-111's lore seed reproduces it.
- **VT-031: worse with real content, before the swipe.** The short scroll-to-bottom hid the "Visualize this moment" pill completely at phone-sm. After the last-reply swipe, the full row and the pill show (`chat-real--phone-sm.png`), so it stays intermittent.
- **VT-032: new element.** The scene chip (`button[data-attr="chat:scene-chip"]`) is flagged as undersized at phone and laptop. The fake never renders a scene. Seed change: a `chat_scene_state` row for a fixture chat, e.g. `{"location":"The Ninth Archive","time":"night"}`.
- **VT-022:** the active chip alone collapses a long real title to "*I push open t…" and the name to "Seraphina …" on `/chats` at phone-sm. Seed change: VT-097's long derived title, on an active chat.
- **VT-050: also in the PRIVATE viewer, and much worse with real content.** `src/app/images/[ref]/page.tsx:254` has the same `object-cover object-top`.
  - At phone-sm and phone the "two figures walking" landscape shows street lamps and two heads, and the woman is cropped out. At tablet she's cut in half.
  - The resting sheet covers the art below y≈420 CSS px (53%).
  - Seed change: VT-109's crop-revealing fake image.
- **VT-047: slightly worse.** Real timestamps show non-zero seconds ("2:24:59 AM"), which the fixture's `12:00:00` hid.
- **Recur unchanged:** VT-016 ("Vei"/"Ver"), VT-017, VT-018 (1023/936 CSS px, no worse than the fake), VT-023, VT-024, VT-025, VT-033, VT-034, VT-042, VT-044, VT-048, VT-068.
- **Gone with real content (fixture-only):**
  - VT-041: the look line is present.
  - VT-043: a rostered real model renders its name and price.

### Not filed (routed elsewhere, or a question)

- **Reading line length.** Long replies run about 93–100 characters per line at tablet, laptop and desktop (a 655 px column at 14 px). It's a design call, not a fault, and it only shows with real long replies. It's listed for the fix round's owner questions.
- **The Continue seam repeated a sentence.** Paragraphs 45 and 47 both open "But you did not ask to be frightened. You asked for everything…". That's model/prompt behaviour, so it belongs to `npm run prompt:ab` (CLAUDE.md), not a layout round.
- **The image screen marked SFW-looking images `explicit: true`:** the Venice and Runpod standalone images; the studio images were `false`. No badge or blur shows in any owner view, which matches the owner ruling in `image-library.tsx:77-79`, and the one surface that shows the flag (the publish modal) isn't captured. The classification is moderation logic (D7/D12), so it's noted, not filed.
- **The creator build settled at exactly $0.12:** `chargeBasis: "ceiling"`, `baseCostMicro: 40,736` including the portrait. The cost-plus price exceeded the hold, so it clamped. That's billing behaviour, not visual, and it's recorded for the billing owner.

### Checked and clean (real content)

- **Long reply rendering:** paragraph spacing, italic narration contrast (about 6:1), matched straight and curly quote pairs, nested single quotes, no over-long words and no horizontal overflow at any viewport.
- **The swipe control (2/2 + ↻) on the last reply,** at every viewport.
- **`/chats` previews** strip markdown and clamp to 2 lines.
- **The built character's greeting** in a fresh chat, including Opening 1/2/3.
- **Filmstrip with real 832×1216 art:** crop, NEW badges, and the dashed `+4` terminator in rule 18's order.
- **My images:** a uniform 3:4 grid, so mixed aspects don't make rows jump; newest-first ordering, faces intact.
- **Viewers at laptop and desktop:** `object-contain` fits both aspects.
- **Portrait framing on a real face** on the cast card, the sheet, `/characters`, the editor, the Chat-crop band and the round avatars.
- **Billing:** the spending card's category sums match the $0.34 total; no sub-cent amount renders as $0.00.
- **`/characters` and `/ideas`:** clean at all five viewports, apart from the recurrences listed above.

## 2026-09-29 · fix round 8 — found while fixing

### Degraded

**VT-119 · Discover "Trending now" never renders: its query fails on every run, and the failure reads as "nothing trending"**
- Page: `/` (`discover`, `discover-sort`) · state: guest, rich · viewports: all
- Severity: **degraded** (a Discover shelf has been missing since 2026-06-24, and nothing reports it)
- What: `queryTrending()` computes `make_interval(days => (${RECENT_DAYS} + ${BASELINE_DAYS})::int)`. drizzle sends both constants as untyped parameters, so Postgres rejects `$10 + $11` with `operator is not unique: unknown + unknown`. The `catch { return []; }` turns that into an empty ranking, so the shelf renders its empty state. Found in the `char-postgres` log while chasing H-25: 691 failures since the container log begins (2026-09-12) and the expression present since `9b32aefea` (2026-06-24). It's on `main` too. This breaks fragility rule 7 (a load error collapsed into an empty product state) and rule 15 (a raw-SQL fragment verified only by typecheck). It's also why open item 12's shelf is empty, whatever the seed does.
- Fix: cast each parameter (`${RECENT_DAYS}::int + ${BASELINE_DAYS}::int`), or pass the sum as one number. The `catch` should report through `report-error.ts` and swallow only a missing table. Add an execution test (rule 15).
- Capture: none. The empty shelf renders no DOM, so the crawl can't see the difference. Evidence: `docker logs char-postgres | grep "operator is not unique"`.
- Source: Postgres log · Component: `src/lib/discover/discover-trending.ts:63`, `:70`, `:93-95`
- Status: fixed — the window is summed in JS (`WINDOW_DAYS`) and cast once; the six shelves' bare `catch` became `shelfFallback` (reports anything but a missing table); `test:analytics` now executes every raw shelf query and fails on the old SQL; `db:explain` at 500k rows: the window reaches `usage_event_created_idx` when selective; round 10


## 2026-09-29 · session 8 — flow: chat core

Captures: `.visual/flows/chat-core/<state>--<viewport>.png`, 55 of them (11 states × 5 viewports; `message-menu` is desktop-only and `long-press` is touch-only). The state inventory is the table at the top of `tests/visual/flows/chat-core.spec.ts`. The contact sheet's "Flows" section shows them.

**VT-099 is reproduced and pinned** by `collapsed-no-persona`: a flow user owns the chat and has no persona, so the collapsed header's name reads "Ine…" at phone-sm, beside the "+ persona" pill. The row stays **open (degraded)** for a fix round, and the flow is its before/after capture.

### Degraded

**VT-120 · A character with no avatar shows a broken image in the chat room**
- Page: `/chats/<c>/<t>` · state: flow user · viewports: all (desktop's portrait panel shows it most)
- Severity: **degraded**
- What: `POST /api/characters` accepts a card with no `avatar`. The room still sets `avatarPath` to `/api/avatars/<cardId>`, which returns 404, so the portrait panel and the art header show the browser's broken-image glyph over a black band. Check (c) flagged the 404 on every capture of such a chat.
- Reproduce: create a character through the API without the `avatar` field, then open a chat with it. The first desktop runs of this flow did exactly that, before the flow gave its character a portrait.
- Source: machine check (c) plus visual review · Component: `src/app/chats/chat-room.tsx` (`avatarPath: character.avatarPath`), `chat-panel.tsx:596` (`portraitSrc`). The room needs the same no-avatar fallback the rest of the app uses.
- Status: fixed — the room passes a null `avatarPath` when the pinned card has no avatar (`avatarPathOrNull`), and `FadeInImage` takes a `fallback` (also used on a failed or pre-hydration-failed load) that renders the shared `InitialsArt`; portrait panel, art header, sheet, row avatars, zen backdrop and the gallery's card-art segment all handle it, and Discover cards use the same fallback. The publish half too (2026-10-04): `CharacterPublishFlow` (four mounts) and the chat publish modal take a null avatar, show initials, and the portrait gate no longer calls a missing portrait "uploaded"

**VT-121 · The collapsed chat header's name button is a ~22 px touch target**
- Page: the chat room, collapsed header (scrolled into history) · state: rich, flow user · viewports: phone-sm, phone, tablet (below `lg`)
- Severity: **degraded** (the S6 class: caption-sized touch targets)
- What: the collapsed bar's `<name> — view character sheet` button is 15 px text with no padding. That makes it about 22 px tall, and it touches the 44 px Back button and the controls beside it. Check (e) flags it on `scrolled-mid` and `collapsed-no-persona` at all three viewports. At phone-sm the message rows' `row-name` buttons next to it are flagged too.
- Capture: `scrolled-mid--phone.png`, `collapsed-no-persona--tablet.png`
- Source: machine check (e) · Component: `src/app/chats/[id]/chat-header.tsx:316-328`. The fix is `pointer-coarse:min-h-11` (or `h-11`), like the Back button.
- Status: fixed — the collapsed name button is `pointer-coarse:min-h-11` like Back; the message rows' `row-name` and the zen strip's `zen-name` buttons are `pointer-coarse:min-h-6`

### Cosmetic

**VT-122 · The "Make an image of this scene" coachmark overlaps what sits above the composer**
- Page: the chat room · state: any first visit (empty localStorage) · viewports: all
- What: the pill is anchored to the composer's top-left and draws over whatever is directly above it:
  - at phone and phone-sm, the first line of a placeholder that wraps ("Message Ines Calder of the Salt Road…");
  - at tablet and laptop, the credit notice's bottom border, level with "Add API key · Top up";
  - the "Older scenes are condensed…" strip.
  No control is covered. The earlier note at line 923 ("covers no text") held only for the fixture's short character names.
- Capture: `credit-notice--tablet.png`, `openings--phone.png`
- Source: visual review · Component: the coachmark in `chat-image-mode.tsx`
- Status: open

### Harness notes

- **H-27 · Check (e) counts targets under a modal scrim.** On `long-press`, the condensed notice's "Details" and the context readout sit behind the sheet's backdrop. Because the sheet's rows fall within 24 px of them, they are flagged. They can't be tapped while the sheet is open, so this is not a product fault. A check (e) that skips elements under an `aria-modal` layer would clear it.
- **H-28 · Two known raster-noise cells.** Two back-to-back runs were byte-identical on 53 of 55 captures:
  - `base--laptop` differed by at most 3/255 on 28 px, in the portrait panel's thumbnail strip (the §4.4.1 WebP class);
  - `typing--phone-sm` differed by at most 2/255 on 4 px, at the frozen send-button spinner.
  9a's tolerance absorbs both.


## 2026-09-29 · session 8 — flow: chat panels

Captures: `.visual/flows/chat-panels/<state>--<viewport>.png`, 63 of them (13 states; `art-header` is below-`lg` only, so 12 × 5 + 3). The state inventory is the table at the top of `tests/visual/flows/chat-panels.spec.ts`. Machine checks flagged 12 captures, all `targets`: VT-123 (6), VT-124 (4 of the `sheet` rows) and harness recurrences (the rest, below). No console, overflow, request or navigation flags. The aborted context probe and the aborted image POST are dropped per shot by `expectFailed`.

### Degraded

**VT-123 · The chat scene chip is a ~16 px touch target**
- Page: the chat room with a tracked scene · state: flow user (a user-set scene) · viewports: tablet (the art header's title line), laptop (under the desktop header's title chip)
- Severity: **degraded** (the S6 class: caption-sized touch targets)
- What: `SceneChip` is 11 px text in a `rounded-full` button with no padding or min-height, and it sits right under the 44 px history chip / "+" (laptop) or beside the history trigger (tablet). Check (e) flags it on every laptop flow-user capture (`image-mode`, `image-result`, `image-pending`, `notices`, `notices-expanded`) and on `image-pending--tablet`. 6b saw the same element on a real chat and noted it under VT-032, but VT-032 was already fixed for the history triggers only, and the fake-backed crawl never renders a scene. This flow is the first fake-backed capture of it.
- Capture: `image-result--laptop.png` (under "Untitled chat"), `image-pending--tablet.png`
- Source: machine check (e) · Component: `src/app/chats/[id]/chat-header.tsx:444-457` (`SceneChip`). The fix is the VT-032 idiom, `pointer-coarse:min-h-6` (or `-my-2 min-h-11` with a hit box that doesn't grow the row).
- Status: fixed — `SceneChip` is `pointer-coarse:min-h-6` (the VT-032 idiom)

**VT-124 · The character sheet's footer and origin-idea links are caption-sized touch targets**
- Page: the chat room's character sheet · state: rich · viewports: phone-sm, phone, tablet, laptop (every touch viewport)
- Severity: **degraded** (S6 class)
- What: the sheet's "Open in editor →" footer link is `text-xs` with no padding (about 16 px tall), and it sits beside "Full details & prompt fields". At tablet, the origin-idea block's "Make more from this idea →" and "Edit idea" links are flagged too (adjacent, text-sized). The sheet is where touch users read the character, so these are its only exits.
- Capture: `sheet--tablet.png` (the footer and the "ORIGINAL IDEA" row), `sheet--phone-sm.png`
- Source: machine check (e) · Component: `src/app/chats/[id]/character-sheet.tsx:201-209` (footer), `src/components/creator/origin-idea.tsx` (the two links)
- Status: fixed — the footer link and both origin-idea links are `pointer-coarse:py-1` (24 px rows, like the app footer)

### Cosmetic

**VT-125 · After image mode, the composer clips its wrapped placeholder to one line**
- Page: the chat room · state: flow user · viewports: phone-sm, phone (where "Message <name>…" wraps)
- What: leaving image mode remounts the composer's `<Textarea>`, but the auto-grow effect runs only on `[draft]`, so the new element keeps its one-row height. At phone widths the placeholder wraps, and its second line ("Salt Road…") is cut in half until the user types. A fresh load of the same room grows it correctly (`notices--phone-sm.png`).
- Capture: `image-result--phone-sm.png`, `image-pending--phone.png` (the composer at the bottom)
- Source: visual review · Component: `src/app/chats/[id]/chat-panel.tsx:763-768` (the auto-grow effect; it also needs `image.active` in its deps, or a ref callback that sizes on mount)
- Status: open

### Recurs (existing IDs and harness notes)

- **H-27 (targets under an overlay).** `sheet` at phone and tablet flags the message rows' `row-name` buttons and the context readout behind the bottom sheet's backdrop. At laptop the sheet is the non-modal `lg` overlay (L2 by design), and the readout it covers is flagged against the sheet's own footer link. Neither can be tapped while the sheet is open.
- **H-8 (clipped `row-name`).** `history` at phone-sm and phone flags the topmost message's `row-name`, which is scrolled under the art header.
- **VT-122.** The coachmark shows on every first-visit capture here too (`art-header`, `zen` at phones).
- **H-28 (raster noise), two more cells.** Of 63 captures, 61 were byte-identical across two back-to-back runs. `image-result--desktop` differed by at most 2/255 on 77 px, inside the first freshly rendered result image. `art-header--phone` differed by at most 3/255 on 3 px. A third run pair showed `image-result--laptop` (at most 2/255 on 54 px, in the filmstrip thumbs) instead. All are the §4.4.1 decode class, and 9a's tolerance absorbs them.

## 2026-09-29 · session 8 — flow: studio

Captures: `.visual/flows/studio/<state>--<viewport>.png`, 65 of them (13 states × 5 viewports). The state inventory is the table at the top of `tests/visual/flows/studio.spec.ts`. Machine checks flagged 60 captures: `console` on every studio-room capture (H-9, Stripe's own iframe CSP), `requests` on the five `topup-card` rows (Stripe's hCaptcha logo, aborted inside Stripe's frame), and `targets` on the ten finder rows (see below). None is a new product fault. The deliberately aborted turn and image calls are dropped per shot by `expectFailed`.

### Degraded

**VT-126 · A new studio session can lose its first turn from the thread (opener vs first fetch race)**
- Page: `/studio/<characterRef>/<sessionRef>`, a session with no turns · state: flow user · viewports: any (seen at desktop, 1 in about 30 runs)
- Severity: **degraded** (the typed prompt vanishes from the thread; its image still lands in the canvas and library, and a reload shows the turn)
- What: `useStudioThread` fires `POST …/opener` on mount while SWR's first `GET /api/studio/sessions/<ref>` is in flight. When the opener answers first, its `mutate(cur => cur ? … : cur)` runs on an EMPTY cache (only `fallbackData` exists), writes `undefined`, and marks a mutation newer than the in-flight GET, so SWR discards the GET. The cache stays empty for the page's life: the opener text is lost (the fallback shows), and the first send's `mutate(cur => cur ? {…turns: [...cur.turns, turn]} : cur)` is a no-op. `runTurnImages` still runs, so the image appears everywhere except the thread. Seen in the server log as `POST …/opener` completing before `GET …/<ref>`. With the fake opener (instant) the order flips now and then; a real LLM opener takes seconds, so production hits it rarely, but a fast or cached opener would hit it often.
- Capture: none (the flow now holds the opener until the first GET answers, the order most loads have); the failing run's DOM is in the session log.
- Source: flow run failure · Component: `src/components/studio/use-studio-thread.ts` (the opener effect and every `cur ? … : cur` updater: update from `data` when the cache is empty, or await the first revalidation before the opener's mutate).
- Status: fixed — every cache edit in `use-studio-thread.ts` goes through `patchDetail`: an empty cache is patched from the SSR snapshot, and each patch re-reads until a GET has landed. Pinned by `use-studio-thread.race.test.tsx`

**VT-127 · The top-up sheet's card step puts "Pay" below the fold**
- Page: the studio's top-up sheet, card step · state: $0 flow user · viewports: phone-sm, phone, laptop, desktop (tablet, 1133 px tall, fits it)
- Severity: **degraded** (the step's only action is off-screen, with no cue that the sheet scrolls)
- What: the Payment Element's iframe is tall in this Stripe account's configuration (Dashboard-configured payment methods), and the CTA and "Back" follow it inside the modal's scroll body. At four viewports the capture shows the sheet filled by the masked Element and nothing else. The Element's height is Stripe's, so the fix is ours: a sticky footer for the CTA (the pattern the billing form would want too).
- Capture: `topup-card--laptop.png`, `topup-card--phone.png` (the Element is masked, the sheet is not)
- Source: visual review · Component: `src/components/studio/top-up-sheet.tsx` (`CardForm`)
- Status: fixed — the card step's error, Pay and Back sit in a sticky bar (`-bottom-4`, flush with the scroll body's visible edge) at the bottom of the Modal's scroll body, so Pay is always on screen and the Element scrolls under it; layout only, payment behaviour unchanged. Verified against the LIVE test-mode Payment Element (2026-10-04): it is 777 px tall at laptop and 933 px at phone-sm, Pay stays on screen, and the whole Element is reachable above the bar. That pass caught a 16 px strip of the Element showing under a `bottom-0` bar, which the stub's empty Element hid; `topup-card` now stands in 780 px and asserts the bar is flush

### Cosmetic

**VT-128 · The studio thread doesn't scroll a late "didn't finish" + Retry bubble into view**
- Page: a studio session · state: flow user, a turn whose image calls failed · viewports: phone-sm (the Retry chip is cut in half by the composer's edge)
- What: the thread pins to the bottom on `growthKey` (turn count + the sending/streaming text). The "This one didn't finish" bubble appears later, when the turn's pending count drops to 0, and changes none of those, so it can land partly below the fold.
- Capture: `image-retry--phone-sm.png`
- Source: visual review · Component: `src/components/studio/studio-thread.tsx:124-129` (count the retry bubbles, or `missing > 0 && pending === 0` turns, in `growthKey`)
- Status: open

**VT-129 · The studio composer doesn't grow with a multi-line draft**
- Page: a studio session · state: rich, a send that failed (the draft is restored) · viewports: phone-sm, phone, laptop, desktop
- What: the composer's `<Textarea rows={1}>` has `max-h-[160px]` but no auto-grow, so a restored two-line draft shows one line and the top half of the next ("river stones pinning the corners" cut through). The chat composer grows; this one only scrolls. VT-125's sibling.
- Capture: `send-failed--desktop.png`, `send-failed--phone-sm.png` (the composer)
- Source: visual review · Component: `src/components/studio/studio-composer.tsx` (the `Textarea`)
- Status: open

### Recurs (existing IDs and harness notes)

- **H-9 (Stripe's iframe CSP).** Every studio-room capture (50 rows): importing `@stripe/stripe-js` (not `/pure`) injects Stripe.js on module load, so `m.stripe.network`'s frame raises its own `style-src` violations on every room, not just in the card step.
- **H-27 (targets under an overlay).** `finder-mine` and `finder-community` at every viewport flag a "Try with …" starter link that the open listbox covers.
- **Item 20 / H-28 (raster noise).** Of 65 captures, 63 were byte-identical across two back-to-back runs. `streaming--phone-sm` and `send-failed--phone-sm` differed by at most 185/255 on 1,117 px: the rich session strip's ✓ count pills (open item 20), plus 2 px of the frozen send spinner on `streaming`.
- **H-29 · Stripe's test-mode "developer tools" badge.** Once the card step loads Stripe.js, test mode adds a counter badge in its own inline-styled iframe (`title="Stripe developer tools frame"`) that covers the composer's ✦ Top up. Live mode never shows it. The spec removes it with a `MutationObserver` init script; a future billing flow needs the same.

## 2026-09-29 · session 8 — flow: ideas / creator

Captures: `.visual/flows/ideas-creator/<state>--<viewport>.png`, 70 of them (14 states × 5 viewports). The state inventory is the table at the top of `tests/visual/flows/ideas-creator.spec.ts`. Machine checks flagged 3 captures, all `targets` (see below). No console, overflow, request or navigation flags. The deliberate 402s and the aborted deal are dropped per shot by `expectFailed`. No broken or degraded finding.

### Cosmetic

**VT-130 · The deal's network-failure notice says "not charged" twice**
- Page: `/ideas/<ref>` · state: a deal whose POST never reaches the server · viewports: all
- What: the notice reads "Couldn't reach the server — nothing was charged. You were not charged." `creatorNotice`'s fallback message already carries "nothing was charged", and `GenerationFailed` appends its own green "You were not charged." Changing either string is a copy change (D7).
- Capture: `deal-failed--desktop.png`
- Source: visual review · Component: `src/app/(app)/ideas/creator-states.tsx` (`creatorNotice`'s fallback), `src/components/images/image-states.tsx:54-57`
- Status: open

**VT-131 · The deal's 402 quotes a four-decimal hold next to "under $0.01 each"**
- Page: `/ideas/new` · state: a $0 user presses "See 6 suggestions first" · viewports: all
- What: the notice says "1 suggestion needs $0.0455 — you have $0.00", a few lines under "Suggestions are short pitches, under $0.01 each" and a button priced "~$0.04" for six. The figure is the server's one-card hold (`requiredMicro`, by design), printed by `usdFromMicro` at four decimals. It reads as a contradiction: one card "needs" more than six cost. The wording or the rounding is a copy decision (D7).
- Capture: `insufficient--phone-sm.png`, `insufficient--desktop.png`
- Source: visual review · Component: `InsufficientBalance` in `src/components/images/image-states.tsx`, fed by `requiredMicroOf` in `creator-suggestions.tsx` / `creator-spark.tsx`
- Status: open

**VT-132 · The deck bar's price is green on the primary blue**
- Page: `/ideas/<ref>` · state: a deck with picks · viewports: all
- What: "Create 6 characters · ~$0.47 →" prints the estimate in `text-success` directly on `bg-primary`, green on blue with low contrast. Spark's "Or create this character" button puts its price in a dark chip, which reads fine. The deck bar should match it.
- Capture: `suggestions--tablet.png`, `deal-failed--desktop.png`
- Source: visual review · Component: `src/app/(app)/ideas/creator-suggestions.tsx:478` (`RoughPrice` inside the primary button)
- Status: open

### Recurs (existing IDs and harness notes)

- **H-2 / H-27 (sticky chrome in a full-page PNG).** `suggestions-arriving` at phone-sm and phone, and `deal-failed` at phone, flag the deck's sticky bar: "Drop all" and "Create from my sentence instead". Both carry `pointer-coarse:min-h-11`. In a full-page capture the bar is drawn at its first-viewport position, over the card buttons (the same captures show the tab bar mid-page), so the targets are measured against cards they never overlap on a real screen. This is not a product fault.
- **Stand-ins, not findings.** `building` and `painting` show the finished portrait in the sidebar's "YOUR LATEST" tile, because the build under them really finished (the cast read is rewound in the browser; see the spec's table). `section-failed` prints its `FAKE_IMAGE_FAIL` marker in the idea sentence.

## 2026-09-29 · session 8 — flow: images

Captures: `.visual/flows/images/<state>--<viewport>.png`, 91 of them (17 states at every viewport, plus `viewer-sheet` and `lightbox-sheet` below lg). The state inventory is the table at the top of `tests/visual/flows/images.spec.ts`. Machine checks flagged 9 captures: `console` on the five `library-grid` rows (H-9), `targets` on three (see below), and `overflow` on `viewer-react--desktop` (VT-133). No request or navigation flags.

### Degraded

**VT-133 · The reaction palette runs off the right edge of the image rail**
- Page: `/images/<ref>` (a published image), and very likely the signed-in `/i/<id>` lightbox, which mounts the same rail and bar · state: rich · viewports: desktop (the fine-pointer popover; touch viewports get the bottom sheet)
- Severity: **degraded** (the palette's last glyph, 😶, sits past the viewport's right edge; reaching it takes a horizontal scroll the page shouldn't have)
- What: the desktop palette is `absolute bottom-full left-0` on the "+" button. In the 300 px rail the "+" sits after two count pills, about 220 px from the right edge, and the five-glyph palette is wider than that: `scrollWidth` 1495 against a 1440 viewport. Anchoring it to the right (`right-0`) when the button sits in the right half, or clamping it to the rail, fixes it.
- Capture: `viewer-react--desktop.png` (the page renders 1495 px wide)
- Source: `overflow` · Component: `src/components/community/reaction-bar.tsx:245-248` (the `role="menu"` popover)
- Status: fixed — the shared `ReactionBar` measures its open desktop palette and shifts it back inside the viewport (8 px gutter), so every mount (rail, lightbox, `/s`, `/c`, `/p`, tiles) is covered; `viewer-react` asserts the last glyph is fully in the viewport

### Cosmetic

**VT-134 · The image publish modal's preview caption starts with a bare "of"**
- Page: `/images/<ref>` (an unpublished image) → Publish · state: rich · viewports: all
- What: the preview beside the thumbnail reads "of Seraphina of the Ninth Archive" (`of {characterName}`), which looks like a word went missing. "Image of …" or just the name would read cleanly. It is a copy change (D7).
- Capture: `viewer-publish--tablet.png`
- Source: visual review · Component: `src/components/community/publish-image.tsx:383`
- Status: open

### Recurs (existing IDs and harness notes)

- **H-9 (Stripe's iframe CSP).** `library-grid` at every viewport: the studio room loads Stripe.js.
- **H-8 (labelled checkbox).** `viewer-publish` at phone-sm and phone flags the irreversibility modal's "I understand" checkbox, whose `<label>` is the 44 px target.
- **H-27 (targets under an overlay).** `viewer-share--phone-sm` flags the rail's "View public page →" link behind the share sheet's scrim.
- **H-2 (fixed chrome in a full-page PNG).** The My images captures at phone widths show the tab bar mid-page, and the portrait modal's scrim covers only the first viewport of `pending`.
- **H-28 (raster noise).** Of 91 captures, 89 were byte-identical across two runs. `library-grid--laptop` and `library-grid--tablet` differed by at most 2/255 on 1,819 and 74 px, inside the grid's lower thumbnails.

## 2026-09-29 · session 8 — flow: community

Captures: `.visual/flows/community/<state>--<viewport>.png`, 58 of them (12 states at every viewport, except `hero-viewer`, which is sm and up only). The state inventory is the table at the top of `tests/visual/flows/community.spec.ts`. Machine checks flagged 13 captures, all `targets` (see Recurs). No console, overflow, request or navigation flags.

### Degraded

**VT-135 · A failed comment post shows the browser's raw "Failed to fetch"**
- Page: `/c/<id>` (the page and the Discover overlay), and every other `Comments` mount (`/s`, `/i`, the image rail) · state: rich · viewports: all
- Severity: **degraded** (the typed text is kept and Post still works, but the only explanation is a browser-specific exception string: Chromium says "Failed to fetch", Safari says "Load failed")
- What: `comment-forms.tsx` falls through to `err instanceof Error ? err.message : "Couldn't post your comment. Try again."`, and fetch's network `TypeError` is an `Error`, so its message wins over the written fallback. The same catch shape sits in about a dozen community components: the remix, report and fork modals, the reaction bar, the favorite star, image controls, persona use/publish, and the character publish flow. One shared "network error → our sentence" mapping (the chat composer already says "The connection was interrupted…") fixes the class. It's a copy change in what the user reads (D7).
- Capture: `comment-error--desktop.png` (and every viewport)
- Source: visual review · Component: `src/components/community/comment-forms.tsx:129` (and the siblings listed)
- Status: fixed — `api-client` turns fetch's network `TypeError` into a `NetworkError` whose message is the app's existing "Couldn't reach the server — check your internet connection and try again." (`NETWORK_ERROR_MESSAGE`), so the comment composer and the ~46 other `err.message` sites read it; aborts pass through, and the draft is still kept

### Cosmetic

**VT-136 · The hero strip's "+N" counts the 24 loaded images, not the gallery's 26**
- Page: `/c/<id>` (the page and the overlay) · state: rich · viewports: tablet, laptop, desktop (the strip is `sm:` and up)
- What: the strip reads 3 thumbs + "+21", and its label says "View all 24 gallery images", while the Gallery heading below says 26 ("Showing the 24 newest of 26."). The viewer then pages 25 images (the portrait + 24). `heroImages` is built from `listGalleryImages` (the page's first 24), not from `galleryTotal`. Either count the total in the tile and the label, or say "24 newest".
- Capture: `hero-viewer--tablet.png` (the viewer's "5/25"), `overlay--desktop.png` (the "+21" tile)
- Source: visual review · Component: `src/components/community/character-hero-art.tsx:160-162`, `src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx:342`
- Status: open

### Recurs (existing IDs and harness notes)

- **H-21 (touch emulation dropped by a full-page capture), two consequences for flows.**
  - A JS pointer branch flips too. The reaction bar renders its touch sheet only while `useCoarsePointer()` is true, so the first full-page capture of the tall `/c` page re-rendered the open sheet as the fine-pointer popover, in the PNG and for the rest of the page. `react` is therefore taken FIRST and as a viewport shot (`shot(…, { viewportOnly: true })`), which keeps touch (a swatch probe: a viewport shot paints the `(pointer: coarse)` rule, a full-page shot doesn't).
  - The drop persists across navigations for the rest of the test, so a flow's later machine checks also run in mouse mode. H-21's "the machine checks are right" holds only up to a test's first tall full-page capture. That is why `comment-error` at phone-sm and phone (after the full-page `share` shot) flags the footer links that VT-033 fixed with `pointer-coarse:` padding.
- **H-8 (labelled radio / checkbox).** `report` at phone, tablet and laptop (a `h-4 w-4` radio in its `min-h-11` label); `publish-confirm` and `publish-agreed` at phone-sm, phone, tablet and laptop (the modal's "Let anyone generate…" and "I understand…" boxes in their labels).
- **H-2 (fixed chrome in a full-page PNG).** Every modal state on a tall page paints its scrim over the first viewport only, and the overlay's Discover underlay shows below it.
- **VT-039.** `publish-*` at phone-sm and phone show the `/characters` header split into "My / characters".

## 2026-09-29 · session 8 — flow: lists

Captures: `.visual/flows/lists/<state>--<viewport>.png`, 65 of them (13 states at every viewport). The state inventory is the table at the top of `tests/visual/flows/lists.spec.ts`. Every state is its own test (a fresh page), so every machine check ran under touch emulation (H-21 below). The machine checks flagged nothing: no console, overflow, request, target or navigation flags.

### Cosmetic

**VT-137 · The chats and stories search placeholders clip below desktop width**
- Pages: `/chats` (every tab), `/s` · state: rich (and every signed-in state; guest too on `/s`) · viewports: phone-sm, phone, tablet, laptop
- What: the placeholders are long sentences ("Search chats by character, title, or message…", "Search stories by title, description or character…"), and the box is full-width on a phone and `sm:min-w-[240px] sm:flex-1` beside two selects from `sm` up. They cut mid-word: "…title, (" at phone-sm, "…title, or" at tablet, "…description or char" at phone, "…descript" at tablet. The same class as VT-048's clipped placeholders. `/ideas` ("Search your ideas…") fits. A shorter placeholder ("Search chats", "Search stories"), with the fields in the accessible label, fixes it; that's a copy change (D7).
- Capture: `chats-sort--tablet.png`, `chats-time--phone-sm.png`, `stories-sort--phone.png`, `stories-time-empty--tablet.png`
- Source: visual review · Component: `src/app/chats/(index)/chats-view.tsx:202`, `src/components/community/stories-toolbar.tsx` (the `SearchField` placeholder)
- Status: open

### Recurs (existing IDs and harness notes)

- **H-21 (touch emulation dropped by a full-page capture).** The first version of this spec chained the states in three tests. At the touch viewports, each test's first shot was 42 device px taller than the rest (2,604 vs 2,562 at phone-sm): the later shots rendered and were checked in mouse mode. The spec now gives every state its own test, loading the URL the previous state left, so each capture's checks run in touch mode, as in the crawl. The PNGs still paint the mouse layout (H-21's own limit).
- **H-2 (fixed chrome in a full-page PNG).** The mobile tab bar paints mid-page, above the footer, at phone-sm, phone and tablet.

## 2026-09-29 · session 8 — flow: navigation & shells

Captures: `.visual/flows/navigation-shells/<state>--<viewport>.png`, 39 of them (11 states; the sidebar states are lg+ only, the More sheets below lg only, the rest at every viewport). The state inventory is the table at the top of `tests/visual/flows/navigation-shells.spec.ts`. Every state is its own test, and the sheet, rail-overlay and dialog states are viewport shots, so every machine check ran under touch emulation. The machine checks flagged nothing: no console, overflow, request, target or navigation flags.

No new findings. Reviewed and judged by design:
- The rail overlay at laptop (820 px tall) has no "YOUR LATEST" card while desktop (900 px) has one: the card is `[@media(min-height:56rem)]:flex` on purpose.
- The rail overlay floats over the chat room with no scrim; it closes on an outside click or Escape.
- The More sheets have no Discord row: `SocialIconLink` renders nothing without an invite URL, and the visual env sets none. The sidebar agrees.

### Recurs (existing IDs and harness notes)

- **H-2 (fixed chrome in a full-page PNG).** `not-found` at phone-sm, phone and tablet paints the tab bar mid-page, above the guest footer.

## 2026-09-29 · session 8 — flow: auth & onboarding

Captures: `.visual/flows/auth-onboarding/<state>--<viewport>.png`, 70 of them (14 states at every viewport). The state inventory is the table at the top of `tests/visual/flows/auth-onboarding.spec.ts`. Every state is its own test, and the consent modal is a viewport shot, so every machine check ran under touch emulation. The machine checks flagged nothing: no console, overflow, request, target or navigation flags.

### Cosmetic

**VT-138 · The onboarding "Day" select clips its placeholder at phone-sm**
- Page: `/onboarding` (the date-of-birth step) · state: a signed-in, not-onboarded user · viewport: phone-sm
- What: the three selects share `grid-cols-[1.4fr_0.8fr_1fr]`. At 360 px the Day column is too narrow for "Day" plus the chevron, so it reads "Da" with the "y" cut under the chevron. Phone (430) and up fit. A wider Day track (or `1fr_auto_1fr` with a min width), or less right padding on this select, fixes it.
- Capture: `onboarding-dob--phone-sm.png`
- Source: visual review · Component: `src/app/onboarding/onboarding-form.tsx` (the `dob-day` Select in the date grid)
- Status: open

Reviewed and judged by design:
- The consent modal at phone-sm is taller than the viewport, so its "By entering…" line sits below the fold. The overlay is `overflow-y-auto` and scrolls.
- `/two-factor` shows the full guest footer, and `/onboarding` the signed-in micro-footer: `AppFooter` keys on `signedIn`, and a two-factor-pending visitor has no session yet.
- The signed-in micro-footer on `/onboarding` keeps its 72 px tab-bar clearance below lg, although the page has no tab bar. That is `app-footer.tsx`'s documented trade-off ("over-reserving costs invisible blank space").


## 2026-09-29 · session 8 — flow: billing

Captures: `.visual/flows/billing/<state>--<viewport>.png`, 55 of them (11 states at every viewport). The state inventory is the table at the top of `tests/visual/flows/billing.spec.ts`. Every state is its own test, so every machine check ran under touch emulation. The machine checks flagged 2 captures: `targets` on `empty-overview@tablet` and `redeem-invalid@tablet`. Both are H-11 (below).

No new findings. Reviewed and judged by design:
- `load-failed` shows each card's own rule-13 failure: "Couldn't load your balance." (the figure reads "—"), "…spending summary." and "…recent activity.", each with its own Retry. The Add funds and Redeem cards stay usable, and the sidebar's Wallet row drops its figure rather than showing $0.00.
- `payments-expanded`: the seeded top-up opens to "No further detail." The fixture's ledger row carries no Stripe meta. A real top-up lists its payment intent and receipt.
- `topup-offers` at phone-sm wraps the long offer line to four lines inside its box. It reads cleanly.

### Recurs (existing IDs and harness notes)

- **H-11 (`targets` counts the fixed tab bar as a neighbour).** At tablet, on the two short $0 pages, the Recent-activity "Payments" link sits under the fixed tab bar at scroll 0. It is the same selector the crawl flags on `empty/billing@tablet`.
- **H-2 (fixed chrome in a full-page PNG).** The tab bar paints mid-page at phone-sm, phone and tablet.
- **S4 (hand-rolled scroll rows).** The settings tab strip at phone-sm starts mid-word ("onnection"), scrolled so the active Billing tab is in view.
