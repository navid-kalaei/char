# Visual-testing program — session prompts

**What running these gives you:**
- Every page and every pinned UI state is screenshotted at a fixed set of phone, tablet and desktop viewports, in four auth states.
- Each capture is also checked by machine for layout faults.
- The screenshots are triaged, then the faults are fixed.
- The approved screenshots become a CI gate that fails on any unintended visual change.
- A short real-device checklist covers what emulation can't see.

**How to run them:**
- Use one clean Claude Code session per prompt, run in tracker order, and paste the fenced block verbatim.
- Every block is self-contained:
  - It carries the full program context.
  - It checks that the sessions it depends on actually landed, and stops if they didn't.
  - It hands off only through the repo (the tracker below plus the Session log at the end of `visual-regression.md`), never through chat. Nothing from a previous chat is needed.
- The **Model / Thinking / Mode** line under each title says which model to pick (`/model`), what thinking effort to use, and whether to start in **plan mode** or **delegate**.
  - Plan mode: press shift+tab and approve the plan before any code.
  - Delegate: paste the prompt and let it run.
- Three prompts are repeatable:
  - 6a runs once per state group (4 groups).
  - 7 runs until the triage doc has no open broken or degraded findings.
  - 8 runs once per flow (10 flows).
  - Each repeatable prompt has its own checklist inside its block. Tick the tracker item only when that checklist is complete.

**Running them unattended:**
- `scripts/visual-program.mjs` runs the whole sequence without you.
  - It runs each prompt in a fresh headless Claude Code session, with the model, effort and mode from the line under its title.
  - It follows the dependency table in Notes, and loops the repeatable prompts.
  - Plan-mode prompts get their plan approved by a separate reviewer session.
  - It checks that every session ticked its item and committed its work.
  - It stops and notifies you only when something needs you.
- `docs/testing/visual-decisions.md` holds your standing answers to the questions the sessions raise, and your answers to anything they escalate.
- How to run it is under "Running the orchestrator" in Notes at the end of this file.

**Money:**
- Stripe is test mode only.
- The wallet gate runs even when inference and images are faked. Sessions that send, generate or build (4b, 6b, 8) fund a *throwaway* user through the real test-mode top-up path, using the Stripe CLI. The recipe is inside those blocks.
- Real provider spend happens only in 6b, which has a hard $5 cap.
- The persistent fixture accounts are never spent from or topped up, because their balance is on screen.

Progress tracker — each session ticks its own box:

- [x] 1. Program doc & decisions (2026-08-27)
- [x] 2. Fixture accounts & seed script (2026-08-27)
- [x] 3a. Server helper & dedicated database (2026-09-27)
- [x] 3b. Display clock (2026-09-27)
- [x] 4a. Nondeterminism sweep & real-shaped fake images (2026-09-27)
- [x] 4b. Flow users, funding & contract update (2026-09-27)
- [x] 5a. Playwright, crawl capture & determinism proof (2026-09-28)
- [x] 5b. Machine checks, contact sheet, drift guard & hook wiring (2026-09-28)
- [x] 6a. Triage review (repeatable, one state group per session) (2026-09-28)
- [x] 6b. Real-content pass (2026-09-29)
- [x] 7. Fix rounds (repeatable) (2026-09-29)
- [x] 8. Flow specs with pinned states (repeatable, one flow per session) (2026-09-29)
- [x] 9a. Baselines & the local gate (2026-10-01)
- [x] 9b. CI wiring (2026-10-01)
- [x] 10. Real-device checklist & process wiring (2026-10-01)

---

## Sessions 1–2 — done, do not re-run

- **Session 1** wrote `docs/testing/visual-regression.md`, the decision record. It covers viewports, the auth matrix, the determinism recipe, the mask list, the baseline environment, storage layout and the triage rubric.
- **Session 2** shipped `scripts/seed-visual-fixtures.ts` (`npm run seed:visual`). It seeds three accounts, `visual-rich`, `visual-empty` and `visual-admin` (TOTP-enrolled). Its manifest `.visual/fixtures.json` carries credentials, the TOTP secret and every canonical URL.

Re-running either prompt would overwrite that work. Sessions 3a–4b bring both up to date with the app as it is now, after about 530 commits since 2026-08-27.

---

## Prompt 3a — Server helper & dedicated database

**Model:** Fable 5.1 · **Thinking:** high · **Mode:** plan mode. Every later session boots through this helper, so approve its shape first.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (3a)
Sessions 1–2 (2026-08-27) wrote the contract and the seed. Today the seed
boots its own server with its own env, a later crawl would boot another, and
both use the shared dev database. Build ONE visual-server helper and ONE
dedicated database, so every later session renders against the same
environment and the same data.
No clock work (that is session 3b) and no Playwright.

PRECONDITION
Run `npm run seed:visual` once and note the outcome. It boots its own server
on port 3186. If it fails against today's schema, repairing it is step 0.

1. ONE VISUAL SERVER.
   Extract one boot helper that the seed uses now and the crawl uses later.
   - Base it on bootServer/waitForServer in scripts/e2e-smoke.mjs.
   - Port: a free one in the unused 3200 range, with a VISUAL_PORT override.
     The seed's 3186 is shared by three other suites.
   - NEXT_DIST_DIR=.next-visual, wiped before every boot. It holds
     unstable_cache data: Discover and story reaction totals are cached for
     300 s, so a stale dist dir renders pre-seed numbers.
   - The helper sets every value below explicitly. PROVE each one wins over
     .env.local by rendering, not by reading config.
     · CHAR_FAKE_INFERENCE=1, CHAR_FAKE_IMAGE=1.
     · TURNSTILE_SECRET_KEY="", NEXT_PUBLIC_TURNSTILE_SITE_KEY="",
       AUTH_DISABLE_RATELIMIT=1.
     · DISCORD_GUILD_ID="". Otherwise every page does a live discord.com fetch
       and shows "N online" in the footer and sidebar.
     · NEXT_PUBLIC_DISCORD_INVITE_URL="". Otherwise DiscordInviteModal
       (src/components/discord-invite-modal.tsx) opens over signed-in
       full-shell pages.
     · NEXT_PUBLIC_POSTHOG_KEY="", so test traffic sends no analytics or
       replay.
     · The moderation posture, stated rather than inherited (.env.local has
       CHAR_PUBLISH_SCREEN=off): CHAR_PUBLISH_SCREEN=on, CHAR_IMAGE_SCREEN=on,
       CHAR_CARD_SCREEN=on, CHAR_MODERATION_POLICY=config/moderation-policy.yaml,
       CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS=12. This matches CI's database job.
       Under CHAR_FAKE_INFERENCE the screens are faked, and FAKE_SCREEN_*
       content markers choose their verdicts.
     · CHAR_ALLOW_NO_OBSERVABILITY=1, unless a reachable SENTRY_DSN is present.
     · Stripe test keys, plus STRIPE_WEBHOOK_SECRET when a caller passes one
       (later sessions fund throwaway users through the Stripe CLI).
     · The Next dev indicator off. next.config.mjs has no devIndicators key,
       so the "N" badge is in every next dev screenshot. Gate
       `devIndicators: false` on an explicit visual-server env var, parsed with
       env-flags semantics (fragility rule 2).
     · Pass-through extra env for callers. Later sessions add
       CHAR_FAKE_NOW, and a second instance with the fakes unset.
   - A production build is NOT an option. `next start` sets
     NODE_ENV=production, which disables every CHAR_FAKE_* seam by design.

2. A DEDICATED DATABASE.
   /admin/users, /admin/analytics and /admin/moderation render the WHOLE
   database. On a dev box they are dominated by dev accounts that drift.
   - Give the program its own database on the local Postgres (for example
     char_visual). The helper creates and migrates it (`npm run db:setup`
     pointed at it), and the seed and every capture use it. Never the dev
     database.
   - Find where generated-image bytes go (R2, per src/lib/images). Confirm the
     visual DB's objects land somewhere this program owns, and that `--reset`
     and wipeTestFootprint purge them. Record what CI will need for storage.

3. Point `npm run seed:visual` at the helper and the dedicated DB.

VERIFY
- Seed twice on the dedicated DB. The second run changes nothing: diff a dump
  of every fixture-owned table.
- Env proofs from step 1, each by a render (for example: no Discord count in
  the footer, no invite modal, no Turnstile widget on /login).
- The dev database is untouched.
- typecheck + lint + `npm run test:guards` are green.

DOCS
Update visual-regression.md:
- §4.1: the helper, its port, and its env table;
- §4.3: the dedicated DB and image storage;
- the open-items table;
- the Session log.
Then tick "3a." in the tracker.
```

---

## Prompt 3b — Display clock

**Model:** Fable 5.1 · **Thinking:** high · **Mode:** plan mode. It adds a test-only clock seam to product code, so approve the design before code.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (3b)
Today no baseline can survive a calendar day:
- The seed anchors "10 days ago", so every reseed moves every rendered date.
- Views compare fixed rows to a moving "now": the inbox "This week" split,
  the 30-day spend chart (settings/billing spend-overview.tsx), 7-day
  trending on /s and /i, the admin analytics 7/30/90d ranges, "member for N
  days", and the redeem-card retry countdown.
- There is no seam. src/lib/now.ts nowMs() is plain Date.now(), and there
  are about 143 raw Date.now() calls in 72 files.
Build a display clock, so what renders depends on a pinned instant and not on
the day the run happens.

PRECONDITION
"3a." is ticked: the visual-server helper and the dedicated database exist,
and `npm run seed:visual` uses them. If not, stop and report.

RECOMMENDED DESIGN (approve or amend in plan mode; decisions D4 records
whether the user already approved it, and the display instant)
1. CHAR_FAKE_NOW=<ISO instant>, contained exactly like the other
   CHAR_FAKE_* flags: non-production only, default off, and
   scripts/check-env.mjs rejects it in prod env files (with a test).
2. It moves DISPLAY reads only: formatRelativeTime
   (src/lib/relative-time.ts) plus every render-path clock read that a grep
   sweep finds, all routed through one display-clock function.
   Business logic stays on the real clock: reserves and TTLs, rate limits,
   cooldowns, the studio queue, sessions. List every migrated call site with
   a one-line "display-only because…".
3. The browser gets the same instant through Playwright's
   page.clock.setFixedTime, which freezes Date while timers keep running.
   The crawl is built later (session 5a), so record the requirement in §4.4
   and expose the instant where a test can read it: the fixtures manifest,
   or a helper export.
4. The visual-server helper sets CHAR_FAKE_NOW to one program constant.
5. The seed anchors to that instant instead of today, and spreads rows on
   purpose:
   - most rows ≥8 days old, so they render absolute dates;
   - a few inside each window, so "This week", "3d ago", the spend chart
     and trending render POPULATED and stable.
6. Rows a later flow creates carry the real clock, which is after the display
   instant. formatRelativeTime renders a negative delta as "just now", which
   is stable. Keep that behaviour, and cover it with a unit test.
7. Then delete the masks this makes unnecessary: member-for, and the
   analytics bodies (§5). Fewer masks is the goal.

FALLBACK
If the plan review rejects the seam, pin VISUAL_SEED_EPOCH permanently to a
date older than the largest window, and mask every window-relative body
under §5's proof bar. Record which option was chosen and why.

VERIFY
- Render /inbox, /settings/billing, /s, /admin/analytics and
  /admin/users/<ref>. Restart the server and render them again: the HTML is
  identical.
- The window-relative views render populated, not empty.
- check-env rejects CHAR_FAKE_NOW in a production env file.
- seed:visual still converges (double run, table-dump diff).
- typecheck + lint + test:guards are green, plus the unit suites that cover
  what you changed.

DOCS
Update visual-regression.md:
- §4.2: the new flag;
- §4.3: the seed anchoring;
- §4.4: the display clock and the page.clock requirement;
- §5: the masks removed;
- the open-items table;
- the Session log.
Then tick "3b." in the tracker.
```

---

## Prompt 4a — Nondeterminism sweep & real-shaped fake images

**Model:** Fable 5.1 · **Thinking:** high · **Mode:** plan mode. It changes the fake image seam and the seed's convergence rules.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (4a)
Close the nondeterminism that shipped after the original design (2026-08-26).
Make fake images render with real shapes, so layout bugs caused by aspect
ratios become visible. No money is needed.

PRECONDITION
"3a." and "3b." are ticked: the visual-server helper, the dedicated DB and
the display clock (or its recorded fallback) exist. If not, stop and report.

1. NONDETERMINISM SWEEP
   For each hazard, in this order of preference:
   a. fix it by config, seed or a product-neutral code change;
   b. otherwise mask it, with proof under §5's bar;
   c. otherwise defer it to a named flow spec.
   Known candidates (verify each, and look for more):
   - The studio home's "Try with <name>" starters are Math.random-sampled per
     request (sampleStarterPrompts in src/lib/studio/suggestion-chips.ts).
     For example, seed the sample from (userId, display-clock day).
   - The studio "Recent work" row and the cast rows are recency-ordered.
     Check they are stable over the fixed timestamps.
   - The "Try:" chips on the /ideas spark page are live published ideas.
   - published_character.origin_idea_text (migration 0092) is shown on
     character surfaces. Give the published fixture character an origin idea.
   - One-time localStorage flags change the first render: char.chat.sentOnce
     (composer hint), char.image.coachmark, char:sidebar-collapsed,
     char.chat.zen / .cinematic, the gallery segment, and the unseen-images
     dot. A fresh browser context has none of them. Decide the crawl's
     canonical storage (recommended: empty, i.e. the first-visit UI) and
     record it. Flows set flags explicitly.
   - ConsentGate is in the SSR HTML unless the char_consent cookie is set
     (src/lib/auth/consent.ts). Record that the crawl sets char_consent=1 on
     every context; the modal itself is a flow state.
   - The fixture wallets. A plain seed re-run is a no-op for content, so any
     spend or credit sticks forever. Make a plain re-run CONVERGE everything a
     crawl or flow can mutate: wallet balance, ledger rows, no live reserves,
     plus what it already resets (notification.read_at,
     creator_idea.last_opened_at, user.lastActiveAt). Prove it: spend $1 from
     visual-rich deliberately (a direct debit is fine), re-seed, then diff the
     table dump.

2. FAKE IMAGES WITH REAL SHAPES
   CHAR_FAKE_IMAGE returns a 1×1 PNG (src/lib/images/providers/dispatch.ts).
   Every thumb, filmstrip, gallery and lightbox therefore renders a flat
   square, and aspect-ratio bugs are invisible.
   - Make the fake emit a PNG at the requested width×height, in a flat colour
     derived deterministically from the prompt. sharp is already a dependency.
   - Keep the per-call unique trailing bytes, so R2 keys don't alias.
   - Keep the existing FAKE_IMAGE_* prompt markers and the
     CHAR_FAKE_IMAGE_BYTES / _DELAY_MS knobs working.
   - Seed a mix of portrait, landscape and square across the fixture images.
   - Keep every suite that reads the fake green (find them with grep;
     test:images is one).

VERIFY
- seed:visual converges (double run, table-dump diff), including after the
  deliberate $1 spend.
- Render the studio home twice across a server restart: the same starters.
- A seeded portrait image renders taller than wide in /images and in the
  chat filmstrip.
- The fake-image suites are green, plus typecheck + lint + test:guards +
  test:db-residue.

DOCS
Update visual-regression.md:
- §4.2: the fake-image shape;
- §4.3: the seed content and convergence rules;
- §4.4: the canonical storage and consent cookie;
- §5: masks after the sweep, each with its proof;
- the Session log.
Then tick "4a." in the tracker.
```

---

## Prompt 4b — Flow users, funding & contract update

**Model:** Fable 5.1 · **Thinking:** high · **Mode:** delegate. The helper shapes are prescribed below; plan mode only if the Stripe extraction needs restructuring scripts/studio-livefire.mjs.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

FUNDING A THROWAWAY USER (Stripe CLI, test mode)
Prefer the fundUser(userId, usd, { rail }) helper that session 4b added
beside the visual-server helper (find it by name). Its "stripe" rail runs the
steps below; its "direct" rail credits in-process for CI, where no Stripe CLI
runs. Both give the same amount. By hand, against a visual server on <port>:
1. WHSEC=$(stripe listen --print-secret --api-key "$STRIPE_SECRET_KEY")
   Boot the server with STRIPE_WEBHOOK_SECRET="$WHSEC".
2. In the background:
   stripe listen --api-key "$STRIPE_SECRET_KEY" \
     --forward-to localhost:<port>/api/billing/webhook/stripe \
     --events checkout.session.completed,payment_intent.succeeded
3. Credit the user, choosing one of:
   - EXACT amount (use this whenever the balance will be on screen). Signed in
     as the user, POST /api/billing/topups/intent {"amountUsd": N}. The range
     is $2–$500, with a cooldown and a cap of about 10 per hour. Then confirm
     the returned PaymentIntent with payment_method=pm_card_visa.
     scripts/studio-livefire.mjs does both steps.
   - QUICK credit, with the amount set by Stripe's fixture:
     stripe trigger checkout.session.completed --api-key "$STRIPE_SECRET_KEY" \
       --add checkout_session:metadata[userId]=<id> \
       --add checkout_session:payment_intent_data[metadata][userId]=<id>
     A bare `stripe trigger payment_intent.succeeded` credits nothing: there
     is no payment_topup row, and that is the double-credit guard.
4. Verify: a wallet_ledger row with source='stripe' and kind='credit' exists
   for that user. Replays are idempotent on the event id.

THIS SESSION (4b)
This session BUILDS the fundUser helper named above, so until it exists use the
manual steps. Later sessions spend money, but the persistent fixtures must never change.
Build the throwaway-user and funding helpers. Then bring the page inventory
and the contract up to date with today's app.
Budget: $10 of Stripe test-mode money, and no real provider spend.

PRECONDITION
"4a." is ticked. If not, stop and report.

1. FLOW USERS AND FUNDING
   Add both helpers beside the visual-server helper:
   - createFlowUser(tag, { onboarded, balanceUsd? }):
     · deterministic email, handle and display name per tag
       (visual-flow-<tag>), because the name is on screen;
     · first deletes any previous copy (wipeTestFootprint, keepUsers: false);
     · signs up over HTTP, and onboards if asked.
   - fundUser(userId, usd, { rail }):
     · rail "stripe" is the real test-mode path: steps 1–4 above, EXACT-amount
       variant, waiting for the webhook credit. EXTRACT the logic from
       scripts/studio-livefire.mjs into a shared module, don't copy it
       (fragility rule 3), and keep studio-livefire using it.
     · rail "direct" uses the seed's credit(), for CI.
     · Either rail produces the same amount, so an on-screen balance is
       identical.
     · Default: "stripe" when STRIPE_SECRET_KEY is sk_test_ and `stripe` is on
       PATH, otherwise "direct".
   - Exercise both rails for real:
     · create visual-flow-selftest;
     · fund $5 through each rail;
     · assert the two wallet_ledger credits;
     · wipe the user;
     · `npm run test:db-residue` is green.
   - If you touched studio-livefire, run `npm run test:studio:livefire`.

2. INVENTORY UPDATE
   docs/architecture/ui-url-inventory.md §2 is the crawler's input, and it is
   stale.
   - There are 76 page.tsx files, against its 74 rows (its header says
     "All 70 pages").
   - Missing: /admin/prompts/flows, and the (public)/@modal/(.)c/...
     intercepting overlay. The overlay is reachable only by soft navigation,
     so it is a flow state, not a crawl target.
   - /chats now takes ?view=conversations|drafts|archived, ?sort= and ?time=.
   - /ideas takes ?sort=newest|opened|cast.
   Diff the page tree against §2 yourself and fix §2.

3. CONTRACT UPDATE (visual-regression.md)
   - §1: re-run the breakpoint grep.
     · useCoarsePointer is now in 9 files.
     · useMediaQuery drives the chat character sheet: a bottom sheet below
       lg, a 340px slot at lg, and a room reflow only at xl. It also drives
       the share sheet.
     · Chat side panels overlay below xl.
     DECIDE, with numbers, whether the lg-but-not-xl band (1024–1279px) needs
     a fifth viewport, for example 1180×820 touch (iPad landscape). The
     original set never samples that band. Decisions D5 may already answer
     this; if it does, implement that answer and record the numbers anyway.
   - §2: new routes, and which state crawls each.
   - §4.3: the flow-user and funding helpers, and the rule that persistent
     fixtures are read-only outside the seed.
   - §7: the Playwright config lives at tests/visual/playwright.config.ts,
     and baselines carry no platform suffix.
   - The open-items table.

VERIFY
- The self-test passes on both rails.
- typecheck + lint + test:guards + test:db-residue are green.
- §2 matches the page tree, with every page.tsx accounted for.
Report the Stripe test-mode amount moved. Tick "4b." in the tracker and add a
Session log entry.
```

---

## Prompt 5a — Playwright, crawl capture & determinism proof

**Model:** Fable 5.1 · **Thinking:** high · **Mode:** plan mode. It is the biggest infrastructure build; approve the config, auth and capture structure first.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (5a)
Install Playwright and build the Phase 1 crawl capture: every page in the
inventory, at every viewport, in every applicable auth state, dumped as PNGs.
Then prove two runs are byte-identical.
Machine checks, the contact sheet and the drift guard are session 5b. No
assertions against baselines yet. No money: fakes only.

PRECONDITION
"3a.", "3b.", "4a." and "4b." are ticked. The visual-server helper, the
dedicated DB, the display clock (or its recorded fallback), the flow helpers
and a converging `npm run seed:visual` all exist. If not, stop and report.

Read first:
- visual-regression.md §1, §2, §4, §5 and §7;
- docs/architecture/ui-url-inventory.md §2;
- the visual-server helper.

BUILD
1. Install @playwright/test as a devDependency, PINNED EXACT (no caret), and
   run `npx playwright install chromium`. Chromium only.
   §6 requires the mcr.microsoft.com/playwright image tag to equal this
   version, because a browser-binary mismatch is a silent rendering
   difference. Fill in both literals in §6 rule 1: the version, and the full
   image tag (the -noble variant).

2. tests/visual/playwright.config.ts
   - One project per §1 viewport.
     · Phones: a full device descriptor (isMobile, hasTouch,
       deviceScaleFactor, mobile UA) overriding only `viewport`.
     · Tablet: hasTouch true, isMobile false.
     · Desktop: a plain context.
   - Global `use`:
     · reducedMotion 'reduce' (the Discover hero's animate-aura branches on
       it);
     · colorScheme 'dark';
     · locale 'en-US' and timezoneId 'UTC'. formatRelativeTime's fallback
       calls toLocaleDateString with the runtime locale.
     · the char_consent=1 cookie;
     · a fixture that calls page.clock.setFixedTime(<the display instant>)
       before every navigation, reading the same instant the server's
       CHAR_FAKE_NOW uses. Session 3b recorded where to read it.
   - snapshotPathTemplate with NO platform suffix. Baselines are only ever
     produced from the pinned Linux browser.
   - Workers: measure. next dev compiles each route on first hit, so a warm-up
     pass (step 3) comes before capture.

3. GLOBAL SETUP
   - Boot the server through the helper.
   - Converge the fixtures with `npm run seed:visual`, pointed at the running
     server (CHAR_BASE) so there is one boot.
   - Sign in once per account and save a storageState in .visual/auth/.
     · Rich and empty: email + password from the manifest.
     · Admin: password, then POST /api/auth/two-factor/verify-totp with an
       RFC 6238 code generated from the manifest's secret. The seed already
       has a totp() helper; import it, don't copy it.
   - Warm-up: request every crawl URL once, so compile time never lands inside
     a capture.

4. HYDRATION MARKER
   There is no app-level marker today. Add one:
   - a tiny client component, the last child of the root layout's body, that
     sets document.documentElement.dataset.hydrated = "1" in an effect;
   - no listeners and nothing to tear down, so test:client-cleanup stays green.
   Every capture waits for the marker, then network quiet, then
   document.fonts.ready.
   PROVE it matters. useCoarsePointer's server snapshot is false, so the SSR
   HTML is always the hover/desktop branch. On a phone viewport, a shot taken
   before the marker shows that branch, and a shot after it shows the touch
   branch. Name the page you used.

5. tests/visual/crawl.urls.ts — the crawl manifest
   - Rows of { name, path, states }, derived from ui-url-inventory §2 plus
     .visual/fixtures.json for dynamic ids.
   - Include the documented query variants: one non-default sort or tab per
     page, /chats ?view=drafts and ?view=archived, and one junk-param
     fallback case.
   - Keep an explicit, reasoned exclusion list in the same file:
     redirect-only pages, and flow-only pages such as the @modal /c overlay,
     /two-factor and /onboarding. Session 5b builds a guard that enforces
     "every page.tsx is crawled or excluded".

6. MASKS
   - Put data-visual="volatile" on exactly the elements §5 lists today.
     Read §5; don't trust any older list. Don't grow it without meeting §5's
     proof bar.
   - Implement the mask as ONE CSS file (tests/visual/mask.css) that sets
     [data-visual="volatile"] { visibility: hidden }. Pass it as `style` to
     screenshot() now and as `stylePath` to toHaveScreenshot() later, so both
     phases render masks identically. Playwright's `mask` option paints a box,
     which would differ from this.

7. THE CRAWL SPEC (tests/visual/crawl.spec.ts)
   - For each URL × applicable state × viewport: navigate, wait (step 4),
     then take a FULL-PAGE screenshot with animations 'disabled', caret
     'hide' and the mask CSS. Save it to
     .visual/crawl/<state>/<name>--<viewport>.png.
   - Crawl /inbox LAST in the rich pass. It calls markAllRead() in its own
     render, which zeroes the bell badge on everything captured after it.
   - Also write viewport-height tiles for any page taller than 3 viewports
     (.visual/crawl/tiles/…). A tall full-page PNG is downscaled when viewed,
     and small defects vanish.
   - A full-page shot of a page with its own inner scroller (the chat room is
     h-dvh) shows only the viewport. List those pages in §4.4; their scrolled
     states belong to the flow specs.
   - An unexpected redirect, 404 or 5xx is a failure, never a silent skip.
   - Keep the per-capture code in one function that 5b can extend with
     machine checks.

8. npm script: test:visual:crawl, with filters for page name, state and
   viewport (e.g. -- --grep). Before each run, rotate .visual/crawl to
   .visual/crawl-prev; session 5b's report compares the two.

9. NETS
   - Add tests/**/*.ts to `npm run typecheck` (tsconfig.scripts.json's
     include, or its own project).
   - Add it to eslint.config.mjs's type-aware block, with the same two
     carve-outs scripts/ has: the no-unsafe-* family off and
     no-non-null-assertion off. no-explicit-any still applies.
   - Confirm .visual/ and .next-visual are ignored (.gitignore has .visual/
     and /.next-*/).

VERIFY
- The full crawl is green: every capture is taken.
- Run it TWICE back to back. Every PNG is byte-identical by sha256.
- Chase each difference to a cause and fix it (config, seed or code), or add a
  mask that meets §5's proof bar. Name any residual nondeterminism.
- typecheck + lint + test:guards are green.

REPORT
pages × states × viewports captured, wall time, and the exact run commands
(also written into §4.4 and §7). Tick "5a." in the tracker and add a Session
log entry.
```

---

## Prompt 5b — Machine checks, contact sheet, drift guard & hook wiring

**Model:** Opus 5.5 · **Thinking:** high · **Mode:** delegate. It extends the 5a crawl without changing its capture.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (5b)
Turn the raw crawl into something reviewable:
- machine checks on every capture;
- an HTML contact sheet with "flagged" and "changed" filters;
- a guard that fails when a new page isn't crawled;
- the Stop hook watching the new test tree.
No money: fakes only.

PRECONDITION
"5a." is ticked: `npm run test:visual:crawl` runs green and writes
.visual/crawl/. If not, stop and report.

1. MACHINE CHECKS
   Extend the per-capture function so every capture also appends a row to
   .visual/crawl/report.json. A failing check never stops the crawl; it
   becomes data.
   (a) Horizontal overflow: documentElement.scrollWidth > innerWidth, plus
       up to 5 elements extending past the viewport (selector + right edge).
   (b) Console errors, pageerror events, and React hydration-mismatch
       warnings.
   (c) Failed requests (status ≥400 or aborted), minus an explicit allowlist
       with a reason per entry.
   (d) The Next dev error overlay is present.
   (e) On touch viewports, visible interactive elements smaller than
       24×24 CSS px (WCAG 2.5.8): the count and the first few selectors.
   (f) The final URL or status is not the expected one.
   PROVE each check fires. Use a throwaway spec that injects the fault on a
   blank page or via page.addStyleTag: a 2000px-wide element, a
   console.error, a 404 fetch, a 10px button. Check the row, then delete the
   throwaway. Never change product code for this.

2. CONTACT SHEET: scripts/visual-report.mjs, with no dependencies.
   `npm run visual:report` writes a static HTML file to .visual/report/.
   - Rows are pages, columns are viewports, grouped by state. Thumbnails open
     full-size on click.
   - Each cell shows its machine-check badges.
   - Two filters: "flagged only", and "changed since the previous crawl"
     (compare sha256 hashes of the PNGs in .visual/crawl against
     .visual/crawl-prev). This is the pre-baseline regression check the fix
     rounds rely on.
   - Built so that session 8 can add a flows/ section without rewriting it.

3. DRIFT GUARD
   A unit test that walks src/app/**/page.tsx and fails if a route is
   neither in tests/visual/crawl.urls.ts nor in its explicit exclusion list.
   Wire it into `npm run test:guards`. PROVE it: add a temporary page.tsx,
   watch the guard fail, then remove the page.

4. HOOK WIRING
   Add tests/ and the root Playwright config to the watched paths in
   scripts/hooks/verify-before-stop.mjs. Today it fires only for src/,
   scripts/, migrations/ and a few config files.

VERIFY
- A full crawl writes report.json with one row per capture.
- visual:report opens locally, and both filters work.
- Run the crawl twice: the "changed" filter shows zero cells.
- The drift guard is green on the real tree.
- typecheck + lint + test:guards are green.

REPORT
Flagged rows by check, the report path, and the proof of each check. Update
§4.4 and §7 with the commands. Tick "5b." in the tracker and add a Session log
entry.
```

---

## Prompt 6a — Triage review (repeatable, one state group per session)

**Model:** Opus 5.5 · **Thinking:** high · **Mode:** delegate. Review only; it touches no product code. One state group per session keeps hundreds of screenshots inside one context.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (6a)
REVIEW ONLY. Fix nothing. Triage ONE state group and add its findings to the
single triage doc the fix rounds work from.

The group for THIS session is the next unchecked one below. Tick it in THIS
list in visual-testing-prompts.md when done:
- [x] guest: Public pages in the guest shell, plus Auth/entry pages. (2026-09-28)
- [x] rich: Public pages in the signed-in shell, plus Chats, Studio and the
      signed-in app (characters, ideas, images, favorites, inbox, personas,
      lorebooks, settings). (2026-09-28)
- [x] empty: the same signed-in groups for visual-empty. (2026-09-28)
- [x] admin: every /admin page. (2026-09-28)

PRECONDITION
"5b." is ticked: `npm run test:visual:crawl` writes report.json and tiles,
and `npm run visual:report` works. If not, stop and report.

1. FRESH CRAWL OF YOUR GROUP
   Run test:visual:crawl filtered to your state, then visual:report. Note the
   capture count.

2. MACHINE FINDINGS FIRST
   Every flagged row in .visual/crawl/report.json for your state is a
   candidate: overflow, console or hydration errors, failed requests, the
   Next overlay, small tap targets, unexpected redirects. Confirm each
   against its screenshot before recording it.

3. VISUAL PASS
   Read the tiles and PNGs page by page, with the viewports of one page side
   by side. Pay particular attention to:
   - horizontal overflow, and clipped or truncated text at 360px;
   - the guest sidebar vs the signed-in sidebar, and the mobile chrome with
     its More sheet;
   - (empty group) each page must show a real empty state, never blank and
     never "couldn't load" (fragility rules 7 and 13);
   - the maximum-length fixture character on /characters, /c/…, Discover,
     the chat header and the cast Ready card;
   - grids at tablet width, and the lg–xl band if a viewport samples it;
   - image strips. CLAUDE.md rule 18: the order is
     [action] → pending → thumbs → +N, and the +N is a dashed empty door,
     never a thumb under a scrim;
   - stacking between the sidebar, sheets and dialogs (the z ladder);
   - fixed-px containers that stop fitting at the smallest viewport.

4. DELIVERABLE: docs/testing/visual-triage.md (create it on the first run)
   - Add a dated section for your group.
   - Findings get stable IDs that continue from the highest ID already in the
     doc (VT-001…), ranked broken → degraded → cosmetic per the §8 rubric.
   - Each finding records:
     · page + URL, state, and viewport(s);
     · severity;
     · one line on what is wrong;
     · the screenshot or tile path;
     · its source: which machine check, or visual review;
     · the likely component file;
     · status: open.
   - Update the doc's "suspected systemic causes" section across ALL groups
     so far (e.g. "9 findings trace to one hardcoded width in X"), so fixes
     hit roots, not symptoms.
   - Update the doc's counts table.
   On the first run, link the doc from visual-regression.md.

HANDOFF
Tick your group above. When all four are ticked, also tick "6a." in the
tracker. Add a Session log entry.
```

---

## Prompt 6b — Real-content pass (spends real money, $5 cap)

**Model:** Opus 5.5 · **Thinking:** high · **Mode:** delegate. Review only. It spends up to $5 of real provider money plus Stripe test-mode money.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

FUNDING A THROWAWAY USER (Stripe CLI, test mode)
Prefer the fundUser(userId, usd, { rail }) helper that session 4b added
beside the visual-server helper (find it by name). Its "stripe" rail runs the
steps below; its "direct" rail credits in-process for CI, where no Stripe CLI
runs. Both give the same amount. By hand, against a visual server on <port>:
1. WHSEC=$(stripe listen --print-secret --api-key "$STRIPE_SECRET_KEY")
   Boot the server with STRIPE_WEBHOOK_SECRET="$WHSEC".
2. In the background:
   stripe listen --api-key "$STRIPE_SECRET_KEY" \
     --forward-to localhost:<port>/api/billing/webhook/stripe \
     --events checkout.session.completed,payment_intent.succeeded
3. Credit the user, choosing one of:
   - EXACT amount (use this whenever the balance will be on screen). Signed in
     as the user, POST /api/billing/topups/intent {"amountUsd": N}. The range
     is $2–$500, with a cooldown and a cap of about 10 per hour. Then confirm
     the returned PaymentIntent with payment_method=pm_card_visa.
     scripts/studio-livefire.mjs does both steps.
   - QUICK credit, with the amount set by Stripe's fixture:
     stripe trigger checkout.session.completed --api-key "$STRIPE_SECRET_KEY" \
       --add checkout_session:metadata[userId]=<id> \
       --add checkout_session:payment_intent_data[metadata][userId]=<id>
     A bare `stripe trigger payment_intent.succeeded` credits nothing: there
     is no payment_topup row, and that is the double-credit guard.
4. Verify: a wallet_ledger row with source='stripe' and kind='credit' exists
   for that user. Replays are idempotent on the event id.

THIS SESSION (6b)
Fakes prove paths, not payloads. A fixed reply string and flat-colour images
can't show a real 900-word reply with markdown and dialogue, or a real
832×1216 portrait from a real model. Capture real-shaped content once,
triage it, and propose the seed changes that let the fake-backed suite catch
the same bugs forever. Fix nothing.
BUDGET: a hard cap of $5 of real provider spend. Stripe test-mode money is
as needed.

PRECONDITION
"6a." is ticked, docs/testing/visual-triage.md exists, and the flow helpers
exist (createFlowUser / fundUser). If not, stop and report.

1. A SECOND SERVER
   Boot a second instance through the visual-server helper, with
   CHAR_FAKE_INFERENCE and CHAR_FAKE_IMAGE unset. Use another port and
   another NEXT_DIST_DIR, against the same dedicated DB. The moderation
   posture stays on: the image screen runs for real on the platform
   credential, and that is part of the spend.

2. A FUNDED FLOW USER
   Run createFlowUser("real", { onboarded: true }), then fund it $15 through
   the stripe rail (the recipe above). Confirm the wallet_ledger credit.

3. DRIVE REAL CONTENT (over HTTP or Playwright)
   - a chat with a fixture character, to 6 real replies, including one long
     reply, one Continue and one swipe;
   - one studio session with 2 turns that produce images;
   - two image generations, one portrait and one landscape;
   - one idea taken through to a Ready character.
   Watch the debits in wallet_ledger as you go, and stop when the budget is
   reached.

4. CAPTURE
   Screenshot those pages at every viewport, with the crawl's capture function
   and machine checks, into .visual/real/. These are never baselines.

5. TRIAGE
   Append a dated "Real-content pass" section to docs/testing/visual-triage.md.
   IDs continue from the highest in the doc, and the fields are the same as
   6a's. Mark each finding "real-content only". For each, propose the seed
   change (text length, markdown shape, image dimensions) that would let the
   fake-backed crawl reproduce it. Update the systemic-causes and counts
   sections.

6. TEARDOWN
   Wipe the user, and confirm `npm run test:db-residue` is green. Stop the
   second server.

REPORT
Report two numbers separately: the managed-price debits, and the provider
cost where the ledger or trace records it. Also the Stripe test-mode amount,
and the findings count. Tick "6b." in the tracker and add a Session log
entry with the spend.
```

---

## Prompt 7 — Fix rounds (repeatable, until no broken or degraded findings remain)

**Model:** Opus 5.5 · **Thinking:** high · **Mode:** delegate. It makes root-cause layout fixes with re-crawl proof. Switch to plan mode only if the round's top finding needs a shared shell or component restructured.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (7)
Fix the top N open findings from docs/testing/visual-triage.md, where N is
the fix-round batch size in the decisions file (default 5). Take systemic causes first, then broken
before degraded. Fix root causes. No money is needed: fakes only.
A real-content finding is fixed in the product, AND its proposed seed change
is applied, so the fake-backed crawl reproduces it before the fix and passes
after it.

PRECONDITION
"6a." and "6b." are ticked, and the triage doc has open findings. If none
are left, say so, tick "7." and stop.

FOR EACH FINDING, IN ORDER
1. Open its screenshot or tile, so you see the actual failure.
2. Find the root cause. Before editing, check whether the same pattern (the
   same value, component or layout idiom) appears elsewhere, and fix the
   shared source, not one call site:
   - the shell mounts in eight places, all through src/components/app-shell.tsx
     (AppShell / RailShell);
   - pending and +N tiles come only from components/images/image-states.tsx;
   - menus are ui/dropdown-menu.
   Prefer intrinsic sizing and existing primitives over new breakpoint
   overrides. Follow the repo guards: z-index tokens from the globals.css
   ladder, Escape and scroll-lock via lib/hooks/dialog-stack, the rule-18
   strip order, no named HTML entities in JSX, and ph-no-capture on any new
   surface that shows user content.
3. Re-crawl just the affected pages at ALL viewports, using the crawl's
   filter. Look at the before and after images.
4. Mark it in the triage doc: "fixed — <one line>", or "won't fix — <reason>"
   if it is by design or wrong. Never force a change.

END OF ROUND: the regression check
- Run the full crawl, then `npm run visual:report`.
- Open the "changed since previous crawl" filter. Every changed cell must be
  explained by a fix made in this round. Any other change is a regression you
  introduced: fix it before you finish.
- The machine checks must show no new flags.
- Run typecheck + lint + test:guards, plus the suites that cover the files
  you touched.

REPORT
Per finding: the root cause, the change, the viewports verified, and anything
fixed for free. Then how many broken and degraded findings remain. Tick "7."
only when none remain; otherwise leave it and say what is left. Add a Session
log entry.
```

---

## Prompt 8 — Flow specs with pinned states (repeatable, one flow per session)

**Model:** Opus 5.5 · **Thinking:** high · **Mode:** delegate. The pinning mechanics are prescribed below; the determinism traps are what need the thinking.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

FUNDING A THROWAWAY USER (Stripe CLI, test mode)
Prefer the fundUser(userId, usd, { rail }) helper that session 4b added
beside the visual-server helper (find it by name). Its "stripe" rail runs the
steps below; its "direct" rail credits in-process for CI, where no Stripe CLI
runs. Both give the same amount. By hand, against a visual server on <port>:
1. WHSEC=$(stripe listen --print-secret --api-key "$STRIPE_SECRET_KEY")
   Boot the server with STRIPE_WEBHOOK_SECRET="$WHSEC".
2. In the background:
   stripe listen --api-key "$STRIPE_SECRET_KEY" \
     --forward-to localhost:<port>/api/billing/webhook/stripe \
     --events checkout.session.completed,payment_intent.succeeded
3. Credit the user, choosing one of:
   - EXACT amount (use this whenever the balance will be on screen). Signed in
     as the user, POST /api/billing/topups/intent {"amountUsd": N}. The range
     is $2–$500, with a cooldown and a cap of about 10 per hour. Then confirm
     the returned PaymentIntent with payment_method=pm_card_visa.
     scripts/studio-livefire.mjs does both steps.
   - QUICK credit, with the amount set by Stripe's fixture:
     stripe trigger checkout.session.completed --api-key "$STRIPE_SECRET_KEY" \
       --add checkout_session:metadata[userId]=<id> \
       --add checkout_session:payment_intent_data[metadata][userId]=<id>
     A bare `stripe trigger payment_intent.succeeded` credits nothing: there
     is no payment_topup row, and that is the double-credit guard.
4. Verify: a wallet_ledger row with source='stripe' and kind='credit' exists
   for that user. Replays are idempotent on the event id.

THIS SESSION (8)
Add ONE Phase 2 flow spec: scripted interactions that pin transient or
stateful UI a page-load crawl can't see. Screenshot each state at every
viewport, in the crawl's harness: the same config, storageStates, display
clock, mask CSS, machine checks and contact sheet. Add a flows/ section to
the report if it doesn't exist yet.
Budget: Stripe test-mode money as needed, and no real provider spend (fakes
only).

The flow for THIS session: the first unchecked one in the list below, unless
the user named a different one.

PRECONDITION
"5b." is ticked: the crawl, report.json and visual:report all exist. The flow
helpers exist too. If not, stop and report.

MECHANICS
- In-flight states (thinking, streaming, loading): hold the request with
  page.route() and never fulfil it. Release it before teardown.
- Failure states: route.abort(), or a 5xx.
- Both of those intercept in the browser, so the server never sees the call
  and nothing is spent.
- Open states (drawers, menus, sheets, popovers): real clicks and keys.
- localStorage flags: set explicitly with addInitScript.
- No sleeps, and no timing luck.
- A state that needs real server work (a completed reply, a queued studio
  turn, a publish, onboarding, a $0 wallet with history) runs on
  createFlowUser("<flow>-<state>"), funded through fundUser whenever the
  wallet gate is involved. Use the EXACT-amount path whenever a balance is on
  screen.
- The persistent fixtures are READ-ONLY in flows. Prove it: after the spec,
  `npm run seed:visual` has nothing to converge, and the table dump is
  unchanged.
- Rows a flow creates carry the real clock, which is after the pinned display
  instant, so relative times render as "just now". That is stable; don't
  mask it.
- Soft-navigation-only UI (the /c intercepting overlay) is reached by clicking
  from its parent page, never with goto.
- Names: flows/<flow>/<state>--<viewport>.png, one test.step per state.
- At the top of the spec, a comment table of state → how it is forced. That
  table is the state inventory; there is no separate doc.
- Teardown wipes every flow user, and `npm run test:db-residue` is green.

FLOWS (tick the one you finish in THIS list, in visual-testing-prompts.md)
- [x] chat core: a fixture chat. States: (2026-09-29)
      · base;
      · typing: hold POST /api/chats/<ref>/messages;
      · error banner + Retry: abort that request;
      · 402 banner with "Add funds →": a $0 flow user, real request;
      · the proactive credit notice on a fresh chat for a $0 flow user;
      · the per-message ⋯ menu (desktop) and the long-press sheet (touch);
      · the swipe pill;
      · the composer hint with and without char.chat.sentOnce;
      · the opening picker and starters (a new chat on a flow user);
      · a long thread scrolled mid-way.
- [x] chat panels: a fixture chat. States: (2026-09-29)
      · zen mode and cinematic zen (Ctrl/⌘+.);
      · the character sheet: a bottom sheet below lg, the slot at lg, the
        reflow at xl;
      · the memory drawer, with its Remember / Set scene row;
      · the context popover, and its failed + Retry state (abort
        POST /api/tokens/context);
      · the history dropdown with New chat;
      · image mode: pending tiles (hold POST /api/images) and a filled result
        grid (a funded flow user);
      · the filmstrip with its +N overflow tile;
      · the notice strip with "+N more";
      · the mobile art header.
- [x] studio: (2026-09-29)
      · home: the finder opened on "mine" and on "community", the starters,
        Recent work;
      · a session thread;
      · streaming: hold POST /api/studio/sessions/<ref>/turns?stream=1;
      · a queued turn as ghost tiles, and the ✦ TOP UP composer, for a $0
        flow user;
      · the top-up sheet phases pick → card → confirming. The Stripe Payment
        Element is an iframe: mask its inside only, never the sheet.
      · the reference / img2img attach state;
      · the image retry chip: abort the /api/studio/turns/<turn>/images call.
- [x] ideas / creator: (2026-09-29)
      · the spark page with its "Try:" chips;
      · suggestions arriving: hold POST /api/ideas/<ref>/deal;
      · the cast page waiting states (CHAR_FAKE_IMAGE_DELAY_MS, or hold the
        ?watch=1 poll);
      · the Ready card, and its sheet expanded in place;
      · a build in flight;
      · a failed section with retry (CHAR_FAKE_BUILD_FAIL);
      · the insufficient-balance state (a $0 flow user);
      · the ideas shelf with a search and a sort applied.
- [x] images: (2026-09-29)
      · /images with the sort, subject and status URL states;
      · the private viewer /images/<ref>, with the rail, reactions, share
        sheet (both its layouts) and the publish button;
      · /i with each of its six sorts;
      · the /i/<id> lightbox;
      · the pending and +N tiles.
- [x] community: (2026-09-29)
      · a Discover card → the /c overlay, including its loading frame (hold
        the RSC request);
      · the public character page's hero gallery strip;
      · the reaction palette open;
      · the share sheet;
      · the publish flow and irreversibility modal (a flow user);
      · the remix hand-off;
      · the comment form's error state;
      · the report modal.
- [x] lists: (2026-09-29)
      · /chats views: drafts and archived, a sort, a time window, and a
        search with no results;
      · the /s toolbar: q, sort and time, including no results;
      · /characters sorts;
      · /ideas sorts.
- [x] navigation & shells: (2026-09-29)
      · the guest sidebar;
      · the full sidebar collapsed (char:sidebar-collapsed);
      · the rail with its overlay open;
      · the mobile More sheet;
      · the account menu;
      · a dialog opened over an open sheet: the z-ladder and dialog-stack case;
      · the app-wide 404.
- [x] auth & onboarding: (2026-09-29)
      · login and signup, each submitted with errors;
      · forgot / reset password;
      · /two-factor: the challenge and a wrong-code error (a fresh admin
        sign-in);
      · onboarding on a not-onboarded flow user: the handle states checking
        (hold GET /api/community/handle), available, unavailable (@visualrich
        is taken), and uncheckable (abort it; Confirm must stay enabled);
      · the consent modal (a context without char_consent);
      · /eighteen-plus.
- [x] billing: (2026-09-29)
      · /settings/billing for visual-rich (the spend overview populated by
        the display clock) and for visual-empty ($0.00, never "couldn't
        load");
      · the hosted-Checkout top-up button: capture it, but don't follow it
        off-site;
      · the payments table;
      · the redeem card with an invalid code;
      · top-up offers, if any are seeded.

DEFINITION OF DONE
- The spec is green at every viewport.
- Two runs are byte-identical.
- The shots appear in the contact sheet, and the machine checks ran on them.
- The persistent fixtures are unchanged.
- New layout bugs the flow exposes are appended to docs/testing/visual-triage.md
  as open findings (IDs continue). Don't fix them here.
- The flow is ticked above. If it was the LAST one, also tick "8." in the
  tracker.
Report the states you could NOT pin deterministically, and why, plus the
Stripe test-mode amount used. Add a Session log entry.
```

---

## Prompt 9a — Baselines & the local gate

**Model:** Fable 5.1 · **Thinking:** high · **Mode:** plan mode. It fixes the container architecture for good, and every baseline depends on it.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (9a)
Turn the capture-only suite into a regression gate that runs locally:
- committed baselines;
- compared in a pinned Linux browser;
- reproducible from a fresh database.
CI is session 9b. No provider spend. Flow users are funded through the
"direct" rail here, so the gate needs no Stripe CLI.

PRECONDITION
"7." and "8." are ticked: no open broken or degraded findings, and every flow
is specced. Baselining known bugs defeats the program. If they aren't ticked,
stop and report.

1. THE BROWSER RUNS IN THE PINNED CONTAINER; THE TESTS AND SERVER DON'T.
   Run the pinned image (§6: mcr.microsoft.com/playwright:v<X>-noble, matching
   @playwright/test exactly) as a browser server:
     docker run --rm --init --ipc=host -p <p>:<p> <image> \
       npx -y playwright@<X> run-server --port <p> --host 0.0.0.0
   The tests connect with connectOptions:
     { wsEndpoint, exposeNetwork: '<loopback>' }
   so the container's browser reaches the host's localhost server.
   Why this split:
   - Only rasterisation is OS-sensitive, so only the browser needs Linux.
   - macOS node_modules (sharp is native) never enter a Linux container.
   - Cookies and base URLs stay localhost.
   Verify it under Colima (colima start). If exposeNetwork fails there,
   record the fallback you used.
   The guard: `test:visual:update` REFUSES unless it is connected to the
   remote browser AND browser.version() equals the pinned image's Chromium.
   Never guard on process.platform alone.

2. CONVERT THE CRAWL AND EVERY FLOW SPEC TO toHaveScreenshot()
   - Use the same mask CSS (stylePath), animations 'disabled' and caret
     'hide'.
   - Tolerance: measure the noise across 3 container runs first (it should be
     zero), then set maxDiffPixelRatio and threshold just above it. Record
     the values and the measurement in §6.
   - The machine checks stay as assertions of their own. A new overflow or
     console error fails the run even when the pixels match.

3. BASELINES COME ONLY FROM A FRESH WORLD
   test:visual and test:visual:update always:
   - reset the dedicated DB;
   - seed it from scratch;
   - run with the display clock.
   A baseline must never depend on a database's history.
   Flake budget: 3 consecutive container runs with zero diffs before the gate
   is declared ready.

4. BASELINES INTO GIT
   Generate them with test:visual:update. Measure the repo with
   `git count-objects -vH` before, and again after staging them, and record
   both numbers in §7, replacing its open item. Propose Git LFS only if the
   numbers say so. Commit them as the decisions file allows (D2, D14);
   if committing isn't authorised, leave them staged and say so.

5. DOCS
   - visual-regression.md: the two workflows.
     (a) An unintended diff is a regression: fix the code.
     (b) An intended change: run test:visual:update, and review the baseline
         diff in the PR like code.
   - docs/feature-playbook.md verification step: UI changes run
     `npm run test:visual`.

DEFINITION OF DONE
- test:visual is green through the container from a clean checkout.
- A deliberate 1px layout change fails it with a readable
  actual/expected/diff artifact. Do this experiment, then revert it.
- The flake budget is met.
Report the experiment, the tolerance and the repo-size numbers honestly.
Tick "9a." in the tracker and add a Session log entry.
```

---

## Prompt 9b — CI wiring

**Model:** Fable 5.1 · **Thinking:** high · **Mode:** plan mode. A wrong placement breaks the runner rules. Approve the job placement and its triggers before any workflow edit.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (9b)
Run the local gate from 9a in GitHub Actions, and upload reviewable
artifacts when it fails. No provider spend. CI funds flow users through the
"direct" rail, because no Stripe CLI runs there.

PRECONDITION
"9a." is ticked: `npm run test:visual` is green locally through the pinned
container, and the baselines are in the tree. If not, stop and report.

1. THE JOB
   Add a new job on ubuntu-latest. NOTHING PR-triggered may ever run on the
   self-hosted runner. Only deploy-prod.yml, host-fingerprint.yml and the
   second job of deploy-staging.yml use it; keep it that way.
   - Model it on nightly.yml's billing-e2e job: the pgvector/pgvector:pg18
     service; the moderation posture (CHAR_PUBLISH_SCREEN, CHAR_IMAGE_SCREEN
     and CHAR_CARD_SCREEN on, CHAR_MODERATION_POLICY,
     CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS); CHAR_ALLOW_NO_OBSERVABILITY=1; and
     booting the app with a script.
   - Steps:
     · db:setup;
     · the seed, with the display clock;
     · the pinned browser-server container (a service, or docker run);
     · test:visual;
     · on failure, upload the actual/expected/diff PNGs plus report.json.
   - Image bytes: give CI whatever storage session 3a recorded.

2. PLACEMENT
   Recommend nightly, plus PRs that touch src/app, src/components or
   src/app/globals.css through a path filter. Decide, and say why.
   If the suite belongs in scripts/ci-db-suites.mjs instead, keep that list
   single-sourced (never copied into YAML), and make `npm run ci:local` run
   it too.

3. RUN IT
   The workflow only runs after a push. Push or dispatch only if the
   decisions file authorises it (D3). If it does, run the job once and fix it
   until it is green. If it doesn't, validate the workflow as far as you can
   locally (YAML syntax, the steps run by hand through the same scripts), and
   report it as defined but untested.

4. DOCS
   - visual-regression.md: where the job runs, its triggers, and how to read
     a failure's artifacts.
   - docs/operations/deployment.md §0b: one line naming the job, if that
     section lists CI jobs.

DEFINITION OF DONE
- The job is defined, and has run green once or is explicitly reported as
  untested.
- A failure uploads readable artifacts. Prove it on a branch with a
  deliberate diff, if D3 allows a push.
Tick "9b." in the tracker and add a Session log entry.
```

---

## Prompt 10 — Real-device checklist & process wiring

**Model:** Sonnet 5 · **Thinking:** medium · **Mode:** delegate. Docs and housekeeping only.

```text
PROGRAM CONTEXT (the same in every prompt of this program)
- The visual-regression program replaces manual responsive testing. It
  screenshots every page and pinned UI state of this app at a fixed viewport
  set, in four auth states (guest, visual-rich, visual-empty, visual-admin), and
  reviews them by diffing. The decision record is
  docs/testing/visual-regression.md, the contract. The prompts and progress
  tracker are in docs/testing/visual-testing-prompts.md. You are one session
  in a sequence. Earlier sessions hand off only through the repo, so read the
  tracker and the "Session log" at the end of visual-regression.md before
  anything else.
- Decisions: docs/testing/visual-decisions.md holds the user's answers to the
  questions this program raises: branch, commits, pushing, the clock design,
  the fifth viewport, money, what product code may change, and what
  escalates. Read it before planning. It overrides any "ask the user" or
  "only if the user asks" in this prompt. A question it doesn't cover gets a
  sensible default, recorded under "Assumptions" in your Session log entry.
  Stop and ask only for what its D12 lists.
- The code beats the docs and beats this prompt. The facts here were checked on
  2026-09-27. If the code disagrees, follow the code, fix the doc in this
  session, and list the discrepancy in your report.
- Fixtures: `npm run seed:visual` (scripts/seed-visual-fixtures.ts) seeds
  visual-rich (content everywhere), visual-empty (zero content, $0 wallet) and
  visual-admin (role=admin AND TOTP-enrolled). It writes .visual/fixtures.json
  (gitignored): the password, the admin's TOTP secret, and every canonical URL.
  Read URLs and credentials from that manifest and never hand-spell one: a
  non-canonical /c/<id> 308s, and you would capture a redirect.
- Servers: never touch a running `next dev` or the live .next. Boot your own
  on a free port with its own NEXT_DIST_DIR (once session 3a has landed, use
  its visual-server helper). Never run two booted suites at once
  (test:images, test:studio, test:creator-build and this program collide).
- Money: the wallet gate is real even under CHAR_FAKE_INFERENCE and
  CHAR_FAKE_IMAGE. They fake only the provider HTTP; reserve, settle and debit
  all run. visual-rich's balance renders in the sidebar of every full-shell
  page, so never spend from, or top up, a persistent fixture account in a
  capture run. Stripe is test mode only: stop if STRIPE_SECRET_KEY is not
  sk_test_…. Use named test tokens only (pm_card_visa), never a raw card number.
- Repo rules apply (CLAUDE.md auto-loads). Run `npm run typecheck` (both
  projects, never a bare tsc) and `npm run lint` clean. DB teardown goes through
  wipeTestFootprint(), and `npm run test:db-residue` must stay green. Commit
  and push only as the decisions file allows (commits go through the
  git-committer agent), on the branch it names.
- Handoff, at the end of the session:
  (1) tick your item in the tracker at the top of visual-testing-prompts.md;
  (2) append a dated entry to the "Session log" section at the end of
      visual-regression.md (create it if missing): what landed, what was
      measured, what is left, the assumptions you made, and anything the
      next session must know;
  (3) commit, as the decisions file allows;
  (4) report honestly: tested vs not, and money spent.

THIS SESSION (10)
Cover what emulated-viewport screenshots structurally CANNOT catch, and wire
the program into everyday development.

PRECONDITION
"9b." is ticked. If it isn't, say what is missing and do only the steps that
don't depend on it.

1. docs/testing/device-checklist.md — at most one page, run before releases.
   - Cover a real iPhone (Safari) and one real Android phone (Chrome), since
     the smallest emulated viewport is Android-class. Add a short iPad Safari
     section.
   - Only include what emulation misses:
     · dvh when the URL bar collapses;
     · the on-screen keyboard pushing the chat and studio composers, and the
       onboarding handle field;
     · safe-area insets on notched devices;
     · background scroll locked behind open sheets and dialogs (chat
       character sheet, More sheet, top-up sheet);
     · the long-press message sheet;
     · momentum scrolling in the filmstrip, gallery and lightbox rail;
     · swipe and pinch in the image lightbox;
     · tap targets in the icon rail;
     · zen mode entering and leaving;
     · the consent modal;
     · the Stripe Payment Element inside the top-up sheet on real Safari.
   - Each item says where to go, what to do, and what "pass" looks like.

2. RECONCILE
   - Anything in the flow specs that only fails on real touch hardware moves
     onto the checklist.
   - Anything on the checklist that a screenshot or a machine check would
     catch becomes a spec state instead.
   Say what moved.

3. PROCESS WIRING
   - docs/feature-playbook.md must tell feature work three things (add
     whichever lines are missing):
     (a) a new page needs a crawl-manifest row; the drift guard in
         test:guards fails without one;
     (b) new UI states go into the matching flow spec;
     (c) run `npm run test:visual`, and on an intended change run
         `test:visual:update` and review the diff.
   - Link the device checklist and docs/testing/visual-triage.md from
     docs/README.md, which already links the other two testing docs.
   - Add one line to the CLAUDE.md "Tests" section naming test:visual,
     seed:visual, and where the docs live.

4. HOUSEKEEPING
   - The triage doc is either drained, or its remaining items are copied into
     one open-items list at the end of visual-regression.md.
   - .visual/, .next-visual and the storageState files are gitignored.
   - No stray untracked artifacts remain, and dead intermediate files are
     removed.

DEFINITION OF DONE
The checklist is written, and the playbook, docs index and CLAUDE.md are
updated. Report anything from earlier sessions that was left unfinished on
purpose. Tick "10." in the tracker and add a Session log entry.
```

---

## Notes

- **Dependency order:**

  | Session | Needs |
  | --- | --- |
  | 3a | — |
  | 3b | 3a |
  | 4a | 3b |
  | 4b | 4a |
  | 5a | 4b |
  | 5b | 5a |
  | 6a | 5b |
  | 6b | 6a |
  | 7 | 6b |
  | 8 | 5b |
  | 9a | 7 and 8 |
  | 9b | 9a |
  | 10 | 9b |

  Session 8 needs only 5b, so it can start before fix rounds finish. The flows then report new layout bugs into the triage doc for later rounds.
- **Seeds and baselines version together.** Changing seed *content* means updating the baselines. Reseeding on a different day does not, once the display clock (3b) is in, because the rendered dates come from the pinned instant, not from today.
- **Running the orchestrator:** see the header of `scripts/visual-program.mjs` for every flag. In short:

  ```
  git switch -c visual-regression                     # once (D1)
  node scripts/visual-program.mjs --dry-run           # parse + preflight, runs nothing
  caffeinate -i node scripts/visual-program.mjs       # the whole program, unattended
  node scripts/visual-program.mjs --status            # where it is
  ```

  It writes one log per session plus a summary to `.visual/program/` (gitignored).
  - **When it stops on a blocked question:** answer it under `### <session id>` at the end of `visual-decisions.md`, then run the same command again. It resumes that session with your answer.
  - **When it stops on a failure:** read that session's log, fix the problem or reset the step, then run it again. Everything already ticked is skipped.
- **Gender accent theming:** if it ever un-parks, add a theme dimension to a representative page subset, as §3 of the decision record says.
