# Visual-regression program: final report

**Period:** 2026-08-27 → 2026-10-01 · **Branch:** `visual-regression` (≈142 commits ahead of `main`, **not pushed**)
**Written for:** the owner, as a single read covering what was done, what broke, how it was fixed, why it was fixed that way, and what is still open.

The detailed records stay where they were: the contract and session-by-session log in
[`visual-regression.md`](visual-regression.md), every finding in [`visual-triage.md`](visual-triage.md), and
the standing decisions in [`visual-decisions.md`](visual-decisions.md). This report summarises them. Where it
disagrees with something said during the run, the numbers here were re-checked against those files and git.

---

## 1. In one minute

- **What it is.** An automated system that screenshots every page and every important UI state of the app,
  at 5 screen sizes and in 4 account states, and compares them against approved "baseline" images. A
  change that breaks a layout now fails a check instead of reaching users.
- **What it found.** 138 visual problems were filed. Of the serious ones, 6 were **broken** (users could not
  do something) and 56 **degraded** (usable but wrong). **50 are fixed, 3 are "won't fix" by your decision,
  and 9 degraded ones are still open.** The open ones were found late, by the flow specs, after the fix
  rounds had closed. About 75 cosmetic issues are logged; most are left open on purpose.
- **Biggest real bugs found.** These are not just visuals:
  - "Active sessions" was broken for anyone signed in more than 24 h;
  - Discover's **"Trending now" shelf had silently never rendered since June**;
  - attached lorebooks showed as "none";
  - several pages showed **"nothing here" when the data had actually failed to load**;
  - the image viewer exposed the machine-composed prompt;
  - admin usage showed raw user ids.
- **What you now have:**
  - `npm run test:visual`, the gate;
  - 1,351 committed **x86** baselines;
  - a CI workflow on GitHub-hosted runners, sharded by screen size;
  - 10 scripted user flows;
  - a real-device checklist.
- **The big operational lessons:**
  - your 16 GB Mac can't run this reliably, because the app's dev server needs about 18–20 GB at peak;
  - baselines must be made on x86 Linux, not on the Mac (Apple Silicon renders pixels slightly differently);
  - the run was slowed by tooling problems, now fixed, more than by the app.
- **Before merging:**
  - review 142 commits, which include real product fixes and **DB migration 0094**;
  - expect the **first CI run to fail on memory** (see §10).

---

## 2. Purpose: why this work was done

**The problem.** Char is used mostly on phones, but it was built and checked mostly on a desktop browser.
Layout bugs on small screens were found by chance or by users. Typical examples: a button hidden under the
tab bar, text squeezed to nothing, a page that scrolls sideways. Checking manually doesn't scale:

| Dimension | Count |
|---|---|
| pages and page variants | ~90 |
| account states | 4 |
| screen sizes | 5 |
| interactive states (sheets, dialogs, loading, errors…) | dozens |

That's well over a thousand screens to look at after every change, which nobody does. And since there were
no checks, a fix to one page could silently break another.

**The goals:**
1. **Find** every responsive and visual problem across the whole app, once, systematically.
2. **Fix** them at the root, so whole classes of bugs go away rather than single instances.
3. **Prevent regressions:** make the current, fixed look the approved baseline, so any future change that
   alters it fails automatically, locally and in CI, instead of reaching users.
4. **Make it repeatable and cheap to run:** deterministic data, a frozen clock, no paid AI calls, and one
   command.
5. **Cover what emulation can't:** a short real-device checklist for things like iOS keyboard and
   safe-area behaviour.

**What it is not:** it doesn't test business logic or security (other suites do that), and it doesn't
replace real phones. It catches what **renders** wrong.

---

## 3. What it checked

### Screen sizes (5 viewports)

| Name | Size | Emulates | Why this size |
|---|---|---|---|
| `phone-sm` | 360 × 800 | Pixel 7: touch, mobile UA, high-DPI | the smallest common Android width; most overflow bugs appear here first |
| `phone` | 430 × 932 | iPhone 15 Pro Max | the largest phone; catches "fits at 360 but breaks at 430" |
| `tablet` | 744 × 1133 | touch, not "mobile" | iPad mini portrait; the app's in-between layouts |
| `laptop` | 1180 × 820 | **touch** + wide | a touch laptop: wide screen, but no mouse hover |
| `desktop` | 1440 × 900 | mouse | the layout the app was designed on |

### Account states (4)
- **guest:** logged out; the public pages, auth pages and the guest sidebar;
- **rich:** a user with content everywhere: chats, characters, images, a funded wallet, and a
  maximum-length character name as a stress test;
- **empty:** a brand-new user with nothing and a $0 wallet, which tests every empty state and the first-run
  experience;
- **admin:** an admin with 2FA, covering every `/admin` page.

### Pages: the crawl
- **88 crawl rows,** covering every page in the app's URL inventory, plus one extra sort or tab per page
  that has them. That's **143 page-states** across the 4 accounts. A drift guard fails the build if someone
  adds a page without a crawl row, so coverage can't silently fall behind.
- Each page-state is captured at all 5 sizes, giving **~720 crawl screenshots per run.**

### Interactive states: the 10 flow specs
The crawl only sees a page as it first loads. The flow specs script the states behind clicks and slow or
failed requests, about 630 more screenshots:

| Flow | Examples of states captured |
|---|---|
| chat core | base; "typing…" (request held); error banner with Retry; zero balance; the collapsed header |
| chat panels | zen and cinematic zen; the character sheet as a bottom sheet, slot and reflow; side panels |
| studio | the finder (mine / community); starters; a session thread; funded vs unfunded |
| ideas / creator | spark page and "Try:" chips; suggestions arriving; cast waiting states; the Ready card |
| images | `/images` sort, subject and status filters; the private viewer with rail, reactions, share sheet and publish |
| community | Discover card → overlay (incl. its loading frame); character page gallery; comments; publish confirm |
| lists | `/chats` drafts and archived, sort, time window, empty search; the `/s` toolbar |
| navigation & shells | guest sidebar; collapsed sidebar; the rail with its overlay; the mobile "More" sheet |
| auth & onboarding | login/signup with errors; forgot/reset password; the 2FA challenge and a wrong code; onboarding DOB |
| billing | billing for the rich and $0 users; the top-up sheet steps |

### Machine checks on every screenshot (step 5b)
- **horizontal overflow:** names the offending element;
- **console errors and hydration errors;**
- **failed network requests;**
- **the Next.js error overlay;**
- **tap targets smaller than 24 × 24 px** on touch viewports (WCAG 2.5.8);
- **wrong URL or status:** a capture that redirected or 404'd fails instead of saving the wrong page.

### Correctness of the pictures themselves
- **The determinism proof (5a):** the same page captured repeatedly must be pixel-identical. Rendering
  flags were pinned until it was.
- **The real-content pass (6b):** real model text and real images were captured once, to find what the
  tidy fakes hide. Those messy shapes were then added to the seed, so the gate keeps exercising them.
- **The 1 px experiment (9a):** a deliberate 1-pixel change must fail the gate, with an
  actual/expected/diff image. It did, in about 1 minute.
- **The flake budget (9a):** consecutive full runs with zero unexpected diffs.

---

## 4. How it works, and why it was built this way

Responsive testing used to be manual. The program replaced it with a pipeline:

1. **Crawl:** load every page in 4 states (logged out; a "rich" user with lots of content; an "empty"
   brand-new user; an admin with 2FA) at 5 viewports (360 px phone, 430 px phone, tablet, laptop, desktop),
   and save a screenshot.
2. **Machine checks** on every screenshot: horizontal overflow, console errors, failed requests, the Next
   error overlay, tap targets under 24 px, unexpected redirects.
3. **Triage:** look at every screenshot, file each problem with a severity and its likely source file.
4. **Fix rounds:** fix the problems at their root cause, re-screenshot, check nothing else moved.
5. **Flow specs:** script the interactive states a crawl can't reach (open sheets, a chat mid-reply,
   payment steps, errors).
6. **Baselines + gate:** approve the screenshots as "expected" and fail any future change that alters them.

**Why everything is fake and pinned.** A screenshot comparison is useless if the same page renders
differently twice. So the visual server pins everything:
- **fake AI replies and fake image generation:** free, and identical every time;
- **a frozen display clock:** "3 days ago" never changes;
- **its own database, reset and re-seeded from scratch on every run;**
- **its own port and build folder,** so it never touches your dev server.

These fakes exist **only in dev mode** and are deliberately hard-disabled in production builds. That design
decision explains several constraints below.

**How it ran.** `scripts/visual-program.mjs` is an orchestrator. For each of the 15 steps, it starts a fresh,
unattended Claude Code session with that step's prompt. Each session works, commits and ticks its own
item; your standing answers live in `visual-decisions.md`. Plan-heavy steps run in three phases: a plan,
an independent review of that plan, then execution.

---

## 5. Timeline

| Step | What | Done |
|---|---|---|
| 1–2 | Program doc, decisions, fixture accounts and seed | 2026-08-27 |
| 3a–4b | Dedicated server/DB, display clock, nondeterminism sweep, flow users | 2026-09-27 |
| 5a–5b | Playwright crawl, determinism proof, machine checks, contact sheet, drift guard | 2026-09-28 |
| 6a | Triage of all 4 account states (720 captures) | 2026-09-28 |
| 6b | Real-content pass (real model text and images, to see what fakes hide) | 2026-09-29 |
| 7 | Fix rounds (10 rounds) | 2026-09-29 |
| 8 | 10 flow specs | 2026-09-29 |
| 9a | Baselines + local gate (failed on the Mac, redone on an x86 server) | 2026-10-01 |
| 9b | CI wiring | 2026-10-01 |
| 10 | Real-device checklist, process wiring | 2026-10-01 |

---

## 6. Results by the numbers

| | |
|---|---|
| Captures per full run | ~1,350 screenshots (1,060 tests: crawl + 10 flows × 5 viewports) |
| Findings filed | 138 (6 broken · 56 degraded · ~75 cosmetic) |
| Broken | 5 fixed · 1 won't-fix (admin on phones) |
| Degraded | 45 fixed · 2 won't-fix (admin on phones) · **9 open** |
| Product code touched | 138 files under `src/` (+2,042 / −719 lines) |
| Branch total | 1,570 files (1,351 are baseline PNGs) |
| Baselines' git size | ≈192 MB, just under your 200 MB Git LFS line (D14) |
| Full gate run | 53–57 min at 4 workers on a 16-vCPU x86 box |
| CI rehearsal | all 5 viewport shards green, 1,036 passed / 0 failed / 0 flaky |
| Claude session cost | ≈ **$487** ($398.83 on the Mac + $88.23 on the server) |
| Provider spend | $0 (all fakes) |

---

## 7. Product bugs found, and how they were fixed (by root cause)

The triage grouped findings by **root cause** (S1–S12), so each fix landed once at the source instead of
being patched page by page. That's why many commits fix "a shared primitive" rather than one page.

### S1: the mobile tab bar's height was hand-typed in every component that sits above it
- **Symptom:** on phones, the fixed "Start chat / Remix" bar (character page), "Use this persona", and the
  story's Fork band sat **under** the guest tab bar. Guests literally could not tap them (VT-001, VT-002:
  **broken**; VT-003).
- **Fix:** one CSS variable, `--tab-bar-clearance` in `globals.css`, that every docked bar uses.
- **Why that way:** the bug existed because each component copied the height. A single source makes the
  next tab-bar change impossible to miss.

### S2: a row where one child can't shrink, so its neighbour's text is crushed or pushed off-screen
- **Symptom:**
  - the character editor's Name input was squeezed to ~45 px on phones (VT-016, **broken**);
  - model names on `/connection` collapsed to nothing (VT-020);
  - the saved-connection row read "D. C. Active Rename Delete" (VT-021);
  - `/chats` chips ran under the action column (VT-022);
  - the cast Ready card scrolled sideways (VT-019);
  - the studio header name ran under ⚙ (VT-023);
  - the highlights card overflowed by 21 px (VT-004).
- **Fix:** let these rows **wrap** (`flex-wrap`, `min-w-0`) instead of forcing one line; size tracks with
  `min-content`/`minmax(0,1fr)`.
- **Why:** intrinsic sizing works at every width. Adding breakpoint overrides would have fixed 360 px and
  broken 430 px.

### S4: sideways-scrolling tab and pill rows with hidden scrollbars and no hint
- **Symptom:** the active Settings tab, two Gallery sorts, Profile's "Personas" and the whole admin tab bar
  were off-screen with nothing telling you to scroll. The admin nav was 728 px wide, so every admin page
  scrolled sideways (VT-006, VT-025, VT-026, VT-071).
- **Fix:** a new shared primitive, **`ScrollRow`** (`components/ui/scroll-row.tsx`), used by all of them.
  It fades the hidden edge and scrolls the active item into view.
- **Why:** four hand-rolled rows had the same flaw; one component fixes all four and every future row.

### S5: `RailShell` gave pages below `lg` no navigation and no height bound
- **Symptom:** `/studio` had **no navigation at all** on phones (VT-017), and a studio session grew taller
  than the screen, so the composer wasn't pinned (VT-018).
- **Fix:** the studio home now uses the full `AppShell` (tab bar, header). The studio layout is split the
  way `/chats` already was: gates in one layout, shells in two child layouts. `RailShell` bounds its body
  height, so the thread scrolls instead of the page.
- **Why:** it reuses the established `/chats` pattern from CLAUDE.md rather than inventing a third shape.

### S6: touch assumed from screen width
- **Symptom:** "Branch from here" was hover-only on any screen ≥ `lg`, so it was **invisible on touch
  tablets and laptops** (VT-029). Several touch targets were 16–22 px (VT-007, VT-032, VT-033).
- **Fix:**
  - hide-on-hover now requires a **mouse** (`lg:pointer-fine:`), not just a wide screen;
  - small targets grow to 24 px **only on touch** (`pointer-coarse:`), so desktop layout is unchanged.
- **Why:** width doesn't tell you whether there's a mouse. 24 px is WCAG 2.5.8's minimum and what the
  machine check measures.

### S7: a failed load displayed as "empty"
- **Symptom:** when a request failed, pages said "No transactions yet", "0 chats", or a blank catalog
  instead of an error. An outage looked like an empty account. Affected:
  - Billing ledger (VT-057);
  - Usage log (VT-058);
  - Account sessions, which showed the error **and** "Loading…" forever (VT-030);
  - Flow playground (VT-084);
  - Engagement analytics (VT-085).
- **Fix:** each renders **error (with Retry) → loading → empty**, with tests (`billing-form.test.tsx`,
  `usage-table.test.tsx`). Admin loaders now throw instead of swallowing.
- **Why:** this is exactly your fragility rules 7 and 13. An outage must never read as "$0 / no data".

### S10: admin was built desktop-only
- **Decision (yours, 2026-09-29):** admin is supported on **desktop and tablet**, not phones. The phone-only
  findings were closed as won't-fix (VT-070, VT-081, VT-083). The tablet halves were fixed: the moderation
  queue fits 744 px, analytics tables are sortable from `sm`, and the promo table shows every column
  (VT-072, VT-080, VT-082).

### S11: real model text isn't the fake's clean prose
- **Symptom:** chat titles kept raw markdown and were cut mid-word (VT-097). Speech lost its amber colour
  across a paragraph break or with mismatched curly/straight quotes (VT-098).
- **Fix:** titles go through the shared `messageSnippet` (strip markers, cut on a word). `wrapQuotes` pairs
  all quote styles and carries speech across line breaks. The seed now contains these shapes, so the fake
  data exercises them.
- **Why the real-content pass mattered:** the fakes produce tidy text, so these bugs were invisible until
  step 6b used real model output. The lasting fix includes **seeding the messy shapes**, so the gate keeps
  catching them.

### S3, S12: fixture problems, not product problems
The fake data was too small and too uniform: a one-card public catalog, flat-colour images, one-word
labels and empty fields. It **hid** bugs (crops, wrapping, clamps). Several product bugs were found only
after the seed was made "real-shaped". These include the Voice card never clamping (VT-103), desire chips
reading as the next input (VT-102), and billing's minus sign wrapping (VT-101). **Still open:** the public
catalog is still one card, so Discover's grid at multiple cards is never baselined.

### Individually notable bugs

| ID | What was wrong | Fix | Why it matters |
|---|---|---|---|
| **VT-118** (broken) | "Active sessions" returned 403 for anyone signed in > 24 h (Better Auth's `freshAge`) | Our own `GET /api/account/sessions` (`withUser`, scoped by userId), with `freshAge` unchanged | Your choice: viewing isn't sensitive, so revoking still requires a fresh session. **See §10: it returns session tokens.** |
| **VT-119** | Discover **"Trending now" never rendered**, because its SQL failed on every run, and a bare `catch` turned that into "no data". Broken since **2026-06-24**. | Fixed the query; the shelves' bare `catch` became `shelfFallback`, which reports real errors | A silent failure for 3 months; real users will now **see a new shelf** |
| **VT-096** (broken) | Attached lorebooks showed "No books attached yet" on the editor and `/lore` | Pass `lineageId`; the lookup now throws on the wrong id type | Users thought their lorebooks were detached |
| **VT-100** | The image viewer's "made with" showed the machine-composed provider prompt, and "Reuse" pasted it into Studio | **Migration 0094** adds `generated_image.user_prompt`; the viewer shows the user's own words | The composed prompt is meant to be server-only |
| **VT-073 / 074** | The promo admin raised a false "bug or tamper" alarm for the studio free-image campaign and mislabelled its redemptions | An exhaustive config parser per campaign kind | It was a hand-written two-way check that missed a third kind |
| **VT-077** | Admin usage printed raw internal user ids | Map ids to emails like the other admin routes | |
| **VT-079** | Analytics charts skipped idle days, so trends looked wrong | One shared zero-fill (`fillDailySeries`) for every daily chart | |
| **VT-031** | The last reply's Continue/Regenerate row scrolled out of view on phones | The chat scroller re-pins on resize while pinned | Late-mounting notices pushed it away |
| — | Onboarding's birth-year list used the real clock | Uses the display clock | It made the screenshot change over time |

---

## 8. Responsive issues detected and fixed, by screen size

These are the layout problems specifically, the core of what the program was for. "Fixed" means
re-captured at every viewport after the fix, and the end-of-round regression crawl showed no unintended
change anywhere else.

### Phones (360 and 430 px)
The bulk of the problems, as expected.

| ID | Problem | Status / fix |
|---|---|---|
| VT-001 | Character page: guests **couldn't reach Start chat / Remix**: the bar sat under the tab bar | ✅ every docked bar uses `--tab-bar-clearance` |
| VT-002 | Persona page: guests **couldn't reach "Use this persona"** | ✅ same fix |
| VT-003 | Story page: the Fork band half under the tab bar | ✅ same fix |
| VT-016 | Character editor: **Name input squeezed to ~45 px** | ✅ portrait column sized to its content; Name ~128 px |
| VT-004 | Character page: highlights card overflows the screen by 21 px | ✅ grid track can shrink |
| VT-019 | Cast page: Ready card's action row runs off-screen; page scrolls sideways | ✅ actions wrap under the name |
| VT-020 | `/connection`: model names collapse to nothing | ✅ price wraps to its own line |
| VT-021 | `/connection`: saved row reads "D. C. Active Rename Delete" | ✅ row wraps below `sm` |
| VT-022 | `/chats`: chips overflow into the actions; title collapses | ✅ chips wrap under the title |
| VT-023 | Studio header: name runs under the ⚙ button | ✅ name truncates |
| VT-024 | Ideas: the "6 more suggestions · ~$0.04" pill clipped at 360 | ✅ action row wraps |
| VT-006 | Gallery: two sort tabs hidden, no scroll hint | ✅ new `ScrollRow` (fade + active item in view) |
| VT-025 | Settings: active tab and "Usage" off-screen, no hint | ✅ `ScrollRow` |
| VT-026 | Profile: "Personas" tab hidden, no hint | ✅ `ScrollRow` |
| VT-071 | Admin tab nav 728 px wide, so **every admin page scrolled sideways** | ✅ `ScrollRow` |
| VT-017 | `/studio`: **no navigation at all** below `lg` | ✅ studio home uses the full app shell |
| VT-018 | Studio session taller than the screen; composer not pinned | ✅ rail shell bounds the height |
| VT-031 | Chat: last reply's Continue/Regenerate row scrolled out of view | ✅ scroller re-pins when layout shifts |
| VT-056 | `/inbox`: no tab lit on mobile | ✅ the mobile bell shows as active |
| VT-101 | Billing: the minus sign wraps away from its amount | ✅ signed amounts stay on one line |
| VT-102 | Character editor: desire chips read as the next field's input | ✅ each group labelled above its chips |
| VT-103 | Cast Voice card: greeting never clamped; pager moves | ✅ shared 6-line clamp; pager leads |
| VT-078 | Admin analytics: Top users table widens every card to ~538 px | ✅ cards capped; table scrolls inside |
| VT-075/076 | Admin char models: rows/selects overflow the card | ✅ wrap and cap at the card |
| VT-007 | Image lightbox: touch targets under 24 px | ✅ grown to 24 px on touch |
| VT-033 | Footer links, "open full editor", crop slider: tiny targets | ✅ 24 px on touch only |
| VT-070, 081, 083 | Admin moderation item, billing users, prompts index on phones | ⛔ won't fix: admin is desktop/tablet (your decision) |
| VT-099 | Collapsed chat header squeezes the name to "Se…" | ⏳ **open** |
| VT-121 | Collapsed chat header's name button ~22 px | ⏳ **open** |
| VT-124 | Character sheet footer / origin-idea links tiny | ⏳ **open** |
| VT-127 | Top-up sheet: "Pay" below the fold | ⏳ **open** (also at laptop/desktop) |

### Tablet (744 px)

| ID | Problem | Status / fix |
|---|---|---|
| VT-072 | Moderation queue row grid **overlapped** | ✅ tighter tracks below `lg`; fits 744 px |
| VT-080 | Analytics lists **couldn't be sorted** | ✅ sortable table shown from `sm` |
| VT-082 | Promo redemptions: WHEN column hidden | ✅ table floor 560 px |
| VT-075 | Char models: Edit lands off the card | ✅ rows wrap |
| VT-017 | `/studio` without navigation (also phones) | ✅ |
| VT-028 | Character editor: **Save ~2,500 px below the fields** (also laptop/desktop) | ✅ Save bar sticky at every width |
| VT-123 | Chat scene chip ~16 px (also laptop) | ⏳ **open** |

### Touch laptop (1180 px, no mouse)
A category the app had never considered: a wide screen without hover.

| ID | Problem | Status / fix |
|---|---|---|
| VT-029 | Story: **"Branch from here" invisible on touch screens ≥ `lg`** (it was hover-only) | ✅ hidden only with a real mouse (`lg:pointer-fine:`) |
| VT-032 | Rail headers' switchers ~17 px | ✅ 24 px on touch |
| VT-027 | Usage log clips its Est. cost column (also desktop) | ✅ prompt/completion fold under Total; 6 columns |

### Desktop (1440 px)

| ID | Problem | Status / fix |
|---|---|---|
| VT-027 | Usage log clips Est. cost | ✅ (above) |
| VT-028 | Save far below an uncapped image grid | ✅ sticky Save bar |
| VT-133 | Reaction palette runs off the image rail | ⏳ **open** |
| VT-120 | Character without avatar shows a broken image in chat (every size, clearest here) | ⏳ **open** |

### Every size (layout logic, not one breakpoint)
- **VT-005:** Discover's spotlight lost its art when alone. ✅ 3:4 minimum aspect.
- **VT-098:** speech colour broke across paragraphs or mismatched quotes. ✅
- **VT-097:** chat titles with raw markdown, cut mid-word. ✅
- Plus the **failed-load-shown-as-empty** group (VT-030, 057, 058, 084, 085). ✅

### Responsive patterns that were fixed once, for the whole app
These are the reusable outcomes. New pages get the fix automatically by using the shared piece:

| Pattern | Shared fix | Rule for future code |
|---|---|---|
| things docked above the mobile tab bar | `--tab-bar-clearance` (`globals.css`) | never hand-type the tab bar height |
| sideways-scrolling tabs and pills | `ScrollRow` (`components/ui/scroll-row.tsx`) | never a bare `overflow-x-auto` row with a hidden scrollbar |
| rows that crush their text | `flex-wrap` / `min-w-0` / `minmax(0,1fr)` | let rows wrap; don't add breakpoint hacks |
| hover-only controls | `lg:pointer-fine:` | "wide" doesn't mean "has a mouse" |
| tiny touch targets | `pointer-coarse:` → 24 px | grow on touch only; desktop unchanged |
| rail pages below `lg` | `RailShell` bounds its height; the studio home uses `AppShell` | follow the `/chats` gates-vs-shells split |

---

## 9. What went wrong while running the program, and how each was solved

The app was only part of the difficulty. Most of the delays came from the tooling and the machine.

### 9.1 Sessions were forced to stop mid-work
- **What:** in unattended mode (`claude -p` with a required JSON result), a session that started a crawl
  **in the background** and ended its turn to wait was **immediately forced to return its result**.
  Background work died with it. One triage round produced nothing.
- **Fix:** a rule in the orchestrator's prompt: keep crawls, servers and sub-agents in the foreground;
  never end a turn while work runs.
- **Why:** in that mode, ending a turn *is* the final answer, so the only safe pattern is foreground work.

### 9.2 Runs killed by memory pressure, a deleted cache, and a slow warm-up
- **What:**
  - on your 16 GB Mac, Claude Code's low-memory protection **killed the whole program** (and your dev
    server) mid-round;
  - every crawl also spent **~9–11 min "warming up"**, compiling every page in dev mode, even when it only
    captured 6 screenshots.
- **Fixes:**
  - the program was relaunched fully detached, so the protection can't reap it;
  - a filtered crawl now **warms only the pages it captures**: a 30-capture crawl dropped from ~10 min to
    **2.7 min** (`1cb26ec85`).
- **Tried and rejected:**
  - *Keeping Turbopack's compile cache between boots:* measured only 4% faster (662 s → 633 s), so it was
    removed.
  - *Crawling a production build:* impossible, because production builds hard-disable every fake
    (inference, images, clock, blob store). Adding a "test build" that re-enables fakes inside a production
    bundle would risk a production build running with free fake inference, so it was rejected on security
    grounds.

### 9.3 A fix round reported "failed" when it had succeeded
- **What:** the "only report done if your item is ticked" rule made a successful fix round (5 fixes,
  committed) report "failed", because step 7 stays unticked until *all* findings are fixed. The
  orchestrator stopped.
- **Fix:** the wording now says a committed round that lowers the open count is "done".

### 9.4 Questions only you could answer were silently skipped
- **What:** two broken findings depended on decisions reserved for you (admin on phones, and the sessions
  security posture). Sessions kept skipping them rather than escalating, so step 7 could never finish.
- **Fix:** a session finally escalated 5 questions. You answered them (`### 7` in the decisions file),
  including raising the round cap to 12.

### 9.5 The Mac couldn't finish step 9a
- **What:** 9a needed **3 consecutive clean full runs** (about 1–1.7 h each on the Mac). Under memory
  pressure the dev server **froze for 85–90 s at a time**, timing-sensitive pages flaked, and every flaky
  run reset the count. The orchestrator's **8-hour timeout killed the session** before it could commit.
- **Root cause found:** Turbopack wrote its compile cache to disk (gigabytes) while the visual server
  deleted that cache on every boot. It was **pure cost**, and the writes stalled requests.
- **Fixes:**
  - the disk cache is turned off for the visual server only (`0a14596f7`). That ended the stalls.
  - the step was **moved to an x86 Linux server** (decision D17, your call): 16 vCPU and 30 GB, native
    Docker, and the 16 h timeout.
  - nothing was lost: 9a's code was committed as WIP first; the arm64 baselines were backed up and then
    regenerated on x86.

### 9.6 Baselines made on the Mac would not match CI
- **What:** Chromium on Apple Silicon (arm64) and on x86 renders anti-aliasing slightly differently. Mac
  baselines would fail on GitHub's x86 runners.
- **Fix:** all 1,351 baselines were regenerated on x86. **From now on, never run `test:visual:update` on
  the Mac.**

### 9.7 A fresh machine couldn't even seed
- **What:** the visual server silently used each developer's **gitignored** model catalogs
  (`data/*-models.yaml`). On a fresh machine (and in CI) there were none, so seeding failed.
- **Fix:** the visual server is pinned to the **committed** example catalogs (`aaf9871cc`), and the missing
  `char-flash` model was added to the example (`c4283d309`).
- **Why:** screenshots must come from committed inputs, or every machine renders different model lists.

### 9.8 More CPU didn't make it much faster
- **What:** on the 16-core server, 4 workers ran at ~25–27 screenshots/min, barely faster than the Mac.
- **Cause:** every browser is served by **one `next dev` process**, which uses ~1.8 cores (one Node event
  loop) while the machine sat 65% idle. Dev mode added ~900 ms of queueing to trivial requests.
- **Measured:** 8 workers ran 2× faster but flaked, so **4 workers** is the recommended setting.
- **What would scale:** multiple dev servers (not built). CI works around it by **sharding per viewport**
  across 5 parallel jobs.

### 9.9 A measurement error, corrected
- 9a reported the dev server at "2 GB". 9b found that 9a's memory sampler was measuring the wrong thing:
  the real figure is **~18 GB per run** (RssAnon 17.9 GB). The Turbopack memory budget doesn't change it
  (tested at 256 MB: no difference).
- The disk-cache fix removed the **stalls**, not the memory use. This matters for CI; see §10.

### 9.10 Housekeeping issues (no impact on results)
- The git-committer agent kept writing a Sonnet co-author line; every commit was amended to the Opus line
  you asked for.
- A few monitoring scripts looped forever on the server and were cleaned up before shutdown.

---

## 10. Open items, in the order to deal with them

1. **Review the branch before merging.** About 142 commits, of which the product fixes in §7 and §8 are the
   important part (`git log main..visual-regression`). It includes **migration 0094**
   (`generated_image.user_prompt`), so deploys run it like any migration.
2. **The first CI run is expected to fail on memory.** The workflow (`.github/workflows/visual.yml`) runs on
   GitHub-hosted `ubuntu-latest` only (never your self-hosted runner), with 5 parallel shards: nightly,
   manual, and PRs touching UI paths. A shard's dev server needs ~20 GB; a standard hosted runner has
   8–16 GB. **You need to decide:**
   - **(a) a larger hosted runner,** which costs money; or
   - **(b) reduce the dev server's footprint** (product/infra work).

   The workflow file lists the tuning order after the first real run.
3. **The new sessions route returns session tokens to the browser.** It mirrors Better Auth's own list,
   because revoking needs the token. But an XSS on `/settings/account` could read every device's token. A
   tighter design returns opaque ids and revokes server-side. **Security decision, yours.**
4. **9 open degraded findings,** found by the flow specs after the fix rounds closed:
   - VT-099: the collapsed mobile chat header squeezes the name to "Se…";
   - VT-120: a character with no avatar shows a broken image in chat;
   - VT-121, VT-123, VT-124: touch targets of ~16–22 px (chat name button, scene chip, sheet links);
   - VT-126: a new studio session can lose its first turn (an opener-vs-fetch race), which is a real bug,
     not just visual;
   - VT-127: the top-up sheet's "Pay" sits below the fold;
   - VT-133: the reaction palette runs off the image rail;
   - VT-135: a failed comment shows the browser's raw "Failed to fetch".
5. **Baselines, going forward:**
   - regenerate **only on x86** (CI or a temporary server);
   - plan **Git LFS** before the next full re-baseline, which will cross 200 MB;
   - consider adding a manual CI job that updates baselines, since none exists yet.
6. **Gate loose ends (9a/9b):**
   - one green run at 1 worker was never done;
   - the "3 clean runs" were 2 fully green plus one zero-diff run with a missing baseline;
   - an intermittent "dead deep routes after boot" glitch (open item 23) is worked around by an automatic
     reboot, but its root cause is unknown.
7. **Cosmetic findings and copy:**
   - about 25 cosmetic findings are open, including empty-state copy written for users who already have
     content (S8) and the footer sitting outside the full-height shell (S9: a blank band on short pages);
   - these are optional and need your copy approval where text changes;
   - the one-card public catalog (S3) means Discover's multi-card grid isn't baselined.
8. **Cleanup when convenient:**
   - `.visual/server/` (~770 MB of server logs and benchmarks, gitignored);
   - old stashes from interrupted runs (`git stash list`).

---

## 11. How to use what was built

| Task | Command / file |
|---|---|
| Check UI changes (now required by CLAUDE.md and the feature playbook) | `npm run test:visual` |
| Check one page/state | `npm run test:visual -- --grep "rich chat" --project=desktop --no-deps` |
| Accept an **intended** visual change | `npm run test:visual:update`, **on x86 only**; review the PNG diff in the PR like code |
| A diff you didn't intend | That's a regression: fix the code, not the baseline |
| Crawl without comparing (exploration) | `npm run test:visual:crawl` then `npm run visual:report` (contact sheet) |
| Before a release | [`device-checklist.md`](device-checklist.md): real phones, for what emulation can't see |
| The contract, tolerances, CI notes | [`visual-regression.md`](visual-regression.md) §6 |

**Running it locally on the Mac:** close other `next dev` servers first. The visual server needs most of
your 16 GB. Use `--grep … --no-deps` filtered runs for quick checks; a full run is slow and may flake there.

---

## 12. Decisions you made during the program

- **2026-09-29, the answers under `### 7`:**
  1. admin is desktop/tablet only;
  2. sessions are listed via our own `withUser` route, with `freshAge` unchanged;
  3. the image viewer shows the user's own words;
  4. VT-073, 074, 077, 079 and 119 are approved as bug fixes;
  5. the round cap is raised to 12, and VT-099 moved to the flow specs.
- **Crawl speed:** keep the filtered warm-up; drop the compile-cache reuse; no production-build crawl
  (security).
- **D17:** run 9a on an x86 server; full gate scope (all 5 viewports); benchmark the workers.
- The server was deleted after a checksum-verified copy of everything to the Mac (`.visual/server/`).
