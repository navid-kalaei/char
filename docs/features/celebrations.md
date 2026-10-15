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
- **`celebration-toast.tsx`** — `showCelebrationToast({ title, body?, icon?, ms })`
  and `dismissCelebrationToast()`, a module-level store read with
  `useSyncExternalStore`. Toasts queue (the head shows for its own `ms`; tap
  dismisses it early). The host is a `role="status"` live region at `z-dialog`,
  docked above the mobile tab bar through `--tab-bar-clearance` (which carries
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

Counts are never scaled by device. Toast durations: `WELCOME_TOAST_MS` = 5000,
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

When onboarding finishes, the landing page throws `welcome` and shows
"Welcome, @handle" / "Pick a character to start." exactly once.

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
  when the Discord invite modal's first-visit ask fires, and its `z-dialog`
  backdrop covered the toast (caught in the Session 1 browser pass). The modal
  now asks `isWelcomeLanding(pathname)` (`celebrations.tsx`) and waits for the
  next page. Any future first-visit ask should do the same.
- The toast deliberately does not mention the signup credit — the welcome
  grant has its own conditions and its own messaging; a celebration never
  promises money.
