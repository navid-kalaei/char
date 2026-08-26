# Roadmap

**Re-baselined 2026-06-28.** The original list (2026-06-03, branch `feat/discover-homepage`)
is now mostly shipped; this version replaces it with current truth. It is a **prioritization
and sequencing doc** — the *what next and in what order*. The detailed designs live in their
own docs and are linked per item; this file does not duplicate them.

The headline: **the things still on the plate (deeper memory — scene-state & promotion — tier
planning, privacy, subscription gates) are not independent projects — they are one dependency
chain plus one orthogonal axis.** Sequencing matters more than scope here, which is what this
doc fixes. (The dynamic per-chat **memory tier** — entity store + "Memory" panel — and the
lorebook binding UX have since **shipped**; see the shipped table and `../architecture/memory.md`.)

Standing constraints baked into every item (repo footguns):
- Never run `next build` while the dev server is live (shared `.next`) — verify with `npx tsc --noEmit` + `npx next lint`.
- Never kill or restart the user's running `next dev` — reuse it.
- Any new feature follows the [feature playbook](../feature-playbook.md) (auth/zod/test/docs bar).

> **Engineering (non-product) track:** the code-quality refactor program is separate — Waves 0–5
> are done; the still-open Wave 6 (test harness + finish line) is tracked in
> [code-quality-wave-6.md](../archive/code-quality/wave-6.md).

---

## Already shipped — do **not** re-propose

The 2026-06-03 list has largely landed. Verified shipped (audit 2026-06-28 + memory index):

| Was roadmap item | Status | Evidence |
|---|---|---|
| Discover homepage | ✅ shipped | `src/app/(public)/(discover)/page.tsx`, `DiscoverHero/Row/Browser` |
| Lorebook → persona injection (bug) | ✅ fixed | `mergePersonaLorebook()` `prepare-chat-turn.ts:221` |
| Database backup/restore | ✅ shipped | `docs/operations/backups.md`, one-archive backup |
| Error tracking / structured logging | ✅ shipped | Sentry→GlitchTip via `src/lib/report-error.ts` |
| Mobile chat UX | ✅ shipped | `ChatMobileShell`, responsive chat layout |
| Onboarding flow + demographics gate | ✅ shipped | `/onboarding`, age/gender gating |
| Public character library caching | ✅ shipped | `unstable_cache` 5-min in `discover-*.ts` |
| Per-user usage quotas (chat) | ✅ shipped | `src/lib/billing/chat-rate-limit.ts` (30/min, 2000/day) |
| CI + test suite | ✅ shipped | `.github/workflows/ci.yml` (tsc/lint/route-guard/vitest) |
| 2FA | ✅ shipped | Better Auth twoFactor; required for admins |
| Prepaid wallet / metering / Stripe | ✅ shipped | `docs/architecture/payments-billing.md` |
| Analytics dashboard | ✅ shipped | `/admin/analytics` (Phase 0) |
| Connection profiles / in-chat model switching | ✅ shipped | `connection-switcher.tsx`, `/api/connection/active` |
| Dynamic per-chat memory tier (entity store + "Memory" panel) | ✅ shipped | `chat_memory_entity`, `src/lib/entity-extraction/`; design → [`../architecture/memory.md`](../architecture/memory.md) |
| Model-capability-aware context budget allocator (P0) | ✅ shipped | `src/lib/prompts/context-budget.ts`, per-turn in `chat/route.ts` |
| Scene-state / presence object + presence-aware reminder (P1+P2) | ✅ shipped (2026-07-16) | `chat_scene_state`, scene ride-along in `src/lib/entity-extraction/`, `composer.scene` + `ABSENCE_DIRECTIVE` in the composer; → [`../architecture/memory.md`](../architecture/memory.md) §6 |
| Promotion: entity → character card (P5) | ✅ shipped | `promoteEntity` (`chat-memory-entities.ts`), `POST …/memory/[entityId]/promote`, drawer "save as character" |

**Still genuinely open from the old list (verified 2026-06-28):** **library** search (#8 — *chat*
search is already built in `chats-view.tsx:36`; only the character **library** has none),
character **PNG card export** (#12 — public viewing via `/start/[id]` exists; export is partial),
group chats (#13 — not built; folded into the memory plan below as §5 Layer 3).

---

## The strategic picture (read this before picking)

Everything left clusters into **two axes**, and the first one is a strict chain:

### Axis 1 — Memory depth (a dependency chain). The product's retention engine.
Source of truth: [`memory-and-dynamic-characters.md`](../archive/memory/memory-and-dynamic-characters.md) §9.

```
[P0] Budget allocator ──┬──> [P2] Scene-state + presence ──> [P3] Entity store ──> [P4] Memory UX ──> [P5] Promotion
  (model-aware budget)   │         (the real fix)            (self-writing lore)   (invisible panel)  (entity→card)
                         └──> [P6] Subscription TIERS  (a tier == one number: the context window)
[P1] Quick wins (summariser hardening + presence-aware reminder) ride alongside P0.
[P8] Group / narrator mode is the large follow-on (also fixes "go talk to someone else").
```

The **budget allocator (P0) is the root of the whole tree.** Three of the items you're juggling
collapse onto it:
- **Memory** — §3 names the fixed 8 192-token budget as *root cause #1*; characters forget
  because the window is tiny. Nothing downstream matters until it opens up.
- **Tier planning** — §12.2: the allocator makes a plan tier *essentially one number* (Free 8k /
  Plus 32k / Premium 128k). You cannot implement tiers cleanly without it.
- **Lorebook** — the "invisible Memory" UX (P4) is just the entity store (P3) given a face, and
  the entity store needs a budget to inject into.

### Axis 2 — Privacy (orthogonal). A second revenue axis layered on top.
Source: [`pricing.md`](monetization/pricing.md) + `memory-and-dynamic-characters.md` §12.10. The Privacy Pack
and Incognito mode gate *on top of* the tier/billing system, so they sequence **after** P6.

### Axis 3 — Generative content (a mostly-parallel track). Imagery + AI authoring.
Source: [`image-storage-and-moderation.md`](image-storage-and-moderation.md) + the existing
`scripts/` pipeline (`promptgen` → `novita-image` → `image-director`). Two product features —
**in-app image generation** (scene/portrait/per-message) and an **AI-assisted character creator**
— both currently exist only as CLI scripts. They run *parallel* to the memory chain, with two real
couplings: (a) anything that shows a generated image is gated behind **image storage + moderation**
(CSAM scanning is a launch blocker, `image-storage-and-moderation.md` P0); (b) "consistent
character look" deepens once the entity store (P3) exists for appearance continuity (§10.13).

### Gates
The auth/route/onboarding gates are already shipped and documented (`auth.md` §13). The only
"gates" still to build are **subscription gates** (enforce a plan's window/feature flags), which
are part of P6 — not separate work.

---

## Priorities

Ranked. P0–P1 are the foundation + same-day wins; P2–P5 are the durable memory upgrade and are
**one project**; P6–P7 are monetization; P8 is the large follow-on. Smaller independent wins can
slot in anytime.

### P0 — Model-capability-aware context budget allocator  ⭐ foundation ✅ shipped
Replace the fixed `maxContextTokens = 8192` (`settings.ts:238`) with a per-request allocator that
derives the input budget from the **current** model's real context length `C` and output cap
`O_max`, recomputed every turn (because of in-chat model switching). Drive summary length and
keep-recent off the budget, not fixed counts; add graceful degradation when even the fixed block
won't fit. **Partial groundwork exists** — output-reserve clamping (`clampCompletionTokens`) and
per-model `C` (`usage-pricing.ts`), and a per-model reasoning-reserve multiplier
(`char-models.yaml`) — so this is wiring the *input-budget* half, not greenfield.
- **Why first:** biggest single quality win (stops forgetting) *and* the mechanism every other
  item depends on. Independently shippable and valuable before any tier exists.
- **Design:** memory doc §3.1, §3.2. **Verify:** planted-fact recall across a model switch.
  **Shipped:** `src/lib/prompts/context-budget.ts` (pure allocator), wired in `chat/route.ts`
  (recomputed per turn), `prompt-composer.ts` (split + §3.2 degradation), summary/keep-recent
  driven off budget in `chat-summarisation.ts` + `summariser.ts`; tests `npm run test:context-budget`.

### P1 — Presence-aware continuity reminder ✅ shipped (2026-07-16, with P2)
The continuity reminder is **conditional on character presence** + a perception rule
(§5 Layer 1): present → `CONTINUITY_REMINDER + PERCEPTION_RULE`; absent →
`ABSENCE_DIRECTIVE` (narrate, never refuse); no tracked scene → the old static bytes.
- **Shipped:** `src/lib/prompts/composer.ts` (the three strings, byte-pinned in
  `test:context-budget`), presence branch in `prompt-composer.ts` `computeFixedTokens`.

### P2 — Scene-state / presence object  ⭐ ✅ shipped (2026-07-16)
A small, structured, always-injected state block (location / time / present / in-progress)
with a presence gate so an off-screen character stops replying. Kills **both** failure modes
(unwanted reset *and* unwanted off-screen persistence).
- **Design:** memory doc §4, §5 Layer 2. **Shipped:** seq-keyed `chat_scene_state`
  snapshots (migration 0016) maintained by the SAME extraction pass (no extra model
  call), injected as the must-send clamped `composer.scene` block; manual override via
  the Memory drawer's Scene section + present/away chips + the `(scene: …)` verb.
  Architecture: [`../architecture/memory.md`](../architecture/memory.md) §6; tests
  `test:memory` scenario T + `test:composer-degradation` §14. **Residual (out of
  scope):** the §4.1 active-scene pointer + write-back-on-exit, inferred scene-change
  classification.

### P3 — Dynamic entity store + extraction (self-writing lorebook)  ⭐ ✅ shipped (2026-06-29)
Per-chat entity registry (characters/locations/facts) written by a cloned-summariser extraction
pass, injected via the **existing** `selectEntries()` engine unchanged, with minimum rehydration on
re-entry. **This is the lorebook fix** — the engine is good; this makes it write itself.
**Built without P2** (the entity store / extraction / `selectEntries()` injection don't need
scene-state; the active-scene pointer + presence gate stay in P2/P8). The **Tier-A safety items are
folded in** (memory doc §10.1–10.4): memory-tier invalidation/rollback on edit/swipe/regenerate/
truncate, NSFW-safe refusal handling, an eval harness (planted fact + state mutation), and
untrusted-data treatment (auto-written memory injects only as labeled world-info, never a directive).
- **Design:** memory doc §6, §4.1, §10 Tier A. **Shipped:** `src/lib/memory/chat-memory-entities.ts` +
  `entity-extraction.ts`, `chat_memory_entity` table, wired in `prepare-chat-turn.ts` (injection)
  + `chat/route.ts` (post-reply extraction); architecture in
  [`memory.md`](../architecture/memory.md); tests `npm run test:memory`. **Decision (signed off):**
  extraction cadence is **per-turn by default**, made a setting (`memoryExtractionEveryNTurns`).

### P4 — "Memory" panel + bind-from-character (the invisible lorebook UX) ✅ SHIPPED
**Manual surface shipped (2026-06-29):** lorebook **attach/create on the character editor**
("Lore" section), `/lorebooks` reframed relationship-first + demoted to advanced manager, an
in-app 3-paths explainer, the raw keyword editor tucked behind an **Advanced** disclosure, and
the dead `world` field relabeled import-only. The historical persona-linked-injection bug was
verified at runtime and closed. **The plain-language "Memory" panel shipped (2026-06-29):** a
right-side Memory drawer ("Cast / Places / Facts" with pin / edit / forget + save-as-character),
plus three capture entry points — per-message "Remember this", conversational `(remember: …)` /
`(forget: …)`, and desktop select-text — backed by the P3 entity store.
- **Design:** memory doc §7, §7.0 (✅ manual surface), §7 Tier 1–3 (✅ panel). Architecture:
  [`memory.md`](../architecture/memory.md) §4. Market validation in §7.8.

### P5 — Promotion: emergent entity → saved character card ✅ shipped (with P4)
"Save as a real character" materializes a matured dynamic entity through the existing
character-create pipeline. **Shipped** as part of the Memory panel build (this entry was
stale): `promoteEntity` (`src/lib/memory/chat-memory-entities.ts`) →
`POST /api/chat-sessions/[chatId]/memory/[entityId]/promote`, the drawer's
"save as character" action on Cast, one-directional `promotedTo` marker.

### P6 — Subscription tiers (Free / Plus / Premium)  — monetization
Implement the plan layer: Stripe subscription rail (alongside the existing µUSD wallet), the tier
data model, and the **subscription gates** that enforce each plan's context window (P0 makes this
one number) + feature flags (recall, entity store, cross-chat, revision depth). Two-rail billing:
subscription = memory, wallet = inference (BYOK pays the platform fee too).
- **Can start once P0 lands** (doesn't need P2–P5 to ship, but its *value* deepens as they do).
- **Design:** [`pricing.md`](monetization/pricing.md) + memory doc §12. Numbers are market-anchored estimates;
  validate COGS from `char-models.yaml` × `stats:threads` and conversion from `/admin/analytics`
  before committing.

### P7 — Privacy Pack + Incognito (second revenue axis)
Add-on, not a price hike: zero-retention/ephemeral chats, hide/PIN-lock, anon + crypto pay,
priority hard-delete. Incognito = a deliberate zero-DB session (metering only). **Depends on P6**
(billing/add-on plumbing) and must respect the E2E-vs-server-side-memory tension.
- **Design:** pricing.md (Privacy Pack, Incognito) + memory doc §12.10. Note the
  `current-user.ts` "FUTURE privacy feature" hook + the planned 2FA-required cohort.

### P8 — Group / narrator mode (large follow-on)
Multi-character rooms + speaker selection — also what "go talk to someone else" actually needs
(memory doc §5 Layer 3). Big enough to deserve its own design doc first. **Depends on P2** (presence).

---

## Generative track (Axis 3 — runs parallel to the chain)

A separate track. Its internal order is fixed by the moderation prerequisite; its rank *relative
to* P6/P7 is a manager call (these are engagement/creation features, not the retention chain).

### GEN-0 — Image storage + moderation  ⭐ prerequisite for everything image
Wire generated images into the app's storage layer and stand up moderation. **CSAM hash-match +
classifier on every stored image is a launch blocker** — no generated image may reach a user
without it. Also: re-encode/strip metadata on uploads, and an object-storage abstraction for when
this goes multi-host. This already has its own design doc — **don't duplicate it; execute it.**
- **Design:** [`image-storage-and-moderation.md`](image-storage-and-moderation.md) (P0 moderation,
  P1 re-encode, P2 object storage, P3 hardening). Today generated images are CLI-only and unstored.
- **Blocks:** GEN-1 and the avatar half of GEN-2.

### GEN-1 — In-app image generation (scene · portrait · per-message) — PARTIAL (audit 2026-08-22)
> **Surface 1 SHIPPED** as the `/studio` chat-driven image studio + creator avatar
> generation (`src/lib/studio/`, `src/lib/images/`) — metered, moderated
> (`image_screen`), priced. **Surfaces 2 (in-chat scene) and 3 (per-message
> illustration) remain open**; the chat panel only links out to the studio.
Productize the existing `scripts/` pipeline into the app: a server route + UI that generates images,
with a **consistent character look** (decision: lock appearance, don't free-prompt). Huge reuse —
`promptgen` already extracts appearance + setting + current-moment + visual-continuity into
POSITIVE/NEGATIVE prompts; `novita-image` does txt2img; `image-director` is the quality loop.
Sequence the three surfaces (all three requested):
1. **Character portraits / avatars** — simplest (single subject), and it feeds GEN-2's avatar step.
2. **In-chat scene images** — illustrate the current moment; richer once scene-state (P2) supplies
   location + who's present (until then, prompt from the recent transcript, as `promptgen` already does).
3. **Per-message illustration** — on-demand illustrate a specific reply.
- **Consistency:** persist a canonical appearance descriptor (from the card, later the entity store
  §10.13) + a seed/reference so the same character renders consistently everywhere. Mechanism
  (seed vs reference-image/IP-adapter vs description-only) is an open decision below.
- **Depends on:** GEN-0 (storage + moderation). Scene quality improves with P2/P3.

### GEN-2 — AI-assisted character creator ("describe it → I'll build it") ✅ SHIPPED (audit 2026-08-22)
> Shipped as **Character Creator v2** (`/ideas` tree, `src/lib/characters/creator-build.ts`:
> blueprint → profile ∥ opening ∥ voice ∥ lore + auto portrait; 12 `creator_build_*`
> tasks). The "server-side text-generation helper — none exists today" line below is
> obsolete: `runTask` is that helper. Kept for design rationale.
User describes what they want; the AI proposes an **avatar, description/personality, lorebook
entries, and a first message**, the user **reviews/regenerates/edits each part** (chosen flow), then
the character + linked lorebook are created. Extends the existing manual creator at `/characters/new`.
- **Needs:** a small **server-side text-generation helper** — none exists today (chat inference is
  coupled to the chat route; scripts call OpenRouter directly). Build a minimal authoring-gen lib
  reusing `secrets.ts` / `providers.ts`.
- **Avatar step reuses GEN-1** (so that part inherits the GEN-0 moderation prereq); the text parts
  (description, lorebook, first message) don't need image infra and can land first.
- **Lorebook output** targets the existing lorebook tables now; upgrades naturally to the entity
  store (P3/P4) later. **Largely independent of the memory chain — can run in parallel.**
- **Open:** generate the lorebook as classic keyword entries vs the new "Memory" shape (ties to P4).

---

## Smaller independent wins (slot in anytime, not on the chain)

- **Chat summaries on public pages** (owner idea, 2026-07-28 — rough, unscoped) — surface an AI-written
  summary/blurb of a chat on the character page (and/or the `/s/[id]` story page / published-chat
  shelves) so browsers can tell what a story is about without reading it. ⚠ The existing rolling
  `chat.summary` is **private working memory** (built from the whole history for prompt compression —
  memory-pipeline.md Part 2) and must never be published as-is; a public blurb needs its own
  generation over the *frozen public transcript* at publish time, through `publish_screen` like every
  other published text. Natural build moment: community slice 5 (`/c/[id]` shelves) or as a
  published-chat enhancement after 4b.
- **PNG character-card export** (old #12) — public viewing exists via `/start/[id]`; finish with v3-card PNG download for owners (turns users into a distribution channel).
- **Reaper for never-used public clones + draft chats** (noted 2026-08-03, discover click-model
  review) — every Discover body-tap runs `clonePublicCharacter()`
  (`src/lib/characters/public-library.ts`) and then `getOrCreateActiveChat` on arrival, so
  exploratory browsing accumulates `public`-sourced lineages and zero-user-turn chats without
  bound. **Not a UX bug** — the display layer already hides them ("Jump back in" and `/chats`
  both require a real user turn) and the clone is a reference (no blob copy), so this is pure
  row hygiene. The deliberate fix is an eventual prune, not deferring the clone (chatting
  against un-owned cards would fork the one user-scoped ownership model): e.g. delete
  un-edited `public`-sourced lineages whose chats all have zero user turns after ~90 days,
  chats included. Build it when a cron/maintenance home exists; don't invent one for this.
- **BYOK / per-user embeddings** — intentionally *not* prioritized; external embedders refuse NSFW and ship private chats to third parties. Keep embeddings local/self-hosted (memory doc §11.4).
- **Provider prompt caching for cheaper COGS** (owner idea, 2026-08-05, unscoped) — chat
  prompts re-send a mostly-stable prefix every turn; providers' caching mechanisms
  (e.g. Anthropic prompt caching, OpenAI automatic caching) discount cached input tokens.
  Wire it into the inference layer and the margin math (`char-models.yaml` pricing) so the
  discount reaches our COGS.
- **Auto-moderation on report, batched offline** (owner idea, 2026-08-05, unscoped) — a
  content report could trigger automatic moderation (LLM screen of the reported content)
  immediately on submission, but processed as an offline/batch job rather than in-request —
  feeds the existing 7b moderation queue instead of waiting for a human first pass.
- **Character design studio — needs a real review** (2026-08-05) — the character design
  studio hasn't had a proper design/QA review pass; do one (e.g. `/design-review` + browse
  pass) before building on it.
- **Share buttons — manual browser test + Discord announce** (2026-08-05) — the share
  buttons (community slice 8) still need a manual cross-browser test (clipboard, native
  share sheet, OG previews). Related idea: automate announcing newly published content to
  Discord.
- **Telegram platform** (owner idea, 2026-08-05, unscoped) — add Telegram alongside
  Discord (login and/or announce/share surface — scope TBD).
- **Mobile view validation — all pages** (2026-08-05) — systematically validate every
  page's mobile viewport (not just chat, which had its own pass); a browse-driven sweep
  across the route list.
- **User discovery page** (owner idea, 2026-08-19, unscoped) — users/creators are not
  discoverable: `/u/[handle]` profiles exist (community slice 1b) but the only ways in are
  attribution chips and direct links — there is no browse/index surface listing users.
  Design a page for finding creators (directory/leaderboard/search — scope TBD). Respect
  the community privacy rules when scoping (e.g. favorites privacy, k-anonymity in ranking
  signals); only surface users with public output, not every account.
- **Blog** (owner idea, 2026-08-05, unscoped) — a public blog (announcements, SEO,
  feature write-ups).
- **Guidelines & best practices** (owner idea, 2026-08-05, unscoped) — published
  guidelines and best-practices content (e.g. community/content guidelines, character-
  creation best practices). Overlaps the legal doc's policy items (real-person-likeness,
  AUP) — link, don't duplicate, when scoped.

---

## Open decisions for the manager (these gate the plan, not the code)

1. **Extraction cadence** (P3) — per-turn (responsive, ~20× cost) vs every-N (cheap). Dominates memory COGS (pricing §12.8). Recommended start: per-turn on a cheap model over the recent slice.
2. **Tier numbers & launch A/B** (P6) — Plus $9.99 vs $7.99; pure-prepaid vs bounded allowance. Validate before committing (pricing.md "Make it real").
3. **Incognito's home** (P7) — free toggle vs Premium-only vs bundled with Privacy Pack (pricing.md, decision pending).
4. **Memory cost ownership** (P3/P6) — who pays for memory LLM calls: bundled into the subscription (recommended, §12.1) vs metered to the wallet. *Sub-decision settled (2026-07-04): a **detected refusal** (zero-value extraction) is **absorbed as platform COGS** — never billed to the user/BYOK key — capped by a per-chat circuit-breaker. See memory-extraction-improvements §7.*
5. **Generation cost ownership** (GEN-1/GEN-2) — image gen and AI authoring are real GPU/LLM spend. Meter to the µUSD wallet, give each tier an included allowance, or both? (Parallels decision 4.)
6. **Image consistency mechanism** (GEN-1) — fixed seed vs reference-image/IP-adapter vs description-only — how to actually "lock the look." Technical, can be decided at build time.
7. **Production image provider** (GEN-0/GEN-1) — Novita is what the scripts use; confirm it (or alternative) for the in-app path, and confirm the CSAM-scanning vendor/flow for GEN-0.
8. **Generated-lorebook shape** (GEN-2) — emit classic keyword entries now, or wait and emit the new "Memory" entity shape (couples GEN-2 to P4).
