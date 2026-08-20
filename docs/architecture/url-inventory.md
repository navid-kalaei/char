# URL inventory — every route, path param, and query param

*Compiled 2026-08-19 as the ground-truth audit for the URL/REST redesign
(triggered by the `?img=` lightbox discussion). Every page, API route, byte
route, emitted query param, outbound URL, and hash fragment on the platform —
each page named by what it's FOR (with example URLs and any conditional
rendering/redirect behavior per param value), tied to its source file/route
group, and each API route mapped to the page(s) that call it —
plus the inconsistencies found while sweeping (§9). Nothing here is proposal —
this is what exists today.*

---

## 1. Id formats (legend used throughout)

| token | format | source |
|---|---|---|
| **short** | 12 chars, lowercase a–z minus `l`/`o` + digits 2–9 (`isPublicId`) | `src/lib/short-id.ts` — PK of `published_*` tables AND the `short_id` URL alias on private tables |
| **uuid** | raw internal `randomUUID()` PK | never in page URLs (retired 2026-08-03); still the norm in API URLs |
| **sha256** | 64-hex content hash (`isImageHash`) | `src/lib/images/urls.ts` — generated-image bytes |
| **card** | 32-char sha256 *prefix* | `character-store.ts` — content-addressed card id |
| **handle** | `[a-z0-9_]`, set-once | community identity |
| **slug** | decorative, NFKD → `[a-z0-9-]` ≤60 (`slugify`) | never stored/resolved; wrong slug 308s to canonical |
| **tagKey** | lowercase alphanumerics only (`tagKey()`) | tags have no table; the key IS the id |

---

## 2. Public pages (logged-out reachable per `src/proxy.ts` allowlist)

Format per entry: **URL — page name.** What it's for · example · params ·
conditional behavior. Source = the page file under `src/app/`, `/page.tsx`
implied. Everything in the `(public)` group inherits the 18+/onboarding gates +
`PublicShell` from its layout, and **every entry here is dual-state**: signed-in
visitors get the `AppNav` shell, logged-out visitors get `PublicHeader` + the
per-visit `ConsentGate` 18+ modal — noted once here, true for all of them.
`/start` and the two static pages are bare top-level routes that self-gate.

- **`/` — Discover.** The landing page and main browse surface: one ranked grid
  of published characters with filter chips, a spotlight cell, and (signed-in) a
  "Jump back in" row. Query: `tag` = tagKey (activates a tag chip) · `q` = free
  text (seeds the search box); the client mirrors both into `history` so
  back/forward restores filters. Source `(public)/(discover)`.
- **`/c/[id]/[[...slug]]` — Character page.** THE public share anchor for a
  published character: art hero + "Start chat" CTA, published-stories shelf,
  highlights, image gallery, comments, reactions, remix. e.g.
  `/c/qz2hpy2vitti/joaquin-reyes-saldana`. `[id]` = short; slug decorative —
  wrong/absent slug 308s to canonical **carrying `t,c,h,img` through**. Query:
  `t` = `top|viewed|new` (stories sort) · `c` = `top|new` (comments sort) · `h`
  = `reacted|viewed` (highlights sort). **Conditional:** `?img=<short>`
  re-renders the page as the image **lightbox view** (own canonical + OG card,
  prev/next; an id not belonging to this character → 404); owner sees an Edit
  action; removed character → tombstone stub (noindex); archived → 404.
- **`/p/[id]/[[...slug]]` — Published-persona page.** A shared persona: current
  card, version timeline, "Use persona" CTA, chats-using-it shelf. e.g.
  `/p/mk7vw3ka2msd/luna` *(illustrative id)*. Query: `t` = chat-shelf sort.
  **Conditional:** `?v=<seq>` (1–6 digits) renders that historical published
  version — greater than current or garbage → 404; the slug 308 re-appends
  `?v=`; removed → tombstone stub.
- **`/s/[id]/[[...slug]]` — Story page.** A published (frozen-at-publication)
  chat, readable end to end, with comments (`c` = `top|new`) and a fork CTA.
  Removed → tombstone stub.
- **`/t/[tag]` — Tag browse.** Everything carrying one tag. e.g. `/t/scifi`.
  `[tag]` = normalized tagKey; any other spelling 308s to the normalized URL —
  **and that redirect drops `?show=`** (§9.5). Query: `show` =
  `all|characters|images` (segment picker).
- **`/u/[handle]` — Public profile.** A user's public identity: avatar, bio,
  tabs of their published characters/stories/personas. e.g. `/u/navid`.
  **Conditional:** viewing your own profile adds inline edit controls
  (name/bio/avatar).
- **`/gallery` — Global image gallery.** Feed of every published image,
  masonry, `sort` = `top|new` as chip links. **Conditional:** `CHAR_GALLERY`
  flag off → plain 404 (deliberately indistinguishable from a route that
  doesn't exist).
- **`/start/[id]` — Clone-then-go entry.** Pure redirect, renders nothing:
  clones the published character `[id]` (catalog short) into the visitor's
  private library, then lands in chat (default) or the image studio. e.g.
  `/start/qz2hpy2vitti?to=images`. Query: `v` = published version seq (start
  from that version — also skips the "already owned" fast path) · `to` =
  `images` (anything else = chat). **Conditional chain:** logged-out →
  `/login?next=<this URL>`; stored minor → `/eighteen-plus`; un-onboarded →
  `/onboarding?next=<this URL>`; unknown/unpublished id → 404. Source
  `start/[id]` (top-level, self-gating — it's proxy-public).
- **`/terms` — Terms of Service.** Deliberately consent-modal-exempt so it's
  readable before accepting. **`/eighteen-plus` — 18+ lockout exit page** for
  accounts with an under-18 birthdate: renders no user data, offers the
  admin-configured safe external exit. Both top-level, no query.

## 3. Auth / entry pages

All bare top-level directories under `src/app/` (URL = path: `login/page.tsx`,
…) — outside every route group, which is exactly why they appear in
`proxy.ts`'s `PUBLIC_PATHS` and self-carry any gating.

- **`/login` / `/signup` — Sign in / create account.** Email+password and
  Discord OAuth. Query: `next` = post-auth destination (root-relative only, via
  `safeNextPath`, falls back `/`) — the login↔signup toggle preserves it.
  **Conditional:** `error=discord` renders the Discord-OAuth-failure banner.
- **`/two-factor` — Second-factor challenge.** Reached mid-login AFTER the
  password step, BEFORE a full session exists (only the short-lived two-factor
  cookie is set — that's why it's proxy-public). Query: `next` (sanitized) =
  where to land after the challenge.
- **`/onboarding` — First-run onboarding.** Handle claim + demographics
  (birthdate/gender). Query: `next` (sanitized) = destination once complete.
  **Conditional redirect matrix:** nothing left to collect → `redirect(next)`;
  admin still needing 2FA → `/settings/account?enroll=2fa`; stored minor →
  `/eighteen-plus`; no session → `/login`.
- **`/forgot-password` — Request a reset email.** No query.
- **`/reset-password` — Complete a password reset** (the email link's landing
  page). Query: `token` = reset token — **absent → "invalid link" state**;
  `error` = any non-empty value → link marked invalid/expired.

## 4. Chat & Studio pages (all refs are **short** ids)

Both live OUTSIDE the `(app)` group with their own layouts: `/chat/**` at
`src/app/chat/…` under `chat/layout.tsx` (forced rail shell, gates re-enforced
there — the third `AppNav` mount), `/studio/**` at `src/app/studio/…` under
`studio/layout.tsx`. URL = path within those directories.

- **`/chat/[id]` — Chat room, latest thread.** The main product surface: talk
  to character `[id]` (lineage short) — portrait/art panel + transcript, model
  picker, memory drawer, gallery panel, publish flow. e.g.
  `/chat/ab3kx9mte2qf` *(illustrative id)*. No query. **Conditional:** a
  character still being built ("unborn") redirects to its creator cast-member
  page.
- **`/chat/[id]/[chatId]` — Chat room, specific thread** (`[chatId]` = chat
  short). Same surface pinned to one conversation; same unborn redirect.
- **`/studio` — Studio home.** Landing for the chat-driven image studio:
  pick/browse a character to generate with. No query. **Conditional:** a
  returning user with a last-studio pointer is redirected straight into that
  session's room.
- **`/studio/[characterRef]` — Resume-or-create redirect.** Renders nothing:
  finds or creates a studio session for the character and redirects to its
  room. Query: `prompt` = free text, forwarded verbatim onto the room URL
  (else dropped). Malformed ref → 404.
- **`/studio/[characterRef]/[sessionRef]` — Image-studio room.** The
  generation canvas + chat thread + top-up sheet for one session. **Conditional
  (client):** `?prompt=` seeds the composer once, then is stripped via
  `router.replace` so it can't re-fire from history; `?topup=success` (Stripe
  return) triggers a 5× balance/thread/library re-poll, then strips itself;
  unknown/malformed `sessionRef` → redirect back to `/studio/[characterRef]`.

## 5. Signed-in app pages

Every page here lives at `src/app/(app)<URL>/page.tsx` — the `(app)` route
group's layout carries the auth + 18+/onboarding gates and the `AppNav` shell.
All path refs are **short** ids unless noted.

**Your content:**

- **`/library` — Character library.** Home of your private characters (grid,
  actions: chat, edit, publish, archive). Query: `sort` = `az|newest|chatted`.
- **`/chats` — All conversations**, across every character. No query.
- **`/characters/archived` — Archived characters** (restore/delete). No query.
- **`/images` — My images.** Full-page library of your generated images. No
  query.
- **`/favorites` — Saved content.** Query: `tab` = `character|chat|image`.
- **`/inbox` — Notifications.** **Conditional side effect: visiting marks the
  inbox read.** No query.

**Creating characters:**

- **`/characters/new` — Creator entry ("Spark").** Type the one-sentence idea
  that seeds a creator project. Query: `from` = idea short — re-opens an
  existing idea's sentence for editing.
- **`/characters/new/blank` — Manual creator.** The blank-card form flow
  (fields + avatar-generation modal), bypassing the AI pipeline. No query.
- **`/characters/ideas` — Ideas index** (your creator projects). No query.
- **`/characters/ideas/[ideaRef]` — Idea workspace.** Suggestions, the deal
  step, cast creation for one idea. Unknown/foreign ref → 404. No query.
- **`…/cast` — Cast list** for the idea. **`…/cast/[memberRef]` — Build/Ready
  screen**: the build sheet (sections, portraits, rerolls) where a cast member
  becomes a real character at "birth". No query.
- **`/characters/[id]/edit` — Character editor** (the whole card). e.g.
  `/characters/ab3kx9mte2qf/edit`. **Conditional:** `copied=1` shows the
  "fresh private copy" banner (arrival from remix/clone).
- **`/characters/[id]/lore` — Character↔lorebook binding editor.** No query.

**Personas & lorebooks & import:**

- **`/personas` — Persona list** (activate, publish, delete); **`/personas/new`
  — create**; **`/personas/[id]` — editor**. No query.
- **`/lorebooks` — Lorebook list**; **`/lorebooks/new` — create**;
  **`/lorebooks/[id]` — entry editor**. No query.
- **`/import` — Chat import** (SillyTavern-format file or URL → analyze →
  commit). No query.

**Settings:**

- **`/connection` — Provider connection / BYOK.** API keys, provider + model
  picker, saved profiles. **Conditional (client):** this is the OpenRouter
  PKCE OAuth return target — lands with `?code=`, exchanges it, then scrubs
  the query via `history.replaceState`.
- **`/settings` — App defaults** (author's note default, memory model, etc.).
  No query.
- **`/settings/account` — Account & security** (email, password, 2FA, delete).
  **Conditional:** `enroll=2fa` renders the prominent forced-enrollment prompt
  (`ENROLL_2FA_PATH` — where un-enrolled admins get bounced).
- **`/settings/billing` — Wallet & top-ups** (balance, ledger, promo redeem,
  payment methods). **Conditional (client):** `topup=success` (Stripe/
  NOWPayments return) polls balance+ledger 5×; `topup=cancelled` shows "no
  charge was made"; anything else ignored. No `session_id` param exists.
- **`/settings/usage` — Your usage log.** No query (filters are client-side
  via `/api/usage`'s params).

## 6. Admin pages

All at `src/app/(app)/admin<rest-of-URL>/page.tsx` — same `(app)` group, plus
`requireAdmin()` (admin + 2FA) at the top of each page.

- **`/admin` — User table.** Search + operate on every account. Query: `q`
  text · `chats=1` (only users with chats) · `online=1` · `page` int · `size`
  = `10|25|50|100` · `sort` = whitelisted `AdminSortKey` (mapped to fixed SQL,
  never interpolated) · `dir` = `asc`/else-desc.
- **`/admin/analytics` — Analytics dashboard.** Query: `tab` =
  `overview|engagement|characters|models|prompts|images` · `range` =
  `7d|30d|90d|all`.
- **`…/analytics/characters`, `…/analytics/models` — Rankings.** Query:
  `range` · `q` filter · `sort` = `requests|sessions|users|tokens|name` ·
  `dir` · `page`.
- **`…/analytics/characters/[character]`, `…/analytics/models/[model]` —
  Drilldowns** for one character key / model slug (URI-decoded; unknown → 404).
  Query: `range`.
- **`/admin/moderation` — Report queue.** Query: `status` = `open|resolved` ·
  `sort` = `priority|reports` · `type` = 7-kind target union · `reason` =
  5-value union (unset = all).
- **`…/moderation/audit` — Moderation action log.** Query: `action` =
  `dismiss|remove|ban` · `admin` = admin userId (validated against the real
  admin list, else ignored) · `window` = `7d|30d|all`.
- **`…/moderation/item` — One reported target's detail.** **No path params —
  the target is addressed entirely by query** (`kind` + `id`, §9.4).
  **Conditional:** an unknown pair renders a deliberate "not in queue" state
  with HTTP 200, not a 404.
- **`/admin/billing` — Billing ops.** Account ledgers, risk review, payment
  rails, integrity checks. **Conditional (client):** `userId=` preselects that
  account — the deep-link target of the payment-anomaly Discord alerts.
- **`/admin/users/[userId]` — User detail/actions** (better-auth user id).
  **`…/chats` — Chat viewer** into that user's conversations; **conditional
  (client):** `chat=` preselects one (deep link from the Activity tables).
- **`/admin/usage` — Cross-user usage log.** No query in the page (the client
  table drives `/api/admin/usage`'s filters).
- **`/admin/char-models` — Managed model catalog** (edit/health/reload). No
  query.
- **`/admin/prompts` — LLM task list**; **`…/[task]` — prompt editor**
  (versions, rollback, runs) — `[task]` = task enum key, invalid → 404.
- **`/admin/promo` — Promo campaigns**; **`…/[id]` — campaign detail** (codes,
  redemptions) — `[id]` = campaign short. No query.

## 7. API routes

Only **16 of 123** route files read any query string. The platform's two-tier id
scheme: **page URLs carry short ids; API URLs mostly carry the internal uuid**
(the page resolves short → uuid and hands it to the client component). That is
deliberate, but see §9.2–9.3 for where it's inconsistent.

The **used from** column is the page/surface whose components call the route
(traced fetch/`apiSend`/SWR/`<img src>` sites, 2026-08-19; every route has a
caller — no dead routes). "global shell" = mounted via `AppNav`/root layout on
all signed-in pages; "external" = never fetched by app JS.

### billing / usage / promo / tokens
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/billing/balance` | GET | none | `/settings/billing`, studio session, chat rooms, `/images`, creator pages, global shell (nav) |
| `/api/billing/payment-methods` | GET | none | studio top-up sheet |
| `/api/billing/ledger` | GET | `limit` (def 50) · `offset` (def 0) | `/settings/billing` |
| `/api/billing/topup/create`, `/topup/intent` | POST | none (body carries sanitized `returnPath`) | `/settings/billing` (create), studio top-up sheet (both) |
| `/api/billing/webhook/stripe`, `/webhook/nowpayments` | POST | none (signature-verified, proxy-public) | external — payment providers |
| `/api/usage` | GET | `from` `to` dates · `provider` `model` · `character` `chat` ids · `q` · `page` `pageSize` | `/settings/usage` |
| `/api/promo/offers` | GET | none | `/settings/billing`, studio top-up sheet |
| `/api/promo/mine` | GET | none | `/settings/billing` |
| `/api/promo/redeem` | POST | none | `/settings/billing` |
| `/api/tokens`, `/tokens/context` | POST | none | token counters: chat rooms, `/lorebooks/[id]`, `/characters/[id]/edit`, creator fields |

### characters (private library)
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/characters/create` | POST | none | `/characters/new/blank` |
| `/api/characters/[id]` | PUT PATCH DELETE | **lineage uuid**; DELETE: `deleteChats=false` opts out of deleting chats | `/characters/[id]/edit`, `/library` (actions/peek), `/characters/archived`, studio character browse |
| `/api/characters/[id]/history` | GET POST PATCH | lineage uuid | `/characters/[id]/edit` |
| `/api/characters/[id]/lorebooks` | GET PUT POST | lineage uuid | `/characters/[id]/lore` |
| `/api/characters/[id]/rename` | POST | lineage uuid | `/library`, `/characters/archived`, creator cast build-ready |
| `/api/characters/[id]/clone` | POST | **published catalog SHORT id** (odd one out — §9.3) | `/library` peek, studio character picker |
| `/api/chats/[characterId]` | GET POST | lineage uuid (legacy card-id tolerated) | chat rooms (history dropdown), `/characters/[id]/edit` |
| `/api/avatar/[id]` | GET | card (32-hex prefix) | card avatars everywhere private: chat rooms, `/library`, Discover, `/characters/ideas` |
| `/api/public-avatar/[id]` | GET, no auth | card | public pages `/c` `/p` `/s` `/u`, `/favorites`, `/inbox` |
| `/api/public-avatar/persona/[id]/[seq]` | GET, no auth | persona short + 1–6 digit seq | `/p/[id]`, `/s/[id]`, `/u/[handle]` |

### characters/ideas (creator) — all refs short, userId-scoped, no query params
`/api/characters/ideas` (POST GET) · `…/[ideaRef]` (GET) · `…/deal` (POST) ·
`…/cast` (POST) · `…/cast/[memberRef]` (GET) + `/avatar` `/card` `/look`
`/portrait` `/portraits` · `…/sections/[key]/reroll|restore|retry` (POST,
`[key]` = reroll-section enum) · `…/suggestions/[id]/skip` (POST, **suggestion
uuid**).

**Used from:** exclusively the creator surfaces — `/characters/new`,
`/characters/ideas`, `…/[ideaRef]`, `…/cast`, `…/cast/[memberRef]` (via
`creator-states.tsx`, `creator-suggestions.tsx`, `use-build-sheet.ts`).

### chat + chat-sessions
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/chat` | POST | none — everything in the body (no `?stream=` here) | chat rooms `/chat/[id][/[chatId]]` (streaming hooks) |
| `/api/chat-sessions/[chatId]` | GET PATCH DELETE | chat uuid | `/chats`, chat rooms |
| `…/export`, `/lore`, `/memory`, `/memory/extract`, `/memory/scene` | various | chat uuid; no query | chat rooms (menu, panel, memory drawer) |
| `…/memory/[entityId]` (+`/promote`) | PATCH DELETE / POST | chat uuid + entity uuid | chat rooms (memory drawer) |
| `…/memory/backfill` | GET POST | POST: `resume=1` (continue interrupted backfill) | chat rooms (memory drawer) |
| `/api/chats/import/analyze`, `/commit` | POST | none | `/import` |

### community
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/community/handle` | GET POST | GET: `handle` (availability check) | `/onboarding` |
| `/api/community/profile` (+`/avatar`) | POST | none | `/u/[handle]` (own profile editing) |
| `/api/community/characters/[id]/publish` | POST | **lineage uuid** | `/library`, `/characters/archived`, creator cast build-ready |
| `/api/community/chats` | POST | none | chat rooms (publish flow) |
| `/api/community/chats/[id]` (+`/fork`) | PATCH DELETE / POST | published short | chat rooms (publish flow); fork: `/s/[id]`, `/c/[id]` |
| `/api/community/images` | POST | none | image library (global shell), studio canvas/library modal |
| `/api/community/images/[id]` | PATCH DELETE | published short | `/c/[id]` (image controls + lightbox menu) |
| `/api/community/personas/[id]/publish`, `/upstream` | POST | **private persona uuid** | `/personas`, `/personas/[id]`, chat publish flow; upstream: `/personas` |
| `/api/community/personas/use` | POST | none | `/p/[id]` |
| `/api/community/comments` (+`/[id]` DELETE, comment uuid) | POST / DELETE | none | `/c/[id]`, `/s/[id]` |
| `/api/community/favorites` | POST | none | `/favorites`, `/c/[id]`, `/s/[id]`, Discover |
| `/api/community/remix` | POST | none | `/c/[id]` |
| `/api/community/reports` | POST | none | `/c/[id]`, `/s/[id]`, `/p/[id]`, `/u/[handle]`, lightbox + comments |
| `/api/community/reactions` | POST GET | GET: `targetKind` union + `targetId` short | `/c/[id]`, `/s/[id]`, `/p/[id]` |

### studio — all used from `/studio/[characterRef]/[sessionRef]`
| route | methods | path / query |
|---|---|---|
| `/api/studio/sessions` | POST GET | GET: `character` = lineage short (required) |
| `/api/studio/sessions/[ref]` | GET PATCH DELETE | `[ref]` accepts short **or** uuid (odd one out — §9.3) |
| `/api/studio/sessions/[ref]/turns` | POST | `stream=1` — progressive turn stream |
| `/api/studio/sessions/[ref]/opener` | POST | none |
| `/api/studio/turns/[turnId]/images` | POST | turn uuid |

### images
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/images` | GET | exactly one of `characterLineageId` \| `personaId` \| `scope=all` (zod refine) | image library: global shell, `/images`, `/characters/[id]/edit`, chat rooms, studio |
| `/api/images/generate` | GET POST | none (GET = entitlement probe) | chat image mode, studio canvas, avatar-generation modal |
| `/api/images/[id]` (+`/avatar`) | DELETE / POST | generated_image uuid | image library (global), chat gallery panel, studio, `/characters/new/blank`, publish flows |
| `/img/[hash]` | GET, proxy-public, per-image self-auth | sha256; no query | every `<img>` of a generated image: global shell, `/images`, chat, studio, creator, Discover, `/gallery`, `/c/[id]` |

### personas / lorebooks
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/personas` | GET POST | none | `/personas/new`, `/personas/[id]` |
| `/api/personas/active` | POST | none | `/personas`, `/personas/[id]`, chat persona picker |
| `/api/personas/[id]` (+`/avatar`) | GET PUT DELETE / POST | persona uuid | `/personas`, `/personas/[id]`, `/personas/new` |
| `/api/personas/avatar/[id]` | GET | persona uuid (`SAFE_ID` guard); callers append `?v=<ts>` cache-buster | `/personas`, chat persona picker, `/p/[id]` |
| `/api/lorebooks` (+`/[id]`, `/[id]/entries`, `/[id]/entries/[entryId]`) | CRUD | lorebook uuid (+ entry uuid); no query | `/lorebooks`, `/lorebooks/new`, `/lorebooks/[id]`, `/characters/new/blank`, creator build sheet |

### connection / tasks / settings / misc
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/connection/key`, `/active`, `/favorites`, `/test`, `/oauth/openrouter` | various | none | `/connection`; model picker on chat rooms (`active`, `favorites`) |
| `/api/connection/models` | GET | `source` = provider id | model picker (chat rooms), `/settings` (memory model field) |
| `/api/char-models` | GET | none | `/connection` |
| `/api/tasks/binding` | GET PUT | GET: `task` = task-key enum | `/characters/new` |
| `/api/tasks/generate` | POST GET PATCH | none | generate-wand: `/characters/[id]/edit`, creator fields, chat image mode, studio |
| `/api/settings` | GET PUT | none | `/settings`, `/connection`, `/characters/new`, studio settings pill |
| `/api/onboarding` | POST | none | `/onboarding` |
| `/api/analytics/event` | POST | none | global shell (root-layout tracker) + all public pages |
| `/api/import/upload`, `/import/url` | POST | none | `/import` |
| `/api/health` | GET | none | external — infra/uptime probe |
| `/api/auth/[...all]` | GET POST | Better Auth catch-all; reads its own params (`callbackURL`, `token`, …) internally | auth pages (`/login` `/signup` `/forgot-password` `/reset-password` `/two-factor`), `/settings/account`, `/settings/billing`, `/eighteen-plus`, global shell (session reads) |
| `/og/[kind]/[id]` | GET, proxy-public | `kind` ∈ `c s p u i g t`; `id` varies BY KIND: short (`c s p i`), handle (`u`), gallery sort (`g`), tagKey (`t`) | external — OG scrapers (emitted in `<meta og:image>` by the public pages, sitemap, share sheet; never fetched by app JS) |

### admin
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/admin/billing` (+`/stats`, `/risk`, `/providers`, `/integrity`) | various | billing: `userId` uuid (required) · `limit` 1–200 (def 100) · `offset`; stats: `days`; rest none | `/admin/billing` |
| `/api/admin/usage` | GET | all of `/api/usage`'s params + `user` uuid | `/admin/usage` |
| `/api/admin/users` | GET POST | none | `/admin/billing` (risk review), `/admin/users/[userId]` |
| `/api/admin/chats/export` | GET | `user` uuid (required) | `/admin/users/[userId]`, `…/chats` |
| `/api/admin/moderation` | POST | none | `/admin/moderation/item` |
| `/api/admin/publish/[id]` | POST PATCH DELETE | **same segment, two id types by method**: POST/DELETE = lineage uuid, PATCH = catalog short (§9.2) | **user-facing surfaces** — `/library`, `/characters/archived`, creator cast (admin-only controls) |
| `/api/admin/characters/[id]/metadata` | PATCH | lineage uuid | **user-facing surfaces** — `/library`, `/characters/archived` (edit-tags dialog) |
| `/api/admin/char-models/edit`, `/health`, `/reload` | various | none | `/admin/char-models` |
| `/api/admin/prompts/edit`, `/runs` | POST | none | `/admin/prompts/[task]` |
| `/api/admin/promo/campaigns` (+`/[id]`, `/[id]/codes`) | CRUD | campaign short; no query | `/admin/promo`, `/admin/promo/[id]` |
| `/api/admin/promo/campaigns/[id]/redemptions` | GET | `limit` 1–200 (def 50) · `offset` (invalid → silent defaults) | `/admin/promo/[id]` |

---

## 8. Where URLs are minted, and what leaves the app

**Central builders** (fragility rule 3 — the only legal way to spell a path):

- `src/lib/community/urls.ts` — `profileUrl` `/u/`, `personaUrl` `/p/`,
  `characterUrl` `/c/`, `characterImageUrl` `/c/…?img=`, `startUrl` `/start/`
  (+`?v=` `?to=images`), `publishedChatUrl` `/s/`, `tagUrl` `/t/`,
  `ogImageUrl` `/og/`, `GALLERY_PATH` `FAVORITES_PATH` `INBOX_PATH`.
- `src/lib/app-urls.ts` — `chatUrl`, `studioUrl`, `characterEditorUrl`
  (`/edit`|`/lore`), `characterAvatarUrl` `/api/avatar/`, `creatorIdea*Url`,
  `castMemberUrl`, `personaEditorUrl`, `lorebookEditorUrl`.
- `src/lib/images/urls.ts` — `imagePath`/`imageUrl` `/img/<hash>`.
- `src/lib/auth/auth-paths.ts` — `AGE_RESTRICTED_PATH` `/eighteen-plus`,
  `ENROLL_2FA_PATH` `/settings/account?enroll=2fa`.
- Deliberate literal duplicates: `src/proxy.ts` carries `/img/` and
  `/api/public-avatar/` inline (commented, dependency-free-leaf rule).

**`?next=`** — emitted by `proxy.ts` (login bounce), `/start/[id]`,
`/onboarding` (chained), the auth-form toggle, the 2FA hop, and eight
logged-out community CTAs; consumed ONLY through `safeNextPath()`.

**Outbound URLs** (absolute, base = `resolveAppUrl()`): OG/Twitter tags
(`/og/<kind>/<id>` + `metadataBase`), `sitemap.ts` (`/`, `/terms`, `/gallery` +
public entries), `robots.ts`, `manifest.ts`; emails — password reset
(`/reset-password?token=`), verification (`callbackURL` `/login` or
`/settings/billing`), low-balance (`/settings/billing`), priority-report
(target's public path); Stripe Checkout/Payment Element and NOWPayments
`success/cancel/return_url` via `withTopupOutcome()` → `…?topup=success|cancelled`
(`returnPath` sanitized by `safeNextPath`); NOWPayments IPN callback
(canonical origin, never request origin); Discord billing webhook
(`/admin/billing?userId=`); share intents (X/Reddit with the canonical URL);
OpenRouter PKCE (`callback_url=<origin>/connection`); Discord OAuth callback
(`/api/auth/callback/discord`).

**Hash fragments** — `#stories` `#highlights` `#gallery` (character page),
`#chats` (persona page), `#comments` (comment sort links), `#msg-<seq>` and
`#comment-<id>` (moderation/report deep links into stories).

---

## 9. Inconsistencies & smells found during the sweep

Numbered so future instructions can reference them.

1. **The `?img=` lightbox** — `/c/<id>/<slug>?img=<id>`: a second page living
   in the character page's query string; two ids that must agree; the OG
   system already reserved kind `i` for it with no page namespace. (The
   original trigger for this audit.)
2. **`/api/admin/publish/[id]` overloads one segment with two id types across
   methods** — POST/DELETE read it as a lineage uuid, PATCH as a catalog short
   id. Documented in a route comment, but a real footgun.
3. **Id-tier leaks within one namespace** — `/api/characters/[id]/clone` takes
   a published-catalog SHORT id while every sibling under
   `/api/characters/[id]/` takes a lineage uuid; `/api/studio/sessions/[ref]`
   alone accepts short OR uuid where every sibling resolver is short-only.
4. **`/admin/moderation/item?kind=&id=`** — the only surface where the
   resource identity lives entirely in query params instead of the path.
5. **`/t/[tag]`'s canonical 308 drops `?show=`** while `/c/[id]`'s slug 308
   deliberately carries `t,c,h,img` through — `/t/Sci-Fi?show=images` lands on
   `/t/sci-fi` reset to `all`.
6. **Cryptic single-letter params on the content pages** — `t`, `c`, `h`, `v`
   on `/c` and `/p` (vs. spelled-out `sort`, `tab`, `show` elsewhere). Two
   naming dialects for the same concept (`t` vs `sort`).
7. **Five near-duplicate query-string serializers** — `buildSearchParams`
   (`use-url-search-state.ts`), `qs()` (`admin/analytics/ui.tsx`),
   `filterHref()` twice (`admin/moderation/{page,audit}.tsx`),
   `withTopupOutcome`'s `?`-vs-`&` logic (`payment-providers.ts`), plus an
   inline sixth in `comments.tsx`.
8. **Behavior flags riding the URL of a mutation** — `DELETE
   /api/characters/[id]?deleteChats=false` (a body/semantics concern in a
   query param) and `POST …/memory/backfill?resume=1`.
9. **`/api/images`' scope discriminator** — exactly-one-of
   `characterLineageId` | `personaId` | `scope=all` as three competing query
   params rather than one param.
10. **Internal uuids as the client-visible API currency** — deliberate
    (pages short, APIs uuid), but it means the browser network tab and any
    copied fetch URL expose internal PKs, and it forces every page to resolve
    short → uuid before its client component can talk to the API.
