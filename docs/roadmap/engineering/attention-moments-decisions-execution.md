# Attention moments — executing the owner decisions (Sessions 6–7)

Continues `attention-moments-execution-sessions.md` (Sessions 1–5 ✅). The five
product calls in `attention-moments-owner-decisions.md` were all decided
2026-10-15 (option A each). This document is the spec AND the ledger for
building them: three **self-contained prompts** to paste into a clean Claude Code
session, in order — two build sessions and one independent visual
verification of both. The agent flips its row on the board, marks its prompt done,
and writes what it left behind under its own prompt.

Why two runs and not one: Session 6 is constants and slot rules in three files
with one browse flow that proves all four decisions at once; Session 7 threads a
refetch into three distant client modules, each needing its own verification
(a real send, a real publish, a real build). A failure in 7 must not block 6.

**How to run a session.** Fresh Claude Code session in the repo, `/model` →
the model + effort from the board, paste the prompt. **Mode** says how the
prompt begins: `/feature` loads the definition-of-done skill and builds straight
away; **plan mode → /feature** enters plan mode first and waits for approval.
Rules every prompt bakes in: own dev server (port 3030+, own `NEXT_DIST_DIR`,
`CHAR_FAKE_INFERENCE=1` + `CHAR_FAKE_IMAGE=1`, never touch a running `next dev`,
`rm -rf .next-<session>` after, `git checkout tsconfig.json` before committing);
`/browse` with one chain per check at 360×800, 390×844, 430×932 and 1280×900,
`pointer: coarse` rules forced on before judging any phone screenshot (memory
"Touch styles preview"); commits via the `git-committer` agent on a branch, merge
into `main`, push `main` (gh account `navid-kalaei`); `typecheck`, `lint`,
`test:guards` and the named suites before the report; honest report, never
"perfect".

## Status board

| # | Session | Decisions | Model | Effort | Mode | Status |
|---|---------|-----------|-------|--------|------|--------|
| 6 | Slot rules + welcome knobs: ask hold-after-toast, ask timer, welcome body/9 s, phone paper | 3, 4, 1, 2 | Fable 5.1 | high | /feature | ✅ |
| 7 | In-page unlock delivery: `refetchMoments()` after send, publish, cast-ready | 5 | Fable 5.1 | high | plan mode → /feature | ✅ |
| 8 | Independent visual verification of 6 + 7 on phone viewports + fixes | all | Opus 5.5 | high | /qa | ✅ |

Legend: ⬜ not started · 🔄 in progress · ✅ DONE.

---

## Session 6 — Slot rules + welcome knobs — ✅

**Model:** Fable 5.1 · **Effort:** high · **Mode:** /feature ·
**Skills:** `feature`, `browse`, `vercel-react-best-practices`, `web-design-guidelines`

```text
/feature

Read docs/roadmap/engineering/attention-moments-decisions-execution.md (this
board), docs/roadmap/engineering/attention-moments-owner-decisions.md (the
five decisions — every one is ✅ A, do not re-litigate any of them), then
docs/features/celebrations.md. You are Session 6. Flip your row to 🔄 now, ✅
when done. You implement decisions 3, 4, 1 and 2 — in that order, one commit
each — on branch feat/moments-decisions-1-4.

Read before writing: src/components/moments/moments-store.ts (the slot:
isHeld, evaluate, armTimer, setPathname), moments-host.tsx (the card; the
hover/focus pause), moments.tsx (the welcome trigger + the GET per
pathname), discord-ask.tsx, src/components/celebrations/celebrate.ts (the
presets + the two durations) and the three test files beside them. Every
change is at the root — the store, the preset table, a constant in ONE
place — never a per-caller patch. No new library, no setting, no opt-out UI.

DECISION 3 — ask holds until the next pathname after a toast showed.
moments-store.ts: a module flag `toastShownHere` set in evaluate() when a
TOAST becomes current, cleared in setPathname() on a real pathname change
(and in resetMoments). One clause in isHeld(): an ask is held while the flag
is set. A toast shelved by a modal and returning does not set it twice (it is
already set). moments-store.test.ts: a case that queues an achievement toast
and the ask on one pathname, runs the toast's timer and the gap, and asserts
the ask does NOT show until setPathname(next) + ASK_SETTLE_MS; a case that an
ask on a toast-free pathname still shows after the settle. celebrations.md
§Hold rules: one bullet.

DECISION 4 — 20 s auto-dismiss on the ask, counted as unanswered.
moments-store.ts: `export const ASK_TOAST_MS = 20_000` beside ASK_SETTLE_MS;
armTimer() arms for ANY current moment with `ms` (drop the kind === "toast"
check); the Moment.ms comment says "auto-dismiss; an ask's timer counts as
unanswered". discord-ask.tsx: `ms: ASK_TOAST_MS`, and its "no timer" doc
comment rewritten; onDismiss("timer") tracks discord_modal_dismissed with
method "timer" (keep the existing navigation/tap branches). The server row
is untouched: a timer dismissal stamps nothing beyond the "shown" already
written on onShow, so the 7-day re-show / max two is unchanged — assert that
in moments-store.test.ts (dismiss reason "timer", no "dismissed" stamp) and
check discord-ask.test.tsx still passes. The host's hover/focus pause now
applies to the ask — verify it does (hover the card in a chain: it stays).
celebrations.md: the "no timer" sentence in §The attention slot and the
Discord card paragraph.

DECISION 1 — drop the welcome body line, 12 s → 9 s.
moments.tsx: remove the `body:` line from the welcome showMoment (title +
note + links remain). celebrate.ts: WELCOME_TOAST_MS = 9_000. Pin in
celebrate.test.ts; the durations line in celebrations.md.

DECISION 2 — phone paper: below `sm`, 60 per cannon and a 600 ms stream.
celebrate.ts: `WELCOME_PER_CANNON_PHONE = 60`, `WELCOME_STREAM_MS_PHONE =
600`; the `welcome` case picks the pair by
`window.matchMedia("(max-width: 639px)")` (the same breakpoint Tailwind's
`sm` uses — read it from globals.css / the Tailwind config if it is not
640; never sniff UA or touch). Desktop numbers unchanged. Pins for both
tiers in celebrate.test.ts (jsdom: stub matchMedia both ways). The
"Counts are never scaled by device" sentence in celebrate.ts and
celebrations.md becomes "counts scale by viewport tier (the demo's visual
density, not its raw count), never by capability sniffing"; the presets
table gets the phone column.

VERIFY — mobile first; this is the part that matters. Boot your own dev
server. Use /browse, one chain per check, at 360×800, 390×844, 430×932 and
1280×900, pointer-coarse rules forced on before any phone judgment, cookies
`char.session_token` + `char_consent=1` for the QA account (memory
"dev-browser-pass-account"), a BRAND-NEW account for the welcome (dev mail
sink, memory "dev-mail-sink-and-email-preview"). Probe the slot with
[role=status].z-consent. Hover the h1 first in a chain that times a card.
 1. Welcome, new account, 390 then 360: the card is title + credit note +
    links only; measure its height (expect ≈ 40 px less than
    p1-05-landing-card-390.png / p1-24-welcome-360.png in
    .gstack/design-reports/screenshots/moments-s5/) and whether the first
    Discover card's name + chat pill are now visible beside/above it; time
    it leaving at ≈ 9 s; the paper at 1.5 s on 360 is visibly thinner than
    p1-24 and the card text is readable through it; 1280 paper unchanged.
    Reduced motion emulated: no paper, card still there.
 2. The sequence, same account, 390: send one message in the room → Back →
    Discover: "It begins" shows, leaves at ≈ 3.2 s, and NO ask follows on
    this pathname (wait 10 s, screenshot) → navigate to /chats → the ask
    shows after the settle → wait: it leaves by itself at ≈ 20 s with no
    tap → SQL: user_moment.discord_ask shown_count 1, dismissed_at NULL →
    age last_shown_at 8 days by SQL → navigate → it asks once more → age
    again → silence (max two). Separately: a fresh user with no toast
    pending lands on /chats → the ask still arrives after 1.5 s (the hold
    did not become a never).
 3. Geometry on 360×800 and 430×932 with the pointer-coarse rules on: both
    cards clear the tab bar and the safe-area inset (read the card's bottom
    vs --tab-bar-clearance), no horizontal scroll
    (scrollWidth === clientWidth), every control in the slot ≥ 44×44 by
    getBoundingClientRect, the ask's two actions never clipped, the card
    in the rail shell (a chat room via a focused-route hold releasing on
    Back) sits above nothing it covers. Focus the room's textarea with the
    ask pending → nothing shows until blur (soft-keyboard hold intact).
 4. Hover/focus pause on the ask at 1280: the timer does not fire while the
    pointer moves over it or a button has focus; leaving re-arms the full
    20 s. Tab order primary → secondary; Escape does not close it; the
    live region announces it once.
 5. Suites: npm run typecheck, npm run lint, npm run test:guards, npm run
    test:moments, npx vitest run src/components/moments
    src/components/celebrations src/lib/moments, and npm run test:visual
    scoped to the Discover + /chats rows if any geometry changed (triage
    per docs/testing/visual-triage.md; baselines are x86 — do not
    regenerate on a Mac, list the diff instead).

DONE MEANS: each decision's section in attention-moments-owner-decisions.md
gets a "**Shipped** <commit> (Session 6)" line under its Decision paragraph;
this board's row 6 is ✅; the Session 6 heading above says ✅. Commit via
git-committer on feat/moments-decisions-1-4 (one commit per decision + one
for docs), merge into main, push main. Write "Session 6 leftovers" under
your prompt: branch, server port, every screenshot path, what you measured
(heights, seconds), what you could not test (real iPhone Safari: safe-area
with the URL bar collapsed, the keyboard over the card, Reduce Motion — add
the row to docs/testing/device-checklist.md), and anything you changed that
the decisions did not name. Report what passed, what failed and was fixed,
what is untested — honestly. No "perfect".
```

### Session 6 leftovers

**Branch** `feat/moments-decisions-1-4` → main, 2026-10-16. **Commits:** decision 3
`779205100`, decision 4 `415a48089`, decision 1 `422350e87`, decision 2
`a85d1c5bc`, docs (this file + the owner decisions + `device-checklist.md`
§12 row 13). **Server:** own `next dev` on :3030 (`NEXT_DIST_DIR=.next-s6`,
`CHAR_FAKE_INFERENCE=1`, `CHAR_FAKE_IMAGE=1`, Turnstile blank), removed after.
**Driver:** gstack's headless browser (Aside is not installed on this Mac) plus
the repo Playwright for what it cannot emulate. Two brand-new accounts were made
through the real sign-up → verify → onboarding path (`s6-welcome-*@local.dev`,
handles `s6welcome` and the 20-character `s6stranger_longname1`); the QA account
(`navqastep2`) served the ask checks with its `user_moment` row deleted between
runs. Screenshots: `.gstack/design-reports/screenshots/moments-s6/`.

**Measured (all with the pointer-coarse rules forced on before any phone
judgment).**

| Check | Viewport | Expected | Measured | Result |
|---|---|---|---|---|
| Welcome height (decision 1) | 390 | ≈ 184 − 40 | 144 px (`s6-02-landing-now-390.png`) | pass |
| Welcome height, 20-char handle | 360 | ≈ 208 − 40 | 168 px (`s6-04-welcome-paper-1.5s-360.png`) | pass |
| First Discover card beside the welcome | 390 | name + chat pill visible | pill 577–605 vs card top 620: name and pill fully above the card (`s6-02-landing-now-390.png`) | pass |
| First Discover card beside the welcome | 360, 20-char handle | name + chat pill visible | card top 552 sits on the image's bottom edge: the name row and the pill (555–583) are still UNDER the card for its 9 s (`s6-04`); the image half stays tappable | **owner finding** — a three-line title at 360 eats the 40 px the body line gave back |
| Welcome duration | 390 / 360 / reduced motion | ≈ 9 s | 9.002 s / 9.010 s / 8.97 s | pass |
| Paper at 1.5 s (decision 2) | 360 vs `p1-24` | visibly thinner, text readable | `s6-04` vs `p1-24-welcome-360.png`: fewer pieces over the card, every line legible | pass (eye) |
| Paper at 1.5 s | 1280 vs `p4-01` | unchanged | `s6-05-welcome-paper-1.5s-1280.png` — same density | pass (eye) |
| Reduced motion (Playwright `reducedMotion: "reduce"`) | 390 | no canvas, card present | no `canvas[data-celebrations]`, card 144 px, `animationName: none`, 8.97 s (`pw-reduced-motion-welcome-1.5s-390.png`) | pass |
| The sequence (decision 3): send → Back → Back → Discover | 390 | "It begins" ≈ 3.2 s, then NOTHING on this pathname | toast 3.199 s (`s6-12`), slot empty at +11 s (`s6-13`) and still at +30 s | pass |
| Ask on the next pathname | 390 → `/chats` | after the settle | arrived; re-show after an 8-day age landed 1.395 s after load (`s6-15`) | pass |
| Ask timer (decision 4) | 390 | leaves ≈ 20 s, no tap | first show: gone between 16 and 22 s after the server stamp (probe cadence); re-show: 20.002 s exactly | pass |
| SQL after a timer dismissal | — | `shown_count` 1, `dismissed_at` NULL | `1 \| NULL \| NULL`; after the re-show `2 \| NULL`; aged again → silence (max two) | pass |
| Toast-free pathname still gets the ask | `/chats`, Discover | ≈ 1.5 s | 1.4 s (`/chats` reload), 1.7 s (Discover full load) | pass |
| Geometry: card bottom vs `--tab-bar-clearance` | 360 / 390 / 430 | clears 68 px + inset | ask bottom 720/764/852 against tab bar top 732/776/864; welcome 720/764/852; `scrollWidth === clientWidth` everywhere | pass |
| Controls ≥ 44 × 44 | 360 / 430 | every control | ask actions 114×44 and 99×44 on one row, never clipped; welcome link 108×24 + `before:` −10/−4 px halo = 44, ✕ 32 + 6 px halo = 44 | pass |
| Rail shell: room with the ask pending | 360 | nothing, also with the composer focused | slot null at +4 s and +2 s after focusing the textarea (`s6-20-room-ask-held-360.png`); Back → `/chats` → ask (`s6-21-after-back-ask-360.png`, ≈ 3.8 s after Back: a 981 ms moments GET on the dev server + the settle) | pass |
| Soft-keyboard hold on a calm page (Playwright, `hasTouch`, moments GET delayed 4 s) | 360 | nothing while the field has focus; shows on blur | held for 8 s with the search field focused; shown 8 ms after blur (`pw-keyboard-hold-*-360.png`) | pass |
| Hover pause on the ask | 1280 | timer silent while the pointer moves over it; leaving re-arms 20 s | still up 22.7 s after show under hover; gone 20.004 s after the pointer left | pass |
| Focus pause on the ask | 1280 | same with a focused button | still up 21.5 s with "Join Discord" focused; Escape left it up; gone 19.99 s after blur | pass |
| Tab order / announce | 1280 | primary → secondary; one insertion | Join Discord → No thanks (Shift+Tab back); exactly one `childList` mutation (one added node) for the show | pass |

**Suites:** `npm run typecheck` ✓, `npm run lint` ✓ (it failed with "could not
find plugin react-hooks" while a scratch `.cjs` sat under `scripts/.s6tmp`;
`eslint.config.mjs` now ignores `scripts/.*/**` — the dot-dir a verification
session parks its Playwright scripts in), `npm run test:guards` ✓ (106 + 5 + 37),
`npm run test:moments` ✓ (56), `npx vitest run src/components/moments
src/components/celebrations src/lib/moments` ✓ (63). `npm run test:visual`
scoped to `chats|discover` at `phone-sm` (`--no-deps`): **11 of 11 matched
rows differ** — guest/rich `discover` + `discover-sort`, rich/empty `chats`,
`chats-drafts`, `chats-archived`, `chats-import`, admin `admin-user-chats` —
every diff a page-HEIGHT change (84–270 px shorter: the Discover card body,
tag chips and by-line, the chat-list rows) against the 2026-10-01 x86
baselines; the guest rows fail identically and a guest can carry no moment,
so this is the pre-existing drift `visual-triage.md` tracks, not the slot.
Not regenerated (Mac arm64). Diffs: `.visual/test-results/crawl-*-phone-sm/`.

**Changed beyond what the decisions named.** (1) Three existing store tests
that showed a toast and then the ask on ONE pathname (`orders by priority`,
`an ask holds while a text field has focus`, `a modal layer holds everything`)
now step to the next pathname before expecting the ask — the decision, not a
regression; a shelved ask that a toast overtakes under a modal therefore also
returns on the next pathname, with no second "shown" stamp (asserted).
(2) `moments-host.tsx`: the ask card got the linked toast's `onMouseMove` /
`onMouseLeave` / `onFocus` / `onBlur` handlers (the decision said the pause
"then applies"; the host had them only on the toast branch). (3) The
`discord_modal_dismissed` event now also fires with `method: "timer"`.
(4) `celebrate.test.ts` mocks `canvas-confetti` to assert the cannons'
`particleCount` per tier, not only the pins. (5) `device-checklist.md` row 13.
(6) `eslint.config.mjs` ignores `scripts/.*/**` (above). (7) The store test's
"welcome" fixture says 9 s, not 12.

**Could not test.** Real iPhone Safari: the safe-area inset with the URL bar
collapsed and expanded (`env(safe-area-inset-bottom)` reads 0 in emulation),
the keyboard's real geometry over the card, device Reduce Motion, and whether
a resting thumb ever engages the hover pause (a touch fires no `mousemove`;
on a phone the ask is tap-to-dismiss and 20 s, nothing pauses it — an owner
finding, not a defect). The first ask show was timed only to a 16–22 s window
by probe cadence; the re-show measured 20.002 s. The decision-5 refetch is
Session 7, so "It begins" still rides the next navigation (two Backs) here.
The two throwaway accounts were wiped afterwards through `wipeTestFootprint`
(no failures) and the QA account's `user_moment` row deleted, so Session 8
finds the card on first landing.

**Browse traps for Session 8** (also in memory `moments-decisions-session-6`):
`back` from a room lands on the `/c/` overlay, which reloads itself ~2 s later
and kills an eval mid-chain; `.focus()` right after `goto` runs before
hydration and reads as a broken hold; resetting `seen_at` before a Discover
landing consumes the toast there — reset while in the room.

---

## Session 7 — In-page unlock delivery — ✅

**Model:** Fable 5.1 · **Effort:** high · **Mode:** plan mode → /feature ·
**Skills:** `feature`, `browse`, `vercel-react-best-practices`

```text
/feature

Enter plan mode first and wait for approval before writing code.

Read docs/roadmap/engineering/attention-moments-decisions-execution.md (this
board; Session 6 must be ✅ — if it is not, stop and say so),
docs/roadmap/engineering/attention-moments-owner-decisions.md decision 5
(✅ A — do not re-litigate; option C, un-focusing the room, is rejected), and
docs/features/celebrations.md §Delivery. You are Session 7. Flip your row to
🔄 now, ✅ when done. Branch feat/moments-in-page-delivery.

THE PROBLEM. Three of four achievements unlock on a page the user stays on,
and <Moments/> (src/components/moments/moments.tsx) only GETs /api/moments on
a pathname change, so the toast arrives a page late (two via the room's
Back). The studio one lands in 240 ms because the session → index IS a
navigation. Make the other three feel like that one.

READ FIRST, all of it: moments.tsx (the one GET + queueing; its effect is
keyed on [handle, variant, pathname]), moments-store.ts (dedup by key — a
second GET returning the same row is harmless), src/lib/achievements/
unlock.ts and the four unlock call sites (src/lib/chat/prepare-chat-turn.ts
first_message — fire-and-forget `void unlockAchievement` beside the turn;
src/lib/community/published-characters.ts first_publish;
src/lib/characters/creator-build.ts first_character; src/lib/images/
deliver.ts first_image — already in place, leave it), the three client
success paths: src/lib/hooks/use-message-streaming.ts (the reader loop; its
`finally` is where a reply is complete) and its caller
src/app/chats/[id]/chat-panel.tsx; src/components/community/
character-publish-flow.tsx (five router.refresh() calls, no navigation);
src/app/(app)/ideas/creator-cast.tsx + build-ready.tsx (the ?watch=1 poller
and the writing → ready flip — memory "cast-page-one-poller": it is the ONLY
poller, do not add another). Also src/lib/moments/routes.ts: the room is a
focused route (toast holds there, shows on the first calm page — that is
the intended behaviour, keep it); the editor and the cast page are NOT.

THE SHAPE (propose this in your plan; argue if the code says otherwise).
ONE `refetchMoments()` exported from moments.tsx (or a sibling
moments-refetch.ts if the mount's module must stay client-only clean): a
module-level trigger the mount's effect subscribes to — a `useSyncExternal
Store` tick or a tiny counter in state bumped by the export — so the SAME
effect, the same AbortController, the same zod parse and the same queueing
run again; no second fetch path, no duplicated parsing. Three callers:
 a. chat: in use-message-streaming's completion (the `finally`, or the
    done branch — AFTER the reply stream closes, never on send: the
    server's unlockAchievement is fire-and-forget beside the turn and an
    early GET misses the row — verify the race by reading prepare-chat-turn
    and, if the unlock can land after the stream closes, add a single
    short delay constant with a comment, measured, not guessed);
 b. publish: character-publish-flow.tsx, beside the router.refresh() that
    follows a successful publish (not the unpublish/update ones);
 c. cast: the client transition where a member flips writing → ready
    (build-ready.tsx / creator-cast.tsx), once per flip, not per poll tick.
Each caller is one line. The refetch is best-effort: a failure is silent
(a celebration is never an error surface), the pathname GET still runs on
the next navigation as before. Guard rule 12: nothing resolves into an
unmounted tree (the store is a module store; the effect's abort still
governs the request).

TESTS. moments-host / moments tests: a case that `refetchMoments()` re-runs
the GET and queues a newly unseen row; a case that two refetches with the
same row queue ONE toast (store dedup); use-message-streaming test (or
chat-panel): the refetch fires exactly once per completed reply and not on
abort/leave; character-publish-flow test: fires on publish success only;
the cast flip: fires once per writing → ready. Keep `npm run
test:client-cleanup` green.

VERIFY — on screen, mobile first. Own dev server (CHAR_FAKE_INFERENCE=1,
CHAR_FAKE_IMAGE=1; a creator build on the fake is fine). /browse, one chain
per check, 360×800 / 390×844 / 430×932 / 1280×900, pointer-coarse rules
forced on for phone judgments, probe [role=status].z-consent, a BRAND-NEW
account per persona (dev mail sink).
 1. Chat, 390: new account → first chat → send one message → stay in the
    room: nothing shows (focused), and the Network panel shows ONE
    /api/moments after the stream closes → Back to the character overlay:
    nothing (focused) → Discover: "It begins" at ≈ +0.5 s. Compare to
    p1-11..p1-14 in .gstack/design-reports/screenshots/moments-s5/ — the
    toast must now be ready at the first calm page, not one later. With
    Session 6 in: no ask follows on that pathname.
 2. Publish, 390 and 1280: editor → publish → the "Now showing" toast
    lands ON the editor within ≈ 1 s, over nothing the user is about to
    tap (measure: the publish controls / the sheet's actions vs the card's
    rect; if the publish flow ends in a sheet or dialog, the modal hold
    shelves the card and it returns on close — confirm it returns, once).
    Unpublish/update: no refetch (Network).
 3. Cast, 390: idea → build → the card flips to ready → "Brought to life"
    lands on the cast page within the poll interval, once, not again on
    the next poll tick; the card does not cover the Ready card's actions
    (memory "cast-ready-character-card"): measure rects.
 4. Studio unchanged: "Picture this" still at ≈ +0.24 s on the index.
 5. Geometry + a11y of the toast on 360 and 430 with pointer-coarse on:
    clears tab bar + safe-area, no horizontal scroll, ≥ 44×44 tap target,
    role=status announces once. Soft keyboard: focus the editor's name
    field with a toast arriving → a TOAST still shows (toasts ignore the
    input hold by design) and does not cover the focused field — if it
    does on 360, that is a finding for the owner, not a rule change.
 6. Suites: npm run typecheck, lint, test:guards (client-cleanup inside),
    test:moments, test:achievements, npx vitest run src/components/moments
    src/lib/moments src/lib/hooks, and the publish-flow + cast tests you
    touched.

DONE MEANS: decision 5 in attention-moments-owner-decisions.md gets a
"**Shipped** <commit> (Session 7)" line; celebrations.md §Delivery describes
the refetch and its three callers; this board's row 7 and the heading above
are ✅. Commit via git-committer on feat/moments-in-page-delivery (the
refetch seam, then one commit per caller, then docs), merge into main, push
main. Write "Session 7 leftovers" under your prompt: branch, port, screenshot
paths, measured seconds per achievement before/after, the race finding
(does the unlock ever land after the stream closes, and what you did), what
you could not test (a real managed-model build; real iPhone Safari), and
anything you changed beyond decision 5. Report honestly. No "perfect".
```

### Session 7 leftovers

**Branch** `feat/moments-in-page-delivery` → main, 2026-10-16. **Commits:** seam
`4c678674e` (`lib/moments/refetch.ts` + the mount's dep + `moments.test.tsx`),
chat `6bc1cc471`, publish `6e3079da8`, cast `b1afce594`, then docs (this file,
the owner decisions, `celebrations.md` §Delivery). **Server:** own `next dev` on
:3030 (`NEXT_DIST_DIR=.next-s7`, `CHAR_FAKE_INFERENCE=1`, `CHAR_FAKE_IMAGE=1`,
`CHAR_IMAGE_SCREEN=off`), removed after. **Driver:** gstack's headless browser
(Aside is not installed); three brand-new accounts through the real sign-up →
minted verify link → onboarding → handle path (`s7chat`, `s7pub`, `s7cast`,
each with the $1 welcome credit), wiped afterwards through `wipeTestFootprint`
(+ the two publications' ids), `test:db-residue` clean. Screenshots:
`.gstack/design-reports/screenshots/moments-s7/` (`p1-*` chat, `p2-*` publish,
`p3-*` cast, `p4-*` studio, `p5-*` geometry).

**Seam placement, argued in the plan and kept.** `refetchMoments()` lives in
`src/lib/moments/refetch.ts`, not in `moments.tsx`: one caller is a `lib/hooks`
module and `lib → components` value imports are unprecedented here, and the
three caller tests mock a 10-line module instead of the mount (canvas-confetti
behind it). The mount subscribes with `useMomentsRefetchTick()` and lists the
tick in its GET effect's deps — same abort, same parse, same queueing.

**The race finding.** The chat unlock is issued in `prepareChatTurn` right after
the USER turn is appended, i.e. before composing starts; the stream closes after
the reply persists. 11 of 11 fresh sends on the fake provider (the fastest case)
had the row in the post-stream GET's body, the tightest 0.59 s after send. No
delay constant was added. The refetch is gated on a fresh send and sits in the
success branch, not the `finally` (which also runs on a rolled-back send).

**Measured (pointer-coarse rules forced on for every phone judgment).**

| Check | Viewport | Before (Session 5) | After | Result |
|---|---|---|---|---|
| Chat: send → stay in the room | 390 | — | slot empty; exactly ONE `/api/moments` after the stream closed (none on send), body `first_message:unseen` (`p1-01`) | pass |
| Chat: Back → overlay | 390 | nothing | nothing (`p1-02`); the overlay reloads itself ~2 s after Back (Session 6 trap), which wipes the module store — its own GET re-fetched the row | pass |
| Chat: Back → Discover | 390 | a page LATER, ≈ +0.5 s after that landing | "It begins" 2 ms after the Discover commit (1.94 s after the Back tap; the commit itself is the dev RSC round trip), gone at +3.19 s; nothing else for 14.5 s on that pathname (decision 3) (`p1-04`) | pass |
| Publish: library ⋯ → Publish… → confirm | 390 | rode the next navigation | GET starts at the POST's resolve; modal gone 177 ms later; toast when the GET returned — 6.2 s on a dev server mid-compile (`p2-03`) | pass (latency = dev GET) |
| Publish, warm server | 1280 | — | modal gone +8 ms after the GET started; "Now showing" +1.73 s after the modal closed (= the GET's own 1.74 s); card 448–832 × 808–878 covers no ⋯ menu or link (two tag chips sit under it) (`p2-04`) | pass |
| Publish an UPDATE | 1280 | — | refused 409 ("already public at v1 — edit the character first"); no `/api/moments` fired. A SUCCESSFUL update's no-GET path is covered by the unit test only | pass (partial, see below) |
| Cast: writing → ready | 390 | next navigation | fake builds land in ~1 s, before the cast page mounts, so the flip was reproduced client-side (`?watch=1` patched to writing, released on a forced poll): flip → GET 0 ms → "Brought to life" +28 ms, gone +3.2 s; two further polls added nothing (`p3-01`, `p3-02`) | pass |
| Cast: card vs Ready actions | 390 | — | card 16–374 × 694–764; Start chat (876–928) and Edit/Publish (936–972) are below the fold, not covered; it does sit on the bottom of the first card's portrait tile | pass; owner note |
| Studio: session → render → Back | 390 | +0.24 s | "Picture this" +0.164 s after Back (`p4-03`) | unchanged |
| Geometry: card bottom vs tab bar | 360 / 390 / 430 | 12 px (S6) | 720 vs 732 · 764 vs 776 · 852 vs 864 — 12 px each, read ≥ 1 s after the show (mid-slide it reads 3 px INTO the bar); `scrollWidth === clientWidth` | pass |
| Tap target, touch on | 360 / 430 | ≥ 44 | the whole card is the control: 328×90 / 384×70 | pass |
| a11y | 360 / 430 | one announcement | `aria-live="polite"`, exactly one childList insertion per show | pass |
| Soft keyboard: editor name field focused as the toast arrives | 360 | — | toast still shows (toasts ignore the input hold); card 630–720 vs the field 380–420 (scrolled to centre) — no overlap (`p5-05`). A real keyboard's viewport shrink is untested | pass (emulated) |

**Suites:** `npm run typecheck` ✓, `npm run lint` ✓, `npm run test:guards` ✓
(client-cleanup inside), `npm run test:moments` ✓ (56), `npm run
test:achievements` ✓ (29), vitest over `src/components/moments src/lib/moments
src/lib/hooks` + the publish-flow and cast suites ✓ (149; 13 new cases),
`npm run test:db-residue` ✓.

**Changed beyond decision 5.** (1) The seam's home (`lib/moments/refetch.ts`,
above). (2) `isRepublish` joined the publish callback's deps. (3) The cast test
file never cleared mocks between tests; the new describe clears
`refetchMoments`. (4) `celebrations.md` §Adding one gained the client half.
(5) The four code commits carry a `Co-Authored-By: Claude Sonnet 5.5` trailer
(the committer agent's own attribution), not Fable 5.1.

**Observed, not changed (owner / Session 8).** (a) A creator build on the fake
ALSO unlocks `first_image` (the portrait batch delivers through
`images/deliver.ts` with a session id), so a brand-new user's cast page shows
"Picture this" and then "Brought to life" 4 s apart — is a portrait a
"picture"? (b) The editor page (`/characters/[id]`) has no character-publish
door of its own: the portrait strip's image publish nests the flow when the
character is not public yet, and the library ⋯ menu is the door. The prompt's
"editor → publish" was verified from the library. (c) At 390 the cast toast
sits on the first Ready card's portrait tile (a tappable lightbox opener) for
3.2 s; at 1280 the library toast sits on two cards' tag chips.

**Could not test.** A real managed-model build (every build ran on the fake,
~1 s to ready, so the natural writing → ready flip on the cast page was
reproduced client-side, not observed). A SUCCESSFUL update publish in the
browser (the H2 gate refuses an unchanged body; the unit test pins no GET on
`nextSeq > 1`). The room's refetch queueing the toast in the STORE across the
Back: on dev the `/c/` overlay reloads itself and the overlay's own GET
re-fetched the row — the room GET's body (11/11) is the evidence that the store
would have had it. Real iPhone Safari: the keyboard's real viewport over the
toast and the editor field, `env(safe-area-inset-bottom)`, Reduce Motion.

---

## Session 8 — Independent visual verification of 6 + 7 — ✅

**Model:** Opus 5.5 (a different model from the one that built it) ·
**Effort:** high · **Mode:** /qa ·
**Skills:** `qa`, `browse`, `web-design-guidelines`, `investigate`

```text
/qa

Read docs/roadmap/engineering/attention-moments-decisions-execution.md (this
board — Sessions 6 and 7 claim ✅; if either is not, stop and say so),
docs/roadmap/engineering/attention-moments-owner-decisions.md (the five
decisions, each with a Shipped commit), docs/features/celebrations.md, and
the Session 5 screenshots in .gstack/design-reports/screenshots/moments-s5/
(the BEFORE pictures). You are Session 8. Flip your row to 🔄 now, ✅ when
done. Do NOT trust Sessions 6–7's reports or screenshots; re-run everything
yourself from main. Your question: does what shipped look and behave, on a
phone, the way the five decisions say — and does it still pass Session 5's
stranger bar? Fix what fails at the root; recommend what is a product call.

Read the code first: src/components/moments/ (moments-store.ts, moments-host
.tsx, moments.tsx, discord-ask.tsx, the refetch export), src/components/
celebrations/celebrate.ts, src/lib/moments/routes.ts, and the three refetch
callers (src/lib/hooks/use-message-streaming.ts, src/components/community/
character-publish-flow.tsx, src/app/(app)/ideas/build-ready.tsx or
creator-cast.tsx). Write down what each decision SHOULD produce on screen
(a number, a position, a time) BEFORE you open a browser, then go measure.

SETUP. Own dev server (port 3030+, own NEXT_DIST_DIR, CHAR_FAKE_INFERENCE=1,
CHAR_FAKE_IMAGE=1; never touch a running next dev; rm -rf the dist dir
after; git checkout tsconfig.json before committing). /browse, ONE chain per
check, ≤ 8 steps, at 360×800, 390×844, 430×932 and 1280×900. Force the
pointer-coarse rules on before judging any phone screenshot (browse never
renders them by itself — memory "Touch styles preview"); verify tap-target
sizes through getBoundingClientRect, not by eye. Probe the slot with
[role=status].z-consent only. Hover the h1 first in any chain that times a
card (the pointer parks on the last click and pauses a linked card).
Cookies char.session_token + char_consent=1 for the QA account (memory
"dev-browser-pass-account"); a BRAND-NEW account for every signup/first-x
path (dev mail sink, memory "dev-mail-sink-and-email-preview"). Save every
screenshot under .gstack/design-reports/screenshots/moments-s8/ with the
same p<persona>-<nn>-<scene>-<width>.png naming as Session 5, so the
before/after pairs line up.

THE STORYBOARD, brand-new user, 390×844 first, then repeat the welcome and
the ask scenes at 360 and 430, the whole thing once at 1280:
 1. Onboarding → ?welcome=1 landing on Discover. Decision 1: the card is
    title + credit note + links, NO body line. Measure the card's height
    and the first Discover card's name + chat pill visibility; pair with
    p1-05 / p1-06 / p1-24. Time the card from mount to gone: 9 s ± 0.5
    with no interaction (take frames at 0, 1.5, 8.5, 9.5 s). Decision 2:
    at 1.5 s on 360 the paper is visibly thinner than p1-24 and the card
    title is legible through it; at 1280 the paper matches p4-01. Resize
    1280 → 390 with the card up: nothing breaks, the paper does not
    re-fire. Reduced motion emulated: no paper, no slide, card present.
 2. Tap a character → overlay: nothing on top. Start chat → room: nothing.
    Send one message → stay: nothing shows (focused route); Network shows
    exactly one GET /api/moments after the reply stream closes (decision
    5), none on send. Back → overlay: nothing. Back → Discover: "It
    begins" within 1 s of landing (decision 5 made it READY, not a page
    late — pair with p1-11..p1-14). Leaves at 3.2 s ± 0.3. Then NOTHING
    for 15 s on this pathname (decision 3) — screenshot at +10 s.
 3. Navigate to /chats → the Discord card after 1.5 s ± 0.5 (the hold did
    not become a never). Leave it alone: gone at 20 s ± 1 with no tap
    (decision 4). SQL: user_moment.discord_ask shown_count 1, dismissed_at
    NULL, clicked_at NULL. Hover/focus the card at 1280: the timer does not
    fire while the pointer moves over it or a button has focus; leaving
    re-arms the full 20 s (time it). Tab order primary → secondary; Enter
    on "No thanks" → dismissed_at set; Escape does NOT close it and still
    closes a real dialog opened on top.
 4. Age last_shown_at by 8 days (SQL) → navigate → the ask once more → age
    again → silence (max two). A user who tapped "No thanks": silence
    across reload, navigation, a new session.
 5. Publish, 390 and 1280: editor → publish → "Now showing" ON the editor
    within 1 s; the card's rect does not overlap the publish controls or
    a sheet's actions (if a sheet is open, the card is shelved and returns
    once on close — confirm once). Unpublish/update: no GET (Network).
 6. Cast, 390: idea → build on the fake → the card flips to ready →
    "Brought to life" on the cast page within one poll interval, exactly
    once across the next 30 s of polling; its rect does not cover the
    Ready card's actions (memory "cast-ready-character-card").
 7. Studio: session → render → Back to the index: "Picture this" still
    within 0.5 s (unchanged).
 8. Soft keyboard: focus the room textarea with the ask pending → nothing
    until blur. Focus the editor's name field as a toast arrives → the
    toast still shows (toasts ignore the input hold) — note whether it
    covers the focused field at 360; that is an owner finding, not a fix.

GEOMETRY + DESIGN EYE, every card (welcome, achievement, ask) at 360 and 430
with pointer-coarse on: the card clears the tab bar and the safe-area inset
(card bottom vs --tab-bar-clearance), no horizontal scroll (scrollWidth ===
clientWidth), every control ≥ 44×44, both ask actions on one row or wrapped
never clipped, a 20-character handle in the welcome title wraps without
clipping the note or links, nothing under the card moves when it mounts or
leaves (measure CLS on the first Discover card), radius/shadow/weight
consistent across the three cards, body/ghost-action contrast ≥ 4.5:1
measured, the Discord blurple only on the primary, emoji icons the title's
size (no tofu). Run the design-review eye on the welcome without its body
line: does the title → note → links hierarchy still read as one idea, or
does the note now carry too much weight? Say so with a screenshot.

A11Y: role=status announces each card once (DOM text lands once, not on
every tick); Tab reaches the card's controls in reading order only while
it is up; prefers-reduced-motion respected everywhere above.

SUITES: npm run typecheck, lint, test:guards, test:moments,
test:achievements, test:2fa, test:db-residue, npx vitest run
src/components/moments src/components/celebrations src/lib/moments
src/lib/hooks, and npm run test:visual (triage every diff per docs/testing/
visual-triage.md; baselines are x86 — on a Mac list the diffs, do not
regenerate).

FIX every defect at the root (the store, the host, the preset table, the
refetch seam — never a per-caller patch, never a new constant without a pin
and a doc line). A product judgment (copy, a duration that measures wrong,
the note's weight) goes in an "Owner findings" table with the current value,
what you saw, and what you recommend — the owner decides. Re-verify what you
fixed. Commit via git-committer on branch fix/moments-decisions-verify, merge
into main, push main (gh account navid-kalaei). Mark every Session 6 and 7
leftover ✅ fixed (with commit) or leave it listed with a reason. Flip this
board's row 8 and the heading above to ✅.

REPORT as a table — decision, viewport, expected (from your pre-browser
notes), measured, pass/fail, what you changed or recommend — plus the
before/after screenshot pairs as paths, and one honest line per decision:
does it do on a phone what the owner decided. Write it all under "Session 8
leftovers", including what you could not test (real iPhone Safari: safe-area
with the URL bar collapsed and expanded, the keyboard over the card, Reduce
Motion; a managed-model build; the live Discord guild). No "perfect".
```

### Session 8 leftovers

**Branch** `fix/moments-decisions-verify` → main, 2026-10-16. **Commits:** ISSUE-002
`5ba0f2a87` (store), ISSUE-001 `7398939d7` (paper preload), docs (this file; `celebrations.md` rides with
`5ba0f2a87`). **Server:** own `next dev` on :3031 (`NEXT_DIST_DIR=.next-s8`,
`CHAR_FAKE_INFERENCE=1`, `CHAR_FAKE_IMAGE=1`, `CHAR_IMAGE_SCREEN=off`, Turnstile
blank), removed after. **Driver:** Aside is not installed; gstack's headless
browser for exploration, the repo Playwright (`scripts/.s8tmp/*.cjs`, deleted
after) for every timed, touch, reduced-motion and network check. Pre-browser
expectations were written from the code first
(`.gstack/qa-reports/run-*/expectations.md`). 22 brand-new accounts (`s8*@local.dev`)
through the real sign-up → minted verify link → onboarding path; the welcome
runs also went through the real handle step. Wiped afterwards through
`wipeTestFootprint` (+ the two publications), `test:db-residue` clean.
Screenshots: `.gstack/design-reports/screenshots/moments-s8/` (same
`p<persona>-<nn>-<scene>-<width>` names as Session 5). Every phone judgment was
made with the `pointer: coarse` rules copied out of their media query (49 rules).

**Results.** Expected values are the pre-browser notes.

| Decision | Viewport | Expected | Measured | Result | Changed / recommend |
|---|---|---|---|---|---|
| 1 · welcome = title + note + links | 390 | no body line, ≈ 144 px | no body span; 144 px (`p1-05-landing-card-390`) vs 184 in S5 | pass | — |
| 1 | 360, 20-char handle | ≈ 168 px, wraps | 168 px, three-line title, nothing clipped (`p1-24-welcome-card-360`) | pass | owner: "Hey" sits alone on line 1 |
| 1 | 430 / 1280 | 144 px | 144 / 144 | pass | — |
| 1 · 9 s | 390 / 360 / 430 / 1280 / reduced | 9 s ± 0.5 | 9.003 / 9.005 / 9.002 / 9.003 / 9.009 s; frames 0 / 1.5 / 8.5 present, 9.5 gone | pass | — |
| 1 · first Discover card | 390 | name + pill visible | pill 577–605, name 579–603, card top 620 | pass | — |
| 1 · first Discover card | 360 | name + pill visible | card top 576 (short handle) / 552 (20 chars) vs pill 555–583: bottom 7 px of the name row and pill under the card; the whole row with a long handle | **owner** | see Owner findings 1 |
| 2 · phone paper | 360 vs `p1-24` | thinner, title legible | visibly thinner, every line legible (`p1-24-welcome-1s5-360`) | pass | — |
| 2 · paper falls WITH the card | 360 / 390 / 430 / 1280 | canvas at show | **canvas 1.3–2.6 s AFTER the card** — the library chunk only started downloading in `onShow` (`p1-25-welcome-1s5-430`: card, no paper) | **fail → fixed** | ISSUE-001: `preloadCelebrations()` from the welcome trigger; after: chunk starts 68–272 ms before the show, canvas up −41 / −30 ms at 430 / 1280 (`p4-01-landing-after-1s5-1280`, `p1-25-welcome-after-1s5-430`); 360 still 0.9 s late on the cold dev chunk server |
| 2 · desktop | 1280 vs `p4-01` | unchanged | same density by eye; 90 / 900 ms pinned | pass | — |
| 2 · resize 1280 → 390 | — | no break, no re-fire | card re-docks 658–764 above the bar at 776, no h-scroll, phone-tier query read once in total (`pw-D-resized-1280-to-390`) | pass | — |
| 2 · reduced motion | 390 | no paper, no slide, card | no canvas ever, `animationName: none`, 9.009 s (`pw-B-reduced-motion-390`) | pass | — |
| 5 · send in the room | 390 / 1280 | 1 GET after stream close, none on send | 1 GET 6 ms / 0 ms after the POST finished; none on send; slot empty | pass | — |
| 5 · Back → overlay | 390 / 1280 | nothing | nothing (`p1-11-after-back-overlay-390`) — but the overlay does a FULL document reload ~0.3 s after landing | pass | engineering finding E1 |
| 5 · Back → Discover | 390 / 1280 | "It begins" ≤ 1 s, 3.2 s ± 0.3 | 385–495 ms / 364 ms after landing; 3.195–3.197 s (`p1-14-discover-itbegins-*`) | pass | delivered by Discover's own GET, not the refetch (E1 wiped the store) |
| 3 · nothing after on this pathname | 390 / 1280 | 15 s silent | silent 15.5 s (`p1-15-discover-noask-10s-*`) | pass | — |
| 3 · toast carried onto the next page | 390 | ask waits for the next pathname | **ask took the slot on `/chats` 0.6 s after "It begins" left** (tap Chats 0.8 s into the toast) | **fail → fixed** | ISSUE-002: a toast still showing at `setPathname` sets `toastShownHere` for the new pathname; after: slot silent on `/chats` (`p8-toast-carry-noask-390-after`) |
| 3 · ask on the next pathname | 390 / 1280 | 1.5 s ± 0.5 | 1.529 / 1.518 s (`p1-15-chats-ask-*`) | pass | — |
| 4 · 20 s untouched | 390 / 1280 | 20 ± 1 s | 20.006 / 20.004 s | pass | — |
| 4 · SQL after a timer | — | 1 / NULL / NULL | `shown_count 1, dismissed_at NULL, clicked_at NULL` | pass | — |
| 4 · hover pause | 1280 | no fire while moving; full 20 s after leave | still up 24.1 s under a moving pointer; gone 20.011 s after leaving | pass | — |
| 4 · focus pause | 1280 | same | up 22 s with Join focused; gone 20.026 s after blur | pass | — |
| 4 · keyboard | 1280 | Tab primary → secondary; Enter No thanks; Escape no-op | Join → No thanks (Shift+Tab back); Escape left it up; Enter on No thanks → gone, `dismissed_at` set | pass | — |
| 4 · Escape vs a real dialog | 390 | sheet closes, ask returns once | More sheet shelved the ask; Escape closed the sheet; ask back; `shown_count` 1 (`p1-16-more-sheet-ask-shelved-390`) | pass | — |
| 4 · re-show + max two | 390 | aged 8 d → once more → silence | re-shown (`shown_count` 2); aged again → nothing on `/characters` | pass | — |
| 4 · No thanks is final | 390 | silent across reload, navigation, new session | 0 asks after reload + nav; 0 in a freshly signed-in session | pass | — |
| 5 · publish | 390 | toast ≤ 1 s on the page, not over publish controls | GET 14 ms after the POST; "Now showing" 225 ms after the sheet closed; covers two library cards' lower halves, no publish control (`p5-publish-nowshowing-390`) | pass | — |
| 5 · publish | 1280 | same | 104 ms after close; over three cards' captions (`p5-publish-nowshowing-1280`) | pass | — |
| 5 · update | 390 | no GET | refused 409 (unchanged body, `p5-update-refused-409-390`); no GET after the POST | pass (refused path) | successful update: unit test only |
| 5 · cast | 390 | toast within a poll, once in 30 s, clear of Ready actions | natural flip on the fake (no patching): the 9.26 s poll saw 4 ready → ONE GET (4 flips batch into one tick) → "Picture this" +0.4 s, "Brought to life" +4.2 s; nothing in the next 30 s; **card 694–764 covered "Start chat with Ilya" 720–772** (`p6-cast-brought-390`) | pass / **owner** | see Owner findings 4 |
| 7 · studio | 390 | ≤ 0.5 s | 74 / 75 ms warm (518 ms once while the dev server was loaded) (`p1-23-studio-back-picture-390`) | pass | — |
| 8 · ask + focused field | 360, touch | nothing until blur | 9 s held with the `/chats` search focused (GET delayed 4 s); shown 7 ms after blur | pass | — |
| 8 · toast + focused editor name | 360, touch | toast shows; does it cover the field? | shows; card 630–720 vs field 380–420 — no overlap in emulation (`p8-editor-name-focused-toast-360`) | pass (emulated) | real keyboard untested |
| Geometry | 360 / 390 / 430 | clears bar + inset, no h-scroll | every card bottom 12 px above the bar (720/732, 764/776, 852/864), `--tab-bar-clearance` = `calc(68px + 0px)`; `scrollWidth === clientWidth` everywhere | pass | safe-area reads 0 in emulation |
| Targets | 360 / 430 | ≥ 44 × 44 | ask 114×44 + 99×44 on one row; welcome link 108×24 + halo = 116×44; ✕ 32 + halo = 44×44; toast = whole card 358×70–90 | pass | — |
| CLS | 390 / 360 / 430 / 1280 | 0 from the card | no layout-shift entry after the card mounted or left (one 0.009–0.031 shift is the onboarding form BEFORE landing) | pass | — |
| Contrast | all cards | ≥ 4.5 | title 14.87, body 6.83, No thanks 14.87, Join (white on blurple) 4.61, welcome link 4.92, ✕ 6.83 | pass | Join is 0.11 over the line |
| Consistency | three cards | one radius/shadow/weight, blurple only on primary, icon size | one `CARD` class (16 px radius, same shadow), titles 16 px / 600, icon tile 44 px with a 24 px glyph, blurple only on "Join Discord" | pass | — |
| a11y | 390 | one announcement; Tab only while up | one node insertion, zero text mutations over 9 s; controls reachable only while mounted, 0 left after | pass | — |

**One honest line per decision.**
1 — Yes on a phone: one line shorter and gone at 9 s; at 360 it still clips the bottom of the first card's name row and pill.
2 — Yes, and now the paper actually arrives with the card instead of a chunk-load later (the fix); 360 is visibly calmer than Session 5.
3 — Yes after ISSUE-002: before it, a tab tap during "It begins" brought the ask 0.6 s after the toast on the next page.
4 — Yes: 20.0 s, unanswered, paused by hover/focus at 1280; on a phone nothing pauses it (no hover), which is fine at 20 s.
5 — Yes for chat, publish, cast, studio; in the chat path the toast reaches Discover through Discover's own GET because the overlay reloads (E1), still within 0.5 s.

**Fixed (both re-verified in the browser and pinned by a red→green test).**
- ISSUE-001 (decision 2) — `celebrate.ts` `preloadCelebrations()` + one call in the
  welcome trigger (`moments.tsx`); `celebrate.test.ts` "preloadCelebrations".
- ISSUE-002 (decision 3) — `moments-store.ts` `setPathname`:
  `toastShownHere = current?.moment.kind === "toast"`; `moments-store.test.ts`
  "a toast still showing when the pathname changes…". The Session 6 test that
  asserted the opposite was reworded to its real intent (a modal re-show on the
  OLD pathname does not extend the hold). `celebrations.md` §Hold rules.

**Owner findings (current value → what I saw → recommendation).**

| # | Where | Current | Seen | Recommend |
|---|---|---|---|---|
| 1 | Welcome over the first Discover card, 360 | card docks above the bar, 144 px (168 with a long handle), 9 s | covers the bottom 7 px of the name and chat pill (short handle) or the whole row (20 chars) for 9 s; the image half stays tappable | Accept. Removing it needs a top dock or a shorter card, both bigger than the gain. |
| 2 | Welcome hierarchy without the body line | note `text-xs text-primary`, link `text-sm text-primary` | title → note → link still reads as one idea, but the note is the same blue as the link right under it and reads as a second link (`p1-05-landing-card-390`) | Make the note `text-muted-foreground` (or the success tone) so blue means "tap me". Copy unchanged. **Done 2026-10-16** (note now `text-muted-foreground`). |
| 3 | Welcome title with a 20-char handle, 360 | `Hey @handle — your fantasy starts here` | "Hey" alone on line 1 (`p1-24-welcome-card-360`) | Copy call: e.g. "Your fantasy starts here, @handle". Low priority. **Done 2026-10-16**: "Your fantasy starts here, @handle". |
| 4 | Cast page on a first build | `first_image` unlocks from the portrait batch, then `first_character` | "Picture this" then "Brought to life" 4 s apart (≈ 7 s of toasts), and at the scroll the page landed on the card sat on "Start chat with Ilya" — a tap there dismisses the toast, not the chat | Decide whether a build portrait is a "picture" (Session 7's question). Dropping `first_image` for portraits halves the time; the overlap itself is scroll-dependent (Session 7 saw it below the fold). |
| 5 | Ask on a phone | hover/focus pause | a touch never pauses it; 20 s, tap-to-dismiss | Accept (Session 6's finding stands). |

**Engineering findings (not moments code, not fixed).**
- **E1 — Back from a room to the `/c/` overlay is a full page load after a send.** Repro
  (390 and 1280, dev): Discover → card → Start chat → send one message → Back. Two
  `?_rsc` fetches go out, then a document request for `/c/<id>/<slug>` 0.3 s later.
  Without a send it soft-navigates. The room's post-stream `router.refresh()` is the
  difference. Cost: a full page load on Back after any chat, client state wiped
  (the moment store: the refetched "It begins" is redelivered by the next GET, so
  moments still pass). Needs its own investigation (Next 16.2.9 intercepting route +
  `router.refresh()` + popstate); untested on a production build.
- **E2 — the dev Postgres restarts itself under load.** The healthcheck's `pg_isready`
  becomes an orphan of PID 1 (postgres); when it times out and exits 2, the
  postmaster treats it as a crashed backend and restarts everything ("untracked
  child process … exited with exit code 2"). Twice in this session (≈ 2.5 min
  recovery) while another `next dev` sat at ~370 % CPU. Recommend `init: true` on
  the `postgres` service in the dev compose file so tini reaps it.
- **E3 — `CHAR_FAKE_EMAIL_LOG` is a file path**, not a flag: `=1` wrote a file named
  `1` into the repo root (removed). The memory note says the same.

**Session 6 / 7 leftovers, re-checked.**
- S6 owner finding (360 welcome over the first card) — still listed (Owner finding 1).
- S6 `test:visual` drift — still listed. Re-run here on a Mac: 691 failed, 46 passed, 8 skipped (1.3 h). The diffs are renderer drift (median ratio 0.02, page heights a few px off from font metrics) plus fixture-state drift on `rich characters`/`characters-az` (list 1847 → 1669 px on laptop), `rich idea-cast` and `admin-moderation-item`. None touches the slot (neither fix changes layout). Baselines are x86, so nothing was regenerated. Also: the `achievements` (empty + rich) and `start-images-guest` rows have NO committed baseline, so Playwright wrote 15 Mac PNGs; they were deleted, not committed. They need an x86 `--update-snapshots` run.
- S6 could-not-test (real iPhone) — still listed (below).
- S6 hover pause on touch — still listed (Owner finding 5).
- S7 (a) portrait unlocks `first_image` — still listed (Owner finding 4).
- S7 (b) no publish door on the editor — still listed: verified from the library ⋯ menu again; a product call.
- S7 (c) toasts over tappable things — cast now measured over the Ready card's Start chat (Owner finding 4); library publish over captions only.
- S7 could-not-test "the room's refetch queueing the toast across the Back" — explained, not fixed: E1 (the overlay reload) wipes the store.
- S7 could-not-test managed-model build / successful update publish — still listed (below).

**Suites.** `npm run typecheck` ✓, `npm run lint` ✓, `npm run test:guards` ✓
(19 + 194 + 59 + 4 + 5 + 106), `npm run test:moments` ✓ (56), `npm run
test:achievements` ✓ (29), `npm run test:2fa` ✓ (47), `npx vitest run
src/components/moments src/components/celebrations src/lib/moments src/lib/hooks`
✓ (164), `npm run test:db-residue` ✓, `npm run test:visual` ✗ on a Mac (691 diffs, triaged above; not regenerated)

**Could not test.** Real iPhone Safari: `env(safe-area-inset-bottom)` with the URL
bar collapsed and expanded (emulation reads 0), the soft keyboard's real geometry
over the card and the editor field, device Reduce Motion. The paper chunk under a
production build (the fix makes it load during the credit read; how far ahead on
a phone network is unmeasured). A managed-model build (the fake builds in ~10 s;
the natural flip was observed, not a real model's timing). A successful update
publish (unchanged body → 409; unit test pins no GET). The live Discord guild
(membership lookup off; the ask's join path was not clicked — it opens the
invite). E1 on a production build.
