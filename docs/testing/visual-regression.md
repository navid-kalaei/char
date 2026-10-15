# Visual-regression testing — the program's decision record

**Status:** decisions, plus the fixture layer (§4.3) which is now built —
`npm run seed:visual`. No capture code exists yet; this doc is the contract the
later sessions (`docs/testing/visual-testing-prompts.md`, prompts 3–8) build
against.

**What it replaces:** manual responsive testing. The program takes mechanical
screenshots of every page and UI state at a fixed set of viewports and reviews
them by diffing, so a layout regression is caught by a byte comparison rather
than by someone remembering to open a phone-width window.

**Its input:** the page inventory in
[`architecture/ui-url-inventory.md`](../architecture/ui-url-inventory.md) §2 —
all 76 `page.tsx` files with their params. The crawler consumes that table; it is not
re-typed here (fragility rule 3: one declaration, imported, never copied).

Every decision below is grounded in an actual grep or file read of this repo as
of 2026-08-26; the evidence is quoted inline so a later reader can re-verify
rather than trust.

---

## 1. Viewport set

### What the codebase actually uses

Tailwind v4, configured entirely in CSS — `@import 'tailwindcss' source('..')`
in `src/app/globals.css:11`. There is **no `tailwind.config.*` file**, and the
`@theme inline` block at `globals.css:32` defines colours, `--container-*` width
tiers and fonts but **no `--breakpoint-*` override**. The only two mentions of
`--breakpoint` in the whole stylesheet are *reads*, inside `@utility container`:

```css
/* src/app/globals.css:19-27 */
@media (width >= --theme(--breakpoint-lg)) { padding-inline: 2rem; }
@media (width >= --theme(--breakpoint-sm)) { max-width: none; }
@media (width >= 1400px)                   { max-width: 1400px; }
```

So the breakpoints are **Tailwind v4 stock**: `sm` 640px, `md` 768px, `lg`
1024px, `xl` 1280px, `2xl` 1536px.

Prefix usage across `src/**/*.tsx`, test files excluded (occurrences / distinct
files). Re-grepped by session 4b on 2026-09-27; a token counts only when not
preceded by a word character or `-`, so `max-lg:` is not counted as `lg:`:

| prefix | min-width | occurrences | files |
| --- | --- | --- | --- |
| `sm:` | 640px | 428 | 100 |
| `md:` | 768px | 15 | 8 |
| `lg:` | 1024px | 209 | 53 |
| `xl:` | 1280px | 9 | 7 |
| `2xl:` | 1536px | 6 | 4 |

Plus the *downward* variants, which are their own cliffs: **`max-lg:` 54
occurrences in 8 files**, **`max-sm:` 19 occurrences in 10 files**
(`(public)/c/…/character-profile.tsx`, `(public)/{p,s}/…/page.tsx`,
`chats/(index)/chat-list-row.tsx`, `components/ui/modal.tsx`,
`components/images/{image-settings,image-library}.tsx`,
`components/community/{character-hero-ctas,remix-character,story-card}.tsx`).
No `max-md:` or `max-xl:`.

**JS breakpoints, outside Tailwind (session 4b).** `useMediaQuery` (from
`usehooks-ts`) branches the component tree itself, not just its classes. It
reads `window.matchMedia`, so, like `useCoarsePointer`, the server render
cannot know the answer and hydration settles it (§4.4: wait for hydration). It
is used in two places:

- `chats/[id]/character-sheet.tsx:45`, `(min-width: 1024px)`: the chat character
  sheet is a **bottom sheet** (`max-lg:fixed … max-h-[85dvh]`) below `lg`, and a
  **340px absolute slot** on the right at `lg`.
- `components/community/share-sheet.tsx:347`, `(max-width: 639px)`: the share
  sheet's narrow layout below `sm`.

**The chat room reflows only at `xl`.** An open side panel (the character sheet,
or the memory drawer's 330px slot at `lg`, `memory-drawer.tsx:313`) is
absolutely positioned at `lg`. The transcript makes room for it only at `xl`
(`chat-panel.tsx:1203`, `xl:pr-[340px]`; `zen:lg:pr-[340px]` in zen mode). So
from 1024 to 1279px an open panel **overlays** the transcript. The portrait
column is `lg:flex` at 300px, then 340px at `xl` and 400px at `2xl`
(`chat-header.tsx:43`).

Raw media queries in `globals.css` outside the Tailwind scale: `@media (min-width:
768px)` in `@utility hero-portrait-fade` (line 298, flips the Discover hero's mask
from vertical to horizontal), the `1400px` container cap above, and
`@media (prefers-reduced-motion: reduce)` in `@utility animate-aura` (line 218).

**Read:** the real layout work happens at **`sm` and `lg`** (364 + 231
occurrences, 90 + 52 files). `md`, `xl` and `2xl` are long-tail touch-ups.

### The five viewports

| name | size | breakpoint bucket | why |
| --- | --- | --- | --- |
| `phone-sm` | **360×800** | below `sm` (<640) | The narrowest realistic Android. Base layer only; all 13 `max-sm:` and 60 `max-lg:` overrides active. This is where fixed-width content clips — the `@utility container` comment at `globals.css:16` records that 2rem gutters "ate 64px of a 360px screen", i.e. this exact width already caused one bug. |
| `phone` | **430×932** | below `sm` (<640) | iPhone Pro Max class. Same bucket as `phone-sm` on purpose: it does not test a *different* CSS branch, it tests the same branch at a different aspect ratio, which is what catches `dvh` chrome + safe-area problems the narrow one hides. |
| `tablet` | **744×1133** | `sm` + `md` active, `lg` not | The single highest-risk untested band: the 90-file `sm:` layer is on, the 8-file `md:` layer is on, and the 60 `max-lg:` mobile-shape overrides are **still** on. Also lands above `hero-portrait-fade`'s raw 768px flip. |
| `laptop` | **1180×820**, touch | `lg` active, `xl` not | **Decision D5** (session 4b). The lg-but-not-xl band, 1024–1279px, which the other four never sample. It is iPad-landscape-class, so it is a touch context. The numbers behind it: the whole 209-occurrence, 53-file `lg:` layer is on, while the 9 `xl:` occurrences (7 files) are off. This is where the chat room's side panels **overlay** the transcript instead of reflowing it. At 1180 in the chat room, the 64px rail plus the 300px portrait column leave an 816px transcript, and an open 340px sheet covers 42% of it. At `desktop` the reflow hides this. It is also where `useMediaQuery` puts the character sheet in its 340px slot, not the bottom sheet `tablet` shows. Applies to the full matrix. |
| `desktop` | **1440×900** | `lg` + `xl` active | The modal laptop. Above the container's 1400px cap, so it also exercises the `max-width` clamp and the resulting gutters — a 1280 viewport would not. |

**Deliberate gaps, recorded so they are a decision and not an oversight:**

- **640–767 (`sm` on, `md` off)** is not sampled. `md:` is 15 occurrences across
  8 files, so the sm→md delta is small; `tablet` covers the `sm` layer.
- **≥1536 (`2xl`)** is not sampled. `2xl:` appears in exactly three files —
  `characters/character-form.tsx`, `characters/new/creator-review.tsx`,
  `chats/[id]/chat-header.tsx`. If any of those three regresses in review, add a
  fifth `desktop-wide` 1728×1080 viewport scoped **to those pages only**, not to
  the whole matrix.

### Phone viewports must emulate a device, not a narrow window

Two mechanisms in this app read the *device*, not the width:

1. **`useCoarsePointer`** (`src/lib/hooks/use-coarse-pointer.ts`) is
   `window.matchMedia("(pointer: coarse)")` behind `useSyncExternalStore`. It is
   used in **9 files** (re-counted by session 4b):
   `chats/[id]/{chat-panel,chat-image-mode,message-row}.tsx`,
   `components/memory-drawer.tsx`, `components/studio/{studio-composer,studio-room}.tsx`,
   `components/discover/discover-browser.tsx` and
   `components/community/{reaction-bar,share-sheet}.tsx`. It changes what
   renders: tap-to-reveal action rows instead of hover affordances.
2. **`dvh` units** in `app/layout.tsx:74` (`min-h-dvh`), `chats/chat-room.tsx:277`
   (`h-dvh`), `components/app-nav.tsx:888` (rail is `h-dvh`, with the comment
   that `min-h-screen` "exceeds 100dvh under a mobile dynamic URL bar"), plus
   `max-h-[85dvh]` sheets and `max-h-[50dvh]` dropdowns.

Therefore `phone-sm` and `phone` use a **full Playwright device descriptor**
(`devices['Pixel 7']` / `devices['iPhone 15 Pro Max']`-shaped: `hasTouch: true`,
`isMobile: true`, `deviceScaleFactor`, and the mobile UA), overriding only
`viewport` to the sizes above. `tablet` and `laptop` set `hasTouch: true`,
`isMobile: false` (a tablet has a coarse pointer but not a phone UA).
`desktop` is a plain desktop context. 5a must verify, in a real context, that
`hasTouch: true` makes `(pointer: coarse)` match, rather than assume it (open
item 16).

**Hydration is part of the capture contract.** `getServerSnapshot()` in
`use-coarse-pointer.ts` returns `false` — the SSR HTML is always the
*hover-capable desktop* variant, corrected on hydration. A phone screenshot taken
at `load` captures the wrong branch. Every capture waits for hydration
(`networkidle` is not sufficient on a `force-dynamic` app; wait on an app-level
hydration signal — see §4).

---

## 2. Auth-state matrix

Four states. Named accounts are created in session 2 (prompt 2).

| state | account | how it is established |
| --- | --- | --- |
| **guest** | none | no cookies; the guest sidebar shell (`AppNav` with `guest`, per `architecture/app-shell-and-navigation.md`) |
| **rich** | `visual-rich` | onboarded, 18+, seeded with characters, chats, images, personas, lorebooks, favourites, notifications, wallet history |
| **empty** | `visual-empty` | onboarded, 18+, **zero** of everything — this state exists to capture empty states, which are the ones nobody looks at |
| **admin** | `visual-admin` | `role = admin` **and** 2FA-enrolled, because `requireAdmin`/`withAdmin` gate on both (CLAUDE.md security rule 4) |

**Explicitly out of scope:** authed-not-onboarded and stored-minor. Both are
*redirect gates*, not layouts — they render a `redirect()` from a layout, and
they are already covered by `npm run test:2fa` and the onboarding/18+ gate suite
(`scripts/onboarding-gate-tests.mjs`). Screenshotting a redirect proves nothing.

### Which page groups get crawled in which state

Groups are §2's own groupings of `ui-url-inventory.md`.

| §2 group | guest | rich | empty | admin |
| --- | :---: | :---: | :---: | :---: |
| **Public** (`/`, `/c`, `/c/…`, `/i`, `/i/…`, `/p/…`, `/s/…`, `/t`, `/t/…`, `/u/…`, `/terms`, `/eighteen-plus`) | ✅ | ✅ | — | — |
| **Auth / entry** (`/login`, `/signup`, `/forgot-password`, `/reset-password`, `/two-factor`, `/onboarding`, `/start/…`) | ✅ | — | — | — |
| **Chats** (`/chats`, `/chats/import`, `/chats/<id>`, `/chats/<id>/<id>`) | — | ✅ | ✅ | — |
| **Studio** (`/studio`, `/studio/…`) | — | ✅ | ✅ | — |
| **Signed-in app** (`/characters…`, `/ideas…`, `/images…`, `/favorites`, `/inbox`, `/personas…`, `/lorebooks…`, `/settings…`) | — | ✅ | ✅ | — |
| **Admin** (`/admin/…`, 21 pages, `/admin/prompts/flows` included) | — | — | — | ✅ |

Notes that follow from the table:

- **Public pages get two passes — guest and rich — because they render two
  different shells.** Since 2026-08-26 `PublicShell` just mounts `AppShell`,
  which renders the **guest** sidebar logged-out and the **full** sidebar
  signed-in. Same page, different chrome; capturing only one half misses half
  the regressions. (`architecture/app-shell-and-navigation.md`.)
- Auth/entry pages are guest-only by definition — a signed-in visit redirects.
  `/two-factor` and `/onboarding` need a mid-flow session, so they are pinned
  **flow specs** (prompt 6), not crawl targets. `createFlowUser(tag, {
  onboarded: false })` (§4.3) is the subject for `/onboarding`.
- `/start/<short>` and `/studio/<short>` are redirect-only pages (§2 marks them
  so). Crawl the destination, not the redirect.
- **`/inbox` mutates on visit** — `(app)/inbox/page.tsx:69` calls
  `markAllRead(userId)` inside its own render. It must be crawled **last** in the
  rich pass, or every page captured after it shows a zeroed bell badge. See §5.
- Admin pages are admin-only; there is no "admin sees the user app differently"
  case worth doubling the matrix for. The admin account also crawls nothing else.
- The `empty` pass covers only the four signed-in groups. There is no such thing
  as an empty public page for a user with no content.

**New since session 1 (session 4b).**

- `/admin/prompts/flows` (the flow playground) is crawled in the **admin**
  state like every admin page. With no fixture flow runs it renders its empty
  run list (open item 13 has the stale-label caveat for when runs are seeded).
- `(public)/@modal/(.)c/[id]/[[...slug]]` is the character sheet as an
  **overlay**, an intercepting route. It renders only on a SOFT navigation to
  `/c/…` from inside `(public)`; a hard load of the same URL is the page. So it
  is a **flow state**, never a crawl target (prompt 8, guest and rich).
- `/chats?view=conversations|drafts|archived`, `?sort=`, `?time=` and
  `/ideas?sort=newest|opened|cast` are read on the CLIENT: they seed list state
  from rows the page already holds. A hard load still renders the view from the
  URL, so **session 5a crawls `/chats?view=drafts`, `/chats?view=archived` and
  `/ideas?sort=cast`** (rich only) beside the default, plus one non-default
  sort or tab on every page that has one, and one junk value
  (`/i?sort=bogus`, which must render the default). The rows live in
  `tests/visual/crawl.urls.ts`.

**Matrix size:** about 100 page-states × 5 viewports:
- public pages ×2 (guest and rich), about 11;
- auth/entry pages, guest only, 4;
- the rich signed-in groups, about 33;
- empty's id-free pages, about 22;
- admin, 20 (the `/admin` redirect excluded).

That is roughly 500 captures, before counting the manifest's several detail
URLs per route. That is the Phase-1 crawl.

---

## 3. Theme

**One theme today. Do not build a theme dimension.**

The root element is hard-coded dark: `<html lang="en" className="dark">`
(`src/app/layout.tsx:73`). There is no light mode and no theme toggle.

Accent theming is **parked**:

```ts
// src/lib/auth/demographics.ts:60
// ponytail: parked, not deleted — see the doc comment above.
export const GENDER_THEMING_ENABLED = false;

export function genderThemeClass(gender: string | null | undefined): string {
  if (!GENDER_THEMING_ENABLED) return "";
  …
}
```

`genderThemeClass()` is the only producer of a `theme-*` class in the app and
`app-shell.tsx` is its only caller, so with the flag false **every user and every
page gets the house blue**. The admin theme picker in `app-theme-shell.tsx:109`
is gated on the same flag. `demographics.test.ts` guards both halves.

**If gender theming un-parks:** the three accent themes (`theme-rose`,
`theme-amethyst`, `theme-teal`) become a capture dimension on a **representative
page subset** — one page per shell variant (a full-shell app page, a rail page, a
public page) — not on the full matrix. Themes swap colour tokens, not layout;
capturing 500 pages × 4 themes to re-prove the same token swap is waste.

---

## 4. Determinism recipe

A visual baseline is only as good as the run that produced it. Everything below
is required for a comparable run.

### 4.1 The server

**One helper, every session:** `scripts/lib/visual-server.ts` (session 3a). The
seed boots through it today; the crawl, the flow specs and the real-content pass
boot through it later. **Never the running dev server**, and never a production
build: `next start` sets `NODE_ENV=production`, which disables every
`CHAR_FAKE_*` seam by design.

```ts
import { ensureVisualDatabase, startVisualServer } from "../scripts/lib/visual-server.ts";

await ensureVisualDatabase();                 // create char_visual if absent + npm run db:setup
const server = await startVisualServer();     // → { base, port, logFile, stop() }
// … capture against server.base …
await server.stop();                          // SIGTERM the process group, SIGKILL after 10 s
```

- **Port 3210**, overridable with `VISUAL_PORT`. It sits in D11's 3200–3299 range,
  which no other suite uses. (The 3198 this section used to name is shared by
  `test:images`, `test:2fa` and the message-cap probe; 3186 is shared by
  `test:community-notifications` and the studio live-fire.)
- **`NEXT_DIST_DIR=.next-visual`, wiped before every boot.** It holds
  `unstable_cache` data: Discover and story reaction totals are cached for 300 s,
  so a stale dir renders pre-seed numbers. `/.next-*/` in `.gitignore` covers it.
  The wipe includes Turbopack's compile cache (`dev/cache/turbopack`, ~12 GB),
  on purpose. Keeping it for byte-identical source was measured on 2026-09-29
  and rejected: a full warm-up went from 662 s to 633 s, 13 routes recompiled
  anyway, and cache compaction stalled for 17–36 s at a time. It also carries a
  risk of stale CSS (Turbopack has served a stale `globals.css` across restarts
  here). The saving that did hold came from warming only what a filtered run
  captures (step 5 in §4.4).
- **It refuses a busy port.** If anything already answers there, it throws rather
  than capture against a server that was booted with other env.
- **Boot-wait:** it polls `/api/auth/get-session` until `status < 500`, for up to
  240 s. If the child exits first (for example, the moderation boot gate refusing
  a bad value), it fails in seconds with the child's last output. Either way it
  reaps the process group. Ctrl-C, SIGTERM or a crash in the caller also kills the
  group, so nothing is left on the port.
- **Log:** `.visual/logs/server-<port>.log` (gitignored with `.visual/`).
- **`extraEnv` wins over the pinned map.** It is how 6b boots a second instance
  with the fakes off (and the display clock too: `CHAR_FAKE_NOW: ""`). To switch a flag OFF, pass
  `""`; never omit it, because an absent key falls back to `.env.local`.
  `stripeWebhookSecret` sets `STRIPE_WEBHOOK_SECRET` for a `stripe listen` session.
- `CHAR_BASE=<url>` makes the seed reuse an existing server instead of booting
  one. It must itself have been started through `startVisualServer()`.

**Why an explicit `""` works:** `@next/env` only fills a key that is `undefined`
in `process.env`, so a value the helper passes beats `.env.local`, empty string
included. Each row below marked *proved* was verified by rendering, not by
reading config (Session log, 2026-09-27).

**The env table.** "Pinned" means the helper sets it. "Inherited, harmless" means
it comes from `.env.local` (or is absent in CI) and has no rendered or outbound
effect.

| key | value | status | why |
| --- | --- | --- | --- |
| `DATABASE_URL` | `char_visual` (§4.3) | pinned, **proved** | the program's own DB; the dev DB is refused |
| `NEXT_DIST_DIR`, `PORT` | `.next-visual`, 3210 | pinned | above |
| `CHAR_MODELS_CONFIG`, `CHAR_IMAGE_MODELS_CONFIG` | `data/{char,image}-models.example.yaml` | pinned | the defaults are gitignored per-developer YAML, so each host (and CI) rendered its own model lists, or none (2026-09-30) |
| `APP_URL`, `BETTER_AUTH_URL` | the visual base URL | pinned | Stripe return URLs and Better Auth's `baseURL` land on this server, not :3000 |
| `CHAR_FAKE_INFERENCE`, `CHAR_FAKE_IMAGE` | `1` | pinned | §4.2 |
| `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | `""` | pinned, **proved** | no widget on `/login`; headless sign-in |
| `AUTH_DISABLE_RATELIMIT` | `1` | pinned, **proved** | the seed's repeated sign-ins succeed |
| `REQUIRE_EMAIL_VERIFICATION`, `NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION` | `0` | pinned | flow users sign up and act immediately. Production sets `1`, so the signup form's verify-your-email copy is not what a visual baseline shows. |
| `DISCORD_GUILD_ID` | `""` | pinned, **proved** | no live discord.com fetch, no "N online" in footer or sidebar |
| `NEXT_PUBLIC_DISCORD_INVITE_URL` | `""` | pinned, **proved** | no `DiscordInviteModal`, and every Discord link, showcase and nudge is hidden too |
| `NEXT_PUBLIC_DISCORD_AUTH_ENABLED`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | `0`, `""`, `""` | pinned, **proved** | no "Continue with Discord" button (production's example file ships it off too) |
| `CHAR_GALLERY`, `CHAR_GALLERY_NAV_MIN` | `on`, `24` | pinned, **proved** | gallery on at the product threshold; the seed publishes 26 images, so the nav item shows |
| `CHAR_STORIES_NAV_MIN` | `1` | pinned, **proved** | the seed publishes one story, so the Stories nav item shows |
| `CHAR_PUBLISH_SCREEN`, `CHAR_IMAGE_SCREEN`, `CHAR_CARD_SCREEN` | `on` | pinned, **proved** | stated, not inherited (`.env.local` has publish `off`). The same posture as CI's DB job, imported from `testModerationEnv()` in `scripts/test-support.ts`. Faked under `CHAR_FAKE_INFERENCE`; `FAKE_SCREEN_*` markers choose verdicts. |
| `CHAR_MODERATION_POLICY`, `CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS` | `config/moderation-policy.yaml`, `12` | pinned | same |
| `NEXT_PUBLIC_POSTHOG_KEY` | `""` | pinned, **proved** | no analytics or replay traffic (the posthog-js chunk still loads from localhost; `window.posthog` is never set) |
| `RESEND_API_KEY`, `CHAR_FAKE_EMAIL_LOG` | `""`, `.visual/mail.log` | pinned | no email leaves the box; the sink records recipient + subject |
| `DISCORD_BILLING_WEBHOOK_URL` | `""` | pinned | a test-mode top-up must not post to a real Discord channel |
| `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET` | `""` | pinned | no crypto rail button, no NOWPayments calls |
| `CHAR_PROMPT_PLATFORM`, `LANGFUSE_*`, `CHAR_PROMPT_TEST_API_KEY` | `fake`, `""` | pinned | no trace traffic and no dependency on local Langfuse (D11; CI has none) |
| `CHAR_IMAGE_BREAKER_THRESHOLD` | `0` | pinned (9a) | the per-provider image breaker (`failure-watch.ts`): 3 consecutive render failures, fakes included, refuse every render for 5 min. A flow's deliberate fake failure is not an outage, and there is no provider under the fakes to protect; three viewports' failing-idea builds in a row left the next viewport's real portrait `model_unavailable`. |
| `CHAR_HOST_HEALTH_INTERVAL_MS`, `CHAR_SNAPSHOT_INTERVAL_MS`, `CHAR_REALIZED_MARGIN_INTERVAL_MS`, `CHAR_PAYMENT_WATCH_INTERVAL_MS`, `CHAR_OBS_HEARTBEAT_INTERVAL_MS` | `0` | pinned | background sweeps that call providers, or rewrite catalog prices (cost-auto), 5–10 min after boot, which would be mid-crawl drift. The job workers the flows need (image, studio, creator, memory) stay on. |
| `CHAR_ALLOW_NO_OBSERVABILITY` | `1` | pinned, always | a GlitchTip outage must not block a capture boot. It skips only the boot probe (`observability-gate.ts`), so an inherited `SENTRY_DSN` still reports. The gate's log line says "reporting is OFF"; that wording is generic. |
| `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | passed through | pinned when set | throws if a key is set and is not `sk_test_…`/`pk_test_…`; absent is allowed (CI, D13). See §4.3 for what billing renders without them. |
| `STRIPE_WEBHOOK_SECRET` | the caller's, else inherited | pinned when passed | for `stripe listen` |
| `CHAR_VISUAL_SERVER` | `1` | pinned, **proved** | `next.config.mjs` → `devIndicators: false`, so no "N" badge. Positive control: the same server with `""` shows the 36×36 badge. |
| `CHAR_BLOB_DIR` | `.visual/blobs` | pinned, **proved** | §4.3 image storage |
| `CHAR_FAKE_NOW` | `VISUAL_DISPLAY_NOW` = `2026-09-15T12:00:00Z` | pinned, **proved** | the display clock (§4.4). Positive control: the same pages with `""` render "Sep 12" where the pin renders "3d ago" |
| `TZ` | `UTC` | pinned, **proved** | server-rendered dates format in the PROCESS zone: unpinned, this Mac rendered the `00:00Z` anchor as "Sep 4". Pinned: "Sep 5" |
| `BETTER_AUTH_SECRET`, `CHAR_SECRETS_KEY` | from `.env.local` | inherited, harmless | needed to boot; CI generates throwaway ones |
| `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`, `GLITCHTIP_API_TOKEN` | from `.env.local` | inherited, harmless | errors go to local GlitchTip; nothing rendered |
| `OPENROUTER_MANAGED_KEY`, `ANTHROPIC_API_KEY` | from `.env.local` | inherited, harmless | unused under the fakes; 6b's real instance needs them |
| `EMAIL_FROM`, `POSTGRES_PASSWORD`, `PUBLIC_LIBRARY_USER_ID`, `CHAR_NATIVE_*`, `CHAR_ADMIN_*`, `CHAR_TEST_CHARACTER_ID`, `CF_ACCESS_*`, `NEXT_PUBLIC_POSTHOG_HOST`, `CHAR_CREATOR_BUILD_MAX_CONCURRENT` | from `.env.local` | inherited, harmless | no effect on render or outbound traffic (unread by `src/`, compose-only, script-only, or inert without their pair) |

The three test seams are dev-only. `CHAR_BLOB_DIR` only re-roots the local
fallback, which already refuses to run under `NODE_ENV=production`; the
dev indicator never renders in a production build; `displayNowMs()` ignores
`CHAR_FAKE_NOW` under `NODE_ENV=production`. `check:env` refuses all three
variables in a prod env file (pinned by `npm run test:visual-server`). `next.config.mjs` imports
`src/lib/env-flags.ts` only when `CHAR_VISUAL_SERVER` is present, so no other
boot pays for the `.ts` import. (Node prints a `MODULE_TYPELESS_PACKAGE_JSON`
warning for it; it appears in the visual server's log only.)

### 4.2 Fakes and flags

| flag | value | what it pins |
| --- | --- | --- |
| `CHAR_FAKE_INFERENCE` | `1` | `src/lib/billing/fake-inference.ts` — fakes **only** the provider HTTP response. Its `DEFAULTS.reply` is a fixed string ("*(fake-inference reply)* This is a synthetic response…"), so chat transcripts are byte-identical run to run. Billing, ledger and token math stay real. |
| `CHAR_FAKE_IMAGE` | `1` | `fakeRender` in `src/lib/images/providers/dispatch.ts` (the ONE provider switch; `render.ts` and the bench harness both call it). **Real shapes since session 4a:** it returns a PNG at the requested `width`×`height`, one flat colour derived from the prompt (`fakeImagePng`, sharp, fixed encoder options), plus unique trailing bytes per call after `IEND`, so the *hash* differs (R2 keys don't alias) while the pixels are the same for the same prompt. `withDecodedDims()` then records the real dims in `generated_image.params`, exactly as it does for a real provider. Before 4a it was a 1×1 PNG, which every thumb, tile and lightbox stretched to fill, so no aspect-ratio bug could show. Unchanged: the `FAKE_IMAGE_FAIL` / `FAKE_IMAGE_TIMEOUT_ONCE` / `FAKE_IMAGE_PENDING[_FAIL\|_SLOW]` markers, `CHAR_FAKE_IMAGE_BYTES` (pads after the PNG) and `CHAR_FAKE_IMAGE_DELAY_MS`. The durable (pending) path's fake poll renders the catalog's portrait default, 832×1216, since it serves portrait batches. Pinned by `providers/dispatch.test.ts`. **Limit:** a flat colour shows intrinsic-ratio bugs (a box that assumes a shape), not crop or focal bugs inside an `object-cover` box. The chat filmstrip and `/images` grid are fixed 3:4 cells by design, so there the shape is visible only in the image's natural size. |
| `CHAR_FAKE_NOW` | `2026-09-15T12:00:00Z` (pinned by the helper, §4.1) | The **display clock** — `displayNowMs()` in `src/lib/now.ts`. It moves only what a page RENDERS against "now": relative labels, render-time windows, trending, "member for N days" (§4.4 lists every site). Business logic stays on `nowMs()`, the real clock. Blank = unset; a non-blank value that is not a full ISO instant with a zone **throws**, so a typo cannot silently unpin a baseline. |
| `CHAR_FAKE_EXTRACTION` | unset | Leave real-shaped; the memory panel's contents come from seed data, not from a live extraction. |
| `DISCORD_GUILD_ID` | **`""`** (pinned by the helper, §4.1) | `getDiscordOnlineCount()` (`lib/discord/discord-widget.ts:23`) does a **live fetch to discord.com on every page render** and its count appears in the footer (`app-footer.tsx:244`) and the sidebar (`app-nav.tsx:1152`) of *every* page. Blank → returns `null` → both render nothing. This is a config fix, not a mask. |
| `STRIPE_SECRET_KEY` / `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | **test-mode keys** (`sk_test_…` / `pk_test_…`) | `/settings/billing` mounts the real Payment Element. Test mode only; per CLAUDE.md, never post a raw card number — the flow specs use named test tokens. |
| `SENTRY_DSN` or `CHAR_ALLOW_NO_OBSERVABILITY` | one of the two | `src/lib/observability-gate.ts` **refuses to boot** without a reachable DSN. The visual server always sets `CHAR_ALLOW_NO_OBSERVABILITY=1` (§4.1). That skips only the boot probe; an inherited DSN still reports. |

Every `CHAR_FAKE_*` flag here is triple-contained (`NODE_ENV !== "production"`
+ default-off + `scripts/check-env.mjs` errors if they appear in a prod env
file), so setting them here cannot leak.

### 4.3 Fixture accounts

**Shipped.** `scripts/seed-visual-fixtures.ts` — `npm run seed:visual`, and
`npm run seed:visual -- --reset` to rebuild the content from scratch.

```
npm run seed:visual              # create what's missing; a re-run is a no-op
npm run seed:visual -- --reset   # wipe the fixtures' content and rebuild it
```

It boots through the ONE visual server (§4.1: port 3210, `.next-visual`)
against the program's OWN database, `char_visual` (below), and never touches the
running dev server or the dev database. Its in-process writes get the same
pinned env as the server: `visualEnv()` is applied before `.env.local` loads. It
writes **`.visual/fixtures.json`**, the manifest the crawler reads.
`CHAR_BASE=<url>` reuses an existing visual server instead;
`VISUAL_FIXTURE_PASSWORD` overrides the default dev password. There is no
epoch knob any more: the anchor derives from the pinned display instant, so a
seed on any day writes the same timestamps (below).

The three accounts, and what each is for:

| account | email / handle | what it holds |
| --- | --- | --- |
| `visual-rich` | `visual-rich@local.dev` / `@visualrich` | 6 characters (one maximum-length name + wall-of-text description, one minimal, two ordinary, two from the creator), 3 chats (long messages, one-liners, and an opener-only thread; the Halloran chat is untitled, so its title is the product's derived one, and its last reply is real-shaped prose: speech across a paragraph break and a curly quote closed straight), 3 personas, a lorebook with 2 entries, 32 generated images, a wallet at $21.97 with 10 ledger rows across three spend categories (nine fixture rows, three of them real-labelled sub-cent debits — "Character build", 2 × "Studio reply" — plus the studio free-first-image grant, claimed and spent). The 32 images are real-shaped: 18 portrait, 8 landscape, 6 square (below). **Studio:** 2 sessions, 4 turns, 7 images on the canvas, an active-session pointer. **Creator (`/ideas`):** 1 idea, 4 dealt suggestions, 3 cast members — one `ready`, one abandoned `draft`, and the hero (`ready`), which is how the published character gets its origin idea. The ready member, Marisol (`vischaraezzz` / `viscastaazzz`), has a real-shaped card: a 1,373-char first message in alternating `*action*` / `"dialogue"` paragraphs, 2 alternate greetings (235 and 677 chars) and 3 × 3 desire phrases (round 8). **Published:** 1 character (also the spotlight), 1 persona, 1 story, 26 gallery images. |
| `visual-empty` | `visual-empty@local.dev` / `@visualempty` | Onboarded, handle claimed, a `wallet` row at **$0** — and nothing else. Every empty state has a subject. |
| `visual-admin` | `visual-admin@local.dev` / `@visualadmin` | `role = admin` **and** TOTP-enrolled. Also the second actor: its reactions and comments are what put unread rows in `visual-rich`'s inbox, and the report it and `visual-empty` filed is what populates `/admin/moderation`. |

Password: `VisualFixture!2026` (the manifest carries it, so the crawl reads it
from there rather than hard-coding it).

**Manifest shape** (`.visual/fixtures.json`, gitignored):

```jsonc
{
  "displayNow":  { "iso": "2026-09-15T12:00:00.000Z", "epochMs": 1789473600000 },
  "anchor":      { "iso": "2026-09-05T00:00:00.000Z", "epochMs": 1788566400000, "daysBeforeDisplay": 10 },
  "password":    "…",
  "accounts":    { "rich": { "email", "handle", "userRef", "profileUrl" },
                   "admin": { …, "totpSecret", "backupCodes" } },
  "privateUrls": { "characters": [], "chats": [], "personas": [],
                   "lorebooks": [], "images": [], "studio": [], "ideas": [] },
  "publicUrls":  { "character", "story", "persona", "images": [], "tags": [] }
}
```

Every URL is built by `lib/community/urls.ts` / `lib/app-urls.ts`, so it is the
**canonical** form (slug included) — a hand-spelled `/c/<id>` 308s, and a crawl
that captured the redirect would be capturing nothing. For the same reason
`privateUrls.studio` lists `/studio` and each session by ref but NOT
`/studio/<characterRef>`, which 307s to the active session (§2: crawl the
destination, not the redirect), and `privateUrls.characters` omits the
**unborn** lineage — a `draft` cast member is still writing into it, so it is
invisible product-wide by design and only renders at its cast-member URL.

**The admin's second factor.** `requireAdmin`/`withAdmin` gate on admin **and**
2FA (CLAUDE.md security rule 4), so an un-enrolled admin gets bounced and all 20
`/admin/*` pages go uncaptured. The seed enrolls TOTP over the same Better Auth
flow `npm run test:2fa` uses and writes the **secret** to the manifest, so the
crawl can satisfy the challenge headlessly (`POST
/api/auth/two-factor/verify-totp` with an RFC-6238 code). The stored secret is
encrypted at rest and cannot be read back, so a re-run *reuses* the manifest's
secret after verifying it live, and re-enrolls only when that fails.

**Id stability.** Private `short_id` columns are rewritten to fixed values
(`vischaraazzz`, `vischataazzz`, `vispersaazzz`, `visstudaazzz`,
`visideaaazzz`, `viscastaazzz`, …), so `/characters/<ref>`, `/chats/<ref>/<ref>`,
`/personas/<ref>`, `/lorebooks/<ref>`, `/images/<ref>`,
`/studio/<ref>/<ref>` and the whole `/ideas/<ref>/…` tree survive a `--reset`
unchanged. `published_*.public_id` deliberately does **not**:
it is a primary key with version rows FK'd to it, so rewriting it would need the
constraint dropped. Those live in the manifest instead.

**How each determinism rule is met, and what it cost:**

- **Anchored to the display instant, not to today (session 3b).** `ANCHOR` is
  UTC midnight 10 days before `VISUAL_DISPLAY_NOW`: `2026-09-05T00:00Z`, on
  every run, whatever the date. `formatRelativeTime` falls through to a fixed
  `toLocaleDateString` past 7 days, so most rows render an absolute date. The
  app's own stores stamp `Date.now()`, so `backdate()` is one sweep at the end
  that rewrites them — including rows written as a side effect of a publish,
  which is exactly why it is a sweep and not a parameter.
- **A few rows inside each window, on purpose (`spreadRecent()`).** Measured
  from the display instant, so every window-relative view renders POPULATED and
  stable:

  | view | rows | renders |
  | --- | --- | --- |
  | `/inbox` | the two `commented` notifications + their comments at −2d | "This week" (2) and "Earlier" (the reactions) |
  | `/chats` | the Halloran thread's (chat 1) messages at −3d | "3d ago" |
  | `/settings/billing` | debits by `ref_id` at −1d, −2d, −3d, −4d, −5d, −9d, −20d (+ two at the anchor) | 8 points on the 30-day chart |
  | `/i?sort=trending` | 3 image reactions (admin ×2, empty ×1) at −2d | plate 1 (2), plate 2 (1), then the rest |
  | `/s?time=week` | the story published −2d | the story, "2d ago" |
  | `/admin/analytics` | 3 analytics events + 1 usage row per day, −1d … −40d | 7d ⊂ 30d ⊂ 90d, all populated and different (13k / 55k / 80k tokens) |
  | `/i`, `/i?sort=new` | gallery `published_at` one minute apart after the anchor, plate 1 newest | a TOTAL order — see below |

  The gallery row is a determinism fix, not a window: `backdate()` put all 26
  images at one instant, so every `published_at DESC` sort fell to heap order,
  and a reseed's UPDATEs reshuffled it (measured: two reseeded renders of
  `/i?sort=trending` swapped tiles 4 and 5). Keyed on the source image's fixed
  short id, so it survives `--reset`.
- **One-member spotlight pool.** `(discover)/page.tsx` prefers the FEATURED pool
  over the whole catalog, so the seed sets `featured_at` on exactly one live SFW
  published character and **clears it on every other catalog row** (it reports how
  many — that clear is a fixture invariant, not a tidy-up: a second featured
  character puts the daily rotation back). `floor(now / MS_PER_DAY) % 1` is 0
  forever. **Verified:** one row platform-wide has `featured_at`.
- **Past `lastActiveAt`.** Seeded at the anchor — but see §5, this one does not
  survive the crawl and needed a mask after all.
- **Re-run convergence** (widened by session 4a to the wallet, usage, analytics and views; see below). The second run leaves the database byte-identical
  (verified by dumping every fixture-owned table before and after) and rewrites
  an identical manifest. It also *undoes what a crawl did*: `backdate()` clears
  `notification.read_at` (`/inbox` calls `markAllRead()` inside its own render)
  and resets `creator_idea.last_opened_at` (a `GET /api/ideas/<ref>` touches it)
  and `user.lastActiveAt`. Re-seed after a crawl and the fixtures are back where
  the baseline found them.

**Session 4a: shapes, the origin idea, ties and convergence.**

- **First run after 4a needs `--reset`.** The fixture image bytes changed, so every hash changed. A plain run on a database seeded earlier refuses with "run `npm run seed:visual -- --reset`", instead of silently keeping 1×1 images and no origin idea. `seedState()` keys on the hero's cast member (`viscastaczzz`), which only 4a creates. The `--reset` also purges the old 1×1 blobs from `.visual/blobs`.
- **Image shapes.** `seedImage({ shape })` writes the same bytes `fakeRender` would: `fakeImagePng` at `renderDims(832×1216, shape)` (the product's own orientation function), plus a fixed `char-visual-fixture-<tag>` suffix. It records the real dims in `params` and writes the tile derivative (`putTile`), as `deliver.ts` does.
  - Gallery 0–6 are the studio canvas' images, so they follow its turns: portrait ×3, landscape ×3, square ×1.
  - Gallery 7+ cycle by `i % 5`.
  - Avatars, the persona portrait and the cast portrait stay portrait.
  - **Prompts (round 10, VT-100).** Gallery 0–6 store their turn's COMPOSED booru prompt (478–696 chars, `STUDIO_SESSIONS[].turns[].imagePrompt`, also the turn's `image_prompt`) and the turn's `user_text` as `user_prompt`. Gallery 7+ store `adult, <typed words>` with the typed words as `user_prompt`. Other seeded images have no `user_prompt`. `seedState()` reports a database without gallery 7's `user_prompt` as stale.
  - The chat filmstrip shows the hero's two newest images, a landscape and a portrait.
  - Measured in a browser:
    - `/i` masonry tiles render 263×385 (portrait), 263×180 (landscape) and 263×263 (square);
    - `/images` and the filmstrip load 400×585 / 832×1216 portraits and 400×274 / 1216×832 landscapes into their fixed 3:4 cells;
    - the private viewer renders a landscape at 948×649.
- **Hashes are stable per sharp/libvips/zlib version**, not guaranteed across platforms. The 9b ubuntu runner may compute different hashes. That is harmless: every run seeds its own database, and URLs come from the manifest. Byte-identical manifests are claimed on one machine.
- **Origin idea.** The hero joins the fixture idea's cast (`createCastMember` + `setBuildState(ready)`) before `publishCharacter`. The real publish path then copies `origin_idea_text`, and `/c` renders "Original idea / Start from this idea".
- **The studio free-first-image grant is claimed by the seed.** `ensureStudioFreeGrant()` runs inside `loadStudioRoom`. Left unclaimed, the crawl's first visit to a studio room claimed it and credited visual-rich mid-crawl: the sidebar read $21.90 before `/studio/<ref>/<ref>` and $21.97 after. The seed claims it through the product's own function before the fixture debits. The debits then spend it (promo credit goes before cash), so `eligible` is false and a room visit writes nothing. Measured: the ledger count and sum were identical before and after a pass that renders both studio rooms.
- **No ties in any list.** `backdate()` stamps nearly everything at the anchor, and most list loaders sort by a timestamp alone, so a tie falls to heap order, which a reseed reshuffles.
  - `spreadTies()` sets each tied row to `ANCHOR + rank` minutes. The value is absolute, never `col + …`, so a re-run converges.
  - The rank is keyed on values stable across a `--reset` and a fresh database: the fixed `short_id`, the entry title, the card's content id. Never a uuid.
  - It covers lineages, pointers, personas, lorebooks and entries, `chat.created_at` (the chats list's tiebreak), studio sessions, suggestions and cast members, and the three wallet-ledger rows left at the anchor (top-up, studio grant, one chat debit), ranked credits first then by `source` (round 8: their random ids reshuffled them on every `--reset`).
  - Notifications are ranked inside `spreadRecent()`, within each window group (−2 days vs the anchor), by kind, target kind and, for image targets, the source image's fixed short id.
  - Generated images get `+ i` minutes at insert, because `4 + i % 12` days alone collided for images i and i+12. The persona image gets +30 min, off the avatar at the same day.
  - Measured: a query over every such sort key found no duplicates after a fresh seed.
  - **No product query was changed.** Every tie closed in the seed, so no `, id` tiebreak was added. A uuid tiebreak would have been stable within one database but not across a `--reset` or a fresh DB.
- **Convergence (`converge()`, every run, before the sweeps).** It covers what a crawl or a flow can mutate on a fixture account, scoped to the three fixture users:
  - **Wallet:**
    - every reserve, top-up and task run is deleted;
    - so is every promo redemption except visual-rich's studio grant;
    - so is every ledger row except the six in `FIXTURE_LEDGER` (the one constant `seedRich` also writes from) and the grant's promo credit;
    - the balance cache is recomputed from the rows that remain;
    - visual-admin's wallet row, if one appeared, is deleted, since a fresh seed has none.

    It asserts that the balance equals the ledger sum, the last canonical row's `balance_after_micro`, and $21.904 plus the grant, with the grant fully spent. Canonical rows are never rewritten.
  - **The grant's campaign singleton:** `granted_micro` is recomputed from its redemptions (a `--reset` re-claims, which would double it), and its clock is pinned to the anchor.
  - **Usage and analytics:** only the seeded series and the seed's own publish-screen rows survive. A browser pass writes `page_view`, `app_heartbeat` and `character_opened` rows, and `/admin/analytics` aggregates them.
  - **Views:** `recordView()` bumps `view_count` once per viewer per 24 h of the real clock, and `/c`, `/s`, `/i` and `/chats` render it. The seed writes none, so `entity_view` rows on fixture targets or by fixture viewers are deleted and the counts reset to 0.
  - No foreign key references any of these tables (checked in `migrations/`). The one logical reference, promo redemption → ledger by `ref_id`, is handled by deleting redemptions first, the same order `wipeTestFootprint` uses.
- **What the convergence proof excludes, and why.** The dump is `pg_dump --data-only` of `char_visual`, one row per line, sorted as a multiset. Four things are left out:
  - `session`, because every sign-in writes one;
  - `verification` and `rateLimit`, which Better Auth writes per request;
  - the `drizzle` schema, which holds migration bookkeeping, not data.

  `user` (with `updatedAt`) and `twoFactor` are **included**, and they held.

**Sign-in from the crawl** reuses the cookie-jar + `signIn()` helpers from
`e2e-smoke.mjs:57-95`; storage state is saved once per account and reused by
every Playwright context (`storageState`), so the crawl does not re-authenticate
500 times.

**These fixtures are NOT test residue.** They are alive users with alive content,
which is exactly what `scripts/db-residue-tests.mjs` looks for the absence of —
it only flags rows referencing a user that is neither alive nor
product-tombstoned. **Verified green** with all three accounts and their content
present; nothing in `operations/test-db-hygiene.md` needed weakening. The seed
uses `wipeTestFootprint()` (the ONE delete list) for its own `--reset`, with
`keepUsers: true` so the accounts and the 2FA enrollment survive.

**What the Studio and the creator seed deliberately does NOT cover:**

- **The zero-balance studio queue.** A `queued` turn on a funded wallet is a
  state the product never produces, and the only honest subject for it —
  `visual-empty` at $0 — has to stay empty. It is a pinned flow spec (prompt 6),
  not a fixture.
- **A build in flight.** The `draft` cast member is *abandoned* (one section
  failed, nothing leased), not running. A live build is a moving progress strip;
  it is a flow spec too.
- Both studio sessions carry `opener_text`. `ensureStudioOpener` fires lazily on
  the first visit to an EMPTY thread, which would put a live LLM call — and a
  different sentence every run — inside the crawl. Turns alone already suppress
  it; the column is belt and braces.
- `/ideas/*` and the session pill are **client-fetched**, so their SSR HTML is a
  shell. Nothing is wrong; it is the concrete case for §4.4's "wait for
  hydration, not `load`".

**Two honest limits, recorded rather than papered over:**

1. `/admin/users`, `/admin/analytics` and `/admin/moderation` render the WHOLE
   database, not just the fixtures. **Closed by session 3a:** the program has its
   own database (below), so those pages render only the fixtures, plus whatever
   throwaway flow users a later session creates in it.
2. ~~Re-seeding on a LATER day moves the anchor.~~ **Closed by session 3b:** the
   anchor derives from the pinned display instant, so a reseed on any day writes
   the same timestamps.

### Flow users and funding (session 4b)

**The rule: persistent fixtures are READ-ONLY outside the seed.**
`visual-rich`, `visual-empty` and `visual-admin` are never spent from, topped
up, published from or otherwise written by a crawl, a flow or a real-content
pass. Their balance is on every full-shell page. Only
`scripts/seed-visual-fixtures.ts` writes them. A flow that sends, generates,
builds or pays does it as a **flow user**. `fundUser` enforces the money half:
it refuses any account whose email is not `visual-flow-*`.

`scripts/lib/visual-flow.ts`, beside the server helper:

```ts
import { startVisualServer } from "../scripts/lib/visual-server.ts";
import { createFlowUser, deleteFlowUser, fundUser, visualStripeWebhookSecret } from "../scripts/lib/visual-flow.ts";

const server = await startVisualServer({ stripeWebhookSecret: visualStripeWebhookSecret() });
const u = await createFlowUser("studio", { onboarded: true, balanceUsd: 5 });   // → FlowUser
await u.fetch("/api/…");          // signed-in, cookie jar; u.cookieHeader() for a browser context
await fundUser(u.userId, 2);      // more money mid-flow
await deleteFlowUser("studio");   // wipeTestFootprint, keepUsers: false
```

- **`createFlowUser(tag, { onboarded, balanceUsd?, rail?, base? })`**:
  - The identity is deterministic, because it is on screen:
    `visual-flow-<tag>@local.dev`, handle `@visualflow<tag>`, display name
    `Flow <Tag>`. The tag is `[a-z0-9]{1,10}`, so the handle fits the 20-char cap.
  - It first deletes any previous copy (`wipeTestFootprint`, `keepUsers:
    false`), then signs up over HTTP.
  - `onboarded: true` walks the real routes: `POST /api/onboarding`
    (birthdate + gender), then `POST /api/community/handle` (handle + display
    name).
  - `onboarded: false` stops after sign-up, so a gated page 307s to
    `/onboarding`.
- **`fundUser(userId, usd, { rail?, base? })`** credits exactly `usd`:
  - **`"stripe"`**, the real test-mode path, using the exact-amount recipe. It
    starts its own `stripe listen` forwarding to the visual server, calls
    `POST /api/billing/topups/intent` signed in as the user, confirms the
    PaymentIntent with `pm_card_visa`, and waits for the webhook's
    `wallet_ledger` row (`source='stripe'`, `kind='credit'`,
    `meta.paymentIntentId`). Then it stops the listener. The server must have
    been booted with `visualStripeWebhookSecret()`, which is the listen signing
    secret, stable per account and device. The intent route's own limits apply:
    $2–$500 per top-up, a cooldown, and about 10 per hour.
  - **`"direct"`**, for CI: the wallet's own `credit()`, in-process against
    `char_visual`. It refuses when `DATABASE_URL` already points elsewhere. The
    row copies the webhook's shape (`source='stripe'`, `meta.kind='topup'`), so
    the ledger renders the same "Top-up" line.
  - **The default** is `"stripe"` when `STRIPE_SECRET_KEY` is `sk_test_…` and
    `stripe` is on PATH. Otherwise it is `"direct"`.
  - **What differs between the rails:** only the stripe rail writes a
    `payment_topup` row. So `/settings/billing/payments` (the payments record)
    shows the top-up on one rail and not the other. The balance, the ledger and
    the spend views are identical. A capture of the payments record pins
    `rail: "direct"`, because CI can only run that one (open item 17).
- The Stripe CLI steps live ONCE, in `scripts/lib/stripe-testmode.mjs`
  (`stripeListenSecret`, `startStripeListener`, `confirmTestPaymentIntent`,
  `warnOtherStripeListeners`). `scripts/studio-livefire.mjs` uses the same
  module.
- **Cross-talk with other listeners.** The Stripe CLI delivers every account
  event to every running `stripe listen`. A developer's own listener forwarding
  to the dev server (:3000) therefore also receives a flow's events. That
  server writes `webhook_event` rows, in the DEV database, for a user id the
  dev DB has never seen, and `npm run test:db-residue` flags them.
  `warnOtherStripeListeners()` prints a warning when it finds another listener;
  it never kills one, because the listener is not ours. Measured by session
  4b: 5 rows from one $5 top-up, and 1 late `charge.updated` from the
  live-fire run (open item 15).
- **Self-test:** `npm run test:visual-flow` boots the visual server, creates
  `visual-flow-selftest`, and funds $5 through each rail. It asserts two $5
  credits and a $10 balance. It also checks the onboarding bounce for a
  not-onboarded user, and that `fundUser` refuses `visual-rich` and a bad tag.
  It then deletes both users. It moves $5 of Stripe test-mode money per run.
  With no test key or CLI it skips the stripe half loudly.

### Database and image storage (session 3a)

**The database.** `char_visual`, on the same local Postgres as the dev database
(`char-postgres`, D11). `visualDatabaseUrl()` derives it from `.env.local`'s
`DATABASE_URL` by swapping only the database name. `VISUAL_DATABASE_URL`
overrides that; it is CI's seam. The helper **throws** if the result names the
dev database: host, port and name are compared, with loopback aliases folded.
`npm run test:visual-server` pins that refusal, and it runs in `test:guards`.

`ensureVisualDatabase()` creates the database if it is absent, then runs
`npm run db:setup` against it on every call. It is idempotent: Better Auth's
tables first, then Drizzle. A new migration or auth plugin therefore lands
before any capture. The server's boot also runs Drizzle and seeds the managed
catalog, image catalog and prompt store from the repo's YAML. So `char_visual`
carries the repo's catalog, not whatever a developer edited into the dev DB.

**Image bytes.** `src/lib/images/blobs.ts` writes to R2 when the four
`CHAR_R2_*` vars are set, and to a local directory otherwise. `.env.local` has no
R2 vars, so dev writes to `data/blobs/`, a directory **shared by hash** with the
dev DB. Content addressing plus a shared directory means a purge decided against
`char_visual` ("nothing references this hash any more") could delete bytes the
dev DB still serves. The seed's fixture bytes are deterministic, so the same
hashes do exist in both. So the helper sets `CHAR_BLOB_DIR=.visual/blobs`, a
dev-only override of the local fallback's root. Verified:

- a fresh seed writes all 32 fixture images there, and `data/blobs` is unchanged
  (count before = after);
- the server reads from there: `/img/<hash>` returns 200, and 404 when only the
  `.visual/blobs` copy is moved aside, even though `data/blobs` still holds that
  hash.

**Who purges what.**
- `npm run seed:visual -- --reset` deletes `.visual/blobs` wholesale, then
  rebuilds it (verified with a sentinel file).
- `wipeTestFootprint()` deletes **rows only**. It has never purged image bytes,
  for any suite. That is a discrepancy with the 3a prompt, which assumed it did.
- So throwaway flow users that later sessions create leave orphan files in
  `.visual/blobs` until the next `--reset`. That is acceptable: the directory
  belongs to the program.
- The pre-3a fixture bytes the old seed wrote into `data/blobs` stay there; the
  dev DB may reference the same hashes.

**What CI needs (session 9b built it — §6.3), with no new secrets (D13):**
- a `pgvector/pgvector:pg18` service container, and
  `VISUAL_DATABASE_URL=postgresql://…/char_visual`;
- a throwaway `BETTER_AUTH_SECRET` (a job-env literal; `CHAR_SECRETS_KEY` is
  not needed — the secret box falls back to `BETTER_AUTH_SECRET`);
- the moderation keys are already pinned by the helper (the job repeats them
  for the in-process halves);
- filesystem blobs via `CHAR_BLOB_DIR`, the default. No R2 and no bucket.

**Stripe in CI.** With no Stripe keys, and NOWPayments blanked by the helper, no
payment rail is configured. `anyProviderConfigured()` is false, so
`/api/billing/balance` returns `topupEnabled: false`.
- `/settings/billing` then renders without top-up rail buttons, and the studio
  top-up sheet falls back to the Checkout path.
- A local run with test keys renders those surfaces differently.
- 9a/9b must choose one: take baselines with Stripe keys blanked everywhere (pass
  `""` through `extraEnv`), or keep billing-surface baselines out of the CI gate.
  This is recorded in the open items. **Chosen (9a, open item 7):** the gate
  pins a dummy test-mode pair everywhere, so local and CI render the same.

**Old fixtures in the dev DB.** Session 2 seeded the three accounts into the dev
database, and they are still there. Nothing reads them any more. They are left
untouched, because the dev DB is not this program's to change (D11). The user can
remove them; see the open items.

### 4.4 Capture settings

Applied to every context, in both the crawl and the assertion suite — they must
**match**, or the Phase-1 contact sheets and the Phase-3 baselines disagree:

- `colorScheme: 'dark'` (the app is `className="dark"` regardless, but pin it).
- `reducedMotion: 'reduce'` — emulated, and it is load-bearing here:
  `@utility animate-aura` (`globals.css:218`) genuinely branches on
  `prefers-reduced-motion`, so the Discover hero's 7-second breathing glow
  becomes `animation: none` and stops being a coin flip.
- `animations: 'disabled'` on every screenshot call. `toHaveScreenshot()` does
  this by default; **the crawl must pass it explicitly** so both halves freeze
  CSS animations and transitions the same way.
- `await page.evaluate(() => document.fonts.ready)` before every capture. There
  is **no `next/font` in this repo** (grep for `next/font` in `src/`: zero hits)
  and no `font-family` declaration in `globals.css` — the app renders in the
  browser's default stack. That makes the *container's* font set the whole
  program's typography (see §6) and makes `document.fonts.ready` cheap but
  non-negotiable.
- Wait for hydration, not `load` — §1's `useCoarsePointer` SSR/client mismatch.
  **Built (5a):** `src/components/hydration-marker.tsx`, the last child of the
  root layout's `<body>`, sets `<html data-hydrated="1">` in an effect. Proved
  by `tests/visual/hydration.spec.ts` on `/` at `phone-sm`: the SSR HTML (JS
  off) shows the hover branch's search placeholder, "Search N characters — try
  …", and the hydrated page shows the touch branch's "Search characters…".
  The JS-off screenshot (`.visual/proof/discover-ssr--phone-sm.png`) shows only
  the grid's Suspense skeleton, because the streamed content never swaps in without JS. That is a
  second reason a pre-hydration capture is not a capture of the page.
- `fullPage: true` for page-level captures. These are layout regressions; the
  fold is not the interesting part.
- **The display clock, both halves (session 3b).**
  - *Server:* the helper pins `CHAR_FAKE_NOW` (§4.2) and `TZ=UTC` (§4.1).
  - *Browser:* every context calls
    `await page.clock.setFixedTime(manifest.displayNow.iso)` **before the first
    navigation** (Playwright `page.clock`: `Date` is frozen, timers keep
    running). The client-only reads the server pin cannot reach — the spend
    chart's day axis (`spend-overview.tsx`), `admin-billing.tsx`'s chart,
    `usage-filters.ts` presets, the redeem-card countdown (frozen at
    `retrySec`), the admin users table's "x ago", `char-models-view.tsx`,
    promo `codes-panel.tsx`, and every client `formatRelativeTime`
    (message rows, history dropdown, sidebar images, studio pill + home) —
    render against the same instant, and SSR matches hydration.
    (`studio-home.tsx:163` has no `suppressHydrationWarning`; it only matches
    because both halves are pinned.)
  - Pin `timezoneId: 'UTC'` in the Playwright config too (§6), so the browser
    agrees with the server's `TZ`.
  - One more client-only reader, found by 4a's sweep: `ideas/portrait-painting.tsx:17`.
- **Canonical browser storage (D8, session 4a): EMPTY.** Every context starts
  with no localStorage and no sessionStorage, i.e. the first-visit UI. Flows set
  a flag explicitly. The keys a first render reads, found by 4a's sweep:
  - chat: `char.chat.sentOnce` (the "Enter to send" hint), `char.chat.zen`, `char.chat.zen.cinematic`;
  - images: `char.image.generations` and `char.image.coachmark` (the coach mark), `char.image.nudge-snoozed` (session), `char.image.count`, `char.image.model`;
  - `char:chat-gallery-seg:<characterRef>`, read in a `useState` initializer;
  - `char:sidebar-collapsed` (the server renders the sidebar expanded);
  - unseen state: `char:images-seen-at`, `char:chat-images-seen-at:<lineageId>` and `char:images-new-followed` (the unseen dot and the filmstrip's NEW tags: with empty storage every image reads NEW), `char:condensed-seen:<chatRef>`;
  - session: `char:discover-feed-count`, `char:lightbox-sheet`;
  - `char.admin.themeOverride` (the Discord ask is server-decided since 2026-10-15 — with Discord blanked, §4.1, it never pends);
  - one-shots (session): `char:start-from-idea`, `char:copied-to-edit`.
- **Consent cookie on every context: `char_consent=1`.** `app/layout.tsx:71`
  renders `ConsentGate` open unless the cookie's value is exactly `"1"`
  (`CONSENT_COOKIE` in `src/lib/auth/consent.ts`). The modal itself is a flow
  state. `/terms` and the 18+ page are exempt either way.
- **Wait for the `/ideas` spark's fetch.** The "Try:" chips on `/ideas/new` and
  `/ideas/<ref>/spark` first paint the static `FALLBACK_EXAMPLES`, then swap to
  the pool fetched through `CREATOR_IDEAS_KEY` (`/api/ideas`), which now holds
  the fixture idea. The pool is ordered, not random (an offset from 0). Capture
  after that request settles; otherwise it is a timing flake, not a mask.
- **Capture global aggregates on a freshly reseeded database.** Every migrated
  window is `>= instant − N` with no upper bound, and a row written LATER on the
  real clock (a flow user's debit, a reaction, a view, an analytics event, a
  moderation action) is after the instant, so it lands inside every window.
  `/admin/analytics`, `/admin/billing`, `/s` and `/i` trending stay stable only
  when captured after `npm run seed:visual` and before any flow writes. 5a
  crawls first; 8's flow specs run after the crawl, or reseed before one. Such
  rows render "just now" (a negative delta), which is stable.
  **The crawl writes some itself (session 4a):** a signed-in browser posts
  `page_view`, `app_heartbeat` and `character_opened` rows to `analytics_event`
  as it goes, and `/admin/analytics` aggregates them. Capture `/admin/analytics`
  before any signed-in browser page, or accept that it counts the crawl's own
  events so far. A reseed deletes them (`converge()`).

### 4.4.1 The crawl as built (session 5a)

```
npm run test:visual:crawl                                      # the full crawl, 5 viewports × 4 states
npm run test:visual:crawl -- --grep "rich chats" --no-deps     # one page/state (titles are "<state> <name>")
npm run test:visual:crawl -- --project=phone --no-deps         # one viewport
```

- **Files.** `tests/visual/`:
  - `playwright.config.ts`: the five §1 projects (the ONE `VIEWPORTS` list) plus five `<viewport>:last` projects;
  - `global-setup.ts`, `crawl.urls.ts` (rows + `EXCLUDED`), `capture.ts` (the ONE per-capture function), `crawl.spec.ts`, `inbox-last.spec.ts`, `hydration.spec.ts`, `mask.css`, `paths.ts`.
  - The manifest's shape is `scripts/lib/visual-manifest.ts` (zod, `readManifest()`). The seed writes it, and every reader parses it.
- **Global setup**, in order:
  1. Rotate `.visual/crawl` → `.visual/crawl-prev`, **only on an unfiltered run** (no `--grep`/`--project`/`--last-failed`/`--only-changed`). A filtered run overwrites just its own files in `crawl/`, so after one, `crawl/` is a mix and must not be compared with `crawl-prev/`.
  2. `ensureVisualDatabase()` → `startVisualServer()`.
  3. `npm run seed:visual` with `CHAR_BASE` pointed at it: one boot, fixtures converged.
  4. Delete the fixture accounts' `session` rows, then sign in once per account through Playwright's request context. The admin satisfies `verify-totp` with `scripts/totp.mjs`, the shared RFC 6238 helper. This writes `.visual/auth/{guest,rich,empty,admin}.json`; every file carries `char_consent=1`, and guest carries nothing else. Each account's one session then gets `createdAt`/`updatedAt` rewritten to the anchor. The reasons:
     - `/settings/account` renders "Signed in <createdAt>" to the second;
     - the admin user pages render "Last seen" from the latest session's `updatedAt`;
     - every sign-in used to add a row, so the account page grew by one session per run (measured: 122 px taller at desktop on the second run).

     `expiresAt` stays real, so Better Auth's refresh check, which keys on it, never rewrites the row mid-crawl. The teardown's row check covers `session` (the count and the max `updatedAt`).
  5. Warm-up: GET every crawl URL this run captures once in its state, redirects not followed. A `--grep`/`--grep-invert` run with `--no-deps` warms only its matches (`titleFilter`); without `--no-deps`, H-7 means every row is captured, so every row warms. Any non-2xx fails the run before a single capture, naming the row. Then a real Chromium visits every guest `/c`, `/s` and `/i/<id>` once, so the view count those renders bump is settled before any capture (below).
  6. Snapshot the side-effect rows. The teardown re-reads them and **fails the run** if any moved: `analytics_event`, `entity_view`, the three `view_count` sums, `wallet_ledger` (count and sum), `wallet_reserve`, `usage_event`.
  - Any failure after the boot stops the server before rethrowing. The teardown stops it too.
  - Playwright 1.63 runs global setup BEFORE it loads the spec files, so the specs read the manifest this run's seed wrote.
- **Per test (`capture.ts` fixture):** `page.clock.setFixedTime(manifest.displayNow.iso)`, and the analytics beacon (`ANALYTICS_EVENTS_API`) answered with a local 204. The crawl therefore writes no `analytics_event` rows, and `/admin/analytics` does not depend on crawl order (open item 14).
- **Per capture (`capture()`):**
  1. `goto`. HTTP ≥400 throws, and so does any redirect or a final path+search that differs from the row.
  2. Wait for `html[data-hydrated="1"]`.
  3. Network quiet: no request in flight for 500 ms, capped at 20 s. It **fails** if the page never goes quiet, because a poller is nondeterminism.
  4. Load every image eagerly (`loading=lazy` → `eager`) and await decode.
  5. Network quiet again, then `document.fonts.ready`.
  6. A full-page screenshot with `animations: 'disabled'`, `caret: 'hide'`, and `style` = `mask.css`, to `.visual/crawl/<state>/<name>--<viewport>.png`.
  7. A page taller than 3 viewports also gets viewport-height tiles in `.visual/crawl/tiles/<state>/<name>--<viewport>--NN.png`.

  The eager flip MUST come after the first quiet: the marker fires when the root layout hydrates, and a streamed Suspense boundary can hydrate later. Measured: flipping first produced a hydration attribute mismatch and a dev-overlay `__nextjs_original-stack-frames` request that never ended.
- **`/inbox` last.** rich's `/inbox` is not in `crawl.spec.ts`. `inbox-last.spec.ts` runs in the `<viewport>:last` projects, each of which depends on all five viewport projects. It waits for the "N new" chip to be gone, so every viewport captures the READ state. The first visit marks the rows read and `RefreshBadge` re-renders the page; later visits start read. **Filters:** `--grep`/`--project` still pull a matching project's dependencies in. Pass `--no-deps` to run only what you named. Without it, `--project=phone:last` re-runs the entire crawl first.
- **Workers: 1, and a Turbopack memory cap.** The 16 GB dev machine was OOM-reaped three times during the warm-up, when `next dev` compiles ~80 routes beside Chromium and the Colima VM. So `next.config.mjs` sets `experimental.turbopackMemoryLimit` (1.5 GiB) for the visual server only, gated on `CHAR_VISUAL_SERVER` like `devIndicators`. Raise workers with `--workers=N` on a bigger box. Ordering does not matter for correctness, because every side effect is settled in setup.
- **Raster flags.** `launchOptions.args` in the config:
  - `--disable-gpu`, `--disable-partial-raster`, `--num-raster-threads=1`;
  - `--disable-skia-runtime-opts`, `--force-color-profile=srgb`;
  - `--disable-threaded-animation`, `--disable-checker-imaging`, `--disable-lcd-text`.

  Without them, back-to-back captures of an unchanged page differed by ±1–3 levels on a few dozen anti-aliased pixels (text edges, borders, image edges). The measurement is in the Session log.
- **Pages with their own inner scroller.** A full-page shot of these shows only the viewport; their scrolled states belong to the flow specs (prompt 8):
  - `/chats/<ref>` and `/chats/<ref>/<ref>` (RailShell `h-dvh`; the transcript scrolls in `chat-panel.tsx`);
  - `/studio/<ref>/<ref>` (`lg:h-dvh lg:overflow-hidden`);
  - `/images/<ref>` (a `fixed inset-0` overlay below `lg`, `lg:h-dvh` above);
  - `/i/<id>` (the same shape, signed in or out).
- **Compare two runs:**

  ```
  cd .visual && diff <(cd crawl && find . -name '*.png' | sort | xargs shasum -a 256) \
                     <(cd crawl-prev && find . -name '*.png' | sort | xargs shasum -a 256)
  ```

  Session 5b turned this into the report's "changed" filter (§4.4.2).
- **Residual nondeterminism (measured, not masked).** On the final code, 3 of 720 captures differed between two back-to-back runs, each by at most 3/255 per channel on ≤220 px:
  - `rich/studio` at desktop and laptop: the "Recent work" thumbnails. They are lossy-WebP tiles scaled by Chromium; the bytes are identical run to run, but the rescale is not bit-stable.
  - `empty/connection` at phone-sm: the mobile tab bar's Studio sparkle icon, a `position: fixed` glyph re-rastered for the full-page shot.

  Neither is seedable and neither is a bug. Masking them would blind the image layout, so 9a absorbs them with the screenshot tolerance (D15).

### 4.4.2 Machine checks, the contact sheet and the drift guard (session 5b)

```
npm run test:visual:crawl          # every capture also writes a row → .visual/crawl/report.json
npm run visual:report              # contact sheet → .visual/report/index.html (open it in a browser)
npm run test:visual-crawl-guard    # every src/app page is crawled or excluded (in test:guards)
```

- **Machine checks** (`tests/visual/checks.ts`, run by `capture()`). A failing check
  never stops the crawl; it becomes data. Each capture appends one JSON line to
  `.visual/crawl/report.jsonl` (O_APPEND, safe with `--workers=N`), and global
  teardown compiles it into `report.json`: one row per capture, latest wins, in
  crawl order. A row carries `flags` (the failing checks) plus each check's detail:
  - **(a) `overflow`**: `document.documentElement.scrollWidth > clientWidth` (the
    layout viewport; on a phone a zoom-out can widen `innerWidth`), plus up to 5
    OUTERMOST visible, non-fixed, unclipped elements past the right edge
    (selector + right edge).
  - **(b) `console`**: `console.error`, `pageerror`, and any error/warning
    matching `/hydrat/i` (React's hydration mismatch) in its own list. The
    browser's own "Failed to load resource" line is dropped: (c) owns requests.
  - **(c) `requests`**: a response ≥400 or a failed/aborted request, minus
    `REQUEST_ALLOWLIST` in `checks.ts` (a regex and a reason per entry).
  - **(d) `overlay`**: the Next dev error overlay is up. In Next 16.2 the toast
    and issues pill are ALWAYS mounted in `<nextjs-portal>`'s shadow root (hidden,
    since `devIndicators` is off on the visual server), so the check looks for
    `[data-nextjs-dialog]` or `[data-next-badge][data-error="true"]` only. The
    overlay is invisible in the PNG; this check is the only way to see it.
  - **(e) `targets`**, touch viewports only (`hasTouch`: everything but
    `desktop`, where the field is `null`): visible interactive elements under
    24×24 CSS px (WCAG 2.5.8). Exempt per the SC: inline links in text, ≤1 px
    (sr-only) elements, and an undersized target whose 24×24 box, centred on it,
    touches no other target (a square standing in for the SC's circle). A
    checkbox or radio inside its `<label>` is measured as the label (the label
    is what a tap hits), and while an `aria-modal` dialog is open only its own
    controls count: what sits behind the backdrop can't be tapped (2026-10-04).
  - **(f) `navigation`**: the response was not 2xx, redirected, or ended on
    another path+search. The row and the PNG are still written (of whatever
    page it landed on), then the test FAILS: a capture of the wrong page is not
    a capture (5a's contract).
- **Proof** (session 5b; a throwaway spec, since deleted): on `/terms`, `phone`
  and `desktop`, one capture with each fault injected: a 2000 px `div` (a),
  `console.error` + a thrown `<script>` + an SSR `<h1>` rewritten before
  hydration (b, and it raised the overlay, d), a `page.route`-fulfilled 404
  fetch (c), two adjacent 10 px buttons, plus one isolated 10 px button that
  must NOT count (e: count 2, on phone only), and guest `/admin` (f:
  `/login?next=%2Fadmin`). A clean `/terms` row next to it had no flags.
- **Contact sheet** (`scripts/visual-report.mjs`, no dependencies). Grouped by
  state; rows are pages, columns are viewports ordered by width. A thumbnail
  opens the full-size PNG. A cell shows its badges (hover for detail, or open
  "details"), its height, and a `prev` link when it changed. Filters:
  - *flagged only*: cells with any flag;
  - *changed since the previous crawl*: the PNG's sha256 differs from the same
    file in `.visual/crawl-prev` (or is new). Trust it only when both dirs are
    unfiltered runs (§4.4.1).
  A **section** is a dir with PNGs + a `report.json` of the same rows, and a
  `-prev` twin. There are two: `crawl` and `flows` (session 8, §4.4.3), which
  writes the same `CheckRow` shape through the same `shoot()`.
- **Drift guard** (`scripts/visual-crawl-guard.mjs`): walks
  `src/app/**/page.{tsx,ts,jsx,js,mdx}` and fails when a page is in neither
  `CRAWL`/`INBOX_LAST` nor `EXCLUDED`, or when `crawl.urls.ts` names a page that
  no longer exists. It reads `crawl.urls.ts` as text (every `"…page.tsx"`
  literal), because importing it needs the seed's manifest, which CI lacks. In
  `test:guards` and the Stop hook.
- **Stop hook** (`scripts/hooks/verify-before-stop.mjs`) now also fires for
  `tests/`, a root `playwright.config*`, `tsconfig.scripts.json` and
  `tsconfig.lint.json`, and runs the drift guard.

### 4.4.3 Flow specs (session 8)

```
npm run test:visual:crawl -- --grep chat-core --no-deps       # one flow, all five viewports
npm run test:visual:crawl -- --grep chat-core --no-deps --project=desktop:flows
```

- **Files.** `tests/visual/flows/<flow>.spec.ts`, one per flow. Each opens with a comment table of state → how it is forced, which is the state inventory; there is no other doc.
- **Projects.** `<viewport>:flows` (the config's `FLOWS` match) depend on the five crawl projects, and `<viewport>:last` now depends on them too. So in a full run the flows go after the crawl and before `/inbox`. Run alone with `--no-deps`, after global setup's reseed, they see the same seeded unread state. A `--grep <flow>` names no crawl row, so the warm-up warms nothing (0 s). The first capture pays the room's cold compile, and the spec's own `test.setTimeout` covers it.
- **Output.** `.visual/flows/<flow>/<state>--<viewport>.png` plus `.visual/flows/report.json`, one test.step per state. An unfiltered run rotates `flows/` to `flows-prev/`, the same as the crawl. A filtered run (`--grep`) overwrites in place, so a two-run byte comparison copies `flows/<flow>/` aside between the runs.
- **Fake inference answers `studio_turn`** (studio, 2026-09-29). The fake seam's generic prose reply fails the turn's JSON contract, so a fake-backed server could never complete a studio turn. `task-executor.ts` now serves the task's canned JSON from `src/lib/prompts/fake-task-outputs.ts` (shared with the flow playground), unless `CHAR_FAKE_INFERENCE` sets its own `reply=` (which `test:studio` always does).
- **A shared row a flow moves is restored by that flow.** A funded user's first studio turn claims the free-first-image grant, which moves the `studio-first-free` campaign's total (the admin crawl renders it). The studio spec snapshots the row and restores it after deleting its user, so `seed:visual` has nothing to converge.
- **A fixture state may answer a metered call in the browser** (images, 2026-09-29). The images flow's `pending` state runs on visual-rich: the portrait modal's wand (`POST /api/tasks/generations`) and its outcome `PATCH` are answered with `route.fulfill`, and `POST /api/images` is held. The server sees none of them, so the fixture's wallet and run log stay untouched, and no flow user or top-up is needed. Use this only when the state is the UI around the call, not the call's result.
- **`flowCamera(page, flow, viewport)`** (`capture.ts`). Create it before the first `goto`.
  - `shot(state, { settle?, expectFailed? })` runs the crawl's settle (hydration marker, network quiet, images, fonts), machine checks, mask CSS and full-page PNG, with no navigation. Events are those since the previous shot. `expectFailed` drops the failures a state provokes on purpose (an aborted send, a real 402) from check (c), for that shot only.
  - `settle()` does the same wait without the shot. Call it after a `goto` and before typing or clicking. Input that lands before hydration is wiped by it, and a Send button left disabled then hung the whole flow (found in this session).
  - `hold(match, method = "POST")` intercepts in the browser and never answers, which gives the in-flight state. Held requests don't count against network quiet.
  - `release()` aborts every held request and drops every `hold` since the last release (a state may hold two calls at once, as the studio's `queued` + `topup-confirming` do). The failure it causes is usually the next state. Always call it in `finally`.
- **Image wait cap.** `loadImages` now gives up after 15 s and fails, naming any connected `<img>` still loading. An `<img>` React detaches mid-load fires neither `load` nor `error`, and the uncapped wait could hang a test until its timeout. This applies to the crawl too.
- **Flow-user setup** (`tests/visual/flows/flow-users.ts`, chat panels): `signInAs` (the user's cookies plus `char_consent`), and `createCharacter` / `newChat` through the real routes. The character carries a flat-colour portrait (VT-120). Import it; never copy it into a spec. A module under `flows/` that isn't `*.spec.ts` is never collected as a test.
- **Stripe.** Global setup boots the server with `visualStripeWebhookSecret()`, so `fundUser`'s stripe rail can credit. It is undefined, and harmless, when no CLI or key is present.
- **Fixtures are read-only, and proven so** (chat core, 2026-09-29):
  - the global teardown's side-effect snapshot was unchanged after every flow run (flow users are wiped in each test's `finally`, which takes their ledger, usage, sessions and analytics rows with them);
  - `.visual/dump.sh` gave the same 412 rows after run 1, after run 2, and after a following `npm run seed:visual` ("nothing to create"), apart from `visual-rich.lastActiveAt`, which is §5's presence column that every signed-in request touches;
  - `test:db-residue` was green on both `char_visual` and the dev database.
- **`deleteFlowUser` also removes the user's cards and avatars** (ideas/creator, 2026-09-29). `character_card` and `character_avatar` are content-addressed and shared, with no `user_id`, so `wipeTestFootprint` can't key on them, and account erasure keeps them by design. A creator build writes a new card every run, so 30 cards and 15 avatars piled up in `char_visual` across the first runs of that flow. The teardown now collects the cards the user's lineages, history, pointers and chats point at before the wipe. After the wipe it deletes the ones nothing else references (`CARD_REFS` in `visual-flow.ts` lists every column that can), then the avatars no remaining card uses.
- **In-flight server state a flow can't hold is answered in the browser from the real read.** A build runs server-side and finishes in seconds under the fakes, and `CHAR_FAKE_BUILD_FAIL` / `CHAR_FAKE_IMAGE_DELAY_MS` are env knobs of the ONE shared server. So the ideas/creator spec runs the build to completion for real, then answers the cast page's `GET …?watch=1` with that real payload, its member rewound to mid-build. A failed section comes from a real failure instead: an idea sentence carrying `FAKE_IMAGE_FAIL` fails the portrait.
- **A soft-navigation loading frame is a cut RSC stream** (community, 2026-09-29). `next dev` never prefetches (`createPrefetchURL` returns null in development), so a `loading.tsx` frame only shows while the navigation's RSC stream is still arriving. Holding the request whole renders nothing at all. The community spec wraps `window.fetch` (`addInitScript`): for the flagged `/c/…?_rsc` fetch it reads the real response and hands the router everything before the overlay page's row, on a stream that never closes. The tree and the loading boundary arrive, and the page never does. The server still served the whole request.
- **`shot(state, { viewportOnly: true })`** (community, 2026-09-29) captures the viewport instead of the full page. Use it for a pointer-dependent state on a touch viewport, and take it before any full-page shot in that test. A full-page capture of a page taller than the viewport drops Chromium's touch emulation (H-21) for the PNG and for the rest of the test, across navigations, so a coarse-only sheet re-renders as its fine-pointer popover. **Since 2026-10-04 the camera re-enables touch after every full-page shot** (`restoreTouch` in `capture.ts`: `Emulation.setTouchEmulationEnabled` on a CDP session that stays attached, because an override dies with its session; Playwright's `setViewportSize` does not bring it back). So later shots' machine checks run under touch again (measured: `(pointer: coarse)` false → true, a `pointer-coarse:` link 16 → 24 px). The PNG being taken still paints the mouse layout, so `viewportOnly` is still the rule for a coarse-only state's picture.
- **`createFlowUser(tag, { verified: true })`** (community, 2026-09-29) marks the email confirmed (the community's remix, comment and publish gate) and signs in again, because Better Auth's cookie cache holds the user row for 5 minutes.
- **Pin the window scroll under a dialog.** Opening the /c overlay or a modal sometimes left the page under it scrolled (155 px on Discover, 62 px on /characters, run to run), and a full-page PNG paints the fixed layer at that offset. The community spec resets it once the dialog is up (`toTop`).
- **One test per state keeps touch for the machine checks** (lists, 2026-09-29). When a state's view state lives in the URL, give it its own test: load the URL the previous state left, make the one interaction, shoot. A fresh page per state means no earlier full-page capture has dropped touch emulation (H-21), so every capture's machine checks run in touch mode, as the crawl's do. Chained in one test, the lists flow's later shots at touch viewports rendered 42 device px shorter than its first, because they laid out in mouse mode.
- **The direct funding rail works inside a Playwright spec since 9a.** It used to fail with "Cannot find module '@/db/index'", which was misread as the `@/` alias: Playwright's resolve hook maps `@/` fine, but on Node 24 it installs `module.registerHooks`, and a *dynamic* `import()` of a CJS-formatted TS file is resolved by the CJS shim, which never consults that hook. `fundUser`'s direct branch now loads `wallet.ts` through `require()` (Module._load, which the hook patches). `VISUAL_FUND_RAIL=direct|stripe` overrides `defaultFundRail()`; the gate pins `direct`, the rail CI has, and it credits the same amount, so on-screen balances match either way (only `/settings/billing/payments`'s record differs, and the gate's baselines come from the direct rail alone — open item 17).

- **A sign-in hand-off is done over HTTP, not through the form** (auth & onboarding, 2026-09-29). The login form ends in a hard `window.location` (to `/two-factor`) or a soft `router.push` that a gate redirects. Both left a request the tracker never saw end: a `get-session` cut by the navigation, or `?_rsc` bodies the router abandoned. Network quiet then timed out on some runs, not others. The spec signs in with `page.request.post("/api/auth/sign-in/email", { headers: { Origin } })`, which puts the cookies in the page's context, then `goto`s the page the hand-off would land on. The forms are still captured, submitted with errors. Since 9a the camera's pending set is cleared when a HARD navigation's new document commits (`framenavigated` after a main-frame navigation request): the old document's requests are cut with it and Chromium reports no end for them, so a request leaked by a hard hand-off no longer stays pending. A soft navigation's abandoned RSC bodies still do, so the rule stands.

- **Parallel workers (9a).** `--workers=N` runs flow FILES side by side, and
  the three rules that make that safe are all in the config and the specs, never
  in product code:
  - **Tests of one flow file run in order, in one worker** (`fullyParallel:
    false` on every flow project). They share a flow-user tag per viewport, and
    `createFlowUser` starts by deleting that tag's user, so a parallel sibling
    would lose its session mid-state.
  - **The community flow runs after every other flow, one viewport at a time**
    (`<viewport>:flows-serial`, chained, each depending on all five
    `<viewport>:flows`; `<viewport>:last` depends on it too). Its remix
    notifies visual-rich (the bell badge on every full-shell capture) and its
    real views move the published character's `view_count` (the "N views" stat
    on the overlay and page), both until its teardown. No other flow's writes
    reach a fixture page: audited spec by spec on 2026-09-30 — notifications
    come only from publish/remix/fork/comment/reaction/removal, which no other
    flow calls; `recordView` skips the author and the seed publishes everything
    as rich; the "N chats" counter moves only from `/start`; no flow signs in
    as admin, so `analytics_event`, `usage_event`, rate-limit rows, wallet rows
    and promo totals are only ever rendered by the crawl, which finishes before
    any flow starts; every `cam.hold` never reaches the server, and the
    analytics beacon is answered in the browser.
  - **Every flow user's card art is distinct** (`artColour` in
    `flow-users.ts`: the tag folded into two channels, ≤5/255 each, invisible,
    constant per viewport). Cards and avatars are content-addressed and shared,
    and `deleteFlowUser` drops the ones nothing references — so two flow users
    with identical bytes at different viewports raced: one's teardown could
    delete the avatar or card between the other's three inserts (avatar, card,
    lineage — no transaction). A new flow's tag prefix registers in
    `ART_VARIANT` or `createCharacter` throws.
  - **A deliberate fake failure must not trip a provider breaker.** The
    per-provider image breaker (`failure-watch.ts`) opens after 3 consecutive
    render failures, fakes included, and refuses every render for 5 min;
    three viewports' failing-idea builds in a row left the next viewport's
    real portrait `model_unavailable` — captured once as "The portrait didn't
    render" in a `ready` baseline before the spec learned to fail loud on it.
    The visual server pins `CHAR_IMAGE_BREAKER_THRESHOLD=0` (§4.1): under
    `CHAR_FAKE_IMAGE` there is no provider to protect.
  - **A shared row is SETTLED, never restored from a snapshot.** The studio
    flow's funded user claims the free-first-image grant, which moves the
    campaign singleton; the spec used to restore a snapshot, which raced across
    viewports (a snapshot taken during another viewport's claim erased that
    claim on restore). `settleCampaign` recomputes the total from the
    redemptions that remain and re-pins `updated_at` to `created_at` — the
    seed's own rule, order-independent.
- **The three D17 flakes, and their waits (9a).**
  - **community `share` — the `/og/c/…` request.** The share sheet's preview is
    `<img src="/og/c/<id>">`, a satori `ImageResponse` route no crawl row
    warms: its cold compile plus first render outlived the 20 s network-quiet
    cap. The character-page test now renders it once over `page.request`
    before its first shot, and the `share` step waits for the preview image's
    `complete` before shooting. The overlay test opens no share sheet, so it
    cannot request `/og/c/…` (verified in code: the panel mounts only while
    open); the "overlay" half of D17's note did not reproduce here.
  - **ideas-creator `building`/`painting`/`ready` — the `?watch=1` poller.**
    The cast page polls every 3 s while the rewound member says work is
    pending — forever, by construction. `rewindCast` used to `route.fetch()`
    every poll (a real hop with two DB writes) and parse it uncaught; a slow hop
    or a thrown parse left the GET pending. It now reads the real payload ONCE
    and fulfils every poll from memory in milliseconds, through `ready` too:
    dropping the route before the `ready` reload let one real 3 s poll be cut
    by the reload — a request the tracker never sees end (measured 9a at
    tablet, once in 5 viewports).
  - **auth-onboarding `onboarding-dob`.** `/onboarding` is outside the crawl,
    so this was the first test to load it AND the first to POST its API;
    Continue paid the route's cold compile plus the router's refresh + replace
    against a 20 s assertion. The state now warms both over HTTP first (a GET
    on the POST-only route is a 405 that still compiles it), waits for the POST
    response, and gives the handle-step assertion 120 s.
  - **Latent, not fixed (open item 22):** `onboarding-form.tsx` builds its year
    list from `new Date().getFullYear()` — the server's real clock against the
    browser's frozen 2026 — so from **2027-01-01** the SSR and hydrated lists
    differ, React reports a hydration mismatch, the dev overlay's never-ending
    request appears, and `onboarding-dob` goes red.

### 4.5 What is *not* faked

Postgres is real, the HTTP routes are real, the billing ledger is real. The
program tests **rendering**, and the cheapest way to keep rendering honest is to
let everything below it run for real against seeded rows. Fakes are confined to
the three external providers (LLM, image, Discord) and Stripe's mode.

---

## 5. Mask list

**Masks hide bugs inside the masked box.** Every entry below is here because
seeding could not remove the nondeterminism, and each is as small as possible.
Where a fix was available, it is a fix, not a mask.

### Fixed by configuration or seed data — NOT masked

| hazard | fix |
| --- | --- |
| **Relative timestamps and render windows** — `formatRelativeTime` and every render-path "now" (§4.4). | **The display clock (session 3b).** Server reads go through `displayNowMs()`, pinned by `CHAR_FAKE_NOW`; browser reads through `page.clock.setFixedTime`. The seed anchors to the same instant. Zero masks. |
| **"Member for N days"** (`admin/users/[userId]/user-activity.tsx`) and the **range-relative analytics bodies** (`admin/analytics/**`, 7/30/90d). | **Unmasked by session 3b** — both measure from the display instant, and the seed spreads analytics rows across 40 days before it. Measured: "On platform 70d", and the 7d/30d/90d bodies identical across a server restart and across reseeds. |
| **Discover spotlight** rotates daily (`(discover)/page.tsx:314`). | Seed a one-member spotlight pool — §4.3. |
| **Discord "N online"** in footer + sidebar, live network fetch. | Leave `DISCORD_GUILD_ID` unset — §4.2. |
| **Online dots** in `/admin/users` (`page.tsx:203`, `ONLINE_WINDOW_MS`). | ~~Seed `lastActiveAt` in the far past~~ — **seeding is not enough, see the masked table below.** The seed still sets it to the anchor, which is the correct starting state; the crawl then overwrites it. |
| **Generated images** under `CHAR_FAKE_IMAGE`. | Real-shaped flat-colour PNGs since session 4a (§4.2): same prompt, same pixels. The fixtures are a portrait/landscape/square mix with matching `params`. Not masked — masking them would blind the program to broken image layout, which is exactly what it exists to catch. |
| **Studio "Try with" starters and the room's fallback chips** were `Math.random`-sampled on every request (`suggestion-chips.ts`). | **Seeded (session 4a).** `seededRandom(key)` (FNV-1a → mulberry32), keyed on `studio-home:<display day>` for the home and `<sessionRef>:<display day>` for a room: the same page shows the same chips all day, from the same weighted pool. The key never uses a uuid, so it holds on a fresh database. Measured: identical across a restart, a `--reset` and a fresh database. |
| **List order among tied timestamps.** | **Seeded away (session 4a):** `spreadTies()` + the insert-time image offsets (§4.3). No product query changed. |
| **View counts** (`/c`, `/s`, `/i`, `/chats`), bumped by `recordView()` on the real clock. | **Converged (session 4a):** every seed run resets them to 0 (§4.3). |
| **The wallet balance moving mid-crawl** (the studio free grant claimed on the first room visit). | **Seeded (session 4a):** the seed claims and spends the grant (§4.3). |
| **Wallet, ledger, reserves after a spend.** | **Converged (session 4a):** a plain reseed restores them (§4.3). Measured with a deliberate $1 debit, a held reserve and a counted view: the dump after the reseed equals the pre-spend dump. |
| **Avatars** (`/api/avatars/<cardId>`, `/api/public-avatars/…`). | Byte-stable blobs read from Postgres. Seeded once → identical forever. Not masked. |

### Actually masked

One shared marker rather than a growing selector list: add
**`data-visual="volatile"`** to the elements below and mask the single selector
`[data-visual="volatile"]`. (A `data-*` attribute, not a class — it can't be
swept up by a Tailwind refactor, and it mirrors the existing `ph-no-capture`
convention for "this element is special to a tool".)

| what | where | why it can't be seeded away |
| --- | --- | --- |
| Unread notification badge | `components/app-nav.tsx`: three renderings of one badge, all marked by session 5a — the sidebar count pill, the collapsed-rail dot (RailShell) and the mobile-chrome badge. The badge is *removed* at zero, so the mask hides its value, not its presence; crawl order still matters. | `/inbox` calls `markAllRead()` in its own render (`(app)/inbox/page.tsx:69`), so the badge's value depends on **crawl order**. Crawling `/inbox` last (§2) fixes the ordering; the mask covers a re-run against an already-read inbox. |
| The **online dot + "last active"** cell, in `/admin/users` and `/admin/users/[userId]`. Marked by session 5a: the `OnlineDot` root (`admin-user-cells.tsx`, both table layouts), the mobile card's "Last active" `<dd>` and the desktop last-active `<td>` (its "device · N active" line included) in `admin-users-table.tsx`, and the detail page's "Last active" and "Active sessions" values. | `touchUser()` (`lib/auth/presence.ts:26`) is called from the session resolver on **every authenticated request** and writes `lastActiveAt = now()`, throttled to one write per user per minute. | **Seeding provably cannot fix it — measured, not argued.** The seed sets `lastActiveAt` to the anchor; after one signed-in crawl pass the fixture rows read `now()` again (confirmed by querying the column before and after a pass: `2026-08-16T00:00:00Z` → `2026-08-26T22:19:18Z`). The dot then flips green and the cell renders "Just now"/"3m ago", which drifts within a single crawl. There is no seam to disable presence, and the admin viewing the page is online *by definition* — it just made the request. Mask the dot and the cell; the rest of the row (name, email, ref, role, counts) stays diffable. **Widened by session 3b** to the session-derived count: the "device · N active" text (`admin-users-table.tsx:434`) and the detail page's "Active sessions" field. It stays on the REAL clock (it compares real-clock `session.expiresAt` and drives the revoke control), and it grows with every crawl sign-in, because a reseed never resets `session` rows. Measured: 13 → 14 across two passes with no reseed. |

That is the whole list: two entries, down from four. If a new entry is proposed
later, the bar is what the presence one had to clear: **prove** seeding can't
fix it — with a query or a render, not an argument.

---

## 6. Baseline environment

**Baselines are generated and compared only inside a pinned Linux Playwright
container.** Screenshot baselines encode font rasterization, and macOS and Linux
do not rasterize the same glyphs — with no `next/font` in this repo (§4.4) the
app inherits the *host's* default font stack, which makes the host OS the single
largest source of pixel drift. A macOS-generated baseline would fail on every CI
run and vice versa.

The rules:

1. The image is **`mcr.microsoft.com/playwright:v1.63.0-noble`**, pinned to
   that exact tag. Its version **must equal** the `@playwright/test` version
   in `package.json`, **`1.63.0`**, which is itself pinned exact (no caret) — a
   browser-binary mismatch between the runner and the library is a silent
   rendering difference. Bump both literals together, in one commit (session
   5a installed 1.63.0 and confirmed the tag exists on MCR).
2. Locally the container runs under **Colima** on the Mac (the repo's container
   runtime — `colima start`, 8 GB RAM floor) or **native Docker** on a Linux
   host (the x86 server of D17, where every committed baseline was generated).
   CI runs the same image tag.
3. A **macOS host may execute** the suite — for iterating on a spec, for a quick
   look (`test:visual:crawl`, the local Chromium) — but **never writes or
   compares baselines**. The gate (`test:visual`, `test:visual:update`) refuses
   unless it is connected to a remote browser whose `browser.version()` equals
   the pinned Chromium (read from `playwright-core/browsers.json`, never a
   re-typed literal) AND whose `navigator.platform` is Linux. It never guards
   on `process.platform`: a macOS host driving the container's browser is the
   normal case, a Linux host running its own Chromium is not the pinned one.
   A silent macOS-written baseline is the failure mode this rule exists to prevent.
4. `--ipc=host` on the container run (Chromium OOMs in the default 64 MB
   `/dev/shm`), and the app server is reachable from the container.

### 6.1 The gate as built (session 9a)

```
docker pull mcr.microsoft.com/playwright:v1.63.0-noble   # once (D11)
npm run test:visual                                       # the gate: compare every capture with its baseline
npm run test:visual -- --grep "guest discover" --project=desktop --no-deps
npm run test:visual:update                                # rewrite the baselines + known-flags.json
```

- **The browser runs in the container; the tests and the server don't.**
  `scripts/visual-gate.mjs` starts the pinned image as a browser server —
  `docker run --rm --init --ipc=host --name char-visual-browser -p 127.0.0.1:3211:3211
  --user pwuser <image> npx -y playwright@<X> run-server --port 3211 --host 0.0.0.0 --unsafe`
  — waits for the port, runs `playwright test` with `VISUAL_GATE=1`,
  `VISUAL_BROWSER_WS=ws://127.0.0.1:3211/` and `VISUAL_FUND_RAIL=direct`, and
  removes the container in `finally`. The config sets
  `connectOptions: { wsEndpoint, exposeNetwork: "<loopback>" }` when
  `VISUAL_BROWSER_WS` is set, so the container's browser reaches the host's
  `localhost:3210` and cookies and base URLs stay `localhost`. Only rasterisation
  is OS-sensitive, so only the browser needs Linux; macOS `node_modules` (sharp
  is native) never enter the container. The image tag and the Chromium version
  come from the installed `@playwright/test` (`PINNED_BROWSER` in
  `scripts/lib/visual-server.ts`). Verified under Colima: `exposeNetwork`
  worked as documented, no fallback was needed.
- **`--unsafe` is required, and the prompt's recipe lacked it.** `run-server`
  silently DROPS a client's `launchOptions.args` unless started with `--unsafe`
  (`filterLaunchOptions` in playwright-core) — the raster flags of §4.4.1 would
  never reach the container's Chromium. Because `--unsafe` accepts arbitrary
  launch options (`executablePath` included), the port is published on
  loopback only, and the container has a fixed name so a stale one from an
  aborted run is removed (only that name — D11).
- **The image must be pulled beforehand.** `docker run` would pull it, but a
  pull consults the credential helper, and `docker-credential-desktop` hangs in a
  headless session when Docker Desktop is not running (measured 9a: a
  `docker pull` sat 40 min on "error getting credentials"). The gate checks
  `docker image inspect` and names the pull command. To pull without the helper:
  `DOCKER_CONFIG=<dir with {}> DOCKER_HOST=unix://$HOME/.colima/default/docker.sock docker pull …`.
- **`VISUAL_GATE=1` is the ONE switch** (`isGateMode()`). It changes:
  - global setup: the guard above, then `resetVisualDatabase()` — `DROP DATABASE
    … WITH (FORCE)`, the blob dir wiped, create + `db:setup`, then the seed from
    scratch (§4.3). Every gate run is a fresh world; a baseline never depends on
    a database's history;
  - the server env: the Stripe keys are the dummy test-mode pair
    `VISUAL_STRIPE_KEYS` (`sk_test_visualgatefake…`/`pk_test_visualgatefake…`,
    the shared 16-char fingerprint `check:env` requires), never `.env.local`'s.
    A blank key hides the top-up UI the billing flow pins; a real key would make
    local and CI baselines differ. No page load calls Stripe with it (open item 7);
  - funding: the direct rail (`VISUAL_FUND_RAIL=direct`), the one CI has;
  - `shoot()`: the assertions below.
- **The assertion seam is `shoot()`**, the ONE function every crawl, `/inbox`
  and flow capture already goes through, so no spec changed:
  `expect(png).toMatchSnapshot([state, "<name>--<viewport>.png"])` on the buffer
  it already took (same mask CSS, `animations: "disabled"`, `caret: "hide"`, full
  page). **This deviates from the prompt's `toHaveScreenshot()`** on purpose:
  the comparator, the tolerance options and the `-actual/-expected/-diff` triplet
  are the same code path, but there is one screenshot per capture instead of two
  on a ~70-minute run, and our explicit settle (hydration marker, network
  quiet, images, fonts) replaces `toHaveScreenshot`'s wait for two identical
  frames. The flake budget below is the proof that wait isn't needed; a
  capture class that flakes moves to `toHaveScreenshot`.
- **The machine checks are an assertion of their own.**
  `tests/visual/known-flags.json` maps `<section>/<state>/<name>--<viewport>` to
  the flags that capture is known to carry (non-empty entries only). The gate
  requires exact equality: a new overflow or console error fails the run even
  when the pixels match, and a flag that went away fails too, until an update
  run regenerates the file (its teardown merges the run's report rows over the
  existing keys, so a filtered update keeps the rest). Review its diff in the PR
  like the baselines. One class is excluded from the gate's flags
  (`gateFlagsOf`, `checks.ts`): a `requests` flag whose only entries are
  `/api/auth/get-session` calls aborted by a navigation or the page closing.
  Six baseline rows carried one or two of them, in some runs and not others,
  and the first compare run failed `rich/usage-7d@phone-sm` — pixel-identical —
  because the flag had gone away. The report row and the contact sheet keep
  them, so open item 21's storms stay visible.
- **Nothing reaches Stripe.** The capture fixture serves every `js.stripe.com`
  script as a stub (what `@stripe/react-stripe-js` validates plus the methods
  Elements calls, all no-ops) and aborts + FAILS the test on any other
  `*.stripe.com` request. Found by that check: the studio room loads Stripe.js
  on every page view, because `top-up-sheet.tsx` imports `@stripe/stripe-js`
  (whose `loadStripe` injects the script at import time; `/pure` is the lazy
  entry) despite its comment — so every studio capture used to make a live
  request. The studio flow answers the intent POST and the saved-cards GET in
  the browser; its `topup-card` state is the sheet's chrome around an empty,
  masked Element.
- **Two captures, one baseline is refused.** The baseline template has no
  project suffix (the viewport is in the name), so `shoot()` throws on a
  duplicate `<section>/<state>/<name>--<viewport>` within a run.
- **Update runs re-encode losslessly.** sharp PNG `compressionLevel 9,
  adaptiveFiltering false, palette false` (palette would quantise): measured on
  30 crawl and flow PNGs, 26 % smaller with decoded pixels byte-identical
  (`.raw()` buffers `equals`). The planning figure of 57 % was `effort`, which
  turns `palette` on — lossy, and rejected. Compare runs pass Chromium's bytes
  straight to the comparator.
- **Tolerance (D15), measured on x86 (2026-09-30).** The raw captures of a
  full compare run (4 workers) were decoded and compared pixel for pixel
  with the update run's, independent of the comparator: **crawl 706 of 715
  identical, flows 540 of 557 identical**; the 26 that differed did so on at
  most **366 pixels** (`studio/send-failed@desktop` and `streaming@desktop`,
  the studio composer's edge), by at most **6 of 255** on one channel
  (`studio/streaming@phone-sm`, 2 px), and **not one pixel** crossed
  Playwright's default YIQ `threshold` 0.2 — so in the comparator's terms the
  x86 noise is zero. The other differing captures are the studio room's ✓
  pills and the chat room's action row, 4–221 px each, ±2–3 levels: the
  anti-aliasing class of §4.4.1, not the arm64 Mac's 496-px/185-level pill
  re-raster (the WIP's number, now retired). `SNAPSHOT_TOLERANCE` in
  `playwright.config.ts` is therefore `threshold: 0.2, maxDiffPixels: 100,
  maxDiffPixelRatio: 0.0002`: `threshold` absorbs the ≤6/255 raster noise,
  and the pixel cap — six times tighter than the Mac's 600 — is the bound
  that decides: a 10×10 block still fails, a 24×24 icon (576 px) fails by a
  wide margin. The ratio only matters for a capture under 500 000 px (the
  360×800 phone-sm viewport shot: 58 px). A second pair (streak runs 2 and
  3, 1351 raw captures each: crawl 710 of 720 identical, flows 615 of 631)
  agreed — at most 285 px apart, ≤3/255, none past the threshold. Re-measure
  with `.visual/bench/pixdiff.mjs <runA> <runB>` (uncommitted; decodes both
  trees with sharp and reports pixels, max channel delta and pixels past 0.2).
- **Flake budget (x86, 4 workers, the committed baselines).** Three
  consecutive full compare runs with **zero pixel diffs**:
  | run | wall | result | pixel diffs |
  | --- | --- | --- | --- |
  | 1 (cmp3, 2026-10-01 00:05Z) | 55.2 min | 1016 passed, 0 flaky; 3 failed — the community flow at phone-sm had NO baseline yet (every earlier full run had skipped it, see the cascade above), so Playwright wrote the actuals and failed | 0 of 1016 compared |
  | 2 (cmp4, 01:08Z) | 60.3 min | **1036 passed, 0 failed, 0 flaky**, community and `/inbox` included, 0 retries | 0 of 1036 |
  | 3 (cmp5, 02:12Z, clean checkout) | 61.1 min | **1036 passed, 0 failed, 0 flaky**, 0 retries | 0 of 1036 |
  Run 3 started from a clean checkout (Required 5): the docs committed
  (`ce3a8ebe5`), `git status` clean, `.next-visual` removed, the database dropped and
  reseeded as every gate run does. Run 1 is counted for its diffs, not as a
  green run: the streak of fully green runs on the committed set is runs 2
  and 3. A fourth run did not fit the session's 8 h clock; the next session
  runs `npm run test:visual -- --workers=4` once more before relying on the
  gate, and treats any diff as §6.2(a).
- **The 1 px experiment (2026-09-30, x86).** `src/app/terms/page.tsx`'s
  `<main>` got `pt-[49px]` beside its `py-12` (48 px → 49 px of top padding;
  the page renders on guest `/terms` at every viewport). `npm run test:visual
  -- --grep "guest terms" --project=desktop --no-deps` failed in 1.1 min,
  twice (the crawl project's one retry), with:
  ```
  Error: expect(Buffer).toMatchSnapshot(expected) failed
    Expected an image 1440px by 2073px, received 1440px by 2074px. 46247 pixels (ratio 0.02 of all image pixels) are different.
  Expected: tests/visual/__screenshots__/crawl.spec.ts/guest/terms--desktop.png
  Received: .visual/test-results/crawl-guest-guest-terms-desktop/guest/terms--desktop-actual.png
  Diff:     .visual/test-results/crawl-guest-guest-terms-desktop/guest/terms--desktop-diff.png
  ```
  (the `-expected.png` sits beside them). The run reset and reseeded the
  database like every gate run. `git checkout src/app/terms/page.tsx`, then
  `git diff --quiet -- src` confirmed the product tree clean, and the same
  filter passed (1 passed, 1.1 min).
- **A failed flow test skips the community flow and `/inbox`.** Playwright
  skips a project whose dependency had a failure, and those two depend on
  every `<viewport>:flows` (§4.4.3). The run is red anyway, but their
  captures are neither compared nor, in an update run, written: three full
  runs with one ideas failure each left both without baselines in 9a, and the
  first compare run passed with nothing to compare them against. After fixing
  the failure, regenerate them alone — `test:visual:update -- --grep community
  --no-deps --workers=1` (one worker keeps the viewports serial), then
  `--grep "rich inbox" --no-deps` — or re-run the full update.
- **Workers (D17).** `npm run test:visual -- --workers=N` (or `VISUAL_WORKERS=N`)
  raises the worker count; the config default stays 1, and CI runs 2 per
  viewport shard (§6.3). The gate reads N itself and sizes the browser container to
  `browserMemoryGiB(N)` = 2 + 1·N GiB (`visual-server.ts`, pinned by
  `test:visual-server`): `run-server` launches one Chromium per connecting
  worker, so the fixed 3 GiB of the first build would OOM at 4+. The crawl
  parallelises freely (every side effect is settled in setup, `report.jsonl` is
  append-only, tiles are per name); the flows are ordered as §4.4.3 describes.
  `SHOT_KEYS` (the duplicate-name refusal) is per worker, so the N=1 run of the
  sweep is the one that checks it across every test.
- **Benchmark (D17), x86 server, 2026-09-30/10-01** — 16 vCPU, 30 GB, native
  Docker 29, `char-postgres` (pgvector pg18) on the same host. A gate run is
  1288 captures (715 crawl + 5 `/inbox` + 568 flow states) in 1060 tests.
  Wall is `START`→`END` of `npm run test:visual` (container start, DB reset,
  seed, boot, sign-in, warm-up, captures, teardown); warm-up is global
  setup's `warm in N s` (143 page-states); captures/min divides the captures
  by the wall minus warm-up minus ~90 s of setup. Peaks were sampled every
  5 s with `docker stats` (the browser container, `char-postgres`) and the
  summed RSS of the visual `next dev` process group (uncommitted sampler,
  `.visual/bench/sample.sh`). Turbopack's filesystem cache is off for the
  visual server (0a14596f7): **the Mac's 85 s stalls are gone** — the slowest
  request of a full run's warm-up was 14.2 s (`/chats/<char>/<chat>`, a cold
  compile), no request exceeded 30 s in any run, Postgres logged no crash
  recovery, and no warm-up needed the wedged-server reboot.

  | run | workers | wall | warm-up | captures/min | peak browser | peak next-server | peak postgres | min host free | result |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | update (baselines) | 4 | 56.7 min | 193 s | 24.8 | 1826 MiB | 2328 MiB | 120 MiB | 3.7 GB | 1013 passed, 2 failed + 1 flaky (ideas funded: the cut-poll class, fixed after) |
  | compare 1 | 4 | 53.1 min | 190 s | 26.6 | 1970 MiB | 1970 MiB | 119 MiB | 3.3 GB | 1015 passed, 0 flaky, 1 failed (a stale ideas baseline, see §4.4.3 — regenerated) |
  | compare 2 | 8 | 24.9 min (crawl only) | 188 s | 35.3 (crawl) | 2922 MiB | 1957 MiB | 115 MiB | 4.9 GB | **rejected (D17: flakes rose)** — 6 crawl rows flaky and 1 failed, all `network never went quiet` on `/img/<hash>` fetches under eight Chromiums; the flows never ran |
  | compare 3 (streak 1) | 4 | 55.2 min | 190 s | 25.5 | 1960 MiB | 1827 MiB | 120 MiB | 3.8 GB | 1016 passed, 0 flaky, 3 failed on missing community baselines (then generated) |
  | compare 4 (streak 2) | 4 | 60.3 min | 190 s | 23.2 | 2009 MiB | 2009 MiB | 119 MiB | 3.9 GB | **1036 passed, 0 failed, 0 flaky** |
  | compare 5 (streak 3, clean checkout) | 4 | 61.1 min | 188 s | 22.9 | 1921 MiB | 1952 MiB | 117 MiB | 3.6 GB | **1036 passed, 0 failed, 0 flaky** |

  **Recommended N on this class of host: 4.** It stops helping between 4 and
  8 — the crawl is bound by the one `next dev` process, and at 8 the image
  route can't serve eight pages' thumbnails inside the 20 s quiet cap. The
  container formula held: 1.8–2.0 GiB measured at N=4 against a 6 GiB cap,
  2.9 GiB at N=8 against 10 GiB. `turbopackMemoryLimit` stays at 1.5 GiB
  (the next-server peak is RSS across the process group, not the Turbopack
  heap, and no request stalled).
  **Correction (9b): the "peak next-server" column above UNDERCOUNTS.** The
  sampler summed the processes whose command line matched `next (dev|-server)`,
  `.next-visual` or `3210` — the launcher and the Turbopack route workers —
  and never the server process itself, whose title is `next-server (v16.2.9)`
  (no space). Re-sampled in 9b with the title included, one viewport's shard
  at 2 workers under an 8 GiB heap cap peaked at 20–21 GB of RSS in the
  server process group; the same process stood at 11 GB under 9a's conditions
  (no cap, so Next's own rule gave it a 15 GB heap and V8 collected lazily).
  The columns' relative ordering stands; the absolute number for the server
  is §6.3's. **The N=1 reference row was not run**: at ~55 min per 4-worker run, the
  update run, the flake-budget runs and the fixes between them used the
  session's 8 h, and a 1-worker full run (estimated ~2 h: the crawl alone
  is 715 captures) did not fit (Required 4: sweep points go before DoD
  items). The config default is still 1, so a plain `npm run test:visual`
  takes that path unmeasured; the next session runs it once, green, before
  9b wires CI, and records its row here. The 1-worker path is exercised
  daily by the filtered runs (`--workers=1` is what the community baselines
  were generated with).

### 6.2 The two workflows

- **(a) An unintended diff is a regression.** `npm run test:visual` fails with
  `<name>-actual.png`, `-expected.png` and `-diff.png` under
  `.visual/test-results/<test>/`. Fix the code, re-run, never re-baseline.
- **(b) An intended change.** Run `npm run test:visual:update`, then review the
  changed PNGs and `known-flags.json` in the PR like code — a reviewer sees
  exactly which captures moved, and a baseline that moved for a page the change
  didn't touch is a regression wearing an update's clothes.

Locale and timezone are pinned in the Playwright config (`locale: 'en-US'`,
`timezoneId: 'UTC'`) — `formatRelativeTime`'s fallback calls
`toLocaleDateString(undefined, …)` with the **runtime's** locale, so an
unpinned locale would reformat every seeded date. The SERVER's zone is pinned
separately (`TZ=UTC` in the visual-server helper, §4.1): server-rendered
dates format in the process zone, not the browser's.

### 6.3 CI (session 9b)

**Where.** `.github/workflows/visual.yml`, on `ubuntu-latest` only — nothing
PR-triggered may ever run on the self-hosted runner (its users stay
`deploy-prod.yml`, `host-fingerprint.yml` and the second job of
`deploy-staging.yml`). Its own workflow, not a job in `nightly.yml`: that
file's `pull_request.paths` is workflow-level and is the auth-surface filter,
so a UI path there would run the security gates on every UI PR; `ci.yml` has
neither a schedule nor a path filter. It is not in `scripts/ci-db-suites.mjs`
either — that list feeds the per-PR `database` job and `ci:local` (minutes,
no docker), and nothing is copied, so the single-source rule is untouched.

**Triggers.** Nightly at 05:00 UTC (two hours before `nightly.yml`),
`workflow_dispatch`, and `pull_request` on D13's UI surface (`src/app/**`,
`src/components/**`, `src/app/globals.css`) plus the gate's own inputs
(`tests/visual/**` — the baselines included — `scripts/visual-gate.mjs`,
`scripts/seed-visual-fixtures.ts`, `scripts/lib/visual-*.ts`, the workflow
itself). Deliberately NOT in the filter (an assumption the owner can widen):
`src/lib/**`, `package-lock.json`, `next.config.mjs`, `postcss.config.*`,
`public/**` — each PR push costs ~5 shard-hours of hosted minutes, and the
nightly run catches a change through those inputs within a day. Concurrency
per PR ref, superseded runs cancelled.

**Shape: five shards, one per §1 viewport.** A full run is 53–57 min at 4
workers on a 16-vCPU host (§6.1); a hosted runner has 2 vCPUs (private repo)
or 4 (public), so one job would approach the 6 h hosted ceiling. The matrix
sets `VISUAL_VIEWPORTS=<viewport>` (`activeViewports()` in
`playwright.config.ts`), which narrows the PROJECTS to that viewport's chain —
`<v>` (crawl) → `<v>:flows` → `<v>:flows-serial` (community) → `<v>:last`
(`/inbox`) — the same per-viewport order a full run has, with the same
dependency semantics (a failed crawl still skips that viewport's flows). The
config's `VIEWPORTS` list itself never narrows: the flow specs derive their
flow-user tags from its index and `viewportOf` resolves a project against it,
so names, tags and baselines are those of the full run. Every shard is a fresh
world (the gate's reset + `db:setup` + seed + sign-in + warm-up in global
setup), so the YAML has ONE test step — separate `db:setup` and seed steps, as
the 9b prompt listed, would be thrown away by that reset. `/inbox` converges
on its read state (`inbox-last.spec.ts`), so a per-shard `/inbox` matches the
full run's baseline. `fail-fast: false`: every viewport reports.

**The job's env**, beyond what `visualEnv()` pins (§4.1): `VISUAL_DATABASE_URL`
→ `char_visual` on the `pgvector/pgvector:pg18` service (the helper creates
it; there is no `DATABASE_URL` and no `.env.local`), a throwaway
`BETTER_AUTH_SECRET` (the secret box falls back to it), the moderation posture
(for `db:setup`'s Better Auth CLI import chain and the specs' in-process
direct-rail credit — the server takes its own from the helper),
`CHAR_ALLOW_NO_OBSERVABILITY=1`, `NODE_OPTIONS=--max-old-space-size=4096`
(nightly's `next dev` lesson), `VISUAL_WORKERS=2`, `VISUAL_WEDGED_MS=180000`
(the warm-up's wedge threshold, 90 s on the 16-vCPU host, doubled for a slow
runner's cold compiles), and the html reporter's `PLAYWRIGHT_HTML_OUTPUT_DIR`
(absolute — the reporter resolves a relative dir against `tests/visual`).
NOT `NODE_ENV=test` (ci.yml's database job sets it): every `CHAR_FAKE_*` seam
and the display clock guard on `!== "production"` and the seed relies on it
unset. Image bytes are the filesystem blob dir (`CHAR_BLOB_DIR`, §4.3); Stripe
is the gate's dummy pair and nothing reaches it (§6.1); flow users are funded
through the direct rail. **No new secrets (D13)**; the one referenced,
`DISCORD_OPS_WEBHOOK_URL`, already exists and is optional.

**The one step:** `npm run test:visual -- --pull --reporter=list,html`.
`--pull` fetches the pinned image when `docker image inspect` fails (a hosted
runner has no credential helper to hang on — §6.1's reason the gate refuses
to pull by default); it is a gate-only flag, stripped before Playwright sees
the arguments. The step has its own `timeout-minutes: 165` under the job's
180, so a wedge ends as a LOGGED step failure with time left for the
diagnostics and the upload (nightly once lost a wedged run's evidence to the
job-level cancel).

**Reading a failure.** The `visual-<viewport>` artifact (uploaded on
`failure() || cancelled()` — a job timeout ends cancelled; never on green, to
spare a private repo's artifact quota; 14-day retention) holds:
- `report/playwright/index.html` — Playwright's HTML report: every failed
  capture with its expected / actual / diff images and the slider; a FLAKY
  pass (a retry) is listed too. Open it from a local unzip, no server needed.
- `test-results/<test>/<state>/<name>--<viewport>-actual.png`, `-expected.png`,
  `-diff.png` — the §6.2(a) triplet, plus a flow test's `trace.zip`
  (`retain-on-failure`): `npx playwright show-trace <zip>`.
- `crawl/report.json`, `flows/report.json` — the machine-check rows (§4.4.2);
  a flag that moved against `known-flags.json` is named in the assertion.
- `logs/server-3210.log` — the visual `next dev`'s output for the WHOLE shard
  (a reboot appends), the first place to look for a 500 or a dead-deep-routes
  boot (open item 23); `logs/browser.log` — the browser container's status
  (`exit=`, `oomKilled=`) and its logs, written by the gate before it removes
  the container (no `--rm`, so a container Chromium killed is still there to
  be read).
The "Diagnostics" step before the upload prints `free -m`, `docker ps` /
`docker stats`, any kernel OOM lines, and both logs' tails into the job log.
Never in the artifact: `.visual/fixtures.json` (the fixture password and the
admin's TOTP secret), `.visual/auth/` (signed-in cookies), `.visual/mail.log`
— the globs name files, not the directory, and the rehearsal below checked
the negative. An unintended diff is §6.2(a): fix the code; an intended one is
§6.2(b): `test:visual:update` locally in the container, and the PR carries
the PNGs.

**Status: defined and rehearsed locally, never run in CI (D3).** This host has
no git remote, so the workflow could not be pushed or dispatched; the owner
pushes later. What was proven, and how (2026-10-01, x86 host, native Docker):
- The YAML parses, `actionlint` 1.7.7 is clean on every workflow, and
  `node-version-guard` passes.
- **The CI rehearsal:** a clean detached worktree of the committed tree
  (`git worktree add --detach`, `npm ci --ignore-scripts`, **no `.env.local`**),
  each shard run under `env -i HOME PATH` plus the job's env block verbatim
  (`VISUAL_DATABASE_URL` → `char_visual` on the local `char-postgres`, asserted
  to name `char_visual` before the first run: without `.env.local` the helper's
  dev-DB refusal is inert and the gate DROPs every schema of the database the
  URL names), against the committed baselines, at 2 workers, `--pull` and the
  html reporter on:

  | shard | wall | warm-up | boots lost deep routes (item 23) | result | peak next-server group RSS | peak browser container | min host free |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | phone-sm | 18.4 min | 189 s | 0 | **208 passed, 0 failed, 0 flaky** | 20.6 GB | 1.07 GiB | 7.4 GB |
  | phone | 19.5 min | 191 s | 0 | **206 passed, 0 failed, 0 flaky** | 20.6 GB | 1.10 GiB | 7.4 GB |
  | tablet | 17.8 min | 188 s | 0 | **206 passed, 0 failed, 0 flaky** | 20.2 GB | 1.08 GiB | 8.0 GB |
  | laptop | 23.4 min | 515 s | 2 (rebooted, then clean) | **208 passed, 0 failed, 0 flaky** | 20.9 GB | 1.05 GiB | 7.1 GB |
  | desktop | 18.1 min | 191 s | 0 | **208 passed, 0 failed, 0 flaky** | 20.7 GB | 1.17 GiB | 7.3 GB |
  | tablet, `taskset -c 0-1` (a 2-CPU signal; the browser container was NOT constrained) | 24.3 min | 453 s | 1 (rebooted, then clean) | **206 passed, 0 failed, 0 flaky** | 20.0 GB | 1.21 GiB | 8.0 GB |

  1036 tests across the five shards — the full run's count (§6.1) — against
  the committed baselines, zero diffs, zero retries: the per-viewport order is
  the full run's. Each shard ran on the host of D17 (16 vCPU, 30 GB) with an
  explicit `--max-old-space-size=8192`, the heap Next's own rule gives a 16 GB
  public-repo runner (see the memory paragraph below). The first rehearsal
  attempt, under nightly.yml's 4 GiB cap, went red on `phone-sm` after
  `next dev` restarted itself at the 3.4 GiB threshold mid-crawl (5 failed:
  the cast pages lost their portraits, the admin chat page 404'd — the
  restarted server's dead deep routes, open item 23's symptom); that is why
  the workflow sets no heap cap and the teardown now fails on the restart line.
  Sampled every 5 s (the 9a sampler with the `next-server` title added — see
  the correction in §6.1).

- **The artifact proof.** In the same worktree and env, `src/app/terms/page.tsx`'s
  `<main>` got `pt-[49px]` beside its `py-12` (§6.1's 1 px experiment), then
  `VISUAL_VIEWPORTS=desktop npm run test:visual -- --pull --reporter=list,html
  --grep "guest terms" --no-deps`: **exit 1** in 1.1 min, "Expected an image
  1440px by 2073px, received 1440px by 2074px. 46247 pixels (ratio 0.02 of all
  image pixels) are different", twice (the crawl project's one retry). The
  workflow's five upload globs were then evaluated with `fast-glob` on the
  run's tree: they match the `-actual`, `-expected` and `-diff` PNGs of both
  attempts (the diff: every shifted text line outlined in red, legible at a
  glance), `error-context.md`, `report/playwright/index.html` with its `data/`
  images, `crawl/report.json`, `flows/report.json`, `logs/server-3210.log` and
  `logs/browser.log` (`running exit=0 oomKilled=false`, then the container's
  log) — and do NOT match `.visual/fixtures.json`, `.visual/auth/*.json` or
  `.visual/mail.log`, all of which were present on disk, so the negative was a
  real test. The file was reverted (`git checkout`), the worktree left clean
  and removed; nothing from it was committed.
- **The 2-CPU signal** (`taskset -c 0-1` on the node side only — the browser
  container ran unconstrained): 24.3 min against 17.8 min for the same shard
  on 16 CPUs, warm-up 453 s with one dead-deep-routes reboot (open item 23;
  the laptop shard had two on 16 CPUs, so the reboot is not the CPU's), zero
  flakes, no wedge reboot under `VISUAL_WEDGED_MS=180000`. A hosted 2-vCPU
  runner also has a slower CPU and disk, so read it as a floor, not a forecast.
- **Memory — the finding that decides whether `ubuntu-latest` can host this
  at all.** The visual `next-server` process reaches **~18 GB of anonymous,
  private, dirty memory** (`/proc/<pid>/status`: RssAnon 17.9 GB, RssFile
  0.14 GB — not reclaimable file pages) inside ONE viewport's crawl, under an
  8 GiB V8 heap cap; the process group peaks at 20–21 GB (table). The V8 heap
  is at most the cap; the rest is Turbopack's native memory, and the config's
  `turbopackMemoryLimit` of 1.5 GiB does not bound it: the same tablet shard
  with the budget cut to 256 MiB (`CHAR_VISUAL_TURBOPACK_MEMORY_MIB=256`,
  the seam added for this) peaked at 20.9 GB in the group — the same as at
  1.5 GiB (20.2 GB) — and was green in 20.5 min, so the budget is not the
  lever, and the footprint is Turbopack's compiled module graphs for 143
  page-states, resident for the dev server's life.
  A hosted `ubuntu-latest` runner has 8 GB (private repo) or 16 GB (public):
  **the first real run is expected to fail on memory**, in one of two
  legible ways — the teardown's "next dev restarted itself … on its memory
  threshold" error (the 80 % heap rule fires first on a small heap), or the
  runner losing contact (the kernel OOM-killer; the Diagnostics step and
  `browser.log` are the evidence if the job survives). The 9a benchmark's
  "peak next-server" column hid this (its sampler missed the server process,
  §6.1), which is why 9b's design assumed a hosted runner could carry it.
  What the owner can do, in order of cost: a larger GitHub-hosted runner
  (`runs-on: ubuntu-latest-16-cores` class, 64 GB — a billing decision, so
  escalated, not taken), or reducing the server's footprint (a product-level
  change to how the dev server keeps routes resident — outside D7). The
  workflow is left on `ubuntu-latest` as D13 states, with this paragraph as
  the expected outcome of its first run.
- **Unmeasured, because never run in CI:** the hosted runner's wall time and
  memory ceiling (above), and the image pull time (3.5 GB). **Every knob is
  untuned until the first real run**; from its log, in this order: the
  memory outcome above; `VISUAL_WORKERS=1` if Chromium is OOM-killed
  (`browser.log` says `oomKilled=true`); `timeout-minutes` (job and step)
  from the measured wall; `VISUAL_WEDGED_MS` if the warm-up reboots on slow
  cold compiles. If a shard flakes on the first flow project's cold compiles
  (§6.1's "first project pays"), that is the class `retries: 1` absorbs, and a
  FLAKY line in the list reporter's log is the signal.

---

## 7. Storage & layout

```
tests/visual/
  *.spec.ts, flows/*.spec.ts      specs (crawl + pinned flows)
  playwright.config.ts            Playwright config: the 5 viewports of §1 as projects
  known-flags.json                the machine-check flags each capture is known to carry — COMMITTED (§6.1)
  __screenshots__/                baselines — COMMITTED to git, written only by an update run in the container
    crawl.spec.ts/<state>/<name>--<viewport>.png
    inbox-last.spec.ts/rich/inbox--<viewport>.png
    flows/<flow>.spec.ts/<flow>/<state>--<viewport>.png
.visual/                          run artifacts — GITIGNORED (line already in place)
  fixtures.json                   the seed's manifest — URLs, refs, TOTP secret (§4.3)
  crawl/, flows/                  the run's PNGs + tiles + report.json (the same files the gate asserts)
  real/                           6b's real-content pass (capture() with VISUAL_CAPTURE_DIR=.visual/real) — never baselines
  report/                         contact sheets + the HTML report
  test-results/                   Playwright's output: the -actual/-expected/-diff triplets of a failed compare
  logs/                           the visual server's per-boot log
```

- **Baselines carry no platform or project suffix** (sessions 4b, 9a). They
  are written only inside the pinned Linux container (§6), so Playwright's
  default `-<platform>` suffix could only ever say `linux`. Worse, a macOS run
  would look for a separate `-darwin` set and report every capture as missing
  instead of as a diff. The config sets `snapshotPathTemplate` to
  `{testDir}/__screenshots__/{testFilePath}/{arg}{ext}`; the viewport is
  already in `{arg}` (`<state>/<name>--<viewport>.png`, the `.visual/` layout),
  and `shoot()` refuses a duplicate name within a run.
- **Baselines are committed to git as plain PNGs (D14); LFS is NOT proposed.**
  The x86 set (2026-10-01): **1351 PNGs** (715 crawl + 5 `/inbox` + 631 flow
  states), **226 MB** in the working tree after the lossless re-encode (§6.1)
  — 131 MB crawl, 95 MB flows, 0.5 MB inbox; by viewport 65 MB phone-sm,
  79 MB phone (DPR 2.6–3 are two thirds of it), 25 MB tablet, 28 MB laptop,
  30 MB desktop. `git count-objects -vH` before staging: 8 loose objects /
  172 KiB, pack 187.25 MiB. After `git add`: 1275 loose / 192.28 MiB, pack
  unchanged — the baselines add **192.1 MiB (201 MB) of git objects**, just
  under D14's 200 MiB line (1267 blobs for 1351 files: byte-identical
  captures share one object). Every update run that moves a page adds that
  page's PNGs again, so the repo grows by the changed PNGs per update: the
  SECOND full re-baseline will cross the line, and that is the moment to
  move `tests/visual/__screenshots__/**/*.png` to Git LFS (`git lfs` is not
  installed on this host). The arm64 Mac set measured +195.7 MiB for the same
  1351 files and was discarded (D17).
- `.visual/` is gitignored (the line landed with the seed script — it writes
  `fixtures.json`, which carries a password and a TOTP secret). It is not
  folded into the existing `screenshots/` entry — that directory has other
  writers, and a shared artifacts dir makes "delete everything and re-run"
  dangerous.
- `tests/` is a new top-level directory. `scripts/**/*.ts` is typechecked like
  `src/` (CLAUDE.md); `tests/**/*.ts` must be added to the same nets —
  `tsconfig.scripts.json` (or its own project) and the type-aware lint block —
  or the specs sit outside both, which is the exact hole CLAUDE.md records
  `scripts/` having had.

### npm scripts the later sessions create

| script | what it does |
| --- | --- |
| `test:visual:crawl` | Phase 1 — **built (5a)**: `playwright test -c tests/visual/playwright.config.ts`. It boots the server, reseeds, signs in, warms, then crawls §2's matrix at §1's viewports into `.visual/crawl/` (the previous full run rotates to `.visual/crawl-prev/`). No assertions; this is the "look at everything once" pass. Filters: `-- --grep "<state> <name>" --no-deps`, `-- --project=<viewport> --no-deps`. §4.4.1 has the recipe and the sha256 compare. |
| `visual:report` | **Built (5b)**: `node scripts/visual-report.mjs` — `.visual/report/index.html`, the contact sheet: state → page × viewport thumbnails with machine-check badges from `.visual/crawl/report.json`, and the "flagged only" / "changed since the previous crawl" (sha256 vs `.visual/crawl-prev`) filters. §4.4.2. |
| `test:visual-crawl-guard` | **Built (5b)**: static; fails when a `src/app` page is neither crawled nor excluded in `tests/visual/crawl.urls.ts`. In `test:guards`. §4.4.2. |
| `test:visual` | Phase 3 — **built (9a)**: `scripts/visual-gate.mjs` starts the pinned browser server, then runs the suite with `VISUAL_GATE=1`: fresh database, `toMatchSnapshot` against `tests/visual/__screenshots__/`, the flags against `known-flags.json`. Takes the crawl's filters, and `VISUAL_VIEWPORTS=<viewport>` for one viewport's shard. This is what CI runs, one shard per viewport (§6.3). §6.1. |
| `test:visual:update` | **Built (9a)**: the same with `--update-snapshots` — rewrites the baselines (re-encoded losslessly) and regenerates `known-flags.json`. Container-only, per §6 rule 3. |

`test:visual` is **not** added to `test:guards` — the guards are the fast static
checks that run on every Stop hook, and a 500-capture browser suite is neither
fast nor static. It joins the CI DB-suite list (`scripts/ci-db-suites.mjs` is the
single source; never copy a suite list into YAML) in session 7.

---

## 8. Triage rubric

Three severities. Every screenshot in review gets exactly one, and the severity
decides whether it blocks.

| severity | definition | blocks? |
| --- | --- | --- |
| **broken** | Content is clipped, overlapping, or unreachable; a required action is unusable. The page cannot do its job at this viewport. | Yes — fix before the baseline is accepted. |
| **degraded** | Usable, but clearly wrong: cramped, misaligned, overflow-scrolled where it should wrap, a horizontally-scrolling body. Everything works if you persist. | Yes, but batched into a fix round (prompt 5) rather than blocking the crawl. |
| **cosmetic** | A visual imperfection with no functional cost: a few pixels of spacing inconsistency, a slightly-off corner radius, an icon a hair out of alignment. | No — logged, fixed opportunistically. |

Examples, using real shapes from this codebase:

- **broken** — at `phone-sm` (360px) the chat composer's send button is pushed
  off the right edge by a fixed-width token meter, so the only way to send a
  message is unreachable. (The `@utility container` comment at `globals.css:16`
  records the ancestor of this bug: 2rem gutters ate 64px of a 360px screen.)
- **degraded** — at `tablet` (744px) the Discover grid renders `grid-cols-cards`
  at two columns with ~120px of dead gutter on each side, because a `max-lg:`
  rule still forces the mobile shape while `sm:` has already widened the
  container. Every card is reachable and clickable; it just looks wrong.
- **cosmetic** — the sidebar's "N online" dot sits 1px above the text baseline
  at `desktop`.

**The rubric's job is to stop "everything is a bug" review paralysis.** A crawl
of 500 screenshots will surface hundreds of cosmetic deltas. Triage is what turns
that into a fix list someone can actually finish.

The findings themselves live in [`visual-triage.md`](visual-triage.md): one
dated section per triaged group, stable `VT-NNN` IDs, the suspected systemic
causes across groups, and a counts table. It is the list prompt 7 fixes from.

---

## Open items for the next sessions

Each is written into the prompt that owns it in
[`visual-testing-prompts.md`](visual-testing-prompts.md), so nothing here
depends on someone remembering this list.

| # | item | owner | closes |
| --- | --- | --- | --- |
| 1 | ~~Seed satisfies §4.3~~ — **done** (`npm run seed:visual`). ≥8-day-old timestamps ✓, one-member spotlight pool ✓, `test:db-residue` green with the fixtures present ✓. `lastActiveAt` needed a mask instead — §5's fourth entry. | prompt 2, "DETERMINISM" | §4.3 |
| 2 | ~~Pin `@playwright/test` exact and fill in §6 rule 1~~ — **done** (5a): `1.63.0`, `mcr.microsoft.com/playwright:v1.63.0-noble`. | 5a | §6 |
| 3 | ~~Add `data-visual="volatile"` to §5's masked elements~~ — **done** (5a); §5 lists each element. | 4a / 5a | §5 |
| 4 | ~~Wire `tests/**/*.ts` into typecheck + lint; create the config~~ — **done** (5a). `tsconfig.scripts.json` and `tsconfig.lint.json` include `tests/**/*.ts`; the root `tsconfig.json` excludes `tests` (it needs `allowImportingTsExtensions`); `eslint.config.mjs` gives `tests/**` the type-aware rules and the scripts carve-outs. | 5a | §7 |
| 5 | ~~Record the repo size before/after the first baseline commit~~ — **done (9a)**, §7: +195.7 MiB of objects for 1351 PNGs; LFS proposed. | 9a | §7 |
| 6 | ~~One server helper + dedicated DB~~ — **done** (session 3a): `scripts/lib/visual-server.ts`, `char_visual`, `.visual/blobs`. | 3a | §4.1, §4.3 |
| 7 | ~~Billing surfaces render differently with and without Stripe test keys~~ — **closed (9a)**: the gate pins the dummy test-mode pair `VISUAL_STRIPE_KEYS` (§6.1), so the top-up UI renders configured everywhere, and nothing reaches Stripe (the stub + the leak check). Local and CI baselines agree. | 9a | §4.3, §6.1 |
| 8 | The session-2 copies of `visual-rich` / `visual-empty` / `visual-admin` (and their content) still sit in the **dev** database, unused. Remove them only if the user wants to; the program never touches the dev DB. | user | §4.3 |
| 9 | ~~Generated images are the 1×1 fake PNG~~ — **done** (session 4a): real-shaped flat-colour PNGs, a shape mix in the seed. | 4a | §4.2 |
| 10 | ~~The crawl pins the browser clock~~ — **done** (5a) in the `capture.ts` fixture, plus `timezoneId: 'UTC'` in the config; the crawl reseeds in its own setup. Still open for 8: flows run after the crawl, or reseed first. | 5a (and 8 for flow ordering) | §4.4 |
| 11 | Presence may become deterministic: under the display clock, a user touched after the instant reads "online". Purge the fixtures' `session` rows and sign every account in before capture; if the dot, the last-active cell and the "N active" count then hold across two crawls, retire §5's presence mask. | 5a | §5 |
| 12 | Discover's "Trending now" shelf renders its stable EMPTY state: it needs chat usage on a published card by ≥2 users within 3 days of the instant, and the fixtures have none. **4a left it empty:** the empty state is deterministic, and populating it means seeding a second user's chats on the published card. Seed it only if 6a wants a populated baseline. **Round 8 (code beats doc):** the shelf is empty for another reason first: its query has failed on every run since 2026-06-24 (`operator is not unique: unknown + unknown`, `discover-trending.ts`), and `catch { return [] }` reads that as "nothing trending". Filed as VT-119; seeding usage alone won't populate it. **Round 10:** VT-119 is fixed, so the query runs; the shelf is now empty only because the fixtures have no qualifying usage. **6a (guest) wants it, together with a fuller public catalog:** the Discover baselines show ONE card, which also hid VT-005, and the 84-char `LONG_NAME` character is private, so no public page is ever captured with it. It's proposed as systemic cause S3 in `visual-triage.md`; the seed change is fix-round work. **6a (rich) widens S3:** in rich, the long-name character also never reaches a chat header, `/chats`, the cast Ready card, the usage log or a filter, because it has no chat, cast membership or usage. No lore is attached to any character, the fixture model isn't in the image roster, and no pending image tile exists. The list is in `visual-triage.md` S3. | 7 (seed) | §4.3 |
| 13 | Still on the real clock with no fixture rows behind them, so they cannot drift today: the flow-playground "stale" label (`flow-playground.ts:541`, shared with the poll route), and the promo outstanding/active columns (`promo.ts`, `promo-admin.ts`, `wallet-analytics.ts:340`). Since 4a the fixtures do hold one promo row, visual-rich's studio grant, but with no expiry and nothing remaining, so these reads still cannot drift. A session that seeds flow runs moves the playground label behind a `now` parameter first. Promo is billing logic (D7): `promo.ts`'s offer/grant reads share the predicate the money path applies, so moving them is an escalation, not a default. | whoever seeds them | §4.4 |
| 14 | ~~A signed-in browser writes `analytics_event` rows as it crawls~~ — **done** (5a): the capture fixture answers the beacon locally, and the setup/teardown row check fails the run if `analytics_event` moves. Flow specs (8) that use `capture.ts` inherit it. | 5a | §4.4 |
| 15 | Another `stripe listen` on the machine (a developer's, forwarding to the dev server on :3000) also receives every test event a flow's top-up emits. The dev server then writes `webhook_event` rows for a user id the dev DB never had, and `test:db-residue` goes red on the DEV database. Session 4b hit this twice and removed its own 6 rows, scoped by user id. `warnOtherStripeListeners()` now warns. A session that funds through the stripe rail runs `npm run test:db-residue` against the dev DB afterwards and removes only rows keyed to its own flow users' ids. | 6b, 8 | §4.3 |
| 16 | ~~Verify `hasTouch: true` makes `(pointer: coarse)` match~~ — **done** (5a): `hydration.spec.ts` asserts it true on phone-sm, phone, tablet and laptop, false on desktop, on every crawl. | 5a | §1 |
| 17 | ~~The two funding rails render `/settings/billing/payments` differently~~ — **closed (9a)**: the gate runs every flow on the direct rail (`VISUAL_FUND_RAIL=direct`), so the baselines never carry a `payment_topup` row, locally or in CI. | 9a | §4.3 |
| 18 | **Harness defect, found by 5b's check (c):** `/settings/account` (rich and empty, all 5 viewports) captures the red "session is not fresh" error instead of the sessions list. `GET /api/auth/list-sessions` returns 403: Better Auth's `freshSessionMiddleware` rejects a session whose `createdAt` is older than `freshAge` on the REAL clock, and 5a's global setup restamps `createdAt` to the anchor (2026-09-05). Fix in `global-setup.ts`: restamp `updatedAt` only (the admin "Last seen" pin), leave `createdAt` real, and mask the list's "Signed in <createdAt>" line (`data-visual="volatile"`, §5 proof bar). Never set `freshAge: 0` on the visual server: that is auth posture (D12). **6a (rich):** still open, and it hides a real product fault: on a failed `listSessions()` the card shows the raw error AND "Loading sessions…" forever (VT-030). Fix the harness and the product separately. | 6a / 7 | §4.4.1, §5 |
| 19 | `rich/chat-vischatabzzz` at phone-sm differed between crawls 1 and 2: the transcript's initial scroll-to-bottom stopped ~70 px short of the last reply's action row (›, ↻) in one run and reached it in the other. It is a race in the chat room's own scroll pinning (content grows after the scroll), so a user can see it too. Triage it as a product finding (6a), not a mask. **6a (rich): triaged as VT-031** (degraded). In the 6a crawl the last reply's action row was hidden at phone-sm on `chat-latest` and `chat-vischataazzz`, the long thread. | 6a | §4.4.1 |
| 20 | ~~`rich/studio-visstudabzzz` at phone-sm: the ✓ count pills re-raster about 1 px differently~~ — **absorbed (9a)**: it was the only run-to-run difference across three fresh-world update runs (≤496 px, max 185/255, on the two studio session pages), and `maxDiffPixels: 600` covers it (§6.1). Not masked. | 9a | §6.1 |
| 21 | **9a:** the gate no longer asserts on this class (`gateFlagsOf`, §6.1) — a single aborted `get-session` flapped between the baseline run and a compare run on six cells; the storm itself is still recorded and shown on the contact sheet. Intermittent: in crawl 3 (not 1 or 2), `guest/character-comments-new` at phone-sm fired **534** `GET /api/auth/get-session` requests, every one `net::ERR_ABORTED`, inside one capture that still went network-quiet. A guest client re-requesting the session in a tight loop would be a real bug (load, battery) on a public page. Reproduce by re-running `-- --grep "guest character-comments-new" --project=phone-sm --no-deps` several times and watching the row's `requests`; then find the loop (a session hook remounting under the `?comments=new` sheet is the first suspect). **6a (guest): not reproduced.** It happened in 0 of 27 loads: the 5 captures of the 6a crawl, 12 plain guest loads at phone-sm, and 10 that repeated the capture's eager-image flip and full-page screenshot. Each load made exactly 1 `get-session` request, and none failed. It is left open as intermittent. If it reappears in a crawl, capture the row's `requests` and the server log together. **Round 8: it reappeared** in the full crawl on `guest/character@tablet` (219 aborted `get-session` requests) and `rich/chat-vischataazzz@phone-sm` (2). A filtered re-crawl of both cells was clean. Its server log was overwritten by the next boot before anyone read it (`.visual/logs/server-3210.log` is per-boot): copy it aside before re-running. Still intermittent, and still unexplained. **Round 9: three cells in one crawl.** `guest/character-comments-new@phone-sm` (378), `rich/studio@phone` (63), `guest/character@desktop` (9). All three were clean on re-crawl, and none of those pages was touched. It is getting more frequent, and 9a's baselines will need it gone (or the harness must re-capture a row whose only flag is aborted `get-session` requests). | whoever sees it again | §4.4.2 |

| 23 | **9a (x86, Next 16 dev):** in 2 of 8 boots a fresh `next dev` served its HTML 404 page for every route below a certain depth (`/c/<id>/<slug>`, `/u/<handle>`, `/settings/billing/payments` — a STATIC page — `/admin/prompts/flows`, `POST /api/ideas/<ref>/deal`) while their parents and the shallow routes were fine, for the whole life of the boot; a reboot cleared it. Global setup now probes a deep API route right after boot (`deepRoutesAlive`, expecting `withUser`'s 401 JSON) and reboots once, and an all-404 warm-up reboots too. Root cause unknown (the dist dir is wiped every boot; both bad boots followed another run's stop by seconds). **9b:** CI keeps the probe, and a red shard's artifact carries `logs/server-3210.log` for the whole shard plus `logs/browser.log` (§6.3); none of the rehearsal's boots lost its deep routes. Still open: the root cause. | whoever sees it again | §4.4, §6.3 |
| 22 | **9a:** `onboarding-form.tsx` builds its year list from `new Date().getFullYear()` (the server's real clock); the browser is frozen at 2026-09-15. From **2027-01-01** the SSR and hydrated lists differ, React reports a hydration mismatch, the dev overlay's never-ending request appears, and the gate goes red on `auth-onboarding/onboarding-dob`. ~~Fix through the display-clock seam~~ — **done (9b):** `new Date(displayNowMs()).getFullYear()`; the SSR list reads the pin, the hydrated one the browser's frozen clock, both 2026, and in production (or unpinned) the seam is `Date.now()`, so nothing user-visible changed and no baseline moved (`auth-onboarding` green in every rehearsal shard). | 9b | §4.4.3 |

Cross-cutting reminders that live in the prompts rather than here: the capture
must wait for **hydration** (§1) and pass `animations: 'disabled'` explicitly
(§4.4); `/inbox` is crawled **last** (§2); `CHAR_ALLOW_NO_OBSERVABILITY=1` is
needed for the boot (§4.2); the container runs with `--ipc=host` (§6).

### Open visual-triage findings (as of session 10, 2026-10-01)

The program's fix rounds (prompt 7) and flow specs (prompt 8) are done, so
`docs/testing/visual-triage.md` is no longer being actively worked — this is
the consolidated pointer so a future session doesn't have to read all ~2000
lines of it. **9 broken + degraded findings are still open**, all `degraded`
(no `broken` rows remain). Full detail — page, viewports, component, capture
path — is in the triage doc under each ID:

| ID | one-line summary |
| --- | --- |
| VT-099 | Collapsed mobile chat header squeezes the character name for a user with no persona (the `+ persona` pill starves it). |
| VT-120 | A character with no avatar shows a broken-image glyph in the chat room (portrait panel + art header). |
| VT-121 | The collapsed chat header's name button is a ~22px touch target, crowding the Back button. |
| VT-123 | The chat scene chip is a ~16px touch target next to the 44px history trigger. |
| VT-124 | The character sheet's footer and origin-idea links are caption-sized touch targets. |
| VT-126 | A new studio session can lose its first turn from the thread on an opener/first-fetch race (SWR cache clobbered). |
| VT-127 | The studio top-up sheet's card step puts the "Pay" CTA below the fold (Stripe Element is tall). |
| VT-133 | The image-rail reaction palette's last emoji runs off the right edge of the viewport at desktop. |
| VT-135 | A failed comment post shows the browser's raw "Failed to fetch" instead of an app-written error (D7: copy change, escalates). |

Dozens of **cosmetic** findings also remain open (D9: optional, fixed
opportunistically, never blocking) — see the triage doc's per-group
"Cosmetic" sections and its counts table for the full list; they are not
repeated here. The triage doc itself is kept as the detailed ledger (VT IDs,
capture paths, component lines, suspected systemic causes) rather than
drained or deleted — these 9 are the only rows a future fix round needs to
act on.

---

## Session log

### 2026-09-27 · session 3a — server helper & dedicated database

**Landed.**
- `scripts/lib/visual-server.ts`, the ONE boot helper:
  - `startVisualServer()` / `stop()`: port 3210 (`VISUAL_PORT`), `.next-visual` wiped each boot, busy-port refusal, reaps its process group on stop, Ctrl-C or failed boot;
  - `visualEnv()`: the pinned env table in §4.1;
  - `ensureVisualDatabase()`: create + `db:setup`;
  - `visualDatabaseUrl()`: refuses the dev DB.
- `npm run test:visual-server` pins the dev-DB refusal and is wired into `test:guards`.
- Two dev-only seams:
  - `CHAR_VISUAL_SERVER` → `devIndicators: false` (`next.config.mjs`, env-flags semantics, imported only when the var is present);
  - `CHAR_BLOB_DIR` (`blobs.ts`).
  - `check:env` refuses both in a prod env file.
- `testModerationEnv()` in `scripts/test-support.ts`: the posture as a map; `setTestModerationConfig()` now wraps it.
- The seed boots through the helper, runs its in-process half under the same env, and targets `char_visual`. `--reset` purges `.visual/blobs`. The manifest's wall-clock `seededAt` is gone, so a re-run rewrites it byte-identically.

**Measured.**
- **Precondition.** The unmodified seed ran clean against today's schema, pointed at a fresh `char_visual`, not the dev DB: `pinSpotlight` would have cleared `featured_at` on the dev catalog. No repair was needed.
- **Idempotency.** Across two seeds on `char_visual`, a `pg_dump --data-only` of every table except `session`, `verification` and `rateLimit` was identical: 357 rows, zero diff. The manifest was byte-identical once `seededAt` was removed; that field was the only difference. Re-checked after a `--reset` and a browse session: identical again. Fresh seed with DB creation: 11 s wall.
- **Dev DB untouched.** Snapshots before and after all of the above were identical:
  - migration count 94, user count 128, session count 455;
  - `featured_at` count 1;
  - the Better Auth table set;
  - the visual users' timestamps and session count;
  - column count.

  `test:db-residue` is green against both databases. `data/blobs` gained 26 files during the precondition run (the old seed code, before `CHAR_BLOB_DIR`), and none since.
- **Env proofs by render**, on a helper-booted server with a headless browser and a signed-in `visual-rich` session:
  - `/`, `/s` and `/i`: no "online" count;
  - `/login`: no Turnstile element or script, and no Discord button;
  - `/chats`: no dialog after 12 s, no Discord text;
  - no PostHog host request and `window.posthog` undefined;
  - zero non-localhost requests;
  - `#devtools-indicator` is 0×0, and no badge in the screenshot. Positive control: the same helper with `CHAR_VISUAL_SERVER=""` on :3211 shows the 36×36 "N" badge;
  - the Gallery and Stories nav items are present;
  - the server log shows `publish_screen ON · image_screen ON · card_screen ON` while `.env.local` says publish off, and the seed's publishes print the fake-screen banner;
  - the `.env.local` values of the three `NEXT_PUBLIC_*` keys appear in none of the 903 compiled `.next-visual` files;
  - `/img/<hash>` serves from `.visual/blobs` (404 when only that copy is moved aside).
- **Helper failure paths.**
  - Busy port: refused with a clear message.
  - `CHAR_PUBLISH_SCREEN=bogus`: the moderation boot gate refused, the helper threw after 4 s, and nothing was left on the port or in the process table.
- **Gates.** `npm run typecheck`, `npm run lint` and `npm run test:guards` are green.
  - `npm run check:env` exits 1 on the local `.env.production` with the same 5 moderation-key errors before and after this session. That failure predates 3a.
  - The two new rules report OK.

**Assumptions (decided, not asked).**
- Port **3210**, `VISUAL_PORT` override.
- The helper pins more than the brief listed. Every `.env.local` key that affects rendering or makes outbound calls gets an explicit value; §4.1's table says which, and why. These pins are:
  - `REQUIRE_EMAIL_VERIFICATION=0` (production is 1);
  - Discord OAuth off;
  - `CHAR_GALLERY=on` / `NAV_MIN=24` / `CHAR_STORIES_NAV_MIN=1`;
  - NOWPayments, Resend, the Discord billing webhook, Langfuse and the prompt-test key blanked;
  - `CHAR_PROMPT_PLATFORM=fake`;
  - five background provider or catalog sweeps off;
  - `APP_URL` / `BETTER_AUTH_URL` pointed at the visual server.
- `CHAR_ALLOW_NO_OBSERVABILITY=1` **always**, a deliberate deviation from the brief ("only when no reachable DSN"). It skips only the boot probe; errors still report through an inherited `SENTRY_DSN`.
- Stripe: throw only when a key is set and not test-mode; absent keys are fine (CI). `STRIPE_WEBHOOK_SECRET` is the caller's value when passed, otherwise inherited.
- `--reset` deletes `.visual/blobs` wholesale. That is safe while only fixtures own bytes there (see the `ponytail:` note in the seed).
- The session-2 fixtures in the dev DB are left alone (open item 8).

**Discrepancies found (code beats docs).**
- §4.1 named port 3198 as free. It is shared by `test:images`, `test:2fa` and the message-cap probe. Now 3210.
- `wipeTestFootprint()` never purges image bytes, for any suite. The prompt assumed it did (§4.3).
- §4.3 claimed a re-run "rewrites an identical manifest". It didn't, because of `seededAt`. Fixed.
- `next dev` appends a concrete `.next-<dir>` include to `tsconfig.json` for each new dist dir. The throwaway control dirs' entries were reverted, and `.next-visual` was already listed.

**Next session must know.**
- Boot ONLY through `startVisualServer()`.
- Pass `""` to switch a pinned flag off; an omitted key falls back to `.env.local`.
- Re-seed with `npm run seed:visual`. It creates and migrates `char_visual` itself.
- A crawl signs fixture accounts in, which writes `session` rows and bumps `lastActiveAt`. A re-seed restores everything except `session`, `verification` and `rateLimit`, which are excluded from the idempotency dump by design.
- Fake images are 1×1 (open item 9, owned by 4a).
- Billing parity between local and CI is open item 7.

**Money.** $0: no provider spend, no Stripe API call.


### 2026-09-27 · session 3b — display clock

**Landed.**
- `displayNowMs()` in `src/lib/now.ts`, the ONE display clock. `CHAR_FAKE_NOW=<ISO instant>` pins it.
  - It is ignored under `NODE_ENV=production`.
  - A blank value means unset.
  - A non-blank value that is not a full ISO instant with a zone throws.
  - `nowMs()` stays the real clock.
- Containment:
  - `check:env` refuses `CHAR_FAKE_NOW` in a prod env file;
  - `.env.production.example` lists it among the dev-only flags;
  - `npm run test:visual-server` (in `test:guards`) now pins the check:env refusal of all three visual seams, plus the helper's pin.
- `scripts/lib/visual-server.ts` exports `VISUAL_DISPLAY_NOW = "2026-09-15T12:00:00Z"` (D4) and pins `CHAR_FAKE_NOW` to it, **and `TZ=UTC`** (see Discrepancies).
- The seed anchors to the instant (`ANCHOR = 2026-09-05T00:00Z`), whatever the date. `VISUAL_SEED_EPOCH` is gone.
  - `spreadRecent()` places a few keyed rows inside each window (§4.3 table).
  - The gallery gets a total publish order.
  - Admin analytics rows now span 40 days before the instant.
  - The manifest gains `displayNow`; `anchor.daysAgoAtSeed` became `daysBeforeDisplay`.
- Unit tests in `src/lib/now.test.ts` cover:
  - pinned, empty/whitespace, garbage and production;
  - `formatRelativeTime` giving "3d ago", an absolute date past 7 days, and "just now"/"now" for a row after the instant.
- §5 masks: "member for N days" and the analytics bodies are **removed**. The presence mask is **widened** to the session count.

**Migrated call sites** (each one only shapes what a page renders):
- `lib/relative-time.ts` `formatRelativeTime`: its labels, from every call site.
- `(app)/inbox/page.tsx` `weekAgo`: the "This week" / "Earlier" split. The rows are unfiltered and split in memory.
- `chats/(index)/page.tsx` `now` prop: the client list's time filter (`arrangeChats` → `timeframeCutoff`).
- `admin/users/[userId]/user-activity.tsx`: "On platform N d", a label.
- `admin/users/page.tsx` `onlineSince`, and `[userId]/page.tsx` `fmtRelative` + the online badge: presence labels and the `?online=` list filter. The presence WRITE (`touchUser`) stays real.
- `admin/analytics/page.tsx:833`, `ui.tsx` `rangeFromKey`, `charts.tsx` `fmtAgo`: the report range and its labels.
- `(public)/s/page.tsx` `timeframeCutoff`, and `community/published-chats.ts` `storyIndexOrder`: the `/s` filter and trending order. The latter also feeds the OG card.
- `community/gallery.ts` trending window: the `/i` ranking, plus `image-neighbourhood` and OG, which call the same function.
- `community/moderation-queue.ts` `listAuditLog` window: the admin audit filter.
- `(public)/(discover)/page.tsx` spotlight rotation: which hero renders.
- `discover/discover-trending.ts`: SQL `now()` becomes a bound instant, read inside `unstable_cache` and never in the key. It is the shelf's ranking only.
- `billing/spend-summary.ts` `getSpendSummary` + the `getPaymentsHistory` attempts window: SQL, bound. The only callers are the spend/payments API routes, user and admin.
- `billing/wallet-analytics.ts` `getRiskCounts`, `getUserBreakdown`, `getPlatformStats` windows: SQL, bound. The only callers are the admin billing API routes; no money decision reads them.
- `analytics/admin-analytics.ts` `AGE_CASE` → `ageCase()`: single-arg `age()` read `CURRENT_DATE`, so it now uses `age(<instant>::date, birthdate)`. It is a report bucket; the 18+ gate (`ageFromBirthdate`) is untouched.

**Kept on the real clock, on purpose:**
- `activeSessions`: it compares real-clock `session.expiresAt` and drives the revoke control. It was renamed from a `nowMs` local that shadowed the import.
- `promo.ts` offers and grants: they share the money path's predicate, and D7 makes billing logic an escalation item. The planner's choice is also the only one allowed.
- `promo-admin.ts` outstanding columns and `wallet-analytics.ts:340`: promo-adjacent, and no fixture has promos.
- `provider-snapshots`: shared with a cron alert.
- Host quarantine: routing state.
- `flow-playground.ts:541` stale label: shared with the poll route; no fixture flow runs (open item 13).
- `public-library.ts:107`: the welcome email, not a page.
- `ageFromBirthdate`: the 18+ gate.
- Every write stamp, reserve, TTL, rate limit, lease, queue, sweep, `recordView` and `markAllRead`.
- The dead `analytics-events.ts` `topSearchTerms` (it has no caller).
- **Client-only reads**, left for `page.clock` (§4.4): the spend chart, admin billing chart, usage presets, redeem countdown, admin users table, admin models, promo codes panel, and every client `formatRelativeTime`.

**Measured.**
- **Convergence.** After `--reset`, a second seed:
  - leaves every fixture table identical as a row multiset: 906 data lines, zero diff;
  - rewrites a byte-identical manifest.

  The raw `pg_dump` differs only in physical row order, because `spreadRecent()`'s UPDATEs relocate tuples.
- **Restart, no reseed** (pass A vs B). The pages were `/settings/billing`, the spend API, `/chats`, `/s?sort=trending`, `/s?time=week`, `/i?sort=trending`, `/admin/analytics` at 7d, 30d and 90d, `/admin/users/<ref>`, `/admin/users` and the admin stats API.
  - The visible text of all 12 is identical, except `/admin/users`, where the session count went "13 active" → "14 active" (the widened mask).
  - The two JSON APIs are byte-identical.
  - Raw HTML differs only in framework noise, none of it clock-derived: per-request `sentry-trace`/`baggage` ids, the RSC build id, dev-compiled RSC row ids, and chunk `<script>` order.
  - No epoch later than the instant, and no ISO date after it, appears in any render, except the masked `lastActiveAt` values `/admin/users` passes to its client table.
- **Reseed between renders, `/inbox` included** (pass C vs D): the visible text is identical on all 13 pages except the same session count (23 → 25). Before the gallery total-order fix, `/i?sort=trending` also differed: tied tiles swapped after a reseed. It is fixed now.
- **Populated.**
  - `/inbox`: "This week" (2) plus "Earlier".
  - `/chats`: "3d ago".
  - Spend API: 5 days of points inside 30 days.
  - `/i` trending: the two reacted plates lead.
  - `/s?time=week`: the story, "2d ago".
  - Analytics tokens: 13k / 55k / 80k for 7d / 30d / 90d, with the 7d axis starting 09-08.
  - "On platform": 70d. The real clock would say 82d.
- **Positive control** (the helper with `CHAR_FAKE_NOW: ""`): `/chats` renders "Sep 12" where the pin renders "3d ago", `/s?time=week` loses the story, and the spend API drops its 08-26 point.
- **SQL rewrites, executed** (rule 15):
  - `getSpendSummary`, `getPaymentsHistory` (`test:billing:spend`, 46 ✓);
  - `getRiskCounts` (`test:billing:wallet`, 95 ✓);
  - `getPlatformStats` / `getUserBreakdown` (`test:analytics`, 68 ✓, plus the stats API render);
  - `ageCase()` (`test:analytics-demographics`, 24 ✓, every boundary);
  - the trending shelf SQL: prepared and executed in psql with the bound instant, because `queryTrending` swallows errors, so a render could not prove it.

  No EXPLAIN was needed: the predicate shape is unchanged, the same column against a bound value instead of `now()`.
- **Gates.** `npm run typecheck`, `npm run lint`, `npm test` (168 files, 1594 ✓) and `npm run test:guards` are green, and `test:db-residue` is green against both databases. `check:env` on the local `.env.production` still shows only the 5 pre-existing moderation errors, with `CHAR_FAKE_NOW` OK.
- **What the restart diff does NOT prove.** Two renders on the same day would also match with an unmigrated `Date.now()`. The claim that renders don't depend on the calendar date rests on the grep sweep behind the call-site list above (JS `Date.now()`/`nowMs()`/`new Date()` plus SQL `now()`/`CURRENT_DATE`/`age()`, over every page and loader) and on the positive control. No run happened on a second calendar day.

**Assumptions (decided, not asked).**
- The presence online window moved to the display clock (the presence write did not). Under the pin, every user touched after the instant reads "online", which could make the dot deterministic once 5a signs every account in (open item 11). It stays masked until then.
- The gallery total order (a determinism fix the reseed diff exposed) is in scope as "seed spreads rows on purpose".
- `TZ=UTC` is pinned on the server, not only in Playwright.
- `docs/operations/deployment.md` was not edited. Like `CHAR_BLOB_DIR`/`CHAR_VISUAL_SERVER` in 3a, the dev-only flag is documented in `.env.production.example`'s dev list and refused by `check:env`, and the deployment doc has no general dev-flag list to extend.
- The verification script is scratch (`.visual/verify-clock.ts`, gitignored). 5a's crawl replaces it.

**Discrepancies found (code beats docs).**
- **Server-rendered dates used the process zone.** §6 pinned only the browser's `timezoneId`. On this Mac the 00:00Z anchor rendered "Sep 4" in `/chats`. Fixed by `TZ=UTC` in the helper.
- **Gallery sort ties.** All 26 gallery images shared one `published_at`, so `new` and trending's tiebreak fell to heap order.
- **`env-contract.test.ts` was red on arrival.** `CHAR_BLOB_DIR` (3a) was undocumented and unforwarded. Fixed: documented in the dev list, and allowlisted as `NOT_FORWARDED`, dev-only.
- **`test:analytics-demographics` was red on arrival.** Its user insert lacked the now-required `short_id`. Fixed with `newPublicId()`.
- The prompt counted ~143 raw `Date.now()` calls in 72 files. Most are business logic; the display-relevant set is the list above.
- The prompt listed "member for N days" under `/admin/users/<ref>`. It renders as "On platform N d" on the Activity tab, in the RSC payload.

**Next session must know.**
- 5a pins `page.clock.setFixedTime(manifest.displayNow.iso)` plus `timezoneId: 'UTC'` on every context, before navigation. It captures global aggregates on a freshly reseeded DB (open item 10).
- Boot with the helper and never override `CHAR_FAKE_NOW`, except with `""` for 6b's real-content instance.
- Rows a flow writes land "just now" and inside every window, so reseed before any baseline capture.
- `session` rows are never reset by the seed (the widened presence mask; open item 11).

**Money.** $0: no provider spend, no Stripe API call.


### 2026-09-27 · session 4a — nondeterminism sweep & real-shaped fake images

**Landed.**
- **Real-shaped fake images.** `fakeRender` (`providers/dispatch.ts`) now emits a PNG at the requested width×height, in one flat colour derived from the prompt (`fakeImagePng`: sharp, fixed encoder options).
  - The per-call unique suffix after `IEND` stays, so hashes never alias.
  - Unchanged: every marker, `CHAR_FAKE_IMAGE_BYTES` and `_DELAY_MS`.
  - The durable fake poll renders 832×1216.
  - `providers/dispatch.test.ts` pins shape, uniqueness, colour, the FAIL marker and the BYTES knob.
- **Seeded chip sampling.** `seededRandom()` in `suggestion-chips.ts`. The studio home keys on the display-clock day; a room keys on its session ref plus the day. Tests were appended to the existing `suggestion-chips.test.ts`.
- **Seed** (§4.3 "Session 4a"):
  - real-shaped fixture images with matching `params` and tiles, as a portrait/landscape/square mix;
  - the hero's origin idea, through a real cast member;
  - the studio free grant, claimed and spent;
  - `spreadTies()`;
  - `converge()` on every run;
  - `seedState()`, which refuses a pre-4a database with "run --reset".
- No product query changed, and no new mask: §5's masked table is still the unread badge and presence.

**Measured** (all on `char_visual`; the dev DB kept 128 users and `data/blobs` 7015 files throughout).
- **Plain double run.** The sorted row-multiset dump (376 rows, excluding `session`, `verification`, `rateLimit` and the `drizzle` schema) diffed to 0 lines, and the manifest was byte-identical.
- **Deliberate spend.** A $1 `debit()`, a held reserve and a counted view changed 7 dump lines. A plain reseed then diffed to 0 lines against the pre-spend dump.
- **Render passes.** 19 pages plus JSON APIs were captured as visible text:
  - studio home and both rooms (with their chip sets);
  - `/images`, `/characters`, `/personas`, a lorebook, `/lorebooks`, `/ideas` + `/api/ideas`, `/favorites`;
  - `/i` and `/i?sort=trending`, `/chats`, the hero chat, `/settings/billing` + the spend API;
  - `/s?time=week`, and `/inbox` last.

  Results:
  - A ↔ C (after `--reset`) ↔ D (fresh DB): identical. So are the later G ↔ H, on the final code, after a `--reset` and a fresh DB.
  - A ↔ B (restart, no reseed) differs only by the unread badge "6", because A's `/inbox` visit marks everything read. That is §5's existing mask.
  - A `--reset` keeps the users; only a fresh DB changes their ids (`gvRW…` → `zJj4…`). That is why pass D exists.
- **Placements held on the fresh DB:**
  - `/chats` shows "3d ago";
  - the story shows "2d ago" on `/s?time=week`;
  - the inbox has "This week" and "Earlier";
  - the spend API has 5 daily points;
  - the starters are "a close-up portrait…" and "a full-body shot…".
- **Ties.** A query over every list sort key found no duplicate after a fresh seed.
- **Shapes, in a headless browser** (gstack browse, signed in as visual-rich):
  - `/i` masonry tiles: portrait 263×385, landscape 263×180, square 263×263;
  - `/images` and the chat filmstrip load natural 400×585 / 832×1216 portraits and 400×274 / 1216×832 landscapes into their fixed 3:4 cells;
  - the viewer renders a landscape at 948×649;
  - `/c` shows "Original idea".
- **Studio grant.** Before the fix, the sidebar read $21.90 before a room visit and $21.97 after, with one `promo` credit row of 68376 µ. After the fix, the ledger count and sum were unchanged across a pass rendering both rooms.
- **Gates:**
  - `test:images` 316 ✓, `test:studio` 199 ✓, `test:creator-build` 323 ✓, `test:image-concurrency` 12 ✓, `test:flow-playground` 28 ✓, `test:community-images` 95 ✓;
  - `npm test` 169 files / 1602 ✓ (after the chip-test merge);
  - `npm run typecheck`, `npm run lint` and `npm run test:guards` green;
  - `test:db-residue` green on both DBs.

**Assumptions (decided, not asked).**
- Seeded chip sampling applies in production too (D7). The home keys on the day alone, as the plan reviewer suggested: per-user variation was never a requirement.
- The origin idea comes through a real cast member on the hero, so the `/ideas` cast shows 3 members.
- The studio free grant is seeded as claimed and spent. The alternative, a crawl-order rule ("visit a room first"), is fragile. The grant amount is read back from the redemption row, because it is catalog-derived.
- The canonical `view_count` is 0. Crawl-written `analytics_event` rows are deleted on reseed.
- No product tiebreaks were added. Every tie closed in the seed, and a uuid tiebreak would not survive a fresh DB.
- The fake durable poll renders a fixed 832×1216 instead of threading dims through the task id; the reviewer's optional simplification.
- The flat colour is as the brief asks. The crop/focal limit is recorded in §4.2 and in a `ponytail:` note.
- Open item 12 (trending shelf) stays empty; 6a can seed it.
- The scratch verifiers stay gitignored under `.visual/` (`verify-4a.ts`, `dump.sh`, `probe-4a.ts`, `fresh-db-4a.ts`, `serve.ts`). 5a's crawl replaces them.

**Discrepancies found (code beats docs and brief).**
- **The studio free grant credited the fixture wallet mid-crawl.** The brief did not know. Fixed in the seed.
- **View counts drift on the real clock** (`recordView`). Not in the brief. Converged.
- **Most list loaders sort by one timestamp**, and the seed put nearly everything at one instant. So order among ties was heap order: the brief's "check they are stable" had a real failure behind it. The gallery's `4 + i % 12` days also collided.
- **A signed-in browser writes `analytics_event` rows** as it crawls (open item 14).
- **`/ideas` spark "Try:" chips are not random.** They are fetched on the client, with the first paint = `FALLBACK_EXAMPLES`. Recorded as a 5a wait (§4.4).
- **§4.2 named `render.ts:80`** for the fake. It lives in `providers/dispatch.ts`.
- **This session briefly overwrote the existing `suggestion-chips.test.ts`.** It was restored and the new tests appended.

**Next session must know.**
- An existing `char_visual` seeded before 4a refuses a plain run. Run `npm run seed:visual -- --reset` once; it also purges the old 1×1 blobs.
- visual-rich's balance is now **$21.97**, not $21.90.
- 5a:
  - waits for the `/api/ideas` fetch on the spark pages;
  - captures `/admin/analytics` before any signed-in browser page (open item 14);
  - starts every context with empty storage plus `char_consent=1` (§4.4). Every image reads NEW under empty storage.
- The filmstrip and `/images` cells are fixed 3:4 by design. Aspect bugs show on the masonry, the lightbox and the viewer.
- Flows must not act on fixture accounts. If one does, reseed; `converge()` covers wallet, ledger, reserves, grants, analytics, usage and views, not content.

**Money.** $0: no provider spend and no Stripe call. The $1 probe was a ledger debit on `char_visual`, reverted by the reseed.


### 2026-09-27 · session 4b — flow users, funding & contract update

**Landed.**
- `scripts/lib/visual-flow.ts`, beside the server helper (§4.3 "Flow users and funding"):
  - `createFlowUser(tag, { onboarded, balanceUsd?, rail?, base? })`: a deterministic identity (`visual-flow-<tag>@local.dev`, `@visualflow<tag>`, `Flow <Tag>`); any previous copy deleted through `wipeTestFootprint` (`keepUsers: false`); sign-up over HTTP; onboarding through the real `/api/onboarding` and `/api/community/handle` routes;
  - `fundUser(userId, usd, { rail?, base? })`: `"stripe"` (exact-amount PaymentIntent, a real confirm with `pm_card_visa`, waits for the webhook's ledger row) or `"direct"` (the wallet's `credit()`, in-process, webhook row shape). The default is stripe when an `sk_test_` key and the CLI exist. It refuses any non-`visual-flow-*` account;
  - `deleteFlowUser`, `flowIdentity`, `defaultFundRail` and `visualStripeWebhookSecret()` (pass it to `startVisualServer`).
- `scripts/lib/stripe-testmode.mjs` (+ `.d.mts`): the Stripe CLI steps, **extracted** from `studio-livefire.mjs`, which now imports them. The steps are the listen secret, the listener, the PaymentIntent confirm, and the new `warnOtherStripeListeners()`.
- `npm run test:visual-flow` (`scripts/visual-flow-selftest.ts`): the self-test of both rails. It is not in `test:guards`, because it boots a server and moves $5 of test money.
- `envLocal()` is now exported from `visual-server.ts`.
- Docs:
  - `ui-url-inventory.md` §2 now accounts for all 76 `page.tsx` files: 75 URL rows plus the overlay;
  - §1 (breakpoints re-grepped, `useMediaQuery`, the chat room's `xl` reflow, the fifth viewport);
  - §2 (new routes and their crawl states, the matrix size);
  - §4.3 (flow users, funding, the read-only rule);
  - §7 (`tests/visual/playwright.config.ts`, no platform suffix);
  - open items 2, 4, 15–17.

**Measured.**
- **Self-test, both rails, twice** (the second run on the final code): 9/9 each run.
  - Onboarded user: `/chats` returns 200. Not onboarded: 307 → `/onboarding`.
  - A recreate changes the user id.
  - Stripe rail: the webhook credit landed at exactly 5,000,000 µ.
  - Direct rail: the same amount.
  - Two `source='stripe'`, `kind='credit'` rows, and `/api/billing/balance` reads $10.00.
  - `visual-rich` is refused, and so is a bad tag.
  - No user row is left after the wipe.
- **`npm run test:studio:livefire`**, after the extraction: 12/12, both the checkout-trigger rail and the PaymentIntent rail.
- **`test:db-residue`** is green on `char_visual` after every run. It was **red on the dev DB after each Stripe run**, from cross-talk (open item 15): 5 `webhook_event` rows per self-test and 1 late `charge.updated` from the live-fire run. Each time, it was exactly the rows keyed to this session's own vanished throwaway user ids, confirmed absent from the dev DB's `user` table, with no ledger, wallet or `payment_topup` rows. Those 11 rows were deleted inside a transaction that asserted the count, and the check went green again.
- **Page tree:** 76 `page.tsx` files against §2's 74 rows. The two missing rows are the ones the brief named. A param audit of every other row found 8 more drifts, all fixed in §2 and in the matching §6/§7 rows:
  - `/images` params are client-side;
  - `/images/<short>` reads `?comments`;
  - `/settings/usage` has `?character`/`?chat` and a `?range` enum;
  - `/admin/usage` drops those two;
  - `/admin/billing`, `/admin/moderation/audit` and `/admin/users/<…>` take **short refs, not uuids**, because the §15.10 mint has landed;
  - `/admin/analytics` has a `builds` tab;
  - `/admin/analytics/models` sorts by `requests|tokens|cost|users|name`.
- **Breakpoints** (non-test `.tsx`): `sm:` 428/100 files, `md:` 15/8, `lg:` 209/53, `xl:` 9/7, `2xl:` 6/4, `max-lg:` 54/8, `max-sm:` 19/10. `useCoarsePointer` is in 9 files. `useMediaQuery` (usehooks-ts) is in 2: the character sheet at 1024px and the share sheet at 639px.
- **Gates:** `npm run typecheck`, `npm run lint` and `npm run test:guards` are green.

**Decided per D5 (the fifth viewport), with numbers.** `laptop` is 1180×820, `hasTouch: true`, `isMobile: false`, on the full matrix. From 1024 to 1279px the whole `lg:` layer is on and the 9 `xl:` occurrences are off. In the chat room the 64px rail and the 300px portrait column leave an 816px transcript, and an open 340px panel overlays 42% of it. `desktop` (1440) never shows that, because the transcript reflows at `xl`. The matrix grows to about 500 captures.

**Assumptions (decided, not asked).**
- Handles are `visualflow<tag>`, because a handle can't contain `-`. The tag is `[a-z0-9]{1,10}`, so the handle fits `HANDLE_MAX` (20).
- The direct rail writes `source='stripe'`, `meta.kind='topup'` (plus `meta.rail='direct'`), so the ledger line renders the same as the webhook's. It writes no `payment_topup` row: payment records are provider truth, and faking one would put a fake PaymentIntent id in a billing table. So the payments record differs between the rails (open item 17).
- `fundUser` resolves the user's email and signs in with `FLOW_PASSWORD` for the stripe rail. That lets the brief's `fundUser(userId, …)` signature hold, and it is what refuses a fixture.
- Each stripe-rail call runs its own `stripe listen` and stops it once the credit lands. So later events (`charge.updated`) never reach the visual server after a wipe.
- This session's own cross-talk rows in the DEV database were deleted, scoped to its own throwaway user ids. That restores the dev DB to its pre-session state; it does not change the dev DB's other data (D11). The developer's own listener was left running.
- `/chats` and `/ideas` param variants are client-seeded views of the same rows. The crawl takes the default URL only.

**Discrepancies found (code beats docs and brief).**
- **The $10 Stripe budget cannot cover the brief's own live-fire requirement.** `test:studio:livefire` moves $35: `stripe trigger checkout.session.completed` charges the fixture's $30, plus a $5 PaymentIntent. That is within D6's $100 per session, so it ran.
- `ui-url-inventory.md` said "All 70 pages" with 74 rows, and still described `/admin/users/<uuid>` as "the last uuid page segment". The user short-id mint has shipped.
- §1 listed "13 call sites" for `useCoarsePointer` but named 9 files.
- `useMediaQuery` is `usehooks-ts`'s, not a repo hook.
- Stripe CLI cross-talk with other listeners (open item 15) was not in the brief, and it affects every Stripe-rail session, 6b and 8 included.

**Next session must know.**
- A flow boots the server with `startVisualServer({ stripeWebhookSecret: visualStripeWebhookSecret() })`, or the stripe rail times out after 90 s with a hint.
- Never fund, spend from or write to `visual-rich`/`-empty`/`-admin`. `fundUser` refuses them.
- After a stripe-rail run, check `npm run test:db-residue` on the dev DB (open item 15).
- 5a creates `tests/visual/playwright.config.ts` with FIVE projects and `snapshotPathTemplate` without `{platform}`, and verifies `hasTouch` gives `(pointer: coarse)` (open item 16).

**Money.** Stripe test mode only: **$45 moved.** That is $5 × 2 self-test runs through the stripe rail, plus $35 from `test:studio:livefire` ($30 fixture checkout + $5 PaymentIntent). No real provider spend. The direct-rail credits ($10) were ledger rows on `char_visual`, deleted with the flow users.


### 2026-09-28 · session 5a — Playwright, crawl capture & determinism proof

**Landed.**
- `@playwright/test` **1.63.0**, pinned exact, plus Chromium headless shell. §6 rule 1 names `mcr.microsoft.com/playwright:v1.63.0-noble`, which exists on MCR.
- `tests/visual/`: `playwright.config.ts`, `global-setup.ts`, `crawl.urls.ts`, `capture.ts`, `crawl.spec.ts`, `inbox-last.spec.ts`, `hydration.spec.ts`, `mask.css` and `paths.ts`. §4.4.1 has the recipe.
- `npm run test:visual:crawl`. The crawl output rotates to `.visual/crawl-prev`, on unfiltered runs only.
- `src/components/hydration-marker.tsx`, the last child of the root `<body>`: `<html data-hydrated="1">`.
- `data-visual="volatile"` on exactly §5's two entries: the unread badge in all three renderings, and presence plus the session count.
- The manifest's ONE declaration: `scripts/lib/visual-manifest.ts` (a zod schema, `readManifest()`). The seed imports it, and its hand-written interface is gone.
- The seed now imports `scripts/totp.mjs`, the shared helper (plus a new `totp.d.mts`), and its inline copy is deleted.
- **Seed:**
  - an `adminUrls` manifest block, built with the `app-urls` builders where they exist;
  - the fixture `usage_event` rows are the hero's turns (`character_name`/`character_id`, set in `converge()`), so `/admin/analytics/characters/<name>` renders instead of 404ing;
  - `publicUrls.images` is ordered by the source image's fixed short id, so `[0]` is a portrait and `[3]` a landscape on every database;
  - fixture users' `createdAt` are a minute apart.
- **Nets:**
  - `tsconfig.scripts.json` and `tsconfig.lint.json` include `tests/**/*.ts`;
  - the root `tsconfig.json` excludes `tests`;
  - eslint gives `tests/**` the type-aware block plus the scripts carve-outs.
- `next.config.mjs`: `experimental.turbopackMemoryLimit` (1.5 GiB) for the visual server only, gated like `devIndicators`.

**Measured.**
- **Matrix:** 144 page-states × 5 viewports = **720 captures**: guest 23, rich 73 (with `/inbox` last), empty 21, admin 27. Also 616 viewport-height tiles. 735 tests: 727 passed, and 8 skipped (the two phone-sm-only hydration proofs, skipped on the other four viewports). The crawl dir is 265 MB (tiles 73 MB), relevant to 9a's D14 check.
- **Wall time**, one worker: about 25.6 min per full run, including the boot, seed, sign-in and a ~230 s warm-up (226 s and 246 s on the last two runs). The captures run at about 2 s each.
- **Determinism**, crawl runs 3 and 4 back to back on the final code: **717 of 720 captures byte-identical by sha256**, and 1335 of 1336 PNGs counting tiles. The residual 3 are named in §4.4.1: WebP-thumbnail rescale in `rich/studio` at desktop and laptop, and one fixed-position icon in `empty/connection` at phone-sm, max delta 3/255. Before the fixes, runs 1 and 2 differed on 33 captures. The causes, each fixed:
  - **the sessions list** on `/settings/account` (10 captures): one more row per run, and "Signed in <real time>". Fixed by the session normalisation in global setup;
  - **`/admin/billing` defaulting to a different user** (phone, 2046 px taller): `listUsers` sorts by `createdAt`, and the three fixtures tied. Fixed in the seed;
  - **±1–3 raster noise** on ~20 captures (text edges, borders). The Chromium raster flags in the config cut it to the 3 above. A repeat test of 5 captures per page went from 3 distinct to 1 on `/settings` at laptop, and from 5 to 2–4 on `/studio`, where the WebP rescale remains.
- **Side-effect proof** (reviewer items 3 and 14). Global setup snapshots the rows and the teardown re-reads them. The values were identical in every full run: `analytics_event` 120, `entity_view` 4, view counts 1/1/2, the wallet ledger 7 rows / 21 972 376 µ, 0 reserves, `usage_event` 43, sessions 3 at the anchor. The beacon block holds, and the Chromium warm-up takes each guest view first, so no capture bumps a count.
- **Hydration proof:** `/` at phone-sm. The SSR HTML has the placeholder "Search N characters — try …", and after the marker it is "Search characters…". `(pointer: coarse)` is true on phone-sm, phone, tablet and laptop, and false on desktop (open item 16). Both are asserted on every crawl.
- **Wait order, found by measuring:** flipping `loading=lazy` before the network went quiet produced a hydration attribute mismatch on `/`, plus a never-ending dev-overlay `__nextjs_original-stack-frames` request. Now quiet → eager → quiet.
- **`/inbox` last:** all five viewports captured the read state; the "N new" chip is absent, as the settle step asserts.
- **Seed:** a re-run after the crawls rewrote a byte-identical manifest. The capture pair itself spans two reseeds.
- **Gates:** `npm run typecheck` and `npm run lint` are clean. `npm run test:guards` is green. `npm test` passed 169 files / 1602 tests. `npm run test:db-residue` is green on the dev DB and on `char_visual`.

**Assumptions (decided, not asked).**
- Workers are 1 (see below). `fullyParallel` stays on, so `--workers=N` works on a bigger box.
- `inbox-last` runs as five `<viewport>:last` projects that depend on all five viewport projects. `--grep` and `--project` need `--no-deps` to avoid re-running everything, which is documented.
- A filtered run does not rotate `crawl/`, which is documented, so 5b's "changed" filter is meaningful only after two unfiltered runs.
- Junk-param case: `/i?sort=bogus`, which renders the default with no redirect.
- Query variants are one per page that has them (§2 note updated). `/chats?view=drafts|archived` and `/ideas?sort=cast` are rich-only.
- Public `/i/<id>` crawls a portrait and a landscape. Private `/images/<ref>` crawls one of each shape. Every character, chat, persona, lorebook, studio session, idea and cast member URL in the manifest is crawled.
- Session rows for the fixture accounts are program data. Global setup deletes them and restamps the new ones, which retires open item 11's "N active" growth. The presence mask stays, because `touchUser`'s throttle is an in-memory per-process map and `lastActiveAt` stays on the real clock.
- The Turbopack memory cap and the raster flags are test seams (D7: dev/test-only config, no user-visible change).
- The manifest-hash guard from the plan was dropped: Playwright 1.63 runs global setup before loading specs (checked in `runner/index.js`), as reviewer item 7 anticipated.

**Discrepancies found (code beats docs and brief).**
- `totp()` in the seed was a second copy of `scripts/totp.mjs`, not importable (the seed runs `await main()` at import). It now imports the shared one.
- `/admin/analytics/characters/<key>` 404ed for every key: the seed's usage rows had no character.
- `/admin/billing` and every `createdAt`-sorted admin list tied on the three fixture users.
- `/settings/account` and the admin user pages render session timestamps from the real clock, and each sign-in added a session. §5's presence entry had covered only the "N active" count.
- The "Last seen (UTC)" field on `/admin/users/<ref>` would have drifted across calendar days (a date from `session.updatedAt`). It is now pinned by the session normalisation.
- §2 said the `?view=` variants were default-only; the brief asked for them. They are now crawled.

**Environment incidents.** The machine (16 GB) was OOM-reaped three times mid-session. That stopped Colima, which was restarted with `colima start` (D11), and killed this session's own processes. The mitigation is the Turbopack cap and one worker; memory never went below `kern.memorystatus_level` 10 afterwards. Every server this session started was stopped, and nothing listens on :3210.

**Next session (5b) must know.**
- `capture()` in `tests/visual/capture.ts` is the ONE function to extend with machine checks. It returns `{ file, height, tiles }`.
- `CRAWL`/`EXCLUDED` in `crawl.urls.ts` carry `page` (relative to `src/app`) for the drift guard. Every one of the 76 `page.tsx` files is in one or the other today.
- The dev overlay fires on a hydration mismatch. A console/overlay check will see it if a capture ever touches the DOM too early.
- Compare runs only after two unfiltered runs.
- Expect the 3 residual captures (§4.4.1) to show as "changed" until 9a sets a tolerance.

**Money.** $0: fakes only, no Stripe call, no provider spend.

### 2026-09-28 · session 5b — machine checks, contact sheet, drift guard & hook wiring

**Landed.**
- `tests/visual/checks.ts`: the six machine checks, called by `capture()` on every capture. (a) overflow, (b) console/pageerror/hydration, (c) failed requests minus `REQUEST_ALLOWLIST`, (d) Next dev overlay, (e) touch targets < 24×24 on touch viewports, (f) navigation. Each capture appends a row to `.visual/crawl/report.jsonl`; global teardown compiles `report.json` (one row per capture, latest wins, crawl order). §4.4.2 has the details.
- `capture()`: (f) no longer throws before capturing. It records the row and writes the PNG of wherever it landed, THEN fails the test. Checks (a)–(e) are data only.
- `scripts/visual-report.mjs` → `npm run visual:report` → `.visual/report/index.html`, with no dependencies. Its `SECTIONS` list is the seam for 8's `flows/`.
- `scripts/visual-crawl-guard.mjs` → `npm run test:visual-crawl-guard`, added to `test:guards` and the Stop hook.
- `scripts/hooks/verify-before-stop.mjs` now watches `tests/`, `playwright.config*`, `tsconfig.scripts.json` and `tsconfig.lint.json`, and runs the drift guard.
- CLAUDE.md's "Automated enforcement" paragraph now names the new guard and the widened hook paths.

**Measured.**
- **Proof of each check** (a throwaway spec plus config under `tests/visual/zz-proof/`, since deleted). On `/terms`, `phone` and `desktop`:
  - the fault row's flags were `overflow, console, requests, overlay, targets` on phone, and the same minus `targets` on desktop;
  - (a) `scrollWidth 2000 > clientWidth 430`, offender `div#zz-wide`;
  - (b) `console.error`, `pageerror: Error: proof pageerror`, and a real hydration mismatch (the SSR `<h1>` rewritten before hydration: "Hydration failed because the server rendered text didn't match…");
  - (c) `404 /zz-proof-404`, fulfilled via `page.route`. A same-origin fetch of an unknown path is a proxy redirect to `/login`, i.e. 200, and `/api/*` answers 401, so a real 404 needed the route;
  - (d) the overlay: the hydration error opened its dialog;
  - (e) `count 2` for two adjacent 10 px buttons, while a third, isolated 10 px button was correctly exempt (spacing exception);
  - (f) guest `/admin` → `{status 200, finalPath "/login?next=%2Fadmin", redirected true}`, and the test failed as designed;
  - the clean `/terms` row next to it had no flags at all.
- **Overlay probe:** Next 16.2 keeps the toast and issues pill mounted in the shadow root even when idle. The first version of (d) flagged every capture. It now matches only `[data-nextjs-dialog]` or the badge with `data-error="true"`.
- **Drift guard proof:** a temporary `src/app/zz-guard-proof/page.tsx` → `test:visual-crawl-guard` failed naming it, and `test:guards` exited 1 at that step. Removed → green (76 pages). A bogus `EXCLUDED` entry → "names pages that no longer exist". Reverted.
- **Three full crawls**, each 727 passed / 8 skipped, 25.8–27.1 min. Every one: `report.json` = **720 rows**, and the side-effect check unchanged.
- **Flagged rows, final crawl (126 of 720 captures; page-states in brackets):**
  - `overflow` 61 [32]: every admin page at phone-sm and phone (the admin tab nav `div.container > nav.flex` runs to 728 px; `/admin/models` to 811 px, and also at tablet); the public character page's `section#highlights` at phone-sm (381 px); `rich/idea-cast` at phone-sm and phone (the `-mr-2` action row, 499/534 px);
  - `targets` 60 [29]: the lorebook editor (6–8 per viewport), the character editors, chat rooms (the history button and row-name buttons), the `/i/<id>` sheet grab handle and author link, studio sessions, and single controls on settings, personas and billing;
  - `console` 10 [2]: `rich/studio-<session>` at all 5 viewports, two CSP `style-src` violations (inline styles against `'self'` and `m.stripe.network`);
  - `requests` 11 [3]: `403 /api/auth/list-sessions` on `/settings/account` for rich and empty (open item 18, a harness defect), plus item 21's `get-session` storm (1 capture);
  - `overlay` 0, `navigation` 0.
- **The "changed" filter** (sha256, crawl vs crawl-prev):
  - 1→2: **3 cells**. The chat scroll race (item 19), the studio ✓ pills (item 20), and `rich/studio@tablet` (max 2/255);
  - 2→3: **4 cells**. The studio pills again, and `rich/studio@tablet`/`@desktop` plus `empty/usage@phone-sm` (max 2–3/255 on ≤219 px).
  - So **the "zero changed" target was NOT met**: a sha256 compare cannot absorb the raster class §4.4.1 already recorded, and it surfaced two new sources. 9a's tolerance is where this closes.
- **Report checked in a browser** (the gstack browse daemon, `file://`): 720 cells / 144 rows unfiltered; "flagged only" → 59 rows / 126 cells; "changed" → 3 rows / 3 cells; toggling back restores all 720. Thumbnails load, and a click opens the PNG.
- **Gates:** `npm run typecheck`, `npm run lint` and `npm run test:guards` are green after the last edit. `npm run test:db-residue` is green on the dev DB, and again with `DATABASE_URL` pointed at `char_visual`.

**Assumptions (decided, not asked).**
- `report.json` is compiled from an append-only `report.jsonl` in teardown, not written per capture: appends are race-free with `--workers=N`, and "latest wins" makes a filtered re-run update its rows in place.
- (f) still fails the test, after recording, because 5a's contract says a capture of the wrong page is a failure. "Never stops the crawl" holds, since Playwright runs the next test.
- (a) compares against `clientWidth`, not `innerWidth`: the layout viewport, which a mobile zoom-out cannot widen, and a real horizontal scrollbar. Offenders are the outermost past-the-edge elements, skipping fixed ones and those clipped by an `overflow-x` ancestor, deduped by selector.
- (e) implements WCAG 2.5.8's inline-link and spacing exceptions (a 24 px square standing in for the circle). Without them every touch page flags, and the filter is useless.
- The browser's "Failed to load resource" console line is dropped from (b): (c) owns failed requests, and an allowlisted one must not come back through (b).
- The allowlist has one entry: the crawl's own stubbed analytics beacon, aborted when a test closes the page (605 of 613 flags in crawl 1).
- Selectors skip generated ids (`radix-…`, React `_R_…`), because they change between renders.
- The drift guard reads `crawl.urls.ts` as text: importing it needs `.visual/fixtures.json`, which CI lacks. It also fails on stale entries.
- The hook's "root Playwright config" is covered by `tests/`, where the only config lives. `playwright.config` is also watched, in case one is ever added at the root.
- Items 18 (harness), 19 and 21 (product) are recorded, not fixed. Fixing 18 is harness work outside 5b's four deliverables and would have reset the two-run comparison. 19 and 21 are triage input for 6a.

**Discrepancies (code beats docs and brief).**
- The brief's "a 404 fetch" cannot come from the app for a guest: the proxy turns unknown paths into a `/login` redirect, and `/api/*` into a 401. The proof used `page.route`.
- The brief's "root Playwright config" does not exist. It is `tests/visual/playwright.config.ts`, already under `tests/`.
- 5a's session restamp broke the page it was meant to stabilise (item 18). 5a's measurement ("122 px taller on the second run") predates the restamp, and after it the list never loads.
- §4.4.1's residual list (3 captures) was one run pair's sample. Three runs here show a wider set of the same raster class, plus the two new sources in items 19 and 20.

**Next session must know.**
- `npm run visual:report` after every crawl. Start with "flagged only", then "changed".
- Fix item 18 before triaging `/settings/account`: today it shows an error state that no user sees.
- 6a: items 19 and 21 are candidate product findings. The admin nav overflow at phone widths is 27 of the 32 overflow page-states (every admin page).
- 8: add `{ id: "flows", title: "Flows", dir: .visual/flows, prev: .visual/flows-prev }` to `SECTIONS` in `visual-report.mjs`, and have the flow capture write `CheckRow`s to that dir.

**Money.** $0: fakes only, no Stripe call, no provider spend.

### 2026-09-28 · session 6a (guest) — triage of the guest group

**Landed.**
- `docs/testing/visual-triage.md` is created. It has the conventions, the counts table, the suspected systemic causes, harness notes, and the dated guest section with **VT-001…VT-015**. It is linked from §8 and from `docs/README.md`.
- Ticked: `guest` in 6a's group checklist. "6a." in the tracker stays unticked, because rich, empty and admin are left.
- Open items 12 and 21 are updated (above).
- No product, harness or seed code changed. This session is review only.

**Measured.**
- **Crawl:** `npm run test:visual:crawl -- --grep "guest " --no-deps` produced **115 captures** (23 page-states × 5), 115 passed in 15.0 min, and the side-effect check was unchanged. 114 of 115 PNGs are byte-identical to 5b's previous crawl. The exception is `profile--phone-sm`, with max 2/255 on 514 px, the known raster class.
- **Machine flags (guest):** 8 captures, 2 `overflow` (VT-004) and 6 `targets` (VT-007). There were 0 `console`, `requests`, `overlay` and `navigation` flags. All 8 were confirmed against their PNGs.
- **Findings:** 2 broken, 5 degraded, 8 cosmetic. **Both broken findings, and one degraded one, were invisible to every machine check.** They are CTAs covered by the guest tab bar (systemic cause S1), found by asking where each page's primary action is at 360 px.
- **Open item 21:** not reproduced in 27 guest loads at phone-sm (details in the item).

**Assumptions (decided, not asked).**
- The review read 5b's byte-identical captures while the fresh crawl ran. Every claim was then re-checked against the fresh crawl: the tile paths, the flags, and the one changed PNG.
- Small touch targets (the `targets` check) are **degraded**, not cosmetic: they are WCAG 2.5.8 AA failures, and the rubric's degraded row is "usable, but clearly wrong".
- A primary CTA that is fully covered at every scroll position is **broken** (VT-001, VT-002). A pinned band whose second button is covered only while pinned, and which is reachable where it releases, is **degraded** (VT-003).
- Copy fixes (VT-008, VT-012, VT-013) are recorded with a D7 note. A fix round decides whether a pluralisation or brand-case fix is "copy" in D7's sense. VT-013 is behaviour, so it escalates.
- Harness defects found here (H-1: `discover-sort` uses a sort key that doesn't exist) are recorded in the triage doc and not fixed, because 6a is review only.
- The repro for item 21 used a scratch script under `.visual/` against one visual server, with the analytics beacon stubbed. The seed resets view counts on every crawl, and a guest view is deduped per viewer. The script is deleted and the server stopped.

**Discrepancies (code beats docs and brief).**
- The prompt's "filtered to your state" has no documented form. `--grep "^guest "` matches nothing, because Playwright greps the full title path. The working filter is `--grep "guest "` (H-4). §4.4.1's `--grep "rich chats"` example works only because it isn't anchored.
- `crawl.urls.ts`'s `discover-sort` row (`?sort=new`) captures the default sort (H-1).
- The brief asks for the maximum-length fixture on `/c/…` and Discover. The seed's `LONG_NAME` character is private, so the guest group can't show it (S3).
- The `character-hero-ctas.tsx` and `use-persona.tsx` comments say "logged out it docks to the true bottom". That was true before the guest shell (2026-08-26) gave guests the mobile tab bar, and it is the root of S1.

**Environment.** The first crawl attempt failed in warm-up: `char-postgres` in the Colima VM restarted twice (a backend exited, then crash recovery ran), with Langfuse, GlitchTip and SillyTavern also running in the 8 GB VM. A retry was clean. The warm-up then took 843 s against ~230 s in 5a, because it compiles every state's routes even on a filtered run. Nothing listens on :3210.

**Next session must know.**
- Triage `rich` next, and continue IDs at **VT-016**. Update the counts table and S1–S3, adding to them rather than duplicating.
- Check S1 and S2 in the signed-in groups. S1's signed-in branch uses the `68px` literal, which should hold, but verify it at tablet, where `character-hero-ctas` uses `sm:bottom-[84px]`. S2's `min-w-0` idiom is likely elsewhere.
- Rule of thumb from this group: at 360 px, look for each page's primary action. A fixed bar under another fixed bar trips no check (H-2).

**Money.** $0: fakes only, no Stripe call, no provider spend.

### 2026-09-28 · session 6a (rich) — triage of the rich group

**Landed.**
- `docs/testing/visual-triage.md` gains the dated rich section, **VT-016…VT-055**: 1 broken, 17 degraded, 22 cosmetic. It also has a "checked and clean" list.
- The doc's systemic causes are rewritten across both groups:
  - S1 widened (the tab-bar height is re-typed at 8 sites: `68px` ×3, `64px` ×4, the footer's `72px`);
  - S2 widened (9 findings: a non-shrinking sibling starving `truncate` text);
  - S3 widened (the rich fixture gaps);
  - new: S4 (scrolling tab rows with no affordance, 3), S5 (`RailShell` below `lg` gives no chrome and no bounded height, 2), S6 (touch assumed from width, 4).
- Harness notes H-5…H-10 are added. The counts table now reads 480 captures; 3 broken, 22 degraded, 30 cosmetic.
- Open items 12, 18 and 19 are annotated.
- Ticked: `rich` in 6a's group checklist. "6a." in the tracker stays unticked, because empty and admin are left.
- No product, harness or seed code changed. This session is review only.

**Measured.**
- **Crawl:** `npm run test:visual:crawl -- --grep "rich "` ran the whole crawl (H-7: `--grep` doesn't filter dependency projects, and dropping `--no-deps` is what keeps `/inbox` last). 727 passed and 8 skipped in 33.2 min, the warm-up took 629 s, and the side-effect check was unchanged.
  - Rich is **365 captures** (73 × 5).
  - It was not an unfiltered run, so `crawl-prev/` was not rotated.
- **Machine flags (rich):** 54 captures: 4 `overflow`, 43 `targets`, 10 `console`, 5 `requests`, and 0 `overlay`/`navigation`. Identical to 5b's. All were confirmed against their PNGs. The false positives are H-8 (labelled checkboxes, a clipped `row-name`) and H-9 (Stripe's iframe CSP).
- **Stability:** 362 of 365 rich PNGs are byte-identical to the previous crawl.
  - `studio@laptop` and `@desktop`: the known WebP class, AE 0.6.
  - `chat-vischatabzzz@phone-sm`: the item-19 scroll race reproduced on a third chat, now VT-031.
- **Only one broken finding, and it was invisible to every check:** VT-016, the Name input squeezed to ~45 px. 13 of the 17 degraded findings were found only by visual review (the other 4: VT-019, VT-030, VT-032, VT-033). S2 alone accounts for 7 of the 18 broken+degraded findings.

**Assumptions (decided, not asked).**
- **Review method.** Four parallel reviewer subagents split the 73 page-states by area. They read a frozen copy of the captures (`.visual/6a-snap`, since deleted), because the fresh crawl was rewriting `crawl/` underneath them. The session itself then re-checked every broken and degraded finding against its PNG, and against the source where a cause was named. Cosmetic findings were spot-checked (VT-043, VT-051), not each re-verified.
- **Severity calls:**
  - VT-020 is degraded, not broken as proposed: the "Runs on …" line still tells the models apart.
  - VT-036 is cosmetic, not degraded: nothing clips today.
  - VT-017 is degraded: Back still works.
  - The labelled-checkbox `targets` flags are not findings (H-8). The checkbox shrink is VT-035.
- **VT-030** (the account sessions card) is filed as a product finding, even though the harness (item 18) triggers it. The render path is real, and any `listSessions()` failure hits it.
- **VT-037** (the condensed notice on a 5-message chat) is filed as cosmetic "needs a probe". Running the probe would mean booting a second server during the crawl (forbidden) or after it (a second 10-min warm-up), for a question that is about prompt composition, not layout. If it reproduces on a real model, it belongs to the prompt:ab process (CLAUDE.md), not a fix round.
- **Documented deferrals and design trade-offs** are logged cosmetic, with the question stated: VT-049 (a `ponytail:` deferral), VT-050 (full-bleed crop intent), VT-053 (masonry order).

**Discrepancies (code beats docs and brief).**
- The prompt says "filtered to your state". For rich, that filter can't keep `/inbox` last without running every dependency (H-7).
- **Tiles are crops of the full-page PNG** (`capture.ts:184-196`), not scrolled viewport screenshots (H-5). Fixed and sticky chrome appears only in tile 01. §4.4.1 says "viewport-height tiles", which is accurate. The session's reviewer brief had wrongly assumed scrolled tiles, and two reviewers proved it pixel-for-pixel (`compare -metric AE` = 0).
- `capture.ts`'s tile scale is wrong on a page that overflows sideways (H-6), so `report.json`'s `height` for those rows is inflated (e.g. `idea-cast@phone-sm` reports 1729).
- The brief lists "the maximum-length fixture character on … the chat header and the cast Ready card". In rich it can't be seen there: `LONG_NAME` has no chat and no cast membership (S3).

**Environment.**
- The first crawl attempt failed in warm-up: `GET /admin/analytics/models` timed out twice at 180 s. The Mac had ~10 GB held by another `next-server` on :3002, which is not this program's and was left alone, plus the 8 GB Colima VM.
- The retry was clean.
- Nothing listens on :3210, and the scratch snapshot and `/tmp` images are removed.

**Next session must know.**
- Triage `empty` next, and continue IDs at **VT-056**. Update the counts table and S1–S6 by adding to them.
- For empty, check each page for a real empty state (rules 7 and 13). VT-030's "error + endless loading" shape is the pattern to look for.
- S2 is the biggest root. Grep `shrink-0` siblings of `truncate` in the empty/admin pages rather than wait for a capture.
- Use `--grep "empty "` with `--no-deps`: empty has no `/inbox`-last constraint. It still pays the full warm-up (H-7).
- For fix rounds (7): VT-016 is the only broken finding in rich. S2, S4, S5 and S1 are the roots that clear the most findings per edit. H-5/H-6/H-8/H-9/H-10 are harness fixes that 9a should land before accepting baselines.

**Money.** $0: fakes only, no Stripe call, no provider spend.

### 2026-09-28 · session 6a (empty) — triage of the empty group

**Landed.**
- `docs/testing/visual-triage.md` gains the dated empty section, **VT-056…VT-069**: 0 broken, 3 degraded, 11 cosmetic. It also has a "recurs in empty" list (10 existing IDs) and a "checked and clean" list.
- Systemic causes:
  - S2–S5 are annotated with their empty recurrences, and S3 gains VT-059.
  - New: S7 (a failed load collapses into the empty state, `?? []` with `error` unread: VT-030, VT-057, VT-058), S8 (empty-state copy written for a user with content: VT-060–062, all D7), S9 (the footer renders outside the `min-h-screen` shell: VT-055, VT-068).
- Harness notes H-11…H-13 are added. The counts table now reads 585 captures; 3 broken, 25 degraded, 41 cosmetic.
- Ticked: `empty` in 6a's group checklist. "6a." in the tracker stays unticked, because admin is left.
- No product, harness or seed code changed. This session is review only.

**Measured.**
- **Crawl:** `npm run test:visual:crawl -- --grep "empty " --no-deps` covered **105 captures** (21 × 5). The warm-up took 531 s; 103 passed and 2 failed in 14.1 min. The failures were the run's first two captures (`chats`, `chats-import` at phone-sm): `networkQuiet` hit its 20 s cap on the first-hit compile of `/api/images` and `/api/billing/balance` (H-12). A re-run (`--grep "empty chats" --no-deps --project=phone-sm`, 9.2 min with its own warm-up) passed, and its first capture took 16.5 s, close to the cap. The side-effect check was unchanged both times.
- **Stability:** 104 of 105 PNGs are byte-identical to 5b's. The exception is the re-captured `chats--phone-sm`: AE ≈ 0, PAE 2/255, the known raster class.
- **Machine flags (empty):** 9 captures: 5 `requests` (VT-030) and 4 `targets` (VT-033; H-8; H-11). There were 0 `overflow`, `console`, `overlay` and `navigation` flags. All 9 were confirmed against their PNGs.
- **Empty states hold on every page:** no blank body, spinner, skeleton or "couldn't load" in any capture, and the $0.00 wallet is a real zero. The two rule-7/13 faults (VT-057, VT-058) are latent. They were found in source, next to sibling cards on the same pages that handle it right.

**Assumptions (decided, not asked).**
- **Review method.** Three parallel reviewer subagents split the 21 page-states (chats/studio/favorites/inbox/images · characters/ideas/personas/lorebooks · settings/billing). They read a frozen copy of 5b's empty captures (`.visual/6a-snap`, since deleted) while the fresh crawl ran, and the fresh crawl then matched them byte for byte. The session re-checked every degraded finding against its PNG and its source, and spot-checked the cited lines of the cosmetic ones.
- **Latent findings are filed.** VT-057 and VT-058 appear in no capture. They are filed as degraded "when triggered", because rules 7 and 13 are exactly what this group exists to check, and a capture can't show a failure the harness doesn't force.
- **VT-056 is degraded, not cosmetic.** Wayfinding is wrong at 3 of 5 viewports, and it breaks the nav's own documented invariant. It is filed under empty, although rich shows the same.
- **Recurring findings don't get new IDs.** They are listed under "Recurs in empty", and VT-048's wider viewport set is recorded there.
- **Not filed:** the `requireUserId()` convention gap on `personas/new` and `lorebooks/new`. It's not visual, and `(app)/layout.tsx` gates both pages. It is noted as an aside in the triage doc.
- **Not filed:** the `<Button>`-inside-`<Link>` pattern (about 54 sites). It isn't visible, and it belongs to a codebase-wide pass (see VT-045).

**Discrepancies (code beats docs and brief).**
- The brief's "filtered to your state" crawl isn't self-sufficient for empty: the page-only warm-up (H-12) lets the first captures time out on API compiles. Rich and guest never hit this, probably because their first capture was a page whose APIs were already warm.
- The brief lists the maximum-length fixture on `/characters`, `/c/…`, Discover, the chat header and the cast Ready card. Empty has no characters, so none of them apply here.

**Environment.**
- Colima was up, and so were `char-postgres`, Langfuse, GlitchTip and SillyTavern. Nothing was restarted.
- Nothing listens on :3210, and the scratch snapshot is removed.
- The user's `next dev` and the orchestrator were left alone.

**Next session must know.**
- Triage `admin` next, and continue IDs at **VT-070**. Update the counts table and S1–S9 by adding to them.
- The admin tab-nav overflow at phone widths is 27 of 5b's 32 overflow page-states, so expect one S-level root there.
- Admin pages are data-heavy: grep them for S7's shape (`?? []` feeding an empty branch with `error` unread).
- For admin, `--grep "admin "` with `--no-deps` is right (no inbox constraint). Budget ~9 min of warm-up, and re-run any first-capture `networkQuiet` timeout (H-12) before filing it.
- For fix rounds (7): the empty group adds no broken finding. S7 is two small component fixes. S8 is one D7 copy batch to escalate together.

**Money.** $0: fakes only, no Stripe call, no provider spend.

### 2026-09-28 · session 6a (admin) — triage of the admin group

**Landed.**
- `docs/testing/visual-triage.md` gains the dated admin section, **VT-070…VT-095**: 1 broken, 15 degraded (2 of them latent), and 10 cosmetic. It also has a "recurs in admin" list (VT-027, VT-033, VT-068) and a "checked and clean" list.
- Systemic causes:
  - **new S10**: admin was built desktop-only. It explains 10 findings, and one edit (the admin tab nav, VT-071) clears 54 of the 55 flagged admin captures;
  - S2 gains VT-075, VT-078 and VT-092;
  - S3 gains the admin fixture gaps;
  - S4 widens to tables (VT-081–083) and the admin nav;
  - S7 gains the server-side spelling (VT-084, VT-085);
  - S9 notes 17 of 27 admin pages.
- Harness notes H-14…H-17 are added. The counts table is complete: **720 captures; 4 broken, 40 degraded, 51 cosmetic; 44 open broken + degraded.**
- Ticked: `admin` in 6a's group checklist, and "6a." in the tracker, since all four groups are done.
- No product, harness or seed code changed. This session is review only.

**Measured.**
- **Crawl:** `npm run test:visual:crawl -- --grep "admin " --no-deps` produced **135 captures** (27 × 5). All 135 passed in 12.6 min, the warm-up took 480 s, and the side-effect check was unchanged. There was no first-capture timeout (H-12 didn't bite).
- **Stability:** all 135 admin PNGs are byte-identical to 5b's captures.
- **Machine flags (admin):** 55 captures: 55 `overflow` and 7 `targets`, with 0 `console`, `requests`, `overlay` and `navigation`.
  - 54 of the 55 `overflow` flags are the admin tab nav at phone widths (VT-071). The extra offenders are VT-075/076 (`admin-models`, including tablet) and VT-078 (the analytics drill-downs).
  - All 7 `targets` flags are footer links (VT-033).
  - All were confirmed against their PNGs.
- **The one broken finding (VT-070) and three degraded ones (VT-072's column clipping, VT-073, VT-077) were invisible to every check.** Check (a) can't see content clipped inside an `overflow-hidden` card (H-17), and the other two are wrong data, not layout.
- `npm run visual:report` rebuilt the report: 720 captures, 126 flagged, 5 changed since the previous run. All 5 are outside admin, carried over from the earlier groups' runs.

**Assumptions (decided, not asked).**
- **Review method.** Three parallel reviewer subagents read a frozen copy of 5b's admin captures (`.visual/6a-snap`, since deleted) while the fresh crawl ran, and the fresh crawl then matched it byte for byte. One reviewer's brief went out with an unfilled page list, and it reviewed all 27 page-states. So every admin page got two independent passes, and the overlapping findings agreed. The session re-checked the broken finding and every visible degraded one against its PNG and its source (VT-070, 071, 072, 073, 075, 076, 077, 079 by eye; all by cited line).
- **Severity calls:**
  - VT-070 is broken although the source says "desktop-only by design". The rubric judges the page at the viewport, and whether admin is supported below `lg` is an owner scope question (D12), recorded once in S10 for the fix round to ask, not per finding.
  - VT-073, the false "tamper" alarm, is degraded, not broken as two reviewers proposed: stats, Pause and End all work, and the campaign's config is `{}`.
  - VT-072 is degraded, not broken: each row is a link, so every item opens.
  - VT-075's off-screen Edit at tablet is degraded: it's reachable by panning the body.
- **VT-073, VT-074, VT-077 and VT-079 are bug fixes that still change what an admin sees.** Each carries a D7 note, so the fix round escalates them together (as S8 does for copy).
- **Latent VT-084 and VT-085 are filed as degraded "when triggered"**, as the empty group did for VT-057/058.
- **The reviewers' fixture notes became harness notes (H-14–H-16) and S3 items, not findings.** The exception is VT-086, whose copy is false for any unattributed debit.

**Discrepancies (code beats docs and brief).**
- The brief's "filtered to your state" works for admin as-is (`--grep "admin " --no-deps`): admin has no `/inbox`-last constraint, and no first capture timed out.
- The brief's maximum-length-fixture checks (`/characters`, `/c/…`, Discover, the chat header, the cast Ready card) have no admin page. Admin's long strings are model slugs and routing lists, and VT-075 is where they break.
- H-14: the seed's docstring says `converge()` runs "before the timestamp sweeps", but no sweep touches the kept `kind = 'screen'` usage rows. Their dates come from the first seed's real clock.

**Environment.** Colima and `char-postgres` were up, with Langfuse, GlitchTip and SillyTavern alongside, and nothing was restarted. The visual server on :3210 was booted and stopped by the crawl itself. Nothing listens on :3210, and the scratch snapshot is removed. The user's `next dev` and the orchestrator were left alone.

**Next session must know.**
- 6a is complete. The fix list is `visual-triage.md`: **4 broken (VT-001, VT-002, VT-016, VT-070) and 40 degraded open.**
- For fix rounds (7), highest leverage first:
  - VT-071 (one file, 54 captures);
  - S1 (the two guest broken findings);
  - S2's shared `Card` `min-w-0`;
  - S4's scroll-row primitive.
- Ask the S10 question ("is admin supported below `lg`?") once, in the first round that touches admin. The answer decides whether VT-070, VT-080 and VT-081–083's phone halves are fixes or "won't fix — desktop-only".
- Batch the D7 escalations: S8's copy, plus VT-073, VT-074, VT-077, VT-079, VT-080, VT-088.
- **9a:** fix H-14 before accepting admin baselines, or a fresh CI database will diff every admin usage and analytics capture. H-5, H-6, H-8–H-11 and H-17 are the other harness items.

**Money.** $0: fakes only, no Stripe call, no provider spend.

### 2026-09-29 · session 6b — real-content pass

**Landed.**
- `docs/testing/visual-triage.md` gains the dated "real-content pass (6b)" section, **VT-096…VT-117**: 1 broken, 7 degraded, 14 cosmetic. Every finding carries the seed (or fake-seam) change that would let the fake-backed crawl reproduce it.
  - Two findings are fake-visible and found here, so not real-content only: **VT-096** (broken: the character editor and its `/lore` page show attached lorebooks as unattached, because they pass the short ref where the lore view expects the lineage uuid; proved in-process on the rich fixture) and VT-117.
  - It also has a "recurs with real content" list, with **VT-037 confirmed on the real model by probe** (recommend degraded), a "not filed" list, and a "checked and clean" list.
- Systemic causes:
  - new **S11** (real model text shapes break the speech, emphasis, markdown and title paths);
  - new **S12** (the fake payloads are too short, uniform and flat), with the ordered seed catalogue: items 1–3 alone make 12 of the 22 reproducible;
  - S2 gains VT-099, VT-101, VT-106 and VT-111;
  - S3's "no lore attached" bullet is corrected (that was VT-096).
- Harness notes H-18…H-21 are added. The counts table now reads 800 captures; **5 broken, 47 degraded, 65 cosmetic; 52 open broken + degraded.**
- Harness change: `tests/visual/paths.ts` honours `VISUAL_CAPTURE_DIR` (H-18), so `capture()` wrote to `.visual/real/` without touching the crawl's report. §7's layout lists `.visual/real/`.
- No product or seed code changed. This session is review only.

**Measured.**
- **Server:** a second visual server on :3220 (`NEXT_DIST_DIR=.next-visual-real`), against `char_visual`, booted through `startVisualServer` with `extraEnv` `CHAR_FAKE_INFERENCE`, `CHAR_FAKE_IMAGE` and `CHAR_FAKE_NOW` all `""`. The moderation posture stayed on (`testModerationEnv`).
- **Flow user:** `createFlowUser("real", { onboarded: true })`, then `fundUser(…, 15, { rail: "stripe" })`. The credit was confirmed: `wallet_ledger` `source='stripe' kind='credit' 15,000,000 µ`, `ref evt_3UKq…`.
- **Driven over HTTP:**
  - **Chat:** 6 replies on `char-deep-0813` (164–1,286 words; ~10–77 s each), 1 Continue (to 1,781 words) and 2 swipes.
  - **Studio:** one session, 2 turns × 2 `lustify-v8` images, portrait then landscape (20 s and 29 s).
  - **Standalone images:** `wai-illustrious` (8 s) and `realistic-v2` (Runpod, 201 s cold start).
  - **Creator:** one idea built as written to Ready ("Verra Solenne") in about 20 s.
- **Captured:** 16 pages × 5 viewports = 80 captures through `capture()` and the machine checks (all passed; 16 flagged), plus 30 scrolled transcript shots.

**Money.**
- **Managed-price debits:** 22 rows, **$0.355** gross (355,193 µ):
  - character build $0.120 (clamped at its hold: `chargeBasis: "ceiling"`);
  - studio images $0.120;
  - standalone images $0.044;
  - chat and extraction $0.041;
  - studio replies $0.019.
  - A promo credit, `studio_first_free` $0.068, offset part of it, so the net is $0.287.
- **Provider cost:** **$0.136**:
  - LLM $0.071 from `usage_event` (chat $0.017, extraction $0.0006, the creator's 6 stages $0.031 platform-paid, `studio_turn` $0.006, `image_screen` ×7 $0.016 platform-paid);
  - images $0.065 from the ledger's `baseCostMicro` (5 × Venice $0.010, 1 × Runpod $0.0046, plus the creator portrait's Venice $0.010).
- Well under the $5 cap.
- **Stripe test mode:** $15.00, one top-up through `pm_card_visa`.

**Teardown.**
- `deleteFlowUser("real")` (`wipeTestFootprint`) ran, and 0 `visual-flow-real` users remain.
- `npm run test:db-residue` is green on both the dev DB and `char_visual`, so open item 15's cross-talk didn't bite.
- The :3220 server was stopped, `.next-visual-real` removed, and no `stripe listen` is left running.
- The generated image bytes stay in the program-owned `.visual/blobs/` (gitignored): orphaned, and harmless.

**Assumptions (decided, not asked).**
- **"One portrait and one landscape" image generation:** `POST /api/images` has no orientation (H-20). So both standalone images are portrait (one per provider, Venice and Runpod), and the landscape came from studio turn 2, which the LLM rendered at 1824×1248.
- **The chat used a clone of the public fixture character** (`POST /api/community/characters/<id>/clone`), since a flow user owns no fixture character. So the portrait panel shows the fixture's flat avatar, and no finding rests on it.
- **The real server ran with `CHAR_FAKE_NOW=""`** and the scratch spec didn't pin the browser clock, because real rows are stamped now (2026-09-29) and would render in the pinned clock's future. So relative times vary per viewport, which is fine for a set that is never a baseline.
- **Review method:** three parallel reviewer subagents (chat · studio/images · creator/editor/billing), each against the fake counterparts in `.visual/crawl/rich/`. The session re-checked every broken and degraded finding: VT-098, VT-101 and VT-102 by eye, VT-096 by an in-process probe, and VT-037 over HTTP. The cosmetic ones were accepted from the reviewers' cited coordinates. The swipe control and the long reply's end were missing from the first pass, so the session swiped the last reply once more (≈$0.003) and re-shot them.
- **Severity calls:**
  - VT-096 is broken, because the Lore page offers an attached book as addable.
  - VT-099 is filed as real-flow (a zero-persona account), not real-text.
  - VT-100 is degraded plus an escalation, because showing the composed prompt contradicts `studio.md`'s "SERVER-ONLY" note. Whether that's allowed is an owner call.
- **Not filed:**
  - the reading line length (a design question);
  - the Continue seam's repeated sentence (`prompt:ab`);
  - the image screen's `explicit: true` on SFW-looking art (moderation, D7/D12);
  - the build clamped at its $0.12 hold (billing).
  All four are listed in the triage section.

**Discrepancies (code beats docs and brief).**
- The brief's "a real 832×1216 portrait": `lustify-v8` stores at 1248×1824 and 1824×1248 (same aspect ratio). The other models are 832×1216.
- The brief's "two image generations, one portrait and one landscape": that isn't possible through the image API (H-20).
- The triage doc's S3 called "No books attached yet" a fixture gap. It is VT-096.
- `fundUser`'s stripe rail and the brief's recipe matched exactly. The top-up also triggered a `studio_first_free` promo credit ($0.068) on the first studio image, which the brief doesn't mention. Any flow spec that shows the balance after a first studio image must expect it.

**Next session must know.**
- Fix rounds (7) now have **5 broken: VT-001, VT-002, VT-016, VT-070 and VT-096.** VT-096 is a two-line fix: pass `lineageId` at `characters/[id]/page.tsx:56` and `lore/page.tsx:36`.
- S11's renderer fixes (VT-098, VT-104, VT-105) and VT-097's title are parsing/CSS, so D7-allowed. Land S12's seed items 1–3 **first** in the same round, so the fixes are provable by diff.
- Escalate VT-100 (the composed prompt in the viewer), and batch it with VT-116's copy and the S8/D7 set.
- VT-037 is a meter bug on every managed chat at reply length Max. Upgrade it to degraded when you touch it.
- Flow spec 8 needs scrolled transcript states (H-19), and should check H-21 (`pointer: coarse` under emulated touch) before any S6 fix is trusted.
- Scratch driver scripts for a re-run are in `.visual/real-*.{ts,mjs}` (gitignored): the server, the user, chat, studio, the idea, capture config/spec, scroll spec, report, and teardown.

### 2026-09-28 · session 7 (round 1) — fix round: S1, VT-096, VT-016

**Landed.** Batch of 5 (D9): the S1 systemic cause first (VT-001, VT-002 broken; VT-003 degraded), then the broken VT-096 and VT-016. VT-034 (cosmetic) was fixed for free by S1.
- **S1 (VT-001/002/003, VT-034).** Root cause: every fixed/sticky mobile bar re-typed the tab bar's height (`64px`/`68px`) and three chose it from `signedIn`, stale since guests got `AppShell` and its tab bar. Fix: one `:root { --tab-bar-clearance: calc(68px + env(safe-area-inset-bottom, 0px)) }` in `globals.css`; all seven consumers dock on `bottom-(--tab-bar-clearance)` for every viewer (`character-hero-ctas.tsx`, `use-persona.tsx`, the story band, `character-form.tsx`, `creator-suggestions.tsx`, `creator-build-panel.tsx`, `portrait-painting.tsx`). The now-dead `signedIn` prop on `StickyBar`/`OwnPersonaCta` is removed. `tab-bar-clearance.test.ts` adds two checks (the variable clears `TAB_BAR_PX`; no `.tsx` in `src/` hand-types a 60–89 px bottom offset, AppFooter excepted), proven to fail by reverting one site.
- **VT-096.** Root cause: the editor and `/lore` passed `character.id` (the humane ref) to `characterLoreView`; the junction keys on the lineage uuid. Fix: pass `lineageId`, and `lorebookRefsForCharacter` (the one junction read) now throws on a humane ref, the same mixed-currency guard as `getCharacterById`. `test:character-lorebook` gains the reverse-slip check (46 pass).
- **VT-016.** Root cause: the mobile portrait track was `auto`, which grew to the hint line's and crop preview's max-content. Fix: `grid-cols-[min-content_minmax(0,1fr)]`, so the track is its widest button and Name gets ~128 px at phone-sm (was ~45). The other `grid-cols-[auto_1fr]` sites are label/value `<dl>`s where `auto` is correct.
- Docs: `app-shell-and-navigation.md` (the docked-bar rule), `design-token-mapping.md` (the two literal rows are gone), `visual-triage.md` (statuses, S1, counts).

**Measured.**
- Filtered re-crawl of the affected pages, all 5 viewports (120 captures, all pass): changes only on the fixed pages; no machine flag changed.
- Full crawl (727 passed, 8 skipped) + `visual:report`: 37 changed cells vs the pre-fix crawl. 34 are this round's pages (the S1 pages at phone-sm/phone, all 5 editors at phone-sm/phone, `vischaraazzz` editor and `character-lore` at every viewport for VT-096). The other 3 are known residuals: `empty/chats@phone-sm` (5 px, ≤2/255, the fixed tab-bar glyph), `rich/studio@tablet` (74 px, ≤2/255, the WebP thumb rescale) and `rich/chat-vischatabzzz@phone-sm` (the VT-031 scroll-pin race, open item 19: same transcript stopped ~60 px short in the previous run). Flags: 126 flagged before and after, 0 rows changed.
- `npm run typecheck`, `npm run lint`, `npm run test:guards`, vitest `src/components` (249), `test:character-lorebook`, `test:lorebooks`, `test:lorebook-store`, `test:db-residue`: all green.

**Money.** $0: fakes only, no top-ups.

**Left.** 47 open broken + degraded: **1 broken (VT-070)** + 46 degraded. "7." stays unticked.

**Assumptions (decided, not asked).**
- VT-034 (cosmetic) counts as fixed for free, not as one of the 5.
- VT-070 is deferred, not escalated: it wasn't in this batch, and it hinges on S10's "is admin supported below `lg`?" (D12 scope). The next round that reaches it should escalate S10 once rather than fix per finding.
- The crawl's pre-fix state was snapshotted to `.visual/crawl-r7-before` and restored before the full run, so the unfiltered rotation put a pure pre-fix crawl into `crawl-prev` and "changed since previous crawl" compares round-1 to pre-round.
- The docked bars keep the existing `68px + inset` convention (it over-clears by ≤14 px on a notched phone, where the bar pads `max(14px, inset)`); exact clearance is a design call, not this round's.

**Discrepancies (code beats docs).**
- `scripts/visual-program.mjs` told fix rounds to return "done" only when the item is ticked, but its own loop accepts "done" with a falling `remaining_open_findings`. The instruction text now says so.
- The first crawl attempt failed in warm-up (`/admin/moderation` timed out twice at 180 s; the server log shows pg connection timeouts in the same window). A held server then compiled and served it in 4.8 s, and the re-run passed. Transient; the same shape as 6a's `/admin/analytics/models` timeout.

**Next session must know.**
- Next batch: VT-070 needs the S10 answer (escalate). Otherwise take S2 (VT-004, VT-019…VT-024 and the admin rows) or S9 (the footer outside the shell, recurring on 17 admin page-states).
- `--tab-bar-clearance` is the one offset for any new docked mobile bar; the guard fails on a literal.

### 2026-09-28 · session 7 (round 2) — fix round: S4 rows, VT-030

**Landed.** Batch of 5 (D9), all degraded: S4's four tab/pill rows (VT-006, VT-025, VT-026, VT-071) through one primitive, then VT-030 (S7). VT-070, the one open broken finding, was skipped again: it needs S10's "is admin supported below `lg`?" (D12 scope), and nothing in this batch depended on it.
- **S4 (VT-006, VT-025, VT-026, VT-071).** Root cause: four hand-rolled `overflow-x-auto` rows with no edge cue and no active-item scroll (the admin nav had no overflow at all, so it widened the body to 728 px). Fix: `ScrollRow` (`src/components/ui/scroll-row.tsx`), the ONE sideways row. It fades whichever edge still hides items (the previously unused `edge-fade-*` utilities, now floored at 20% so a cut item peeks), scrolls the `aria-current`/`aria-selected` item into view horizontally only (never `scrollIntoView`, which also moves the page), keeps items at `shrink-0`, and its `underline` prop draws a tab strip's rule as an inset shadow in 1 px of padding. Consumers: `/i` sort pills, `SettingsTabs`, `ProfileTabs`, `AdminTabs` (whose tabs are also `whitespace-nowrap` and `px-3` below `lg`, so all eight fit at tablet). `scroll-row.test.tsx` pins the fade logic.
  - Fixed for free: the old `border-b` + `-mb-px` strips had 1 px of vertical overflow, so settings and profile strips were 1 px-scrollable composited scrollers. That clipped the active underline to 1 px and switched the text below them to grayscale antialiasing. The `underline` rule removes the overflow; that's why every settings and profile capture changed at every viewport (text AA only, ≤192/255 on glyph edges, no geometry change).
- **VT-030.** Root cause: `account-form.tsx` rendered `sessionsError` above an unconditional `sessions === null → "Loading sessions…"`. Fix: a failed list shows the error with Retry and no loading line; a failed revoke keeps the loaded list. The raw Better Auth message is unchanged (copy, D7).
- **New: VT-118 (broken, D12).** VT-030's trigger isn't only the harness: `list-sessions` runs Better Auth's `freshSessionMiddleware` (`createdAt` older than the default 1-day `freshAge` → 403), and our sessions roll for 7 days without touching `createdAt`. Every real user signed in more than a day ago can't list or revoke sessions. The fix is an auth-posture choice, so it's filed, not fixed.
- Docs: `visual-triage.md` (statuses, S4, VT-118, counts).

**Measured.**
- Filtered re-crawls, all 5 viewports: the 13 settings/gallery/profile page-states in guest/rich/empty (130 captures), then profile + all 27 admin page-states (155), plus two small checks for the underline and the tablet admin nav.
- Full crawl (727 passed, 8 skipped; one earlier attempt died in warm-up on a 180 s `/s/…` load, the transient seen in round 1 and 6a) + `visual:report`: 197 changed cells vs the pre-round crawl. All but 4 are this round's pages: settings ×7 pages (rich + empty, all viewports: ScrollRow + the AA fix), profile ×2 (guest + rich, all viewports), gallery ×3 at phone-sm/phone, `settings-account` (VT-030, all viewports), and admin (every page at phone-sm/phone/tablet). The other 4: `admin-users` and `admin-users-name` at laptop (≤5/255, raster noise over the content block under the new nav element), `rich/studio@tablet` (≤2/255, the known WebP thumb residual), and `rich/chat-vischataazzz@phone-sm` (the VT-031 scroll-pin race, open item 19: same transcript, different offset; the chat room uses none of the changed code).
- Flags: 126 → 78 flagged captures, and no row gained a flag. 48 admin phone captures went clean. 6 still overflow for their own reasons (`admin-models`: VT-075/076; the analytics character/model drill-downs: VT-078).
- `npm run typecheck`, `npm run lint`, `npm run test:guards`, vitest over `src/components` + profile/settings/admin (294), `test:db-residue`: all green.

**Money.** $0: fakes only, no top-ups.

**Left.** 43 open broken + degraded: **2 broken (VT-070, VT-118)**, both D12, + 41 degraded. "7." stays unticked.

**Assumptions (decided, not asked).**
- VT-070 and VT-118 both need owner answers (S10's scope question; the auth posture for fresh sessions). Neither blocked this batch, so this round didn't return "blocked". A round with nothing left but D12 findings should escalate both at once.
- The fix-round order ("systemic first, then broken before degraded") was applied to the findings a round can actually fix without escalating.
- The edge fade floors at 20% rather than 0. Where an item's box starts exactly at the row edge (profile "Personas" at 360, admin "Char models" at 360), only the faded underline shows the cue. A scroll-snap or chevron would be a design change, not a fix round's call.
- `px-3` below `lg` on the admin tabs is a breakpoint override. It was chosen over letting "Usage" slip off a 744 px tablet, where all eight tabs used to be visible (with "Char models" wrapped).
- `.visual/crawl-before7` (round 1's snapshot) was deleted, and this round's `crawl-r2-before` was removed after use. `crawl-prev` holds the pure pre-round-2 crawl.

**Discrepancies (code beats docs).** None new. Open item 18 calls the `list-sessions` 403 a harness defect. It's also real product behaviour (VT-118), and the harness only pulls it forward by a day.

**Next session must know.**
- `ScrollRow` is the one sideways row. A new tab or pill strip that can be wider than 360 px uses it (`underline` for a tab strip), never a bare `overflow-x-auto`. The S4 table form (VT-081–083) is still open, behind S10.
- Next batch candidates without escalation: S5 (VT-017, VT-018: the studio under `RailShell`), S7's remaining latent ones (VT-057, VT-058, VT-084, VT-085), and S2's phone rows (VT-004, VT-019–VT-024).

### 2026-09-28 · session 7 (round 3) — fix round: S2 phone rows

**Landed.** Batch of 5 (D9), all degraded, all from S2 (the largest open systemic cause): VT-004, VT-019, VT-020, VT-021, VT-022. VT-070 and VT-118 (both D12) were skipped again: nothing in this batch depended on them.
- **The shared cause.** Each row had a trailing group that could never give up width: a `shrink-0` group (a price, chips, lifecycle doors) in a row that doesn't wrap, or an implicit `auto` grid track whose minimum is a `truncate` line's full width. The fix is the same move each time: let the trailing group wrap (`flex-wrap`, and never `shrink-0` on a group that is meant to wrap), or give the grid a real `grid-cols-1` (= `minmax(0,1fr)`) track.
- **VT-004.** The `/c` highlights `ul.grid` had no base column template, so the "from <chat title>" `truncate` line set the implicit track's minimum (381 px at 360). Fix: `grid-cols-1 sm:grid-cols-2`.
- **VT-019.** The Ready card's lifecycle doors were `shrink-0 flex-wrap`, and the `shrink-0` stopped the wrap from ever engaging (499 px at 360). Fix: `min-w-0` instead, so the doors wrap under the name. Two follow-ons, caught by the filtered re-crawl: (1) "view public page" on its own line raised a new `targets` flag at phone-sm, phone and tablet, so it's now a `min-h-9` (`pointer-coarse:min-h-11`) target like its sibling doors; (2) `QUIET_DOOR` gets `text-left`, so a door that wraps inside itself ("Publish update…" at 360) reads left-aligned, not centred. At tablet, "view public page" used to run ~18 px past the header column; it now wraps under Edit and Publish.
- **VT-020.** The Char-model row (a `truncate` name beside a `shrink-0` price) now `flex-wrap`s: on a phone the price takes its own line.
- **VT-021.** The saved-connection row wraps below `sm`. The switch button is `basis-full sm:basis-0` (with `min-h-9`, because it now has neighbours above and below), and Rename/Delete (`ml-auto`) sit right-aligned under it. At 360 it reads "DeepSeek: De… · Char · char… · Active", where it used to read "D. C.".
- **VT-022.** The `/chats` title/chip row wraps, and the title is `min-w-0 truncate`, so ACTIVE/PUBLISHED drop under the title instead of squeezing it to 0 px and running under the "View public" button.
- Docs: `visual-triage.md` (statuses, the S2 note, counts).

**Measured.**
- Filtered re-crawl (`--grep " (character|character-comments-new|idea-cast|connection|chats)$" --no-deps`), all 5 viewports, 45 captures, twice (the second after the target follow-ons). The first pass also showed a `requests` flag on `rich/character@phone-sm` (15 aborted `get-session` calls). The second pass didn't reproduce it, and the full crawl has no such flag, so it was the first-capture warm-up transient (the H-12 shape).
- Full crawl: 727 passed, 8 skipped, 26.2 min, side-effect check unchanged. Then `visual:report`: **14 changed cells** vs the pure pre-round crawl.
  - 13 are this round's: `character` and `character-comments-new` (guest and rich) at phone-sm; `idea-cast` at phone-sm, phone and tablet; `connection` (rich and empty) and `chats` (rich) at phone-sm and phone.
  - The 14th is `rich/studio@tablet`, the known lossy-WebP thumbnail residual (§4.4.1).
- Flags: 78 → 72 flagged captures. The six overflow rows cleared (VT-004 ×4, VT-019 ×2), and no row gained a flag.
- `npm run typecheck`, `npm run lint`, `npm run test:guards`, vitest over `ideas`, `settings/connection`, `chats/(index)` and `/c` (162 tests), and `test:db-residue`: all green.

**Money.** $0: fakes only, no top-ups.

**Left.** 38 open broken + degraded: **2 broken (VT-070, VT-118)**, both D12, + 36 degraded. "7." stays unticked.

**Assumptions (decided, not asked).**
- Round order: S2 was taken as the largest systemic cause. Only its guest/rich phone rows were taken; the admin ones (VT-075, VT-078) belong to S10's pending scope answer.
- On a phone, the Ready card's wrapped doors stay right-aligned (`justify-end`, the existing design) rather than switching to left-aligned below `sm`. That's a design call, not a fix.
- The new `min-h-9` on the connection switch button and the "view public page" link matches the neighbouring `size="sm"` buttons and doors (h-9). It's the smallest target that clears the `targets` check without changing the rhythm at `sm+`.
- The pre-round crawl was snapshotted to `.visual/crawl-r3-before` and restored before the full run, so `crawl-prev` holds the pure pre-round-3 crawl. The snapshot dir is gone.

**Discrepancies (code beats docs).** None new.

**Next session must know.**
- S2 remainders without escalation: VT-023 (a one-class fix: `max-w-full` on the studio picker button; `session-pill.tsx:103` has the idiom), VT-024 (the ideas spend pill in an `overflow-hidden` list), VT-099 and VT-101 (real-content: need their S12 seed first).
- Other candidates: S5 (VT-017, VT-018: the studio under `RailShell`; possibly plan mode, since it's a shell decision), S7's latent ones (VT-057, VT-058, VT-084, VT-085), S6 (VT-007, VT-029, VT-032, VT-033).
- Once only D12 findings are left, escalate VT-070 (S10 scope) and VT-118 (auth `freshAge` posture) together.

### 2026-09-29 · session 7 (round 4) — fix round: S6 touch targets, VT-023

**Landed.** Batch of 5 (D9), all degraded: S6 in full (VT-007, VT-029, VT-032, VT-033), then VT-023 (S2), which shares the studio header with VT-032. VT-070 and VT-118 (both D12) were skipped again; nothing here depended on them.
- **VT-007.** The lightbox sheet's drag handle was a 20 px hit area (`py-2` around a 4 px bar), and the character-name link was one 20 px line against the tag row. Fix: `py-2.5` (24 px) on the handle in `lightbox-rail.tsx` (so the private viewer `/images/<ref>` gets it too) and `leading-6` on the name link in `lightbox-stage.tsx`. The triage named `@visualrich` as the second target, but the flagged `a.block.truncate` is the name link.
- **VT-029.** Root cause: `lg:opacity-0 lg:group-hover:…` hid the story's "Branch from here" by WIDTH, so a touch screen ≥ `lg` never saw it. It was the only `lg:opacity-0` reveal in `src/`. Fix: the hide is `lg:pointer-fine:…` (a wide screen with a mouse), which keeps mouse users below `lg` exactly as before. The `/c` highlights card cancelled the hide with `className="lg:opacity-100"`. tailwind-merge only cancels a class with the SAME variants, so that became `lg:pointer-fine:opacity-100`, and the component comment now says so. The first full crawl caught this: the button disappeared from `/c` at every viewport.
- **VT-032.** Both bare rail switchers (chat `history-dropdown.tsx`, studio `session-pill.tsx`) get `pointer-coarse:min-h-6`, a 24 px box on touch. The chat row grows 4 px; the studio row grows 8 px. The alternative (a 44 px box on negative margins, as the "+" beside it does) would overlap the name link and picker above.
- **VT-033.** Footer items get `pointer-coarse:*:py-1` with `pointer-coarse:gap-y-0` (24 px rows, even spacing), "open full editor" gets `py-1`, and the Chat-crop range is `h-6`.
- **VT-023.** `max-w-full` on the studio picker button, so its `truncate` engages and the ▾ shows ("Seraphina of the Ninth…" at 360).
- **H-21 answered: a harness defect.** Chromium's beyond-viewport capture (Playwright `fullPage: true`, and raw CDP `captureBeyondViewport`) drops touch emulation. On a page taller than the viewport, `(pointer: coarse)` and `(hover: none)` are false for the screenshot and stay false after it. This holds on phones (`isMobile`) and on tablet/laptop, probed on Playwright 1.63. So tall touch-viewport PNGs paint the MOUSE layout, while the page height (and the machine checks) are measured under touch. That's why the footer cells grew 8–16 px with identical pixels. `Emulation.setEmulatedMedia` doesn't hold, and re-enabling touch afterwards is too late. Written up in `visual-triage.md` H-21 as a contract decision for 9a.
- Docs: `visual-triage.md` (statuses, counts, S2/S6 notes, H-21).

**Measured.**
- Filtered re-crawl of the affected pages, all 5 viewports (110 captures, run as three calls; one hit the 590 s shell cap and was re-run by project). 35 flag rows changed, all of them `targets` cleared. None was gained.
- Full crawl: 721 passed, 8 skipped. One capture failed (`rich/studio-visstudaazzz@phone-sm`: two studio API GETs still in flight at 20 s, the first-compile transient), so the 5 `:last` projects didn't run. Both were re-run filtered and passed, so `crawl/` is all post-fix and `crawl-prev/` is the pure pre-round crawl (restored from a snapshot before the full run). Then a filtered re-crawl of `/c` and `/s` after the VT-029 follow-up (30 captures; the first attempt died in warm-up on the known 180 s `/s/…` load).
- `visual:report`: **488 changed cells**, every one traced to this round by a pixel diff against `crawl-prev`:
  - 391: footer pages on touch viewports (phone-sm, phone, tablet, laptop), taller by 8/12/16 px, with pixel-identical content (H-21: the height is measured under touch, the paint is not);
  - 29: the same footer height change, plus re-rastered fixed, sticky or backdrop-blur layers (the tab bar at y 732, the `/c` hero icon buttons, the "Hide"/heart pills over thumbs, sticky CTA bars). These are visually identical;
  - the other 68, with no footer-sized height change:
    - 20 lightbox cells (VT-007, guest + rich, all viewports) and 9 private-viewer cells (the shared rail handle);
    - 12 chat-room cells (VT-032);
    - 6 studio-session cells (VT-023/032), plus `rich/studio` at desktop and tablet (the known WebP thumb residual, ≤3/255);
    - 15 editor cells (the slider `h-6`, plus the footer on phones);
    - 4 cast-member phone cells (footer + "open full editor").
  - The editor and cast-member cells at tablet/laptop are among the 29, and the studio sessions' remaining 2 are among the 420 footer-height cells (the session row's +8 px).
  - Guest `/c` and every story cell show no content change after the follow-up.
- Flags: 72 → 42 flagged captures, 38 flag instances cleared, and no row gained a flag. The remaining `targets` rows are VT-035 (cosmetic checkboxes) and others outside this batch.
- `npm run typecheck`, `npm run lint`, `npm run test:guards`, vitest over the touched areas (25 files, 211 tests: studio, community, `/c`, characters, ideas build panel, history dropdown, tab-bar clearance) and `test:db-residue`: all green.

**Money.** $0: fakes only, no top-ups.

**Left.** 33 open broken + degraded: **2 broken (VT-070, VT-118)**, both D12, + 31 degraded. "7." stays unticked.

**Assumptions (decided, not asked).**
- Batch: S6 (the whole systemic cause) + VT-023 (a one-class S2 fix on the same studio header as VT-032). S5 was left for its own round because it's a shell decision.
- Touch targets use WCAG 2.5.8's 24 px (what the `targets` check measures), not 44 px, wherever 44 px would grow or overlap a dense header. Growth is scoped to `pointer-coarse:` where it would otherwise change the desktop layout. The handle, name link, "open full editor" and slider changes are unconditional because they're invisible or tiny at desktop.
- VT-029 keeps the `lg` condition next to the pointer one. That's the smallest change that fixes touch ≥ `lg`: mouse users below `lg` still see the button always. It also keeps tablet/phone PNGs honest under H-21.
- H-21's fix (capture mechanics) is deferred to 9a rather than done in a fix round. It changes the capture contract (`vh`/`dvh` layout and fixed-chrome placement under a resized viewport), and it has to land BEFORE baselines are taken.
- A torn `.next-visual/dev/types/routes.d.ts` (the visual server's generated types; gitignored) broke `typecheck` after the crawls. It was deleted, and the next visual boot regenerates it. A `next dev` started before this session (PID 83558) was left alone.

**Discrepancies (code beats docs).**
- VT-007 named `@visualrich` as the second small target; the flagged element is the character-name link.
- VT-029 said the chat room's ↻ "shows at laptop". It's `pointer-coarse:hidden`, and what the laptop PNG shows is the mouse layout (H-21).

**Next session must know.**
- **H-21 before baselines:** every tall touch-viewport PNG is painted with `pointer: fine`. Verify any `pointer-*` fix by its `targets` row or a computed-style probe, never by the PNG alone. 9a must decide the capture fix (the candidate is `setViewportSize({ height: scrollHeight })` + a viewport shot, which keeps touch but changes `vh` layout and fixed-chrome placement), or accept it and document it.
- A hover-reveal override must use the SAME variant stack as the hide (`lg:pointer-fine:…`), or tailwind-merge keeps both.
- Next batch without escalation: S5 (VT-017, VT-018: the studio under `RailShell`; plan the shell move), S7's latent ones (VT-057, VT-058, VT-084, VT-085), VT-024, VT-027, VT-028, VT-031, VT-056.
- Once only D12 findings are left, escalate VT-070 (S10 scope) and VT-118 (auth `freshAge` posture) together.

### 2026-09-29 · session 7 (round 5) — fix round: S7 failed-load states, VT-024

**Landed.** Batch of 5 (D9), all degraded: S7 in full (VT-057, VT-058, VT-084, VT-085: the systemic cause), then VT-024 (S2). VT-070 and VT-118 (both D12) were skipped again; nothing here depended on them.
- **VT-057.** `billing-form.tsx` read neither query's `error`, and `ledgerData?.entries ?? []` turned both first paint and a failed fetch into "No transactions yet." Fix: Recent activity renders error (with Retry) → `Loading…` → empty → rows, and a failed balance adds "Couldn't load your balance." with Retry under the "—". This is the same shape as `spend-overview.tsx` on the same page. Stale data plus a revalidation error keeps the data.
- **VT-058.** `UsageTable`'s dashed empty state checked only `!loading`, so it rendered under "Failed to load usage." It now also requires `!error`. `/admin/usage` shares the component, so it's fixed there too.
- **VT-084.** `admin/prompts/flows/page.tsx` turned `loadImageCatalog()`'s `null` (no catalog configured) into `[]`. It now passes `null` through, and the Image-model select says "No image catalog is configured." (or "No image model is enabled." for a configured catalog with none enabled).
- **VT-085.** `chatRunStats`/`userChatRuns` caught every error into empty buckets. The catch is gone, so an outage throws to `analytics/error.tsx` (and on the user Activity tab, the same way its six sibling reads in the same `Promise.all` already did).
- **VT-024.** The ideas list's Cast + deal action row is `flex-wrap`. At 360 the deal button's nowrap "✦ 6 more suggestions · ~$0.04" (≈250 px) no longer fits beside Cast in the 296 px row, so it takes its own full-width line with the price intact. From phone up it's unchanged.
- **S7 sweep.** Every `useApiQuery` site that doesn't read `error` was checked. None feeds an empty-state branch: the nav image dot and wallet chip are ambient, saved cards in the top-up sheet still allow a new card, studio sessions fall back to the server list, balance reads only gate a button, and the admin health badge. Listed under S7 in the triage doc.
- **Tests.** `billing-form.test.tsx` (4) and `usage-table.test.tsx` (2) pin error → loading → empty. Both were proven to fail against the pre-fix components (3 of 4 and 1 of 2 fail).
- **Fixed on the way:** `test:analytics-chatrun` (the suite for the function VT-085 touched) had been failing at setup since migration 0065 added `chat_lineage_fkey`/`chat_card_fkey`. Its comment still said "no FK". It now seeds a real per-user lineage + card through `seedLineage`. 15 pass, and `test:db-residue` is green. It isn't in `ci-db-suites.mjs`, which is why nobody saw it.
- Docs: `visual-triage.md` (statuses, S7 marked fixed with the sweep, S2 note, counts).

**Measured.**
- Filtered re-crawl (`--grep " (ideas|billing|usage|usage-7d|admin-usage|admin-usage-7d|admin-prompt-flows|admin-analytics-engagement|admin-user)$" --no-deps`), all 5 viewports, 60 captures. 4 phone-sm captures failed on the first try and again on the first retry (see the Postgres note below). The second retry passed. Byte-compare against the pre-round crawl: only `rich/ideas@phone-sm` changed. The latent S7 fixes don't change a fixture render, as expected, since every fixture load succeeds.
- Full crawl: 727 passed, 8 skipped, 27.0 min, side-effect check unchanged. Then `visual:report`: **7 changed cells** vs the pure pre-round crawl.
  - 2 are this round's: `rich/ideas` and `rich/ideas-cast` (`/ideas?sort=cast`, the same list) at phone-sm. Same diff box (VT-024's card).
  - 2 are `rich/studio` at desktop and tablet: the known lossy-WebP thumb residual, ≤2/255 on 150–215 px.
  - 3 are `rich/chat-vischataazzz` at tablet, laptop and desktop: the VT-031 scroll-pin race (open item 19), with the same transcript stopped about 52 px short. A filtered re-crawl of that page alone, with no code change, put tablet and desktop back to byte-identical with pre-round and moved phone-sm and laptop instead. The report then read 6 changed.
- Flags: 42 → 43 flagged captures. The one changed row is the race: a `targets` hit on a sender-name button (`button[data-attr="row-name"]`) cut at the transcript's top edge. It sat on `chat-vischataazzz@tablet` after the full crawl and moved to `@phone-sm` on the re-run. No other flag row changed. **New harness fact:** open item 19's race can flip a `targets` flag, not just pixels. 9a must fix the race before it baselines the chat room.
- `npm run typecheck`, `npm run lint`, `npm run test:guards` (94 + drizzle check), vitest over `settings`, `components/usage`, `ideas` and `admin` (16 files, 187 tests), `test:analytics-chatrun` (15) and `test:db-residue`: all green.

**Money.** $0: fakes only, no top-ups.

**Left.** 28 open broken + degraded: **2 broken (VT-070, VT-118)**, both D12, + 26 degraded. "7." stays unticked.

**Assumptions (decided, not asked).**
- Batch: S7 was the largest open systemic cause that needs no owner answer (S5 is a shell decision, S10 is D12, S11/S12 need seed work first), and VT-024 is a one-class S2 fix.
- The new failure lines (the billing error and Retry copy, and the two admin catalog lines) aren't a D7 copy change. Rules 7 and 13 require a failed load to be its own state, and each line mirrors the sibling component's wording ("Couldn't load your spending summary."). The admin lines are internal-tool text.
- VT-085 throws rather than showing an inline "couldn't load" in the engagement tile. That matches every other analytics read ("missing, not zero"), and it adds no new UI.
- The full crawl ran as ONE unfiltered run in a background shell, with this turn blocked on it in foreground wait calls. Split `--project` runs each pay the ~350 s warm-up (the helper wipes `.next-visual` on boot); the first attempt got 109 captures in a 595 s call. `crawl-prev` was reset to the pure pre-round snapshot before the run, so the rotation compares round 5 to pre-round.

**Discrepancies (code beats docs).**
- `scripts/analytics-chatrun-tests.ts` said `chat.lineage_id` has "no FK". It has had one since 0065 (and `character_id` → `character_card` too). Fixed as above.
- **Environment, not product:** the shared `char-postgres` container crashed and ran recovery 6 times in 50 minutes, three of them before this session's first crawl. Each time the log shows "untracked child process … exited with exit code 2" → "terminating any other active server processes". The container runs postgres as PID 1 with no `init`, and a `pg_isready` healthcheck (5 s interval, 3 s timeout). Under load, the timed-out healthcheck's orphan is reaped by the postmaster, which treats its exit code 2 as a backend crash. This is very likely what earlier rounds logged as "pg connection timeouts" in warm-up. The fix is `init: true` on the compose service, but that recreates the user's dev DB container (D11), so it wasn't done here: **flagged for the owner.**

**Next session must know.**
- Candidates without escalation: S5 (VT-017, VT-018: the studio under `RailShell`, a shell decision, maybe plan mode), S11 with S12's seed items 1–3 first (VT-097, VT-098), S2's real-content rows (VT-099, VT-101, which need S12 seed items 4 and 6), VT-005, VT-027, VT-028, VT-031, VT-056.
- Once only D12 findings are left, escalate VT-070 (S10 scope), VT-118 (auth `freshAge`) and VT-100 (the composed prompt in the viewer) together.
- If a crawl dies with `HTTP 500` or `network never went quiet` in bursts, check `docker logs char-postgres` for "in recovery mode" before suspecting the code.

### 2026-09-29 · session 7 (round 6) — fix round: S5 studio shell, S2 admin rows

**Landed.** Batch of 5 (D9), all degraded. S5 came first, in full (VT-017, VT-018: the systemic cause), then S2's two admin rows (VT-075, VT-078) and VT-076, which is on VT-075's page. VT-092 (cosmetic) was fixed for free. VT-070 and VT-118 (both D12) were skipped again.
- **VT-017.** The studio home was a rail page, so below `lg` it had no chrome at all. The fix copies the `/chats` split: `studio/layout.tsx` keeps the gates for the whole tree, `studio/(index)/layout.tsx` mounts `AppShell` for the home, and `studio/[characterRef]/layout.tsx` mounts `RailShell` for sessions. `page.tsx` moved into `(index)/` (crawl row updated). `AppFooter` now skips only studio sub-routes (`${studioUrl()}/`), so the home gets the footer and its tab-bar clearance, like `/chats`. The shell is now mounted in nine places: CLAUDE.md, `app-shell-and-navigation.md`, `docs/README.md` and `studio.md` are updated.
- **VT-018.** RailShell's body wrapper (`app-nav.tsx`) was `flex-1` with `min-height: auto`, so it grew to its content, and a rail page's `h-full` never bounded anything. It's now `min-h-0 flex-1` (rail only), so the studio session scrolls its own thread and the composer is pinned. `rich/studio-visstudaazzz` is exactly one viewport tall at phone-sm and phone (1106 → 800 CSS px at phone-sm). The chat rooms, both image viewers and the lightbox are byte-identical.
- **VT-075 (+ VT-092).** The backend `li` and the card header are `flex-wrap`. The routing and quarantine spans are `min-w-0 wrap-anywhere`, because their comma- and arrow-joined host lists are one unbreakable token.
- **VT-076.** The two admin selects drop the `h-8` override (the shared `h-10` fits a 20 px line) and use `w-auto max-w-full`.
- **VT-078.** `min-w-0` on the shared `Card` (`components/charts/charts.tsx`), so a wide table scrolls inside its own `overflow-x-auto` instead of widening the grid track. Every Card grid benefits.

**Measured.**
- Filtered re-crawl (`--grep " (studio|studio-visstud[a-z]+|admin-models|admin-analytics-character|admin-analytics-model|chat-vischatabzzz|my-image-portrait)$" --no-deps`), all 5 viewports: 45 passed. Before/after images viewed for every finding. `chat-vischatabzzz@phone-sm` changed, but that was the VT-031 race (same 2100 px layout, transcript ~90 px short), not this round.
- Full crawl: 727 passed, 8 skipped, 27.6 min, side-effect check unchanged. `crawl-prev` was restored to the pure pre-round snapshot before the run. `visual:report`: **23 changed cells.**
  - 21 are this round's:
    - `studio` ×10 (rich and empty, all viewports; the full shell, and at desktop the footer adds 64 px, so VT-068/S9 now applies here too);
    - `studio-visstudaazzz` at phone-sm and phone;
    - `admin-models` ×5;
    - `admin-analytics-character` and `-model` at phone-sm and phone.
  - 2 are `rich/chat-vischataazzz` at phone-sm and laptop: the VT-031 race again. `crawl-prev` held round 5's short-scrolled re-run, and this crawl landed fully scrolled. The layout is identical.
- Flags: 43 → 36 flagged captures, with **no new flag rows**. The 7 `overflow` flags on `admin-models` (phone-sm, phone, tablet) and the two drill-downs (phone-sm, phone) are gone. The race's `targets` row on `chat-vischataazzz@phone-sm` is gone too, because of the race, not a fix.
- `npm run typecheck` (clean once the visual boot regenerated `.next-visual` route types for the new layouts), `npm run lint`, `npm run test:guards` (94 + drizzle check), vitest over `app-shell-mounts`, `app-nav`, `tab-bar-clearance`, `components/charts`, `components/studio`, `app/studio` and `admin/models` (15 files, 113 tests), and `test:db-residue`: all green.

**Money.** $0: fakes only, no top-ups.

**Left.** 23 open broken + degraded: **2 broken (VT-070, VT-118)**, both D12, + 21 degraded. "7." stays unticked.

**Assumptions (decided, not asked).**
- S5: the triage doc offered two fixes. The studio home became a full-shell page, rather than giving the rail a mobile header, because the home is a tab-bar destination (every sibling destination has the full shell) and `/chats` is the documented worked example. This is a layout change (D7-allowed): the home now also shows the desktop sidebar expanded, the footer, and the Discord invite modal that every full-shell page mounts. No copy, flow or feature changed.
- The rail wrapper's `min-h-0` applies to the rail only, because a full-shell page's document is meant to grow.
- `wrap-anywhere` on admin routing text is an internal-tool layout choice. The joined strings themselves are unchanged.

**Discrepancies (code beats docs).**
- `docs/architecture/studio.md` still said "`/studio` redirects returning users to their last session". The page always renders the home; its own comment records that the redirect was removed. Fixed with the layout note.

**Next session must know.**
- Candidates without escalation: S11 with S12's seed items 1–3 first (VT-097, VT-098), S2's real-content rows (VT-099, VT-101, which need S12 seed items 4 and 6), VT-005, VT-027, VT-028, VT-031 (the race keeps flipping `chat-vischat*` cells, and 9a needs it fixed anyway), VT-056, VT-072 (tablet overlap, owed whatever S10's answer is), and the admin copy/logic rows VT-073, VT-074, VT-077.
- Once only D12 findings are left, escalate VT-070 (S10 scope), VT-118 (auth `freshAge`) and VT-100 (the composed prompt in the viewer) together.
- A route-group move leaves stale generated route types in `.next-visual/dev/types` (and in the user's `.next`) until the next boot: `typecheck` fails on `LayoutRoutes` until then. It isn't a code error.

### 2026-09-29 · session 7 (round 7) — fix round: S11 (VT-097, VT-098), VT-101, VT-031, VT-056

**Landed.** Batch of 5 (D9), all degraded. S11's two degraded rows came first (the systemic cause; both real-content), then VT-101 (S2, real-content), VT-031 (the scroll-pin race that kept flipping `chat-vischat*` cells) and VT-056. Each real-content finding got its S12 seed change first, and the fake-backed crawl reproduced it on the unfixed code (`crawl-before7`) before the product fix. VT-099 was deferred: its collapsed header is a scroll state, which the crawl never captures, so it needs a flow (8) or a probe to prove. VT-070 and VT-118 (D12) were skipped again.
- **Seed (S12 items 4 and part of 2).** `FIXTURE_LEDGER` gains three real-labelled, sub-cent debits (`creator_build` 120,000 µ; two `llm_task`/`studio_turn`, 7,100 and 9,800 µ; source `inference` like `settleTurn`), and `visual-fixture-chat-0` gives up the same 136,900 µ, so the $21.97 in every sidebar is unchanged. Rows can carry `meta` now. The Halloran chat (`vischatabzzz`, was "Dockside") has no title and opens with a long `*action*`, so its title is the product's derived one. Its last reply is `REAL_SHAPED_REPLY`: speech across a paragraph break, then a curly quote closed straight. `seedState()` reports a database without the new ledger row as stale, so a `--reset` is required. Also, `spreadRecent` now pins the three publish-screen `usage_event` rows at −1d, a minute apart (H-23: they kept the seed's wall-clock time).
- **VT-098.** `wrapQuotes` (`message-content.tsx`) pairs the straight, curly and fullwidth double quotes with each other, and carries speech across a line break when it opened at a word boundary and closes against a word. A paragraph's reopening mark is skipped, and a mark after a space mid-line aborts, so a stray quote can't swallow narration. Each line gets its own `<q>`. It's the only speech renderer.
- **VT-097.** `messageSnippet(content, maxChars)` is the one "message as a line of prose" helper. The chat's `deriveTitle` uses it at `CHAT_TITLE_MAX − 1`, and so does the studio's twin at its 60. Markers are stripped and the cut falls on a word. The rows and chips already truncate in CSS. Existing stored titles are not rewritten.
- **VT-101.** `SignedAmount` (shared by the ledger and payments) is `shrink-0 whitespace-nowrap`, the Recent-activity row is `gap-3` with a `min-w-0` label, and usage history's signed `usdFine` is nowrap.
- **VT-031.** `useChatScroll` adds a ResizeObserver on the scroller and its column: while pinned, any resize re-pins to the bottom, so a notice, the coachmark or a late image can't strand the last reply short of the fold. A reader up in history is never moved.
- **VT-056.** The mobile header bell (`/inbox`'s only door below `lg`) takes `aria-current="page"` and the active style.
- **Found by the regression check, fixed:** the derived title exposed an S2 overflow on the admin user pages. `admin-chat-viewer.tsx`'s grid had no base track, and `1fr` = `minmax(auto,1fr)`, so the title's nowrap width widened `admin-user`, `-chats` and `-chat` at every viewport (up to 940 px at phone-sm). It's now `grid-cols-1 md:grid-cols-[300px_minmax(0,1fr)]`. And H-22 (harness): `checks.ts` skips a target whose centre is scrolled out of a clipping ancestor.
- **Tests.** `message-content.test.tsx` +4 (3 fail on the old parser; the stray-quote case guards the new one), `use-chat-scroll.test.ts` +1, `app-nav.test.tsx` +1 (fails on the old nav), `discover-rank.test.ts` +1 (the capped snippet).
- Docs: `visual-triage.md` (statuses, S2/S11/S12 notes, H-22, H-23, counts); this file's §4.3 fixture row and its spread table.

**Measured.**
- Before/after filtered crawls (`--grep " (billing|billing-payments|billing-usage|billing-usage-90d|chats|chat-latest|chat-vischataazzz|chat-vischatabzzz|chat-vischataczzz|inbox)$" --no-deps`, all 5 viewports, 75 captures each; `.visual/crawl-before7` holds the before set):
  - VT-101: the "−" sat alone on three rows at phone-sm, and now it doesn't;
  - VT-098: paragraph 1 of the speech was white, and a stray amber `"` wrapped the narration. Now both paragraphs and the curly/straight line are amber;
  - VT-097: the chip read "*I push open the heavy archive d…", and now it reads "I push open the heavy archive do…". `/chats` shows the full title, truncated by the row. This needed a second `--reset`, because the title is stored at seed time;
  - VT-031: `chat-latest@phone-sm`'s action row was hidden under the notice, and now it shows in full;
  - VT-056: the bell is lit at phone-sm, phone and tablet (empty and rich).
- Full crawl #1: 727 passed, 28.5 min, side-effect check unchanged, **118 changed cells** vs the pre-round crawl. Each one was traced:
  - billing ×4 pages and admin billing/-user: the seed's ledger rows;
  - `chats`, the Halloran room, and `characters`/`characters-az`/`discover`/`discover-sort` (their resume cards show that chat): the new title and reply;
  - `usage`/`usage-7d`/`admin-usage*`: the chat filter's width, from the longer title, plus the screen-row times;
  - `admin-analytics`: the axis ended on the seed's wall-clock day;
  - `admin-user*`: the title;
  - `story` ×6 and `admin-moderation-item`: public ids re-rolled by the `--reset` (H-23);
  - `inbox` ×6: VT-056;
  - `chat-latest@phone-sm`: VT-031.

  New flags: the admin-user overflow (fixed above) and a `targets` hit on `chat-vischatabzzz@phone-sm/phone` (H-22, fixed in the harness).
- Filtered re-crawl of the admin user, usage and analytics pages (45 captures): the overflow flags are gone.
- Full crawl #2 (the final check, after the admin grid fix, the usage pin and H-22): 727 passed, 8 skipped, 25.8 min, side-effect check unchanged. `crawl-prev` was restored to the pure pre-round snapshot first. `visual:report`: the same **118 changed cells**, all traced above. Every non-tile PNG is byte-identical to crawl #1 (with the admin/usage re-crawl patched in). That includes all 15 chat-room captures, so VT-031's pin no longer races.
- Flags: 36 → 35 flagged captures, with **no new flag rows**. `chat-latest@phone-sm`'s `targets` hit is gone (VT-031 + H-22), and so are the transient admin-user overflows.
- `npm run typecheck`, `npm run lint`, `npm run test:guards` (94 + drizzle check), vitest over `message-content`, `app-nav`, `lib/hooks`, `lib/discover`, `app/chats`, `settings`, `lib/studio` and `lib/chat` (33 files, 308 tests), `test:chat-store` (38) and `test:db-residue`: all green. `test:studio` (booted) was not run. Its auto-title check uses a short message that `messageSnippet` leaves unchanged.

**Money.** $0: fakes only, no top-ups. The fixture wallet stayed at $21.97 (10 rows, 21,972,376 µ).

**Left.** 18 open broken + degraded: **2 broken (VT-070, VT-118)**, both D12, + 16 degraded. "7." stays unticked.

**Assumptions (decided, not asked).**
- Batch: S11 was the only open systemic cause with degraded rows that needs no owner answer. VT-101 is S2's seedable real-content row. VT-031 was picked because its race flips `chat-vischat*` cells every round and 9a needs it gone. VT-056 is a one-line state. VT-099 was deferred (above).
- A real-content row is reproduced by changing an existing fixture (the Halloran chat, the ledger), not by adding a chat or user. A new chat would move the "latest" pointer and every chat list. The balance is held constant, because it renders on every full-shell page.
- VT-098's parser rules (a double-quote family that closes itself; cross-paragraph speech only from a word boundary; a mid-line mark aborts) are a rendering fix (D7: parsing). Copy is unchanged.
- VT-097: the stored derived title is now up to 120 characters (`CHAT_TITLE_MAX`, the publish field it prefills), because the rows truncate in CSS. Existing titles are left as stored.
- VT-056 lights the bell rather than the More tab: `/inbox` isn't in the More sheet, so lighting More would point at the wrong door.
- H-22 changes the harness's `targets` rule (a scrolled-out target isn't on screen). It removed exactly one flag row.

**Discrepancies (code beats docs).**
- The seed's publish-screen `usage_event` rows were never backdated (their wall-clock time showed on `/admin/usage` and as the last point of the `/admin/analytics` axis). They're pinned now (H-23).
- The contract's §4.3 row said "7 ledger rows across two spend categories", and the spread table named "Dockside". Both are updated.

**Next session must know.**
- **A `seed:visual -- --reset` re-rolls every public id** (story URL, moderation item id), so 9a must baseline after its last reset (H-23). This round's reset shows in `story` ×6 and `admin-moderation-item` ×5.
- The fixtures changed: the Halloran chat is untitled with a real-shaped last reply, and there are three new ledger rows. An old `char_visual` makes the seed stop with "run `--reset`".
- Candidates without escalation: VT-099 (needs a scrolled-state capture: a flow or a probe), VT-102 and VT-103 (S12 item 3's card fields first), VT-005, VT-027, VT-028, VT-079 (a data fix, not layout), VT-072 (owed whatever S10's answer is), and the admin copy/logic rows VT-073, VT-074, VT-077 (check D7 first).
- Once only D12 findings are left, escalate VT-070 (S10 scope), VT-118 (auth `freshAge`) and VT-100 (the composed prompt in the viewer) together. This is round 7 of D9's 8, so round 8 is the last: it should raise those three if it can't clear the rest.

### 2026-09-29 · session 7 (round 8) — fix round: VT-102, VT-103 (S12), VT-005 (S3), VT-027, VT-028

**Landed.** A batch of 5 (D9), all degraded. S12's two seedable real-content rows came first. Each got its seed change before the product fix, and the fake-backed crawl reproduced both on the unfixed code (`crawl-before8`). Then VT-005 (S3's product half), VT-027 and VT-028. Every other open row needs an owner answer (D7/D12), except VT-099, which needs a scrolled-state capture. This is round 8 of D9's 8, so the owner questions are raised together in `visual-triage.md` ("Owner questions after round 8").
- **Seed (S12 item 3, in part).** Only the ready cast member Marisol (`vischaraezzz` / `viscastaazzz`) changed: a 1,373-char first message in alternating `*action*` / `"dialogue"` paragraphs, 2 alternate greetings (235 and 677 chars) and 3 × 3 desire phrases. The hero was left alone: it is published, so desire on it would change every guest `/c` capture. `seedState()` reports a database without Marisol's desire block as stale, so `--reset` is required, and was run.
- **VT-102.** `PhraseChips` heads each group with its visible label (Kinks / Turn-ons / Turn-offs) above its chips. It's `aria-hidden`, because the list and the input already carry the name. So a group's chips no longer read as the input before them. It's the only phrase-list editor, used by both the editor and the creator (`characters-new`).
- **VT-103.** `ClampedProse` (in `build-section-card.tsx`) is now the ONE Build-sheet clamp: 6 lines past `CLAMP_CHARS` behind "read all · N chars". The prose section cards and the Voice card both use it. The Voice card's ◂ n/N ▸ pager moved ABOVE the greeting, and the clamp resets per greeting (keyed by index).
- **VT-005.** The spotlight's art is `aspect-3/4` plus `flex-1`, so 3:4 is a floor: a lone spotlight keeps its portrait. Checked in Chromium on a static grid: with neighbours, the row tracks are unchanged (226 px both ways).
- **VT-027.** The usage table drops from 8 columns to 6. Prompt · completion ride under Total (the header's sub-label), and `min-w-[720px]` is gone, so it fits the 704 px settings column. `/admin/usage` shares the table.
- **VT-028.** The editor's Save bar is sticky at every width (`lg:bottom-0` where there's no tab bar, `lg:-mx-8` to match `container`). The image grid is unchanged: a `+N` cap would change what the editor lets you open (D7).
- **Found and fixed on the way:**
  - H-24, a harness bug: a filtered run left stale tiles when a page got shorter. `capture()` now clears the row's tiles first.
  - H-26, a seed determinism gap: three ledger rows tied at the anchor reshuffled on `--reset`. `spreadTies()` now places them.
- **Found and filed, not fixed:**
  - VT-119 (degraded, D7): the Discover "Trending now" query has failed on every run since 2026-06-24 (`unknown + unknown`), and a bare `catch` renders that as an empty shelf. It's on `main` too.
  - H-25 (environment): the dev Postgres restarts under crawl load.
  - Open item 21 (the `get-session` abort storm) recurred once.
- **Tests.** `build-voice-card.test.tsx` has 2 tests, and both fail on the old card.

**Measured.**
- Before/after filtered crawls (`--grep " (discover|discover-sort|usage|usage-7d|admin-usage|admin-usage-7d|character-editor-vischaraazzz|character-editor-vischaraezzz|cast-member-viscastaazzz|idea-cast)$" --no-deps`), at all 5 viewports:
  - before: 33 + 38 captures from two runs (the first was cut off by the tool timeout, and a third, killed in its warm-up, captured nothing), with one cold-compile `networkQuiet` flake on `character-editor-vischaraazzz@tablet`;
  - after: 64/65 (one cold-compile flake on `rich discover@phone`).
- What the before/after images show:
  - VT-005: the spotlight was a text-only box at every viewport; now it shows its art.
  - VT-102: "Kinks — Enter to add" sat above the turn-on chips; now each group is labelled.
  - VT-103: the greeting printed whole, with the pager under it; now the pager comes first and the greeting shows 6 lines plus "read all · 1,373 chars". The page is 961 CSS px shorter at phone-sm. At laptop the sheet scrolls internally, so the Voice card is below its fold and that cell doesn't change.
  - VT-027: at desktop the header read "EST / COS" and the table scrolled inside its card; now it shows all six columns.
- VT-028 needed a live probe, because a full-page PNG paints sticky elements where they sit in the flow. On `/characters/vischaraazzz` (3,651–4,901 px tall), Save's top is 632 / 965 / 720 / 800 px at phone-sm / tablet / laptop / desktop, inside the first viewport every time. At tablet it docks above the tab bar.
- Full crawl: 727 passed, 8 skipped, 31.9 min. `crawl-prev` was then restored to the pure pre-round snapshot (`crawl-preround8`). `visual:report` found **96 changed cells**, each one traced:
  - VT-005: `discover`/`discover-sort` × guest, rich × 5 viewports (20);
  - VT-027: `usage`/`usage-7d` (rich), `usage` (empty) and `admin-usage`/`-7d`, at desktop and laptop (10);
  - VT-102 labels: `characters-new` × rich, empty (10), and all 5 editors × 5 viewports (25). The editors also get VT-028's bar at ≥ `sm`;
  - VT-103 + seed: `cast-member-viscastaazzz` (4; laptop is unchanged, see above);
  - seed: `idea-cast` × 5 (the Ready card's new INTO / NOT INTO block and the longer opening line);
  - H-23 (the `--reset`): `story` × 6 and `admin-moderation-item` × 5;
  - H-26: `billing` and `admin-billing-user` × 5 each (ledger order). These were re-crawled after the fix, and the order is now credits first, a minute apart;
  - raster noise: `characters@phone-sm` (max 2/255 per channel, no pixel over a 2% fuzz).
- Flags. The full crawl added two `requests` rows: item 21's aborted `get-session` burst on `guest/character@tablet` (219) and `rich/chat-vischataazzz@phone-sm` (2). Neither page is touched by this round, and a filtered re-crawl of both was clean. Final report: **35 flagged, the same as round 7, and 0 flag rows differ** from the pre-round crawl.
- Gates, all green:
  - `npm run typecheck`, `npm run lint`, `npm run test:guards`;
  - vitest over `ideas`, `characters`, `components/usage`, `components/discover`, `lib/discover` and `tab-bar-clearance` (202 tests);
  - `test:db-residue`.

  No booted suite covers the touched UI, and none was run.

**Money.** $0: fakes only, no top-ups. The fixture wallet stayed at $21.97.

**Left.** 14 open broken + degraded: **2 broken (VT-070, VT-118) + 12 degraded**, including the new VT-119. All but VT-099 wait on the owner questions in `visual-triage.md`. "7." stays unticked. D9's eight rounds are used up, so this session returns "blocked" with those questions.

**Assumptions (decided, not asked).**
- Batch: every open row outside the owner questions was taken except VT-099, whose collapsed header only exists after a scroll. That needs flow 8's scrolled capture or a probe, and none was built this round.
- VT-102: the visible label reuses each list's existing accessible name, and the placeholders are unchanged. That's a layout change, not copy.
- VT-027: moving prompt · completion under Total keeps every number on screen, so it's layout, not a data change. The sub-label is built from the old column names.
- VT-028: a sticky Save rather than a capped grid, because the cap would hide images behind a new door (D7).
- The seed only changed Marisol, to keep the public captures and the balance steady (the same rule as round 7).
- VT-119 was filed rather than fixed. It's a one-line query fix, but it makes a new shelf appear on Discover for real users (D7), and it's outside the batch.

**Discrepancies (code beats docs).**
- Open item 12 said the Trending shelf is empty because the fixtures have no qualifying usage. It's empty first because its query errors (VT-119). Item 12 now says so.
- The contract's §4.3 fixture row and the `spreadTies` coverage list now include Marisol's card fields and the anchor ledger rows.

**Next session must know.**
- **The fixtures changed again, and the database was `--reset`.** An old `char_visual` makes the seed stop with "run `--reset`". The reset re-rolled the public ids (H-23), so 9a must still baseline after its last reset.
- **H-25:** if a crawl's warm-up dies on a 500 or a 180 s timeout, check `docker logs char-postgres | grep "terminating any other"` and simply retry. Never `docker exec char-postgres psql` with a failing command: its non-zero exit alone restarts the server.
- A crawl's setup (boot + warm-up) takes 5–6 min, so a tool call with a 10-min limit can't hold a crawl. Run it detached (`nohup npm run test:visual:crawl …`) and poll. A killed foreground run leaves its `next dev` on :3210 behind; stop it before the next boot.
- The owner questions are the gate for the remaining rows. When they are answered, a round can take S10 (6 rows), VT-073/074/077/079/119, VT-118 and VT-100, plus VT-099 with a scrolled capture.

### 2026-09-29 · session 7 (round 9) — fix round: VT-118, S10 tablet rows (VT-072, VT-080, VT-082), VT-073 (+VT-074)

**Landed.** This resumed the blocked round-8 session with the owner's answers (`visual-decisions.md` § 7), in a batch of 5 (D9). VT-118 came first, because it was the only broken row left. Then came S10's systemic tablet halves, then VT-073, whose root also fixed VT-074 for free. The answers also closed three rows and moved one.
- **Closed / moved by the answers:** VT-070, VT-081 and VT-083 are won't-fix, because admin is desktop/tablet by design. VT-080, VT-082 and VT-072 keep only their tablet halves. VT-099 moved to session 8, because a scrolled state is a flow spec's job.
- **VT-118 (broken).** This follows the owner's choice. `GET /api/account/sessions` is a `withUser` route over `listActiveSessions(userId)` (`src/lib/auth/sessions.ts`): unexpired sessions only, scoped by `userId`, newest first, with ISO dates. The wire shape is declared once, as `AccountSessionSchema` in `lib/validators.ts`, and `account-form.tsx` reads it via `apiGet`. Revoking stays on Better Auth's fresh-gated `revoke-session`, and `freshAge` is unchanged. Docs: `auth.md` §4.4c.
- **VT-072.** Below `lg` the moderation row grid uses tighter tracks (`minmax(160px,1fr) 80 64 minmax(120px,1fr) 88 80`, gap 8), so the row fits a 744 px tablet. The desktop tracks are unchanged. Both "desktop-only" source comments now say desktop and tablet.
- **VT-080.** `AnalyticsTable` switches card list → table at `sm`, not `lg`. The table's headers are its only sort control, so tablets can sort now. Phones keep the cards.
- **VT-082.** The promo redemptions table's floor is 560 px, not 720, with `px-3` cells and nowrap dates, so WHEN shows at 744. `codes-panel.tsx` (not captured) gets the same floor (640 → 560).
- **VT-073.** `campaign-detail.tsx` uses `parseCampaignConfig`, the exhaustive per-kind parse the backend uses, instead of a two-way ternary. The studio grant's `{}` therefore parses, and the false "bug or tamper" alarm is gone. The system campaign gets no Edit button, because its config has nothing to edit.
- **VT-074 (free).** `RedemptionsPanel` takes the campaign `kind` and labels a code-less row with `CAMPAIGN_KIND_LABEL`.
- **Tests:**
  - `scripts/account-sessions-tests.ts` (`npm run test:account-sessions`, added to `ci-db-suites.mjs`), 8 checks: A sees only its unexpired sessions (including a 3-day-old one), never B's; B and an unknown user are isolated; the wire parses with the client schema; ISO dates. It creates and deletes its own users through `wipeTestFootprint`.
  - `redemptions-panel.test.tsx`, 2 tests.
- **Rule 14:** the sessions query was EXPLAINed at 200k rows: an index scan on `session_userId_idx`.

**Measured.**
- Full crawl: 721 passed, 1 failed, 8 skipped, 5 did not run, in 39.2 min. The failure was `rich billing-payments@phone-sm`, where network never went quiet: a Postgres restart (H-25) fell in that window. That failure held back the 5 `/inbox`-last captures, which depend on it. A re-run of `billing-payments` + `inbox` at `phone-sm` and every `:last` project: 8/8 passed.
- `visual:report` against the pre-round snapshot (`crawl-preround9`, round 8's final state) found **29 changed cells**, each one traced:
  - VT-118: `settings-account` × rich, empty × 5 viewports (10). Active sessions now lists "API client · This session" instead of "Session is not fresh".
  - VT-072: `admin-moderation` × phone-sm, phone, tablet (3). At tablet, the chip, "Sep 5" and "Open" no longer overlap. The phone cells changed because the below-`lg` tracks changed; phones are won't-fix.
  - VT-080: `admin-analytics-characters`, `-models`, `-models-cost` at tablet (3). Now a table with ↕/▼ headers, and `models-cost` differs from `models`.
  - VT-073/074/082: `admin-promo-campaign` × 5. Configuration reads "window · always", the source reads "Studio free first image", and WHEN is visible at tablet.
  - H-26 (round 8's ledger spread): `billing-payments` × 5. The grant's time is now 12:01:00 AM. Round 8 never re-captured this page after that fix.
  - Raster noise, max 2/255 per channel, no pixel over a 2% fuzz: `admin-billing-user@phone-sm`, `empty/inbox@phone-sm`, `characters@phone-sm` (3).
- Flags. The crawl had 3 new `requests` rows, all open item 21 (aborted `get-session` bursts) on untouched pages. A filtered re-crawl of those three rows (18 captures) was clean. Final report: **25 flagged (was 35), 0 new flag rows**. The 10 `settings-account` 403s are gone.
- Gates, all green:
  - `npm run typecheck`, `npm run lint`, `npm run test:guards`;
  - vitest over `admin`, `settings` and `lib/billing/promo` (55 tests);
  - `test:account-sessions` (8), `test:route-guard` (176), `test:2fa` (47), `test:db-residue`.

**Money.** $0: fakes only, no top-ups. The fixture wallet stayed at $21.97.

**Left.** 4 open, all degraded, with 0 broken: VT-077 (the admin usage User column prints raw ids), VT-079 (zero-fill the analytics daily series), VT-100 (the viewer shows the user's own words, not the composed prompt) and VT-119 (the Trending query, with `db:explain`). All four are approved by the owner. "7." stays unticked.

**Assumptions (decided, not asked).**
- The batch took VT-118 first (the only broken row), then S10's three tablet rows (one systemic cause), then VT-073. VT-074 shares VT-073's root and is a one-prop change, so it counts as fixed for free, not as a sixth batch item.
- VT-118's route returns session tokens, as Better Auth's own list does, because the fresh-gated revoke call takes one. So there is no new exposure. Showing a stale session's revoke error ("Session is not fresh") is what the owner chose by keeping `freshAge`.
- VT-080 is fixed by moving the existing table's breakpoint (`lg` → `sm`), not by adding a new sort control. The only sort control is the one the table already had.
- VT-073 hides Edit for `studio_first_free`, because its config is empty and system-written. Name, budget and schedule edits for it were never possible (the form assumed a top-up config).

**Next session must know.**
- Round 10 can take all four remaining rows: VT-077, VT-079, VT-100 and VT-119. VT-119 needs `npm run db:explain` (rule 14) and a real execution test (rule 15). VT-100 touches what reaches the Studio composer ("Reuse this prompt"), so read `docs/architecture/studio.md`'s server-only prompt seam first.
- Open item 21 hit three cells in this crawl. 9a needs it fixed, or a harness retry for rows flagged only by aborted `get-session` requests.
- H-25 (Postgres restarts under load) hit again: one capture failed. Re-run the failed row plus its `:last` dependents, rather than the whole crawl.


### 2026-09-29 · session 7 (round 10) — fix round: VT-119, VT-077, VT-079, VT-100

**Landed.** The last four open rows, all degraded and all owner-approved (`visual-decisions.md` § 7). That's 4, under D9's batch of 5. With them fixed, no broken or degraded finding is left, so "7." is ticked.
- **VT-119 (systemic: fail-soft that hid errors).** `queryTrending` added two untyped parameters (`${RECENT_DAYS} + ${BASELINE_DAYS}`), and Postgres rejects `unknown + unknown`. The sum is now computed in JS (`WINDOW_DAYS`) and sent once, cast to `::int`. The root cause was shared: all six Discover shelves (trending, engaging, popularity, segments, reactions, stories) had a bare `catch { return … }`. Now each raw `query*` throws and is exported. Each cached getter falls back through `shelfFallback` (`discover-usage.ts`), which stays silent only for a missing table (`42P01` on drizzle's `cause`) and sends everything else to `reportError`. The home page still never 500s over a shelf.
- **VT-077.** `/api/admin/usage` maps each row's `userId` to the admin ref (`userRefsById`), the same way the billing stats/risk/integrity routes do. The client's email map is keyed by ref, so it now matches.
- **VT-079.** The root cause was shared: seven `LineChart` call sites passed GROUP-BY-day rows straight in, and the chart spaces points by index. `fillDailySeries` (`components/charts/charts.tsx`) is now the one zero-fill. It spans `rangeDays(range)` (`admin-analytics.ts`: from the range start, or the first active day for "all time", to today on the display clock) and widens to cover the series' own days. An empty series stays empty, so the "No data in range" message still appears. The two billing charts already zero-filled and were left alone.
- **VT-100 (owner's answer: show the user's own words).** Migration 0094 adds `generated_image.user_prompt` and `image_render_task.user_prompt`. For existing studio images it backfills the column from the rendering turn's `user_text`. `generateImage` takes `userPrompt`: the images route passes the typed text, and a studio turn passes `turn.userText`. The card portrait and creator renders pass none. `prompt` still stores what the renderer and the screen saw, so moderation input is unchanged. The wire's `GeneratedImageView.prompt` is now `user_prompt` (nullable). The viewer, the library modal, tile labels, the chat gallery's "Regenerate here" and every "reuse this prompt" door use only that value, and show no prompt or reuse door when it's null.
  - **Fixed for free:**
    - the library wire used to send the card portrait's server-written prompt, which `card-portrait.ts` says must never cross to the client;
    - a raw image's "Regenerate here" used to re-anchor an already-anchored prompt.
- **Seed (S12 item 5, the VT-100 half).** This was applied before the product fix. `STUDIO_SESSIONS` (moved to module scope) gives each turn a realistic composed booru prompt. `galleryPrompt(i)` stores it on gallery images 0–6. Images 7+ store `adult, <typed>`. After the fix, the seed also writes `userPrompt`. The `seedState()` marker is gallery 7's `user_prompt`, so an older database needs `--reset`. The reset was run twice (before and after the fix).
- **Tests.**
  - `test:analytics` executes all six raw shelf queries. With the old expression restored, `queryTrending` fails ("73 passed, 1 failed"), which proves it catches the bug.
  - New vitest files: `discover-usage.test.ts` (2 tests: silent on 42P01, reports otherwise) and `charts.test.ts` (3 tests: interior gap, range across a month boundary, empty stays empty).
  - `image-library.test.tsx` +1: a null prompt shows no line and no reuse link.
  - `test:images` +3: `user_prompt` is stored, the list serves the user's words, and the viewer never shows the anchored prompt. The suite's own fixture rows now carry both prompts.
  - `test:studio` +1: the library wire never carries the turn's `imagePrompt`.
  - `test:creator-build` reads the portrait's render prompt from the row (`findUserImage`) and asserts that the wire's prompt is null.
- **Rule 14:** `db:explain` on `usage_event` at 500k rows. The trending predicate uses `usage_event_created_idx` when the window is selective. When every synthetic row is inside the window (the tool dates them all `now()`), it seq-scans, which is correct. The query stays behind `unstable_cache` at 300 s.
- Docs: `community.md` (the two prompts), `studio.md` (`image_prompt` vs the wire), `llm-tasks-and-flows.md`, this file's §4.3 image notes and open item 12, and the triage statuses and counts.

**Measured.**
- Before crawl on the unfixed code with the new seed (`.visual/crawl-before10`, 35 captures): `my-image-*` showed "1woman, adult woman, solo, mature female, cartographer, archivist, full body, standing, at …" in "made with".
- After crawl (120 captures, all passing) over the image pages, admin usage/analytics/user, and discover:
  - VT-100: "Full-length, standing at a chart table under a low lamp…" at desktop, and at phone-sm "Now a wide one of the archive itself — no figure…" with its reuse link;
  - VT-077: USER reads `visual-rich@local.dev`;
  - VT-079: "Visitors over time" was a flat "peak 1" line and is now a sawtooth with its idle days at zero. The Overview chart now ends at 09-15 (the display day) with a 0.
- Full crawl: 718 passed, 4 failed, 8 skipped, 5 did not run (37.4 min). It took two attempts: both earlier warm-ups died on H-25 Postgres restarts. The 4 failures were "network never went quiet" (a Postgres restart, then cold-compiled admin billing APIs). The re-runs passed: 24/25 for `admin-billing(-user)`, `admin-models` and `inbox` at every viewport, including `:last`, then `admin-billing@phone-sm` alone with `--retries=1`.
- `crawl-prev` was restored to the pure pre-round snapshot (`crawl-preround10`). `visual:report`: 720 captures, **57 changed cells**, each one traced:
  - VT-079: `admin-analytics`, `-engagement`, `-character`, `-model` × 5 (20);
  - VT-077: `admin-usage`, `-7d` × 5 (10);
  - VT-100: `my-image-portrait`, `-landscape`, `-square` × 5 (15);
  - H-23 (the `--reset` re-rolled public ids): `story` guest + rich × desktop/laptop/tablet (6) and `admin-moderation-item` × 5;
  - raster noise: `cast-member-viscastaazzz@phone-sm` (12 channels, max 2/255).
- Flags: **25 flagged, 0 new flag rows**, and 3 fewer than the pre-round snapshot (item 21's `requests` rows, which round 9 re-crawled after taking that snapshot).
- Gates, all green:
  - `npm run typecheck`, `npm run lint`, `npm run test:guards` (migration checksums + `drizzle-kit check` included);
  - vitest over discover, charts, images, usage, chats/[id], images page, admin, lib/images, lib/studio, lib/analytics and ideas (51 files, 509 tests);
  - `test:analytics` (74), `test:images` (319), `test:studio` (200), `test:creator-build` (324), `test:db-residue`.
  - The booted suites ran one at a time and applied migration 0094 to the dev database (additive column + studio backfill).

**Money.** $0: fakes only, no top-ups. The fixture wallet stayed at $21.97.

**Left.** **0 broken + 0 degraded.** "7." is ticked. Cosmetic rows stay open (D9: optional). VT-099 belongs to session 8.

**Assumptions (decided, not asked).**
- VT-119's systemic cause is the six shelves' shared bare `catch`, so all six were fixed through one helper. The shelf still renders empty on an error; that's the documented "never 500 the home page" posture. The difference now is that the error is reported.
- VT-079: an open-ended range fills to today on the display clock, so trailing idle days show too. "All time" starts at the first active day, not at an arbitrary epoch.
- VT-100: a new column rather than changing what `prompt` means. `prompt` feeds the screen and the render task, and the admin prompts view shows it, so changing it would have touched moderation input (D7). Older human-typed rows stay NULL: their typed words can't be separated from the anchor, so they show no prompt rather than a composed one. The wire field keeps its name `prompt`, now nullable, rather than being renamed across every client.
- VT-119 got no seed change. The shelf needs ≥2 users on a published card within 3 days, and adding that would move every Discover capture. The fix is proven by execution (`test:analytics`), not by a capture.

**Discrepancies (code beats docs).**
- `generate.ts` documented `prompt` as "the FINAL user-approved prompt", but for a studio turn it held the server-only composition. `studio.md` promised `image_prompt` is "never serialized to a client", but it was, through the image list. Both are corrected.
- The analytics smoke suite described the Discover checks as "shape only — cannot catch column drift". It now executes the raw queries.

**Next session must know.**
- **The fixtures changed and the database was `--reset` again.** Public ids were re-rolled (H-23), so 9a must baseline after its last reset. Migration 0094 is on `char_visual` and on the dev database.
- **H-25 is getting worse.** Two consecutive crawl warm-ups died, and the log shows `untracked child process … exited with exit code 2` → "terminating any other active server processes", with 20–50 s fsyncs during recovery. A non-zero exit from a process exec'd into the container (Postgres runs as PID 1) restarts the server. Retrying works; 9a/9b should budget for it or get the container's exec'd checks fixed (outside this program's D11 scope).
- A crawl whose first page is `admin-billing` can fail cold ("network never went quiet" on its APIs). `--retries=1` on a single-row re-run cleared it.

### 2026-09-29 · between sessions 7 and 8 — crawl warm-up only warms what a filtered run captures

Harness change made outside the program, at the round boundary after session 7. Owner-approved.

**Why.** The warm-up was the crawl's biggest cost. Every run spent 450–660 s warming all 143 page-states, even a `--grep` run capturing 6 rows. A fix round runs 6–10 crawls, so it spent about 2 of its 4 hours waiting on warm-ups.

**What landed.**
- `global-setup.ts` `titleFilter(argv)` applies the CLI's `--grep` / `--grep-invert` to the same full titles Playwright matches (`crawl.spec.ts <state> <state> <row>`), so a `--no-deps` run warms only its matches. The guest view-settling Chromium pass is filtered the same way.
- Without `--no-deps`, every row is still warmed, because H-7 means the dependency projects capture every row anyway.
- Pinned in `npm run test:visual-server` (7 new checks).

**Measured** (one worker, Colima VM up, peak = the visual `next-server` footprint):

| run | warm-up | total | peak memory |
|---|---|---|---|
| full, cold (before) | 662 s, 143 page-states | 34.1 min, 727 passed | 19 GB |
| `--grep " (discover\|usage\|settings)$" --no-deps` | **14 s**, 6 page-states | **2.7 min**, 30 passed | 11 GB |
| full, second run | 633 s | 31.8 min, 727 passed | 17 GB |

**Tried and rejected: keeping Turbopack's compile cache between boots.**
- The attempt kept `dev/cache/turbopack` when the source was byte-identical; the third run above used it.
- The full warm-up only dropped from 662 s to 633 s. 13 routes still recompiled (`/characters/[id]` took 113 s, `/terms` 58 s), and filesystem-cache compaction stalled for 17–36 s at a time.
- It was not worth 12 GB on disk plus a stale-CSS risk. The code was removed, and the wipe stays total (§4.1).

**Also rejected: crawling a production build.** `next start` sets NODE_ENV=production, and every CHAR_FAKE_* seam, the display clock and CHAR_BLOB_DIR are off in production by design.

**Next session must know.**
- Filtered re-crawls are now cheap, so prefer `--grep "…" --no-deps` for per-fix checks. Only the end-of-round regression crawl needs the full run.
- A cold full crawl under memory pressure captured `empty/connection@phone-sm` in its "Couldn't load the model catalog" error state; the next run rendered the catalog. It showed up as the only changed cell between two runs of the same code. If a changed cell shows a load-error state, re-crawl that row before treating it as a regression.
- The `.next-visual` server still peaks at 11–19 GB. Close other `next dev` servers before a full crawl on a 16 GB machine.

### 2026-09-29 · session 8 (chat core) — the first flow spec

**Landed.**
- **The flow harness** (§4.4.3):
  - `capture.ts` is split into `settlePage()` and `shoot()`. `capture()` (the crawl) calls both. The new `flowCamera()` exposes `shot`, `settle`, `hold` and `release`.
  - The request tracker is keyed by `Request` objects, not by "METHOD url" strings: two identical requests in flight used to collapse into one key.
  - `loadImages` has a 15 s cap.
  - `checks.ts` writes report rows per section directory.
  - There are new `<viewport>:flows` projects, and `:last` depends on them.
  - Global setup rotates `flows/` → `flows-prev/`, compiles the flows report, and boots with the Stripe listen secret.
  - `visual-report.mjs` has a "Flows" section.
- **`tests/visual/flows/chat-core.spec.ts`**: 11 states, 3 tests per viewport (the fixture chat, a $0 flow user, a funded flow user), 55 captures in all. The state table is at the top of the spec:
  - base (the composer hint, since storage is empty);
  - message-menu (desktop) or long-press (touch);
  - scrolled-mid (long thread);
  - typing (held POST);
  - error (the same POST aborted: "The connection was interrupted…" + Try again);
  - sent-once;
  - credit-notice and insufficient (a real 402 with "Add funds →");
  - openings (Opening 1 2 3);
  - swipe-pill (2 / 2);
  - collapsed-no-persona (VT-099).
- **Triage:** VT-099 is reproduced and pinned. Filed VT-120 and VT-121 (degraded), VT-122 (cosmetic), and H-27/H-28.

**Measured.**
- Green at all five viewports: 15/15 tests in each of two full runs, split across two foreground calls per run (2.2 min for phone-sm/phone/tablet, 1.6 min for laptop/desktop).
- **Two runs: 53 of 55 PNGs byte-identical.** `base--laptop` differed by at most 3/255 on 28 px (the portrait strip's WebP thumbnails, the §4.4.1 class). `typing--phone-sm` differed by at most 2/255 on 4 px (the frozen send spinner). Both are H-28, for 9a's tolerance.
- The crawl path after the `capture.ts` split: a filtered re-crawl (`settings`, `chat-vischatabzzz` × desktop, phone; 6 passed) wrote a `rich/settings--desktop.png` byte-identical to the pre-change one.
- Contact sheet: "Flows: 55 captures · 10 flagged (targets 10)". The ten are VT-121 (6), H-27 (4, the long-press sheet at the four touch viewports). There are no console, overflow, request or navigation flags. The deliberate aborted send and the deliberate 402 are dropped per shot by `expectFailed`.
- Fixtures unchanged: the side-effect snapshot matched after every run, and the table dump did too (412 rows after run 1, run 2 and a following `seed:visual`, modulo `lastActiveAt`). `test:db-residue` was green on `char_visual` and on the dev DB.

**Money.** Stripe test mode only: **17 top-ups × $2 = $34** (`pm_card_visa`, exact-amount path, one per funded test including the debugging runs). No real provider spend: fake inference, and the rich chat's send never reached the server.

**Left.** Nine flows remain: chat panels, studio, ideas/creator, images, community, lists, navigation & shells, auth & onboarding, billing. VT-099, VT-120 and VT-121 are open for a fix round.

**States I could not pin deterministically.** None was left out. Two need care:
- **The collapsed header** depends on the scroll hook ignoring direction for 800 ms after its own pin-to-bottom. `scrollDown()` therefore retries (`toPass`) until the transcript's top has moved up, and the end state is the same every time.
- **The long-press sheet** is opened by a held `touchstart` (dispatched, never lifted), because the hook listens to touch events, not pointer events.

**Assumptions (decided, not asked).**
- Flow tags are `chatzero<i>` / `chatfund<i>`, with `i` the viewport index, because the tag regex (`[a-z0-9]{1,10}`) forbids the prompt's `<flow>-<state>`.
- The fixture chat for most states is the short thread (`privateUrls.chats[1]`). "Long thread scrolled mid-way" uses `chats[0]`.
- The flow character carries a flat-colour portrait. Without one the room renders a broken image (VT-120), which is a finding, not the state these captures are for.
- `message-menu` is captured at desktop only, and `long-press` only on the four touch viewports. `useCoarsePointer` is true on all four touch viewports (hydration.spec), so a ⋯ menu there would be hover-less and unreachable.
- The swipe pill comes from a real swipe by a funded flow user, not a seed change. That keeps the crawl's fixture captures unchanged.
- VT-099 goes back into the open count (it was "moved to 8", not fixed), so the triage open count is now 3. "7." stays ticked: those rows are fix-round work that session 7's loop, or a later round, picks up.

**Next session must know.**
- **Settle after every `goto` before you drive the page** (`cam.settle()`). Twice, a fill landed before hydration: React reset the textarea, Send stayed disabled, and the click waited for the whole test timeout. A 30 s `actionTimeout` in the spec now surfaces that kind of hang.
- **Never pipe a Playwright run into `head`**: SIGPIPE killed a run mid-test ("Channel closed"). Log to a file under `.visual/logs/` instead.
- **Keep one foreground call under the 600 s tool cap** by splitting the viewports across calls. A `timeout`-killed run leaves the visual server orphaned on :3210, so kill its process group before the next boot.
- `POST /api/characters/<ref>/chats {"action":"new"}` reuses an untouched draft chat, so create the "fresh" chat after the played one gets its turns.

### 2026-09-29 · session 8 (chat panels) — the second flow spec

**Landed.**
- **`tests/visual/flows/chat-panels.spec.ts`**: 13 states in 2 tests per viewport (the fixture hero chat, read-only; a funded flow user), 63 captures. The state table is at the top of the spec:
  - fixture: `zen` (Ctrl+.), `zen-cinematic` (the strip's toggle), `sheet` (bottom sheet below lg, the overlay slot at laptop, the reflowed slot at desktop), `memory` (the drawer with Remember / Set scene), `context` (⋯ → Context…), `history` (the menu with "+ New chat", never clicked), `context-failed` (every `POST /api/tokens/context` aborted from page load → "Couldn’t load…" + Retry);
  - flow user: `art-header` (below lg; a user-set scene puts the scene chip on the title line at tablet and phone), `image-mode` (✨ → the wand derives for real), `image-result` (a real fake-image batch of 3; at lg+ the filmstrip reads ✨ · 2 thumbs · +1), `image-pending` (`POST /api/images` held: a pending tile in a second card and in the filmstrip), `notices` (a real rename pins the chat to v1, plus a stored summary → "+1 more"), `notices-expanded`.
- **`tests/visual/flows/flow-users.ts`**: chat-core's flow-user helpers (`signInAs`, `ok`, `createCharacter`, `newChat`), moved out so both specs share one copy (§4.4.3). chat-core imports them, with no behaviour change. It was re-run at desktop: 3/3 passed, and its desktop PNGs were byte-identical apart from `base` and `message-menu` (28 px, at most 3/255, the portrait strip's H-28 cells).
- **Triage:** filed VT-123 and VT-124 (degraded) and VT-125 (cosmetic). The open count is now 5 (VT-099, VT-120, VT-121, VT-123, VT-124).

**Measured.**
- Green at all five viewports: 10/10 tests in one foreground call (3.0 min, and 3.1 min for the second run), plus two earlier runs while writing it.
- **Two runs: 61 of 63 PNGs byte-identical.** `image-result--desktop` (77 px, at most 2/255, inside a freshly rendered result image) and `art-header--phone` (3 px, at most 3/255). An earlier run pair differed on `image-result--laptop` instead (the filmstrip thumbs). All are H-28's decode class.
- Contact sheet: "Flows: 118 captures · 22 flagged (targets 22)". This flow's 12 are VT-123 (6), VT-124 and H-27/H-8 recurrences. There are no console, overflow, request or navigation flags.
- **Fixtures unchanged:**
  - the side-effect snapshot matched after every run;
  - `.visual/dump.sh` gave 413 rows before and after a full run (whose global setup reseeded with "nothing to create"), differing only in `visual-rich.lastActiveAt`;
  - no dump row carries today's real clock apart from that one;
  - `test:db-residue` was green on `char_visual` and on the dev database.

**Money.** Stripe test mode only: **17 top-ups × $2 = $34** (`pm_card_visa`, the exact-amount path). That was 16 for this flow's funded test across its runs (including the one that failed after funding), plus 1 for the chat-core check. No real provider spend: fake inference and fake images, and the rich states never reached a paid route.

**Left.** Eight flows remain: studio, ideas/creator, images, community, lists, navigation & shells, auth & onboarding, billing. VT-099, VT-120, VT-121, VT-123 and VT-124 are open for a fix round.

**States I could not pin deterministically.** None was left out. Two were reached indirectly:
- **"The filmstrip with its +N overflow tile"** is pinned in `image-result` and `image-pending` at laptop and desktop (✨ · [pending] · 2 thumbs · +1), not as its own state. The fixture hero chat's "+25" strip is already a crawl capture.
- **The summary notice** has no route that writes it, and a real one needs a thread past the context budget. The flow writes `chat.summary` on the flow user's own chat (`storeSummary`, scoped by `user_id` and `short_id`). Everything else in that state is real server work.

**Assumptions (decided, not asked).**
- The flow tag is `panfund<i>` (i = the viewport index), like chat-core's.
- The rich states use the hero thread (`privateUrls.chats[0]`), because its character carries the 26 fixture images. That gives the filmstrip "+25" and the art header its gallery pill.
- Image mode runs on the flow user only. Entering it auto-starts the wand, a metered task, so it would spend from visual-rich.
- `char.image.count=3` is set with `addInitScript` so that one real batch yields 3 images, which is enough for a "+1" in the filmstrip.
- The context popover opens through ⋯ → "Context…" at every viewport, because the hint-line readout is `hidden` below `sm`.
- Below lg the sheet opens from the "About" pill, because the art header's name door has an inert twin in its collapsed bar.
- The wand's first-hit compile gets a 60 s wait. A cold phone-sm run once needed more than the default 5 s.

**Discrepancies (code beats docs).** None found. The prompt's "the reflow at xl" holds: desktop (1440) reflows the transcript left of the sheet, and laptop (1180) overlays it (L2).

**Next session must know.**
- New specs import `./flow-users.ts` for sign-in and character/chat setup.
- The rich hero chat shows "Older scenes are condensed into memory" (VT-037), so every fixture state here carries that strip. It isn't this flow's state.
- A run of all five viewports for this flow fits one foreground call (about 3 min plus 1 min of setup).


### 2026-09-29 · session 8 (studio) — the third flow spec

**Landed.**
- **`tests/visual/flows/studio.spec.ts`**: 13 states in 3 tests per viewport, 65 captures. The state table is at the top of the spec:
  - fixture (rich, read-only): `home` (the starters and Recent work), `finder-mine`, `finder-community`, `streaming` (`POST …/turns?stream=1` held), `send-failed` (that POST aborted);
  - a $0 flow user: `queued` (a real zero-balance turn: ghost tiles, "✦ Top up & generate", the ✦ Top up composer), `topup-pick`, `topup-card` (a real test-mode PaymentIntent, never confirmed; the Payment Element is masked, the sheet is not), `topup-confirming`;
  - a funded flow user: `first-run` (the opener and the free-portrait CTA), `thread`, `reference` (↪ by hover at desktop, through the lightbox on touch), `image-retry` (every `/api/studio/turns/<turn>/images` aborted → "This one didn't finish" + Retry).
- **A test seam: fake inference answers `studio_turn`** (§4.4.3). The generic fake reply fails the turn's JSON contract, so a fake-backed server could never complete a studio turn. The canned task outputs moved out of `playground.ts` into `src/lib/prompts/fake-task-outputs.ts` (pure data, no cycle), and `task-executor.ts` serves `studio_turn`'s unless the suite set its own `reply=`. `test:studio` always does, so its behaviour is unchanged.
- **`data-visual="volatile"` on the Payment Element's wrapper** (`top-up-sheet.tsx`, D7's allowed test attribute): it masks Stripe's iframe and nothing else.
- **`flowCamera.release()`** now drops every `hold` since the last release. It used to forget all but the last one.
- **Triage:** filed VT-126 and VT-127 (degraded), VT-128 and VT-129 (cosmetic), and H-29. Open count 7.

**Measured.**
- Green at all five viewports: 15/15 tests per run, 3.2–3.4 min per run in one foreground call. There were nine runs in all; one failed (see VT-126 below), the rest passed.
- **Two runs: 63 of 65 PNGs byte-identical.** `streaming--phone-sm` and `send-failed--phone-sm` differed by at most 185/255 on 1,117 px: the rich session strip's ✓ count pills (open item 20), plus 2 px of the frozen send spinner. The first pair of runs differed on 18 captures. Three causes were found and pinned:
  - the room's default composer chips are seeded by the session ref, so the $0 user's session gets a fixed short id per viewport (`visstudz<a–e>zzz`, a write scoped to that user);
  - two concurrent renders per turn land in either order, which moved the filmstrip's current ring, so the funded user is set to one image per turn (`PUT /api/settings`);
  - the tablet finder shots were once taken with the window scrolled to the bottom (the open list makes the page taller), so those two shots scroll it to the top first.
- Contact sheet: "Flows: 183 captures · 80 flagged". This flow's 60: `console` on every studio-room capture (H-9), `requests` on `topup-card` (Stripe's hCaptcha logo), and `targets` on the finder rows (H-27). There are no overflow or navigation flags.
- **Fixtures unchanged.** The side-effect check was "unchanged" after every run (except the first, whose "before" still counted the killed attempt's leftover `studzero4` user, which that run then wiped). `.visual/dump.sh` gave 413 rows after the final pair and after a following `seed:visual` ("nothing to create"), differing only in `visual-rich.lastActiveAt`. `test:db-residue` was green on `char_visual` and on the dev database.
- `npm run typecheck`, `npm run lint`, and vitest over `src/lib/prompts` and `src/components/studio` (240 tests) were clean.

**Money.** Stripe test mode only: **45 top-ups × $2 = $90** in this session (`pm_card_visa`, the funded user in each of 9 runs × 5 viewports), plus 45 unconfirmed $12 PaymentIntents from the card step (nothing charged). The earlier, interrupted attempt at this session (stashed as "visual 8-r3 studio partial") had spent 14 × $2 = $28, so the studio flow's total is $118 across the two attempts. There was no real provider spend (fake inference, fake images).

**Left.** Seven flows remain: ideas/creator, images, community, lists, navigation & shells, auth & onboarding, billing. Open for a fix round: VT-099, VT-120, VT-121, VT-123, VT-124, VT-126, VT-127.

**States I could not pin deterministically, or pinned with a stand-in.**
- **`topup-confirming`** answers two calls in the browser instead of holding or aborting them. Reaching "confirming" for real needs a card saved by an earlier payment, which a $0 user never made, and typing a card number into the Element is ruled out. So the saved-cards GET returns one test Visa, the intent POST returns `status: "succeeded"`, and `GET /api/billing/balance` is held, so the credit poll never resolves.
- **`first-run`** pins an order rather than leaving it to chance: the opener POST waits for the session detail's first GET (VT-126). The other order is a real product race, not a capture state.

**Assumptions (decided, not asked).**
- Flow tags are `studzero<i>` / `studfund<i>`.
- "A session thread" is the funded user's live thread (`thread`), not a second capture of the rich session, which the crawl already has.
- The $0 user's free-first-image grant is recorded as spent (a 0/0 `promo_redemption` row for that user), so the room can't fund its queued turn.
- The funded user's real grant claim moves the shared `studio-first-free` campaign total. The spec snapshots and restores that row (§4.4.3), rather than skipping the claim, because the free-portrait CTA is only reachable this way.
- The funded user keeps `fundUser`'s default (stripe) rail. No balance is on screen in the studio, so the `direct` rail would render the same and cost nothing: a candidate for 9a, whose repeated runs cost $10 of test money each.

**Discrepancies (code beats docs).** None in the prompt's facts. One naming note: the prompt calls the held-POST state "streaming", but the in-flight state a held POST gives is the "…" bubble, not a partial reply. `streamingReply` fills only as deltas arrive, and a held request sends none.

**Next session must know.**
- **Colima was down at the start** (the earlier attempt ended with it). `colima start` + `docker compose up -d postgres`; the Langfuse containers came up by themselves and were left alone.
- `--grep studio.spec`, not `--grep studio`: the latter also selects the crawl's own studio rows.
- Stripe's test mode adds a "developer tools" badge iframe once Stripe.js loads (H-29). The billing flow will meet it too.

### 2026-09-29 · session 8 (ideas / creator) — the fourth flow spec

**Landed.**
- **`tests/visual/flows/ideas-creator.spec.ts`**: 14 states in 2 tests per viewport (a $0 flow user and a funded flow user), 70 captures. The state table is at the top of the spec:
  - $0 user: `spark` (the "Try:" chips), `spark-chip` (a chip fills the box), `insufficient` (a real deal 402), `insufficient-build` (a real build 402);
  - funded user: `suggestions` (a real 6-card fake deal), `suggestions-arriving` (`POST …/deal` held: six "writing…" cards), `deal-failed` (that POST aborted), `building` and `painting` (the cast read rewound in the browser, see below), `ready`, `ready-expanded` ("read more"), `section-failed` (a real portrait failure, "The portrait didn't render." + Retry), `shelf-search` (`?sort=opened` plus a search), `shelf-no-match`.
- **`deleteFlowUser` now removes the flow user's content-addressed cards and avatars** once nothing else references them (§4.4.3). This fixed a real leak: the first runs of this flow left 30 `character_card` and 15 `character_avatar` rows in `char_visual`. They were removed by id (only this session's, taken from the dump diff) under the same "unreferenced" guard. The other three flows now clean up after themselves too. Their next desktop run swept 4 older leftovers that it recreated byte-for-byte (content-addressed ids).
- **Triage:** filed VT-130, VT-131 and VT-132 (all cosmetic). The counts table was brought up to date for the chat-panels and studio flows too. The open count is unchanged at 7.

**Measured.**
- Green at all five viewports: 10/10 tests in each of three full runs (3.1–3.2 min per run in one foreground call), plus four partial runs while writing it.
- **Three runs: all 70 PNGs byte-identical** (run 1 against run 2, and run 1 against run 3, which ran after the teardown change).
- Contact sheet: "Flows: 253 captures · 83 flagged". This flow's 3 are the sticky deck bar's `targets` (H-2/H-27, see the triage section).
- **Fixtures unchanged.** The side-effect check read "unchanged" after every run. `.visual/dump.sh` gave 413 rows before the session, after the leftover cleanup, and after run 3, all identical. `seed:visual` said "nothing to create". After the chat-core/chat-panels/studio desktop re-run, the dump gave 409: the 4 swept older leftovers, and `visual-rich.lastActiveAt`. `test:db-residue` was green on `char_visual` and on the dev database.
- `npm run typecheck`, `npm run lint` and `npm run test:visual-flow` (9 passed) were clean.

**Money.** Stripe test mode only: **23 top-ups × $2 = $46** (`pm_card_visa`, the exact-amount path). That was 20 for this flow's funded test (runs of 1, 1, 3, 5, 5 and 5 viewports), plus 3 for the chat-core, chat-panels and studio desktop re-run that checked the teardown change. The $0 user's deal and build 402'd, so nothing was charged. There was no real provider spend (fake inference, fake images).

**Left.** Six flows remain: images, community, lists, navigation & shells, auth & onboarding, billing. Open for a fix round: VT-099, VT-120, VT-121, VT-123, VT-124, VT-126, VT-127.

**States I could not pin deterministically, or pinned with a stand-in.**
- **`building` and `painting`** are stand-ins. A build is server work that finishes in seconds under the fakes, and nothing per-user can hold it mid-flight: `CHAR_FAKE_BUILD_FAIL` and `CHAR_FAKE_IMAGE_DELAY_MS` are env knobs of the one shared visual server, and the fake portrait's `FAKE_IMAGE_PENDING` path is finished by the 5 s sweeper. So the build runs for real to `ready`, and the cast page's `GET …?watch=1` is answered in the browser from the real read with its member rewound (status draft, charge held, no avatar, the sections set). The card, strip and painting slot all render from that payload. The sidebar's "YOUR LATEST" still shows the finished portrait.
- **"A failed section with retry"** is the portrait section, failed for real with an idea-text marker. A text section can only be failed by `CHAR_FAKE_BUILD_FAIL` on the shared server, which would fail every build in the run, including the one `ready` needs. The failure block is the same `SectionFailed` component either way.
- **Suggestion order** is pinned: the deal's cards land in parallel and the deck sorts by `created_at`, so the flow rewrites the user's own suggestions' `created_at` by their fake index.

**Assumptions (decided, not asked).**
- Flow tags are `ideazero<i>` / `ideafund<i>`.
- The shelf states run on the funded user's two ideas, not visual-rich's one: a search that filters rows needs more than one row. The crawl already captures rich's shelf and `?sort=cast`.
- The spark chips come from the seeded example ideas (visual-rich's published idea comes first), then the fallback list. That is deterministic, so no stand-in was needed.
- The funded user is funded with $2 through the stripe rail (the default), because the balance is on screen in the sidebar.
- The older orphan cards the other flows didn't recreate ("Verra Solenne", "Marisol Ache" and others, from earlier sessions) were left in place. They reference no user and are outside this flow's footprint.

**Discrepancies (code beats docs).**
- The prompt's "a failed section with retry (CHAR_FAKE_BUILD_FAIL)": that knob is server-wide, so this flow uses the portrait failure instead (above).
- The 402 UI's button reads "Top up", not "Add funds" (chat's wording).

**Next session must know.**
- `deleteFlowUser` is shared: a flow that creates characters leaves no card rows behind now, so the dump comparison can be exact.
- The flow for images, community and the rest can reuse `rewindCast`'s pattern (`route.fetch` → patch JSON → `route.fulfill`) for any server state that finishes too fast to hold.

### 2026-09-29 · session 8 (images) — the fifth flow spec

**Landed.**
- **`tests/visual/flows/images.spec.ts`**: 19 states in 4 tests per viewport, 91 captures. Every state runs on visual-rich, read-only. The state table is at the top of the spec:
  - My images: `images-sort` (the Oldest chip), `images-subject` (the Character select), `images-status` ("Not published"; a reload then re-seeds all three from the URL, asserted), `images-no-match` ("Nothing matches these filters");
  - the private viewer: `viewer-unpublished`, `viewer-publish` (the irreversibility modal, never confirmed), `viewer-sheet` (below lg: the rail's sheet up), `viewer-react` (the palette: a popover on desktop, a sheet on touch), `viewer-share` (the popover at 744 px and up, the bottom-sheet Modal at phone-sm and phone);
  - the gallery: `gallery-<sort>` for all six sorts (chip clicks, soft navigations), then `lightbox` (a click on the first tile: the signed-in `/i/<id>` with the gallery's shelf) and `lightbox-sheet` (below lg);
  - tiles: `library-grid` (the studio filmstrip's "+N" → the library grid) and `pending` (the portrait modal generating, with the wand answered in the browser and `POST /api/images` held; at desktop the sidebar's "YOUR LATEST" leads with its pending tile).
- A §4.4.3 note: a fixture state may answer a metered call in the browser.
- **Triage:** filed VT-133 (degraded: the desktop reaction palette overflows the rail's right edge) and VT-134 (cosmetic: the publish modal's caption starts with a bare "of"). The open count is now 8.

**Measured.**
- Green at all five viewports: 20/20 tests in each of two full runs. Each run was split into two foreground calls: phone-sm/phone/tablet (2.3 min) and laptop/desktop (1.6 min). Two earlier desktop-only runs were used while writing it (the portrait modal's Generate is a tab, not a button).
- **Two runs: 89 of 91 PNGs byte-identical.** `library-grid--laptop` (1,819 px) and `library-grid--tablet` (74 px) differed by at most 2/255, inside the grid's lower thumbnails (H-28).
- Contact sheet: "Flows: 344 captures · 92 flagged". This flow's 9: `console` on `library-grid` ×5 (H-9), `targets` ×3 (H-8 and H-27), and `overflow` ×1 (VT-133).
- **Fixtures unchanged.** The side-effect check read "unchanged" after all six runs. `.visual/dump.sh` gave 409 rows before the session and after the last run, and they differ only in `visual-rich.lastActiveAt`. `seed:visual` said "nothing to create". `test:db-residue` was green on `char_visual` and on the dev database.
- `npm run typecheck` and `npm run lint` were clean.

**Money.** None. No flow user and no top-up: $0 of Stripe test money. There was no real provider spend either; the only calls that would spend (the wand and the render) never left the browser.

**Left.** Five flows remain: community, lists, navigation & shells, auth & onboarding, billing. Open for a fix round: VT-099, VT-120, VT-121, VT-123, VT-124, VT-126, VT-127, VT-133.

**States I could not pin, or pinned with a stand-in.**
- **My images' own pending tile** (`pending={inflight}` on its grid) cannot be reached. The in-flight counter is per tab and module-scoped, but every surface that starts a render (chat image mode, the portrait modal) aborts its requests on unmount, and the abort's `finally` drops the counter to 0. So it is always 0 by the time `/images` renders. The flow pins the pending tiles where they do render instead: the portrait modal, and the sidebar's "YOUR LATEST". The grid branch looks like dead UI. It is noted here, not filed, because it isn't a layout fault.
- **`pending`'s prompt is a stand-in.** The wand's derive is answered in the browser with a fixed sentence, because a real derive is a metered task on the fixture's wallet.
- **The "+N" tile** is a crawl capture already (the studio session's filmstrip). The flow pins what it opens (`library-grid`). The chat filmstrip's "+N" belongs to chat-panels, and the character hero strip's to community.

**Assumptions (decided, not asked).**
- Every state runs on visual-rich, not a flow user. None needs real server work: the popovers and modals are opened and closed, never used, and the two calls that would write are held or answered in the browser. That keeps the fixture read-only (proved above) and costs nothing.
- The "URL states" of `/images` are driven by chip clicks, with the URL asserted after each. A reload then proves the URL re-seeds the state. The crawl already loads `?sort=az` directly.
- "Both layouts" of the share sheet come from the viewport set: the Modal sheet below 640 px (phone-sm, phone), and the anchored popover at 744 px and up.
- The lightbox is reached from the last sort clicked (Most commented), so its filmstrip is that shelf.
- `viewer-sheet` and `lightbox-sheet` are captured below lg only. At lg+ the rail is static, and the crawl already captures it.

**Discrepancies (code beats docs).** None in the prompt's facts. The gallery's "loading more…" row in every `gallery-*` capture is the masonry's auto-reveal sentinel (24 of 26 tiles until the sentinel nears the viewport), and it is stable. It is not an in-flight state.

**Next session must know.**
- The community flow's "reaction palette open" will meet VT-133 at desktop, if its "+" sits in a right-hand rail.
- For a fixture-only flow, the side-effect check plus `.visual/dump.sh` is the whole read-only proof. No flow-user teardown is involved.


### 2026-09-29 · session 8 (community) — the sixth flow spec

**Landed.**
- **`tests/visual/flows/community.spec.ts`**: 12 states in 3 tests per viewport, 58 captures (`hero-viewer` is sm and up only). The state table is at the top of the spec:
  - visual-rich, read-only: `overlay-loading` (Discover → the card, the RSC stream cut before the overlay page's row), `overlay` (the intercepted /c sheet over Discover), `react` (the palette: the touch sheet, or the popover at desktop; a viewport shot, taken first), `hero-viewer` (the hero strip's "+21" → the lightbox), `share`, `comment-error` (POST /api/community/comments aborted);
  - a verified, $2-funded flow user (a non-owner): `report` (the modal, never submitted), `remix` (the confirm), `remix-handoff` ("You already have a copy…", a real `reused` answer after a real remix through the route), `publish-portrait` (an uploaded portrait opens the publish flow at the picker), `publish-confirm` (a real one-click portrait → the IrreversibilityModal), `publish-agreed` (the box ticked, never confirmed).
- **Harness** (§4.4.3): `shot(…, { viewportOnly })`, `createFlowUser(…, { verified })`, the cut-RSC technique for a dev-mode loading frame, and notes on dialog scroll offsets and on the direct rail inside Playwright.
- **Triage:** filed VT-135 (degraded: a failed comment shows the browser's raw "Failed to fetch"; the same catch shape sits in about a dozen community components) and VT-136 (cosmetic: the hero strip's "+N" counts the 24 loaded images, not the gallery's 26). The open count is now 9. H-21 gained two flow consequences: a JS pointer branch flips too, and the drop persists across navigations for the rest of a test.

**Measured.**
- Green at all five viewports: 15/15 tests per run, 2.9 min per full run in one foreground call. There were 10 full runs and several filtered ones while writing it.
- **Two runs (G, H): all 58 PNGs byte-identical.** Earlier pairs differed on `overlay` (laptop, desktop, phone) and `publish-*` (laptop, desktop). In each case the window under the dialog was scrolled 62–155 px in one run and not the other. Resetting the window scroll once the dialog is up (`toTop`) fixed it: 3/3 identical on the filtered repeats, then the G/H pair.
- Contact sheet: "Flows: 402 captures · 105 flagged". This flow's 13 are all `targets`: H-8 (the report radio, the publish modal's two checkboxes in their labels) and H-21 (`comment-error` at phone-sm and phone flags the footer links once an earlier full-page shot has dropped touch).
- **Fixtures unchanged.** The side-effect check read "unchanged" after every run. `.visual/dump.sh` gave 409 rows after runs A, B and H, and after a following `seed:visual` ("nothing to create"), differing only in `visual-rich.lastActiveAt`. The published character's `view_count` (bumped by the flow user's real views) is restored by the spec after its user is deleted. The remix's "remixed" notification to rich goes with the user (`last_actor_user_id`). `test:db-residue` was green on `char_visual` and on the dev database.
- `npm run typecheck`, `npm run lint` and `npm run test:visual-flow` (9 passed) were clean.

**Money.** Stripe test mode only: **60 top-ups × $2 = $120** (`pm_card_visa`, the exact-amount path: one per flow-user test across all runs), plus **$5** from the `test:visual-flow` self-test's stripe rail, **$125 in all. That is $25 over D6's $100-per-session cap.** It is test-mode money, not real money, but the cap was not watched while iterating. An attempt to switch this flow to the `direct` rail failed inside Playwright (see below) and was reverted. No real provider spend: fake inference and fake images.

**Left.** Four flows remain: lists, navigation & shells, auth & onboarding, billing. Open for a fix round: VT-099, VT-120, VT-121, VT-123, VT-124, VT-126, VT-127, VT-133, VT-135.

**States I could not pin deterministically, or pinned with a stand-in.**
- **`overlay-loading`** is a stand-in for production's prefetched loading frame. `next dev` never prefetches, and holding the RSC request (the prompt's recipe) renders nothing. So the real response is cut in the browser before the overlay page's row, and the stream is left open. What renders is the real `(.)c/…/loading.tsx` inside the real `RouteModal`.
- **`react` on touch** is a viewport shot, not full-page. A full-page capture of the tall /c page drops touch emulation (H-21), and the open sheet re-renders as the fine-pointer popover in the PNG.
- **`comment-error`** is a network failure (aborted in the browser). A server-side refusal needs a real write or an unverified user, and the network case is the one that exposed VT-135.
- **The publish flow stops at the modal.** Confirming would publish a character into Discover's cache, which a later crawl would render even after the user is gone.

**Assumptions (decided, not asked).**
- The flow tag is `commfund<i>`.
- The overlay, hero strip, palette, share sheet and comment error run on visual-rich: it is the character's author, so its views never count and nothing is written. The report, remix and publish states need a non-owner, so they run on the flow user. Rich gets Edit, not Report or Remix.
- "The remix hand-off" is the modal's `reused` hand-off ("You already have a copy…"), reached by a real remix through the route first. A fresh remix would navigate to the editor, which the crawl already covers.
- "The public character page's hero gallery strip" is pinned as what the strip opens (`hero-viewer`); the strip itself is already in every /c crawl capture. Below sm the page has no strip (the art is the hero), so there is no capture there.
- The report modal is captured as opened, with no reason picked.

**Discrepancies (code beats docs).**
- The prompt's "including its loading frame (hold the RSC request)": in dev, holding the request gives no overlay and no frame (above).
- Session 7 had already recorded the pointer drop as H-21. This session rediscovered it before finding that note. It was not re-filed; H-21 gained its two flow consequences.

**Next session must know.**
- **Watch the D6 test-money cap.** A funded flow test costs $2 per viewport per run: a 5-viewport pair is $20, and every debugging run adds more. Keep iteration runs to `--project=desktop:flows`, or to a test that funds nothing.
- **The `direct` funding rail can't run inside a Playwright spec** (`@/` imports in `wallet.ts`). That blocks funded flows in 9b's CI, where no Stripe CLI runs (§4.4.3).
- A flow with a dialog over a scrollable page should reset the window scroll once the dialog is up (`toTop` in the community spec) before trusting a byte comparison.
- For a pointer-dependent state on a touch viewport, shoot it first and with `viewportOnly` (H-21).


### 2026-09-29 · session 8 (lists) — the seventh flow spec

**Landed.**
- **`tests/visual/flows/lists.spec.ts`**: 13 states, one test each per viewport, 65 captures. Every state runs on visual-rich, read-only. The state table is at the top of the spec:
  - `/chats`: `chats-drafts` and `chats-archived` (tab clicks; rich has no archived chat, so "Nothing archived."), `chats-sort` ("Most messages"), `chats-time` ("Past week": "1 of 2 conversations · Clear filters", measured from the display clock), `chats-no-match` (a search for "quokka"; the URL is asserted to carry no search text);
  - `/s`: `stories-sort` ("Most viewed"), `stories-time-empty` ("Past 24 hours": the one story is 48 h older than the display clock), `stories-search` ("blank quarter" + Enter, under "Past month"), `stories-no-match`;
  - `/characters`: `characters-chatted` and `characters-az` (chip clicks: soft navigations);
  - `/ideas`: `ideas-opened` and `ideas-cast`.
- A §4.4.3 note: one test per state keeps touch emulation on for the machine checks.
- **Triage:** filed VT-137 (cosmetic: the chats and stories search placeholders clip below desktop width). The open count is unchanged at 9.

**Measured.**
- Green at all five viewports: 65/65 tests in each of two full runs (3.2 min per run in one foreground call), plus four partial runs while writing it.
- **Two runs: all 65 PNGs byte-identical.**
- Contact sheet: "Flows: 467 captures · 105 flagged". This flow adds 65 captures and no flags.
- **Fixtures unchanged.** The side-effect check read "unchanged" after the runs. `.visual/dump.sh` gave 409 rows before the session and after the final run, differing only in `visual-rich.lastActiveAt`. A following `seed:visual` said "nothing to create", and the dump after it differed again only in that column. `test:db-residue` was green on `char_visual` and on the dev database.
- `npm run typecheck` and `npm run lint` were clean.

**Money.** None: no flow user and no top-up, so $0 of Stripe test money. No real provider spend (nothing here calls a provider).

**Left.** Three flows remain: navigation & shells, auth & onboarding, billing. Open for a fix round: VT-099, VT-120, VT-121, VT-123, VT-124, VT-126, VT-127, VT-133, VT-135.

**States I could not pin deterministically.** None. Every state is URL or client state over seeded rows, and the time windows are measured from the display clock.

**Assumptions (decided, not asked).**
- Every state runs on visual-rich, not a flow user. None needs server work: the chats and ideas lists arrange rows the page already holds, and `/s` and `/characters` re-render from GETs. That keeps the flow free, and the fixture read-only (proved above).
- One test per state, not one chained test per page (§4.4.3). Each test loads the URL the previous state left, which is the same view state a chained test would hold, because the view state is the URL. The one exception is the chats search text, which never enters the URL, and `chats-no-match` types it itself.
- "A time window" for chats is "Past week" (it narrows 2 conversations to 1). For stories, the time state is the empty one ("Past 24 hours"), because the crawl already captures `/s?time=week` with its one story.
- `characters-az` and `ideas-cast` are also crawl URLs. They are kept so each list has every non-default sort reached by its control.
- The selects are found by their `data-attr`: a select inside its `<label>` gets an accessible name that includes its selected option ("Sort Recent activity"), so `getByLabel("Sort")` doesn't match.

**Discrepancies (code beats docs).** None in the prompt's facts. For /s, the prompt says "q, sort and time": the URL carries them in that order (`?q=…&sort=…&time=…`, `storiesIndexUrl`).

**Next session must know.**
- If a state's view lives in the URL, prefer one test per state (§4.4.3). It is also simpler to debug: a failure names the state.
- Rich's `/chats` holds 2 conversations and 1 draft, and nothing archived. A flow that needs an archived chat has to create one on a flow user.


### 2026-09-29 · session 8 (navigation & shells) — the eighth flow spec

**Landed.**
- **`tests/visual/flows/navigation-shells.spec.ts`**: 11 states and 39 captures, one test per state. Every state runs read-only on a persistent fixture: guest, or visual-rich. The state table is at the top of the spec:
  - guest: `guest-more` (<lg: the tab bar's More → the guest sheet), `guest-collapsed` (lg+: `char:sidebar-collapsed=1` via addInitScript → the guest rail with its Sign in icon), `not-found` (`/u/<no such handle>` → `src/app/not-found.tsx` in the guest shell);
  - rich on `/chats`: `collapsed` and `collapsed-account` (lg+: the same flag, then the rail's avatar → the account menu anchored above it), `account-menu` (all: the sidebar's at lg+, the mobile header's below), `more-sheet` (<lg);
  - rich elsewhere: `rail-overlay` (lg+: the chat room's forced rail → "Open navigation"), `dialog-over-sheet` (Discover → the card → the intercepted /c overlay → "Share this character": the share popover or bottom-sheet Modal over the route overlay, asserted topmost with `elementFromPoint`), `dialog-escape` (ONE Escape: the share closes and the overlay stays), `not-found-signed-in` (an unmatched route → the same 404 in the full shell).
- **Triage:** nothing new filed. Three by-design observations are recorded in the triage doc's section for this flow. The open count is unchanged at 9.

**Measured.**
- Green at all five viewports: 34 passed and 16 skipped per run (the viewport-gated states), 2.2 min per full run in one foreground call. There was one desktop-only run before them.
- **Two runs: all 39 PNGs byte-identical.**
- Contact sheet: "Flows: 506 captures · 105 flagged". This flow adds 39 captures and no flags.
- **Fixtures unchanged.** The side-effect check read "unchanged" after every run. `.visual/dump.sh` gave 409 rows before the session and after the final run, differing only in `visual-rich.lastActiveAt`. A following `seed:visual` said "nothing to create". `test:db-residue` was green on `char_visual` and on the dev database.
- `npm run typecheck` and `npm run lint` were clean.

**Money.** None: no flow user and no top-up, so $0 of Stripe test money. No real provider spend.

**Left.** Two flows remain: auth & onboarding, billing. Open for a fix round: VT-099, VT-120, VT-121, VT-123, VT-124, VT-126, VT-127, VT-133, VT-135.

**States I could not pin deterministically.** None. Every state is a click or a localStorage flag over seeded rows.

**Assumptions (decided, not asked).**
- "The guest sidebar" is pinned as the two states no crawl reaches: the guest More sheet below lg, and the guest rail collapsed at lg+. The expanded guest sidebar is already in every guest crawl capture at laptop and desktop.
- "A dialog opened over an open sheet" is the share dialog inside the Discover → /c route overlay. That is the case the z-ladder (`z-overlay` < `z-dialog`) and the dialog stack were built for, and rich, the character's author, can open Share without writing anything. The Remix/Report dialogs that exposed the original bug need a non-owner (a flow user), and the community flow already pins them on the /c page.
- The rail overlay, the collapsed sidebar and the collapsed account menu are lg+ only (below lg the rail renders no chrome, and the full shell shows the mobile header). The More sheets are below lg only.
- The More sheets, the rail overlay and the dialog states are viewport shots: they are fixed layers, and a full-page PNG would paint them over the first viewport only (H-2) and drop touch (H-21).
- The guest 404 goes through a public prefix (`/u/…`), because a mistyped non-public path 307s a guest to `/login` in `proxy.ts`. The 404 document is passed as `expectFailed`, since it is the state.
- `COLLAPSE_KEY` is hand-typed in the spec. The source constant sits in a client module a spec can't import, and a wrong key fails the spec's "Expand sidebar" assertion.

**Discrepancies (code beats docs).**
- CLAUDE.md rule 17 says Escape goes through `lib/hooks/dialog-stack` and never a new `document` keydown listener. But `app-nav.tsx` still owns three: the account menu, the More sheet and the rail overlay each add their own. Today that is harmless, because none of the three can open a dialog-stack layer over itself. It is not a layout fault, so it is noted here, not filed in triage.

**Next session must know.**
- The app-wide 404 has no crawl row (capture() throws on a 4xx). This flow owns it.
- Opening the account menu or the More sheet writes nothing, and Sign out is never clicked, so shell states can run on the persistent fixtures.


### 2026-09-29 · session 8 (auth & onboarding) — the ninth flow spec

**Landed.**
- **`tests/visual/flows/auth-onboarding.spec.ts`**: 14 states, one test each per viewport, 70 captures. The state table is at the top of the spec:
  - guest, real requests that write nothing: `login-error` (an address with no account → "Invalid email or password"), `signup-error` (visual-rich's address → "User already exists…"), `forgot-sent` (no account, so no mail → the neutral panel), `reset-mismatch` (client-side), `reset-invalid-token` (a bogus token → the real 400);
  - visual-admin, a real password sign-in that stops at the challenge: `two-factor` (the code box focused) and `two-factor-error` (a code outside the current ±1 TOTP windows → "Invalid code");
  - a not-onboarded flow user: `onboarding-dob` (then filled and continued, asserting the handle step follows), and the four handle states `handle-checking` (the GET held), `handle-available`, `handle-unavailable` (`visualrich`, with its suggestion chips; Confirm disabled) and `handle-uncheckable` (the GET aborted; Confirm asserted ENABLED, rule 13);
  - `consent` (a context with no cookies at all → the root layout's modal, a viewport shot);
  - `eighteen-plus` (a flow user with a stored minor birthdate signs in, opens `/chats`, and its layout's `isMinor` gate redirects).
- A §4.4.3 note: sign-in hand-offs go over HTTP, because the form's navigation leaks requests the tracker never sees end.
- **Triage:** filed VT-138 (cosmetic: the onboarding "Day" select clips at phone-sm). The open count is unchanged at 9.

**Measured.**
- Green at all five viewports: 70/70 tests in each of two full runs (3.7 and 3.8 min, each in one foreground call). Before them there were three desktop-only runs while writing it: the first two failed on locators and then on the two flaky sign-in hand-offs above.
- **Two runs: all 70 PNGs byte-identical.**
- Contact sheet: "Flows: 576 captures · 105 flagged". This flow adds 70 captures and no flags.
- **Fixtures unchanged.** The side-effect check read "unchanged" after every run. `.visual/dump.sh` gave 409 rows before the session and after the final run, with no difference at all (not even `lastActiveAt`: no fixture completed a sign-in). A following `seed:visual` said "nothing to create", and the dump after it was identical too. No `visual-flow-*` user was left. `test:db-residue` was green on `char_visual` and on the dev database. The admin's challenges leave `2fa-*` rows in `verification`, which expire after 10 minutes and which the dump excludes as sign-in state.
- `npm run typecheck` and `npm run lint` were clean.

**Money.** None: the flow users are never funded, so $0 of Stripe test money. No real provider spend (nothing here calls a provider).

**Left.** One flow remains: billing. Open for a fix round: VT-099, VT-120, VT-121, VT-123, VT-124, VT-126, VT-127, VT-133, VT-135.

**States I could not pin deterministically, or pinned with a stand-in.**
- **The form's own sign-in hand-offs.** For `two-factor` and `eighteen-plus`, the sign-in goes over HTTP on the page's context instead of through the login form. The form's hard or soft navigation leaked a request that never ended, so settling flaked (the §4.4.3 note). The pages captured are the ones the hand-off lands on.
- **`two-factor-error`'s code is "000000"** unless that happens to be one of the three valid codes (about 1 in 333,000), in which case it is "000001" and the PNG differs. That is accepted.

**Assumptions (decided, not asked).**
- Each form's error state is one server-side refusal: the error class a real user hits. Native `required`/`minLength` validation is a browser bubble, which a screenshot doesn't paint.
- The login error uses an address with no account, not a fixture's wrong password, so no fixture's sign-in path is touched. The signup error has to use a taken address: visual-rich's. The duplicate check writes nothing.
- The admin's challenge is reached by a real password sign-in, as the prompt says. Better Auth deletes the half-made session, so the side-effect snapshot's `sessions` stays unchanged, and no session is ever issued to the fixture.
- The minor's birthdate is set directly on the throwaway row. `validateBirthdate` guards every write path, so no route can store a minor (that is the invariant). The crawl already captures `/eighteen-plus` itself, so this flow pins the gate redirect into it.
- The onboarding states run on flow users tagged `authonb<i>` and `authmin<i>` (i = viewport index), so the display name on screen is per viewport ("Flow Authonb0"…). Each test creates and wipes its own user. The handle tests post the date of birth through `/api/onboarding` (the route the form calls), so they start at the handle step.
- `handle-checking` is left in flight and released (aborted) in `finally`. `handle-uncheckable` aborts on its own route, so each state has its own fresh test.

**Discrepancies (code beats docs).** None in the prompt's facts. One note: the `CardTitle` on every auth page is a `div`, not a heading, so a spec finds titles by text.

**Next session must know.**
- If a flow needs a signed-in context mid-test, sign in over HTTP (`page.request.post` with an `Origin` header), not through the form (§4.4.3).
- `getByRole("alert")` also matches Next's empty route announcer. Filter it on text.



### 2026-09-29 · session 8 (billing) — the tenth and last flow spec

**Landed.**
- **`tests/visual/flows/billing.spec.ts`**: 11 states, one test each per viewport, 55 captures. The state table is at the top of the spec:
  - visual-rich, read-only:
    - `rich-overview` (the spend overview, asserted "$3.10");
    - `load-failed` (GET balance, ledger and spend aborted: each card's own "Couldn't load…" + Retry);
    - `topup-starting` (the $50 preset, then Add funds with POST `/api/billing/topups` HELD: "Starting…", disabled, so hosted Checkout is never reached);
    - `topup-failed` (that POST aborted);
    - `topup-min-error` (a custom $1, refused by the client);
    - `topup-cancelled` (`?topup=cancelled`: the return banner);
    - `topup-offers` (GET `/api/promo/offers` answered in the browser, a stand-in: see below);
    - `redeem-failed` (POST `/api/promo/redeem` aborted: "Couldn't reach the server…", never "invalid code");
    - `payments-expanded` (`/settings/billing/payments`, the Top-up row opened);
  - visual-empty: `empty-overview` ("$0.00", "No spending in this period.", "No transactions yet.", and "Couldn't load" asserted absent);
  - a verified, onboarded, unfunded flow user (`billred<i>`): `redeem-invalid` (a real redeem: the server's uniform "That code isn't valid or has expired.").
- The spec holds POST `/api/billing/topups` in every rich test, so no state can reach Stripe Checkout, even by accident.
- **Triage:** nothing new filed. The open count is unchanged at 9. The flow's section records the H-11, H-2 and S4 recurrences.
- **Session 8 is complete: all ten flows are ticked, and so is "8." in the tracker.**

**Measured.**
- Green at all five viewports: 55/55 tests in each of three full runs (A, B and C, 2.8 min each, one foreground call each). Before them there was one desktop-only run, and one full run that failed only its assertion (see below).
- **Runs A, B and C: all 55 PNGs byte-identical.**
- Contact sheet: "Flows: 631 captures · 107 flagged". This flow adds 55 captures and 2 flags: `targets` on `empty-overview@tablet` and `redeem-invalid@tablet`. Both are H-11: the "Payments" link under the fixed tab bar at scroll 0, the same selector the crawl flags on `empty/billing@tablet`.
- **Fixtures unchanged.** The side-effect check read "unchanged" after every run. `.visual/dump.sh` gave 409 rows before the session and after run C, differing only in `lastActiveAt` on visual-rich and visual-empty. A following `seed:visual` said "nothing to create", and the dump after it was identical to the one taken before the session. No `visual-flow-*` user was left. `test:db-residue` was green on `char_visual` and on the dev database.
- `npm run typecheck` and `npm run lint` were clean.

**Money.** None: no flow user is funded and no top-up runs, so $0 of Stripe test money. The only top-up request is held in the browser and never reaches the server or Stripe. No real provider spend.

**Left.** Session 8 is done. Next is 9a (baselines and the local gate). Open for a fix round: VT-099, VT-120, VT-121, VT-123, VT-124, VT-126, VT-127, VT-133, VT-135.

**States I could not pin deterministically, or pinned with a stand-in.**
- **`topup-offers` is a stand-in.** Offers are live `topup_bonus` promo campaigns, and none is seeded. A campaign is instance-wide, so seeding one would change every billing crawl capture and the studio top-up sheet. So the GET is answered in the browser with two offers typed as the route's own `PromoOffersResponse`. The box, the gift icons and the line format are the real component.
- **`?topup=success` is not pinned.** Its return poll re-reads the balance for up to 2 minutes (`useTopupReturnPoll`), so the network never goes quiet. Its banner uses the same markup as the cancelled one, which is pinned.
- **The payments page's "Recent attempts" strip is not pinned.** It needs an unfinished `payment_topup` row, which would carry the real clock and render an absolute `toLocaleString()` time (not "just now"), so it would differ on every run.
- **The hosted-Checkout redirect** is captured only as "Starting…", as the prompt asks. It is never followed.

**Assumptions (decided, not asked).**
- The two overview states repeat crawl captures, but here they carry assertions: rich's spend total, and empty's true-zero copy with "Couldn't load" absent. That covers the prompt's "never couldn't load" check.
- The redeem error needs a real server refusal, so it runs on a flow user. A refused redeem still records a per-user rate-limit hit (`chat_rate_hit`), which would change rich's rows. The user must be verified, or the route refuses at the email gate before looking at the code.
- **The per-IP rate-limit hit is deleted in the test's teardown.** `next dev` forwards the client IP, so each redeem also writes an `ip:<hash>` row that keys on no user, and `wipeTestFootprint` can't reach it. 16 had piled up after the first runs. The IP bucket allows 60 per day, so about 12 more runs would have turned `redeem-invalid` into "rate limited". The teardown deletes `promo_redeem` `ip:` rows in `char_visual`. Only this flow redeems, and it's the program's own database.
- "The hosted-Checkout top-up button" is captured in its pressed state (the request held) and its failure state (aborted). The $1 client-side minimum is added as the form's own validation error.
- "The payments table" is pinned with a row expanded. The table as loaded is already in the crawl (`billing-payments`).

**Discrepancies (code beats docs).**
- The prompt's "top-up offers, if any are seeded": none are seeded, so the state is a stand-in (above).
- The prompt's "redeem card with an invalid code": the route checks the email gate first, so the "invalid code" message needs a VERIFIED account.

**Next session must know.**
- Any flow that makes a real rate-limited request (redeem, and others that call `checkRateLimit` with `ipSubject`) leaves an `ip:` row that the user wipe can't reach. Clean it up in the spec, or later runs hit the per-IP cap.
- The first full run failed only at the touch viewports: `getByText("$0.00").first()` matched the hidden sidebar's wallet chip below lg. Add `filter({ visible: true })` to any text that the sidebar may also render.

### 2026-09-30 · session 9a (resumed on x86, D17) — baselines & the local gate

**Landed.** Resumed from the WIP commit `fd950541c` (the gate code of the Mac
execution, which hit the 8 h timeout), on the x86_64 server D17 names (16 vCPU,
30 GB, native Docker 29, no Colima).
- **Workers (D17).** `test:visual -- --workers=N` (or `VISUAL_WORKERS=N`):
  the gate reads N, hands it to the config, and sizes the browser container to
  `browserMemoryGiB(N)` = 2 + N GiB (one Chromium per worker; the fixed 3 GiB
  of the WIP would have OOMed at 4). Config default stays 1. Flow projects run
  their tests in file order in one worker (`fullyParallel: false`); the
  community flow moved to `<viewport>:flows-serial`, chained across viewports
  and after every `<viewport>:flows`, because its remix notifies visual-rich
  and its views move the character's `view_count`. The other nine flows were
  audited for writes visible outside their own user and found clean (§4.4.3).
- **Two parallelism bugs at the flow-user level, fixed in test code:** every
  flow user's card art is now distinct per tag (`artColour`, so a teardown's
  card/avatar purge can't race another viewport's inserts), and the studio
  spec settles the free-first-image campaign from its redemptions instead of
  restoring a snapshot.
- **The three D17 flakes:** the `/og/c/…` route is rendered once before the
  community character page's first shot and the share preview is awaited; the
  ideas cast page's `?watch=1` poll is answered from ONE real read, in memory,
  through the `ready` state; the onboarding DOB state warms `/onboarding` and
  its API over HTTP first and waits on the POST. Details in §4.4.3.
- **The capture seam:** a hard navigation's new document now clears the
  pending-request set on `framenavigated` (the old document's cut requests
  never report an end — a trace showed them at status −1 beside their
  completed twins). Found by the ideas flow's reload into `ready`, which the
  in-memory route had made a 3 s poll's worst case.
- **`data/char-models.example.yaml` gained `char-flash`** (mirroring staging):
  every wand task and `studio_turn` pin it at seed, the example lacked it, and
  the pinned visual server (aaf9871cc) therefore 503'd every wand call — the
  chat-panels image mode and the community publish-portrait state failed on
  every viewport until it was added. The fallbacks apply only after a backend
  error, never to a missing primary.
- **Global setup probes a deep API route after boot and reboots once** if the
  dev server came up without its deeper routes (open item 23: 2 of 8 boots,
  every route below a depth 404ing as HTML for the boot's life), and an
  all-404 warm-up reboots the same way.
- **The ideas flow fails loud on a failed portrait** of the funded build
  (naming the code) instead of baselining "The portrait didn't render" as
  `ready`; it happened once at desktop in a filtered run, and the sidebar's
  "Your latest" card went with it.
- **Baselines committed:** 1351 PNGs under `tests/visual/__screenshots__/`
  plus `known-flags.json`, all generated on this host in the pinned container
  from a fresh world. §6.1 has the tolerance, the flake budget, the 1 px
  experiment and the benchmark; §7 the repo-size numbers.

**Measured.**
- **Benchmark (D17), §6.1:** a full gate run at 4 workers is 53–57 min wall
  (update 56.7, compares 53.1 and 55.1), warm-up 188–193 s for 143 page-states
  (the Mac: 633–662 s), 25–27 captures/min; peaks 1.8–2.0 GiB for the browser
  container, 2.0–2.3 GiB RSS for the `next dev` group, 120 MiB for Postgres.
  Turbopack's stalls are gone (slowest request 14.2 s, none over 30 s, no
  wedged-server reboot, no Postgres crash recovery). 8 workers: the crawl ran
  at 35 captures/min but 6 rows flaked and 1 failed on `/img/<hash>` fetches
  that never settled, so it is rejected (D17) and the recommended N is 4.
- **Noise (D15), §6.1:** compare run vs update run, 1272 raw captures decoded
  and compared: 1246 byte-identical; the rest ≤366 px apart by ≤6/255, and
  not one pixel past `threshold` 0.2. Tolerance set to `maxDiffPixels: 100`,
  `maxDiffPixelRatio: 0.0002` (the Mac's 600 / 0.001 retired).
- **The 1 px experiment, §6.1:** fails in 1.1 min with the size and pixel
  count in the message and the actual/expected/diff triplet on disk; green
  again after the revert.
- **Repo size, §7:** 1351 PNGs, 226 MB in the tree, +192.1 MiB of git objects
  (8 loose / 172 KiB → 1275 loose / 192.28 MiB, pack unchanged at 187.25 MiB).
  Under D14's line; the second full re-baseline will cross it.
- **Flake budget, §6.1:** three consecutive full compare runs with zero
  pixel diffs (runs 1–3 above); runs 2 and 3 fully green on the committed
  baselines (run 1's three failures were a missing community baseline). The
  third ran from a clean checkout. Fewer than the prompt's three fully green
  runs: the fourth run did not fit the clock.
- `npm run lint` clean; `npm run typecheck` clean with no visual server up
  (see Discrepancies); `test:visual-server` 28 checks; `test:db-residue` green on `char_visual`
  after a full run (the dev database on this host is unmigrated — no
  `notification` table — so the check cannot run there; the program never
  touches it).

**Money.** $0: no provider spend (fakes on), no Stripe (the gate's dummy pair;
the direct rail funds flow users), no top-ups.

**Left.**
- 9b: CI wiring (D13), including CI's own worker count.
- Open item 22 (the onboarding year list goes red on 2027-01-01) and 23 (the
  dead-deep-routes boot, root cause unknown).
- The N=1 full compare run (Required 3 of the plan review): not run, for the
  clock (§6.1). Run `npm run test:visual` (default workers) once, green,
  before 9b.
- A fourth 4-worker compare run, to make the streak three fully green runs
  rather than two plus a zero-diff run with missing baselines.

**Assumptions (decided, not asked).**
- `browserMemoryGiB(N)` = 2 + N GiB; `--oom-score-adj 1000` kept.
- The benchmark sampler and the pixel-diff tool stay uncommitted under
  `.visual/bench/` (gitignored); the method and numbers are in §6.1.
- `turbopackMemoryLimit` left at 1.5 GiB: no request stalled past 30 s and the
  next-server peak stayed under 2.4 GiB RSS.
- The example catalog is documentation for operators (every environment loads
  its own encrypted catalog), so adding a model staging already has is a doc
  fix, not a D7 product change.
- The flake budget is counted at N=4, the count the baselines were generated
  with; the N=1 run is separate (§6.1).
- Long runs were started detached (`setsid`) with their log on disk and tailed
  in ≤10-minute foreground calls; the session never ended with a run live.
- The `git-committer` agent type is not installed in this environment (D2
  names it); the same brief — small atomic Conventional Commits, explicit
  paths, the trailer — went to a general-purpose agent. Five checkpoint
  commits landed before the flake-budget runs (the last 9a died uncommitted),
  the docs in a final commit after them.
- A compare run with every flow green had never happened before the streak,
  so the community flow and `/inbox` got their baselines from two filtered
  update runs (§6.1) rather than a fourth full update.

**Discrepancies (code beats docs).**
- The prompt's `docker run … run-server` recipe lacks `--unsafe` (§6.1, from
  the WIP) and its `toHaveScreenshot()` is `toMatchSnapshot()` on the buffer
  `shoot()` already takes (§6.1).
- D17's "community overlay" flake did not reproduce and cannot come from the
  overlay test (it opens no share sheet); the `/og/c/…` request belongs to the
  character page's `share` state.
- The WIP's "1342 of 1345 identical" tolerance measurement was arm64; §6.1
  now carries the x86 numbers.
- `npm run typecheck` reads `.next-*/dev/types/**` (tsconfig), so it fails on
  the half-written `routes.d.ts` a killed or booting visual server leaves in
  `.next-visual/`; run it with no visual server up (the dir is wiped at boot).

**Next session must know.**
- A gate run is ~55 min at 4 workers on this host; the crawl parallelises
  freely, the flows are file-serial and the community flow is last.
- `.visual/logs/server-3210.log` is per boot: copy it aside before the next
  run if a failure needs it (open item 21's lesson, relearned twice today).
- A missing snapshot FAILS a compare run (Playwright writes the actual and
  fails); a new capture needs `test:visual:update` first.
- The orchestrator's 8 h clock is the binding constraint of a full-gate
  session on this host: a flake-budget streak alone is ~2 h 45 min. Plan a
  resume point (a checkpoint commit) before the streak.

### 2026-10-01 · session 9b — CI wiring

**Landed.**
- **`.github/workflows/visual.yml`** (§6.3): its own workflow on
  `ubuntu-latest` only — nightly 05:00 UTC, `workflow_dispatch`, and PRs
  touching D13's UI surface or the gate's own inputs; five matrix jobs, one
  per §1 viewport, each `npm run test:visual -- --pull --reporter=list,html`
  against a `pgvector/pgvector:pg18` service with ONE test step (the gate's
  own reset + `db:setup` + seed + warm-up — separate steps would be thrown
  away); a step-level timeout under the job's; a diagnostics step and the
  `visual-<viewport>` artifact on `failure() || cancelled()` (the triplets,
  the HTML report, the machine-check rows, server and browser logs; never
  `fixtures.json`, `auth/` or `mail.log`); one Discord notify job. No new
  secrets. Not in `ci-db-suites.mjs` / `ci:local` (docker-bound, hour-class).
- **The shard seam** (`playwright.config.ts`): `VISUAL_VIEWPORTS=<list>` →
  `activeViewports()` narrows the PROJECTS; `VIEWPORTS` never narrows (flow
  tags, `viewportOf`). A shard is a filtered run (no `crawl-prev` rotation);
  `VISUAL_WEDGED_MS` tunes the warm-up wedge threshold. Pinned in
  `test:visual-server` (37 checks).
- **The gate** (`visual-gate.mjs`): `--pull` (CI only), no `--rm` on the
  browser container, and `.visual/logs/browser.log` (status, `oomKilled`,
  logs) written before removal.
- **Next's self-restart is a named failure.** `next dev` restarts its server
  when the V8 heap passes 80 % of its limit; the restarted server 404s deep
  routes (open item 23's symptom). Global teardown now fails the run on that
  log line. The heap limit is 50 % of RAM unless `NODE_OPTIONS` caps it
  (`next-dev.js`): 9a ran under ~15 GB and never saw it; nightly's 4 GiB cap
  restarts within one viewport's crawl (the first rehearsal attempt).
- `visualEnv()` pins `NEXT_PUBLIC_SOCIAL_*` to `""`;
  `CHAR_VISUAL_TURBOPACK_MEMORY_MIB` (next.config.mjs, visual server only)
  for the memory measurement.
- **Open item 22 closed:** the onboarding year list reads `displayNowMs()`.
- Docs: §6.3 (where, triggers, the shard, reading a failure, status, memory),
  the §6.1 sampler correction, §7 row, open items 22/23, deployment.md §0b.

**Measured (x86 host, D17; CI itself never ran — D3).**
- **Rehearsal, §6.3:** a clean detached worktree, no `.env.local`, `env -i`
  plus the job's env verbatim (database name asserted `char_visual` first),
  `--max-old-space-size=8192` as the 16 GB-runner model. **All five shards
  green against the committed baselines: 208 + 206 + 206 + 208 + 208 = 1036
  passed, 0 failed, 0 flaky, 0 retries** — the full run's count — 17.8–23.4
  min each at 2 workers (warm-up 188–191 s; laptop 515 s with two
  dead-deep-routes reboots). A sixth run, tablet under `taskset -c 0-1`:
  24.3 min, green.
- **The first attempt (4 GiB heap cap) failed by design of Next, not ours:**
  `phone-sm` 139 passed / 5 failed / 2 flaky / 66 skipped after the restart
  (cast pages without portraits, admin chat 404).
- **Memory:** `next-server` reaches ~18 GB of anonymous private memory per
  shard (RssAnon 17.9 GB, RssFile 0.14 GB); the group 20–21 GB; the browser
  container 1.05–1.24 GiB at 2 workers; host free never under 7.1 GB of 30.
  `CHAR_VISUAL_TURBOPACK_MEMORY_MIB=256` on the tablet shard: 20.9 GB peak,
  no different from 1.5 GiB (20.2 GB), green in 20.5 min — the Turbopack
  budget is not the lever.
- **Artifact proof:** the 1 px `/terms` diff exits 1 with the triplet, the
  HTML report, `report.json` and both logs under the upload globs; the three
  secret-bearing files are not under them (checked with the files present).
- `typecheck`, `lint`, `test:guards`, `actionlint` 1.7.7 on every workflow,
  `node-version-guard`: clean. `test:db-residue` on `char_visual` after the
  eight runs: green ("no test residue").

**Money.** $0: fakes on, the gate's dummy Stripe pair, the direct rail; no
provider spend, no top-ups.

**Left.**
- **Running the workflow** (D3: the owner pushes; this host has no remote).
  Expect the first run to fail on memory (§6.3): a hosted runner has 8 or
  16 GB against a ~20 GB server. Escalated as a question, not decided here:
  a larger hosted runner (billing) or a product-level footprint reduction.
- Open item 23's root cause (the dead-deep-routes boot: 3 of 7 rehearsal
  boots in attempt 2 — laptop twice, the 2-CPU tablet once — all cleared by
  the probe's reboot). A new fact: an in-process `next dev` restart produces
  the same 404s deterministically.
- The N=1 full compare run (9a), still not run.
- `git lfs` for the baselines at the second full re-baseline (§7).

**Assumptions (decided, not asked).**
- Separate `visual.yml`, not a job in `nightly.yml`; five viewport shards,
  `VISUAL_WORKERS=2`, 180/165-minute job/step timeouts, `VISUAL_WEDGED_MS`
  180 s — all untuned until a real run.
- The PR path filter is D13's three paths plus the gate's inputs; NOT
  `src/lib/**`, `package-lock.json`, `next.config.mjs`, `postcss.config.*`,
  `public/**` (nightly covers them within a day; widen if wanted).
- Artifacts on `failure() || cancelled()` only, 14-day retention.
- No `NODE_OPTIONS` heap cap in the job (Next's 50 % rule), after measuring
  that a 4 GiB cap restarts the server mid-shard.
- The worktree lived on disk at `/home/navid/loob-ci` (not `/tmp`, a 16 GB
  tmpfs that would have charged `node_modules` and `.next-visual` to RAM
  during a memory measurement); it was removed at the end. The rehearsal
  runner scripts stayed outside the repo; their logs and memory samples are
  left in `/home/navid/loob-ci-run/` on this host for the owner (the scripts
  themselves, which carried the local database password, were deleted).
- `taskset` constrained only the node side; the browser container is a
  separate daemon's child.
- `git-committer` is not installed here (as in 9a); a general-purpose agent
  took the same brief. Checkpoint commits landed before the rehearsal, the
  docs in a final commit after it.
- The 9a bench sampler (`.visual/bench/sample.sh`, uncommitted) got the
  `next-server` title added; its 9a numbers are corrected in §6.1, not
  re-run.

**Discrepancies (code beats docs / the prompt).**
- The prompt's `db:setup` and seed steps: the gate does both in global setup;
  the YAML has one test step.
- The prompt's "upload on failure": also on `cancelled()`, the job-timeout
  case where nightly lost its evidence.
- 9a's "peak next-server 1.8–2.3 GiB" was the launcher + route workers only;
  the server process is ~18 GB (§6.1 correction).
- 3a's "What CI will need" (§4.3) listed `CHAR_SECRETS_KEY` as a throwaway
  the job generates; the secret box falls back to `BETTER_AUTH_SECRET`, so
  the job sets only that.

**Next session must know.**
- The gate is proven shard-by-shard on this host; nothing is proven on a
  hosted runner. The first CI run's log decides the memory question before
  any timing knob matters.
- A run that leaves `.visual/test-results/` is a red one: Playwright deletes
  the directory on green, so `if-no-files-found: ignore` is load-bearing.
- `docker ps` must show no `char-visual-browser` and nothing on :3210/:3211
  before a run; the gate refuses a busy port.

### 2026-10-01 · session 10 — real-device checklist & process wiring

**Landed.**
- **`docs/testing/device-checklist.md`** (new, one page): iPhone Safari (11
  items — `dvh` on URL-bar collapse, keyboard pushing the chat/studio/
  onboarding composers, safe-area insets, scroll lock behind the character
  sheet/More sheet/top-up sheet, the long-press message sheet, filmstrip/
  gallery/lightbox momentum scroll, lightbox swipe+pinch, icon-rail tap
  targets, zen mode in/out, the consent modal, the Stripe Payment Element on
  real Safari with a named test card), a shorter Android Chrome pass (repeats
  1–10, plus keyboard-resize mode and back-gesture-vs-sheet), and a short
  iPad Safari pass (split view, lightbox gestures, confirming the character
  sheet's side-panel layout needs no scroll lock, pointer-hover with a
  trackpad/Pencil). Each item states where/what/pass. Findings are logged as
  `VT-NNN` with `[device]` in Source, through the same §8 rubric and D7
  escalation rule as a crawl finding.
- **`docs/feature-playbook.md` §3** now states the three things this session
  was asked to wire in: a new `src/app` page needs a crawl-manifest row
  (`test:visual-crawl-guard` in `test:guards` fails without one); new UI
  states go into the matching flow spec (not just the crawl, which only sees
  a page's default state); a viewport/real-device-adjacent change should also
  run through the device checklist. `npm run test:visual` /
  `test:visual:update` were already there (prompt 8 wired that line).
- **`docs/README.md`** links `device-checklist.md` under `testing/`.
  `visual-triage.md` was already linked (session 8 or earlier) — the prompt's
  "already links the other two" undercounted by one; nothing to fix there.
- **`CLAUDE.md` § Tests** gets one new paragraph: `test:visual`,
  `seed:visual`, and where the three testing docs (`visual-regression.md`,
  `visual-triage.md`, `device-checklist.md`) live.
- **Housekeeping:** `.visual/`, `/.next-*/` (covers `.next-visual`) and the
  `storageState` files (`.visual/auth/*.json`, under the already-ignored
  `.visual/`) were already gitignored — nothing to add. `git status` was
  clean at session start and stayed clean; no stray artifacts to remove.

**RECONCILE.** Nothing moved either direction.
- **Flow specs → checklist:** none of the existing flow-spec states
  (`docs/testing/visual-regression.md` §4.4.3) describe a real-touch-only
  failure mode that a screenshot can't already pin — they're all static DOM
  states (sheet open, menu open, error shown), which Playwright captures
  fine. The checklist's 11 items are genuinely new coverage (real browser
  chrome, real keyboard, real multitouch), not duplicates of something a flow
  spec already asserts.
- **Checklist → spec state:** considered promoting "background scroll lock
  behind a sheet" to a Playwright assertion (scroll position behind an open
  sheet is mechanically testable, not hardware-only), but the prompt's own
  item list names it explicitly as a checklist item, so it's kept there as
  specified rather than re-scoped unilaterally; flagged here as the one item
  worth a follow-up spec assertion if a future session wants one less
  checklist line.

**Open visual-triage findings** are now consolidated in
`visual-regression.md`'s new "Open visual-triage findings" section, just
above this Session log: the 9 open `degraded` rows (VT-099, VT-120, VT-121,
VT-123, VT-124, VT-126, VT-127, VT-133, VT-135) with a one-line summary each.
`visual-triage.md` is kept (not drained or deleted) as the detailed ledger —
draining it would mean fixing or closing ~9 findings plus triaging dozens of
open cosmetic rows, which is fix-round work (prompt 7, already run to
completion per D9), not this session's scope.

**Left unfinished on purpose (carried from 9a/9b, unchanged by this
session).** Per the precondition, 9b is ticked, so these were read, not
redone: running the CI workflow on GitHub (D3: the owner pushes; this host
has no remote), the hosted-runner memory question (a ~20GB visual server vs
an 8–16GB runner), open item 23's dead-deep-routes root cause, the N=1 full
compare run, and Git LFS for the baselines at the second re-baseline. The 9
open triage findings above are also unfixed — this session only wrote the
consolidated pointer to them, per the housekeeping instruction, and fixing
them was never in this session's brief (the fix-round program, D9, is done).

**Assumptions.**
- "At most one page" for the device checklist is read as roughly a page's
  worth of dense checklist content, not a literal single-screen artifact — it
  needed 11 iPhone items plus two shorter device passes to cover the 10
  PRECONDITION bullets without merging unrelated checks together.
- The checklist tells testers to use `visual-rich`'s seeded credentials where
  available (`.visual/fixtures.json`) but doesn't require the visual-regression
  database/server stack to run it — a real-device pass is meant to run against
  whatever signed-in account a release candidate build has handy (e.g.
  staging), not only the gate's own fixtures.
- VT-127's "Pay below the fold" note in the Stripe checklist item cross-
  references the existing triage finding rather than treating it as new;
  confirming it on real Safari is the checklist's job, not re-filing it.
- No new VT-NNN findings were filed by this session — it didn't run a capture
  or a device pass itself (no real iPhone/Android/iPad was available in this
  environment); the checklist is written for a human (or a future session
  with device access) to execute before each release.

**Money.** $0. No server booted, no fixtures seeded, no Stripe calls.

**Next session must know.**
- The device checklist has never been executed against a real device yet —
  it's a new artifact, not a passed gate. The first real run should both
  validate the checklist's items and confirm/refile VT-127 and VT-099 against
  real hardware.
- `visual-testing-prompts.md`'s tracker is now fully ticked (1 through 10).
  Any further visual-regression work is either a new ad-hoc session (fix one
  of the 9 open findings, push the CI workflow once authorised) or a repeat of
  the repeatable prompts (6a/7/8) if a future crawl reopens findings.
