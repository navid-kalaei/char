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
all 70 pages with their params. The crawler consumes that table; it is not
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

Prefix usage across `src/**/*.tsx` (occurrences / distinct files):

| prefix | min-width | occurrences | files |
| --- | --- | --- | --- |
| `sm:` | 640px | 364 | 90 |
| `md:` | 768px | 15 | 8 |
| `lg:` | 1024px | 231 | 52 |
| `xl:` | 1280px | 8 | 6 |
| `2xl:` | 1536px | 5 | 3 |

Plus the *downward* variants, which are their own cliffs: **`max-lg:` 60
occurrences**, **`max-sm:` 13 occurrences** (in `(public)/{c,p,s}/…/page.tsx`,
`components/ui/modal.tsx`, `components/images/{image-settings,image-library}.tsx`,
`components/community/character-hero-ctas.tsx`).

Raw media queries in `globals.css` outside the Tailwind scale: `@media (min-width:
768px)` in `@utility hero-portrait-fade` (line 298, flips the Discover hero's mask
from vertical to horizontal), the `1400px` container cap above, and
`@media (prefers-reduced-motion: reduce)` in `@utility animate-aura` (line 218).

**Read:** the real layout work happens at **`sm` and `lg`** (364 + 231
occurrences, 90 + 52 files). `md`, `xl` and `2xl` are long-tail touch-ups.

### The four viewports

| name | size | breakpoint bucket | why |
| --- | --- | --- | --- |
| `phone-sm` | **360×800** | below `sm` (<640) | The narrowest realistic Android. Base layer only; all 13 `max-sm:` and 60 `max-lg:` overrides active. This is where fixed-width content clips — the `@utility container` comment at `globals.css:16` records that 2rem gutters "ate 64px of a 360px screen", i.e. this exact width already caused one bug. |
| `phone` | **430×932** | below `sm` (<640) | iPhone Pro Max class. Same bucket as `phone-sm` on purpose: it does not test a *different* CSS branch, it tests the same branch at a different aspect ratio, which is what catches `dvh` chrome + safe-area problems the narrow one hides. |
| `tablet` | **744×1133** | `sm` + `md` active, `lg` not | The single highest-risk untested band: the 90-file `sm:` layer is on, the 8-file `md:` layer is on, and the 60 `max-lg:` mobile-shape overrides are **still** on. Also lands above `hero-portrait-fade`'s raw 768px flip. |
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
   `window.matchMedia("(pointer: coarse)")` behind `useSyncExternalStore`. It has
   **13 call sites** — `chats/[id]/{chat-panel,chat-image-mode,message-row}.tsx`,
   `components/memory-drawer.tsx`, `components/studio/{studio-composer,studio-room}.tsx`,
   `components/discover/discover-browser.tsx`,
   `components/community/{reaction-bar,share-sheet}.tsx` — and it changes what
   renders (tap-to-reveal action rows vs. hover affordances).
2. **`dvh` units** in `app/layout.tsx:74` (`min-h-dvh`), `chats/chat-room.tsx:277`
   (`h-dvh`), `components/app-nav.tsx:888` (rail is `h-dvh`, with the comment
   that `min-h-screen` "exceeds 100dvh under a mobile dynamic URL bar"), plus
   `max-h-[85dvh]` sheets and `max-h-[50dvh]` dropdowns.

Therefore `phone-sm` and `phone` use a **full Playwright device descriptor**
(`devices['Pixel 7']` / `devices['iPhone 15 Pro Max']`-shaped: `hasTouch: true`,
`isMobile: true`, `deviceScaleFactor`, and the mobile UA), overriding only
`viewport` to the sizes above. `tablet` also sets `hasTouch: true`,
`isMobile: false` (a tablet has a coarse pointer but not a phone UA).
`desktop` is a plain desktop context.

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
| **Admin** (`/admin/…`, 20 pages) | — | — | — | ✅ |

Notes that follow from the table:

- **Public pages get two passes — guest and rich — because they render two
  different shells.** Since 2026-08-26 `PublicShell` just mounts `AppShell`,
  which renders the **guest** sidebar logged-out and the **full** sidebar
  signed-in. Same page, different chrome; capturing only one half misses half
  the regressions. (`architecture/app-shell-and-navigation.md`.)
- Auth/entry pages are guest-only by definition — a signed-in visit redirects.
  `/two-factor` and `/onboarding` need a mid-flow session, so they are pinned
  **flow specs** (prompt 6), not crawl targets.
- `/start/<short>` and `/studio/<short>` are redirect-only pages (§2 marks them
  so). Crawl the destination, not the redirect.
- **`/inbox` mutates on visit** — `(app)/inbox/page.tsx:69` calls
  `markAllRead(userId)` inside its own render. It must be crawled **last** in the
  rich pass, or every page captured after it shows a zeroed bell badge. See §5.
- Admin pages are admin-only; there is no "admin sees the user app differently"
  case worth doubling the matrix for. The admin account also crawls nothing else.
- The `empty` pass covers only the four signed-in groups. There is no such thing
  as an empty public page for a user with no content.

**Matrix size:** ~70 pages × 4 viewports, with public pages doubled and admin
single-state — roughly 450 captures. That is the Phase-1 crawl.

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
capturing 450 pages × 4 themes to re-prove the same token swap is waste.

---

## 4. Determinism recipe

A visual baseline is only as good as the run that produced it. Everything below
is required for a comparable run.

### 4.1 The server

**Never the running dev server.** Per CLAUDE.md's dev-server etiquette, the
suite boots its own, copying the pattern in `scripts/e2e-smoke.mjs:118-142`:

```js
spawn("npx", ["next", "dev", "-p", String(PORT)], {
  env: {
    ...process.env,
    NEXT_DIST_DIR: ".next-visual",   // isolated build dir; /.next-*/ is gitignored
    PORT: String(PORT),
    TURNSTILE_SECRET_KEY: "",        // captcha off for headless sign-in
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
    AUTH_DISABLE_RATELIMIT: "1",     // 5 sign-ups/hour/IP would trip the crawl
    …the flags below
  },
  detached: true, stdio: ["ignore", "pipe", "pipe"],
});
```

Port **3198** (`e2e-smoke` owns 3199), overridable via `VISUAL_PORT`.
`NEXT_DIST_DIR=.next-visual` is already covered by the `/.next-*/` glob in
`.gitignore`. Boot-wait: poll `/api/auth/get-session` until `status < 500`,
exactly as `waitForServer()` does.

`CHAR_BASE=<url>` skips the boot and runs against an existing server — inherited
from `e2e-smoke.mjs`, useful for iterating, **never** for writing baselines.

### 4.2 Fakes and flags

| flag | value | what it pins |
| --- | --- | --- |
| `CHAR_FAKE_INFERENCE` | `1` | `src/lib/billing/fake-inference.ts` — fakes **only** the provider HTTP response. Its `DEFAULTS.reply` is a fixed string ("*(fake-inference reply)* This is a synthetic response…"), so chat transcripts are byte-identical run to run. Billing, ledger and token math stay real. |
| `CHAR_FAKE_IMAGE` | `1` | `src/lib/images/render.ts:80`. **The seam already exists — no `page.route()` interception is needed.** It returns a 1×1 PNG with unique trailing bytes per call (`fakeRender`, line 98): the *hash* differs so R2 keys don't alias, but the *rendered pixels* are identical, so a generated image is visually deterministic. |
| `CHAR_FAKE_EXTRACTION` | unset | Leave real-shaped; the memory panel's contents come from seed data, not from a live extraction. |
| `DISCORD_GUILD_ID` | **unset** | `getDiscordOnlineCount()` (`lib/discord/discord-widget.ts:23`) does a **live fetch to discord.com on every page render** and its count appears in the footer (`app-footer.tsx:244`) and the sidebar (`app-nav.tsx:1152`) of *every* page. Unset → returns `null` → both render nothing. This is a config fix, not a mask. |
| `STRIPE_SECRET_KEY` / `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | **test-mode keys** (`sk_test_…` / `pk_test_…`) | `/settings/billing` mounts the real Payment Element. Test mode only; per CLAUDE.md, never post a raw card number — the flow specs use named test tokens. |
| `SENTRY_DSN` or `CHAR_ALLOW_NO_OBSERVABILITY` | one of the two | `src/lib/observability-gate.ts` **refuses to boot** without a reachable DSN. The visual server sets `CHAR_ALLOW_NO_OBSERVABILITY=1` unless `.env.local` already carries a working DSN. |

All three `CHAR_FAKE_*` flags are triple-contained (`NODE_ENV !== "production"`
+ default-off + `scripts/check-env.mjs` errors if they appear in a prod env
file), so setting them here cannot leak.

### 4.3 Fixture accounts

**Shipped.** `scripts/seed-visual-fixtures.ts` — `npm run seed:visual`, and
`npm run seed:visual -- --reset` to rebuild the content from scratch.

```
npm run seed:visual              # create what's missing; a re-run is a no-op
npm run seed:visual -- --reset   # wipe the fixtures' content and rebuild it
```

It boots its OWN `next dev` (port 3186, `NEXT_DIST_DIR=.next-visualseed`) — never
the running dev server — and writes **`.visual/fixtures.json`**, the manifest the
crawler reads. `CHAR_BASE=<url>` reuses an existing server instead;
`VISUAL_FIXTURE_PASSWORD` overrides the default dev password;
`VISUAL_SEED_EPOCH=YYYY-MM-DD` pins the anchor (below).

The three accounts, and what each is for:

| account | email / handle | what it holds |
| --- | --- | --- |
| `visual-rich` | `visual-rich@local.dev` / `@visualrich` | 6 characters (one maximum-length name + wall-of-text description, one minimal, two ordinary, two from the creator), 3 chats (long messages, one-liners, and an opener-only thread), 3 personas, a lorebook with 2 entries, 32 generated images, a wallet with a balance and 7 ledger rows across two spend categories. **Studio:** 2 sessions, 4 turns, 7 images on the canvas, an active-session pointer. **Creator (`/ideas`):** 1 idea, 4 dealt suggestions, 2 cast members — one `ready`, one abandoned `draft`. **Published:** 1 character (also the spotlight), 1 persona, 1 story, 26 gallery images. |
| `visual-empty` | `visual-empty@local.dev` / `@visualempty` | Onboarded, handle claimed, a `wallet` row at **$0** — and nothing else. Every empty state has a subject. |
| `visual-admin` | `visual-admin@local.dev` / `@visualadmin` | `role = admin` **and** TOTP-enrolled. Also the second actor: its reactions and comments are what put unread rows in `visual-rich`'s inbox, and the report it and `visual-empty` filed is what populates `/admin/moderation`. |

Password: `VisualFixture!2026` (the manifest carries it, so the crawl reads it
from there rather than hard-coding it).

**Manifest shape** (`.visual/fixtures.json`, gitignored):

```jsonc
{
  "anchor":      { "iso": "…", "epochMs": 0, "daysAgoAtSeed": 10 },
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

- **≥8-day-old rows.** Everything is stamped at `ANCHOR` — UTC midnight, 10 days
  back. `formatRelativeTime` falls through to a fixed `toLocaleDateString` past 7
  days, so the fixtures render an absolute date with zero masking. The app's own
  stores stamp `Date.now()`, so `backdate()` is one sweep at the end that
  rewrites them — including rows written as a side effect of a publish, which is
  exactly why it is a sweep and not a parameter. **Verified:** the newest
  timestamp across every fixture-owned table is the anchor, to the millisecond,
  and no page renders a relative string (checked across 29 rendered pages).
- **One-member spotlight pool.** `(discover)/page.tsx` prefers the FEATURED pool
  over the whole catalog, so the seed sets `featured_at` on exactly one live SFW
  published character and **clears it on every other catalog row** (it reports how
  many — that clear is a fixture invariant, not a tidy-up: a second featured
  character puts the daily rotation back). `floor(now / MS_PER_DAY) % 1` is 0
  forever. **Verified:** one row platform-wide has `featured_at`.
- **Past `lastActiveAt`.** Seeded at the anchor — but see §5, this one does not
  survive the crawl and needed a mask after all.
- **Re-run convergence.** The second run leaves the database byte-identical
  (verified by dumping every fixture-owned table before and after) and rewrites
  an identical manifest. It also *undoes what a crawl did*: `backdate()` clears
  `notification.read_at` (`/inbox` calls `markAllRead()` inside its own render)
  and resets `creator_idea.last_opened_at` (a `GET /api/ideas/<ref>` touches it)
  and `user.lastActiveAt`. Re-seed after a crawl and the fixtures are back where
  the baseline found them.

**Sign-in from the crawl** reuses the cookie-jar + `signIn()` helpers from
`e2e-smoke.mjs:57-95`; storage state is saved once per account and reused by
every Playwright context (`storageState`), so the crawl does not re-authenticate
450 times.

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
   database, not just the fixtures. On a developer's box they are dominated by
   pre-existing dev accounts, and those drift. The fixtures guarantee those pages
   render *populated*; a fully stable admin baseline wants a dedicated database,
   which is a Phase-3/CI concern (session 7), not a seeding one.
2. Re-seeding on a LATER day moves the anchor, so the absolute dates the pages
   render move with it. A reseed and a baseline refresh go together. Pin
   `VISUAL_SEED_EPOCH` to reproduce an exact past seed.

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
  Practically: wait for an interactive element that only exists post-hydration
  on the page being captured, then `document.fonts.ready`.
- `fullPage: true` for page-level captures. These are layout regressions; the
  fold is not the interesting part.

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
| **Relative timestamps** — `formatRelativeTime` (`src/lib/relative-time.ts:13`) calls `Date.now()` directly, from **22 call sites** (`inbox`, `chats/(index)`, `chats/[id]/{message-row,history-dropdown}`, `characters/(index)/continue-strip`, `images/[ref]`, `(public)/{i,c}/…`, `components/{nav-images,studio/studio-home,studio/session-pill,community/comments}`, and 8 admin surfaces). There is **no shared component** to hook. | **Seed everything ≥8 days old.** Past 7 days the function falls through to `new Date(ts).toLocaleDateString(…, {month:"short", day:"numeric"})` — an absolute date that never changes. Zero masks, zero new code. (Playwright's `page.clock` does **not** help: most of these are *server*-rendered.) |
| **Discover spotlight** rotates daily (`(discover)/page.tsx:314`). | Seed a one-member spotlight pool — §4.3. |
| **Discord "N online"** in footer + sidebar, live network fetch. | Leave `DISCORD_GUILD_ID` unset — §4.2. |
| **Online dots** in `/admin/users` (`page.tsx:203`, `ONLINE_WINDOW_MS`). | ~~Seed `lastActiveAt` in the far past~~ — **seeding is not enough, see the masked table below.** The seed still sets it to the anchor, which is the correct starting state; the crawl then overwrites it. |
| **Generated images** under `CHAR_FAKE_IMAGE`. | Visually identical every call (§4.2). Not masked — masking them would blind the program to broken image layout, which is exactly what it exists to catch. |
| **Avatars** (`/api/avatars/<cardId>`, `/api/public-avatars/…`). | Byte-stable blobs read from Postgres. Seeded once → identical forever. Not masked. |

### Actually masked

One shared marker rather than a growing selector list: add
**`data-visual="volatile"`** to the elements below and mask the single selector
`[data-visual="volatile"]`. (A `data-*` attribute, not a class — it can't be
swept up by a Tailwind refactor, and it mirrors the existing `ph-no-capture`
convention for "this element is special to a tool".)

| what | where | why it can't be seeded away |
| --- | --- | --- |
| Unread notification badge | `components/app-nav.tsx:295` (sidebar bell) and `:992` (mobile chrome) | `/inbox` calls `markAllRead()` in its own render (`(app)/inbox/page.tsx:69`), so the badge's value depends on **crawl order**. Crawling `/inbox` last (§2) fixes the ordering; the mask covers a re-run against an already-read inbox. |
| "Member for N days" | `(app)/admin/users/[userId]/user-activity.tsx:77` — `Math.floor((nowMs() - createdAt) / MS_PER_DAY)` | Increments every calendar day against a fixed seed. Unfixable without a clock seam that doesn't exist. |
| Range-relative analytics bodies | `(app)/admin/analytics/**` — `page.tsx:719` builds `{ from: new Date(nowMs() - days * MS_PER_DAY) }` | A `7d`/`30d`/`90d` window slides over fixed data, so the numbers and SVG chart geometry change daily. Mask the **chart/table body**, never the page chrome — the cards, tabs, axes and legends are exactly what must stay diffable. |
| The **online dot + "last active"** cell, in `/admin/users` (`admin-users-table.tsx:332`, `:427`) and `/admin/users/[userId]` (`page.tsx:202`, `:228`) | `touchUser()` (`lib/auth/presence.ts:26`) is called from the session resolver on **every authenticated request** and writes `lastActiveAt = now()`, throttled to one write per user per minute. | **Seeding provably cannot fix it — measured, not argued.** The seed sets `lastActiveAt` to the anchor; after one signed-in crawl pass the fixture rows read `now()` again (confirmed by querying the column before and after a pass: `2026-08-16T00:00:00Z` → `2026-08-26T22:19:18Z`). The dot then flips green and the cell renders "Just now"/"3m ago", which drifts within a single crawl. There is no seam to disable presence, and the admin viewing the page is online *by definition* — it just made the request. Mask the dot and the cell; the rest of the row (name, email, ref, role, counts) stays diffable. |

That is the whole list. If a fifth entry is proposed later, the bar is what the
fourth one had to clear: **prove** seeding can't fix it — with a query or a
render, not an argument.

---

## 6. Baseline environment

**Baselines are generated and compared only inside a pinned Linux Playwright
container.** Screenshot baselines encode font rasterization, and macOS and Linux
do not rasterize the same glyphs — with no `next/font` in this repo (§4.4) the
app inherits the *host's* default font stack, which makes the host OS the single
largest source of pixel drift. A macOS-generated baseline would fail on every CI
run and vice versa.

The rules:

1. The image is **`mcr.microsoft.com/playwright:v<X.Y.Z>-<distro>`**, pinned to
   an exact tag. The tag's version **must equal** the `@playwright/test` version
   in `package.json`, which is itself pinned exact (no caret) — a browser-binary
   mismatch between the runner and the library is a silent rendering difference.
   Session 3 installs Playwright and fills in both literals here.
2. Locally the container runs under **Colima** (the repo's container runtime —
   `colima start`, 8 GB RAM floor). CI runs the same image tag.
3. A **macOS host may execute** the suite — for iterating on a spec, for a quick
   look — but **never writes baselines**. `test:visual:update` refuses to run
   outside the container (guard on a marker the image provides, e.g. the
   `PLAYWRIGHT_BROWSERS_PATH` the image sets, or an explicit
   `VISUAL_IN_CONTAINER=1` set only by the container entrypoint). A silent
   macOS-written baseline is the failure mode this rule exists to prevent.
4. `--ipc=host` on the container run (Chromium OOMs in the default 64 MB
   `/dev/shm`), and the app server is reachable from the container.

Locale and timezone are pinned in the Playwright config (`locale: 'en-US'`,
`timezoneId: 'UTC'`) — `formatRelativeTime`'s fallback calls
`toLocaleDateString(undefined, …)` with the **runtime's** locale, so an
unpinned locale would reformat every seeded date.

---

## 7. Storage & layout

```
tests/visual/
  *.spec.ts                       specs (crawl + pinned flows)
  visual.config.ts                Playwright project config: the 4 viewports of §1
  __screenshots__/                baselines — COMMITTED to git
    <spec>/<test>-<viewport>-linux.png
.visual/                          run artifacts — GITIGNORED (line already in place)
  fixtures.json                   the seed's manifest — URLs, refs, TOTP secret (§4.3)
  crawl/                          Phase-1 raw crawl output
  report/                         contact sheets + the HTML report
  diffs/                          actual/expected/diff triplets from failures
```

- **Baselines are committed to git as plain PNGs.** Revisit Git LFS only if the
  repo measurably bloats — ~450 dark-theme PNGs compress well, and LFS adds a
  checkout dependency for every contributor and every CI job to solve a problem
  we do not yet have. Record the repo size before and after the first baseline
  commit so the "measurably" in that sentence has a number behind it.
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
| `test:visual:crawl` | Phase 1 — boot the server, crawl §2's matrix at §1's viewports, write raw PNGs to `.visual/crawl/`. No assertions; this is the "look at everything once" pass. |
| `visual:report` | Build contact sheets + an HTML index from `.visual/crawl/` into `.visual/report/` for human triage (§8). |
| `test:visual` | Phase 3 — the assertion suite: `toHaveScreenshot()` against `tests/visual/__screenshots__/`. This is what CI runs. |
| `test:visual:update` | Rewrite baselines (`--update-snapshots`). Container-only, per §6 rule 3. |

`test:visual` is **not** added to `test:guards` — the guards are the fast static
checks that run on every Stop hook, and a 450-capture browser suite is neither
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
of 450 screenshots will surface hundreds of cosmetic deltas. Triage is what turns
that into a fix list someone can actually finish.

---

## Open items for the next sessions

Each is written into the prompt that owns it in
[`visual-testing-prompts.md`](visual-testing-prompts.md), so nothing here
depends on someone remembering this list.

| # | item | owner | closes |
| --- | --- | --- | --- |
| 1 | ~~Seed satisfies §4.3~~ — **done** (`npm run seed:visual`). ≥8-day-old timestamps ✓, one-member spotlight pool ✓, `test:db-residue` green with the fixtures present ✓. `lastActiveAt` needed a mask instead — §5's fourth entry. | prompt 2, "DETERMINISM" | §4.3 |
| 2 | Pin `@playwright/test` exact (no caret) and fill in both literals in §6 rule 1 | prompt 3, step 1 | §6 |
| 3 | Add `data-visual="volatile"` to §5's **four** masked elements (the fourth — the online dot + last-active cell — landed with the seed script) | prompt 3, step 5 | §5 |
| 4 | Wire `tests/**/*.ts` into typecheck + lint. (The `.gitignore` line for `.visual/` is already in — the seed writes its manifest there.) | prompt 3, step 9 | §7 |
| 5 | Record the repo size before/after the first baseline commit, here in §7 | prompt 7, step 3 | §7 |

Cross-cutting reminders that live in the prompts rather than here: the capture
must wait for **hydration** (§1) and pass `animations: 'disabled'` explicitly
(§4.4); `/inbox` is crawled **last** (§2); `CHAR_ALLOW_NO_OBSERVABILITY=1` is
needed for the boot (§4.2); the container runs with `--ipc=host` (§6).
