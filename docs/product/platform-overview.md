# Char — Platform Overview & Feature Handover

> **Status:** Current-truth narrative tour (plain-language, all-audiences). For engineering detail see docs/architecture/.

*A complete, plain-language tour of what Char does — every capability, from the
user side and the admin side, down to the infrastructure that holds it together.
Written to bring a new contributor or partner up to speed on the whole platform
in one read.*

> **Where this sits vs. other docs:** this is the **breadth** document (what
> exists). For **depth** on any one system, follow the linked doc — e.g.
> [`architecture/memory-pipeline.md`](../architecture/memory-pipeline.md) for memory,
> [`architecture/auth.md`](../architecture/auth.md) for auth/isolation/2FA. This file
> should stay accurate on *what features exist*; the linked docs own the mechanics.

---

## Contents

- [Orientation — how Char is built](#orientation--how-char-is-built)
- [Part I — User-facing features](#part-i--user-facing-features)
  - [1. Discover & recommendations](#1-discover--recommendations)
  - [2. Onboarding & age gate](#2-onboarding--age-gate)
  - [3. Characters](#3-characters)
  - [4. The chat experience](#4-the-chat-experience)
  - [5. The memory & recall engine](#5-the-memory--recall-engine)
  - [6. Reply-quality machinery](#6-reply-quality-machinery)
  - [7. Personas](#7-personas)
  - [8. Lorebooks](#8-lorebooks)
  - [9. Import](#9-import)
  - [10. Connections & BYOK](#10-connections--byok)
  - [11. Billing & wallet](#11-billing--wallet)
  - [12. Settings](#12-settings)
  - [13. Social & growth](#13-social--growth)
  - [14. Mobile experience](#14-mobile-experience)
- [Part II — Auth & safety](#part-ii--auth--safety)
  - [15. Authentication](#15-authentication)
  - [16. Two-factor authentication](#16-two-factor-authentication)
  - [17. NSFW separation](#17-nsfw-separation)
  - [18. Per-user isolation](#18-per-user-isolation)
- [Part III — Admin features](#part-iii--admin-features)
  - [19. User management](#19-user-management)
  - [20. Analytics dashboard](#20-analytics-dashboard)
  - [21. Char models catalog](#21-char-models-catalog)
  - [22. Billing & risk](#22-billing--risk)
  - [23. Publish & moderation](#23-publish--moderation)
- [Part IV — Infrastructure & operations](#part-iv--infrastructure--operations)
  - [24. Error observability](#24-error-observability)
  - [25. Backups & data](#25-backups--data)
  - [26. Deploy & migrations](#26-deploy--migrations)
  - [27. Dev & content tooling](#27-dev--content-tooling)

---

## Orientation — how Char is built

Char is a multi-user AI character-chat app. People create AI characters and hold
long, evolving roleplay conversations with them. Underneath, it's a full inference
platform with a memory engine, a recommendation feed, payments, and an admin
console.

- **Stack:** Next.js (App Router) · React 19 · Better Auth · Postgres + Drizzle ·
  self-hosted inference.
- **Auth & its tables** (users, sessions, accounts, two-factor) are owned by
  **Better Auth**.
- **Product data** lives in Postgres — relational tables for chats, messages,
  personas, lorebooks and their bindings, plus a JSONB document store for settings
  and health. Image bytes — generated images and character avatars — live in the
  R2 blob store, keyed by content hash (persona avatars stay in Postgres `bytea`,
  fragility audit #16); only the managed-model catalog **seed** file stays on disk.
- **Inference is pluggable.** Historically each user ran their own SillyTavern
  engine; the platform has been progressively decoupled so character storage,
  prompt composition, memory, and the model catalog are now first-class Char
  subsystems. A user's turns go either to **their own provider key (BYOK)** or to
  **Char's managed models**, paid for from a prepaid wallet.

**Three ways to think about the product:**

| Surface | Who it's for | What lives there |
| --- | --- | --- |
| `(public)` / `(app)` | End users | Discover, chat, characters, personas, lorebooks, connection, billing, settings |
| `(app)/admin` | Operators | Users, analytics, model catalog, platform billing & risk, usage, publishing |
| `lib` / `api` | The engine | Memory pipeline, prompt composer, billing wallet, isolation guards, observability |

> **⚠️ Load-bearing invariant — per-user data isolation.** Identity comes **only**
> from the verified session — never from a request body, query param, or URL. Every
> API handler is wrapped in `withUser` or `withAdmin`; every protected page calls
> `requireUserId()` / `requireAdmin()`. This is what makes isolation true *by
> construction* rather than by discipline. See
> [`architecture/auth.md`](../architecture/auth.md) §12.

**Platform at a glance**

- **3** independent memory tiers (entity · summary · vector).
- **BYOK + managed** — users bring a key or spend a prepaid wallet.
- **2FA** — optional for users, **required for admins**.
- **Age-gated** — NSFW content walled off server-side.

---

## Part I — User-facing features

Everything a signed-in member can do — from finding a character to holding a
conversation that remembers itself, to paying for the tokens that power it.

### 1. Discover & recommendations

The home page (`/`) is a full discovery feed, not a static landing page. It blends
curated shelves with three **independent, data-driven ranking signals**, all
computed from the same `usage_event` table the admin analytics read. Each ranker is
cached for 5 minutes and fails to an empty shelf rather than ever erroring the page.

| Shelf | Signal | How it ranks | Shown to |
| --- | --- | --- | --- |
| **Trending now** | velocity | Distinct-user rate over the last 3 days vs. the character's own 14-day baseline — a genuine riser beats an evergreen favourite. Smoothed so a brand-new character can't score infinitely. | everyone |
| **Where the hours go** | depth | Messages exchanged per distinct user, all-time. The platform's "sticky/immersive" differentiator, deliberately the opposite of Trending. | everyone |
| **Gender-matched shelves** | affinity | Ranked by distinct same-gender users who chatted with a character ("Loved by the girls", "Love Trans Baddies"). | matching gender |

All three rank on **distinct users, never message volume**, so one heavy user can't
manufacture a trend — and every shelf enforces a minimum of 2–3 distinct users,
which doubles as a privacy floor (no individual's behaviour is ever exposed by a
character appearing). A gender shelf renders as a personalized row only for a
matching viewer; everyone else can still reach the same set via a synthetic filter
chip in the catalog.

**The rest of the feed:**

- **Rotating hero spotlight** — a daily staff-favourite feature slot.
- **Personalized shelves** — "Continue your story" (resume in-progress chats) and
  "Your characters", layered above the public feed for signed-in users.
- **New / Staff picks / dynamic tag rows** — themed rows derived from character
  tags, stoplist-filtered.
- **Searchable catalog grid** — client-side keyword search, tag chips, recent/popular
  sort.
- **Discord showcase** — a live online-member widget woven into the page.

*Files: `discover-trending.ts`, `discover-engaging.ts`, `discover-segments.ts`,
`(public)/page.tsx`.*

### 2. Onboarding & age gate

No login provider supplies age or gender (Discord has neither), so Char collects
them itself via a one-time `/onboarding` gate after sign-up. It captures
**birthdate and gender** and must be completed before entering the app. Signup is
open to all ages, but the stored birthdate is what later gates mature content
server-side. Demographics also power the gender-matched Discover shelves and the
admin analytics.

> **⚠️ Architecture trap.** Gates (auth, onboarding, age) are bound to route-group
> **layouts**, not to "being authenticated." A page placed outside a gated group
> inherits no gate — this caused a real onboarding-gate bypass once. Adding a new
> route group is the dangerous moment; gates must be re-wired deliberately and
> verified with runtime probes across user states. See
> [`architecture/auth.md`](../architecture/auth.md) §13.

### 3. Characters

Characters are the core object. They're SillyTavern-card compatible (only a name is
required to create one) and support a full versioned edit lifecycle.

- **Library** — the user's full roster: created, imported, and cloned-from-public
  characters, with per-character chat counts and a "Continue your story" strip.
- **Create & edit** — a from-scratch creator plus a full editor for name,
  description, personality, scenario, greetings, example dialogue, and tags.
- **Versioned edits + history** — every save creates a new *immutable snapshot*;
  existing chats stay pinned to the snapshot they started on, with a passive "use
  latest" chip. View history, revert to an earlier version, and label versions.
- **Clone-to-edit** — fork a read-only public character into your own editable
  lineage.
- **Archive / restore / delete** — reversible archiving plus deletion.
- **Per-character lore** — attach, detach, or create lorebooks directly from the
  character's Lore section.
- **Start flow** (`/start/[id]`) — the public entry point for a shared character:
  logged-out visitors bounce to login; not-yet-owned characters get cloned into the
  library; the NSFW gate blocks cloning for non-adults.

Identity is modeled as a **lineage** (stable identity) vs. **cardId** (immutable
snapshot). Chats pin a snapshot; edits are append-only history.

### 4. The chat experience

The chat room streams turns from the user's chosen model, with a full set of
roleplay controls that match (and extend) SillyTavern parity.

| Action | What it does |
| --- | --- |
| **Swipe** | Regenerate an alternate reply. Stored as a `swipes[]` array on the message (not new messages) — the same mechanism powers alternate-greeting cycling. |
| **Continue** | Extends the last reply *in place* rather than appending a new message. |
| **Edit** | Edit any message inline. |
| **Delete-from-here** | Truncate the conversation from a chosen point. |
| **Hide** | Flag a message as hidden-from-prompt — excluded from compose, summary, and vector recall while staying visible in the transcript. |
| **Author's note** | Per-chat override of the injected authorial guidance, above the settings default. |

A **live token / context budget preview** counts the exact prompt that would be
sent (no side effects) and reports what's included, what's dropped, remaining
budget, and whether history has been condensed. A separate **chats list** shows
every conversation with draft-vs-real distinction, archive, and resume badges.

### 5. The memory & recall engine

This is what makes Char "remember what happened in a conversation" over hundreds of
turns. There are **three fully independent mechanisms** that put memory into a
prompt — separate triggers, separate pointers, separate positions. None of them
triggers another.

| Tier | Holds | Trigger | When |
| --- | --- | --- | --- |
| **Entity store** ("Memory") | distilled entities — cast, places, facts | message-count cadence | writes after the reply, injects before |
| **Rolling summary** | prose digest of older history | context-budget overflow | before the reply (feeds it) |
| **Vector memory** | raw past messages, embedded | every turn | before the reply |

**Tier 1 — Entity extraction (the self-writing store).** After each reply, off the
critical path, an LLM reads the unprocessed tail of the conversation (tracked by a
high-water-mark pointer) plus a compact roster of already-known entities, and emits
structured upserts into a per-chat store: **Cast** (characters), **Places**
(locations), and **Facts**. Because it only reads new messages plus the roster, it
extends and de-duplicates rather than re-reading history. It's NSFW-safe by
construction (uses the turn's own model), and a refusal or unparseable output skips
the write but advances the pointer — no corrupt store, no infinite retry.

**Tier 2 — Summarisation (the compressor).** A single rolling prose summary that
*replaces* older verbatim messages once they overflow the model's context budget.
It's incremental — each refresh folds only the new overflow slice into the previous
summary — and runs before the reply, so the turn that triggers it also benefits from
it.

**Tier 3 — Recall (two independent readers).**

- **Entity recall** — entities become a throwaway in-memory lorebook run through the
  same keyword-matching engine authored lore uses. Pinned entities always inject;
  others fire when their name or alias appears in the recent window. Catches literal
  re-mentions.
- **Vector / semantic recall** — every turn, messages that age out of a protected
  recent window get embedded (local model, no external API). A hybrid dual-query
  similarity search (recent context + last user message, fused by Reciprocal Rank
  Fusion) surfaces relevant older moments even with zero shared keywords — e.g. "the
  woman who owed you coin" finds the original "Marra owed me coin".

**Where each channel lands in the prompt:**

```
┌─ SYSTEM MESSAGE ─────────────────────────────────┐
   System prompt · content rules · author's note
   ▶ World info · BEFORE char   ← ENTITY MEMORY + lore
   Character description / personality / scenario
   Persona · example dialogue
   ▶ "Story so far"             ← ROLLING SUMMARY
└───────────────────────────────────────────────────┘
   … verbatim recent history …
   ▶ "Relevant earlier moments" ← VECTOR RECALL
   [Continuity] reminder        ← right before the reply
```

**The Memory panel & manual capture.** A slide-over drawer (brain icon in the chat
header) surfaces Cast / Places / Facts in plain language, each with **pin · edit ·
forget**, plus **save-as-character** to promote a matured entity into a full
reusable character card. The character's authored lore shows read-only alongside it,
from the exact same query the inference path runs — so the view can never drift from
what actually injects. Three manual capture paths: a per-message "Remember this", a
`(remember: …)` / `(forget: …)` chat command that isn't sent to the model, and
select-text → "Remember this".

> **Safety — derived memory can't outlive its source.** Editing, hiding, swiping, or
> truncating rewinds the extraction pointer and rolls back derived (non-pinned,
> machine-extracted) entities at or after that point. Pinned and manually-captured
> entities are treated as canon and survive.

*Files: `entity-extraction.ts`, `chat-summarisation.ts`, `vector-memory.ts`,
`prompt-composer.ts`, `memory-drawer.tsx`. Deep dive:
[`architecture/memory-pipeline.md`](../architecture/memory-pipeline.md),
[`architecture/memory.md`](../architecture/memory.md).*

### 6. Reply-quality machinery

- **Real per-model tokenizers** — tiktoken / llama / mistral counting matched to the
  model actually in use (not a generic estimate), with a preload-then-sync pattern so
  the first message isn't wrong, live UI counters, and a dynamic safety margin.
- **Reply cleanup pipeline** — anti-repetition and truncation: stop-string matching
  and a `cleanResponse` pass, streamed via a `FINAL_MARKER` protocol so the client
  receives the cleaned text without a second round trip.
- **Error channel in the stream** — upstream provider failures are classified and
  delivered on a dedicated `ERROR_MARKER` channel; raw provider bodies never reach
  the browser.

### 7. Personas

A persona is who the *user* is inside a conversation. Users can create, edit, and
delete personas, set an active and a default persona, upload a validated avatar
(magic-byte checked PNG/JPEG/WebP), and attach a persona-linked lorebook.

### 8. Lorebooks

Lorebooks hold reusable canon injected by keyword. The manager is framed
relationship-first — each book shows its binding (global / character / persona) via
chips rather than raw entry counts. Books can be **global** (every chat),
**character-bound** (the injection source of truth is the `lorebook_character`
junction), or **persona-bound**. Entries have keys, content, and advanced controls
behind a disclosure. The same selection engine drives authored lore and the dynamic
entity store.

> **Worth knowing.** A character card's `world` field is **import-only metadata** —
> it never injects. Only relationally-bound lorebooks are an injection source.

### 9. Import

Any signed-in user can import a character card by **file upload** (PNG/JSON) or
**URL** from chub.ai, characterhub, janitorai, pygmalion.chat, AICharacterCards,
RisuAI, and Perchance. Cards are sanitized server-side; unsafe archive formats
(zip/yaml) are admin-only.

Import runs a **two-stage check**: sanitization strips dangerous markup, then an LLM
classifier screens the card text against a deliberately tight policy (sexual content
involving minors, credible serious-harm instructions, sexualizing real identifiable
people). General fictional NSFW is *not* a block reason — that's left to the per-user
age gate. The classifier **fails open** (no connection configured → import allowed,
logged) and is explicitly a speed bump; the durable control against cross-user
exposure remains admin review at publish time.

### 10. Connections & BYOK

Every user chooses where their inference runs. Secrets are stored server-side and
never touch the browser (the proxy password is write-only).

- **Managed "Char" provider** — a curated public model catalog funded by the prepaid
  wallet; no key needed. New users are steered here rather than to a hollow BYOK
  placeholder.
- **Bring your own key** — pick a provider, paste a key, test the connection, and
  list available models. Keyless providers correctly show an empty model list.
- **OpenRouter one-click** — a PKCE OAuth flow to connect OpenRouter without
  hand-copying a key.
- **Model picker dialog** — a command-palette modal spanning all sources (recents,
  favorites, managed, saved profiles, BYOK) that switches source + model atomically.
- **Connection profiles** — saved model/connection combos with one-tap in-chat
  switching via a header switcher; favorites/pins are surfaced in the picker.

### 11. Billing & wallet

Managed inference is metered against a **prepaid micro-USD wallet**. BYOK bypasses
billing entirely (the cost lands on the user's own provider account).

- **Prepaid balance + holds** — balance minus in-flight reservations gives
  "available".
- **Pre-flight reserve gate** — a turn reserves an estimated cost, then settles or
  releases against the actual provider-reported usage, so the wallet can't be
  over-drawn mid-generation.
- **Append-only ledger** — an immutable transaction history the user can read.
- **Stripe top-ups** — checkout sessions for adding funds, with a signature-verified,
  idempotent webhook as the source of truth for credit.
- **Accurate cost accounting** — provider-reported usage (via
  `stream_options.include_usage` and non-stream usage) makes counts match the bill; a
  single pricing/commission seam keeps managed pricing consistent.

Memory extraction and summarisation are metered the same way on managed chats, and
are free on BYOK chats. Managed per-token turns bill **cost-plus** (since
2026-09-06): the provider's actual cost × 3,
never more than 1.5× the catalog estimate shown in the picker — so a cheaper host
is a cheaper reply, and a dearer one is refused rather than served. Deep dive:
[`BILLING-RESERVE-AND-REASONING.md`](../architecture/billing-reserve-and-reasoning.md).

### 12. Settings

A tabbed settings shell:

- **Prompt** — instance-wide prompt templates and model / engine defaults (admins see
  the full set, users a redacted subset).
- **Account** — email, password status, 2FA management, account deletion.
- **Billing** — the wallet UI.
- **Usage** — a personal audit log of tokens and cost estimates with filters.

### 13. Social & growth

Sign up / log in with **Discord** (auto-enabled only when credentials are
configured), with trusted account-linking on a verified email and the same
create-hook that provisions a new user. A Discord community integration threads a
live online-member count into the navbar, an invite modal, a showcase section,
empty-state nudges, and shared-link attribution on the start page.

### 14. Mobile experience

Not just responsive CSS — a distinct mobile shell. An art-led chat header
(`chat/[id]/chat-header.tsx`) with the chat history in a bottom-sheet dropdown,
long-press bottom sheets and swipe gestures for message actions, coarse-pointer
detection that swaps hover affordances for touch equivalents (e.g.
select-text-to-remember becomes a long-press action), and `dvh`-based viewport
sizing so the on-screen keyboard doesn't break the chat layout.

---

## Part II — Auth & safety

The gates that decide who gets in, who can do what, and which content is walled off.

### 15. Authentication

Email + password · Discord OAuth · forgot/reset · email verification · Turnstile
CAPTCHA · rate limiting · self-serve deletion.

Built on Better Auth: email/password with an 8-char minimum, Discord social login, a
token-based password reset (1-hour expiry, no account enumeration), optional email
verification, Cloudflare Turnstile on auth forms in production, DB-persisted per-IP
rate limiting, and self-serve account deletion (which retires rather than purges
data, leaving an admin-visible tombstone). The first registrant automatically
becomes admin. Return URLs always pass through `safeNextPath()` — open-redirect
bypasses are blocked and unit-tested.

### 16. Two-factor authentication

Full 2FA via Better Auth's twoFactor plugin: **TOTP** (authenticator app), **email
OTP** fallback, and one-time **backup codes**, with a "trust this device" option that
skips the challenge for 30 days. Discord-only accounts can enroll passwordlessly. The
`/two-factor` challenge page is a deliberate public-path exception (it has to be
reachable before a full session exists).

> **⚠️ Optional for users · required for admins.** 2FA is enforced through a single
> predicate, `twoFactorRequired()`. Every admin-check helper (`requireAdmin`,
> `withAdmin`, `isActiveAdmin`) consults it — an admin who hasn't enrolled is **not**
> treated as an active admin anywhere. This is why admin surfaces must use those
> helpers and never a hand-rolled `role === "admin"` check, which would silently skip
> the 2FA gate. This exact gap once let an un-enrolled admin write instance settings.

### 17. NSFW separation

Mature ("After Dark") content — both browsing NSFW-tagged characters and chatting
with them — is restricted to users whose stored birthdate makes them an adult. There
is **one authoritative server-side check**, `viewerIsAdult()`, which reads the
birthdate straight off the verified session — never a client-supplied age.

- Every server path that can expose NSFW content routes through it: the chat API, the
  chat room page, the `/start` clone flow, and the Discover feed.
- It **fails closed** — a logged-out viewer, or one with no or under-18 birthdate, is
  not an adult, so NSFW stays sealed unless the platform positively knows they're old
  enough.
- Logged-out visitors get a cookie-based self-confirm as a funnel, but it's never
  trusted for actually serving content.
- NSFW status is a character tag set via the admin metadata route; SFW-only is
  enforced on all server-rendered public / promotional surfaces regardless of viewer.

### 18. Per-user isolation

The defining constraint. Structured tables follow a `chat_message` isolation pattern
— a foreign key with cascade delete and no redundant `user_id`, so every row is
scoped transitively through its owner and a foreign id simply returns 404. Route
guards (`withUser` / `withAdmin`) gate *who*; zod validation via `readJsonBody` gates
*what*. A static test (`test:route-guard`) fails the build if any API route is
unguarded or any admin route skips `withAdmin`, and a dedicated isolation-test suite
proves user B can't touch user A's data.

---

## Part III — Admin features

Everything under `/admin`, gated by `requireAdmin` (which is also where 2FA
enforcement lives). Tabs: Users · Analytics · Char models · Billing · Usage.

### 19. User management

- **User table** — paginated, searchable (name / email / id), filterable
  (has-chats, online-now), and sortable (joined, name, chats, messages, tokens,
  last-active), all in raw SQL for speed, with a live "N online" counter.
- **Per-user detail** — tabs for Account (role, email-verified, joined, age/gender,
  chat count, tokens sent/received, session info: last-seen, IP, user-agent, active
  sessions), Chats, and Activity.
- **Ban / unban** — with an optional reason and expiry (days or permanent); a ban
  revokes sessions immediately and mirror-disables the linked inference account.
- **Revoke sessions** — force logout without banning.
- **Chat export** — full read-only JSON export of a user's chats, audit-logged.
- **Chat viewer** — a full-screen read-only viewer including archived/deleted chats
  and a model-switch timeline.

Admins can't ban or revoke themselves. Reading another user's data here is the one
deliberate, audited exception to the "identity from session only" rule — the target
id comes from the admin request and is gated by `withAdmin`.

### 20. Analytics dashboard

A range-selectable (7d / 30d / 90d / all) dashboard computed with SQL over
`usage_event` and `user`, rendered with dependency-free SVG charts. Four sub-tabs,
each with drill-down pages:

| Tab | Covers |
| --- | --- |
| **Overview** | Total & active users, visitors, chats, messages, tokens, cost; active-users trend; top characters. |
| **Engagement** | Visitors, page views, character opens, chats started, resume-vs-new ratio, top pages, chat-run duration histogram. |
| **Characters** | Top characters by inference volume, top model per character, audience demographics per character, per-character drill-downs. |
| **Models** | Model usage (requests / tokens / cost), initial-model distribution, mid-chat model switches, per-model drill-downs. |

Deep dive: [`features/analytics-dashboard.md`](../features/analytics-dashboard.md).

### 21. Char models catalog

The managed-inference catalog (source of truth: `char-models.yaml`) with branded
model names, all-in prices, and ordered backend routing — API keys are never exposed
to the browser. Admins can set the default model, enable/disable a model, reorder
models, reorder the backends within a model, run a live one-token health probe per
backend (persisted report + 5-minute poller), and hot-reload the config without a
process restart.

### 22. Billing & risk

- **Platform overview** — revenue in, spend, COGS / margin, outstanding wallet
  liability, daily series, and top models / characters by revenue.
- **Risk review** — negative-balance wallets (debt from chargebacks / refunds) and a
  chargeback/refund triage queue with reviewed / unreviewed state.
- **Wallet inspector + comp credit** — search any user, view balance and available,
  and apply a signed manual credit or debit with a note (an immutable ledger entry),
  with quick-amount buttons and a full expandable transaction history.

A separate cross-account **usage log** tab shows LLM usage filterable by user,
provider, and model.

### 23. Publish & moderation

Admins publish (and unpublish, reversibly) any user-owned character into the shared
public library that powers Discover, and edit a character's tags — including the
`nsfw` flag — with changes syncing to the published copy. Publish-time review is the
durable moderation control that backs up the fail-open import classifier.

---

## Part IV — Infrastructure & operations

The scaffolding that keeps the platform observable, recoverable, and deployable —
plus the tooling that supports development and content.

### 24. Error observability

Failures are reported through `report-error.ts` to a self-hosted, Sentry-compatible
**GlitchTip** instance. Before anything is reported or shown to a user,
`upstream-error.ts` classifies raw provider / inference failures into safe
categories, and `sentry-scrub.ts` redacts secrets and PII. The rule is absolute: no
raw provider or inference bodies ever reach the browser.

### 25. Backups & data

A one-archive backup (`scripts/backup.sh`) captures state: a `pg_dump -Fc` of
Postgres — which now holds the avatar blobs too (item #16) — *and* the trimmed
on-disk `data/` tree (config/seed only; the avatar trees are excluded because
they're already in the dump), plus a manifest (timestamp, git rev, file count). It
runs `pg_dump` / `pg_restore` *inside* the container so client and server versions
always match. Restore (`restore.sh`) is deliberately scratch-only — it refuses to
touch the live database or `data/`, so testing a restore can never clobber
production. See
[`operations/backups.md`](../operations/backups.md).

### 26. Deploy & migrations

App tables are Drizzle-managed migrations applied at boot; Better Auth owns its own
tables via its CLI migrate. Deployment follows a documented runbook (migrate before
boot, a gated deploy script, then a smoke test — see
[`operations/deployment.md`](../operations/deployment.md) §0).

> **⚠️ Env gotcha.** Every `NEXT_PUBLIC_*` variable must be wired as both a
> Dockerfile ARG and a compose build arg or it is silently empty in production —
> `npm run check:env` guards this.

### 27. Dev & content tooling

- **Fake-inference seam** — `CHAR_FAKE_INFERENCE` / `CHAR_FAKE_EXTRACTION` fake only
  the provider HTTP response, so the real metered debit path runs against synthetic
  replies with zero spend. Triple-contained (NODE_ENV + flag + a check:env denylist)
  so it can never ship enabled.
- **Behavioral telemetry** — a `message_sent` PostHog event plus `stats:threads`
  measure messages-per-thread and thread age; this data is what informed the
  memory-tier budgets above.
- **Offline image tooling** — CLI-only, not wired into the app: `image-director.mjs`
  is an agentic loop that renders candidate images, vision-critiques each with a VLM,
  refines the prompt, and picks the best, with a model router that escalates to an
  uncensored model for explicit content. Operator tooling for producing character
  avatars.
- **Test suites** — dozens of focused suites: `test:2fa`, `test:route-guard`,
  `test:memory`, `test:billing`, isolation tests, e2e smoke, and more. See
  [`TESTING-STRATEGY.md`](../roadmap/engineering/testing-strategy.md).

---

*Char — per-user isolation · three-tier memory · BYOK + managed inference.*
