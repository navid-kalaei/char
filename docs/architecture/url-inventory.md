# URL inventory — every route, path param, and query param

*Compiled 2026-08-19 as the ground-truth audit for the URL/REST redesign
(triggered by the `?img=` lightbox discussion). Every page, API route, byte
route, emitted query param, outbound URL, and hash fragment on the platform —
each page named by what it's FOR (with example URLs and any conditional
rendering/redirect behavior per param value), tied to its source file/route
group, and each API route mapped to the page(s) that call it —
plus the inconsistencies found while sweeping (§9). §1–§9 are not a proposal —
they record what exists today. The API target scheme is **§10–§15**, the REST
twin of `ui-url-inventory.md` §11–§16 (one design, two docs).*

***Shipped 2026-08-21.** §10–§15 landed as a hard pre-launch cutover — old route
files deleted, no aliases, no dual-accept window. §1–§9 have been updated to
describe the result rather than the starting point; §11–§13 keep the target map
and the per-route migration table as the record of what moved where, and §14.12
now carries what verification found (F1–F8).*

---

## 1. Id formats (legend used throughout)

| token | format | source |
|---|---|---|
| **short** | 12 chars, lowercase a–z minus `l`/`o` + digits 2–9 (`isPublicId`) | `src/lib/short-id.ts` — PK of `published_*` tables AND the `short_id` URL alias on private tables |
| **uuid** | raw internal `randomUUID()` PK | never in ANY URL (pages 2026-08-03, APIs 2026-08-21) and never in a request/response body (2026-08-21, F7+F8); a foreign key inside the data layer only. Two deliberate exceptions, both analytics keys the client renders but never addresses anything with: `ChatPanel`'s `characterId`/`chatId` props, which keep the uuid so one funnel isn't split across two id spaces |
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
visitors get the full `AppNav` shell, logged-out visitors get the GUEST sidebar
(same `AppNav`, auth CTAs, no per-user chrome) + the per-visit `ConsentGate`
18+ modal — noted once here, true for all of them.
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
  **Conditional:** `social=discord` (our marker) + `error=<CODE>` (appended by Better Auth) renders the Discord-OAuth-failure banner; `BANNED_USER` shows the ban message (`lib/auth/auth-errors.ts`).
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
  rails, integrity checks. **Conditional (server):** `user=<short>` preselects
  that account — the deep-link target of the payment-anomaly Discord alerts. The
  page resolves only that one account (its label is in the SSR HTML); every
  other account is found by the picker's server search, never a prefetch.
- **`/admin/users/[userId]` — User detail/actions** (`user.short_id`, since
  `0060`; the better-auth uuid never reaches the URL). **`…/chats` — Chat
  viewer** into that user's conversations, and **`…/chats/[chatRef]`** opens
  one — the chat's humane ref as a path segment, the deep-link target of the
  Activity tables. It was the LAST uuid living in a page URL: the Activity row
  fed `usage_event.chat_id` (an internal analytics key) into a `chat=` query
  named `chatRef`, so §1's "never in ANY URL" was false until the F7/F8
  follow-up re-keyed the Activity queries themselves — `admin-analytics.ts`
  now selects `chat.short_id AS "chatRef"` through a join, so the link builder
  is handed a ref and has nothing left to translate.
- **`/admin/usage` — Cross-user usage log.** No query in the page (the client
  table drives `/api/admin/usage`'s filters).
- **`/admin/char-models` — Managed model catalog** (edit/health/reload). No
  query.
- **`/admin/prompts` — LLM task list**; **`…/[task]` — prompt editor**
  (versions, rollback, runs) — `[task]` = task enum key, invalid → 404.
- **`/admin/promo` — Promo campaigns**; **`…/[id]` — campaign detail** (codes,
  redemptions) — `[id]` = campaign short. No query.

## 7. API routes

**Post-cutover (2026-08-21).** The two-tier id scheme is gone: §10 A2 landed, so
**every client-visible row ref is the short id — in page URLs, API paths, and
request/response bodies alike** — and an id copied from a page URL works in the
API and back. The internal uuid PK survives only as a foreign key inside the data
layer and never crosses the wire; the follow-up that closed F7 and F8 (§14.12)
is what made that true of bodies and server-rendered props, not just URLs. Content-addressed ids stay what they are (card 32-hex, `/img` sha256),
as do handle, tagKey and the task enum.

Only a handful of route files read a query string, and none reads identity from
one (§10 A1): every required id is a path segment.

The **used from** column is the page/surface whose components call the route
(traced fetch/`apiSend`/SWR/`<img src>` sites; every route has a caller — no dead
routes). "global shell" = mounted via `AppNav`/root layout on all signed-in
pages; "external" = never fetched by app JS.

### billing / usage / promo / tokens
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/billing/balance` | GET | none | `/settings/billing`, studio session, chat rooms, `/images`, creator pages, global shell (nav) |
| `/api/billing/payment-methods` | GET | none | studio top-up sheet |
| `/api/billing/ledger` | GET | `limit` (def 50) · `offset` (def 0) | `/settings/billing` |
| `/api/billing/topups`, `/topups/intent` | POST | none (body carries sanitized `returnPath`) | `/settings/billing` (collection POST), studio top-up sheet (both) |
| `/api/billing/webhook/stripe`, `/webhook/nowpayments` | POST | none (signature-verified, proxy-public) | external — payment providers |
| `/api/usage` | GET | `since` `until` dates · `provider` `model` · `character` `chat` **short refs** · `q` · `limit` `offset` | `/settings/usage` |
| `/api/promo/offers` | GET | none | `/settings/billing`, studio top-up sheet |
| `/api/promo/grants` | GET | none | `/settings/billing` |
| `/api/promo/redeem` | POST | none | `/settings/billing` |
| `/api/tokens`, `/tokens/context` | POST | none | token counters: chat rooms, `/lorebooks/[id]`, `/characters/[id]/edit`, creator fields |

### characters (private library)
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/characters` | GET POST | GET: `?sort=newest\|chatted\|az` `?q=<search>` `?offset=` — one 48-card page of `/characters`, sorted/filtered/paged in SQL (mobile M-24). POST: none — create is a collection POST | `/characters`, `/characters/new/blank` |
| `/api/characters/[id]` | PUT PATCH DELETE | lineage **short**; rename is PATCH; DELETE: `keep=chats` opts out of deleting chats | `/characters/[id]/edit`, `/characters` (actions/peek), `/characters/archived`, studio character browse |
| `/api/characters/[id]/history` | GET POST PATCH | lineage short | `/characters/[id]/edit` |
| `/api/characters/[id]/lorebooks` | GET PUT POST | lineage short; PUT body `lorebookRefs` | `/characters/[id]/lore` |
| `/api/characters/[id]/chats` | GET POST | lineage short — the character's chat collection | chat rooms (history dropdown), `/characters/[id]/edit` |
| `/api/characters/[id]/portrait` | POST | lineage short — the one-click card portrait (prompt from the card → render → screen → applied), the publish flows' §10.2 gate | chat publish modal, character publish flow |
| `/api/characters/[id]/images` | GET | lineage short — the character's image sub-collection | image library on character surfaces |
| `/api/avatars/[cardId]` | GET | card (32-hex prefix) — content-addressed, so not a short ref | card avatars everywhere private: chat rooms, `/characters`, Discover, `/ideas` |
| `/api/public-avatars/[cardId]` | GET, no auth | card | public pages `/c` `/p` `/s` `/u`, `/favorites`, `/inbox` |
| `/api/public-avatars/personas/[id]/[seq]` | GET, no auth | persona short + 1–6 digit seq | `/p/[id]`, `/s/[id]`, `/u/[handle]` |
| `/api/discover/search` | GET, no auth | `?q=<search>` `?tag=<chip>` `?sort=<DISCOVER_SORTS>` `?offset=` — one 48-card page of Discover's filtered grid, searched/filtered/sorted/paged in SQL over the live catalog (server-side-search Prompt 3); rate-limited per user/IP; the session only adds `saved` + the resume link | `/` (filtered view) |

### ideas (creator) — a root namespace; all refs short, userId-scoped, no query params
`/api/ideas` (POST GET) · `…/[ideaRef]` (GET) · `…/deal` (POST) ·
`…/cast` (POST) · `…/cast/[memberRef]` (GET) + `/avatar` `/card` `/look`
`/portrait` `/portraits` · `…/sections/[key]/reroll|restore|retry` (POST,
`[key]` = reroll-section enum) · `…/suggestions/[id]/skip` (POST, suggestion
**short**).

**Used from:** exclusively the creator surfaces — `/characters/new`, `/ideas`,
`…/[ideaRef]`, `…/cast`, `…/cast/[memberRef]` (via `creator-states.tsx`,
`creator-suggestions.tsx`, `use-build-sheet.ts`).

### chats
One route family for the resource (§10 A3): the chat is `/api/chats/[id]`, its
completion is `/api/chats/[id]/messages`, and its collection hangs off the
character.

| route | methods | path / query | used from |
|---|---|---|---|
| `/api/chats/[id]/messages` | POST | chat short; `stream=1` for the live turn stream | chat rooms `/chats/[id]` (streaming hooks) |
| `/api/chats/[id]` | GET PATCH DELETE | chat short | `/chats`, chat rooms |
| `…/export`, `/lore`, `/memory`, `/memory/extract`, `/memory/scene` | various | chat short; no query | chat rooms (menu, panel, memory drawer) |
| `…/memory/[entityId]` (+`/promote`) | PATCH DELETE / POST | chat short + entity **short** | chat rooms (memory drawer) |
| `…/memory/backfill` | GET POST | POST: `resume` in the BODY (a behaviour flag, not a filter — §10 A6) | chat rooms (memory drawer) |
| `/api/chats/import/analyze`, `/commit`, `/upload`, `/url` | POST | none | `/chats/import` |

### community
Publishing is a POST to the COLLECTION with the private thing named in the body
(§14.3) — the published row has no path until it exists.

| route | methods | path / query | used from |
|---|---|---|---|
| `/api/community/handle` | GET POST | GET: `handle` (availability check — a VALUE, not a resource) | `/onboarding` |
| `/api/community/profile` (+`/avatar`) | POST | none | `/u/[handle]` (own profile editing) |
| `/api/community/characters` | POST | none; body `{characterRef}` | `/characters`, `/characters/archived`, creator cast build-ready |
| `/api/community/characters/[id]/clone`, `/remix` | POST | published catalog short | `/characters` peek, studio character picker; remix: `/c/[id]` |
| `/api/community/chats` | POST | none; body names the chat | chat rooms (publish flow) |
| `/api/community/chats/[id]` (+`/fork`) | PATCH DELETE / POST | published short | chat rooms (publish flow); fork: `/s/[id]`, `/c/[id]` |
| `/api/community/images` | POST | none | image library (global shell), studio canvas/library modal |
| `/api/community/images/[id]` | PATCH DELETE | published short | `/c/[id]` (image controls + lightbox menu) |
| `/api/community/personas` | POST | none; body `{personaRef}` | `/personas`, `/personas/[id]`, chat publish flow |
| `/api/community/personas/[id]/use` | POST | published persona short — identity in the path (§10 A1) | `/p/[id]` |
| `/api/community/comments` (+`/[id]` DELETE, comment **short**) | POST / DELETE | none | `/c/[id]`, `/s/[id]` |
| `/api/community/favorites` | POST | none | `/favorites`, `/c/[id]`, `/s/[id]`, Discover |
| `/api/community/reports` | POST | none | `/c/[id]`, `/s/[id]`, `/p/[id]`, `/u/[handle]`, lightbox + comments |
| `/api/community/reactions` | POST | none — the WRITE stays polymorphic in the body (§14.4) | `/c/[id]`, `/s/[id]`, `/p/[id]` |
| `/api/community/reactions/[kind]/[id]` | GET | `kind` = target union, `id` = target short | same three pages |

### studio — all used from `/studio/[characterRef]/[sessionRef]`
| route | methods | path / query |
|---|---|---|
| `/api/studio/sessions` | POST GET | GET: `character` = lineage short (required) |
| `/api/studio/sessions/[ref]` | GET PATCH DELETE | session short — **only**; the uuid tolerance is gone (F4) |
| `/api/studio/sessions/[ref]/turns` | POST | `stream=1` — progressive turn stream; body `referenceImageRef` |
| `/api/studio/sessions/[ref]/opener` | POST | none |
| `/api/studio/turns/[ref]/images` | POST | turn **short** |
| `/api/studio/community` | GET (`withUser`) | `?q=<search>` `?chip=all\|mine\|tag:<tagKey>` `?sort=popular\|chats` `?offset=` — one 48-row page of the opted-in community characters, searched/filtered/ranked/paged in SQL on Discover's search core (server-side-search Prompt 4); page 0 also carries `mineCount` + the popular tags; rate-limited per user |

### images
The `?scope=` discriminator is gone: the bare collection is "all yours", and a
subject's images are its own sub-collection (§10 A4).

| route | methods | path / query | used from |
|---|---|---|---|
| `/api/images` | GET POST | GET: none (your newest 200 — the sidebar strip and the avatar picker; My images pages through `/api/images/library`). POST: generate one — the verb left the path (§10 A5) | image library: global shell, `/i`, `/characters/[id]/edit`, chat rooms, studio |
| `/api/images/library` | GET | `?sort=newest\|oldest\|az` `?subject=<ref>` `?status=all\|published\|unpublished` `?offset=` — one 48-image page of My images, in SQL; page 0 also carries `subjects`, `libraryTotal`, `newestAt` (mobile M-24) | `/images` |
| `/api/characters/[id]/images`, `/api/personas/[id]/images` | GET | subject short | the same library, scoped to a subject |
| `/api/images/models` | GET | none — the image-model roster (F2: this was never an entitlement probe) | chat image mode, studio canvas, avatar-generation modal |
| `/api/images/[id]` (+`/avatar`) | DELETE / POST | generated_image **short**; avatar body `{characterRef}` \| `{personaRef}` | image library (global), chat gallery panel, studio, `/characters/new/blank`, publish flows |
| `/img/[hash]` | GET, proxy-public, per-image self-auth | sha256; no query | every `<img>` of a generated image: global shell, `/i`, chat, studio, creator, Discover, `/gallery`, `/c/[id]` |

### personas / lorebooks
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/personas` | GET POST | none | `/personas/new`, `/personas/[id]` |
| `/api/personas/active` | PUT | none — it REPLACES a named singleton (§14.11); body carries persona **short** refs | `/personas`, `/personas/[id]`, chat persona picker |
| `/api/personas/[id]` | GET PUT DELETE | persona **short** | `/personas`, `/personas/[id]`, `/personas/new` |
| `/api/personas/[id]/avatar` | GET POST | persona short; GET callers append `?v=<ts>` cache-buster (part of the URL's contract, §10.9). One resource, two verbs — the read used to sit on a sibling path | `/personas`, chat persona picker, `/p/[id]` |
| `/api/personas/[id]/upstream` | POST | persona short — it acts on YOUR copy, so it is not under `/api/community` | `/personas` |
| `/api/personas/[id]/images` | GET | persona short | avatar-generation modal, image library |
| `/api/lorebooks` (+`/[id]`, `/[id]/entries`, `/[id]/entries/[entryId]`) | CRUD | lorebook **short** + entry **short**; the collection GET pages the `/lorebooks` manager (`?offset=`, 48 slim rows, newest first) | `/lorebooks`, `/lorebooks/new`, `/lorebooks/[id]`, `/characters/new/blank`, creator build sheet |

### connection / tasks / settings / misc
| route | methods | path / query | used from |
|---|---|---|---|
| `/api/connection/key`, `/active`, `/favorites`, `/test`, `/oauth/openrouter` | various | none | `/connection`; model picker on chat rooms (`active`, `favorites`) |
| `/api/connection/models` | GET | `source` = provider id | model picker (chat rooms), `/settings` (memory model field) |
| `/api/models` | GET | none — the managed char-model catalog | `/connection` |
| `/api/tasks/[task]/binding` | GET PUT | `task` = task-key enum, a PATH segment on both verbs | `/characters/new` |
| `/api/tasks/generations` | POST PATCH | none — POST runs a task, PATCH records the outcome on a run | generate-wand: `/characters/[id]/edit`, creator fields, chat image mode, studio |
| `/api/tasks/entitlement` | GET | none — the managed-vs-BYOK probe (F1: split off `/generate`'s GET, which never read runs) | the same wand |
| `/api/settings` | GET PUT | none | `/settings`, `/connection`, `/characters/new`, studio settings pill |
| `/api/onboarding` | POST | none | `/onboarding` |
| `/api/analytics/events` | POST | none | global shell (root-layout tracker) + all public pages |
| `/api/health` | GET | none | external — infra/uptime probe |
| `/api/auth/[...all]` | GET POST | Better Auth catch-all; reads its own params (`callbackURL`, `token`, …) internally | auth pages (`/login` `/signup` `/forgot-password` `/reset-password` `/two-factor`), `/settings/account`, `/settings/billing`, `/eighteen-plus`, global shell (session reads) |
| `/og/[kind]/[id]` | GET, proxy-public | `kind` ∈ `c s p u i g t`; `id` varies BY KIND: short (`c s p i`), handle (`u`), gallery sort (`g`), tagKey (`t`) | external — OG scrapers (emitted in `<meta og:image>` by the public pages, sitemap, share sheet; never fetched by app JS) |

### admin
Accounts are addressed by `user.short_id` here, the same id `/admin/users/[id]`
shows — the Better Auth uuid never reaches the client.

| route | methods | path / query | used from |
|---|---|---|---|
| `/api/admin/users` | GET POST | none; POST body `{action, userRef, …}` | `/admin/billing` (risk review), `/admin/users/[userId]` |
| `/api/admin/users/search` | GET | `q` (substring of email · name · short id, `%`/`_` literal) · `limit` 1–20 (def 20); → `{ items }`, short ids only | `/admin/billing` (account picker) |
| `/api/admin/users/[id]/billing` | GET POST | user short (identity in the PATH now) · `limit` 1–200 (def 100) · `offset` | `/admin/billing` |
| `/api/admin/users/[id]/chats` | GET | user short · `q` (every term in the title, character name or ANY message body, `%`/`_` literal) · `offset`; → `{ items, total }`, 48/page | `/admin/users/[userId]`, `…/chats` (viewer list) |
| `/api/admin/users/[id]/chats/[chatRef]` | GET | user short · chat short; → `{ chat, timeline }` (messages + swipes + model timeline); 404 when the chat is not that user's | same (the open conversation) |
| `/api/admin/users/[id]/chats/export` | GET | user short | `/admin/users/[userId]`, `…/chats` |
| `/api/admin/billing/stats`, `/risk`, `/providers`, `/integrity` | various | stats: `days`; rest none | `/admin/billing` |
| `/api/admin/usage` | GET | all of `/api/usage`'s params + `user` **short** | `/admin/usage` |
| `/api/admin/moderation/actions` | POST | none; ban body `{userRef}` | `/admin/moderation/[kind]/[id]` |
| `/api/admin/community/characters` | POST | none; body `{characterRef}` — the admin publish door, same shape as the user one | **user-facing surfaces** — `/characters`, `/characters/archived`, creator cast (admin-only controls) |
| `/api/admin/community/characters/[id]` | PATCH DELETE | catalog short on BOTH verbs (S2 fixed; F6: DELETE now names what is public) | the same surfaces |
| `/api/admin/characters/[id]/metadata` | PATCH | lineage short | **user-facing surfaces** — `/characters`, `/characters/archived` (edit-tags dialog) |
| `/api/admin/models` (+`/health`, `/reload`) | PATCH / GET POST / POST | none — the edit is a PATCH, not a `/edit` path | `/admin/models` |
| `/api/admin/prompts/[task]` (+`/runs`) | PATCH / GET | `task` in the path; runs: `limit` 1–100 (def 25) | `/admin/prompts/[task]` |
| `/api/admin/promo/campaigns` (+`/[id]`, `/[id]/codes`) | CRUD | campaign short; no query | `/admin/promo`, `/admin/promo/[id]` |
| `/api/admin/promo/campaigns/[id]/redemptions` | GET | `limit` 1–200 (def 50) · `offset` (invalid → silent defaults) | `/admin/promo/[id]` |

---

## 8. Where URLs are minted, and what leaves the app

**Central builders** (fragility rule 3 — the only legal way to spell a path):

- `src/lib/community/urls.ts` — `profileUrl` `/u/`, `personaUrl` `/p/`,
  `characterUrl` `/c/`, `characterImageUrl` `/c/…?img=`, `startUrl` `/start/`
  (+`?v=` `?to=images`), `publishedChatUrl` `/s/`, `tagUrl` `/t/`,
  `ogImageUrl` `/og/`, `GALLERY_PATH` `FAVORITES_PATH` `INBOX_PATH`.
- `src/lib/app-urls.ts` — the PRIVATE page builders: `chatUrl`, `studioUrl`,
  `characterEditorUrl` (`/edit`|`/lore`), `creatorIdea*Url`, `castMemberUrl`,
  `personaEditorUrl`, `lorebookEditorUrl`, `adminUserUrl`/`adminUserChatsUrl`/
  `adminBillingUrl` (all keyed by `user.short_id`).
- `src/lib/api-urls.ts` — the API builders (§10 A12), the twin of the two above.
  Every `/api/…` path in `src/` is spelled here exactly once; a hand-built one
  fails `test:community-urls`. `characterAvatarUrl` moved in from `app-urls.ts`.
- `src/lib/images/urls.ts` — `imagePath`/`imageUrl` `/img/<hash>`.
- `src/lib/auth/auth-paths.ts` — `AGE_RESTRICTED_PATH` `/eighteen-plus`,
  `ENROLL_2FA_PATH` `/settings/account?enroll=2fa`.
- Deliberate literal duplicates: `src/proxy.ts` carries `/img/` and
  `/api/public-avatars/` inline (commented, dependency-free-leaf rule).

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
(`/admin/billing?user=<short>`, resolved by the producer — see F5 in §14.12);
share intents (X/Reddit with the canonical URL);
OpenRouter PKCE (`callback_url=<origin>/connection`); Discord OAuth callback
(`/api/auth/callback/discord`).

**Hash fragments** — `#stories` `#highlights` `#gallery` (character page),
`#chats` (persona page), `#comments` (comment sort links), `#msg-<seq>` and
`#comment-<id>` (moderation/report deep links into stories).

---

## 9. Inconsistencies & smells found during the sweep

Numbered so future instructions can reference them. **Status after the two
cutovers** (UI 2026-08-21, API 2026-08-21) is marked per item — kept rather than
deleted, because §11–§12 reference these numbers and because a fixed smell is
the clearest statement of what the rule is FOR.

1. **The `?img=` lightbox** — `/c/<id>/<slug>?img=<id>`: a second page living
   in the character page's query string; two ids that must agree; the OG
   system already reserved kind `i` for it with no page namespace. (The
   original trigger for this audit.) **FIXED** by the UI cutover — `/i/[id]`.
2. **`/api/admin/publish/[id]` overloads one segment with two id types across
   methods** — POST/DELETE read it as a lineage uuid, PATCH as a catalog short
   id. Documented in a route comment, but a real footgun. **FIXED** (phase 3.9):
   `POST /api/admin/community/characters` (body `{characterRef}`) +
   `PATCH`/`DELETE /api/admin/community/characters/[id]`, catalog-addressed on
   both verbs. See F6 — DELETE changed meaning as a consequence.
3. **Id-tier leaks within one namespace** — `/api/characters/[id]/clone` takes
   a published-catalog SHORT id while every sibling under
   `/api/characters/[id]/` takes a lineage uuid; `/api/studio/sessions/[ref]`
   alone accepts short OR uuid where every sibling resolver is short-only.
   **FIXED**: `clone` moved to `/api/community/characters/[id]/clone` beside the
   other catalog-addressed actions (phase 3.4), and the studio's uuid tolerance
   is gone (phase 3.7 / F4). With one id currency there is no tier left to leak.
4. **`/admin/moderation/item?kind=&id=`** — the only surface where the
   resource identity lives entirely in query params instead of the path.
   **FIXED** by the UI cutover — `/admin/moderation/[kind]/[id]`. Its API twin
   (`?targetKind=&targetId=` on the reactions READ) moved the same way.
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
   query param) and `POST …/memory/backfill?resume=1`. **FIXED** (A6): the
   backfill flag moved into the body; the DELETE option stayed a query param —
   a DELETE has no body — but became the affirmative `?keep=chats` (§14.5).
9. **`/api/images`' scope discriminator** — exactly-one-of
   `characterLineageId` | `personaId` | `scope=all` as three competing query
   params rather than one param. **FIXED** (phase 3.5): the bare collection is
   "all yours"; a subject's images are `/api/characters/[id]/images` and
   `/api/personas/[id]/images` (A4).
10. **Internal uuids as the client-visible API currency** — deliberate
    (pages short, APIs uuid), but it means the browser network tab and any
    copied fetch URL expose internal PKs, and it forces every page to resolve
    short → uuid before its client component can talk to the API. **FIXED** —
    this was A2, the load-bearing change of the whole program. Seven tables
    gained a `short_id`, every resolver is `userId`-scoped in the store layer,
    and A10's no-oracle property is asserted per table (phase 5). The two
    carve-outs it left, F7 and F8, were closed on 2026-08-21 — see §14.12.

---

# The API target scheme (proposal — §10–§15)

*§1–§9 above record what ships today. Below is the proposed redesign of the
API/byte surface — the REST twin of the page-URL redesign in
`ui-url-inventory.md` §11–§16, sharing its vocabulary and id policy. Same
mandate: URL quality only, no compatibility constraints. Compiled 2026-08-20;
route list re-verified against `src/app` (122 `route.ts` + `og/[kind]/[id]/
route.tsx` = 123). Rules below are cited as A1–A12; smells as S1–S10 (§9);
UI rules as `ui §11.n`.*

## 10. Principles

1. **A path names a resource; a query filters or shapes it.** Required
   identity never rides a query param — `/api/tasks/binding?task=`,
   `/api/admin/billing?userId=`, `/api/admin/chats/export?user=`, and
   reactions' `?targetKind=&targetId=` all graduate to path segments (S4's
   API-side siblings).
2. **One id currency, shared with the pages: short.** The two-tier scheme
   (§7's "pages short, APIs uuid") is retired: every client-visible row ref in
   an API URL is the short id. Kills S2, S3, S10 — no internal PKs in the
   network tab, no per-page short→uuid resolution dance, and a ref copied
   from a page URL works in the API path. Content-addressed ids stay what
   they are (card 32-hex, `/img` sha256 — the hash IS the identity), as do
   handle, tagKey, and the task enum. Tables newly needing a short id:
   chat-memory entities, comments, creator suggestions, generated images,
   lorebook entries, studio turns (+ `user`, already required by the UI
   scheme) — and, closing F8 afterwards, `llm_task_run`.
3. **Collections are plural nouns, and a resource has ONE route family.**
   Today chats are addressed four ways — `/api/chat` (completion),
   `/api/chats/[characterId]` (per-character collection, character-keyed!),
   `/api/chat-sessions/[chatId]` (the resource), `/api/chats/import`
   (importer). Target: `/api/chats/[id]` is the chat, `/api/characters/[id]/
   chats` is the collection, `/api/chats/[id]/messages` is the completion,
   `/api/chats/import/*` is the importer. Singular one-offs (`/api/avatar`,
   `/api/analytics/event`, `/api/promo/mine`) pluralize or get real names.
4. **Sub-collection over scope-discriminator.** A collection always scoped to
   exactly one parent nests under it: `GET /api/characters/[id]/images`,
   `/api/personas/[id]/images`, bare `GET /api/images` = all yours. The
   exactly-one-of `characterLineageId | personaId | scope=all` pattern (S9)
   is banned.
5. **CRUD is a method on a noun; verbs are for genuine domain actions.**
   CRUD verbs in paths die: `create` → `POST /api/characters`, `rename` →
   `PATCH /api/characters/[id]`, `edit` → `PATCH`, `generate` → `POST
   /api/images`. Non-CRUD domain actions stay as `POST <resource>/<action>`
   — sanctioned on APIs (unlike pages, ui §11.5) because these are
   code-facing RPC seams: `test`, `redeem`, `fork`, `use`, `remix`, `clone`,
   `promote`, `extract`, `backfill`, `reroll`, `restore`, `retry`, `skip`,
   `deal`, `export`, `reload`, `health`, `opener`, `upstream`, `intent`.
6. **Behavior flags ride the body, not the query** (S8): backfill's
   `?resume=1` → body. Two sanctioned exceptions: DELETE options stay in the
   query (`?keep=chats` replaces `?deleteChats=false`) because DELETE bodies
   are unreliable in the wild, and `?stream=1` stays because it selects the
   response *representation* (SSE vs JSON), not behavior.
7. **Query vocabulary = the page vocabulary** (ui §11.7) wherever the concept
   matches: `q sort dir kind since until character chat persona user provider
   model source task handle limit`. camelCase param names die (`pageSize`,
   `targetKind`, `userId`, `characterLineageId`, `personaId`, `deleteChats`).
   API pagination is **`limit` + `offset`** everywhere (`/api/usage`'s
   `page/pageSize` converts); pages keep `page/size` and the client
   translates — two mechanisms, not two dialects. Byte routes may carry a
   `?v=<ts>` cache-buster (A9); nothing else may use `v`.
8. **Admin routes mirror the admin page tree.** User-scoped admin reads nest
   under `/api/admin/users/[id]/…` (`billing`, `chats/export`); the admin
   door of a publish flow mirrors the user door under
   `/api/admin/community/…`. One segment never changes id type by method
   (S2).
9. **Byte routes are their own tier:** `/img/[hash]`, `/api/avatars/*`,
   `/api/public-avatars/*` — stable content-addressed paths, no query except
   the `?v=` cache-buster, and every proxy-public one keeps its own
   allowlistable prefix (dependency-free-leaf rule in `proxy.ts`).
10. **404 policy:** unknown path identity → 404; a cross-tenant probe of a
    real row you don't own → the same 404, never 403 (no existence oracle —
    the isolation invariant, CLAUDE.md rule 6). Malformed body → 400 via
    zod. Junk in a filter/view query param → silent default.
11. **Protocol routes are exempt from A1–A7** and follow their protocol:
    `/api/auth/[...all]` (Better Auth owns its params), the two
    signature-verified webhooks, `/api/connection/oauth/openrouter` (PKCE),
    `/og/[kind]/[id]` (kind set `c s p u i g t`, unchanged — every kind now
    has a page namespace after ui §12).
12. **API paths get the builder treatment.** Today only page URLs are minted
    centrally (§8); the redesign adds per-domain API path builders (the
    `characterAvatarUrl` pattern in `app-urls.ts`, generalized) and extends
    `test:community-urls` to fail a hand-spelled `/api/…` literal.

## 11. The target map

Same grouping as §7. Only changes and load-bearing params are annotated;
`used from` stays as §7 documents it (callers move with their routes).

### billing / usage / promo / tokens
| route | methods | notes |
|---|---|---|
| `/api/billing/balance` | GET | unchanged |
| `/api/billing/payment-methods` | GET | unchanged |
| `/api/billing/ledger` | GET | `limit` `offset` (already canonical) |
| `/api/billing/topups` | POST | was `topup/create` — creation = POST to the collection |
| `/api/billing/topups/intent` | POST | was `topup/intent` — the Payment-Element creation kind |
| `/api/billing/webhook/stripe` `/nowpayments` | POST | unchanged (A11; proxy-public) |
| `/api/usage` | GET | `since` `until` (were `from/to`) · `provider` `model` · `character` `chat` = **short** · `q` · `limit` `offset` (were `page/pageSize`) |
| `/api/promo/offers` | GET | unchanged |
| `/api/promo/grants` | GET | was `mine` — names the resource (your live grants) |
| `/api/promo/redeem` | POST | sanctioned action |
| `/api/tokens`, `/tokens/context` | POST | unchanged (computations) |

### characters (private) + avatars
| route | methods | notes |
|---|---|---|
| `/api/characters` | POST | was `characters/create` |
| `/api/characters/[id]` | PUT PATCH DELETE | id = **lineage short**; PATCH absorbs `rename`; DELETE takes `?keep=chats` (was `?deleteChats=false`) |
| `/api/characters/[id]/history` | GET POST PATCH | short |
| `/api/characters/[id]/lorebooks` | GET PUT POST | short |
| `/api/characters/[id]/chats` | GET POST | was `/api/chats/[characterId]` — the per-character chat collection, correctly nested |
| `/api/characters/[id]/images` | GET | split from `/api/images`' scope discriminator (A4) |
| `/api/avatars/[cardId]` | GET | was `/api/avatar/[id]`; card hash stays (A2 content-address) |
| `/api/public-avatars/[cardId]` | GET, no auth | was `/api/public-avatar/[id]`; proxy prefix updates |
| `/api/public-avatars/personas/[id]/[seq]` | GET, no auth | persona short + seq |

### creator ideas — the whole tree moves `/api/characters/ideas/*` → `/api/ideas/*`
(mirrors the page move, ui §13; an idea is not a character). Shapes unchanged:
`/api/ideas` · `…/[ideaRef]` · `…/deal` · `…/cast` · `…/cast/[memberRef]`
(+ `/avatar` `/card` `/look` `/portrait` `/portraits`) ·
`…/sections/[key]/reroll|restore|retry` · `…/suggestions/[id]/skip`
(suggestion uuid → **short**, A2). All actions sanctioned (A5).

### chats
| route | methods | notes |
|---|---|---|
| `/api/chats/[id]` | GET PATCH DELETE | was `/api/chat-sessions/[chatId]`; chat **short** |
| `/api/chats/[id]/messages` | POST | was `/api/chat` — the completion creates a message in ONE chat; the chat ref moves from body to path |
| `/api/chats/[id]/export` `/lore` `/memory` `/memory/extract` `/memory/scene` | various | family moves with the base |
| `/api/chats/[id]/memory/[entityId]` (+`/promote`) | PATCH DELETE / POST | entity uuid → **short** |
| `/api/chats/[id]/memory/backfill` | GET POST | `?resume=1` → body (A6/S8) |
| `/api/chats/import/analyze` `/commit` `/upload` `/url` | POST | one importer namespace — absorbs `/api/import/upload` and `/api/import/url` |

### community
| route | methods | notes |
|---|---|---|
| `/api/community/handle` | GET POST | GET `?handle=` kept — a validation over a value, not a resource fetch (§14.7) |
| `/api/community/profile` (+`/avatar`) | PATCH / POST | unchanged paths |
| `/api/community/characters` | POST | **the publish door** — body `{characterRef}` (was `…/characters/[id]/publish` with a lineage uuid in a community path); mirrors how chats/images already publish |
| `/api/community/characters/[id]/clone` | POST | was `/api/characters/[id]/clone` — the subject is the PUBLISHED character (catalog short), so it lives in community (S3) |
| `/api/community/characters/[id]/remix` | POST | was flat `/api/community/remix` with the target in the body — identity to path (A1) |
| `/api/community/chats` | POST | unchanged (already the collection-POST publish pattern) |
| `/api/community/chats/[id]` (+`/fork`) | PATCH DELETE / POST | unchanged; published short |
| `/api/community/images` | POST | unchanged; a future gallery feed is `GET` here (`?sort=&limit=&offset=`) — "gallery" is a presentation word and never appears in an API path (ui §15.14) |
| `/api/community/images/[id]` | PATCH DELETE | unchanged |
| `/api/community/personas` | POST | publish door — body `{personaRef}` (was `…/personas/[id]/publish`, private uuid) |
| `/api/community/personas/[id]/use` | POST | was flat `personas/use` — identity to path (A1); id = published short |
| `/api/community/comments` (+`/[id]`) | POST / DELETE | comment uuid → **short** |
| `/api/community/favorites` | POST | unchanged (polymorphic toggle, target in body) |
| `/api/community/reports` | POST | unchanged (polymorphic mutation, target in body) |
| `/api/community/reactions` | POST | unchanged (mutation, body) |
| `/api/community/reactions/[kind]/[id]` | GET | was `?targetKind=&targetId=` — a read addresses its target in the path (A1) |

### studio
| route | methods | notes |
|---|---|---|
| `/api/studio/sessions` | POST GET | GET `?character=<short>` (canonical name already) |
| `/api/studio/sessions/[ref]` | GET PATCH DELETE | **short only** — the short-or-uuid tolerance dies (S3) |
| `/api/studio/sessions/[ref]/turns` | POST | `?stream=1` kept (representation, A6) |
| `/api/studio/sessions/[ref]/opener` | POST | unchanged |
| `/api/studio/turns/[turnId]/images` | POST | turn uuid → **short** |

### images
| route | methods | notes |
|---|---|---|
| `/api/images` | GET POST | GET = all yours (scope discriminator dies — per-parent lists moved under character/persona, A4/S9); POST = generate (was `images/generate` POST) |
| `/api/images/models` | GET | was `images/generate` GET — **not** a probe: it returns the image-model roster, so it mirrors `/api/models` (F2 corrected this row) |
| `/api/images/[id]` (+`/avatar`) | DELETE / POST | generated_image uuid → **short**; `/avatar` = the §10.3 byte-copy action, kept |
| `/img/[hash]` | GET | verbatim (A9) |

### personas / lorebooks
| route | methods | notes |
|---|---|---|
| `/api/personas` | GET POST | unchanged |
| `/api/personas/active` | PUT | URL unchanged (singleton selector); method honesty only |
| `/api/personas/[id]` | GET PUT DELETE | persona **short** |
| `/api/personas/[id]/avatar` | GET POST | absorbs `/api/personas/avatar/[id]` — read/write symmetry, kills the static-segment-inside-collection wart; `?v=<ts>` cache-buster stays (A9) |
| `/api/personas/[id]/upstream` | POST | was `/api/community/personas/[id]/upstream` — it acts on YOUR private copy (verified: the §10.4 offer-answer), so it lives in the private namespace |
| `/api/lorebooks` (+`/[id]`, `/[id]/entries`, `/[id]/entries/[entryId]`) | CRUD | lorebook + entry uuids → **short** |

### connection / tasks / settings / misc
| route | methods | notes |
|---|---|---|
| `/api/connection/key` `/active` `/favorites` `/test` | various | unchanged (`test` = sanctioned action) |
| `/api/connection/oauth/openrouter` | GET POST | unchanged (A11) |
| `/api/connection/models` | GET | `?source=` kept (filter of one collection) |
| `/api/models` | GET | was `/api/char-models` — jargon dies, mirrors `/admin/models` (ui §13) |
| `/api/tasks/[task]/binding` | GET PUT | was `/api/tasks/binding?task=` — identity to path (A1) |
| `/api/tasks/generations` | POST GET PATCH | was `/api/tasks/generate` — the wand's run/read/accept trio on a noun (A5) |
| `/api/settings` | GET PUT | unchanged |
| `/api/onboarding` | POST | unchanged |
| `/api/analytics/events` | POST | plural (A3) |
| `/api/health` | GET | unchanged (A11-adjacent; proxy-public) |
| `/api/auth/[...all]` | GET POST | untouchable (framework-owned, A11) |
| `/og/[kind]/[id]` | GET | unchanged; kind set `c s p u i g t` — all seven now mirror a page namespace |

### admin
| route | methods | notes |
|---|---|---|
| `/api/admin/users` | GET POST | unchanged path; any user refs → **short** |
| `/api/admin/users/[id]/billing` | GET | was `/api/admin/billing?userId=` — required identity to path (A1/A8); `limit` `offset` |
| `/api/admin/users/[id]/chats/export` | GET | was `/api/admin/chats/export?user=` — same rule |
| `/api/admin/billing/stats` `/risk` `/providers` `/integrity` | various | platform-level, unchanged (`stats?days=` stays an int — a count, not a preset `range`) |
| `/api/admin/usage` | GET | follows `/api/usage`'s param changes + `user=<short>` |
| `/api/admin/moderation/actions` | POST | was `/api/admin/moderation` — the action collection the audit page reads |
| `/api/admin/community/characters` | POST | admin publish door, body `{characterRef}` — mirrors the user door |
| `/api/admin/community/characters/[id]` | PATCH DELETE | catalog **short**, both methods — the S2 two-id-types-by-method overload dies |
| `/api/admin/characters/[id]/metadata` | PATCH | lineage uuid → **short** |
| `/api/admin/models` | PATCH | was `char-models/edit` POST — catalog edit is a PATCH (A5) |
| `/api/admin/models/health` `/reload` | various | were `char-models/*` — sanctioned actions |
| `/api/admin/prompts/[task]` | PATCH | was `prompts/edit` POST with `task` in the body — identity to path (A1); the action union stays in the body |
| `/api/admin/prompts/[task]/runs` | GET | was `prompts/runs` POST `{task, limit}` — a read is a GET with `?limit=` |
| `/api/admin/promo/campaigns` (+`/[id]`, `/codes`, `/redemptions`) | CRUD / GET | unchanged — already short ids + `limit/offset` |

## 12. Migration table

One row per **route file**, all 123, §7 order (creator/chat/promo families
row-per-file). `why` cites A-rules (§10), S-smells (§9), and ui §-refs.

**billing / usage / promo / tokens (13)**

| current route | target | change | why |
|---|---|---|---|
| `/api/billing/balance` | `/api/billing/balance` | keep | A3 — a correct singleton read |
| `/api/billing/payment-methods` | `/api/billing/payment-methods` | keep | A3 |
| `/api/billing/ledger` | `/api/billing/ledger` | keep | A7 — `limit/offset` already canonical |
| `/api/billing/topup/create` | `/api/billing/topups` | rename | A5 — CRUD verb dies; POST to the collection |
| `/api/billing/topup/intent` | `/api/billing/topups/intent` | rename | A5 — distinct creation kind under the plural collection |
| `/api/billing/webhook/stripe` | — | keep | A11 — protocol route; provider-configured |
| `/api/billing/webhook/nowpayments` | — | keep | A11 |
| `/api/usage` | `/api/usage` | param rename | A7 — `from/to`→`since/until`, `page/pageSize`→`limit/offset`; A2 — `character/chat` refs go short |
| `/api/promo/offers` | `/api/promo/offers` | keep | A3 |
| `/api/promo/mine` | `/api/promo/grants` | rename | A3 — name the resource, not the possessive (session already scopes) |
| `/api/promo/redeem` | `/api/promo/redeem` | keep | A5 — sanctioned action |
| `/api/tokens` | `/api/tokens` | keep | A5 — computation |
| `/api/tokens/context` | `/api/tokens/context` | keep | A5 |

**characters + avatars (10)**

| current route | target | change | why |
|---|---|---|---|
| `/api/characters/create` | `/api/characters` | rename | A5 — POST to the collection |
| `/api/characters/[id]` | `/api/characters/[id]` | param rename | A2 — uuid→short; A6/A7/S8 — `deleteChats=false`→`keep=chats` |
| `/api/characters/[id]/history` | — | keep | A2 id change only |
| `/api/characters/[id]/lorebooks` | — | keep | A2 id change only |
| `/api/characters/[id]/rename` | `PATCH /api/characters/[id]` | merge | A5 — a narrow rename is a PATCH, not a verb route |
| `/api/characters/[id]/clone` | `/api/community/characters/[id]/clone` | move | S3 — it takes a CATALOG short; the subject is the published character, so it lives in community |
| `/api/chats/[characterId]` | `/api/characters/[id]/chats` | move | A3/A4 — a character-keyed path squatting the chats namespace becomes the nested collection |
| `/api/avatar/[id]` | `/api/avatars/[cardId]` | rename | A3 plural; A9 — card hash stays |
| `/api/public-avatar/[id]` | `/api/public-avatars/[cardId]` | rename | A3/A9; proxy prefix literal updates |
| `/api/public-avatar/persona/[id]/[seq]` | `/api/public-avatars/personas/[id]/[seq]` | rename | A3 — plural both levels |

**creator ideas (14)** — every row also inherits `move` `/api/characters/ideas/*`
→ `/api/ideas/*` (ui §13: an idea is not a character; the API mirrors the page
tree).

| current route | target | change | why |
|---|---|---|---|
| `/api/characters/ideas` | `/api/ideas` | move | A3/ui §13 |
| `…/ideas/[ideaRef]` | `/api/ideas/[ideaRef]` | move | same |
| `…/[ideaRef]/deal` | `/api/ideas/[ideaRef]/deal` | move | A5 action, kept |
| `…/[ideaRef]/cast` | `/api/ideas/[ideaRef]/cast` | move | hierarchy = ownership |
| `…/cast/[memberRef]` | `/api/ideas/[ideaRef]/cast/[memberRef]` | move | same |
| `…/cast/[memberRef]/avatar` | `…(moved)…/avatar` | move | same |
| `…/cast/[memberRef]/card` | `…/card` | move | same |
| `…/cast/[memberRef]/look` | `…/look` | move | same |
| `…/cast/[memberRef]/portrait` | `…/portrait` | move | same |
| `…/cast/[memberRef]/portraits` | `…/portraits` | move | same |
| `…/sections/[key]/reroll` | `…/sections/[key]/reroll` | move | A5 action |
| `…/sections/[key]/restore` | `…/sections/[key]/restore` | move | A5 |
| `…/sections/[key]/retry` | `…/sections/[key]/retry` | move | A5 |
| `…/suggestions/[id]/skip` | `…/suggestions/[id]/skip` | move | A5; A2 — suggestion uuid→short |

**chats (12)**

| current route | target | change | why |
|---|---|---|---|
| `/api/chat` | `/api/chats/[id]/messages` | move | A3 — the completion creates a message in ONE chat; the singular namespace dies with its page twin (ui §13 `/chat`→`/chats`) |
| `/api/chat-sessions/[chatId]` | `/api/chats/[id]` | move | A3 — one route family per resource; A2 short |
| `…/[chatId]/export` | `/api/chats/[id]/export` | move | family follows the base; A5 action |
| `…/[chatId]/lore` | `/api/chats/[id]/lore` | move | same |
| `…/[chatId]/memory` | `/api/chats/[id]/memory` | move | same |
| `…/memory/extract` | `…/memory/extract` | move | A5 action |
| `…/memory/scene` | `…/memory/scene` | move | same |
| `…/memory/[entityId]` | `…/memory/[entityId]` | move | A2 — entity uuid→short |
| `…/memory/[entityId]/promote` | `…/promote` | move | A5 |
| `…/memory/backfill` | `…/memory/backfill` | move | A6/S8 — `?resume=1` → body |
| `/api/chats/import/analyze` | — | keep | already the right namespace (ui §13 `/chats/import`) |
| `/api/chats/import/commit` | — | keep | same |

**community (18)**

| current route | target | change | why |
|---|---|---|---|
| `/api/community/handle` | — | keep | §14.7 — validation over a value; `?handle=` sanctioned |
| `/api/community/profile` | — | keep | A3 singleton |
| `/api/community/profile/avatar` | — | keep | A9 |
| `/api/community/characters/[id]/publish` | `POST /api/community/characters` | move | A1/A5 — publishing creates a published row: POST to the collection with `{characterRef}`; a private lineage uuid no longer rides a community path |
| `/api/community/chats` | — | keep | already the collection-POST publish pattern the others adopt |
| `/api/community/chats/[id]` | — | keep | published short ✓ |
| `/api/community/chats/[id]/fork` | — | keep | A5 action |
| `/api/community/comments` | — | keep | polymorphic mutation, target in body |
| `/api/community/comments/[id]` | — | param rename | A2 — comment uuid→short |
| `/api/community/favorites` | — | keep | polymorphic toggle, body |
| `/api/community/images` | — | keep | collection-POST publish ✓ |
| `/api/community/images/[id]` | — | keep | published short ✓ |
| `/api/community/personas/[id]/publish` | `POST /api/community/personas` | move | same as characters' publish door |
| `/api/community/personas/[id]/upstream` | `POST /api/personas/[id]/upstream` | move | verified: acts on the caller's PRIVATE copy (§10.4 offer-answer) — wrong namespace today |
| `/api/community/personas/use` | `/api/community/personas/[id]/use` | param→path | A1 — the target persona is identity |
| `/api/community/reactions` | POST keep · GET → `/api/community/reactions/[kind]/[id]` | split | A1 — a read addresses its target in the path; `targetKind/targetId` die (A7) |
| `/api/community/remix` | `/api/community/characters/[id]/remix` | param→path | A1 — target to path; sits beside `clone` |
| `/api/community/reports` | — | keep | polymorphic mutation, body |

**studio (5)**

| current route | target | change | why |
|---|---|---|---|
| `/api/studio/sessions` | — | keep | `?character=` already canonical (A7) |
| `/api/studio/sessions/[ref]` | — | param rename | S3 — short-or-uuid tolerance dies; short only |
| `/api/studio/sessions/[ref]/turns` | — | keep | `?stream=1` sanctioned (A6) |
| `/api/studio/sessions/[ref]/opener` | — | keep | A5 action |
| `/api/studio/turns/[turnId]/images` | — | param rename | A2 — turn uuid→short |

**images (5)**

| current route | target | change | why |
|---|---|---|---|
| `/api/images` | `/api/images` + `/api/characters/[id]/images` + `/api/personas/[id]/images` | split | A4/S9 — the exactly-one-of scope discriminator becomes sub-collections; bare GET = all |
| `/api/images/generate` | `POST /api/images` + `GET /api/images/models` | split | A5 — generation creates an image (POST collection); the GET is the model roster, not a probe (F2) |
| `/api/images/[id]` | — | param rename | A2 — generated_image uuid→short |
| `/api/images/[id]/avatar` | — | keep | the §10.3 byte-copy crossover; A5 action |
| `/img/[hash]` | — | keep | A9 — content-addressed byte tier, verbatim |

**personas / lorebooks (9)**

| current route | target | change | why |
|---|---|---|---|
| `/api/personas` | — | keep | A3 |
| `/api/personas/active` | — | keep | singleton selector; method → PUT (URL unchanged) |
| `/api/personas/[id]` | — | param rename | A2 — uuid→short |
| `/api/personas/[id]/avatar` | — | keep | gains the GET (next row); `?v=` cache-buster stays (A9) |
| `/api/personas/avatar/[id]` | `GET /api/personas/[id]/avatar` | merge | A3 — a static segment inside a dynamic collection, and read/write asymmetry with the POST route |
| `/api/lorebooks` | — | keep | A3 |
| `/api/lorebooks/[id]` | — | param rename | A2 — uuid→short |
| `/api/lorebooks/[id]/entries` | — | keep | correctly nested |
| `/api/lorebooks/[id]/entries/[entryId]` | — | param rename | A2 — entry uuid→short |

**connection / tasks / settings / misc (17)**

| current route | target | change | why |
|---|---|---|---|
| `/api/connection/key` | — | keep | A3 singleton |
| `/api/connection/active` | — | keep | singleton |
| `/api/connection/favorites` | — | keep | A3 |
| `/api/connection/test` | — | keep | A5 action |
| `/api/connection/oauth/openrouter` | — | keep | A11 protocol |
| `/api/connection/models` | — | keep | `?source=` is a filter, not identity |
| `/api/char-models` | `/api/models` | rename | jargon dies; mirrors `/admin/models` (ui §13) |
| `/api/tasks/binding` | `/api/tasks/[task]/binding` | param→path | A1 — `?task=` is the identity |
| `/api/tasks/generate` | `/api/tasks/generations` | rename | A5 — a POST/GET/PATCH trio lives on a noun |
| `/api/settings` | — | keep | singleton |
| `/api/onboarding` | — | keep | process endpoint (ui §11.5 carve-out's API twin) |
| `/api/analytics/event` | `/api/analytics/events` | rename | A3 plural |
| `/api/import/upload` | `/api/chats/import/upload` | move | A3 — one importer namespace; follows the page move (`/import`→`/chats/import`) |
| `/api/import/url` | `/api/chats/import/url` | move | same |
| `/api/health` | — | keep | probe; proxy-public |
| `/api/auth/[...all]` | — | keep | A11 — framework-owned |
| `/og/[kind]/[id]` | — | keep | A11; kinds unchanged, all seven now page-backed (ui §12) |

**admin (20)**

| current route | target | change | why |
|---|---|---|---|
| `/api/admin/billing` | `/api/admin/users/[id]/billing` | param→path | A1/A8 — required `?userId=` was the identity; uuid→short |
| `/api/admin/billing/stats` | — | keep | platform-level; `?days=` int stays (a count, not a `range` preset) |
| `/api/admin/billing/risk` | — | keep | platform-level |
| `/api/admin/billing/providers` | — | keep | platform-level |
| `/api/admin/billing/integrity` | — | keep | platform-level |
| `/api/admin/usage` | — | param rename | follows `/api/usage` (A7) + `user`→short (A2) |
| `/api/admin/users` | — | keep | A3; refs short |
| `/api/admin/chats/export` | `/api/admin/users/[id]/chats/export` | param→path | A1/A8 — required `?user=` was the identity |
| `/api/admin/moderation` | `/api/admin/moderation/actions` | rename | A3 — POST creates a moderation action; names the collection the audit log reads |
| `/api/admin/publish/[id]` | `POST /api/admin/community/characters` + `PATCH/DELETE …/characters/[id]` | split | S2 — one segment, two id types by method, dies; A8 — mirrors the user publish door |
| `/api/admin/characters/[id]/metadata` | — | param rename | A2 — lineage uuid→short |
| `/api/admin/char-models/edit` | `PATCH /api/admin/models` | move | A5 — edit is a PATCH; jargon dies |
| `/api/admin/char-models/health` | `/api/admin/models/health` | move | rename of the family |
| `/api/admin/char-models/reload` | `/api/admin/models/reload` | move | A5 action, kept |
| `/api/admin/prompts/edit` | `PATCH /api/admin/prompts/[task]` | move | A1 — `task` rode the body; identity to path (verified: `EditSchema` takes `task` per action) |
| `/api/admin/prompts/runs` | `GET /api/admin/prompts/[task]/runs` | move | A1 + a read-as-POST becomes a GET with `?limit=` (verified: `RunsSchema {task, limit}`) |
| `/api/admin/promo/campaigns` | — | keep | A3; campaign short ✓ |
| `/api/admin/promo/campaigns/[id]` | — | keep | ✓ |
| `/api/admin/promo/campaigns/[id]/codes` | — | keep | ✓ |
| `/api/admin/promo/campaigns/[id]/redemptions` | — | keep | `limit/offset` ✓ |

**Row count: 13+10+14+12+18+5+5+9+17+20 = 123.**

## 13. New routes the scheme requires

Routes whose target path has no file today (moves excluded where the family
merely relocates): `/api/characters` (POST) · `/api/characters/[id]/chats` ·
`/api/characters/[id]/images` · `/api/personas/[id]/images` ·
`/api/chats/[id]/messages` · `/api/chats/import/upload` `/url` ·
`/api/community/characters` (POST) · `/api/community/characters/[id]/clone`
`/remix` · `/api/community/personas` (POST) ·
`/api/community/personas/[id]/use` · `/api/community/reactions/[kind]/[id]` ·
`/api/personas/[id]/upstream` · `/api/images/models` (F2 — this row said
`/api/images/entitlement`; that route does not exist) · `/api/tasks/entitlement`
(F1) ·
`/api/billing/topups` (+`/intent`) · `/api/promo/grants` · `/api/models` ·
`/api/tasks/[task]/binding` · `/api/tasks/generations` ·
`/api/analytics/events` · `/api/avatars/[cardId]` · `/api/public-avatars/*` ·
`/api/ideas/*` tree · `/api/admin/users/[id]/billing` ·
`/api/admin/users/[id]/chats/export` · `/api/admin/moderation/actions` ·
`/api/admin/community/characters` (+`/[id]`) · `/api/admin/models`
(+`/health` `/reload`) · `/api/admin/prompts/[task]` (+`/runs`).

All are `withUser`/`withAdmin` per today's wrappers; the only proxy-public
additions are the renamed byte prefixes (`/api/public-avatars/`) — no new
public surface.

## 14. Judgement calls

1. **Overturning the deliberate two-tier id scheme** (§7's preamble calls
   pages-short/APIs-uuid deliberate). Overturned: S10's costs are structural
   (PK exposure, the short→uuid resolve dance in every page, and the S2/S3
   overload bug class exists only because two currencies coexist). Cost: six
   tables need short ids minted (A2's list). The alternative — keep uuid and
   accept the dance — preserves the bug class forever.
2. **Actions as POST verbs, sanctioned on APIs but banned on pages.** APIs
   are code-facing RPC seams; modeling `extract` as `POST /extractions` is
   ceremony that buys nothing a method + noun doesn't. The line: CRUD never
   gets a verb; everything on A5's list is genuinely non-CRUD.
3. **Publish = POST to the published collection** (body carries the private
   ref) vs a `/publish` action on the private resource. Chose the
   collection POST: it creates a public row, community/chats and
   community/images already work exactly this way, and it gives all four
   publishable kinds one pattern. The admin door mirrors it under
   `/api/admin/community/…`, which is what kills S2 rather than patching it.
4. **Reactions: GET promoted to path, POST stays polymorphic-in-body.**
   Reads address one target (identity → path); writes go through the
   `targets.ts` polymorphic resolver and a per-kind route family (7 kinds ×
   n verbs) would explode the surface for nothing.
5. **`?keep=chats` stays a DELETE query param** (S8 half-accepted). DELETE
   bodies are legal but unreliable across proxies/clients; backfill's
   `?resume=1` moves to the body because POST has one.
6. **`stream=1` stays in the query.** It selects the response representation
   (SSE vs JSON); the "correct" HTTP citizen (`Accept`) is hostile to
   `EventSource` and fetch-streaming ergonomics.
7. **`/api/community/handle?handle=` kept.** It validates a *value*
   (availability), not fetches a resource; `GET /handles/[handle]` with
   404-means-available would abuse status semantics and fight A10.
8. **Webhooks keep singular `/webhook/`** despite A3 — they are RPC
   receivers, not collections, and renaming means touching Stripe and
   NOWPayments dashboard config for zero quality gain. Named exception.
9. **API pagination is `limit/offset`, pages are `page/size`.** Two
   mechanisms, not two dialects: cursor-ish reads (ledger) don't have pages,
   and the client translating at the seam is one line. The alternative
   (one pair everywhere) forces the worse fit on one side.
10. **`/api/billing/topups/intent` stays a separate route** vs one POST with
    a `mode` in the body — the two rails return incompatible contracts
    (redirect URL vs client secret); merging couples response shapes behind
    one endpoint.
11. **`/api/personas/active` and `/api/connection/active` keep their URLs**;
    only the method gets honest (PUT). A `?active=` toggle or a body-ref
    POST to the collection were both worse than a named singleton selector.
12. **~~Unverified~~ — VERIFIED during implementation (2026-08-21).** What the
    three open questions turned out to be, plus what checking them turned up.
    The plan was adjusted to match reality in each case.

    - **F1 — `/api/tasks/generate` GET is NOT a read of runs.** It is a
      one-line entitlement probe: `readEffectiveSettings` → `{managed:
      isManagedSource(...)}`. No params, no runId, no listing. POST runs a task,
      PATCH records an outcome on a run. So the "run/read/accept trio on a noun"
      premise was half wrong: renaming the file wholesale would have made
      `GET /api/tasks/generations` read as "list my generations" while answering
      `{managed:true}`. **Shipped:** POST+PATCH → `/api/tasks/generations`; the
      GET split off to `GET /api/tasks/entitlement`.
    - **F2 — `GET /api/images/generate` was not an entitlement probe either.**
      §11/§12/§13 sent it to `/api/images/entitlement`; it actually returns the
      image-model roster (`getPublicImageCatalog()`). **Shipped:** `GET
      /api/images/models`, mirroring `/api/models`. `/api/images/entitlement`
      does not exist; the §13 row for it is void (corrected there).
    - **F3 — `/api/admin/users` POST mutates Better Auth only.** Body
      `{action: ban|unban|revoke|disable|enable, userId, reason?,
      expiresInDays?}`; `ban` → `banUser` then `revokeUserSessions`; `revoke` →
      sessions only; `disable`/`enable` are legacy aliases with one caller.
      Self-ban and self-revoke are 400'd. No app tables, no deletion.
      **Consequence:** only the body id needed to change (`userId` → `userRef`);
      the path stayed, as §12 said.
    - **F4 — the studio uuid tolerance had ZERO callers.** Every caller in
      `src/` and `scripts/` already passed `.shortId`, and the room page gates
      on `isPublicId` and redirects a uuid away before the resolver sees it.
      **Shipped:** the `OR id = ref` half is gone (phase 3.7), with the A10
      no-oracle property asserted in `test:studio`.

    Two more findings changed the work rather than the spec:

    - **F5 — `/api/chat`'s `chatId` was optional.** The client always sent one,
      but five script suites relied on the fallback-to-active-chat. Moving to
      `POST /api/chats/[id]/messages` makes the chat ref mandatory, so those
      suites now create or fetch a chat first. `characterId` left the body
      entirely — it is derived from the chat row, which also deleted the "does
      not belong to this character" branch that existed only because the client
      could name both.
    - **F6 — `DELETE /api/admin/publish/[id]` took a LINEAGE ref scoped to the
      admin's own library**, while PATCH took a catalog short. §12 requires both
      on the catalog id, so DELETE changed meaning: unpublish now names what is
      public, not "the copy in my library". That is not new authority —
      moderation-remove already reached anyone's content — but it needed a new
      `archivePublishedByPublicId` in `published-catalog.ts`.

    And two carve-outs the cutover deliberately did NOT close at the time —
    **both closed on 2026-08-21** in the follow-up described below:

    - **F7 — `Character.id` was the lineage uuid on server-rendered props**,
      with `shortId` beside it, and `characterIds` in the lorebook body carried
      uuids. A2's text scopes to "every client-visible row ref **in an API
      URL**", and every character *path* and *named body ref* (`characterRef`)
      was already short — so this was a coherent follow-up, not a half-flip to
      smuggle into the persona commit. **The original entry understated it in
      two ways.** It named only `Character.id`, but this was TWO families:
      `ChatSession` had the same dual-field shape. And the root cause was not
      the extra field, it was that both types declared `shortId?: string`
      while the columns are `NOT NULL` — the optional type is what produced 36
      `x.shortId ?? x.id` fallbacks whose right branch is unreachable, and what
      hid the fact that `Character.id` was *polymorphic* (lineage uuid from
      `recordToCharacter`, catalog publicId from `publicCardToCharacter`).
      **FIXED:** `Character.id` is now "the ref that addresses this character
      on the surface it came from" — one currency, two namespaces, discriminated
      by the existing `Character.source`. `getCharacter` became
      `getCharacterById(userId, lineageId)` and *throws* on a humane ref
      (`isPublicId` is a total discriminator: a uuid has dashes, a cardId is
      32-hex containing `0`/`1`, and neither is in the short-id alphabet), so
      one guard covers all 28 callers. `ChatSession` split into the internal
      domain type plus a `ChatWire` boundary, mirroring studio's
      `StudioSessionRow` / `studioSessionWireSchema` — the pattern chats never
      got, and the actual defect, since one type was serving as both the
      domain object passed into extraction/billing and the wire type returned
      raw from `GET /api/characters/[id]/chats`.
    - **F8 — `llm_task_run.id` (`runId`) crossed in the `PATCH
      /api/tasks/generations` body as a uuid.** `llm_task_run` was not in A2's
      list of tables needing a short id, and the id rides a body rather than a
      URL, which is why the cutover did not mint a seventh short-id column.
      **FIXED** by minting one (`0064`, the 0041 three-phase pattern): the
      executor returns `runRef`, and `recordTaskOutcome` matches on
      `short_id` + `userId`. Uniformity rather than a security fix — the
      UPDATE was already `userId`-scoped, so a foreign runId had always been a
      no-op. Still exempt, and permanently: `ChatPanel`'s
      `characterId`/`chatId` props and `UsageRow.chatId`/`characterId`, which
      are analytics/display join keys the client never addresses anything
      with. Splitting a funnel across two id spaces would cost more than the
      uniformity is worth.

    **What the follow-up cost, and the one bug it caused.** Collapsing the
    character currency is not a rename: both ids are `string`, so `tsc` cannot
    tell a ref from a uuid, and the dangerous shape is *a map keyed by one id
    space and read with the other* — the read sites `?? id` the miss and render
    a raw id instead of erroring. The mitigation that did the work was
    **re-keying at the producer, not the page**: `getResumeChatMap`,
    `getResumeInfoMap`, `getActiveChatMap`, `listPublishedSourceRefs`, the
    studio activity/image-count maps and the lorebook junction all flipped
    inside test-covered store functions, which left only two hand-audit pages
    instead of a dozen. `Record` → `Map` throughout was the second half: with a
    `Map`, `x.get(c.id)` forces a human onto the line exactly when its currency
    flips, where `x[c.id]` compiles forever.

    Two things this proved, both worth carrying forward:

    - **A cross-unit invariant broke silently in the same class it warns
      about.** An earlier phase repointed `usage_event.character_id` from the
      pinned cardId to the lineage — correct for the usage page's name map and
      the `?character=<ref>` filter, which resolve against
      `character_lineage.id`. But `lib/discover/discover-usage.ts` joins
      `published_character_version.card_id = usage_event.character_id`, so that
      join silently matched **nothing**: popularity, trending, engaging and
      segments all went to zero, taking the `DISCOVER_PRIVACY_MIN_USERS`
      k-anonymity floor with them. Both columns are `text`. The fix
      (`0063`) gives the pinned snapshot its own `usage_event.card_id`, because
      the two answer different questions and **only the card can answer the
      second one**: a cloner chats the SAME shared snapshot under their OWN
      lineage, so a lineage-keyed join counts a published character's usage as
      just the publisher's.
    - **`npx tsc --noEmit` is not the typecheck.** It silently skips
      `tsconfig.scripts.json` (~90 suite/ops files). Six suites were type-broken
      by the collapse and invisible until `npm run typecheck` ran both projects
      — exactly the hole CLAUDE.md documents.
13. **Share URLs are a publish-API contract, not a client guess.** The
    public URL a share/copy control hands out is the one the publish
    response returns (`done.url` in `publish-chat.tsx` /
    `publish-persona.tsx`) — minted server-side from the freshly created
    `published_*` row. Keep it that way: a client must never derive a public
    URL from a private ref (the two id currencies make it impossible by
    construction, ui §11.16), so publish/read responses for publishable
    kinds always carry the canonical public URL alongside the public id.

## 15. Blast radius

An inventory, not a schedule. (Additive to `ui-url-inventory.md` §16 — the
two land as one program.)

- **Call sites:** §7's *used from* column is the authoritative index — every
  renamed route's callers are already enumerated there. The redesign adds
  per-domain **API path builders** (A12) so this is the last hand-audit;
  `test:community-urls` extends to `/api/…` literals.
- **`src/proxy.ts`:** the inline public byte prefix `/api/public-avatar/` →
  `/api/public-avatars/` (dependency-free-leaf literal, commented). Webhooks,
  `/api/auth/`, `/api/health`, `/img/`, `/og/` unchanged. **No new public
  surface.**
- **Schema:** short-id mints on chat_memory_entity, community comments,
  creator suggestions, generated_image, lorebook entries, studio turns
  (+ `user` from the UI scheme). Drizzle migrations per
  `docs/operations/db-migrations.md`.
- **Zod schemas / wire contracts:** every renamed query param (`since/until`,
  `limit/offset`, `keep`, `kind`) is a `readJsonBody`/searchParams schema
  edit; body-ref publish doors (`{characterRef}`, `{personaRef}`) replace
  path uuids; backfill gains a `resume` body field. SWR keys change with
  paths — the same-SWR-key⇒same-schema guard applies.
- **Auth wrappers:** every new/moved route keeps `withUser`/`withAdmin`;
  `test:route-guard` re-run is the check (its allowlist gains nothing —
  no new public routes).
- **Isolation tests:** the uuid→short resolution moves INTO the store reads —
  the cross-user suites (`test:character-store`, `test:secrets`,
  `test:chat-export`, `test:task-exec`) must assert short-ref resolution is
  userId-scoped, same bar as today's uuid paths (A10's no-oracle rule).
- **Provider-side config:** none for APIs (OpenRouter PKCE callback change is
  the UI doc's `/settings/connection` item; webhook URLs unchanged).
- **Docs:** §7 of this file becomes the "before"; `docs/architecture/
  zod-validation.md` examples, `docs/architecture/community.md` route
  references, and the admin-prompts deploy note pick up the new paths.
