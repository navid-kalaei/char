# Visual-testing program — session prompts

Eight self-contained prompts, one per clean Claude Code session, run **in
order** (each builds on the previous session's output, which lives in the repo,
not in chat context). Copy the fenced block verbatim. `CLAUDE.md` auto-loads in
every session, so repo conventions don't need restating.

Each title carries a **Model / Thinking / Mode** line: which model to select
(`/model`), what thinking effort, and whether to start in **plan mode**
(shift+tab — review the plan before any code) or **delegate** (paste and let it
run). Every prompt ends by checking its own box in the tracker below, so the
tracker stays accurate without you bookkeeping.

Progress tracker — check off as each session lands:

- [x] 1. Program doc & decisions
- [x] 2. Fixture accounts & seed script
- [ ] 3. Playwright + Phase 1 crawl + contact sheet
- [ ] 4. Triage review
- [ ] 5. Fix rounds (repeatable)
- [ ] 6. Flow specs with pinned states (repeatable, one flow per session)
- [ ] 7. Baselines & CI (Phase 3)
- [ ] 8. Real-device checklist & process wiring

---

## Prompt 1 — Program doc & decisions

**Model:** Opus 5 · **Thinking:** high · **Mode:** delegate — doc-only session,
nothing risky to approve; the prompt already pins the decision framework.

```text
I'm starting a visual-regression testing program for this app: mechanical
screenshots of every page and UI state at a fixed set of viewports, reviewed by
diffing, replacing manual responsive testing. This session produces ONE
deliverable: `docs/testing/visual-regression.md`, the program's decision record.
No test code yet.

Read first: docs/architecture/ui-url-inventory.md §2 (the page inventory the
crawler will consume) and docs/feature-playbook.md.

Write the doc with these sections, making each decision by inspecting the
codebase, not by assumption:

1. VIEWPORT SET. Grep src/ for the Tailwind responsive prefixes actually used
   (sm:/md:/lg:/xl:/2xl:) and any raw media queries in globals.css, and check
   whether the Tailwind theme customizes breakpoints. Pick ONE representative
   viewport per breakpoint bucket plus one just BELOW the smallest breakpoint —
   aim for 4 total, e.g. small phone / phone / tablet portrait / desktop.
   Record a table: name, width×height, which breakpoint bucket it represents,
   why. Note that the app uses useCoarsePointer and dvh in the chat/mobile
   shells — record that phone viewports must emulate a mobile device (touch,
   devicePixelRatio, UA), not just a narrow window.

2. AUTH-STATE MATRIX. States: guest (logged out — the guest sidebar shell),
   onboarded user with rich content, onboarded user with ZERO content (empty
   states), admin (2FA-enrolled). For each, list which page groups from
   ui-url-inventory §2 get crawled in that state. Public pages get guest AND
   rich-user passes (different shells). Skip authed-not-onboarded and minor
   states — those are redirect gates covered by other suites, not layouts.

3. THEME. Accent theming is currently parked (GENDER_THEMING_ENABLED off in
   lib/auth/demographics.ts — everyone gets the default blue). Record: single
   theme today; if gender theming un-parks, the accent themes become a capture
   dimension on a representative page subset, not the full matrix.

4. DETERMINISM RECIPE. The exact reproducible-run setup: dedicated app server
   on its own port with an isolated NEXT_DIST_DIR (NEVER the running dev
   server — see CLAUDE.md dev-server etiquette; copy the boot pattern from
   scripts/e2e-smoke.mjs), CHAR_FAKE_INFERENCE for LLM output, how image
   generation is faked (find the existing seam; if none, note that Playwright
   page.route() interception of the provider call is the fallback), Stripe
   test mode, the two fixture accounts (name them visual-rich and visual-empty;
   they're created in a later session), fonts loaded before capture
   (document.fonts.ready), animations disabled (toHaveScreenshot does this;
   the crawl must match), reduced motion emulated.

5. MASK LIST. Selectors/regions excluded from comparison because they're
   nondeterministic: user avatars, generated images, relative timestamps (find
   the component(s) rendering src/lib/relative-time output and give real
   selectors — add a data-testid or shared class if none exists), anything
   else you find (unread badges, live counters). Keep it short: masks hide
   bugs inside the masked box, so prefer deterministic seed data over masking
   wherever possible.

6. BASELINE ENVIRONMENT. Screenshot baselines are OS-specific (font rendering
   differs macOS vs Linux). Decide and record: baselines are generated and
   compared ONLY inside a pinned Linux Playwright docker container (the
   mcr.microsoft.com/playwright image, version pinned), locally via Colima and
   in CI — a macOS-host run may EXECUTE tests but never writes baselines.

7. STORAGE & LAYOUT. Where specs live (tests/visual/), where baselines live
   and that they're committed to git (revisit LFS only if the repo bloats),
   where crawl output / contact sheets go (a gitignored artifacts dir), the
   npm script names the later sessions will create (test:visual:crawl,
   test:visual, test:visual:update, visual:report).

8. TRIAGE RUBRIC. Three severities for reviewing screenshots — broken
   (content clipped/overlapping/unreachable, action unusable), degraded
   (usable but clearly wrong: cramped, misaligned, overflow-scrolled),
   cosmetic — with one example each.

Then link the new doc from docs/README.md's index. Definition of done: doc
written, decisions grounded in actual grep/inspection results (quote the
breakpoints you found), docs index updated, nothing else changed. Finally,
check off "1. Program doc & decisions" in the tracker at the top of
docs/testing/visual-testing-prompts.md.
```

---

## Prompt 2 — Fixture accounts & seed script

**Model:** Sonnet 5 · **Thinking:** high · **Mode:** delegate — additive script
following existing `scripts/` conventions; the doc from prompt 1 constrains it.

```text
Read docs/testing/visual-regression.md first — this session builds the fixture
layer it specifies.

Goal: an idempotent seed script, scripts/seed-visual-fixtures.ts (following the
existing conventions in scripts/ — note scripts/ is typechecked and linted like
src/, run npm run typecheck), that creates three dev accounts with STABLE,
deterministic content so every screenshot run sees identical pages:

- visual-rich: onboarded, with content on every surface — several characters
  (including one with maximum-length name and description, and one with
  minimum/short everything — long-content stress data is the point, real
  layout bugs come from real data widths), chats with both very long and
  one-line messages (use CHAR_FAKE_INFERENCE so replies are deterministic and
  free), generated images (via the fake image seam — never a paid provider
  call), personas, lorebooks if cheap. Crucially, PUBLISHED content: at least
  one published character, story, persona, and several published images, so
  the public surfaces (/, /i, /t/<tag>, /c/<id>, /s/<id>, /p/<id>,
  /u/<handle>) have stable content for the guest crawl. Give it a fixed
  @handle. Wallet: a fixed test balance so billing surfaces render non-zero.
- visual-empty: onboarded, handle set, ZERO content — this account exists to
  screenshot every empty state (/chats, /images, /studio, /inbox, wallet at
  $0, etc.).
- visual-admin: role=admin AND 2FA-ENROLLED. Both halves are required —
  requireAdmin/withAdmin gate on admin + 2FA together (CLAUDE.md security rule
  4), so an un-enrolled admin gets bounced and all 20 /admin/* pages go
  uncaptured. Check how npm run test:2fa provisions an enrolled admin and
  reuse that, storing whatever the crawl needs to satisfy the second factor
  (the TOTP secret, so a session can be minted headlessly) in the manifest.
  Seed enough admin-visible data that /admin/users, /admin/moderation and
  /admin/analytics render populated tables rather than empty ones — the
  analytics chart BODIES are masked (they slide with a relative range window),
  but the surrounding cards, tabs and axes are diffed and need real content
  behind them.

Requirements:
- DETERMINISM (visual-regression.md §4.3 — these four are what make screenshots
  stable; get them wrong and baselines expire on their own):
  (a) every seeded row carries an ABSOLUTE, fixed timestamp at least 8 days in
      the past. formatRelativeTime (src/lib/relative-time.ts) calls Date.now()
      directly from 22 call sites and there is no shared component to hook, but
      past 7 days it falls through to a fixed toLocaleDateString — so old seed
      data is deterministic with zero masking. Anything seeded "now" renders
      "5m ago" and drifts every run.
  (b) seed the published-character pool so Discover's SPOTLIGHT POOL HAS
      EXACTLY ONE MEMBER. (public)/(discover)/page.tsx picks
      spotlightPool[floor(nowMs() / MS_PER_DAY) % spotlightPool.length] — the
      hero rotates every calendar day, so a multi-member pool makes the "/"
      baseline expire nightly. Pool of one → modulo always 0.
  (c) set lastActiveAt far in the past on every seeded user, so
      admin/users/page.tsx's ONLINE_WINDOW_MS check renders a stable "offline"
      instead of flipping mid-crawl.
  (d) verify all three by running the seed, waiting, and re-rendering — not by
      reading the code.
- Idempotent: re-running converges to the same state (upsert or
  delete-and-recreate under the fixture users), safe to run repeatedly.
- Deterministic IDs where the schema allows (fixed short_ids/handles) so crawl
  URLs are stable across reseeds; where not possible, the script prints a JSON
  manifest of the URLs/ids it created to a known path the crawler will read.
- Credentials via env or a documented dev-only constant — check how the
  existing dev browse account is provisioned and match that pattern.
- These users are PERSISTENT fixtures, not per-test residue — confirm
  npm run test:db-residue stays green with them present (they're alive users);
  if anything trips, fix per docs/operations/test-db-hygiene.md rather than
  weakening the check.
- Do NOT touch the running dev server; the script talks to the dev database
  directly or boots its own server per the determinism recipe.

Verify: run the seed twice, then confirm via direct DB queries (or a quick
server boot) that both accounts and the published content exist and the second
run changed nothing. Document the invocation and the manifest path in
docs/testing/visual-regression.md. Report honestly what's seeded vs skipped.
Finally, check off "2. Fixture accounts & seed script" in the tracker at the
top of docs/testing/visual-testing-prompts.md.
```

---

## Prompt 3 — Playwright + Phase 1 crawl + contact sheet

**Model:** Fable 5 · **Thinking:** high · **Mode:** plan mode first — the
biggest infra build of the program; approve the config/auth/boot structure
before code, because every later session inherits it.

```text
Read docs/testing/visual-regression.md first — it holds the viewport set,
auth-state matrix, determinism recipe, and mask list this session implements.
Also read docs/architecture/ui-url-inventory.md §2 (the page list) and
scripts/e2e-smoke.mjs (the existing pattern for booting an isolated test
server).

Goal: Playwright installed and a Phase 1 "screenshot crawl" — every page from
the inventory, at every viewport, in every applicable auth state, dumped as
PNGs plus an HTML contact sheet for human review. NO assertions yet (that's a
later phase); this phase only captures.

Build:
1. Install @playwright/test as a devDependency (+ npx playwright install
   chromium). Chromium only for now. PIN IT EXACT — no caret — because §6 of
   the doc requires the mcr.microsoft.com/playwright image tag to equal this
   version (a browser-binary mismatch is a silent rendering difference). Then
   fill in BOTH literals in §6 rule 1 of visual-regression.md: the version and
   the full image tag.
2. playwright.config.ts with one project per viewport from the doc — phone
   viewports use Playwright's device descriptors (touch + DPR + mobile UA),
   not just a width. Globally: reducedMotion 'reduce' (load-bearing — the
   Discover hero's @utility animate-aura genuinely branches on it),
   colorScheme 'dark', locale 'en-US' and timezoneId 'UTC' (formatRelativeTime's
   fallback calls toLocaleDateString(undefined, …), so an unpinned locale
   reformats every seeded date).
3. Global setup that (a) boots the app on an isolated port with isolated
   NEXT_DIST_DIR and the fake-seam env from the determinism recipe — note
   SENTRY_DSN is boot-REQUIRED (src/lib/observability-gate.ts refuses to start
   without a reachable backend), so pass CHAR_ALLOW_NO_OBSERVABILITY=1 unless
   .env.local already carries a working DSN, (b) runs
   the fixture seed (scripts/seed-visual-fixtures.ts) or verifies it, (c) logs
   in once per auth state (guest = none, visual-rich, visual-empty, admin —
   reuse the dev browse-account provisioning pattern; note admin needs a
   2FA-enrolled dev admin, check how test:2fa provisions one) and saves each
   as a Playwright storageState file (gitignored).
4. tests/visual/crawl.urls.ts — the crawl manifest: an array of
   { name, path, states } derived from ui-url-inventory §2 plus the seed
   manifest for dynamic ids (/c/<short> etc.). Include the interesting query
   variants the inventory documents (e.g. a non-default ?sort= or ?tab= per
   page, one junk-param fallback case). Put a header comment: this list must
   be updated when ui-url-inventory §2 changes.
5. Add data-visual="volatile" to the THREE elements in the doc's §5 "actually
   masked" table (the unread badge in components/app-nav.tsx — BOTH mounts,
   the sidebar bell and the mobile chrome; the "member for N days" line in
   admin/users/[userId]/user-activity.tsx; the range-relative chart/table
   BODIES under admin/analytics — chrome, tabs, axes and legends must stay
   diffable). One shared selector [data-visual="volatile"] is the whole mask
   list; do not grow it without first proving seed data can't fix the case.
6. The crawl spec: for each URL × applicable state, navigate, wait for
   HYDRATION (not just networkidle — useCoarsePointer's getServerSnapshot()
   returns false, so the SSR HTML is always the desktop/hover branch and a
   phone shot taken pre-hydration captures the wrong UI; wait on an element
   that only exists post-hydration) AND document.fonts.ready, pass
   animations: 'disabled' explicitly (toHaveScreenshot defaults to it, so the
   crawl must match or the two phases disagree), apply the mask list by hiding
   those elements (CSS visibility, since plain screenshot() masking differs
   from toHaveScreenshot masks — keep one shared mask helper both phases will
   use), take a FULL-PAGE screenshot named <state>/<name>--<viewport>.png into
   the gitignored artifacts dir. A page that 404s/redirects unexpectedly is
   recorded as a failure row, not silently skipped. Crawl /inbox LAST in the
   rich pass — (app)/inbox/page.tsx calls markAllRead() in its own render, so
   visiting it early zeroes the bell badge on every page captured after it.
7. scripts/visual-contact-sheet.mjs: builds a single static HTML page from the
   artifacts dir — rows = pages, columns = viewports, grouped by auth state,
   each cell the image scaled down and click-to-open. No dependencies.
8. npm scripts: test:visual:crawl (boot + crawl), visual:report (contact
   sheet). Wire nothing into CI yet.
9. Wire the new tests/ tree into the nets that already cover src/ and scripts/:
   add tests/**/*.ts to npm run typecheck (tsconfig.scripts.json or its own
   project) and to the type-aware lint block in eslint.config.mjs. CLAUDE.md
   records the exact hole this closes — scripts/ once sat outside both, so a
   suite could type-drift against the store it tested and stay green. Mirror
   the same two carve-outs test files get (no-unsafe-* off, no-non-null-
   assertion off; no-explicit-any still applies). Also add ONE .gitignore line
   for the artifacts dir (.visual/) plus the storageState files — do NOT reuse
   the existing screenshots/ entry, it has other writers and a shared
   artifacts dir makes "delete everything and re-run" dangerous.

Constraints: never touch a running next dev; no paid provider calls (fakes
only); typecheck + lint clean; the crawl must be re-runnable back-to-back with
byte-similar output (spot-check by running twice and diffing a few PNGs —
report any nondeterminism you couldn't eliminate and add it to the doc's mask
list).

Definition of done: full crawl green across all states/viewports, contact
sheet opens locally, docs/testing/visual-regression.md updated with the exact
run commands. Report page count × viewport count actually captured. Finally,
check off "3. Playwright + Phase 1 crawl + contact sheet" in the tracker at
the top of docs/testing/visual-testing-prompts.md.
```

---

## Prompt 4 — Triage review

**Model:** Opus 5 · **Thinking:** medium · **Mode:** delegate — review-only,
writes one findings doc, touches no code.

```text
Read docs/testing/visual-regression.md (the triage rubric section), then run
the Phase 1 crawl: npm run test:visual:crawl && npm run visual:report.

This session is REVIEW-ONLY — do not fix anything.

Go through every captured screenshot (Read the PNGs directly — go
state-by-state, page-by-page, comparing the viewports of the same page side by
side). For each visual problem found, record: page + URL, auth state,
viewport(s) affected, severity per the rubric (broken / degraded / cosmetic),
a one-line description of what's wrong, and — where you can tell from the
codebase — the likely component/file responsible.

Pay particular attention to: horizontal overflow (any page whose body scrolls
sideways), clipped or truncated text at phone width, the guest sidebar vs
signed-in sidebar, empty-state pages from visual-empty (do they render a real
empty state or a broken/blank one), the maximum-length-content character from
the seed (name/description overflow), grids at tablet width, and fixed-px
containers that stop fitting at the small-phone viewport.

Deliverable: docs/testing/visual-triage-<today's date>.md — findings ranked
broken first, then degraded, then cosmetic, each with its screenshot filename
so the next session can look at exactly what you saw. End with a short
"suspected systemic causes" section (e.g. "N findings trace to hardcoded
width on X") so fixes can hit root causes instead of symptoms. Finally, check
off "4. Triage review" in the tracker at the top of
docs/testing/visual-testing-prompts.md.
```

---

## Prompt 5 — Fix rounds (repeatable — run until the triage doc is drained)

**Model:** Opus 5 · **Thinking:** high · **Mode:** delegate — root-cause CSS/
layout fixes with re-crawl verification; switch to plan mode only if a round's
top finding demands restructuring a shared shell/component.

```text
Read the newest docs/testing/visual-triage-*.md. This session fixes the top
<N — I'll say how many, default 5> findings ranked broken-first, root-cause
style.

For each finding, in order:
1. Look at the referenced screenshot(s) so you see the actual failure.
2. Find the root cause. Before editing, check whether the same pattern (same
   hardcoded value, same component, same layout idiom) appears elsewhere —
   the app shell is mounted in EIGHT places and shared components repeat; fix
   the shared source, not one call site. Prefer removing a hardcoded px in
   favor of intrinsic sizing / existing layout primitives over adding new
   breakpoint overrides.
3. Re-crawl JUST the affected pages/viewports (add a filter arg to the crawl
   if it doesn't have one yet) and view the before/after screenshots to
   confirm the fix — at ALL viewports, not only the one that was broken.
4. Mark the finding fixed in the triage doc with a one-line note.

Constraints: typecheck + lint clean; don't restructure components beyond what
the fix needs; if a finding turns out to be by-design or wrong, mark it
"won't fix — <reason>" in the triage doc instead of forcing a change.

Report per finding: what the root cause was, what was changed, verified at
which viewports, and anything that also fixed other findings for free.
Finally: if the triage doc now has NO open broken or degraded findings left,
check off "5. Fix rounds" in the tracker at the top of
docs/testing/visual-testing-prompts.md; otherwise leave it unchecked and say
how many findings remain.
```

---

## Prompt 6 — Flow specs with pinned states (repeatable — one flow per session)

**Model:** Opus 5 · **Thinking:** medium · **Mode:** delegate — the pinning
mechanics are fully prescribed below; it's scripted clicking, not architecture.

```text
Read docs/testing/visual-regression.md first. This session adds a Phase 2
visual FLOW spec: scripted interactions that pin transient/stateful UI a
page-load crawl can't see, screenshot each state at every viewport, in the
same deterministic harness as the crawl (same config, auth storageStates, mask
helper, artifacts dir; extend the contact sheet to include flow shots).

The flow for THIS session: <FLOW — pick the next unchecked one below>.

- [ ] chat room — /chats/<id> from the seed: base state; THINKING state
      (send a message while holding the reply route with page.route() so the
      pending/thinking UI stays up indefinitely — release before teardown);
      ERROR state (route.abort() the same call — the failure must render as
      its own state per fragility rule 13, screenshot proves it); the
      art-header mobile viewport; each drawer/panel open (character panel,
      settings drawer); a LONG thread scrolled mid-way; the swipe/regenerate
      affordance visible.
- [ ] studio — /studio: idle; reply THINKING (held route); streaming-done;
      zero-balance queue banner (seed or force the $0 state — visual-empty);
      the in-sheet payment/top-up sheet open (Stripe test mode); the
      reference/img2img UI state.
- [ ] images — /images grid with filters applied; the private viewer
      /images/<ref> with the FILMSTRIP, including filmstrip scrolled; the
      public gallery /i with a non-default sort; the lightbox open over
      /c/<id>; image page /i/<id> with comments.
- [ ] navigation & shells — guest sidebar; signed-in sidebar expanded and
      collapsed; the RAIL variant (in a chat room) with its overlay expansion
      open; mobile drawer open; a user-menu/dropdown open — INCLUDING the
      overlapping-dropdowns case (open a dropdown over another popover/drawer
      and screenshot the stack; z-index bugs are exactly what this catches).
- [ ] onboarding & auth — sign-in and sign-up forms including a
      submitted-with-errors state; the onboarding handle form including its
      "check unreachable but still submittable" state (route.abort() the
      availability check — fragility rule 13's worked example); the consent
      modal.
- [ ] billing — the user billing dashboard from visual-rich; the empty/$0
      dashboard from visual-empty; a top-up sheet through Stripe TEST mode
      with named test tokens only; the promo/receipt surfaces if cheap to
      reach.

Mechanics: pinned states use page.route() hold (never fulfill) for
loading/thinking, route.abort()/500 for error states, and clicks for
open-drawer/dropdown states — never sleeps or timing luck. Screenshot names:
flows/<flow>/<state>--<viewport>.png. Structure the spec so each state is a
test.step with a comment table at the top of the file: state → how it's
forced. That comment IS the state inventory — no separate doc.

Definition of done: the flow's spec runs green at all viewports, its shots
appear in the contact sheet, back-to-back runs are byte-similar, and you
check the flow off this list in docs/testing/visual-testing-prompts.md.
If that was the LAST unchecked flow, also check off "6. Flow specs with
pinned states" in the tracker at the top of the same file. Report which
states you could NOT pin deterministically and why.
```

---

## Prompt 7 — Baselines & CI (Phase 3)

**Model:** Fable 5 · **Thinking:** high · **Mode:** plan mode first — it wires
CI/deploy surfaces where a wrong placement violates the runner rules; approve
the CI placement and container strategy before it edits workflows.

```text
Read docs/testing/visual-regression.md (especially the baseline-environment
decision) — this session converts the capture-only visual suite into a real
regression gate.

1. Convert the crawl spec and every flow spec from raw screenshot() capture to
   expect(page).toHaveScreenshot() with a small maxDiffPixels/maxDiffPixelRatio
   tolerance (pick a value, record it and why in the doc), using the shared
   mask helper via toHaveScreenshot's mask option.
2. Baselines are generated ONLY inside the pinned Linux Playwright docker
   image per the doc's decision (container runtime is Colima). Create
   npm run test:visual:update that runs the suite with --update-snapshots
   inside that container, and npm run test:visual that compares inside the
   same container. A bare-macOS run must refuse to write baselines so nobody
   pollutes them — guard on a marker only the container sets (an explicit
   VISUAL_IN_CONTAINER=1 from the entrypoint, or the image's own
   PLAYWRIGHT_BROWSERS_PATH), not on process.platform alone. Run the container
   with --ipc=host (Chromium OOMs in the default 64 MB /dev/shm).
3. Commit the generated baselines. Measure the repo size BEFORE and AFTER that
   commit and RECORD BOTH NUMBERS in visual-regression.md §7, replacing the
   open item that asks for them — the "revisit LFS only if the repo bloats"
   decision needs a number behind it, not an adjective. Only propose LFS if
   it's genuinely large.
4. CI wiring — respect the CLAUDE.md CI/CD rules: NOTHING PR-triggered ever
   runs on the self-hosted runner. Wire test:visual into the same place the
   DB suites run (see scripts/ci-db-suites.mjs and how ci:local mirrors CI —
   keep any suite list single-sourced), or as a step on the staging
   auto-deploy pipeline — inspect the existing workflows and pick the
   placement that follows the established pattern, and say which you chose
   and why. Diff artifacts (actual/expected/diff PNGs) must be uploaded on
   failure so a red run is reviewable without rerunning locally.
5. Document the two workflows in docs/testing/visual-regression.md:
   (a) unintended diff → it's a regression, fix the code; (b) intended visual
   change → run test:visual:update, review the baseline diff in the PR like
   code. Add a line to docs/feature-playbook.md's verification step: UI
   changes run npm run test:visual.

Definition of done: test:visual green in the container from a clean checkout,
a deliberately-introduced 1px layout change makes it fail with a readable
diff artifact (do this experiment and revert it), CI wiring in place, docs
updated. Report the experiment's result honestly. Finally, check off
"7. Baselines & CI (Phase 3)" in the tracker at the top of
docs/testing/visual-testing-prompts.md.
```

---

## Prompt 8 — Real-device checklist & process wiring

**Model:** Sonnet 5 · **Thinking:** medium · **Mode:** delegate — docs and
gitignore housekeeping only.

```text
Read docs/testing/visual-regression.md. This final session covers what
emulated-viewport screenshots structurally CANNOT catch, and wires the program
into the normal dev process.

1. Write docs/testing/device-checklist.md — a short (one page max) manual
   checklist for a real iPhone (Safari) pass, run before releases, covering
   only what emulation misses: dvh behavior when the URL bar collapses;
   on-screen keyboard pushing the chat/studio composer; safe-area insets on
   notched devices; scroll-locking behind open drawers/modals (background must
   not scroll); momentum/touch scrolling in the filmstrip and gallery;
   pinch/double-tap in the image lightbox; tap targets in the icon rail; the
   consent modal and payment sheet on a real viewport. Each item: where to go,
   what to do, what "pass" looks like. Add a tablet (iPad Safari) mini-section
   for the same drawers + split-ish widths.
2. Skim the visual specs and the checklist for gaps: anything in the flows
   list that only fails on real touch hardware should be ON the checklist;
   anything on the checklist a viewport screenshot would actually catch should
   instead be a spec. Reconcile.
3. Process wiring: confirm docs/feature-playbook.md tells feature work to
   (a) add new pages to tests/visual/crawl.urls.ts, (b) add new UI states to
   the relevant flow spec, (c) run test:visual — add whichever lines are
   missing. Link both testing docs from docs/README.md. Update the CLAUDE.md
   Tests section with one line naming test:visual and where its docs live.
4. Housekeeping: confirm the artifacts dir and storageState files are
   gitignored, the triage docs from the fix rounds are either drained or their
   remaining items copied into a single open-items list at the bottom of
   visual-regression.md, and dead intermediate files are removed.

Definition of done: checklist doc written, playbook + docs index + CLAUDE.md
updated, no stray untracked artifacts. Report anything from earlier sessions
left deliberately unfinished. Finally, check off "8. Real-device checklist &
process wiring" in the tracker at the top of
docs/testing/visual-testing-prompts.md.
```

---

## Notes

- Prompts 5 and 6 are **repeatable**: run 5 until the triage doc is drained,
  run 6 once per flow (six flows listed). Everything else is one session.
- Fixture accounts must be **reseeded** whenever seed content changes —
  baselines and seeds version together; a seed change is a baseline update.
- If gender accent theming ever un-parks, add a theme dimension to a
  representative page subset (decision recorded in prompt 1's doc).
