# Task → Model → Route — program record (2026-08-16/17)

One-sitting implementation record of the catalog/task/binding refactor, the
margin-alerting fixes, and their verification. Companion docs:
`docs/architecture/prompts.md` §"Task→model bindings + BYOK" (the living
architecture), `docs/operations/margin-integrity-remaining-work.md` (items
C2/C3/C10/C11/C12 closed here), CLAUDE.md security rule 10 (the new invariant).

## 1. Why

The product brainstorm (owner + agent, 2026-08-16) landed on a target
architecture: **task → model → route**, replacing the old conflation where a
catalog id like `char-prime` was simultaneously a task role, a model identity,
and a price. The load-bearing decisions:

- **Selection is task-scoped; the choice within a task is a real, verbatim-named
  model with its own price.** No pools, no silent routing, no tiers — no two
  catalog models are honest substitutes today, and this niche has community
  trauma around silent model swaps.
- **Price attaches to the pick; disclosure attaches to the serve.** Whatever the
  user picked has ONE price; whatever actually served is recorded.
- **Routes (backends) within a model must serve the same weights** — a route is
  a substitute serving path, never a substitute model. Provider prefs are
  backend-scoped (the char_generator prototype proved global prefs break the
  moment two models coexist).
- **Generation may be BYOK; judgment never.** Internal tasks (the screens) never
  resolve through user bindings or user keys.
- **No quality judge.** The prototype's judge stack never earned gating rights
  (0-label calibration corpus); the interactive product's users ARE the judge.
  The compliance screens stay, fail-closed.
- Provider content policy is a **compliance surface**: adult traffic must never
  ride an SFW-only provider (OpenAI/Anthropic/Google/Azure), not even as a
  forgotten priority-3 fallback — that is an account-ban risk.

Owner decisions for scope: picker UI for **nominees only** (wands are bindable
via the API; their picker UI is a follow-on), **BYOK included now**, margin
alerts **fix the existing Discord channel** (no new webhook), keep existing
catalog ids, keep the image catalog separate, leave `extractionModelId` as-is.

## 2. What shipped

### Phase 1 — Provider policy + model capabilities
- `ProviderDef.contentPolicy: "adult_ok" | "sfw_only"` (absent = unverified =
  NOT adult-safe, fail closed). Verified `adult_ok`: openrouter, custom;
  explicit `sfw_only`: openai, claude, makersuite, azure_openai.
  (`src/lib/connection/providers.ts`)
- `CharModel.content: "adult" | "clean"` (default `"adult"`) and
  `CharModel.vision` (explicit vision capability). (`billing/char-catalog.ts`)
- `CharBackend.providerPrefs` (`OpenRouterProviderPrefs`: order / quantizations /
  allowFallbacks) — per-backend override of the global `MANAGED_PROVIDER_ORDER`
  pin, wired through `BuildModelOptions` at both managed call sites
  (`inference/provider.ts`, `inference/chat-inference.ts`,
  `prompts/task-executor.ts`).
- `check:catalog` new ERRORs: adult model with a backend on a non-adult_ok
  provider; `vision:true` contradicted by OpenRouter `input_modalities`.
  The example catalog's OpenAI-direct fallback (exactly the leak) was removed
  and the template documents the rule. (`scripts/check-catalog.mjs`,
  `data/char-models.example.yaml`)

### Phase 2 — Task registry metadata
- `TaskDef.userSelectable` / `TaskDef.byok` — **code-only** flags (they decide
  whether the executor skips the wallet; never admin/DB-editable). Wands + the
  three `image_prompt_*` tasks: selectable + byok. `creator_suggestion`:
  selectable, managed-only. Screens/studio/builds: neither.
  (`src/lib/prompts/tasks.ts`)
- Committed flag snapshot + invariants (`byok ⇒ userSelectable ∧ ¬internal`;
  screens never bindable) in `task-model-pins.test.ts`.
- Eligibility is DERIVED, never a parallel list: per-token tasks offer the
  public chat menu (enabled + showToUsers); the nominee task offers the keys of
  its flat-price map.

### Phase 3 — Bindings, binding API, nominee pricing + picker
- `AppSettings.taskBindings: Record<task, {source, model}>` — same `ModelRef`
  shape as chat, shape-only validation in the shared schema (task-name validity
  enforced at the write route and the resolver, keeping the heavy task registry
  out of client bundles). (`settings/settings-schema.ts`; `ROUTING_FIELDS`
  single-sourced there and reused by `/api/connection/active`)
- `src/lib/prompts/task-binding.ts` — the ONE resolver: user binding (if
  selectable + eligible + enabled/keyed) → admin pin → pin's fallbacks; a stale
  binding DEGRADES to the pin, never breaks a pipeline. Also
  `eligibleTaskModels`, `connectionForByok`, `BYOK_RUN_MODEL_PREFIX`.
- `GET/PUT /api/tasks/binding` — the one writer of bindings; validates task
  name, selectability, managed eligibility, BYOK provider + stored key; GET
  returns choices (verbatim names + per-1M or flat prices) and `defaultModelId`
  so the picker can mark the admin default honestly.
  (`src/app/api/tasks/binding/route.ts`, schemas in `lib/validators.ts`)
- Executor re-bind: resolution happens BEFORE entitlement (a resolved-BYOK run
  skips the managed-only gate; everything else gates as before); a bound chain
  reserves at the **priciest chain member** (bound → pin fallback can cross
  prices; the hold must cover the settle). (`prompts/task-executor.ts`)
- Nominee per-model flat prices: `SUGGESTION_PRICES_MICRO` in
  `characters/creator-schema.ts` — map membership IS the eligibility list; every
  entry asserted ≥ cost × `MARGIN_TARGET` and ≤ the accident ceiling by the
  drift-guard test. `creator_deal` gained `model_id` + `price_micro`, **frozen
  at enqueue** — quote shown = price settled, whatever the map/catalog says
  later; a model disabled mid-queue runs the pin at the frozen price.
  `creatorDealEstimate` and `readDealEstimate` quote from the binding, so the
  Spark button and the freeze can never disagree.
- Picker UI: "WRITTEN BY" pill row on the Spark screen
  (`app/(app)/characters/new/creator-spark.tsx`) — verbatim model names with
  per-card prices on the same pill; picking the admin default CLEARS the
  binding; failed-load renders an explicit notice (rule 13), never silence.

### Phase 4 — BYOK through runTask
- `callModelByok` — the summariser's proven BYOK shape (user's connection +
  stored secret via `readSecretValue`, NO managed routing pin, no failover);
  response-parsing tail shared with the managed `callModel`
  (`parseInferenceResponse`).
- BYOK runs: skip entitlement + reserve + settle (zero wallet rows by
  construction — the settle block was already `if (reserveId)`-gated); rate
  limit stays; render/caps/output-contract/claim-idempotency/failure
  classification all unchanged. Run rows: `byok:<source>/<model>` prefix,
  `costMicro` NULL (never a $0 "managed" run). Usage rows: the user's provider,
  no credential named.

### Phase 5 — Per-serve attribution (closed C2)
- `usage_event` + `task`, `served_model`, `served_credential` (migration 0054).
  Written by: the task executor (managed + BYOK), all five internal callers
  (image screen, publish screen, studio opener, creator deal, creator build —
  each also names its task), and the chat route (the served backend attempt).
- Wire twin updated in `lib/validators.ts` UsageRowSchema (rule 11).

### Phase 6 — Snapshot-at-enqueue (closed C11's plumbing half)
- `creator_build.price_micro` (migration 0055) frozen at enqueue, RE-frozen on a
  re-charging retry; all four money sites read the row via `buildPriceMicro()`.
  Per-tier build pricing is now a pricing decision, not a plumbing project.

### Phase 7 — Cost monitoring + Discord alert fixes
- **C10 closed**: `discordAnomalyMessage` facts line now renders the margin
  shape — model/task/product, window, ratio (+ cash ratio), rev/cogs,
  `bleeding $X/day` — plus `externalId` added to the ref candidates (a live
  `settled_uncredited` alert arrived ref-less during verification).
- **C3 closed**: `postDiscordBilling` failures surface (console + Sentry via a
  scope that can never recurse into another Discord post).
- **C12 (found + fixed)**: the platform-COGS spike alarm double-counted creator
  deal/build spend (their `kind='task'` usage rows have NULL dedup keys but
  their COGS ALSO settles into the ledger). Root fix: an explicit
  money-classification of every LLM task (`LEDGER_COVERED_TASKS` /
  `PLATFORM_ONLY_TASKS` / `USER_METERED_TASKS` in `platform-cogs-watch.ts`) —
  a guard test fails whenever a new task is left unclassified.
- Deliberately NOT done: grouping the realized sweep by task — it would dilute
  per-group volume under `MIN_ALERT_VOLUME_MICRO` and silence alerts that fire
  today (rationale recorded in remaining-work.md).
- Stale `MARGIN_WARN = 1.5×` prose corrected (code says 2.0).

### Phase 8 — Validation, guards, docs
- `/api/health` reports `prompts.ineligible` (screen pins lacking
  vision+structuredOutput → screens would 400 and fail image generation
  CLOSED); `scripts/smoke-release.mjs` gates the deploy on it.
- `check:catalog` validates the code-shipped `TASK_SEEDS` pins against the
  candidate YAML (missing seed model = ERROR — the exact way nightly CI once
  broke; screen-pin capability = ERROR; dead fallback = WARN).
- Docs: `docs/architecture/prompts.md` new section; CLAUDE.md security rule 10;
  `margin-integrity-remaining-work.md` items closed; example YAML comments.

### Migrations
| # | Change | Down |
|---|--------|------|
| 0053 | `creator_deal` + `model_id`, `price_micro` | drops both (queued rows revert to pin/constant — undercharge, never overcharge) |
| 0054 | `usage_event` + `task`, `served_model`, `served_credential` | drops (observational only) |
| 0055 | `creator_build` + `price_micro` | drops (in-flight settles finish from the durable anchor) |

All additive, checksummed, applied to the dev DB.

## 3. Bugs found and fixed along the way

1. **Platform-COGS double-count** (pre-existing) — creator spend counted in both
   sweep legs. Fixed via task money-classification (C12 above).
2. **Aion-2.0 nominee dealing broken** (new-feature bug, caught by the browser
   pass): `generateConcept` hardcoded `disableReasoning: true`; aion-2.0
   hard-rejects it ("Reasoning is mandatory for this endpoint"). With nominees
   now user-bindable to char-prime, every card failed. Fix: try-with-disable →
   retry-once-without with the catalog's reasoning headroom on the cap — glm
   keeps its measured-better path, aion-class endpoints self-heal, no new
   config. (`creator-deal.ts`)
3. **char-prime nominee price was wrong** — the provisional 4,200µ (from a 2×
   cost guess) measured at only **1.83×** once a real deal ran: aion's mandatory
   reasoning makes a card cost ~2,294µ, not 1,376µ. Repriced to **6,900µ**
   (3.01× the measured mean of a real 6-card deal, per-card provider-reported
   cost $0.000787–$0.003169). Frozen pre-reprice hands keep their quote by
   design.
4. **`connection-seed` suite broken on lived-in dev DBs** (pre-existing) — it
   pinned `CHAR_MODELS_CONFIG` to a fixture but never `CHAR_CATALOG_SOURCE=file`,
   so the stored Postgres catalog overrode it. One-line fix (the task-exec
   suite's existing pattern). 10/10 now.
5. **Drift alerts arrived without their ref** — `externalId` wasn't a ref
   candidate in the Discord facts line (seen live). Fixed.

## 4. Verification

**Static/unit**: `npm run typecheck` (both projects) · `npm run lint` · vitest
**715/715** (incl. new: resolver 16, flag snapshot 7, cogs classification,
price-band drift over the map, C10 message body, taskBindings normalize) ·
`test:guards` 56 · `test:route-guard` 150.

**DB suites** (real Postgres, fake-inference seam): `test:task-exec` **67**
(13 new: bound model serves + bills at its price; stale binding degrades to
pin; BYOK = zero wallet rows + prefixed run row + attributed usage; entitlement
inversion holds; cross-user isolation — A's binding + key never touch B) ·
`test:creator-suggest` **63** (freeze test: bound model + per-model price frozen
at enqueue, settles at the frozen price, mid-queue rebind ignored) ·
`test:creator-build` 122 · `test:billing:margin` 22 (executes the new SQL) ·
`test:connection-seed` 10 · `test:db-residue` clean.

**Live-fire** (owner-approved, 2026-08-17):
- **Real BYOK run** on the owner's OpenRouter key: real generation in 2.1s,
  provider-reported cost $0.000023 on the user's key, zero wallet rows, full
  attribution.
- **Discord**: two synthetic C10 messages posted and eyeballed (facts lines
  render model/window/ratio/rev/cogs/bleed); a deliberate 404 proved C3's
  visibility. Bonus: the temporary dev server's REAL watchers fired too — the
  weekly heartbeat, a genuine `settled_uncredited` $30 test-mode Stripe session
  (verified: no local topup row — dev residue, but exactly the production
  incident class the watcher exists for), and a genuine `realized-margin-thin`
  for creator_build at 1.99× (old 2×-era rows still dominating the 7d window;
  self-resolves).
- **Browser pass** (isolated dev server :3210, QA account): picker renders with
  verbatim names + prices, admin default marked, zero console errors; switching
  models PUTs the binding and the deal button re-quotes FROM THE SERVER
  ($0.0126 → $0.0414 at cap 6); selection survives reload; a REAL 6-card deal
  on the char-prime binding dealt 6/6, billed exactly the frozen 4,200µ/card,
  with per-card `served_model`/`served_credential` attribution. QA data cleaned
  up afterward (ideas deleted, charges refunded, binding cleared).

## 5. Open follow-ups

- Wand-task picker UI (wands are bindable via `PUT /api/tasks/binding` today).
- `creator_suggestion` BYOK — deliberately excluded (flat-priced platform
  pipeline; BYOK would zero-bill it).
- Per-tier build pricing (the freeze made it possible; the pricing decision is
  C11's remaining half).
- `extractionModelId` unification into a task default (deliberately deferred).
- The staging/prod rollout items in `margin-integrity-remaining-work.md` §1–2
  (operational, unchanged by this program).
- BYOK reasoning models get the flat task timeout (no reserve multiplier for a
  user's own model) — may fail as `timeout`; picker copy should say so when the
  wand picker ships.
