# Celebrations — confetti + toasts

*Current truth as of 2026-10-14 (Session 1 of
`docs/roadmap/engineering/celebrations-execution-sessions.md`).*

A celebration is a burst of paper on one fixed canvas plus a toast that goes
away by itself. The first use is the signup welcome; achievements (Session 2)
build on the same two calls.

## The pieces

All in `src/components/celebrations/`:

- **`celebrate.ts`** — `celebrate(name)` and `resetCelebrations()`. **The ONE
  door to `canvas-confetti`**: no other file in `src/` imports the library
  (`celebrate.test.ts` fails if one does), so the look, the particle budget and
  the reduced-motion posture are one table. The library is dynamic-imported on
  first use (never in the main bundle) and draws on ONE canvas appended to
  `<body>`: `fixed inset-0`, `pointer-events-none`, `aria-hidden`, and
  `z-consent` from the stacking ladder in `globals.css` — above `z-dialog`,
  because the paper must paint over every dialog.
- **`celebration-toast.tsx`** — `showCelebrationToast({ title, body?, icon?, note?, links?, ms })`
  and `dismissCelebrationToast()`, a module-level store read with
  `useSyncExternalStore`. Toasts queue (the head shows for its own `ms`; tap
  dismisses it early). A toast with `links` renders as a card instead of one
  big button: a ✕ closes it, a link closes it on the way out, and its timer
  pauses while it is hovered or focused (a link that vanishes mid-reach is no
  link). The host is a `role="status"` live region at
  `z-consent` (like the paper — at `z-dialog` a dialog portaled after it hid
  the message under its backdrop while the confetti still showed), docked above the mobile tab bar through `--tab-bar-clearance` (which carries
  `env(safe-area-inset-bottom)`), `ph-no-capture` because a toast can carry the
  user's `@handle`, and its slide-in is dropped under `prefers-reduced-motion`.
- **`celebrations.tsx`** — `<Celebrations handle>`: the ONE mount. `AppShell`
  (`src/components/app-shell.tsx`) renders it once, so all nine shell mounts —
  full and rail, signed-in and guest — get the toast host. It also owns the
  welcome trigger. Do not mount it anywhere else.

## Presets

| Preset | Shape | Numbers |
|---|---|---|
| `welcome` | two corner cannons + a rising stream | `WELCOME_PER_CANNON` = 90 per cannon (angles 60/120, origins x 0/1 y 0.95, spread 70, startVelocity 55, gravity 0.9, ticks 260); stream for `WELCOME_STREAM_MS` = 900 ms at 4 per animation frame from a random x on the bottom edge |
| `achievement` | one burst | `ACHIEVEMENT_COUNT` = 55 at (0.5, 0.92), spread 80, startVelocity 35, ticks 180 |
| `streak` | stars + circles | `STREAK_COUNT` = 45 at (0.5, 0.6), spread 40 |

Counts are never scaled by device. Toast durations: `WELCOME_TOAST_MS` = 12000 (it carries links),
`ACHIEVEMENT_TOAST_MS` = 3200. Colours are read from the theme tokens
(`--primary`, `--favorite`, `--remix`, `--success`, `--warning`) at fire time,
plus white. All of these are pinned by `celebrate.test.ts`; changing one is a
product decision.

**Reduced motion:** `celebrate()` returns before even downloading the library
when `prefers-reduced-motion: reduce` matches (and passes
`disableForReducedMotion: true` as a second line). The toast still shows, with
no transition.

## Firing one from anywhere (client code)

```ts
import { celebrate, ACHIEVEMENT_TOAST_MS } from "@/components/celebrations/celebrate";
import { showCelebrationToast } from "@/components/celebrations/celebration-toast";

celebrate("achievement");
showCelebrationToast({ title: "First message sent", body: "Achievement unlocked", icon: "🏆", ms: ACHIEVEMENT_TOAST_MS });
```

Both are fire-and-forget; never await or block a page on them. A new preset is
a new member of the `CelebrationName` union plus its `case` in `celebrate.ts`
(the switch ends in `assertNever`, so a missing case is a compile error) and a
pinned constant in the test.

## The signup welcome

When onboarding finishes, the landing page throws `welcome` and shows, exactly
once: "Hey @handle — your fantasy starts here" / "Be whoever you want. Talk to
whoever you want.", with two links — **Discover characters** (`/`) and
**Create your own** (`IDEA_NEW_PATH`) — and, only when it is true, the credit
note "Free credit on the house to get you started. Use it by <date>."

- **Trigger is a query param, not a DB column.** Onboarding completes in exactly
  one request by construction (see `src/lib/auth/welcome-email.ts`), so the
  onboarding page appends `?welcome=1` (`WELCOME_PARAM`, `lib/auth/auth-paths.ts`)
  to the FINAL form's `next`: the handle form, or the demographics form when the
  handle already exists. The decision is the pure `onboardingStepNext()`
  (`lib/auth/onboarding-next.ts`, unit-tested): an intermediate hop never
  carries it, and an admin headed to 2FA enrollment is never celebrated.
- `<Celebrations>` reads the param on mount, strips it with
  `history.replaceState` (not `router.replace` — no re-render, no refetch), and
  fires only if the shell has a session `handle`. A reload, a back-navigation or
  a shared link never fires again; a guest with `?welcome=1` gets the param
  stripped and nothing else. A signed-in user who types `?welcome=1` by hand
  gets one harmless celebration — there is nothing to protect.
- **The welcome owns its landing.** A brand-new user's first page is exactly
  when the Discord invite modal's first-visit ask fires, and two asks at once
  is one too many (its backdrop also covered the toast before the toast moved
  to `z-consent`). The modal now asks `isWelcomeLanding(pathname)` (`celebrations.tsx`) and waits for the
  next page. Any future first-visit ask should do the same.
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
- `<Celebrations>` (the one mount in `AppShell`) fetches the rows **once per
  pathname change** when the shell has a session handle — no timer, no
  WebSocket; the request is aborted on unmount (rule 12). For the unseen rows
  it fires ONE `celebrate("achievement")` burst, queues one toast per
  achievement (`ACHIEVEMENT_TOAST_MS` each), then POSTs them seen so a reload
  or the next page never re-fires. A failed fetch is silent: a celebration is
  never an error surface, and the next navigation retries.
- Because the fetch rides the NEXT navigation, an achievement earned on a page
  the user stays on (a chat message in the room) shows when they leave it.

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
   AFTER that write commits.
3. `keys.test.ts` and `npm run test:achievements` are the guards; the page and
   the toast need no change.
