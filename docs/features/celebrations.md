# Celebrations — confetti + the attention slot

*Current truth as of 2026-10-15 (Session 1 of
`docs/roadmap/engineering/attention-moments-execution-sessions.md`, on top of
`celebrations-execution-sessions.md`).*

A celebration is a burst of paper on one fixed canvas plus a **moment** in the
attention slot that goes away by itself. The first use is the signup welcome;
achievements build on the same two calls; the Discord ask is a moment too.

## The pieces

- **`src/components/celebrations/celebrate.ts`** — `celebrate(name)` and `resetCelebrations()`. **The ONE
  door to `canvas-confetti`**: no other file in `src/` imports the library
  (`celebrate.test.ts` fails if one does), so the look, the particle budget and
  the reduced-motion posture are one table. The library is dynamic-imported on
  first use (never in the main bundle) and draws on ONE canvas appended to
  `<body>`: `fixed inset-0`, `pointer-events-none`, `aria-hidden`, and
  `z-consent` from the stacking ladder in `globals.css` — above `z-dialog`,
  because the paper must paint over every dialog.
- **`src/components/moments/`** — the attention slot (next section): the store,
  the host, the Discord ask and `<Moments>`, the ONE mount.

## The attention slot

Everything that takes the user's attention without being asked — the signup
welcome, an achievement toast, the Discord ask, anything later (a 2FA nudge, a
rate-the-app) — is a **moment**, queued through `showMoment()` and rendered by
ONE host. Two moments can never be on screen together because there is only
one slot; the guarantee is structural, not a per-caller guard. Before this
(audit 2026-10-15 in the attention-moments sessions doc) the welcome card, the
achievement toasts and a Discord modal each decided alone and stacked.

- **`moments-store.ts`** — the slot. A module-level store read with
  `useSyncExternalStore` (not component state: a StrictMode remount or a shell
  swap must never lose a queued welcome). A moment is
  `{ key, kind: "toast" | "ask", priority: "welcome" | "achievement" | "ask",
  title, body?, icon?, note?, links?, actions?, ms?, onShow?, onDismiss? }`.
  Any moment with `ms` auto-dismisses with reason `"timer"`. A **toast**
  always carries one; an **ask** carries `actions` (`primary` + `secondary`,
  each `{ label, href?, onSelect? }`) and `ASK_TOAST_MS` = 20 000 (decision 4,
  2026-10-15 — a timerless card over content read as something stuck): it
  leaves by itself, on answer, or when the pathname changes, and the timer
  counts as UNANSWERED exactly like walking away. `showMoment` ignores
  a `key` that is already queued or showing. `dismissMoment(reason)` with
  `"timer" | "tap" | "close" | "action" | "navigation"`; `onShow` fires when
  the moment actually SHOWS, never when it is queued.
- **Order:** by priority (`welcome` > `achievement` > `ask`), then first in,
  first out. Exactly one `current`; the next one arms `MOMENT_GAP_MS` = 600 ms
  after the previous one leaves, so two never read as one.
- **Hold rules (hold, never drop — a held moment shows on the next calm page):**
  nothing shows while the consent gate is open (`ConsentGate` calls
  `holdForConsent()` while it shows; the destructor releases it on accept, and
  `data-consent-open` sits on `<html>` meanwhile); nothing shows on a
  **focused route** — `isFocusedRoute(pathname)` in `src/lib/moments/routes.ts`:
  the chat room (`isChatRoom`), a studio session (`isStudioSession`, not the
  `/studio` index), the private image viewer (`isMyImagePage`), a character
  page or overlay (`isCharacterPage`), `/settings/account` (its delete-account
  dialog) and `/settings/billing` (its in-sheet checkout), each pinned by
  `routes.test.ts`; an **ask** additionally holds while a text field
  (input / textarea / contenteditable) has focus — the soft keyboard is up —
  and for `ASK_SETTLE_MS` = 1500 ms after a calm pathname is reached; and an
  **ask holds until the NEXT pathname once a toast has shown on the current
  one** (`toastShownHere`, set when a toast takes the slot, reset in `setPathname`
  — and set again there when a toast is still on screen, since it is now
  showing on the new pathname too: tapping a tab during "It begins" let the
  ask follow it 0.6 s later, Session 8 — decision 3, 2026-10-15: after the first message the user
  got "It begins" and the Discord card inside five seconds, over the Discover
  card they were about to tap; a toast shelved by a modal and returning does
  not set it twice). Toasts ignore the three ask rules. Nothing shows while a **modal layer** is open
  (`subscribeModalOpen` in `lib/hooks/dialog-stack` → `setModalOpen`: a sheet
  or a confirm box; a menu/popover is non-modal and never counts) — a moment
  already showing is shelved back to the head of the queue and returns in full
  when the modal closes, with no second `onShow`. The mobile "+" and "More"
  sheets register as modal layers (`useDialogChrome` in `app-nav.tsx`) so the
  card never paints over them. The inputs come from ONE hook in the host
  (`useMomentHolds`: the pathname, `focusin`/`focusout`, the modal
  subscription), never from callers.
- **Navigation vs the current moment:** a showing ask is dismissed with reason
  `"navigation"` (walking away is its answer). A showing toast keeps running
  across calm pages (the welcome's links are navigations) and is dismissed, also
  with `"navigation"`, when the new page is focused: it was seen and the user
  acted (re-showing the welcome in full after the first chat read as a bug —
  Session 4).
- **`moments-host.tsx`** — `<MomentsHost>`: renders `current` and nothing else.
  A `role="status"` live region (stays mounted so each moment is announced),
  `ph-no-capture` (a moment can carry the `@handle`), `z-consent` like the
  paper (at `z-dialog` a dialog portaled after it hid the message under its
  backdrop), docked above the mobile tab bar through `--tab-bar-clearance`
  (which carries `env(safe-area-inset-bottom)`), slide-in dropped under
  `prefers-reduced-motion`. **A tap anywhere on any moment puts it away**
  (Session 5): a plain toast is one button; a toast with `links` is a card
  whose body tap, ✕ (the keyboard path) and links all dismiss it, and whose
  timer pauses while focused or while the pointer MOVES over it — never on a
  bare `mouseenter`, because the welcome appears under the pointer parked on
  "Confirm handle" and a phone tap fires a compat `mouseenter` with no
  `mouseleave`; both froze it. An ask's body tap dismisses it with reason
  `"tap"` (unanswered, like walking away), and its timer pauses under the
  same hover/focus rule as the linked toast — it has buttons.
  An ask is a card with its two actions as a real anchor/button pair, 44 px
  tall, on one row when they fit and wrapped otherwise — no backdrop, no
  scroll lock, no focus trap, no Escape (it is not a dialog and never
  registers with `dialog-stack`), no ✕ (the secondary action is the close).
- **`moments.tsx`** — `<Moments handle variant>`: the ONE mount. `AppShell`
  (`src/components/app-shell.tsx`) renders it once, so every shell mount —
  full and rail, signed-in and guest — has the slot. It owns two triggers:
  the welcome, and ONE `GET /api/moments` per pathname that returns the
  achievement rows AND the server-decided asks (below). Unseen achievements
  are queued as toasts (BEFORE the asks — `showMoment` evaluates at once and
  priority only orders the queue, so an ask queued first on a settled page
  would take the slot and park the toast behind it for 20 s) and each is
  celebrated and stamped seen when it SHOWS; each pending ask is queued through
  `ASK_REQUESTERS` (a map keyed by `MomentKey` — `discord_ask` →
  `requestDiscordAsk()`, `discord-ask.tsx`, see
  `docs/features/discord-growth.md` §2.4) on a FULL shell only. Do not mount
  it anywhere else (`app-shell-mounts.test.ts`).
- **Tests:** `moments-store.test.ts` (ordering, one at a time, the gap, every
  hold rule, navigation, the pinned constants), `moments-host.test.tsx`,
  `discord-ask.test.tsx` (the card stamps "shown" only when it shows),
  `routes.test.ts`, `lib/moments/keys.test.ts`.

### Server-owned moments (Session 2, 2026-10-15)

WHEN an ask may show is the server's decision, kept on the user — never a
per-device flag (the old `localStorage` Discord funnel re-asked forever and
was deleted). The client renders and holds; it never computes eligibility.

- **Keys:** `src/lib/moments/keys.ts` — `MOMENT_KEYS = ["discord_ask"]`, the
  policy constants `ASK_RESHOW_DAYS` = 7 and `ASK_MAX_SHOWS` = 2, and the
  wire shapes (`MomentsResponseSchema`, `MomentActionBodySchema`) — ONE
  declaration each; `keys.test.ts` pins the constants and fails when a key
  literal is spelled anywhere else under `src/` except inside a
  `stampMoment(…)` call (the server's value gate and the client's requester
  are maps keyed by the union, so a new key without them is a compile error).
- **Table:** `user_moment(user_id, key, shown_count default 0,
  first_shown_at, last_shown_at, dismissed_at, clicked_at,
  member_checked_at, is_member)`, PK `(user_id, key)`, epoch-ms bigints —
  migrations `0104` + `0105` (the two cache columns, Session 3). Absent row =
  never shown; a row with `shown_count` 0 and a `member_checked_at` stamp is
  the membership cache alone. `is_member` NULL under a stamp = unknown. No FK onto the Better-Auth `user` table (house convention); purged
  by `retireDeletedUser` (`lib/auth/account-cleanup.ts`, best-effort beside
  the achievements purge); wiped by the one list in
  `scripts/lib/test-cleanup.mjs`. **No backfill:** an existing user with
  history simply meets the predicate on their next navigation.
- **The ONE predicate:** `pendingMoments(userId, { now?, isAlreadyMember? })`
  in `src/lib/moments/store.ts`. Per key: the row policy (no `dismissed_at`,
  no `clicked_at`, `shown_count < ASK_MAX_SHOWS`, `last_shown_at` null or
  older than `ASK_RESHOW_DAYS`) → the key's VALUE gate (`discord_ask`: the
  user has sent at least one chat message — `EXISTS` over their own `chat`
  rows into `chat_message … role = 'user'`, index scans on `chat_user_idx` +
  `chat_message_chat_idx` at 200k rows; an opener-only chat does not count)
  → the key's ALREADY-IN check (Session 3), asked LAST and only when the ask
  would otherwise be pending: `discord_ask` is not pending when the user signed
  in with Discord AND the bot sees them in the guild
  (`lib/discord/guild-membership.ts`; `docs/features/discord-growth.md` §2.4
  "Members are never asked"). The answer — true / false / unknown — is cached
  on the row and re-read at most once per `MEMBER_RECHECK_DAYS` = 7; only
  `true` suppresses, unknown means ask; an email-only user or a blank
  `DISCORD_BOT_TOKEN` never calls Discord. `isAlreadyMember(key)` in the
  options replaces the whole step (tests). `isCachedMember(userId, key)` is
  the shell's live-call-free read for the nav's "Open Discord" label. `discord_ask` is off when
  `NEXT_PUBLIC_DISCORD_INVITE_URL` is blank. `now` is injectable (the suite
  moves the clock, it never sleeps).
- **Policy, in words:** it fires after value, never after a page; walking away
  unanswered — by navigation, a tap on the card, or the 20 s timer; the client
  stamps nothing beyond "shown" for any of them — lets it show again after
  7 days, at most twice in total; "No
  thanks" or a Join click ends it for that account forever (the first answer
  sticks — `coalesce` on the stamp). Any click on the invite from ANY
  signed-in Discord surface (nav icon, footer, nudge, showcase) stamps
  `clicked` too, because it answers the ask.
- **API:** `GET /api/moments` (`withUser`) → `{ achievements, asks: [{ key }] }`
  — ONE request per navigation; it replaced the shell's `/api/achievements`
  poll (`/api/achievements` + `/seen` stay for the `/achievements` page and the
  seen stamp). `POST /api/moments/[key]` (`withUser`, key validated against
  `MOMENT_KEYS` → 400, body `{ action: "shown" | "dismissed" | "clicked" }`)
  stamps the caller's OWN row — identity only from the session. Paths live in
  `lib/api-urls.ts` (`MOMENTS_API`, `momentActionApi`). The client's one door
  is `stampMoment(key, action)` (`lib/moments/stamp.ts`): fire-and-forget,
  never awaited, a no-op for guests.
- **Tests:** `npm run test:moments` (`scripts/moments-tests.ts`, in the CI DB
  list): the predicate over an injected clock (before/after a message, 7-day
  reshow, 2 shows then never, dismissed/clicked end it, the seam asked last;
  the membership step over a fake Discord API — member/non-member/unknown,
  the 7-day cache, no call for an email-only user, B's Discord id never read
  for A, blank token = off),
  B never reads or stamps A's row, the deletion purge, and the HTTP half on
  its own server (401, 400 on an unknown key/action/JSON, a second user's
  GET/POST touch only their own row, a forged `userId` in the body ignored).

## Presets

| Preset | Shape | Numbers (from `sm`, 640px) | Below `sm` (phone tier) |
|---|---|---|---|
| `welcome` | two corner cannons + a rising stream | `WELCOME_PER_CANNON` = 90 per cannon (angles 60/120, origins x 0/1 y 0.95, spread 70, startVelocity 55, gravity 0.9, ticks 260); stream for `WELCOME_STREAM_MS` = 900 ms at 4 per animation frame from a random x on the bottom edge | `WELCOME_PER_CANNON_PHONE` = 60 per cannon, stream for `WELCOME_STREAM_MS_PHONE` = 600 ms (same shape, two thirds of the density) |
| `achievement` | one burst | `ACHIEVEMENT_COUNT` = 55 at (0.5, 0.92), spread 80, startVelocity 35, ticks 180 | same |
| `streak` | stars + circles | `STREAK_COUNT` = 45 at (0.5, 0.6), spread 40 | same |

Counts scale by viewport tier (the demo's visual density, not its raw count),
never by capability sniffing: the tier is `PHONE_TIER_QUERY` =
`(max-width: 639px)`, Tailwind's default `sm` read through `matchMedia` at fire
time — never the UA or a touch probe (decision 2, 2026-10-15: on a 360px
viewport the desktop storm lay over the card's own text for two seconds).
Toast durations: `WELCOME_TOAST_MS` = 9000 (it carries links;
12 000 until decision 1 dropped the body line, 2026-10-15), `ACHIEVEMENT_TOAST_MS` = 3200. Colours are read from the theme tokens
(`--primary`, `--favorite`, `--remix`, `--success`, `--warning`) at fire time,
plus white. All of these are pinned by `celebrate.test.ts`; changing one is a
product decision.

**The paper falls WITH its card, never before it:** both the welcome and the
achievement burst are fired from the moment's `onShow`, so a hold (the consent
gate, a focused route, a modal, a slow credit read) holds the paper too. Session
5 saw confetti over the 18+ consent dialog and over a character sheet with no
message in sight when the burst rode the fetch instead.

**Reduced motion:** `celebrate()` returns before even downloading the library
when `prefers-reduced-motion: reduce` matches (and passes
`disableForReducedMotion: true` as a second line). The toast still shows, with
no transition.

## Firing one from anywhere (client code)

```ts
import { celebrate, ACHIEVEMENT_TOAST_MS } from "@/components/celebrations/celebrate";
import { showMoment } from "@/components/moments/moments-store";

celebrate("achievement");
showMoment({ key: "achievement:first_message", kind: "toast", priority: "achievement", title: "First message sent", body: "Achievement unlocked", icon: "🏆", ms: ACHIEVEMENT_TOAST_MS });
```

Both are fire-and-forget; never await or block a page on them — the slot
decides when (and whether yet) the moment shows. A new preset is
a new member of the `CelebrationName` union plus its `case` in `celebrate.ts`
(the switch ends in `assertNever`, so a missing case is a compile error) and a
pinned constant in the test.

## The signup welcome

When onboarding finishes, the landing page throws `welcome` and shows, exactly
once: "Your fantasy starts here, @handle" with two links — **Discover
characters** (`/`) and **Create your own** (`IDEA_NEW_PATH`) — and, only when
it is true, the credit note (muted, so blue stays the colour of the links) "Free credit on the house to get you started. Use
it by <date>." No body line (decision 1, 2026-10-15: "Be whoever you want.
Talk to whoever you want." said what the title says, and the card docks over
the first Discover card's name and chat pill).

- **Trigger is a query param, not a DB column.** Onboarding completes in exactly
  one request by construction (see `src/lib/auth/welcome-email.ts`), so the
  onboarding page appends `?welcome=1` (`WELCOME_PARAM`, `lib/auth/auth-paths.ts`)
  to the FINAL form's `next`: the handle form, or the demographics form when the
  handle already exists. The decision is the pure `onboardingStepNext()`
  (`lib/auth/onboarding-next.ts`, unit-tested): an intermediate hop never
  carries it, and an admin headed to 2FA enrollment is never celebrated.
- `<Moments>` reads the param on mount, strips it with
  `history.replaceState` (not `router.replace` — no re-render, no refetch), and
  fires only if the shell has a session `handle`. A reload, a back-navigation or
  a shared link never fires again; a guest with `?welcome=1` gets the param
  stripped and nothing else. A signed-in user who types `?welcome=1` by hand
  gets one harmless celebration — there is nothing to protect.
- **The welcome goes first, by priority.** A brand-new user's first page used
  to be exactly when the Discord modal's first-visit ask fired over it. Now
  both are moments: the welcome has the top priority and the Discord ask the
  lowest, so the slot shows the welcome, then (after the gap and the ask's
  settle time, and only once the funnel says it is due) the ask. No
  per-caller "is the welcome landing" check exists any more.
- **No link to the page you are on.** A welcome link whose `href` equals the
  landing pathname is dropped (Discover is the default landing, so "Discover
  characters" is usually absent); if none remain there is no links row.
- **The credit note states a fact, never a promise.** The signup grant
  (`lib/billing/promo/signup-grant.ts`) is minted on the server only once the
  user is email-verified AND onboarded AND the campaign is active with budget
  left — so at the welcome it may not exist yet. `welcome-credit.ts` reads
  `GET /api/promo/grants` (≤ 3 s) and adds the note only when a live
  `signup_grant` is there, with the grant's REAL expiry as a date ("Use it by
  Oct 29" — a day count read as "you can only use Char for 14 days"). No
  grant, a failed or slow read → the welcome shows without the note. The
  celebration code never writes money: it only reads.

## Achievements (Session 2, 2026-10-14)

An achievement is a thing a user did once on Char, stored the moment it
happened, celebrated with the `achievement` burst + a toast on their next
page, and listed on `/achievements` (`ACHIEVEMENTS_PATH`, linked from the
sidebar's account cluster and the mobile More sheet).

### The keys — ONE closed set

`src/lib/achievements/keys.ts` is the single source (fragility rule 5):
`ACHIEVEMENT_KEYS`, the `AchievementKey` union, the zod `AchievementKeySchema`
the API body uses, and `ACHIEVEMENTS[key] = { title, body, icon }` — the copy
the toast AND the page show. `keys.test.ts` fails when a key literal is spelled
anywhere else under `src/` except as the typed second argument of an
`unlockAchievement(userId, "…")` call, and when a key has zero or two call
sites. There is deliberately no DB `CHECK` mirroring the list: a new
achievement is an edit to `keys.ts` plus one call site, never a migration.

| Key | Unlocked by | Call site (after the write commits) |
|---|---|---|
| `first_message` | the user's first chat message | `lib/chat/prepare-chat-turn.ts`, after `appendMessage(role: "user")` (not a dry run) |
| `first_character` | the first cast member to reach ready | `lib/characters/creator-build.ts` `flipReadyAndNotify`, after the guarded draft→ready flip |
| `first_image` | the first STUDIO image stored | `lib/images/deliver.ts`, after `insertGeneratedImage`, only when `ctx.sessionId` is set (a studio render — portrait batches and chat renders don't count) and the screen verdict is not `refuse` |
| `first_publish` | the first character published | `lib/community/published-characters.ts` `publishCharacter`, before its `ok: true` return (the ONE core both the user and admin doors use) |

Streaks are NOT in this set — they need daily tracking (see the Session 2
leftovers in `docs/roadmap/engineering/celebrations-execution-sessions.md`).

### The seam

`unlockAchievement(userId, key)` in `src/lib/achievements/unlock.ts` is
`INSERT … ON CONFLICT DO NOTHING RETURNING` on `user_achievement` and returns
whether it inserted now. It is **best-effort by contract**: a failure is
`reportError("achievements.unlock", …)` and `false`, never a throw, so the four
call sites `void` it after their own write committed and it can never fail the
action that earned it. Always called on the server, never from the client.

**No backfill.** An existing user has no rows; they unlock each achievement on
their next qualifying action (the first message they send AFTER this shipped,
not their first ever). Deliberate: a backfill would mean four audits over
history for a celebration.

### Delivery

- `GET /api/achievements` (`ACHIEVEMENTS_API`, `withUser`) → `{ achievements:
  [{ key, unlockedAt, seenAt }] }`, the user's rows oldest first. The wire
  shape is `AchievementsResponseSchema` in `keys.ts` (rule 11; the client
  parses with it).
- `POST /api/achievements/seen` (`ACHIEVEMENTS_SEEN_API`, `withUser`) with
  `{ keys }` (zod: non-empty, known keys only → 400 otherwise) stamps `seen_at`
  once on the caller's OWN unseen rows.
- `<Moments>` (the one mount in `AppShell`) fetches the rows **once per
  pathname change** when the shell has a session handle — no timer, no
  WebSocket; the request is aborted on unmount (rule 12). For the unseen rows
  it queues one `achievement` moment per row (`ACHIEVEMENT_TOAST_MS` each,
  key `achievement:<key>`); when the FIRST one shows it fires ONE
  `celebrate("achievement")` burst, and each toast POSTs its own key seen as
  it shows (`onShow`), so a reload or the next page never re-fires. **Seen
  means shown** (Session 5): the burst and the stamp used to fire when the row
  ARRIVED, so a toast held on a focused page — the character page the room's
  Back lands on, or under the 18+ consent gate — burst there with no message,
  and a reload on that page lost it for good. A failed fetch
  is silent: a celebration is never an error surface, and the next navigation
  retries.
- **In-page delivery** (decision 5, Session 7, 2026-10-16): three of the four
  achievements unlock on a page the user STAYS on, so the pathname GET alone
  would deliver them a page late (two via the room's Back). `refetchMoments()`
  (`lib/moments/refetch.ts`) is a module-level tick the mount subscribes to
  with `useSyncExternalStore`; it is a dependency of the SAME GET effect, so
  the same abort, zod parse and queueing run again — never a second fetch
  path. Three callers, one line each, all after the server row is committed:
  - chat — `use-message-streaming.ts`, in the success branch AFTER the reply
    stream closed, only for a fresh send (a swipe or continue can unlock
    nothing; the `finally` also runs on a rolled-back send). The server's
    unlock is fire-and-forget beside the user turn, issued before composing
    starts: measured 11/11 post-stream GETs carrying the row on the fake
    provider, the tightest 0.59 s after send, so there is no settle delay. The
    room stays a focused route — the toast is READY, and shows the moment the
    first calm page commits (Discover after two Backs: 2 ms after commit).
  - publish — `character-publish-flow.tsx`, beside the success
    `router.refresh()`, FIRST publish only (`nextSeq === 1`; an update spends
    no GET; a refused publish fires nothing). The confirm modal closes in the
    caller's `onPublished` ≈ 200 ms later, so the toast lands on the library /
    cast page as soon as the GET returns (1.7 s on the dev server).
  - cast — `creator-cast.tsx` `CastMemberCard`, once per writing → ready flip
    the ONE poller observes (a `useRef` of the previous `ready`): never per
    poll tick, never for a card that mounted ready. Measured 28 ms from the
    flip to the toast; later polls add nothing.
  The studio's "Picture this" needs no caller: session → index IS a
  navigation. A failed refetch is silent and the next pathname GET still
  runs; a guest mount ignores the tick.

### Storage, deletion, isolation

`user_achievement(user_id, key, unlocked_at, seen_at null)`, PK
`(user_id, key)` — migration `0103`. Every read and write is scoped by
`userId` at the data layer (`npm run test:achievements` proves user B never
lists or stamps A's rows, over the lib AND over HTTP). No FK onto the
Better-Auth `user` table (no app table has one — the auth schema is outside
drizzle-kit's diff), so the rows are purged by the account-deletion executor
`retireDeletedUser` (`lib/auth/account-cleanup.ts`), which only runs past
`auth.ts`'s `beforeDelete` legal-hold gate. A ban does NOT erase them (the
account still exists). Test footprints are wiped by the one list in
`scripts/lib/test-cleanup.mjs`.

### Adding one

1. Add the key + copy in `keys.ts`.
2. Find the server moment it maps to and `void unlockAchievement(userId, "…")`
   AFTER that write commits. If it unlocks on a page the user stays on, call
   `refetchMoments()` (`lib/moments/refetch.ts`) from the client success path,
   after the server's response — one line, best-effort.
3. `keys.test.ts` and `npm run test:achievements` are the guards; the page and
   the toast need no change.
