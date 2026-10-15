# Attention moments (welcome · achievements · Discord ask) — execution sessions

Each session below is a **self-contained prompt** to paste into a clean Claude
Code session, in order. This document is the spec AND the ledger: the agent
flips its row on the status board, and writes what it left behind under its
own prompt. It continues `celebrations-execution-sessions.md` (Sessions 1–3
there are ✅ and are the foundation here).

## Why this exists — the audit (2026-10-15)

Three things decide **independently** to take the user's attention, and
nothing owns the order:

- **The signup welcome** (`src/components/celebrations/celebrations.tsx`):
  confetti + a 12 s card on the page onboarding lands on (default: Discover).
  Its "Discover characters" link points at the page it is already on.
- **Achievement toasts** (same mount): fetched once per pathname change,
  delivered on the NEXT page after the unlock — including a character overlay
  or any other page the user is reading.
- **The Discord invite modal** (`src/components/discord-invite-modal.tsx`,
  gated by `src/lib/discord/discord-funnel.ts`): a `z-dialog` modal with a
  backdrop. First-visit ask fires on the first full-shell page without a
  `localStorage` flag, skipping only chat rooms and the welcome landing; then
  re-asks every 14 days once 8 messages were sent, unless a Discord link was
  clicked in the last 3 days. Dismissal changes nothing; `totalShown` is
  written and never read; the flag is per device.
- **The 18+ consent gate** (`src/components/consent-gate.tsx`) is a fourth:
  its cookie is session-scoped, so a returning user can get the consent
  overlay and a Discord re-ask in the same frame.

The collisions, from the code (deterministic, not a feeling):

1. Welcome on Discover → user taps a character → the `/c/[id]` overlay opens →
   the Discord modal fires over the character they chose, while the welcome
   card (`z-consent`, 12 s) is still docked at the bottom above the backdrop.
   Same if they click the welcome's "Create your own" link.
2. First chat exit → "It begins" confetti + toast on the next calm page, which
   is also where the Discord first-visit modal fires if no sheet was opened.
3. Returning session with the consent cookie gone → consent overlay + Discord
   re-ask under it.
4. `docs/features/discord-growth.md` §1 promises "respect dismissal — never
   show it again"; the code re-asks forever.

Principles applied (from `plan-design-review` / `web-design-guidelines` /
discord-growth §1): one ask at a time; interstitials and forced interruptions
drain the goodwill reservoir; hierarchy as service (first, second, third);
post-value asks convert best; respect dismissal; subtraction default;
overlays must never cover the focused element; storyboard the journey, not
the screen.

## Decisions already made (do not re-litigate inside a session)

- **One attention slot, by construction.** The celebration toast host becomes
  THE place every unsolicited moment renders — welcome, achievements, the
  Discord ask, and anything later (2FA nudge, rate-the-app). A priority queue
  with one item on screen at a time. Two moments can no longer stack because
  there is only one slot. Name: `src/components/moments/` (the
  `celebrations/` folder keeps `celebrate.ts` — confetti is not a moment, it
  decorates one).
- **Priority order:** `welcome` > `achievement` > `ask`. A breathing gap
  (`MOMENT_GAP_MS` = 600) between items.
- **Hold rules (hold, never drop):** nothing shows while the consent gate is
  open; nothing shows on a **focused route** — the chat room (`isChatRoom`),
  a studio session (`/studio/<ref>/…`, not the `/studio` index), the private
  image viewer (`isMyImagePage`), a character page/overlay
  (`isCharacterPage`), the account-deletion and billing checkout pages; an
  **ask** additionally holds while a text input/textarea/contenteditable has
  focus (soft keyboard open) and for `ASK_SETTLE_MS` = 1500 after a calm
  pathname is reached. Toasts (welcome, achievement) may show on a calm route
  immediately. A held item shows on the next calm pathname.
- **The Discord ask is a card in the slot, never a modal.** Same visual family
  as the welcome card (bottom-docked, `--tab-bar-clearance`, `z-consent`,
  `ph-no-capture` host). Discord icon in the icon slot. Two actions:
  **Join Discord** (primary, `bg-discord-brand`, opens the invite in a new
  tab) and **No thanks** (ghost). No backdrop, no scroll lock, no focus trap,
  no auto-dismiss timer: it stays until answered or until the pathname
  changes. Copy: title **"Your story has company"**, body **"Char's Discord
  is where people share what they make and help each other out."** (Session 5
  cut it from 16 words to 14 — the slot's bar; it was "…share what they're
  making and get help when they're stuck."). The component is `src/components/moments/discord-ask.tsx`;
  `discord-invite-modal.tsx` is deleted.
- **It fires after value, not after a page.** `discord_ask` is eligible only
  once the user has sent at least one chat message (new users: their
  `first_message` achievement; existing users: any chat of theirs with a user
  message — one server predicate). Nobody gets it in their first session
  before they have chatted. On the first calm page after that, it queues
  AFTER the "It begins" toast.
- **Dismissal means dismissed.** "No thanks" or a Join click ends proactive
  asks for that account, forever. Leaving the page unanswered is not a
  dismissal: the ask may show again on a later calm page after
  `ASK_RESHOW_DAYS` = 7, at most `ASK_MAX_SHOWS` = 2 times total, then never.
  The contextual inline nudges (`DiscordNudge`: import, publish, error, empty
  state) stay — they are post-value and inline. The nav icon and footer stay.
- **State lives on the user, not the device.** Table `user_moment(user_id,
  key, shown_count, first_shown_at, last_shown_at, dismissed_at, clicked_at)`
  with PK `(user_id, key)`, keys a closed set in
  `src/lib/moments/keys.ts` (`discord_ask` first). No FK onto the auth `user`
  table (house convention — see `user_achievement`); purged by
  `retireDeletedUser`; wiped by `scripts/lib/test-cleanup.mjs`. The
  `localStorage` funnel (`discord-funnel.ts`) is deleted; existing users may
  see the new card once more — accepted, it is post-value and non-blocking.
- **Eligibility is decided on the server, in one place.** `GET /api/moments`
  (`withUser`) returns what the client may show: unseen achievements AND
  pending asks, in one request per navigation (it replaces the per-pathname
  `GET /api/achievements` poll; `/api/achievements` stays for the page).
  `POST /api/moments/[key]` with `{ action: "shown" | "dismissed" |
  "clicked" }` (zod) stamps the caller's own row. The client only renders and
  holds; it never computes eligibility.
- **Detect real membership where we can (Session 3).** A user who signed in
  with Discord has their Discord id in Better Auth's `account` table. With a
  bot token (`DISCORD_BOT_TOKEN`, NEW secret) and the existing
  `DISCORD_GUILD_ID`, `GET /guilds/{guild}/members/{id}` says whether they are
  already in the server: members are never asked and the nav icon reads
  "Open Discord". Email users keep the click proxy. The secret ships WITH its
  `check:env` rule and a read-only live preflight (house rule).
- **The welcome keeps confetti + card.** A link whose `href` equals the
  current pathname is not rendered. The credit note stays. Nothing about
  Discord in it.
- **Analytics event names are kept** so PostHog history stays comparable:
  `discord_modal_shown/joined/dismissed` gain `surface: "card"` (the doc
  table in discord-growth.md gets the note); new `moment_held` with `{ key,
  reason }` is optional. Achievements keep their events.
- **Mobile nativeness is a hard requirement of every session**, not a
  verification afterthought: every control in the slot meets `TOUCH_ZONE`
  (`src/lib/utils.ts`), the card clears the tab bar and the home indicator
  (`--tab-bar-clearance`), never covers the chat/studio composer or a focused
  field, never causes horizontal scroll at 360 px, and the host is tested at
  **360×800, 390×844 and 430×932** in the browser, plus the real-device
  checklist row it adds.

**Rules for every session** (baked into each prompt; listed here for the human):

- **Run the sessions in order, one at a time, from `main`.** Session 2 needs
  Session 1's slot; Session 3 needs Session 2's table; Session 4 verifies all.
- **How to start a session.** Open a fresh Claude Code session in the repo,
  select the model and effort from the status board (`/model`), paste the
  prompt. **Mode** says how the prompt begins: `/feature` loads the project's
  definition-of-done skill and the agent builds straight away; **plan mode →
  /feature** means the agent enters plan mode first and waits for approval
  before writing code; `/qa` is gstack's QA-and-fix pass.
- The agent verifies with a real `/browse` pass (1280×900 AND 360×800 AND
  390×844 AND 430×932, one `browse chain` per check, cookies
  `char.session_token` + `char_consent=1` for the QA account from memory
  `dev-browser-pass-account`; a BRAND-NEW account for the signup path, using
  the dev mail sink from memory `dev-mail-sink-and-email-preview` if
  verification is required). Touch/coarse emulation is NOT on the browse CDP
  allowlist (memory `touch-styles-preview-and-touch-zone`): verify
  `pointer-coarse` sizes by walking `document.styleSheets`, and verify the
  soft-keyboard hold by focusing a textarea in a chain. Commits go through the
  **`git-committer` agent** on a branch; merge the branch into `main`, push
  `main` (`gh` account `navid-kalaei`), flip this board, write leftovers.
- The agent may boot its own dev server but must **never** touch a running
  `next dev`: port 3030+, `NEXT_DIST_DIR=.next-<session>`, drive it at
  `http://localhost:<port>`, `rm -rf .next-<session>` afterwards, and
  `git checkout tsconfig.json` before committing (own-server trap).
- No session changes the isolation rules, `withUser`/`withAdmin`, the gates in
  the route-group layouts, billing, or the welcome credit. The confetti
  presets and `celebrate.ts` are not touched.
- Every session ends with `npm run typecheck`, `npm run lint`, `npm run
  test:guards`, the suites it names, and an honest report: what is tested,
  what is not. Never claim "perfect".

## Status board

| # | Session | Model | Effort | Mode | Status |
|---|---------|-------|--------|------|--------|
| 1 | The attention slot: queue, hold rules, Discord card, welcome link rule | Fable 5.1 | high | plan mode → /feature | ✅ |
| 2 | Server-owned moments: `user_moment`, `/api/moments`, post-value trigger, dismissal policy | Fable 5.1 | high | plan mode → /feature | ✅ |
| 3 | Discord membership detection: bot token, guild read, preflight, nav "Open Discord" | Opus 5.5 | high | /feature | ✅ |
| 4 | Independent verification on phone viewports + fixes | Opus 5.5 | high | /qa | ✅ |
| 5 | UX judgment pass: does any moment push a user away? | Fable 5.1 | high | /design-review | ✅ |

Legend: ⬜ not started · 🔄 in progress · ✅ DONE.

---

## Session 1 — The attention slot: queue, hold rules, Discord card, welcome link rule — ✅

**Model:** Fable 5.1 · **Effort:** high · **Mode:** plan mode → /feature ·
**Skills:** `feature`, `vercel-react-best-practices`, `web-design-guidelines`,
`vercel-composition-patterns`, `browse`

```text
/feature

Read docs/roadmap/engineering/attention-moments-execution-sessions.md first —
the audit, the decisions and the rules. You are Session 1. Flip your row on
its status board to 🔄 now, and to ✅ when done; write anything you leave out
under "Session 1 leftovers" in that file. Enter plan mode, read the files
named below, propose the plan, and wait for approval before writing code.

GOAL. Replace three independent attention-takers (welcome card, achievement
toasts, Discord invite modal) with ONE attention slot: a priority queue that
shows one moment at a time, holds moments on focused routes and under the
consent gate, and renders the Discord ask as a non-blocking card in that slot
instead of a modal. After this session no two of them can ever be on screen
together, by construction — not by a per-caller guard.

READ FIRST (all of it): src/components/celebrations/celebrations.tsx,
celebration-toast.tsx, celebrate.ts, welcome-credit.ts;
src/components/discord-invite-modal.tsx; src/lib/discord/discord-funnel.ts;
src/components/consent-gate.tsx; src/components/app-shell.tsx;
src/lib/app-urls.ts (isChatRoom, isMyImagePage, studioUrl) and
src/lib/community/urls.ts (isCharacterPage); src/lib/hooks/dialog-stack.ts;
docs/features/celebrations.md; docs/features/discord-growth.md §1, §2.4;
src/lib/utils.ts (TOUCH_ZONE); globals.css (the z ladder, --tab-bar-clearance).

BUILD.
1. src/components/moments/moments-store.ts — the ONE slot. A module-level
   store read with useSyncExternalStore (the shape celebration-toast.tsx
   already has; move it, don't fork it). API: showMoment(moment) where a
   moment is { key, kind: "toast" | "ask", priority: "welcome" |
   "achievement" | "ask", title, body?, icon?, note?, links?, actions?, ms? }
   — toasts carry `ms` and auto-dismiss; asks carry `actions` (primary +
   secondary, each { label, onSelect }) and NO timer. Ordering: by priority
   (welcome > achievement > ask), then FIFO. Exactly one `current`; the next
   one arms after MOMENT_GAP_MS = 600. dismissMoment(reason: "timer" | "tap"
   | "close" | "action" | "navigation"). Named constants, single-sourced,
   pinned by a test (fragility rule 3).
2. Hold rules live in the store, fed by ONE hook in the host (not by callers):
   isFocusedRoute(pathname) — a pure function in src/lib/moments/routes.ts
   built from the existing predicates (isChatRoom, isMyImagePage,
   isCharacterPage, a studio-session predicate you add next to studioUrl in
   app-urls.ts, plus the account-deletion and billing checkout paths from
   app-urls.ts) with a unit test listing each; consentOpen — ConsentGate sets
   `data-consent-open` on document.documentElement while it shows (one
   attribute, removed on accept; a MutationObserver or a tiny store flag in
   the gate — pick the one with a destructor, rule 12); inputFocused — an
   ask also holds while document.activeElement is an input/textarea/
   contenteditable (focusin/focusout listeners with a destructor), and for
   ASK_SETTLE_MS = 1500 after arriving on a calm pathname. Held means held:
   the queue keeps the item and re-evaluates on pathname change, consent
   accept, blur and the settle timer. Toasts ignore the input/settle rules.
3. src/components/moments/moments-host.tsx — the host that renders `current`
   (replaces CelebrationToastHost; keep the live region, ph-no-capture, the
   z-consent token, --tab-bar-clearance docking, motion-reduce rules, the
   hover/focus pause for linked toasts). A `kind: "ask"` renders the card
   with its two actions as real buttons/anchors sized to TOUCH_ZONE, a ✕ is
   NOT added (the secondary action is the close). The host takes `pathname`
   from usePathname and `handle` from the shell as today.
4. src/components/moments/discord-ask.tsx — requestDiscordAsk() that calls
   showMoment with the card spec in the doc (copy verbatim, Discord icon,
   primary = <a href=INVITE_URL target=_blank rel=noopener noreferrer> styled
   bg-discord-brand, secondary = "No thanks"). THIS SESSION keeps the gate in
   discord-funnel.ts (evaluateModal/markShown/recordDiscordClick) so the
   behaviour change is contained: the ask is REQUESTED where the modal used
   to decide (full shell, signed in, invite URL set) but it enters the queue
   as an ask and obeys the hold rules; markShown() is called when the card
   actually SHOWS (the store exposes an onShow callback or the host calls it
   via the moment), not when it is queued. "No thanks" and Join both call the
   existing funnel writes; the PostHog events keep their names and gain
   surface: "card". Delete discord-invite-modal.tsx and its mount; remove
   isWelcomeLanding and welcomePath (the queue order makes them redundant).
   Session 2 replaces the funnel with server state — leave a one-line
   `ponytail:` comment where it plugs in.
5. src/components/moments/moments.tsx — the ONE mount (rename of
   Celebrations; AppShell mounts it once; app-shell-mounts.test.ts still
   passes; nothing else mounts it). It owns: the welcome trigger (unchanged
   logic, now showMoment kind toast priority welcome; the links array drops
   any link whose href === current pathname — if that leaves none, no links
   row); the achievements fetch per pathname (unchanged, now priority
   achievement); and the Discord ask request. Keep every rule-12 destructor.
6. Keep celebrate.ts where it is; moments import it. Update
   celebrate.test.ts paths; add moments-store.test.ts (ordering, one at a
   time, gap, hold on focused route, hold under consent, ask holds on input
   focus and settle, toast does not, navigation dismisses an ask and records
   "navigation", a held item survives a pathname change) and routes.test.ts.
7. Docs: rename the celebrations.md toast/host section into "The attention
   slot" (what a moment is, priorities, hold rules, how to queue one, why
   there is exactly one host), rewrite discord-growth.md §2.4 ("First-visit
   modal" → "The Discord ask card": when, where, the hold rules, the kept
   event names), update the audience map row and the §1 "respect dismissal"
   line to point at Session 2, update docs/README.md's two index lines.

MOBILE (build-time requirements, not just checks): the card at 360 px has
its two actions on one row if they fit and wraps otherwise (never clipped);
both actions ≥ TOUCH_ZONE; the card sits above the tab bar and clears
env(safe-area-inset-bottom); in rail shells it sits above the composer, never
over it; no horizontal overflow at 360 px with a 47-character title; the
slide-in is dropped under prefers-reduced-motion.

VERIFY (report real output):
- npm run typecheck, npm run lint, npm run test:guards, npm run
  test:client-cleanup, vitest for src/components/moments and
  src/lib/moments, npm run test:achievements (its delivery path moved).
- /browse on your own dev server (port 3030+, own NEXT_DIST_DIR). With the QA
  account AND localStorage cleared of char:discord-funnel:v1 and
  char:discord-modal:v1, at 1280×900, 360×800, 390×844, 430×932:
  (a) land on /chats → the Discord CARD appears (no backdrop; the page still
  scrolls; a button behind it still taps); screenshot each viewport;
  (b) with the card up, Tab order and a click on a page link are NOT
  swallowed (the old modal stole focus — memory dev-browser-pass-account);
  (c) open /c/<id> (overlay from Discover and hard load) → no card; navigate
  to /chats → it appears after ~1.5 s; (d) focus the chat composer in a
  room, then leave to /chats with the card pending → it shows only after the
  page settles; focus a textarea on a calm page before it shows → held until
  blur; (e) delete the consent cookie and reload → consent overlay only; after
  Accept the card shows; (f) fire celebrate + a welcome toast and an
  achievement toast from the console while the card is queued → welcome,
  achievement, then card, never two at once, with the gap visible; (g) "No
  thanks" → funnel state updated, reload → no card; (h) a fresh signup
  (new account, dev mail sink) → confetti + welcome card with NO "Discover
  characters" link on Discover, and no Discord card in that session until a
  message was sent AND the user is on a calm page.
- Error path: patch window.fetch to reject /api/achievements (the trick in
  memory dev-browser-pass-account) → no toast, no error UI, no console error
  other than the rejected request; the card still works.
- npm run test:visual: add the card as a flow state if the gate has a flow
  for the toast; if not, document why it cannot be captured.

SHIP. Commit via the git-committer agent on branch feat/attention-slot, merge
into main, push main. Flip the board, write leftovers (including anything the
mobile pass could not emulate — those become rows for Session 4 and the
device checklist).
```

### Session 1 leftovers

Shipped 2026-10-15 on `feat/attention-slot` (merged to `main`). Verified: typecheck,
lint, `test:guards`, `test:client-cleanup`, vitest for `src/components/moments` +
`src/lib/moments` (37 tests) + `celebrations`, `test:achievements` (29/29), and a
`/browse` pass on an own server (:3031) at 1280×900 / 360×800 / 390×844 / 430×932
for checks (a)–(h) and the fetch-reject error path. Left out or only partly provable:

- ✅ **Fixed by Session 2** (verified in Session 4's storyboard: a brand-new account saw no card on Discover, the overlay or the room before its first message). ~~**(h) "no Discord card until a message was sent" is NOT true yet — by design of
  this session.**~~ The device-local funnel (`discord-funnel.ts`) was kept, so a
  brand-new user's first calm page still queues the first-visit ask; it now shows
  AFTER the welcome (12 s + the 600 ms gap), never over it. Measured on two
  throwaway accounts: welcome at +0.6 s, gone at +12.6 s, card at +13.2 s. The
  post-value trigger is Session 2's server predicate.
- ✅ **Fixed by Session 2** (`dismissed_at`; Session 4: reload, navigation and a new session never showed it again). ~~**"No thanks" does not change the funnel**~~ (the old modal's dismiss didn't
  either); the show-time `markShown()` stamp is what stops a re-pop. Session 2's
  `dismissed_at` makes dismissal stick.
- Stays (by design). Session 4 changed the neighbouring rule: a showing TOAST is now DISMISSED when the user navigates into a focused route (it used to be re-queued and the welcome came back in full after the first chat) — `9552fde6b`. **Priority applies to QUEUED moments; a showing one is never preempted.** The
  welcome is queued only after its ≤ 3 s credit-note read, so an achievement
  unlocked on the same page can show first (seen in the synthetic (f) run:
  achievement → welcome → card). Impossible in the real flow (a new user has no
  achievement at landing). If it matters, queue the welcome at once and patch
  the note in with an `updateMoment(key, patch)`.
- Stays listed (not reproduced in Session 4's twelve slot runs; the guards remain). **One unexplained run.** In the first of three welcome-landing runs the funnel
  was stamped "shown" ~13 s after landing (the card's slot) but the DOM sampler
  never saw the card and the slot read empty afterwards. Two instrumented
  replays (show/dismiss stack traces) showed the correct sequence with no
  dismiss. The store now emits BEFORE calling `onShow`/`onDismiss` and guards
  both with try/catch, so a throwing callback can no longer leave `current` set
  with nothing rendered. Session 4: watch for it on a real device.
- ✅ **Fixed by Session 4** (`9552fde6b` + `12863093f`) — the by-construction rule is built: the slot holds while a MODAL layer is registered in `dialog-stack` (`subscribeModalOpen` → `setModalOpen`), and the mobile "+"/"More" sheets now register as modal layers; the two exact pathnames stay focused. **No dedicated account-deletion / checkout PAGE exists.** Deletion is a dialog
  on `/settings/account`, checkout is the in-sheet top-up on `/settings/billing`;
  both exact pathnames are focused (`ACCOUNT_SETTINGS_PATH`, `BILLING_PATH`).
  The by-construction rule — "hold while a MODAL layer is registered in
  `dialog-stack`" — would also cover Remix/Report dialogs on calm pages; not
  built (a `ponytail:` note sits in `lib/moments/routes.ts`).
- Session 4 ran a scoped gate (see Session 4 leftovers); the flow spec is still not written. **`npm run test:visual` was not run.** No flow captures the toast/card (a
  moment is time-bound and triggered by a module store with no page-level handle),
  and the committed baselines are x86 — this arm64 Mac cannot produce matching
  captures (memory `visual-regression-program-done`). Session 4 can add a flow
  spec that lands with `?welcome=1` (welcome card) and one that clears the funnel
  keys and waits 2 s on `/chats` (Discord card), captured on CI.
- ✅ Device-checklist row added by Session 4 (`f416ee165`, `docs/testing/device-checklist.md` iPhone §12); the device pass itself is still open. **Emulation limits (Session 4 / device checklist):** `pointer: coarse`,
  `prefers-reduced-motion` and `env(safe-area-inset-bottom)` cannot be emulated
  through browse — `--tab-bar-clearance` read `calc(68px + 0px)`; the card's
  bottom sat 80 px above the viewport edge at all three phone widths with no
  horizontal overflow and both actions 44 px on one row. Real device: the card
  above the home indicator with the URL bar collapsed and expanded; the card
  never over the keyboard (the ask holds while a field is focused — a focused
  field removed WITHOUT a blur, e.g. leaving the room, is re-read on the next
  pathname); Reduce Motion → no slide-in, no confetti, card still appears.
- Stays unattributed (Session 4's `console --errors` was clean on every chain, including the fetch-reject path). **The React dev warning** "Can't perform a React state update on a component
  that hasn't mounted yet" appeared once in the console during the error-path
  run (fetch patched to reject `/api/achievements`) and did not reproduce in
  three further runs, with or without the patch. Not attributed.

---

## Session 2 — Server-owned moments: `user_moment`, `/api/moments`, post-value trigger, dismissal policy — ✅

**Model:** Fable 5.1 · **Effort:** high · **Mode:** plan mode → /feature ·
**Skills:** `feature`, `browse`

```text
/feature

Read docs/roadmap/engineering/attention-moments-execution-sessions.md first.
You are Session 2; Session 1 must be ✅ (the slot exists under
src/components/moments/ and the Discord card is queued through it). Flip your
row to 🔄 now, ✅ when done; write leftovers under "Session 2 leftovers".
Enter plan mode, read, propose, wait for approval.

GOAL. Move WHEN the Discord ask may show from a per-device localStorage
funnel to the server: one table on the user, one eligibility predicate, one
API the client polls per navigation (replacing the achievements poll, not
adding a second request), and the dismissal policy from the doc: post-value
trigger, "No thanks"/Join end it forever, unanswered may re-show after 7 days
at most twice.

READ FIRST: src/lib/achievements/{keys,unlock}.ts, src/app/api/achievements/
(both routes), src/db/schema/achievements.ts, migrations/0103_user_achievement.sql,
src/lib/auth/account-cleanup.ts (retireDeletedUser), scripts/lib/
test-cleanup.mjs, scripts/achievements-tests.ts (copy its shape),
src/lib/discord/discord-funnel.ts (what you are deleting),
src/components/moments/*, src/lib/chat/prepare-chat-turn.ts:356 (where
first_message unlocks), the chat/message tables in src/db/schema/chat.ts,
docs/architecture/auth.md §12, docs/operations/db-migrations.md,
docs/operations/test-db-hygiene.md.

BUILD.
1. src/lib/moments/keys.ts — MOMENT_KEYS = ["discord_ask"] as const, the
   union, the zod key schema, the policy constants ASK_RESHOW_DAYS = 7 and
   ASK_MAX_SHOWS = 2 (single-sourced, pinned by a test). A keys.test.ts in
   the style of achievements keys.test.ts: a key literal appears nowhere else
   in src/ except typed call sites.
2. Table user_moment(user_id text, key text, shown_count int default 0,
   first_shown_at, last_shown_at, dismissed_at, clicked_at — all timestamps
   nullable except as noted), PK (user_id, key), no FK onto the auth user
   table (house convention). Drizzle schema in src/db/schema/moments.ts,
   migration 0104 per docs/operations/db-migrations.md (checksums). Add it
   to scripts/lib/test-cleanup.mjs and to retireDeletedUser next to the
   achievements purge (same best-effort shape, reportError on failure).
3. src/lib/moments/store.ts — every read/write scoped by userId (rule 6):
   recordMomentShown(userId, key) (upsert: shown_count+1, first/last),
   recordMomentAction(userId, key, "dismissed" | "clicked"),
   pendingMoments(userId): the ONE eligibility predicate. discord_ask is
   pending iff NEXT_PUBLIC_DISCORD_INVITE_URL is set, no dismissed_at, no
   clicked_at, shown_count < ASK_MAX_SHOWS, (last_shown_at is null OR older
   than ASK_RESHOW_DAYS), AND the user has sent at least one chat message:
   EXISTS over the user's own chats/messages scoped by userId — EXPLAIN it at
   200k rows with npm run db:explain (rule 14) and run it once for real
   (rule 15). Leave a hook for Session 3's membership check (a parameter or a
   second predicate, not a TODO comment).
4. API: GET /api/moments (withUser) → { achievements: unseen rows (the same
   shape AchievementsResponseSchema uses, scoped), asks: [{ key }] } in ONE
   query round per navigation; POST /api/moments/[key] (withUser, readJsonBody
   + zod { action: "shown" | "dismissed" | "clicked" }, key validated against
   MOMENT_KEYS → 400 otherwise) stamps the caller's OWN row. Spell both paths
   in src/lib/api-urls.ts (test:community-urls fails a hand-built path). The
   wire shape has ONE declaration (rule 11): a zod schema in keys.ts the
   client parses with. /api/achievements stays for the /achievements page;
   its "seen" route stays.
5. Client: moments.tsx polls GET /api/moments per pathname (replacing the
   achievements fetch; aborted on unmount, rule 12), celebrates unseen
   achievements as before, and queues each pending ask through
   requestDiscordAsk(). The card POSTs "shown" when it actually shows (the
   store's onShow), "dismissed" on No thanks, "clicked" on Join. Any OTHER
   signed-in Discord surface (nav icon, footer, DiscordNudge, showcase) POSTs
   "clicked" for discord_ask on click (fire-and-forget, never awaited) — that
   replaces recordDiscordClick. Delete discord-funnel.ts, recordMessageSent
   and its call in chat-panel.tsx, and the legacy localStorage keys (a
   one-time removeItem of both old keys on first mount is fine).
6. Tests: scripts/moments-tests.ts wired as npm run test:moments and added to
   scripts/ci-db-suites.mjs — the shape of achievements-tests.ts: lib-level
   AND over HTTP on a booted server (own port, own NEXT_DIST_DIR,
   CHAR_ALLOW_NO_OBSERVABILITY or the DSN as the other booted suites do):
   pending only after a message was sent; shown twice then never; reshow
   after 7 days (inject a clock via lib/now, don't sleep); dismissed/clicked
   end it; user B never reads or stamps A's row (the IDOR test, rule 6);
   unknown key → 400; unauthenticated → 401/redirect; wipeTestFootprint in
   teardown; npm run test:db-residue clean.
7. Docs: celebrations.md "The attention slot" gains "Server-owned moments"
   (table, predicate, API, policy, no backfill, deletion purge);
   discord-growth.md §2.4 drops the localStorage story and §5 "Open
   questions"/"seen flag" rows are closed; db-migrations/test-db-hygiene get
   their one-line additions; docs/README.md index lines.

VERIFY (real output): npm run typecheck, lint, test:guards, test:moments,
test:achievements, test:route-guard, test:db-residue, vitest for src/lib/
moments and src/components/moments. /browse at 1280×900 + 360×800 + 390×844:
(a) QA account with its user_moment row deleted and ≥1 message sent → card on
/chats; reload → NOT again (shown_count 1, last_shown_at fresh); SQL-age
last_shown_at by 8 days → card again; dismiss → never (SQL shows
dismissed_at); (b) a brand-new account with no messages → no card on any
calm page; send one message in a room → leave → "It begins" toast THEN the
card, in that order, one at a time; (c) click the nav Discord icon on another
fresh row → clicked_at set, no card after; (d) second account's cookie →
GET /api/moments shows only its own rows; (e) error path: patch fetch to
reject /api/moments → nothing shows, nothing is stamped, no error UI.

SHIP. git-committer on branch feat/moments-server, merge into main, push
main. Flip the board, write leftovers.
```

### Session 2 leftovers

Shipped 2026-10-15 on `feat/moments-server` (merged to `main`). Verified: typecheck,
lint, `test:guards` (route-guard, community-urls with the new `moments` API family,
migration checksums, drizzle-kit check), `test:moments` (42/42: lib + HTTP on :3183),
`test:achievements` (29/29), `test:db-residue` clean, vitest for `src/lib/moments` +
`src/components/moments` (44 tests). `db:explain` at 200k rows: both halves of the
EXISTS are index scans (`chat_user_idx`, `chat_message_chat_idx`); the real query
ran once against dev (QA account → true, unknown user → false). `/browse` on an own
server (:3032) at 1280×900 / 360×800 / 390×844: (a) card on `/chats`, reload → not
again (`shown_count` 1), aged 8 days → again (`shown_count` 2 → never on the next
page, which is the cap working), reset to one aged show → "No thanks" →
`dismissed_at` set, never again; (b) a brand-new account saw no card on three calm
pages, then one message in a room → `/chats` showed "It begins" at +0.2 s, empty at
+1.6 s, the card at +2.2 s — one at a time, in order; (c) the nav Discord icon on a
fresh pending row → `clicked_at` set, `shown_count` 1, no card on two later pages;
(d) a second account's cookie → `GET /api/moments` returns only its own state, no
cookie → 401; (e) `window.fetch` patched to reject `/api/moments` while the server
said pending → slot empty, no `role=alert`, no row written. Left out or worth knowing:

- Stays (nothing reads it). **`discord_modal_shown` lost its `trigger` prop** (`first_visit` / `re_ask`): the
  server does not distinguish them. If the funnel analysis needs it, the row's
  `shown_count` is the truth — return it from `GET /api/moments` (`asks: [{ key,
  shownCount }]`, one schema edit) and send `trigger: shownCount > 1 ? "re_ask" :
  "first_visit"`. Not done: nothing reads it today.
- Stays, accepted. **The "shown" stamp is a client report.** A patched or offline client can see the
  card without the server learning it (the request is fire-and-forget), so the
  7-day / 2-show policy is enforced on what the client told us. Acceptable: the
  stamp has no value to forge, and the server still never lists an answered ask.
- Stays, by design (Session 4 re-confirmed the hold on a focused field at 390 and the release on blur). **`/characters` at 1280 px autofocuses its search field**, so an ask holds there
  (the soft-keyboard rule) until the field blurs — it showed on `/chats` instead.
  By design (Session 1's hold rule), noted because a verifier will trip on it.
- Used by Session 4; keep. **Browse-pass gotcha (for Session 4):** switching accounts in the gstack browser
  needs `cookie char.session_data=x` BEFORE the new `char.session_token` — Better
  Auth's cookie cache otherwise keeps answering as the previous user, and the
  token must be the URL-encoded value from the `set-cookie` header (a curl jar
  decodes it and the browser then rejects it). Half of this session's first
  fresh-account pass silently ran as the QA account before this was caught; every
  check above was re-run with the identity verified on `/settings/account`.
- Session 4 restored the same state at the end of its pass. **The QA account (`nav-qa-step2`) now has a `user_moment` row** with
  `dismissed_at` and `clicked_at` set (from this pass). Delete it before using that
  account to see the card again.
- Session 4: scoped gate run (see its leftovers). **`npm run test:visual` was not run** — same reason as Session 1 (no flow captures
  a slot moment; arm64 cannot regenerate the x86 baselines).
- Stays, accepted. **Existing users see the card once more** (accepted in the decisions): no backfill
  of the old per-device "shown" state was attempted.

---

## Session 3 — Discord membership detection: bot token, guild read, preflight, nav "Open Discord" — ✅

**Model:** Opus 5.5 · **Effort:** high · **Mode:** /feature ·
**Skills:** `feature`, `browse`

```text
/feature

Read docs/roadmap/engineering/attention-moments-execution-sessions.md first.
You are Session 3; Sessions 1 and 2 must be ✅. Flip your row to 🔄 now, ✅
when done; write leftovers under "Session 3 leftovers".

GOAL. Stop asking people who are already in the Discord. For a user whose
account has a Discord sign-in we hold their Discord user id; with a bot token
and the existing DISCORD_GUILD_ID one read tells us whether they are a guild
member. Members are never asked (the Session 2 predicate learns this) and the
nav icon reads "Open Discord" for them. Email-only users are unchanged. The
new secret ships WITH its static check and a live read-only preflight.

READ FIRST: CLAUDE.md "Building a feature" §6 (a new secret ships with its
validation) and memory secrets-ship-with-validation; scripts/check-env.mjs
(the DISCORD_* block around line 147); scripts/discord-preflight.mjs and
deploy.sh step 2; src/lib/discord/discord-widget.ts (the fetch shape, timeout,
failure modes); src/lib/moments/store.ts (pendingMoments); src/lib/auth/
auth.ts (Discord social provider); Better Auth's `account` table — it is NOT
in the drizzle schema (auth tables are Better-Auth-owned, see src/db/schema/
auth.ts:14), so read provider_id = 'discord' / account_id through the `db`
client with a `sql` fragment scoped by user_id and RUN it once (rule 15);
src/components/app-nav.tsx (discordOnline/discordTitle) and where AppShell
reads it; .env.production.example DISCORD section; docs/operations/
deployment.md §0 and §8.

BUILD.
1. Env: DISCORD_BOT_TOKEN (server-only, optional; when blank the feature is
   off and nothing changes). check-env.mjs: full-string format check strict
   enough to catch a paste artifact (a Discord bot token is three base64url
   segments joined by dots; reject whitespace, quotes, a "Bot " prefix),
   pairing: a token without DISCORD_GUILD_ID is an error. .env.production.
   example entry with the "how to get it" comment (Developer Portal → Bot →
   Reset Token; invite the bot to the guild with no permissions needed beyond
   being a member; no privileged intents required for GET guild member).
2. scripts/discord-bot-preflight.mjs run by deploy.sh in step 2 next to the
   existing Discord preflight: GET https://discord.com/api/v10/guilds/{id}
   with Authorization: Bot <token>. 401/403/404 → PROVEN misconfig → exit 1
   (block); 429/5xx/network → warn, exit 0; token blank → skip with a line.
   Read-only — it posts nothing.
3. src/lib/discord/guild-membership.ts — isGuildMember(discordUserId):
   GET /guilds/{guild}/members/{id} with a 3 s timeout; 200 → true, 404 →
   false, anything else → null (unknown; never treated as "not a member" for
   the purpose of asking — unknown means ASK, the proxy stays). Zod-parse the
   200 body minimally (rule 4). Fixed host, no SSRF surface, but never
   interpolate the ids unencoded.
4. Session 2's predicate: discord_ask is NOT pending when the user has a
   Discord account AND isGuildMember(...) === true. Cache the answer on the
   row (add `member_checked_at` + `is_member` nullable to user_moment via
   migration 0105; re-check at most once per MEMBER_RECHECK_DAYS = 7) so the
   per-navigation poll never calls Discord more than once a week per user.
   The check runs inside GET /api/moments only when an ask would otherwise
   be pending (not for every poll).
5. Nav: AppShell passes `discordMember: boolean` (from the cached row, no
   live call on the shell path) to AppNav; when true the icon's label/title
   is "Open Discord" and the click still records "clicked". The guest
   sidebar is unchanged.
6. Tests: extend scripts/moments-tests.ts with a fake fetch for the Discord
   API (member → not pending; non-member → pending; null → pending; cache
   honoured; a user without a Discord account never triggers a call; user B's
   Discord id is never read when evaluating A). A check-env test row for the
   token format if the script has a test harness; otherwise run npm run
   check:env against a scratch env file with a bad token and show the error.
7. Docs: deployment.md §0 (the new preflight step) and §8 (the token),
   discord-growth.md §2.4 ("members are never asked"), celebrations.md
   server-owned moments (the cache columns), .env.production.example.

VERIFY: npm run typecheck, lint, test:guards, test:moments, check:env (dev
env and a scratch file with a malformed token → error), the preflight
against .env.local with a real token if one is available (otherwise show the
blank-token skip line and the 401 block path with a garbage token). /browse
at 1280×900 + 390×844: with the QA account's user_moment row patched to
is_member = true the card never shows and the nav icon tooltip/label reads
"Open Discord" (desktop hover title; mobile: the More sheet row label); with
is_member = false the Session 2 behaviour is unchanged.

SHIP. git-committer on branch feat/discord-membership, merge into main, push
main. Flip the board, write leftovers (the staging rollout step — adding the
bot to the real guild and the token to the encrypted env — is an operator
task; list it).
```

### Session 3 leftovers

Shipped 2026-10-15 on `feat/discord-membership` (merged to `main`; ran on Fable 5.1,
not the Opus 5.5 the board names). Verified: typecheck, lint, `test:guards` (incl.
migration checksums + drizzle-kit check), `test:moments` (56/56 — 14 new over a fake
Discord API: 404 → pending + cached false; 200 → not pending + cached true; the
next poll served from the cache with no call; 5xx → unknown, cached null, still
asks; a 200 naming another user is unknown; an email-only user never triggers a
call and gets no stamp; evaluating C never reads D's Discord id; blank token = no
call, no stamp), vitest for `src/lib/moments` (the key-literal guard passes with
`DISCORD_ASK_KEY` exported from keys.ts for the shell). The `account` read ran once
against dev (`"accountId"`/`"providerId"`/`"userId"` are camelCase quoted — the
brief's `provider_id`/`account_id` spelling would have been a runtime error).
`check:env`: `.env.local` → the blank-token warning; scratch files → `Bot …` prefix
and a two-segment token are errors, a well-formed token without `DISCORD_GUILD_ID`
is an error, well-formed + guild is OK. A token wrapped in quotes or with trailing
whitespace is NOT rejected: `parseEnvFile` strips both for every variable (dotenv
semantics, same as compose), so they are not artifacts the runtime would see.
Preflight: `.env.local` → the `⊘` skip line, exit 0; a well-formed garbage token →
401 → block, exit 1 (a live token was not available — the 200 path is untested
against Discord). `/browse` on an own server (:3034) at 1280×900 and 390×844 with
the QA row patched: `is_member=true` → no card on `/chats` and `/characters`,
`GET /api/moments` → `asks: []`, the nav link's `aria-label` reads "Open Discord"
(desktop sidebar and the mobile More-sheet row); `is_member=false` → the card
showed on `/chats` at 390 (then `shown_count` 1, so not again on the next page —
Session 2's cap) and the label read "Join the Char Discord". Left out / worth
knowing:

- Open — operator. **Staging rollout is an operator task:** create the bot on the existing Discord
  app (Developer Portal → Bot → Reset Token), invite it to the real guild with the
  `bot` scope and NO permissions, then `npm run env:edit -- .env.staging.enc` to add
  `DISCORD_BOT_TOKEN` (and confirm `DISCORD_GUILD_ID` is set). The next staging deploy
  runs `check:discord-bot` and blocks on a 401/403/404. Until then the feature is OFF
  everywhere and nothing changed for users.
- Stays; Session 4 read the `aria-label` "Open Discord" with `is_member=true` in the More sheet (390) and the sidebar (1280), and "Join the Char Discord" with `is_member=false`. **The visible row text is still "Discord"** in the expanded sidebar and the More
  sheet; "Open Discord" is the link's `aria-label` (and the collapsed sidebar's
  `title`). A verifier reading the visible text will see "Discord" for everyone.
- Stays, by design. **Only Discord sign-ins can be detected.** An email user who IS in the guild still
  gets the ask (we hold no Discord id for them) — by design; the click proxy stays.
- Stays, accepted. **Unknown is cached for 7 days too** (`is_member` NULL under a stamp): a Discord
  outage during a member's first poll means they may be asked once before the
  re-check. Accepted: the alternative (retry every navigation, 3 s timeout) is worse.
- Still not probed (every rail route is a focused route, so the slot never shows there; the label is the same `discordTitle`). **The collapsed-rail `title` was not probed** — the rail reduces to the primary
  destinations, so the Discord icon lives in its overlay expand only; the string is
  the same `discordTitle` the desktop `aria-label` showed.
- Session 4: scoped gate run. **`npm run test:visual` was not run** (same reason as Sessions 1–2).
- Session 4 restored it again. **The QA account's row was restored** to the state Session 2 left it in
  (dismissed + clicked, no cache).

---

## Session 4 — Independent verification on phone viewports + fixes — ✅

**Model:** Opus 5.5 · **Effort:** high · **Mode:** /qa ·
**Skills:** `qa`, `browse`, `investigate`, `design-review`

```text
/qa

Read docs/roadmap/engineering/attention-moments-execution-sessions.md.
Sessions 1–3 claim ✅. You are Session 4: verify them independently with the
emphasis on MOBILE, fix what is broken, and close the ledger. Flip your row
to 🔄 now, ✅ when done. Do NOT trust the earlier sessions' reports; re-run
everything yourself.

Boot your own dev server (port 3030+, own NEXT_DIST_DIR; never touch a running
next dev; fake inference and fake images are fine). Use /browse with one chain
per check at 360×800, 390×844, 430×932 and 1280×900. Touch emulation is not
on the CDP allowlist: verify pointer-coarse sizes through document.styleSheets
and tap targets through getBoundingClientRect (≥ 44×44 for every control in
the slot).

1. THE STORYBOARD, end to end, as a brand-new user on 390×844 (new account,
   dev mail sink if verification is on): onboarding → Discover shows confetti
   + the welcome card with NO link to the page it is on, and nothing else →
   tap a character → the overlay opens with NOTHING on top of it → Start chat
   → the room shows nothing → send one message → leave the room → "It begins"
   toast, then after the gap and the settle time the Discord card, never both
   at once → "No thanks" → it never returns (reload, navigate, new session).
   Screenshot every scene; the screenshots go in the leftovers as paths.
2. THE HOLDS: card pending, then (a) focus the chat composer → nothing shows
   until blur; (b) delete char_consent and reload a calm page → consent only,
   card after Accept; (c) studio session, private image viewer, /c/<id> hard
   load → nothing; next calm page → shows; (d) navigate away with the card up
   → it is gone, the row shows shown_count 1, and it returns after the
   7-day age (SQL) at most once more.
3. THE SLOT GEOMETRY on 360×800 and 430×932: the card clears the tab bar and
   the safe-area inset (read --tab-bar-clearance and the card's bottom), no
   horizontal scroll (document.documentElement.scrollWidth ===
   clientWidth), both actions one row or wrapped never clipped, text with a
   47-character title and a 120-character body does not overflow, the card
   in a rail shell sits above the composer. Run the design-review eye on it:
   hierarchy (icon → title → body → actions), weight contrast, radius
   consistent with the welcome card, the Discord blurple only on the primary.
4. ACCESSIBILITY: the live region announces the card (role=status present,
   text in the DOM); both actions reachable by Tab in order primary →
   secondary; Enter/Space activate; Escape does NOT close it (it is not a
   dialog; dialog-stack must not own it) and Escape still closes a real
   dialog opened on top; prefers-reduced-motion emulated → no slide-in, no
   confetti, card still appears.
5. ISOLATION + ERRORS: second account's cookie → /api/moments returns only
   its rows; POST /api/moments/discord_ask with a forged user id in the body
   is ignored; unknown key → 400; fetch patched to reject /api/moments → no
   toast, no card, no error UI; Discord API fake returning 500 → card still
   asked (unknown = ask); is_member true → never asked, nav says "Open
   Discord".
6. SUITES: npm run typecheck, lint, test:guards, test:moments,
   test:achievements, test:2fa, test:db-residue, test:visual (triage any diff
   per docs/testing/visual-triage.md), vitest for src/components/moments and
   src/lib/moments.
7. REAL DEVICE: add a row to docs/testing/device-checklist.md (iPhone Safari:
   the card above the home indicator with the URL bar collapsed and expanded;
   the card does not cover the composer with the keyboard up; Reduce Motion
   on). You cannot run it; say so.

Fix every defect at the root (the store or the predicate, never a per-caller
patch), re-verify, commit via git-committer on branch fix/moments-verify,
merge into main, push main. Mark each leftover in Sessions 1–3 ✅ fixed (with
commit) or leave it listed with a reason. Write your own under "Session 4
leftovers". Report what passed, what failed and was fixed, and what you could
not test — honestly.
```

### Session 4 leftovers

Ran 2026-10-15 on Fable 5.1 (the board names Opus 5.5) on branch `fix/moments-verify`
(merged to `main`), own server `:3035` (`NEXT_DIST_DIR=.next-s4`, fake inference +
fake images), one `browse chain` per check at 360×800 / 390×844 / 430×932 / 1280×900.
Nothing from Sessions 1–3 was taken on trust; every check below was re-run.

**Passed, as specified.**

- **Storyboard (brand-new account `s4-story-1792096601@local.dev`, `@s4story96662`,
  390×844):** onboarding → Discover: confetti + the welcome card with only "Create
  your own" (no "Discover characters"), nothing else; tap a character → the `/c/…`
  overlay with an empty slot; Start chat → the room with an empty slot (composer
  autofocused); one message; leave → "It begins" at +0.4 s, slot empty at +3.6 s,
  the Discord card at +4.2 s (gap + settle), never two at once; "No thanks" →
  `dismissed_at` set; reload, `/characters`, and a fresh sign-in (`GET /api/moments`
  → `asks: []`) never showed it again. Screenshots (this machine,
  `.gstack/` is git-ignored): `.gstack/qa-reports/screenshots/moments-s4/`
  `01-onboarding-390.png` · `02-onboarding-handle-390.png` ·
  `04-discover-landing-confetti-390.png` · `05-discover-welcome-card-390.png` ·
  `06-overlay-nothing-on-top-390.png` · `07-room-nothing-390.png` ·
  `08-room-after-send-390.png` · `09-chats-it-begins-390.png` ·
  `10-chats-discord-card-390.png` · `11-after-no-thanks-390.png`.
- **Holds (QA account, row deleted before each):** (a) `/chats` search field focused
  before the settle → nothing for 4 s, card 1.5 s after blur; the room's autofocused
  composer, then `/chats` → empty at +0.8 s, card at +3.3 s (`h-a*-390.png`);
  (b) `char_consent` cleared + reload → consent dialog only (`data-consent-open`),
  card 4 s after Accept (`h-b*-390.png`); (c) studio session, private image viewer,
  `/c/<id>` hard load → empty slot and NO `user_moment` row; `router.push('/chats')`
  → card (`h-c*-390.png`); (d) navigate away with the card up → gone, `shown_count`
  1; `last_shown_at` aged 8 days by SQL → card again (`shown_count` 2); aged again →
  never (the cap).
- **Geometry (360×800 and 430×932, `pointer: coarse` rules copied out of their media
  query first):** card bottom 12 px above the tab bar (720/732 and 852/864),
  `--tab-bar-clearance` = `calc(68px + 0px)` (the inset reads 0 in emulation),
  `scrollWidth === clientWidth`, both actions 44 px tall on one row (114×44 and
  99×44), icon 44×44, radius 16 px (the welcome's `CARD` constant), title 600 /
  body 400 muted, blurple `rgb(88,101,242)` only on the primary; a 49-char title +
  119-char body wraps with no overflow and nothing clipped (`g-*-long-text.png`).
  Also at 1280×900 (`m-desktop-card-1280.png`). A rail shell never shows the card
  by construction (every rail route is a focused route) — not a geometry to check.
- **Accessibility:** `role="status" aria-live="polite"` with the text in the DOM;
  Tab from before the slot → "Join Discord" → "No thanks"; Escape leaves the card;
  Enter and Space on "No thanks" both stamp `dismissed_at`; Escape closes the More
  sheet opened on top and the card stays. Real `prefers-reduced-motion` through the
  repo's Playwright (`reducedMotion: "reduce"`): `animation-name: none` on the card,
  zero `<canvas>` with an unseen achievement in the queue, toast then card
  (`a-reduced-motion-390.png`).
- **Isolation + errors:** each account's cookie returns only its own rows; a forged
  `userId`/`user_id` in the POST body is ignored (the caller's row was stamped, the
  named one untouched); unknown key → 400, bad action → 400, no cookie → 401;
  `fetch` patched to reject `/api/moments` → no toast, no card, no `role=alert`,
  no console error, no row, the unseen achievement left unseen
  (`e-fetch-rejected-390.png`); `is_member=true` → `asks: []`, no card, nav
  `aria-label` "Open Discord" (More sheet at 390, sidebar at 1280);
  `is_member=false` → card + "Join the Char Discord".
- **Suites:** `typecheck`, `lint`, `test:guards`, `test:moments` (56/56),
  `test:achievements` (29/29), `test:2fa` (47/47), `test:db-residue` clean, vitest for
  `src/components/moments` + `src/lib/moments` + `dialog-stack` (60) and
  `app-nav`/`app-shell`/`drawer`/`celebrations` (20) — all green after the fixes.
  `test:visual` scoped to the pages the nav/slot change touches
  (`npm run test:visual -- --grep chats --project=phone-sm --no-deps`, the gate's
  Linux x86_64 Chromium in Colima): 7 of 7 captures differ from their baselines by
  2–13 % — `rich chats`, `chats-drafts`, `chats-archived`, `chats-import`, `empty
  chats`, `empty chats-import`, `admin admin-user-chats`. Triage per
  `docs/testing/visual-triage.md`: every diff is whole-page drift that predates
  this branch — the baselines are from 2026-10-01 (`1ba340e66`) and the centre "+"
  tab-bar button, the `Page` shell spacing, the list toolbar and the nav bell
  landed 2026-10-04; the diff images show the old vs new toolbar/tab bar, no card
  and no sheet (captures land before the 1.5 s settle). Not caused here, not
  fixable here: re-baselining is container-only on x86 (`test:visual:update`).

**Failed and fixed (all three at the root, on `fix/moments-verify` — `9552fde6b` store/host/dialog-stack, `12863093f` nav sheets, `f416ee165` docs):**

1. **The card painted OVER the open mobile "More" sheet** (and the "+" sheet),
   covering its rows — the audit's own "overlays never cover" principle, and the
   `ponytail:` note in `routes.ts` come due. Root: the slot had no modal input, and
   the two nav sheets never registered with `dialog-stack` (their own `keydown`
   listener — a rule-17 violation). Fix: `subscribeModalOpen` in `dialog-stack.ts`
   (modal layers only; menus/popovers never count) → `setModalOpen` in the store
   (hold; a showing moment is shelved to the head of the queue and returns when the
   modal closes, with NO second `onShow`, so `shown_count` stays 1); the two sheets
   register through `useDialogChrome` (Escape via the stack, Tab trap, scroll lock,
   focus in/restore) and the nav's own listener is gone. Verified: More and "+"
   open → slot empty, `body.overflow: hidden`, focus inside the sheet; Escape →
   sheet closed, focus back on the tab button, card back, `shown_count` 1
   (`f1-*.png`). Tests: `moments-store.test.ts`, `dialog-stack.test.tsx`.
2. **The welcome came back in full after the first chat.** Tapping a character
   within the welcome's 12 s re-queued it, so the first calm page after the room
   showed "your fantasy starts here" for 12 s BEFORE "It begins" and the Discord
   card (the storyboard's sequence was wrong by a whole card). Root: `setPathname`
   shelved a showing toast on a focused route. Fix: a showing toast is dismissed
   (`"navigation"`) when the new route is focused — seen is seen; it still runs
   across calm pages. Verified: welcome → tap → overlay → `/chats` showed only the
   Discord card (+1.4 s). Trade-off accepted: a user who taps within a second never
   reads the credit note; it lives on `/settings/billing`.
3. **The welcome card's controls missed 44 px**: the ✕ was 32×32 and the links 20 px
   tall (the slot's rule is TOUCH_ZONE on every control). Fix: `touch-zone` +
   `leading-6` on the links (zone 116×44) and a spelled `before:` zone on the
   already-absolute ✕ (44×44). Measured through `getComputedStyle(el, "::before")`
   with the coarse rules forced on.

**Could not test / left open (owner column in "Leftover triage"):**

- The real device pass — safe-area inset, URL bar collapsed/expanded, the card vs
  the soft keyboard, Reduce Motion on the device: `docs/testing/device-checklist.md`
  iPhone §12 (added). Emulation reads the inset as `0px`.
- The Discord API 5xx path ("unknown = ask") only through `test:moments`' fake
  fetch: no bot token locally and no Discord-linked account in dev.
- `test:visual`: the scoped phone-sm run fails on pre-existing 2026-10-04 drift (above); a full run and a re-baseline need the x86 CI path. A flow spec that lands with `?welcome=1` or clears
  a `user_moment` row and waits on `/chats` is still unwritten.
- The chat room's `message-row.tsx` and `memory-drawer.tsx` BottomSheets still own
  no `dialog-stack` layer (rule 17 debt). Harmless for the slot — the room is a
  focused route — but the same class of bug as (1) if a moment ever showed there.
- The "No thanks" POST is fire-and-forget; a navigation in the same instant races
  the next page's `GET /api/moments` (Session 2's "client report" note). Not seen.
- The Create sheet's and More sheet's focus now lands on their first link on open
  (`useDialogChrome`); a screen-reader pass on a device would confirm it reads well.
- The storyboard account (`s4-story-1792096601@local.dev`, one chat with Roxana
  Farahani) stays in the dev database, alive, so `test:db-residue` is unaffected.
- Browse gotcha for the next verifier: a chain longer than ~25 s "times out" at the
  CLI but the daemon keeps executing its remaining steps — a `router.push` in a
  timed-out chain moved my page a minute later. Keep chains under ~8 steps with
  waits. `BottomSheet` accepts `ref` through `...popupProps` (what the nav uses).

---

## Session 5 — UX judgment pass: does any moment push a user away? — ✅

**Model:** Fable 5.1 · **Effort:** high · **Mode:** /design-review ·
**Skills:** `design-review`, `browse`, `web-design-guidelines`, `qa`

```text
/design-review

Read docs/roadmap/engineering/attention-moments-execution-sessions.md and
docs/roadmap/engineering/celebrations-execution-sessions.md (both boards are
✅), then docs/features/celebrations.md. You are Session 5. Flip your row to
🔄 now, ✅ when done. Sessions 3 and 4 of the two docs already proved the code
does what the spec says. Your question is different and nobody has asked it
yet: is the SPEC right? Walk the product as a stranger would and decide, for
every unsolicited moment — the signup welcome (confetti + 12 s card), the four
achievement toasts, the Discord ask card — whether it ever makes a user stop,
hesitate, lose their place, or leave. Then fix what fails that bar.

The code, all of it: src/components/celebrations/celebrate.ts (the confetti
presets and the two durations), src/components/moments/ (moments-store.ts =
the slot, moments-host.tsx = the card, moments.tsx = the welcome trigger and
the one GET /api/moments per pathname, discord-ask.tsx), src/lib/moments/
(routes.ts = the focused-route hold list, store.ts = pendingMoments, the ask
predicate; keys.ts = ASK_RESHOW_DAYS / ASK_MAX_SHOWS), src/lib/achievements/
(keys.ts = the four achievements and their copy; unlock.ts), the welcome
credit note in src/components/celebrations/welcome-credit.ts, and the consent
gate src/components/consent-gate.tsx. Read every file before you open a
browser; write down the intrusiveness risks you see in the code FIRST, then
go find out whether each one is real on screen.

Decided, do not re-litigate: one slot, the priority order welcome >
achievement > ask, the hold rules, the Discord ask is a card and never a
modal, canvas-confetti behind the one celebrate() door, the server-owned
user_moment row. Everything ELSE — durations, counts, copy, icons, which
page a moment lands on, how long after the trigger, the 600 ms gap, the
1.5 s ask settle, the 7-day / twice re-show, the welcome's links, the credit
note — is a product knob and in scope.

THE BAR (the stranger test). A moment passes only if ALL hold:
 a. It never covers the thing the user is about to tap, the composer, a
    form field, a dialog's actions, or the mobile tab bar; it never shifts
    layout (measure CLS: nothing under it moves when it mounts or leaves).
 b. The user can keep doing what they were doing with zero taps: scroll,
    type, tap through to content beside it. One tap anywhere on it dismisses
    it; the confetti canvas never eats a tap (pointer-events: none, and gone
    from the DOM or idle once the animation ends).
 c. It is gone before it is annoying: on first sight it reads in under 3 s
    (title ≤ 6 words, body ≤ 14 words, no second idea), and the timer feels
    like the card knows you read it. 12 s for the welcome is a claim — time
    how long a first-time user actually needs to read it and decide, and
    change WELCOME_TOAST_MS if the number lies either way.
 d. It arrives when the user has a free second, not mid-intent. The
    achievement toast lands on the NEXT navigation after the unlock — judge
    whether "It begins" arriving on /chats after leaving the room still
    feels connected to sending the message, or like a stray notification.
    Judge the Discord ask after ONE message: is that post-value, or is it
    the first thing a user sees after their first real success? If 1.5 s
    settle is too fast or too slow on a phone, say so with a number.
 e. It never shows twice, never shows to the wrong person, never promises
    money (the credit note states a fact, no amount it has not been given),
    and "No thanks" means never.
 f. Motion is proportionate: the welcome's two cannons + stream and the
    achievement burst on a 360 px phone — do they obscure the card or the
    page, and does the paper finish before the user wants to move? Reduced
    motion: no paper, no slide, card still there.
 g. It is honest in the dark theme at 360 px: contrast of body text and the
    ghost action ≥ 4.5:1 measured, radius/shadow/weight consistent with the
    rest of the app's cards, emoji icons render on Linux Chromium the same
    size as the title (not a tofu box), no AI-slop phrasing ("Unlock your
    journey"), no exclamation marks doing the work of a design.
 h. A screen reader hears each moment once (role=status text lands in the
    DOM, is not re-announced on every state tick) and Tab lands on the
    card's controls in reading order only when the card is up.

THE WALK. Boot your own dev server (port 3030+, own NEXT_DIST_DIR, same fake
inference + fake image env Session 4 used — see its leftovers; never touch a
running next dev). Use /browse, one chain per check, ≤ 8 steps per chain, at
360×800, 390×844, 430×932 and 1280×900; force the pointer-coarse styles on
before judging any phone screenshot (browse never renders them by itself —
memory "Touch styles preview"). Hover the h1 first in a chain that times a
toast (the mouse parks on the last click and pauses a linked card). Probe the
slot with [role=status].z-consent, never a bare role=status (the chat room
has its own). Three personas, each a REAL account:

 1. Brand-new (signup → onboarding → ?welcome=1 landing → first character
    → first chat → one message → leave → next page → first image in the
    studio → publish). Record for every moment: the page, the seconds after
    the trigger, the seconds on screen, what it sat over, and what ONE tap
    the user most likely wanted at that instant. Screenshot each scene; put
    the paths in your leftovers.
 2. Returning after a week with an achievement unseen and the Discord row
    aged past ASK_RESHOW_DAYS (set last_shown_at by SQL): the consent gate,
    then what — in which order, with what gap, over which page.
 3. A user who says "No thanks" and a user who ignores the card twice
    (navigate away, age the row, navigate again): confirm silence forever
    in both cases, by the row AND the screen.

Also: open every sheet, menu, dialog and the mobile "+"/"More" with a card
pending and judge where it returns and whether returning at all is right;
land ?welcome=1 directly on /chats and on a character overlay; resize
1280 → 390 with the card up; throttle the network (CDP: Slow 3G) so the
welcome credit note resolves late and see what the card does meanwhile.

FIX at the root (the store, the host, the predicate, a constant in ONE
place), never per caller. A product knob you change is a one-line pin in its
test (celebrate.test.ts / moments-store.test.ts / keys.test.ts) and one line
in docs/features/celebrations.md. Copy changes go in the one file that owns
them. Do not add a new library, a new setting, or an opt-out UI. Apply a
judgment change yourself only when it is a single constant or a line of copy
AND the bar above says plainly why; anything bigger (moving the achievement
delivery to the same page, dropping an achievement, changing the welcome's
links) goes in a "Decisions for the owner" table with the current value, the
recommended value, and the one observation that justifies it — the owner
decides those. Then: npm run typecheck, lint, test:guards, test:moments,
test:achievements, vitest for src/components/moments src/components/
celebrations src/lib/moments src/lib/achievements, and a scoped test:visual
if you touched geometry (triage per docs/testing/visual-triage.md). Commit via
git-committer on branch fix/moments-ux, merge into main, push main (gh account
navid-kalaei), flip the board, write "Session 5 leftovers" with the
screenshot paths, the decisions table, and what you could not test (real
device: safe-area, soft keyboard, Reduce Motion; the live Discord guild).

Report as a ranked table — severity (leaves / hesitates / notices / fine),
moment, persona + viewport, what you saw, what you changed or recommend — and
end with one honest sentence per moment: would you ship it to a stranger
today, and if not, what is the one thing in the way. No "perfect".
```

### Session 5 leftovers

Ran 2026-10-15 on Fable 5.1, branch `fix/moments-ux` (merged to `main`), own server
`:3036` (`NEXT_DIST_DIR=.next-s5m`, fake inference + fake images), gstack browse at
360×800 / 390×844 / 430×932 / 1280×900 with the `pointer: coarse` rules forced on,
plus the repo's Playwright for what browse cannot emulate (touch, reduced motion,
per-request delays). Three real accounts: `s5-new-1792100610@local.dev`
(`@s5stranger_longname1`, the brand-new persona, then aged by SQL into persona 2
and 3), `s5-desk-…@local.dev` (`@s5desk`, the desktop signup). Both stay in the dev
DB, alive. Screenshots (this machine, git-ignored):
`.gstack/design-reports/screenshots/moments-s5/` — `p1-*` persona 1 at 390
(onboarding, landing at 0 s / 1 s / card, under-the-welcome, overlay, room, Back
→ character page with paper and no card, Discover "It begins" then the ask, More
and Create sheets with the ask pending, studio session and Back → "Picture
this"), `p1-24/25` the welcome at 360 and 430, `p2-*` the returning user (consent
gate WITH paper over it, then toast, then ask), `p3-*` the ask at 360 / 430 /
1280, `p4-01` the desktop landing, `pw-*` the Playwright scenes (touch tap,
reduced motion, slow credit read, resize, overlay welcome, and the `pw-G`/`pw-H`
after-fix proofs). The code-first risk list the walk started from:
`.gstack/design-reports/moments-s5-code-risks.md`.

**The ranked walk (severity · moment · persona/viewport · what I saw · what changed).**

1. **leaves · achievement burst · returning user, 390.** Consent cookie gone, one
   unseen achievement: `GET /api/moments` resolved while the 18+ gate was open and
   `celebrate("achievement")` fired at +0.9 s — confetti over the suicide-helpline
   paragraph (`p2-01-consent-390.png`); the toast only after Accept. **Fixed at the
   root:** the burst (and the seen stamp) fire from the toast's `onShow`, so every
   hold holds the paper too. After: no canvas under the gate, toast + paper 45 ms
   apart after Accept (`pw-G-*`).
2. **leaves · welcome · brand-new on a phone (Playwright `hasTouch`), 390.** A tap
   on the card body did nothing, AND the compat `mouseenter` paused the 12 s timer
   with no `mouseleave` ever coming: still up at 15 s (`pw-A-touch-tap-15s-390.png`).
   **Fixed:** a tap anywhere on the card dismisses it; the pause now needs pointer
   MOVEMENT over the card (`onMouseMove` with non-zero `movementX/Y`). After: the tap
   dismisses (`A2_touchTapDismisses: true`).
3. **hesitates · "It begins" · brand-new, 390.** The room's Back (`router.back()`)
   lands on the `/c/…` character page (a full load). The fetch resolved there:
   paper over the character sheet, no message (`p1-13-after-back-now-390.png`),
   `seen_at` already stamped, the toast held in memory — a reload on that page
   would have lost it forever; it showed on Discover one tap later, 15 s after the
   message. **Fixed by 1:** nothing on the focused page, `seen_at` stays null
   through a reload, then toast + paper together on the next calm page
   (`pw-H-discover-paper-with-toast-390.png`, 33 ms apart).
4. **hesitates · welcome · desktop signup, 1280×900.** The "Confirm handle" button
   (x 441–839, y 708–752) sits inside the card's rect (x 448–832, y 692–876). The
   card appears under the parked pointer, `:hover` is true, the timer never arms:
   still up after 16 s, and the first mouse move re-armed a FULL 12 s. **Fixed by
   2:** `hoveredAtShow: true` and gone at 12.6 s (`F_parkedMouse`).
5. **hesitates · welcome · `?welcome=1` landing on a character overlay, 390.**
   Paper on the overlay, the card on `/chats` 6 s later. **Fixed by 1** (the
   welcome's burst is in its `onShow` too): nothing on the overlay, card + paper
   together on the next calm page (`E2_overlayWelcome`). A slow credit read (2 s)
   now lands paper and card together at 2.5 s instead of paper first (`C2`).
6. **notices · achievement behind the ask · any calm page where the GET takes
   > 1.5 s.** The requester loop ran before the toast loop and `showMoment`
   evaluates at once, so on a settled page the ask took the slot and the toast
   (3.2 s timer) parked behind it, timerless, until the user answered. Seen under a
   delayed grants read (`pw-C-grants5s…`). **Fixed:** toasts are queued before the
   asks in the one mount.
7. **hesitates · Discord ask · brand-new, 390 (and 360/430).** After the first
   message the first calm page shows "It begins" at +0.5 s, empties at +3.7 s, the
   ask at +4.3 s — the second unsolicited card in five seconds, with no timer, over
   the first Discover card's name and chat pill (`p1-15-discover-ask-390.png`).
   Copy cut to 14 words (bar c). The timing and the gate are the owner's — table.
8. **hesitates · welcome · brand-new, 360/390/430.** For 12 s the card (184 px;
   208 px at 360 with a 20-char handle, title on three lines) covers the first
   Discover card's name row and chat pill — the thing the user is about to tap
   (`p1-05`, `p1-06-under-welcome-390.png`, `p1-24-welcome-360.png`). The image
   half stays tappable. At 360 the paper also covers the card's own text for the
   first ~2 s. Not changed — table.
9. **fine, measured.** Reduced motion: no canvas, `animation-name: none`, gone at
   12 s. Resize 1280→390 with the card up: re-docks above the tab bar (bottom gap
   80 px). More and Create sheets shelve the ask and return it unchanged
   (`shown_count` stays 1); the account menu (non-modal) leaves it up. Contrast on
   `bg-card`: body 6.83:1, credit note and links 4.92:1, ghost "No thanks" 14.87:1;
   radius 16 px, border, `shadow-2xl`; Join 114×44, No thanks 99×44, ✕ zone 44,
   link zone 44 (coarse). CLS 0 on mount and leave at every viewport. `role=status`
   text lands once per moment (the card is keyed by `moment.key`); Tab walks the
   page first, then Join → No thanks. Persona 3: twice ignored across two aged
   rows → `shown_count` 2, `asks: []`, nothing on screen; "No thanks" →
   `dismissed_at`, aged again → `asks: []`, nothing. Studio Back → `/studio`:
   "Picture this" + paper at +0.24 s, gone at +3.4 s, beside the image rail
   (`p1-23-studio-back-1s-390.png`). Emoji icons: the visual gate's Linux image
   ships Noto Color Emoji (checked with `fc-list`).

**Timing the 12 s claim (bar c).** With the credit note the welcome is 33 words
(title 7 + handle, body 9, note 14, one link) — 8–9 s to read at 250 wpm plus
one link decision; 12 s holds. Without the note it is 19 words (~5 s) and 12 s is
long. `WELCOME_TOAST_MS` stays 12 000; see the body-line decision below. Warm
numbers at 390: card + paper at +0.75 s after landing, gone at +12.7 s;
achievement toast 3.2 s for 8–10 words reads in ~2.5 s; the 600 ms gap after a
toast reads as a swap (perceptible, short) — kept.

**Decisions for the owner** (not changed here — each is more than a constant or
a line, or is copy the owner wrote on 2026-10-15):

| Knob | Current | Recommended | The one observation |
|---|---|---|---|
| Welcome body "Be whoever you want. Talk to whoever you want." | present | drop it (the title already says it) | the card is four ideas / 33 words and 184–208 px tall; at 360 it hides the first Discover card's name and chat pill for 12 s (`p1-24-welcome-360.png`) |
| `WELCOME_TOAST_MS` | 12 000 | keep; 9 000 if the body line goes | 33 words ≈ 8–9 s to read + a link decision; 19 words ≈ 5 s |
| Welcome paper on a phone (`WELCOME_PER_CANNON` 90 ×2 + 0.9 s stream) | not scaled by device | 60 per cannon + 600 ms stream below `sm`, or accept | at 360 the paper covers the card's own text for the first ~2 s (`p1-24`) |
| Discord ask value gate | 1 message sent | 1 message AND not on the same calm page as an achievement toast (hold the ask until the next pathname after a toast), or ≥ 3 messages | it is the second unsolicited card within 5 s of the first success, timerless, over the first Discover card (`p1-15`) |
| Ask auto-dismiss | none (navigation or an answer) | 20 s, counted as unanswered (re-show policy unchanged) | on Discover it squats over the first card until a navigation |
| In-page unlocks (`first_message` in the room, `first_publish` on the editor — `router.refresh()`, no pathname change; `first_character` on the cast page) | next navigation | re-run the moments GET after the action succeeds, so the toast lands where the thing happened | "It begins" via Back shows two pages and ~15 s later; the publish toast rides whatever navigation comes next (code-derived — not driven) |
| `MOMENT_GAP_MS` 600 / `ASK_SETTLE_MS` 1500 / `ACHIEVEMENT_TOAST_MS` 3200 | | keep | the settle never matters after a toast (the gap decides); 3.2 s fits 8–10 words |

**Changed in code, all at the root.** `moments.tsx`: both bursts fire from
`onShow`; each achievement toast stamps its own key seen from `onShow`; toasts
queued before asks. `moments-host.tsx`: tap-anywhere on linked toasts and on
asks (reason `"tap"`), hover pause only on pointer movement. `discord-ask.tsx`:
body copy to 14 words, `"tap"` tracked as a dismissal method. Tests:
`moments-host.test.tsx` (+4). Docs: `docs/features/celebrations.md`,
`docs/features/discord-growth.md`, the decisions bullet above.

**Verified:** `typecheck`, `lint`, `test:guards` (106), `test:moments` (56/56),
`test:achievements` (29/29), vitest for `src/components/moments` +
`src/components/celebrations` + `src/lib/moments` + `src/lib/achievements` (59).
`test:visual` not run: no geometry class changed (the ask body is one line
shorter at ≤ 390), no baseline captures a moment, and the arm64/x86 baseline
problem stands (Session 4).

**Could not test.** The real device (safe-area inset, the soft keyboard vs the
card, Reduce Motion on an iPhone/A52 — device checklist §12); the live Discord
guild; `first_character` and `first_publish` in a browser (judged from the
code paths — both unlock on a page the user stays on); emoji on an end-user
Linux without Noto Color Emoji; the confetti chunk under a production build;
whether a 0-movement synthetic `mousemove` from every browser carries
`movementX === 0` (Chromium does; Firefox/Safari were not driven — the worst
case is the old behaviour, a paused card until the pointer moves).

**Browse gotchas for the next verifier.** The handle input has no `aria-label`
(`#handle`); the room's and the studio's "Back" is `button[aria-label=Back]`
(`router.back()`), a JS `.click()` is reliable where Playwright's click times out;
the Create sheet is `nav button[aria-label=Create]`; `date +%s%3N` is not macOS —
mint epoch-ms with `node -e`; Network throttling and touch are not on the browse
CDP allowlist — the repo's Playwright with `hasTouch`, `reducedMotion` and
`context.route` delays covers them; a chain's `click` on a Next `<Link>` can read
"navigated" while the RSC fetch is still pending, so poll `location.pathname`
before judging a navigation-dismiss.

---

## Leftover triage

Filled after Session 4 (2026-10-15). Everything else in Sessions 1–3 is ✅ fixed or
accepted-by-design and annotated in place.

| Open item | Owner | Where |
|---|---|---|
| Staging rollout: bot on the real guild, `DISCORD_BOT_TOKEN` in `.env.staging.enc` | operator | Session 3 leftovers |
| Real iPhone pass: inset, URL bar, keyboard vs card, Reduce Motion | owner (device) | `docs/testing/device-checklist.md` §12 |
| Visual flow spec for the welcome card and the Discord card (CI capture) | next visual session | Session 1/4 leftovers |
| `message-row.tsx` / `memory-drawer.tsx` sheets without a `dialog-stack` layer (rule 17) | next chat-room session | Session 4 leftovers |
| `discord_modal_shown` `trigger` prop (first_visit / re_ask) if analytics wants it | nobody until asked | Session 2 leftovers |
| Session 1's one unexplained empty-slot run | watch on device | Session 1 leftovers |
| Session 5's decisions table (welcome body line, phone paper density, ask gate/timer, in-page unlock delivery) | owner | Session 5 leftovers |
| Session 5: `first_character` / `first_publish` driven in a browser; movement-pause on Firefox/Safari | next verifier | Session 5 leftovers |

Open owner decision, recorded here so no session re-opens it: unanswered asks
re-show at most once after 7 days (`ASK_MAX_SHOWS` = 2). If the owner prefers
"never re-show", Session 2 sets `ASK_MAX_SHOWS` = 1 — one constant.
