# Discover character overlay — execution sessions

Source spec: [`discover-character-overlay-audit.md`](discover-character-overlay-audit.md)
(the audit). Each session below is a **self-contained prompt** to paste into a
clean Claude Code session. The audit's IDs (RC1–RC3, F1–F18, N1–N3) are the
stable anchors: the audit's text is the spec, this document only packages it
into sessions and records what each one left behind.

**Rules for every session** (baked into each prompt; listed here for the human):

- **Run the sessions in order, one at a time, on `main`.** Sessions 1, 2 and 3
  all edit `src/components/community/route-modal.tsx`; 3 and 4 both edit
  `character-profile.tsx`. Parallel worktrees will conflict.
- **How to start a session.** Open a fresh Claude Code session in the repo,
  select the model and effort from the status board (`/model`), and paste the
  prompt. The **Mode** column says how the prompt is driven:
  - `plan mode → /feature` — the prompt starts with `/feature` and tells the agent
    to enter plan mode first and wait for your approval before writing code. Use
    it where the audit leaves a design choice open.
  - `/feature` — the prompt starts with `/feature` (the project's definition-of-
    done skill); the agent may proceed without a plan gate.
  - `delegate` — a plain prompt, no skill. Reserved for the small mechanical
    session; the verification bar is spelled out inside the prompt instead.
- The agent verifies with `npm run typecheck && npm run lint && npm run test:guards`,
  the suites named in its prompt, and a real `/browse` pass at **1280×900 and
  375×812**, as a **guest** and **signed in** (memory `dev-browser-pass-account`
  has the QA login and the cookie trick). Every browse pass includes the audit's
  §4 checks for the IDs the session owns and at least one error path.
- The agent boots its own dev server: port **3030+**, `NEXT_DIST_DIR=.next-s<N>`,
  deleted afterwards. It must **never** touch a running `next dev` (memory
  `dont-kill-dev-server`). Consent gate: set cookie `char_consent=1`, or click
  "I'm 18+ — Enter" once. Wait for hydration (network idle) before clicking a
  card, or the click is a hard navigation and you get the page, not the sheet.
- When everything passes the agent: creates a branch, commits through the
  **`git-committer`** agent (small Conventional Commits), merges the branch into
  `main`, **pushes `main` to `origin`** (`gh` account `navid-kalaei`, memory
  `gh-cli-account`), ticks its IDs in the audit's §5 table, flips its row in the
  status board below AND its section heading to ✅, and writes its leftovers
  under its prompt (one bullet each, with file paths, or "none"). The doc
  updates are committed and pushed too.
- No session changes billing, prompts, `withUser`/`withAdmin` gating, data
  isolation, or the ONE-body rule (page and overlay render the same
  `CharacterProfile`; never a second "peek" payload). No new dependencies: the
  repo already has Radix (`ui/dropdown-menu`) and the shared dialog hooks.

## Status board

| # | Session | IDs | Model | Effort | Mode | Status |
|---|---------|-----|-------|--------|------|--------|
| 1 | One dialog layer, one Escape owner | RC2 RC3 F1 F2 F12 | Fable 5.1 | high | plan mode → /feature | ✅ |
| 2 | Close on navigate | RC1 F3 F4 F5 | Opus 5 | high | plan mode → /feature | ✅ |
| 3 | Overlay chrome | F6 F8 F11 F13 F14 F15 | Opus 5 | medium | /feature | ✅ |
| 4 | Copy, labels and the empty states | F7 F9 F10 N2 N3 (+ F4 legacy hint) | Sonnet 5 | medium | /feature | ✅ |
| 5 | Privacy masking + sweep | F18 N1 F16 F17 | Sonnet 5 | low | delegate | ✅ |
| 6 | Leftovers, final re-verify, close the audit | L1… | Opus 5 | medium | /feature | ✅ |

Legend: ⬜ not started · 🔄 in progress · ✅ DONE.

Leftover markers used below: ✅ fixed (with the session and commit) · **→ L#**
picked up by Session 6 · everything else is a record of what shipped, or is
listed under Session 6's "Leftover triage" as left out, with the reason.

---

## Session 1 — One dialog layer, one Escape owner (RC2 RC3 F1 F2 F12) — ✅

**Model:** Fable 5.1 · **Effort:** high · **Mode:** plan mode → /feature

```text
/feature Fix dialog stacking and Escape ownership inside the Discover character
overlay — root causes RC2 and RC3, findings F1, F2, F12 of
docs/roadmap/engineering/discover-character-overlay-audit.md. Read that doc's
§0, §1 (RC2, RC3) and §2 (F1, F2, F12) first; it is the spec. Then read, in
full: src/components/community/route-modal.tsx, src/lib/hooks/use-dialog-chrome.ts,
src/lib/hooks/use-popover-dismiss.ts, src/lib/hooks/use-escape-to-close.ts,
src/components/ui/modal.tsx, src/components/ui/confirm-dialog.tsx,
src/components/ui/dropdown-menu.tsx, the PickerSheet in
src/components/community/reaction-bar.tsx, and src/components/consent-gate.tsx.
Grep for every other `createPortal` and every `z-50`/`z-60`/`z-[` in src/ so
nothing is missed.

Enter plan mode before writing any code. Present the plan (the layering rule,
where the single z token lives, the Escape/focus ownership mechanism, every
file it touches, and the tests) and wait for my approval.

What must be true when you are done:
- RC2 / F1: every portal dialog (ui/modal, ui/confirm-dialog, the touch
  reaction PickerSheet, Radix DropdownMenuContent, and anything else the grep
  finds) renders ABOVE the route overlay. The route overlay stays above the app
  shell (desktop sidebar overlay rail, mobile tab bar, the "More" sheet in
  app-nav.tsx). The consent gate stays above everything. The z values come from
  ONE source (a token set in globals.css or one TS constant module), never a
  bare `z-50` re-typed per dialog — rule 3 of CLAUDE.md. Add a drift-guard test
  that fails if any of those files reintroduces a bare z-index literal.
- RC3 / F2: Escape is handled by the TOPMOST open dialog or popover only. Build
  a small dialog stack (one module under src/lib/hooks/) that useDialogChrome,
  usePopoverDismiss and useEscapeToClose all register with; only the top entry
  acts on Escape. Do NOT rely on listener registration order or on
  stopImmediatePropagation alone.
- F12: only the topmost MODAL dialog traps Tab. With the Remix dialog open over
  the overlay, Tab cycles inside the Remix dialog; closing it returns focus to
  the Remix button in the sheet, and the overlay's trap resumes.
- Body scroll lock survives nesting: opening and closing a nested dialog leaves
  the overlay's `overflow: hidden` in place; closing the overlay restores the
  original value.
- Nothing about the page (non-overlay) presentation of /c/[id] regresses:
  Remix, Report, Share, Branch-from-here and the reaction picker still open and
  close there exactly as before.

Constraints: no new dependencies; keep useDialogChrome's callback-ref design
(its file comment explains why); the consent gate is not part of the stack;
a genuine exception needs a scoped eslint-disable with a one-line reason.

Tests: a jsdom vitest file for the stack (two nested useDialogChrome dialogs:
Escape closes only the inner, a second Escape closes the outer; a popover over a
modal: Escape closes only the popover; Tab in the nested case stays inside the
inner dialog). Extend src/components/community/reaction-bar.test.tsx for the
picker-over-overlay case if it can be expressed there. The z drift guard goes
where the other static guards live and is wired into `npm run test:guards`.

Verify: npm run typecheck && npm run lint && npm run test:guards, the new tests,
`npx vitest run src/components/community src/lib/hooks`, then a /browse pass at
1280x900 and 375x812, as a guest AND signed in (memory dev-browser-pass-account).
Boot your own server on port 3030+ with NEXT_DIST_DIR=.next-s1 and delete that
dir after; never touch a running next dev; accept the consent gate; wait for
network idle before clicking a card. Run the audit's §4 checks for RC2 and RC3
and screenshot: the Remix dialog visibly on top of the sheet, the Report
dialog, the desktop reaction picker with the sheet still open after Escape, and
(signed in) the Branch-from-here dialog if a highlight exists. Include one error
path (a failed Remix POST shows its inline error inside the dialog, and the
dialog stays on top).

When everything passes: create a branch, commit with the git-committer agent
(small Conventional Commits), merge the branch into main, push main to origin,
then 1) tick RC2, RC3, F1, F2, F12 in §5 of the audit doc, 2) flip Session 1 to
✅ in the status board AND its heading in
docs/roadmap/engineering/discover-character-overlay-execution-sessions.md,
3) under "Leftovers" for Session 1 in that file write anything you skipped,
deferred, or discovered (one bullet each, with file paths), or "none". Commit
and push the doc updates too. Report honestly what is tested vs not.
```

**Leftovers:** (landed on `main` 2026-09-15, merge `28e15ae02`)

- **L1** · **Shipped shape.** ONE stacking ladder as static `@utility` tokens in
  `src/app/globals.css` (`z-shell` 50 < `z-overlay` 60 < `z-dialog` 70 <
  `z-consent` 100; Tailwind v4 has no z-index theme namespace) — every
  `createPortal`/Radix-portal surface is `z-dialog`, the rail overlay + "More"
  sheet are `z-shell`. Escape/Tab/scroll lock moved into
  `src/lib/hooks/dialog-stack.ts`; `use-dialog-chrome.ts`,
  `use-popover-dismiss.ts`, `use-escape-to-close.ts` register with it (one
  document listener, topmost layer acts, `defaultPrevented` = Radix owned it).
  Guard: `scripts/z-layer-guard.mjs` (`test:z-layers`, in `test:guards`).
  Tests: `src/lib/hooks/dialog-stack.test.tsx` (12), two picker-over-overlay
  cases in `src/components/community/reaction-bar.test.tsx`.
- **L2** · **Verified in the browser** (own server :3030, guest + signed in, 1280×900 +
  375×812): Remix/Report/Share dialogs at z 70 over the z 60 sheet with a passing
  `elementFromPoint` hit-test; Escape closes only the top dialog/popover and
  returns focus to its trigger; real Tab presses cycle Close → Cancel → Remix &
  edit inside the Remix dialog; forced 500 on the remix POST shows the inline
  error inside the dialog, still on top (also over the Discord nudge); body
  `overflow` stays `hidden` across a nested open/close and restores to `""`
  when the sheet closes; the page presentation of `/c/[id]` opens/closes Remix,
  Report, Share popover and the reaction picker as before.
- **L3** · **Not verified in the browser:** the Branch-from-here dialog (the test
  character has no public-chat highlight for the QA account — `fork-chat.tsx`
  uses the same `ui/modal` + `useDialogChrome` path the jsdom suite covers);
  the touch `PickerSheet` (headless Chromium can't emulate `pointer: coarse` —
  covered by the jsdom coarse-pointer case asserting `z-dialog` + Escape scope).
- **L4** · **Discovered, left for Session 3 (F13):** on 375×812 the Remix button found
  by aria-label is the `hidden sm:flex` desktop twin, and closing a nested
  dialog restores focus to it, which lands on `<body>` — same root as F13
  (`route-modal.tsx` ✕ is `hidden sm:flex`; `use-dialog-chrome.ts` autofocus).
- **L5** · **Redundant now, deliberately untouched:** the hand-rolled "is something on
  top" guards — `src/app/chats/[id]/chat-panel.tsx` zen's `[role=dialog]`
  query, `src/app/chats/[id]/character-sheet.tsx` `!lightbox`,
  `src/components/studio/session-pill.tsx` `editingId === null`. The stack makes
  them no-ops; a later sweep can delete them (**→ L5**, triaged in Session 6).
- **L6** · **Known ceiling** (`ponytail:` note in `dialog-stack.ts`): two layers whose
  `open` flips true in the SAME React commit register child-first, so a modal
  that MOUNTS already open inside another already-open modal would sit under
  it. No call site does that; nested dialogs open from a click after mount.
- **L7** · **Out of scope, still bare literals:** the chat-room's non-portaled
  `max-lg:z-50` drawers (`src/app/chats/[id]/character-sheet.tsx`,
  `gallery-panel.tsx`) and `app-nav.tsx`'s mobile tab bar `z-40` / profile menu
  `absolute z-50` — all inside the shell's own stacking context, never meet the
  overlay; the guard exempts non-`fixed` app-nav lines and non-portal files.

---

## Session 2 — Close on navigate (RC1 F3 F4 F5) — ✅

**Model:** Opus 5 · **Effort:** high · **Mode:** plan mode → /feature

```text
/feature Make every link inside the Discover character overlay behave like a
link — root cause RC1, findings F3, F4, F5 of
docs/roadmap/engineering/discover-character-overlay-audit.md. Read that doc's
§0, §1 RC1 (including its table of links and the two fix options) and §2 F3–F5
first; it is the spec. Session 1 has already landed (one dialog layer, one
Escape owner); build on it, do not re-plumb it. Read, in full:
src/components/community/route-modal.tsx,
src/app/(public)/@modal/(.)c/[id]/[[...slug]]/page.tsx,
src/app/(public)/@modal/default.tsx, src/app/(public)/layout.tsx,
src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx,
src/components/community/tag-chip.tsx, attribution-chip.tsx, story-rows.tsx,
and Next's parallel-routes docs on "active state and navigation" (an unmatched
slot keeps its previous content on a SOFT navigation; default.tsx only applies
on a HARD load — this is the whole bug).

Enter plan mode before writing any code. Present the plan — which of the audit's
two options (close-first navigation vs. a render-side pathname guard, or both),
how Back behaves after landing on the target page, every link site it covers,
and the tests — and wait for my approval.

What must be true when you are done:
- Clicking a tag chip, the creator chip, a gallery tile, a story row, "Read in
  context ›", or any other link from the sheet to a (public) page that is not
  /c/… lands the user ON that page with no sheet over it, body scroll unlocked,
  focus not stranded.
- Browser Back from that page returns to the Discover grid (or whichever
  browse page opened the sheet), not to a sheet re-opened over the wrong page.
- Links from the sheet to ANOTHER character (/c/other — remix shelf, lineage
  chain) keep working as a sheet-to-sheet swap.
- Links that leave the (public) group (/start, /login, /studio, the editor)
  are unchanged.
- The page presentation of /c/[id] is unchanged: its tag/creator/gallery links
  are ordinary links.
- src/app/(public)/@modal/default.tsx stays (removing it 404s the tree).
- The overlay's Escape / ✕ / backdrop still close with router.back() and
  restore the grid's scroll position.

Constraints: TagChip and AttributionChip are server-safe components mounted on
several surfaces — do not turn them into client components wholesale; pass a
prop (or wrap at the overlay mount) so only the overlay presentation changes.
No hand-built URLs (memory url-refactor-drift-sweep; `npm run test:community-urls`
is the guard). Keep the one-body rule.

Tests: a jsdom vitest file for RouteModal's navigation guard (pathname leaves
/c/ → sheet unmounts and body overflow is restored); a unit test for whichever
link wrapper you add (overlay presentation → the close-first / replace
behaviour, page presentation → a plain href). `npm run test:community-urls`
must stay green.

Verify: npm run typecheck && npm run lint && npm run test:guards, the new tests,
then a /browse pass at 1280x900 and 375x812 as a guest AND signed in (memory
dev-browser-pass-account). Own server on port 3030+ with
NEXT_DIST_DIR=.next-s2, deleted after; never touch a running next dev; accept
the consent gate; wait for network idle before clicking a card. Run the audit's
§4 check for RC1 (tag chip → pathname is /t/… AND no [data-route-modal]), the
same for the creator chip → /u/…, then press Back and assert you are on / with
the grid scroll restored. Use a character with a gallery image and a published
story if one exists in the dev DB (seed and delete rows if not) to cover F5.
Screenshot: the tag page after the click (no sheet), the profile page after the
creator click (no sheet), and the grid after Back. Include one error path: a
link target that 404s still closes the sheet and shows the 404 page.

When everything passes: create a branch, commit with the git-committer agent,
merge into main, push main to origin, tick RC1, F3, F4 (the RC1 half — the
legacy-variant hint is Session 4's) and F5 in §5 of the audit doc, flip
Session 2 to ✅ in the board and its heading in
docs/roadmap/engineering/discover-character-overlay-execution-sessions.md,
write your leftovers under Session 2 (or "none"), commit and push the doc
updates. Report honestly what is tested vs not.
```

**Leftovers:** (landed on `main` 2026-09-15, merge `a5bd17e15`)

- **L8** · **Shipped shape — both audit options, one job each.** `src/components/community/route-modal.tsx`:
  (1) render guard — `open = isCharacterPage(usePathname())` feeds
  `useDialogChrome(open, …)` and the shell returns `null` when false, so a stale
  `@modal` slot (after a link, or Forward into that entry) releases its
  dialog-stack layer (scroll lock, Escape, Tab); (2) history — ONE
  `onClickCapture` on the overlay root turns a plain left-click on a same-origin
  link to another `(public)` page into `router.replace` (next/link bails on
  `defaultPrevented`). Delegated at the one overlay mount instead of a prop on
  TagChip/AttributionChip/StoryRows, so comment @handles, the remix badge's
  creator link and any future link are covered and the chips stay server
  components. Predicates `isCharacterPage` / `isPublicGroupPage` live in
  `src/lib/community/urls.ts`; `urls.test.ts` pins the prefix list against
  `src/app/(public)/` (a new top-level public route fails it). Tests:
  `route-modal.test.tsx` (guard + link cases), `urls.test.ts`.
- **L9** · **Verified in the browser** (own server :3030, guest + signed in, 1280×900 +
  375×812): tag chip → `/t/…` and creator chip → `/u/…` with no
  `[data-route-modal]`, body overflow `""`, focus on `<body>`, logged as
  `replaceState`; Back → `/` at the grid's pre-open `scrollY` in all four
  combinations. Guest 1280: gallery tile → `/i/…`, story row → `/s/…`,
  "Read in context" → `/s/…#msg-2` (hash scroll lands), a chip rewritten to
  `/u/no-such-handle-zz` closes the sheet and shows the 404; Start chat is still
  a push that leaves the group; a sort link and a soft push to another `/c/…`
  keep the sheet (swap); Escape and ✕ return to `/` at the same scroll; the page
  presentation's tag chip is an ordinary push. Story + highlight rows were seeded
  (the dev DB had none) and deleted afterwards.
- **L10** · **Not verified in the browser:** a real remix-shelf / lineage `<Link>` (no
  remix rows in the dev DB — the swap was driven with `next.router.push`, and
  `/c/…` links are covered by the unit test); at 375×812 the card and chip taps
  were dispatched with `element.click()`, not a pointer (the card's centre is
  covered by its own gallery-dots pill, so Playwright's pointer click timed out).
- **L11** · ✅ **Fixed 2026-09-15 outside the sessions (BACKLOG row 27):** `AppThemeShell` now
  renders a zero-height `[data-scroll-anchor]` box before its `display: contents`
  wrapper, so Next's handler has a real first node and scrolls the new page to
  the top. Was: **Discovered, not caused here — the new page keeps the old scroll.** After a soft navigation from a scrolled page the target does not
  start at the top: overlay → `/t/…` kept `scrollY` 401, and the plain page
  presentation (`/c/…` scrolled to 300 → tag chip push) kept 284. Next's
  `ScrollAndFocusHandler` (`next/dist/client/components/layout-router.js`) bails
  on the shell's first node; the body scroll lock was ruled out (`scrollTop = 0`
  and `scrollIntoView` both work under `overflow: hidden`). App-wide, outside
  this session.
- **L12** · **Focus lands on `<body>`** of the new page when a link closes the sheet (the
  element `useDialogChrome` would restore — the grid card — is unmounted). Not
  stranded inside a dead dialog; no extra code.
- **L13** · **F8 interaction, unchanged:** sheet-to-sheet and sort links still push, so
  after a swap Back/Escape step through each sheet (Session 3 owns F8).

---

## Session 3 — Overlay chrome (F6 F8 F11 F13 F14 F15) — ✅

**Model:** Opus 5 · **Effort:** medium · **Mode:** /feature

```text
/feature Overlay chrome fixes for the Discover character sheet — findings F6,
F8, F11, F13, F14, F15 of
docs/roadmap/engineering/discover-character-overlay-audit.md. Read that doc's
§0 and those six findings first (each has measurements and a fix direction);
it is the spec. Sessions 1 and 2 have landed (dialog layering / Escape
ownership, close-on-navigate) — build on them. Read, in full:
src/components/community/route-modal.tsx,
src/app/(public)/@modal/(.)c/[id]/[[...slug]]/page.tsx,
src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx (the <main> and the
hero), src/components/community/character-hero-ctas.tsx,
src/components/community/sort-switch.tsx, the sort links in
src/components/community/comments.tsx, and src/lib/hooks/use-dialog-chrome.ts
(the autofocus branch).

What must be true when you are done:
- F6: in overlay presentation the ✕ never overlaps anything. Reserve a row for
  it (padding on the panel or on <main> when presentation === "overlay"), or
  move it into the hero's action row. Verify both the guest layout (strip
  present) and the signed-in layout (strip absent): the ✕ rect intersects
  neither the strip's Sign-in link nor the ☆ / Share / ⋯ cluster.
- F8: the Public chats, Message highlights and Comments sort switches do not
  add history entries (`replace` on those <Link>s, keep `scroll={false}` and
  the #anchor). After sorting, ONE Escape closes the sheet. The sorted state
  still survives a reload of the page URL.
- F11: in overlay presentation the Start-chat / Remix bar stays INSIDE the
  panel (position: sticky at the panel's bottom, or equivalent) instead of
  `fixed`; it may never hang over the panel's rounded edge or the backdrop. The
  page presentation keeps today's fixed bar and its footer-unpin logic. The
  bar still appears only once the in-flow CTA row scrolls out of view (desktop)
  and always on mobile.
- F13: on phones, focus enters the sheet on open. Fix useDialogChrome so the
  autofocus target must be VISIBLE (reuse the offsetParent filter that
  focusablesIn already applies), falling back to the first visible focusable,
  then to the panel itself. Give the mobile "‹" control the same
  data-autofocus role as the desktop ✕ if that is the cleanest way.
- F14: add src/app/(public)/@modal/(.)c/[id]/[[...slug]]/loading.tsx that
  renders the RouteModal frame with a skeleton hero (portrait block, name and
  tagline bars, a disabled Start-chat bar), so the backdrop and panel appear
  the instant a card is tapped. It must use the same RouteModal so Escape
  works during loading.
- F15: the dialog is labelled with the character's name (the intercepting
  page can await the cached resolveCharacter/resolveCard at no extra query
  cost, or the panel uses aria-labelledby on the sheet's <h1>). The loading
  frame is labelled "Loading character".

Constraints: the overlay/page split stays a single `presentation` prop on the
ONE component; no new hand-rolled popovers or portals; the bar keeps its
existing rule-12 cleanup (observers disconnected on unmount).

Tests: extend the Session-1 hook test with the visible-autofocus case (a
display:none data-autofocus element is skipped); a unit test that the three
sort switches render `replace` links; a component test that the loading file
renders a RouteModal with the loading label. `npm run test:client-cleanup`
must stay green after the bar change.

Verify: npm run typecheck && npm run lint && npm run test:guards, the new
tests, then a /browse pass at 1280x900 and 375x812 as a guest AND signed in
(memory dev-browser-pass-account). Own server on port 3030+ with
NEXT_DIST_DIR=.next-s3, deleted after; never touch a running next dev. Run the
audit's §4 checks for F6, F8, F11 and F13 and screenshot: the ✕ against the
guest strip and against the signed-in action cluster, the sheet scrolled to
the end at 1280x900 with the bar fully inside the panel, the skeleton frame
(throttle the network or add an artificial delay locally to capture it), and
the mobile top of the sheet. Include one error path: the overlay route
throwing (a bad id) renders the not-found path, not a stuck skeleton.

When everything passes: create a branch, commit with the git-committer agent,
merge into main, push main to origin, tick F6, F8, F11, F13, F14, F15 in §5 of
the audit doc, flip Session 3 to ✅ in the board and its heading in
docs/roadmap/engineering/discover-character-overlay-execution-sessions.md,
write your leftovers under Session 3 (or "none"), commit and push the doc
updates. Report honestly what is tested vs not.
```

**Leftovers:** (landed on `main` 2026-09-15, merge `d92857c26`)

- **L14** · **Shipped shape.** F6: `character-profile.tsx` `<main>` gets `sm:pt-16` (and no
  `pb-28`) in overlay presentation — the ✕ keeps its `absolute top-3` spot on the
  panel. F11: `CharacterCtaDock` (`character-hero-ctas.tsx`) is `position: sticky`
  as the LAST child of `<main>` (sticky can't leave its parent, and the hero
  column is too short), finding the in-flow row via `[data-hero-cta-row]`; in
  overlay `CharacterHeroCtas` renders only the row, the page keeps the fixed bar +
  footer unpin + `--cta-center`. F8: `replace` lives in `SortSwitch` itself and
  the Comments sort, so it also applies to `/p/[id]` and `/u/[handle]` sorts
  (Back skips sorts everywhere — a sort is a view state). F13: `useDialogChrome`
  picks the first VISIBLE `[data-autofocus]` (shared `isVisible` with the Tab
  trap), then the first visible focusable, then the panel; the overlay's mobile
  "‹" carries `data-autofocus`. F14: `@modal/(.)c/[id]/[[...slug]]/loading.tsx`
  (same `RouteModal`, skeleton hero, mobile "‹", disabled Start chat). F15: the
  intercepting page awaits the `cache()`d `resolveCharacter`/`resolveCard` and
  passes the name (tombstoned/archived keep "Character"). Tests:
  `dialog-stack.test.tsx` (visible autofocus + fallbacks), `sort-switch.test.tsx`,
  `loading.test.tsx`.
- **L15** · **Verified in the browser** (own server :3030, 1280×900 + 375×812, guest AND
  signed in): ✕ rect (y 45–81) intersects nothing — guest strip Sign in starts
  y 108, signed-in ☆/Share/⋯ cluster y 97–134; dialog label "Gianna Moretti";
  after the Public chats sort (and the Comments sort) `history.length` unchanged
  and ONE Escape → `/`; the sorted URL hard-loads with "New" current; overlay
  dock sticky, hidden at the hero, pinned mid-scroll, and at the end 777–843
  inside the panel (bottom 868) at 1280, 747–812 full-width at 375 with comments
  ending at 723; focus on "Back to Discover" at 375 (guest with the strip first
  in the DOM too) and on Close at 1280. Skeleton captured with a TEMPORARY 4 s
  delay in the intercepting page (reverted before commit): label "Loading
  character", `aria-busy`, focus on "‹"/✕, Escape during loading → `/` with the
  scroll lock released and nothing re-opening. Error path: soft push to
  `/c/zzzzzzzzzzzz/nope` shows the skeleton, then the 404 — no stuck skeleton.
- **L16** · **Not verified:** a real throttled network (the delay stood in for it);
  tablet widths between 640 and 1024 px; the owner's Edit slot and a remix badge
  in the ✕ row (the QA account owns no published character with a badge); a
  tombstoned character in the overlay (its own `<main pt-10>` got no overlay
  padding — the ✕ against its stub was not measured).
- **L17** · **Observed, not changed (triaged in Session 6):** the bad-id 404
  from the overlay is Next's bare default page (no `src/app/not-found.tsx`, no
  shell) — not compared against before this session. Session 1's leftover still
  stands: at 375×812 closing a nested dialog restores focus to the hidden
  desktop Remix twin → `<body>`; F13 fixed autofocus on open, not restore on
  close (`use-dialog-chrome.ts` `restoreRef`).

---

## Session 4 — Copy, labels and the empty states (F7 F9 F10 N2 N3 + F4 legacy) — ✅

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** /feature

```text
/feature Copy and label fixes on the Discover character sheet — findings F7,
F9, F10, N2, N3 and the `legacy` half of F4 in
docs/roadmap/engineering/discover-character-overlay-audit.md. Read that doc's
§0 and those findings first; it is the spec. Sessions 1–3 have landed. Read,
in full: src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx (the guest
strip, the stats row, the tagline, the ReactionBar mount, the CharacterHeroCtas
mount), src/components/community/reaction-bar.tsx (emptyHint),
src/components/community/remix-character.tsx (RemixCta, `square`),
src/components/community/character-hero-ctas.tsx,
src/components/community/attribution-chip.tsx (the `legacy` variant), and
src/lib/community/views.ts (how a view is recorded during render).

Decisions are made; implement these defaults (say so in your report if you
deviate and why):
- F7: the guest strip is NOT rendered in overlay presentation. In page
  presentation keep it but reword to a reason, not a status: "Sign in to chat,
  react and comment." with the existing quiet Sign-in link. No third primary
  button.
- F9: pass emptyHint="React" to the character ReactionBar so a fresh character
  never shows a bare dashed "+". Keep the hint disappearing once any pill
  exists (the component already does this).
- F10: the sticky bar renders the LABELLED Remix button ("Remix" + icon) from
  sm up; the 44px square icon-only form is allowed only below sm, and there it
  gets a `title` as well as its aria-label. Start chat must remain the visually
  dominant control.
- F4 (legacy): the unlinked `legacy` attribution variant gets a `title` /
  tooltip "No public profile yet" so a click on it is understood as nothing to
  open. Do not fabricate a link.
- N2: determine whether the displayed "views" number includes the current
  render's own recorded view (read views.ts and the order of reads in
  character-profile.tsx). If it does, display the count excluding this visit;
  if it does not (the "1" was a prior visit), leave the number and write that
  down in your leftovers. Either way, do not change what is STORED.
- N3: find where the hero tagline's trailing "…" comes from (stored
  shortDescription vs. a CSS clamp). If it is a clamp, make the tagline
  expandable (native <details>/<summary> or a "more" toggle that keeps the
  page server-rendered) or drop the clamp when the About section repeats the
  text. If it is stored text, leave it and note it.

Constraints: no new client components where a server component does the job
(the strip and stats are server-rendered; keep them so); named HTML entities
are banned in JSX text (use the real character — memory jsx-entities-swc);
strings the model is told are not involved here, but keep any user-facing
copy in one place per surface.

Tests: extend src/components/community/reaction-bar.test.tsx for the
emptyHint mount; a small test for the strip (absent in overlay, present with
the new copy on page — a render of the relevant fragment, not the whole
async page); `npm run test:jsx-entities` green.

Verify: npm run typecheck && npm run lint && npm run test:guards, the tests
above, then a /browse pass at 1280x900 and 375x812 as a guest AND signed in
(memory dev-browser-pass-account). Own server on port 3030+ with
NEXT_DIST_DIR=.next-s4, deleted after; never touch a running next dev.
Screenshot: the overlay hero as a guest (no strip), the page hero as a guest
(new strip copy), the reaction row with the "React" hint, the sticky bar with
the labelled Remix at 1280 and the square at 375, and the legacy creator
tooltip if a handle-less creator exists (seed one in the dev DB and delete it
after if needed). Include one error path: a guest tapping the "+" gets the
inline "Sign in to react" prompt, still on top of the sheet.

When everything passes: create a branch, commit with the git-committer agent,
merge into main, push main to origin, tick F7, F9, F10, N2, N3 and the F4 row
in §5 of the audit doc, flip Session 4 to ✅ in the board and its heading in
docs/roadmap/engineering/discover-character-overlay-execution-sessions.md,
write your leftovers under Session 4 (or "none"), commit and push the doc
updates. Report honestly what is tested vs not.
```

**Leftovers:** (landed on `main` 2026-09-15, merge `2858f8715`)

- **L18** · **Shipped shape.** F7: the strip moved to `src/components/community/guest-strip.tsx`
  (server component; `null` when signed in or `overlay`), copy "Sign in to chat,
  react and comment." + the same quiet Sign-in link. F9: `emptyHint="React"` on
  the character `ReactionBar` mount. F10: `RemixCta square` is the 44px icon-only
  square below `sm` only (`aria-label` + `title` "Remix <name>") and the labelled
  button from `sm` up — one instance, CSS-responsive, so the bar still owns one
  Remix modal. F4: `AttributionChip` `legacy` → `title="No public profile yet"`.
  Tests: `guest-strip.test.tsx` (page copy + href, absent in overlay, absent
  signed in), `reaction-bar.test.tsx` (hint with no pills, no hint with a pill,
  guest glyph → "Sign in to react." with the `?next=` link and nothing counted).
- **L19** · **N2 — no change: the displayed number never includes this visit.** `row` (with
  `viewCount`) is read by `resolveCharacter` at the top of the render (and in the
  intercepting page, `cache()`d) BEFORE `recordView` runs. Proven at runtime: a
  guest's first load of a 0-view character rendered no views stat, the reload
  rendered "1 view" (the 24 h dedupe row from the first load). So the audit's
  "1 VIEW" on a fresh character was an earlier visit. Dev DB counter and dedupe
  row restored afterwards. Nothing stored changed.
- **L20** · **N3 — DEVIATION from the brief's two options.** The "…" is neither stored nor
  a CSS clamp: it is `clampProse(…, 240)` / `shorten()` in
  `lib/characters/characters.ts`, applied to the description when the card is
  READ (`shortDescription` falls back to `summary.blurb`). About renders that same
  description whole directly below, so a `<details>` expander would show the text
  twice and "drop the clamp" would put a multi-paragraph description in the hero.
  Shipped instead: when the tagline ends in "…" and About exists, a `more`
  `<Link href="#about" replace>` (server-rendered) jumps to About (`id="about"`).
  Verified in the overlay: `history.length` unchanged, the sheet scrolls About to
  its top, stays open, and ONE Escape still returns to `/`.
- **L21** · **Verified in the browser** (own server :3030, 1280×900 + 375×812, guest AND
  signed in, on Amara Sterling): overlay guest — no strip, focus on Close / "‹";
  page guest — new copy at 1280 and 375; signed in — no strip either way; "React"
  hint beside the "+"; guest "+" → like → "Sign in to react." inline, and
  `elementFromPoint` on it hits the prompt (on top, sheet still open). Sticky bar
  pinned: 1280 page pill 448 wide, Start chat 316 × Remix 96 labelled; 1280
  overlay dock 786–852 inside the panel, same widths; 375 overlay/page (guest and
  signed in) Start chat 289 × a 44×44 square with `title`. Legacy chip: the
  creator's handle was set NULL in the dev DB, the chip rendered as a non-link
  `SPAN` with the title, handle restored afterwards.
- **L22** · **Not verified:** the native `title` tooltip actually painting (headless
  screenshots never show it — the attribute was asserted and hovered); the legacy
  chip inside the overlay (only the page was loaded while seeded); widths between
  640 and 1024 px; a real touch pointer (the coarse "+" sheet path is covered by
  the existing jsdom test only); the owner's view (the QA account owns no
  published character).
- **L23** · **Observed, not changed (triaged in Session 6):** (1) *code-derived,
  not seen:* a character with no usable description gets
  `shortDescription = NO_DESCRIPTION` ("No description provided."), which the hero
  would render as its tagline — Discover already suppresses it, the profile does
  not. (2) The sm+ labelled Remix in the bar keeps `aria-label`/`title` "Remix
  <name>", so hovering it shows a tooltip that repeats the visible word plus the
  name — harmless, deliberate (one element, no JS). (3) The hint is
  `text-[10px] text-muted-foreground/60` (the lightbox's styling) — faint at
  1280; contrast not measured.

---

## Session 5 — Privacy masking + sweep (F18 N1 F16 F17) — ✅

**Model:** Sonnet 5 · **Effort:** low · **Mode:** delegate

```text
Small sweep on the Discover character sheet — findings F18, N1, F16, F17 of
docs/roadmap/engineering/discover-character-overlay-audit.md. Read that doc's
§0 and those four findings first; it is the spec. Sessions 1–4 have landed.
Also read the analytics/replay paragraph in CLAUDE.md ("Analytics/replay (18+
masking invariant)") and docs/features/behavior-tracking.md.

Do exactly this:
- F18: add `ph-no-capture` to the profile's <main> in
  src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx (both
  presentations render it) and to the tombstone <main>. Then check every
  portal dialog the sheet can open (Remix, Report, Share, Branch-from-here,
  the reaction PickerSheet): a portal ESCAPES the parent's block, so any of
  them that renders character or chat text needs the class on its own root.
  Add it where needed; leave alone any that render only the character's name.
  Never put user content in aria-label/alt/title on unblocked elements.
- N1: in src/components/community/route-modal.tsx make the backdrop close
  only on a genuine backdrop click: ignore a click whose pointer went down on
  the scroller's scrollbar gutter (e.g. record pointerdown and require
  offsetX < currentTarget.clientWidth, or require pointerdown and click on the
  same target). Firefox dispatches click on scrollbar-track clicks; Chromium
  does not, so this cannot be reproduced in the headless pass — say so.
- F16 and F17: no code. Add a short "Known behaviour" note to
  docs/features/discover-page.md item 13 (the card → sheet flow): a reload,
  a pasted link, a new tab or a pre-hydration click gives the full page, not
  the sheet; and after a guest signs in from the sheet they land on the page.
  Also add the two invariants Sessions 1–2 introduced (one dialog layer with
  the route overlay below dialogs; links to other public pages close the
  sheet) to that item, one sentence each, so the feature doc stays current
  truth.

Verify: npm run typecheck && npm run lint && npm run test:guards, then a
/browse pass at 1280x900 as a guest: open a sheet and assert
`document.querySelector('[data-route-modal] main').classList.contains('ph-no-capture')`;
open the Remix dialog and check its root's classes match what you decided;
click the backdrop away from the scrollbar and confirm the sheet closes;
click inside the panel and confirm it stays. Own server on port 3030+ with
NEXT_DIST_DIR=.next-s5, deleted after; never touch a running next dev.

When everything passes: create a branch, commit with the git-committer agent
(Conventional Commits), merge into main, push main to origin, tick F18, N1,
F16 and F17 in §5 of the audit doc, flip Session 5 to ✅ in the board and its
heading in
docs/roadmap/engineering/discover-character-overlay-execution-sessions.md,
write your leftovers under Session 5 (or "none"), commit and push the doc
updates. Report honestly what is tested vs not, including that N1 is not
reproducible headless.
```

**Leftovers:**

- **L24** · **N1 is not verified in a real browser.** Covered by jsdom tests
  (`route-modal.test.tsx`: gutter press, press that started in the panel, a click
  with no press) and by synthetic `pointerdown`/`click` events in the headless
  Chromium pass. Headless Chromium uses overlay scrollbars (`clientWidth` equals
  `innerWidth`), so there is no gutter to press. Needs a manual Firefox check
  with classic scrollbars (macOS: Show scroll bars → Always): press the sheet's
  scrollbar track and confirm it stays open.
- **L25** · **The Branch-from-here and narrow Share masks weren't exercised in `/browse`.**
  The pass was a 1280×900 guest pass. Branch needs a published story with
  highlights, and the Share `Modal` only mounts below 640px. Both are a static
  `className` on `Modal`, and the tombstone `<main>` mask wasn't browsed either.
- **L26** · **`ui/confirm-dialog.tsx` still copies its `title` into `aria-label`** on the
  portal root, the same attribute leak `Modal` just lost (it now uses
  `aria-labelledby` → `<h2>`). The sheet doesn't open it, but any caller that
  passes user content in `title` exposes it to replay. One-line fix, same pattern.
- **L27** · **Not run:** a signed-in pass and the 375×812 pass. This session's prompt
  scoped the browse pass to a guest at 1280×900.

---

## Session 6 — Leftovers, final re-verify, close the audit (L1…) — ✅

**Model:** Opus 5 · **Effort:** medium · **Mode:** /feature

```text
/feature Close out the Discover character overlay audit. Read
docs/roadmap/engineering/discover-character-overlay-execution-sessions.md in
full — every "Leftovers" block under Sessions 1–5 — and
docs/roadmap/engineering/discover-character-overlay-audit.md (§1–§5).
Sessions 1–5 have landed on main.

Step 1 — triage. Number every leftover bullet L1, L2, … in this file (edit the
bullets in place, prefixing the ID). Sort each into: (a) fix now — small,
inside this feature's scope, no owner decision needed; (b) leave — record why
under a "Leftover triage" list at the end of Session 6 (out of scope, needs an
owner decision, or already covered). Show me the split before you code.

Step 2 — fix every (a) item. Same bar as the other sessions: tests for what
you change, npm run typecheck && npm run lint && npm run test:guards, the
suites the earlier sessions added.

Step 3 — final re-verify of the WHOLE audit in one /browse pass at 1280x900
and 375x812, guest AND signed in (memory dev-browser-pass-account), on your own
server (port 3030+, NEXT_DIST_DIR=.next-s6, deleted after; never touch a
running next dev). Run every check in the audit's §4 exactly as written and
record the result of each next to it in a "Re-verified <date>" line under §4.
Any check that still fails is either fixed here (if small) or becomes a
leftover with a reason — never silently dropped.

Step 4 — close the docs. In the audit doc: flip the Status line at the top to
"✅ SHIPPED (<date>) — see the execution sessions"; make sure every §5 row is
ticked or has a pointer to the triage entry that explains why not. In
docs/BACKLOG.md: tick matrix row 26 and the "Discover character overlay"
bullet in §2. In docs/README.md: update the audit's line (roadmap/engineering
section) to say it shipped and add a one-line entry for the execution-sessions
file beside it. Confirm docs/features/discover-page.md item 13 carries the new
invariants (Session 5 added them; extend if Sessions 1–4 changed anything
else the feature doc should state).

When everything passes: create a branch, commit with the git-committer agent,
merge into main, push main to origin, flip Session 6 to ✅ in the board and its
heading, write the "Leftover triage" list (with reasons) and any new leftovers
under Session 6, commit and push. Report honestly what is tested vs not.
```

**Leftovers:** (landed on `main` 2026-09-15, merge `2f8f1a65b`)

- **Shipped (the "fix now" items).** L26: `ui/confirm-dialog.tsx` is labelled by its
  `<h2>` (`aria-labelledby`, `useId`), no `aria-label` copy; test
  `src/components/ui/confirm-dialog.test.tsx`. L23 (1): `publicTagline` in
  `src/lib/characters/characters.ts` hides the "No description provided."
  placeholder in the `/c/` hero (`character-profile.tsx`) and its meta description
  (`page.tsx`); test `src/lib/characters/public-tagline.test.ts`. L23 (3): the
  reaction bar's empty hint is `text-muted-foreground` (was `/60`), shared with the
  lightbox; measured 7.25:1 in dark mode.
- **Verified in the browser:** the whole §4 list, recorded under the audit's
  "Re-verified 2026-09-15" (own server :3030, 1280×900 + 375×812, guest AND signed
  in). It also covers L3's Branch half, L4, L16's tombstone half, L25 and L27.
  Seeded one published story + one highlight reaction on Amara Sterling for Branch
  from here; deleted afterwards and view counts restored (no new `entity_view` rows).
- **Not verified:** the no-description tagline in the browser (no published
  character without a description in the dev DB; unit test only); light-theme hint
  contrast (computed from the tokens as about 4.5:1, not measured); tablet widths;
  a real touch pointer; Firefox (L24).
- **L28** · **Discord nudge vs. the dialog stack (observed, not reproducible with a
  pointer).** In the first signed-in 1280 run the "Join the Char Discord" nudge
  (`src/components/discord-invite-modal.tsx`) was already open when the check
  script `.click()`ed the grid card THROUGH its backdrop. The sheet then registered
  above the nudge in `lib/hooks/dialog-stack.ts` while painting below it (z 60 < 70),
  so Escape closed the sheet and left the nudge up. A pointer cannot click through
  the backdrop, and a nudge that opens after the sheet (its pathname re-ask)
  registers on top, so no real flow reaches this. If one ever does, see the
  `ponytail:` note in `dialog-stack.ts`.

**Leftover triage:**

- **L1, L2, L8, L9, L14, L15, L18, L21** — records of what shipped and what was verified; nothing to do.
- **L3** — Branch half covered by the Session 6 re-verify (on top and masked, signed in, 1280 + 375). Touch `PickerSheet` half left: headless Chromium cannot emulate `pointer: coarse`; the jsdom coarse-pointer test covers it.
- **L4** — no change, test artifact: the script clicked the hidden `hidden sm:flex` desktop twin. Re-verified: a real click on the visible square, then Escape, restores focus to it.
- **L5** — left. The `session-pill.tsx` guard is not redundant (the rename input's Escape handler doesn't `preventDefault`, so removing the guard closes the menu while cancelling a rename). The zen and `character-sheet.tsx` guards are chat-room surfaces outside this feature; deleting them gains nothing a user can see.
- **L6** — left: documented ceiling, no call site reaches it.
- **L7** — left: out of scope; those literals live inside the shell's own stacking context.
- **L10** — left: needs a seeded remix chain; `/c/` links are covered by the `route-modal.test.tsx` unit test.
- **L11** — already fixed (BACKLOG row 27).
- **L12** — left: acceptable; the element focus would return to (the grid card) is unmounted.
- **L13** — left by design: a Back step per character is what the audit calls "arguably correct" (F8).
- **L16** — tombstone half verified: the ✕ intersects nothing over `8mdsvmjdgxqy` in the overlay, so no padding change. **Post-close 2026-09-15:** 768×1024 and the owner's view verified too (see below). Left: throttled network and real devices.
- **L17** — ✅ **404 half fixed post-close 2026-09-15:** `src/app/not-found.tsx` (app-wide, mounts `PublicShell`, "Page not found" + "Browse characters →"). Focus half is L4.
- **L19, L20** — decisions already recorded (N2 no change, N3 "more" → About).
- **L22** — left: native tooltip painting and a real touch pointer can't be observed headless; the legacy chip in the overlay is the same server component the page verified.
- **L23** — (1) fixed, (3) fixed; (2) left: deliberate (one element, no JS).
- **L24** — left: needs a manual Firefox check with classic scrollbars (macOS "Show scroll bars: Always"): press the sheet's scrollbar track and confirm it stays open.
- **L25** — covered by the re-verify: narrow Share and Branch dialogs carry `ph-no-capture`, the tombstone `<main>` too.
- **L26** — fixed.
- **L27** — covered by the re-verify (signed in and 375×812).
- **L28** — left, see above.

**Post-close fixes and re-verify (2026-09-15, after Session 6):**

- **L17 fixed.** `src/app/not-found.tsx` — the ONE 404 for every `notFound()` and
  unmatched route, mounting `PublicShell` (guest sidebar logged out, full sidebar
  signed in), no gate. Verified on an own server (:3031, `.next-nf`, deleted):
  hard loads of `/c/<bad>/nope`, `/u/no-such-handle-zz`, `/s/<bad>` return HTTP
  404 with the shelled page (guest at 1280 and signed in at 1280 + 375);
  `/no/such/page` signed in too — as a GUEST that path is a 307 to `/login`
  because `src/proxy.ts` bounces every non-public path (unchanged, deliberate).
  Soft push from a scrolled Discover to `/c/<bad>/nope` (guest and signed in):
  URL changes, "Page not found" renders, no `[data-route-modal]`, body overflow
  `""`, Back → `/` at the same `scrollY`; "Browse characters →" → `/`. No unit
  test: static markup inside async `PublicShell`; the browse pass is the check.
- **Tablet 768×1024 verified** (guest AND signed in, Gianna Moretti): ✕ at
  y 45–81 vs the ☆/Share/⋯ cluster at y 97–134, no strip in the overlay; dock
  hidden at the hero, at the end 901–967 inside the panel (bottom 992), Remix
  labelled (96 px); focus on Close; ONE Escape → `/`.
- **Owner's view verified** (Gianna temporarily reassigned to the QA account in
  the dev DB + one `character_remix` row from Roxana Farahani; all three rows
  restored): 1280 and 768 render the "remix of … by @handle" badge above the
  name (y 98–121, below the ✕ row) and the labelled Edit in the cluster; 375
  renders the pencil in the art-header icon cluster and the short badge on the
  art. The ✕/"‹" intersects none of them.
- **Light-theme hint contrast is moot:** `src/app/layout.tsx` hard-codes
  `<html className="dark">` and nothing removes it, so the light tokens never
  paint. The dark measurement (7.25:1) is the one that counts.
- **Still manual:** L24 (Firefox classic scrollbars) and a real touch pointer.
