# LLM task-prompt management — requirements & decision register

> **ARCHIVED 2026-08-22 — the program shipped; kept as the decision register.**
> All §0 decisions are implemented. Open residue moved to `docs/BACKLOG.md`:
> R17's boot-time compat check, 5 never-built catalog tasks (persona, tags,
> impersonate, responder picker, chat title), gate T8 (judge-refusal story),
> expansions E1–E8. One post-doc drift: `TaskDef.byok` task-bindings
> (`src/lib/prompts/task-binding.ts`, 2026-08-16) qualify R10/D13/D14 — a BYOK
> task run touches no wallet. Current truth: `docs/architecture/prompts.md`.

Status: **DECISIONS CONFIRMED** (2026-07-17 — see §0 for the resolution of record;
the per-decision `Status:` fields in §4 are historical). This document
captures WHAT the prompt-management system must do and WHICH architectural
decisions the owner must make before build. The companion
[`prompt-store.md`](./prompt-store.md) is a draft design embodying the
recommended option for each decision; confirm or override the decisions here
first, then finalize that design.

Lineage: [`prompt-observability.md`](./prompt-observability.md) decided
against adopting an external platform when the requirement was observability
only and new infrastructure was off the table. Both premises have changed —
the requirement is now full runtime prompt management, new infrastructure is
permitted, and the build-vs-adopt decision is **reopened** (D1): this document
describes the *service capabilities* needed so the owner can research and
select the best platform, with the in-house build (`prompt-store.md`) as the
fully-specified alternative to compare against.

**End goal:** a clean, maintainable, traceable, stable architecture and
platform. Decisions below optimize for that — existing code and patterns may
change where it serves that goal.

---

## 0. Confirmed decisions & build order (2026-07-17) — RESOLUTION OF RECORD

Reviewed via `/plan-ceo-review` → `/plan-eng-review` → `/plan-design-review` (all
cleared) plus an independent adversarial pass. **This section is authoritative;** the
per-decision `Status:` fields in §4 are kept for history but are superseded here.

### Confirmed / overridden decisions
- **D1 = ADOPT** an external, **self-hosted** prompt-management/observability platform
  (owner override of the in-house recommendation). [`prompt-store.md`](./prompt-store.md)
  remains the **Plan-B** build option and is the source of the app-side spine that is
  built regardless of which platform is chosen.
- **D14 = METERED FROM CLICK 1** (owner): every task call debits the prepaid wallet
  (reserve/settle); **no free tier**. R10 entitlement = managed access **AND** wallet
  balance > 0.
- **Sequencing = SEQUENCE THE CATHEDRAL.** The expansions (E1–E8, below) are the target
  vision but are **CONTINGENT + trigger-gated — NOT part of the v1 build.**
- **Residency = self-host, full-fidelity traces.** All bodies (task artifacts,
  impersonate transcript, memory-tier I/O) stored raw inside self-hosted infra. Therefore
  the platform must be self-hostable; its datastore is a second intimate-content corpus
  (D10 retention + R23 backup + R15 access-audit enforced **inside the platform**); and
  **per-user trace cascade-delete (R15b) is a HARD platform-selection disqualifier.**
- **System of record (eng) = POSTGRES.** `llm_task_run` is authoritative for outcome,
  billing, isolation, and cascade-delete; the platform trace is a **derived, rebuildable**
  view. Platform loss = degraded dashboard, not data loss.
- **Platform seam (eng) = full `PromptPlatform` adapter** with a `FakePlatform` test
  double; the v1 interface is `getActive` + `writeTrace` **only** (add search/eval/assign
  methods when those expansions unlock). The platform SDK is imported in exactly one module.
- **Recommended options confirmed:** D2 (b), D3 (b), D4 (a), D5 (a), D6 (b), D7 (b),
  D9 (b for v1; the "test run" of (c) is gated), D10 (c), D11 (a), D12 (a), D13 (a),
  D16 (b), D17 (a). **D8 = (a) sequential for v1** (A/B is expansion E2, gated). **D15:**
  add the nullable rating column up front iff a numeric rating is plausible in the feature
  UIs (owner confirms at build).
- **Design decisions:** zero-balance wand stays **ENABLED** → click opens the U4 top-up
  state (distinct from the BYOK-unentitled U3 disabled+upgrade); the interaction-state
  matrix, `/admin/prompts` information hierarchy, and wand in-progress spec are pinned in
  the build plan.

### Two gates before code leaves the lab
1. **Residency / deletion (T5):** per-user trace cascade-delete must work in the chosen
   platform — a hard disqualifier in D1 selection (legal/ToS on an 18+ platform).
2. **Eval-judge (T8):** managed judge models `content_filter` 18+ outputs (already hit in
   memory extraction) — a judge-refusal story is required before E1 unlocks.

### Build order
`D14 ✔ → pick the D1 platform (build against FakePlatform meanwhile, so this never blocks)
→ migration → app-side spine + first task feature → expansions on their triggers.`
The iteration-by-iteration `/feature` prompts are in
[`prompt-management-build-plan.md`](./prompt-management-build-plan.md).

### Expansions (CONTINGENT — do NOT build in v1)
E1 eval-gated activation · E2 A/B experimentation · E3 prompt playground · E4 unified
all-call observability · E5 semantic run search · E6 streaming output · E7 quotas ·
E8 multi-variant templates. Each unlocks on a stated trigger (traffic floor / corpus size
outgrows SQL / D14 done / judge-refusal solved / explicit memory-tier opt-in). E8's schema
anticipation only (`UNIQUE(task, variant) WHERE active`) is done up front.

---

## 1. Context

A family of single-call LLM "task" features is planned. The task catalog —
the living list of what these prompts do (each becomes one registry entry +
one managed prompt):

**Character creation & editing**

| Task | Input → output | Notes |
| --- | --- | --- |
| Enhance / generate character description | user draft (or a brief) → improved or from-scratch description | user-facing artifact |
| Generate sample dialogues | character fields → example dialogue lines | user-facing artifact |
| Generate first message / alternate greetings | character fields → opening message(s) | user-facing artifact |
| Generate avatar image prompt | description → image-model prompt (then a separate diffusion call renders it) | LLM half only; candidate-image storage is D17 |
| Generate persona | user's brief → persona description (the user's own identity card) | user-facing artifact |
| Generate world / lorebook entries | character/world brief → lorebook entries (keys + content) | feeds the existing lorebook system; entries are user-editable artifacts |
| Suggest tags | character fields → tag list | small, structured output |

**In-chat**

| Task | Input → output | Notes |
| --- | --- | --- |
| **Impersonate** — write the user's next message | chat context (transcript, persona, character card) → a message on the user's behalf, placed **in the chat input, editable before send** | heaviest code-prepared variables (composer-grade context, R18 budgeting critical); "edited" outcome is first-class here since editing-then-sending is the expected flow |
| Pick responding character | present-character roster + recent transcript → one character choice | mid-chat pipeline decision, latency-critical (R19), structured output, deterministic fallback (D7) |
| Generate chat title | early transcript → short title | background, no user outcome |

The catalog will grow; the registry (D3) is designed so each addition is one
entry + one seeded template. Note the pattern the in-chat group shows: the
*template* is store-managed, but the *variables* (rendered transcript,
persona, roster) are prepared by code — the same tier boundary as everywhere
else (D2). Impersonate outputs are user-authored-by-proxy: they land in the
input box, not the chat log, until the user sends.

Separately, the app already runs two **memory-tier** LLM calls (running
summary, entity extraction) with mature, test-pinned prompt machinery — those
are NOT in this catalog (D2).

## 2. Functional requirements

- **R1 — Runtime editing.** An admin edits a task prompt in production from an
  admin UI; the change is live on all replicas within seconds, with no build,
  deploy, or restart.
- **R2 — Versioning & rollback.** Every edit creates a new immutable version.
  Full history, diff between any two versions, one-click rollback. Exactly one
  active version per task at any time.
- **R3 — Self-description.** Each prompt records what it is for (task,
  description, the variables it accepts) — discoverable in the admin UI, not
  tribal knowledge.
- **R4 — Full per-run trace.** Every execution records: task, exact prompt
  version, model that actually answered, rendered input, raw output, token
  cost, and wall-clock duration (request → full response).
- **R5 — Outcome & iteration tracking.** For user-facing artifacts: how each
  generation ended (accepted / regenerated / edited / rejected), the full
  regeneration chain per request (original + every attempt, in order), and for
  edits, the exact text the user kept.
- **R6 — Version comparison.** Acceptance/outcome distribution, cost, and
  latency per prompt version per task, visible in the admin analytics view.
- **R7 — Task validation.** Task identifiers are a closed, validated set at
  every boundary (compile time, API bodies, DB read-back) — never trusted free
  text.
- **R8 — Per-task model routing with a fallback chain.** Each task runs on a
  designated primary model plus an **ordered list of zero or more fallback
  models**, tried in order on refusal or hard provider error. Which model
  actually answered each run is recorded, so fallback usage per version is
  observable.
- **R9 — Zero manual DB setup.** Initial prompts ship in code and seed
  themselves; no hand-configuration of the database.
- **R10 — Tier gating (managed-key only).** Task features are available only
  to managed-tier users. A user running on their own key (BYOK) sees these
  features **disabled in the UI**, with a hover tooltip prompting an upgrade
  ("Update your tier to use this feature"). Enforcement is **server-side**
  (the API rejects unentitled calls); the disabled control + tooltip is UX,
  not the security boundary.
- **R11 — Billing & metering of task calls.** Task calls run on managed
  models and have real inference cost. The owner must specify: whether calls
  debit the user's prepaid wallet like managed chat inference (pre-flight
  reserve, insufficient-balance behavior, pricing/commission through the
  existing pricing seam) or are absorbed as COGS — see **D14**, which is
  **blocking**: it feeds back into R10/D13 (the true entitlement may be
  wallet-based, not connection-based) and into R12.
- **R12 — Rate limiting & abuse control.** "Regenerate" is a button that
  spends money per click. Per-user, per-task rate limits and/or a
  per-artifact attempt cap are required before launch, enforced server-side
  alongside the entitlement check.
- **R13 — Output moderation.** Task outputs feed the character system
  (descriptions, sample dialogues) and image generation. The owner must
  define which outputs pass the existing card-moderation policy; avatar
  image generation additionally lands in the known-open image-moderation gap
  (`roadmap/image-storage-and-moderation.md`) and must not ship ahead of its
  resolution.
- **R14 — Untrusted-variable handling.** Template variables are user-authored
  text entering an LLM call: they are DATA — fenced with the existing
  `fenceUntrusted` convention (never interpretable as instructions to the
  model) and size-capped (`text-limits`) before rendering.
- **R15 — Privacy, access & deletion.** Run logs store user-authored content
  on an intimate-content platform: (a) admin visibility into raw
  input/output must be an explicit, minimal policy — and admin views of it
  logged; (b) run rows **cascade-delete with the user account**; (c)
  retention (D10) applies to raw bodies wherever they live — including any
  adopted external platform (this is a D1 selection criterion).
- **R16 — Prompt-operation audit trail.** Every **activation and rollback**
  (not only edits) records who and when — activations change production
  behavior and must be reconstructable after an incident.
- **R17 — Deploy-safe compatibility (both directions).** Activation-time
  validation checks a template against the *current* variables schema; the
  reverse must also hold — a code deploy that changes a task's variables
  schema must detect an incompatible **active** template at boot and fail
  loud for that task (refuse to serve garbage), never silently orphan it.

- **R18 — Token & context budgeting.** Every task call is **input-budgeted**:
  template + rendered variables must fit the target model's context window,
  with user-authored variables clamped (not dropped) when oversized — the
  platform has prior art for exactly this failure (a pasted 12k-token message
  vs. a 4k window; see the prompt-composer clamps). Every call also carries
  an explicit **output token cap** (cost bound), sized per task.
- **R19 — Latency budget for in-pipeline tasks.** A task that runs inside the
  chat turn (responder picker) gets an explicit latency budget (e.g. "≤N ms
  p95 added to the turn") and a timeout that triggers its deterministic
  fallback (D7) rather than stalling the turn. `duration_ms` (R4) is the
  measurement; the budget is the requirement.
- **R20 — Idempotency / double-submit protection.** A double-clicked wand
  must not produce two metered calls or collide on `UNIQUE(group_id,
  attempt)` — one in-flight generation per field per user, enforced
  server-side (the client disable is UX).
- **R21 — Testing bar.** The system ships with: cross-user isolation tests on
  `llm_task_run`; entitlement **no-bypass** tests (BYOK user calling the API
  directly gets the tier error); `test:route-guard` on all new routes;
  seed-idempotency and activation-uniqueness tests; the R17 boot
  compatibility check under test; drift guards for any cross-site constants.
  (This is the repo's standing definition of done, stated here so it is
  scoped into estimates.)
- **R22 — Product analytics events.** Separate from the run log: behavioral
  funnel events through the existing analytics pipeline (wand shown → clicked
  → generation shown → accepted/abandoned) to answer *feature adoption*,
  which the run log (prompt quality) does not. Same event conventions as the
  activation-funnel work (allowlisted client events, server-side sink).
- **R23 — Operational rollout.** Any new env var/service/build-arg is wired
  through the deploy pipeline (`.env.production.example`, `npm run
  check:env`, deployment §0 runbook); an adopted platform's datastore gets a
  backup/restore story before launch; and the whole task family sits behind a
  **kill switch** (env flag via `env-flags.ts`) so it can be disabled in
  production without a deploy.

### UI requirements — shared surface conventions

These are the platform's **shared** UI contract, kept here because the outcome
instrumentation (R5) is defined by these controls — splitting them from the
backend requirements invites drift. *Per-feature* placement (exactly which
fields in the character editor get the affordance, layout, copy) belongs in
each feature's own spec at build time, not here.

- **U1 — One generation affordance.** Every generatable input/field carries
  the same affordance: a **magic-wand icon button** adjacent to the field,
  consistent icon, placement, and behavior across all task features — a user
  who learns it once recognizes it everywhere.
- **U2 — One generation interaction pattern.** Trigger → in-progress state →
  result presented with the same three controls everywhere: **Accept**,
  **Regenerate**, and **Edit** (accepting modified text). These controls ARE
  the outcome instrumentation — each maps 1:1 to the run-log outcome (R5/D6);
  a feature UI that omits one silently blinds that signal.
- **U3 — Unentitled state.** Per R10: control rendered disabled for BYOK
  users with the upgrade tooltip. Note the platform's coarse-pointer
  convention: hover doesn't exist on touch devices — the tooltip must also
  surface on tap/focus (`useCoarsePointer` pattern), and the disabled control
  must remain focusable/readable for assistive tech.
- **U4 — Failure states.** Per the task's failure policy (D7): user-facing
  artifact tasks show an explicit, sanitized error (never a raw provider
  body — `upstream-error.ts` classification) with a retry; if D14 lands on
  metered, an insufficient-balance state links to top-up. In-pipeline tasks
  (responder picker) surface nothing.
- **U5 — Generation is never destructive.** A generated result must not
  overwrite the user's existing field content until explicitly accepted;
  Regenerate discards only the *proposed* text. (This also keeps the
  edited-vs-original diff (R5) well-defined.)

## 3. Non-functional requirements & constraints

- **C1 — Strict per-user isolation** (the platform's defining constraint):
  run logs are user-scoped data; every read/write scoped by `userId`.
- **C2 — New infrastructure is permitted.** The former 1-Postgres+1-app
  ceiling is lifted: additional services (a prompt-management/observability
  platform, extra datastores, workers) are acceptable when they buy
  maintainability, traceability, or stability. Every candidate is still
  weighed for operational burden and privacy — user chat content entering a
  second datastore requires a deliberate retention/access/backup story (C1
  still applies in any datastore).
- **C3 — Privileged editing surface.** Prompt text is injected into inference;
  editing is admin-only behind the existing `withAdmin` (2FA-enforced) gate —
  or, for an adopted platform, an auth story of equivalent strength.
- **C4 — Don't destabilize the memory tier.** The summariser/extractor
  pipelines (derived shape hints, escalation router, circuit breaker,
  refund-on-refusal, byte-pinned tests) must keep working unchanged unless a
  decision below explicitly opts them in.
- **C5 — Existing code and patterns may change.** The in-house vocabulary
  (seed-from-code, short-TTL cross-replica cache probe, `mutateDoc`-style
  locked writes, `meterCall` metering, SQL+SVG admin analytics, zod at every
  boundary) is the default, not a straitjacket — refactors and pattern
  replacements are on the table when they serve the end goal.
- **C6 — Fail honestly.** A prompt-store outage must surface as an error,
  never silently fall back to stale/hard-coded prompts (except where a task's
  declared failure policy says otherwise — see D7).

## 4. Decision register

Each decision: the options, the recommendation (embodied in
`prompt-store.md`), and status. **Owner: confirm or override each.**

### D1 — Adopt an external platform vs. build in-house
**Options:** (a) adopt a dedicated platform · (b) in-house on Postgres (the
`prompt-store.md` design).

The platform category to research is **LLM prompt-management / observability
platforms**. The needed service capabilities — one product may cover several,
or a best-of-breed combination may win:

1. **Prompt management / CMS** — versioned prompt storage with a
   draft→publish workflow, environments (staging/prod), instant rollback, and
   an SDK/API the app fetches active prompts from at runtime (with caching).
2. **Observability & tracing** — a trace per LLM call capturing rendered
   input, output, model, token usage/cost, and latency; calls groupable into
   chains/sessions (the regeneration chain); searchable and filterable.
3. **Evaluation & feedback** — attach end-user signals (accept / regenerate /
   edit, ratings) to traces as scores; optionally curated-dataset evals with
   LLM-as-judge re-run on prompt changes.
4. **Analytics** — per-prompt-version dashboards comparing outcome rate,
   cost, and latency, split by model.

**Selection criteria for the research:**
- Self-hostable vs. SaaS-only — user chat content residency (C1); what data
  leaves the infrastructure.
- Infra footprint — which extra datastores/queues/workers a self-hosted
  deployment requires, and the operational burden of each.
- Access control — compatible with the admin+2FA posture (C3); per-user data
  isolation story inside the platform's own storage.
- Integration — TypeScript/Next.js SDK quality; works with the existing
  provider layer and metering rather than demanding a rewrite.
- Overlap — how much duplicates what is already built in-app (cost metering,
  usage analytics, error tracking), and whether it replaces or merely
  shadows it.
- Retention controls — configurable pruning of raw prompt/completion bodies
  (D10).

**Status: REOPENED — owner researching candidate platforms.**
`prompt-store.md` stands as the fully-specified build option to compare
candidates against; the remaining decisions below apply to either outcome
(for an adopted platform they become configuration/integration decisions).

### D2 — Which prompts are managed: the tier boundary
**Options:** (a) all LLM prompts in the DB · (b) two tiers — single-call
*task* templates in the DB; *pipeline* prompts (chat composer, summariser,
extractor) stay code · (c) tier 1.5 — additionally move the memory prompts'
static prose frames into the DB with code-injected derived parts
(`{{shape_hint}}`).
**Recommendation: (b).** Verified against the actual code: the extractor's
system prompt is derived from the parser schema at runtime (moving it
reintroduces the drift-bug class audit item #6 fixed), assembly is
budget/roster logic not substitution, and wire bytes are test-pinned. (c) is
possible but costs guard-rails and test re-pinning for prompts that change
rarely; revisit only if hot-editing extraction prose becomes a real need.
**Status: OPEN — owner leaning (b).**

### D3 — Task definitions: code registry vs. DB rows
**Options:** (a) tasks fully DB-defined (create a new task from the admin UI)
· (b) a code **task registry** — each task declares name, variables schema
(zod), output contract, failure policy, outcome mode; only the *template
text/model* is DB-editable.
**Recommendation: (b).** A new task always ships with feature code anyway (its
UI, its variable preparation); DB-defined tasks would need DB-defined
validation and failure semantics, which is logic in data — the fragility the
codebase consistently avoids. The registry keeps every boundary compile-checked
(R7) while the DB owns everything an admin actually iterates on (R1).
**Status: OPEN.**

### D4 — Template language power
**Options:** (a) dumb `{{variable}}` substitution over a zod-validated object ·
(b) a template engine with conditionals/loops (Handlebars/Liquid).
**Recommendation: (a).** Anything needing logic is computed in a code-side
"variable preparer" and passed in pre-rendered (e.g. the responder-picker's
candidate roster). Logic in DB templates is unreviewable, untypecheckable, and
untestable — the moment a task needs it, that part belongs in code.
**Status: OPEN.**

### D5 — Where model choice lives
**Options:** (a) on the prompt **version row** (prompt+model activate and roll
back as a pair) · (b) a per-task setting independent of versions · (c) reuse
the global catalog-knob pattern (`extractionModelId`).
**Recommendation: (a).** A prompt is tuned against a model; comparing versions
(R6) is only meaningful when the pairing is recorded. The **ordered fallback
chain** (R8 — zero or more models, tried in order on refusal/hard error)
rides the same row; the run log records the model that actually answered, so
fallback usage needs no extra column.
**Status: OPEN.**

### D6 — Outcome model & chain granularity
**Options:** (a) one nullable score column · (b) outcome enum
(`accepted | regenerated | edited | rejected`) + `group_id`/`attempt` chain +
`final_text` for edits.
**Recommendation: (b)** — required by R5; (a) cannot answer "how many
regenerations, what was each output, what did the user change it to."
Explicit 👍/👎 folds into the same enum rather than a parallel column.
**Status: OPEN — effectively implied by R5.**

### D7 — Per-task failure policy
**Options:** (a) uniform fail-loud · (b) per-task declared policy: user-facing
artifact tasks fail loud with a visible error; in-pipeline tasks (responder
picker) fall back to a deterministic default (e.g. last-active character)
rather than break a chat turn.
**Recommendation: (b)**, declared in the task registry (D3). Uniform fail-loud
is wrong mid-turn; uniform silent fallback violates C6 for artifacts.
**Status: OPEN.**

### D8 — Version experimentation
**Options:** (a) sequential — edit, activate, watch the per-version analytics
· (b) A/B serving of two live versions with traffic split.
**Recommendation: (a)** for v1. A/B adds assignment, exposure bookkeeping, and
significance math; at current volume sequential comparison converges fine. Add
A/B only if sequential proves too slow.
**Status: OPEN.**

### D9 — Pre-activation safety
**Options:** (a) activate immediately on save · (b) draft-then-activate (two
explicit steps) · (c) (b) + a "test run" button in the editor that executes
the draft against sample variables (metered, logged, admin-only) before
activation.
**Recommendation: (b) for v1, (c) as fast-follow** — an un-testable edit to a
production prompt invites blind activation; (c) is cheap because the executor
seam already exists.
**Status: OPEN.**

### D10 — Run-log retention
**Options:** (a) ~30-day prune · (b) keep forever · (c) tiered (aggregate
per-version stats kept forever, raw input/output pruned).
**Recommendation: (c)** — the analytics comparisons (R6) must survive the
prune, raw bodies exist only for prompt iteration and are user content
(privacy argues for short retention). Prompt versions themselves are kept
forever regardless.
**Status: OPEN.**

### D11 — Per-user prompt customization
**Options:** (a) global-only (one active version per task, all users) · (b)
per-user overrides layered on top.
**Recommendation: (a).** Task prompts are product surface, not user
preference. Note the pre-existing exception: `summaryPersona` /
`promptTemplate` are user *settings* on the tier-2 summariser and stay as-is;
the two systems must not be merged (D2).
**Status: OPEN.**

### D12 — Image-generation tasks: scope of management
**Options:** (a) manage only the LLM prompt-generation half; the diffusion
call is metered separately, blob stored in the existing avatar `bytea` path,
run row references the blob id · (b) extend the store/run-log schema to model
image pipelines (seeds, image params, re-rolls) natively.
**Recommendation: (a)** for v1, with one UX convention: "re-roll image" (same
prompt, new seed) is NOT a new run-log attempt; "try different prompt" is —
otherwise diffusion randomness pollutes the prompt-quality signal.
**Status: OPEN.**

### D13 — Tier entitlement seam (for R10)
R10 introduces "tier" as a user-facing gate. Today the closest seam is the
managed-vs-BYOK split (`isManagedSource` is the sole managed-vs-BYOK decider)
plus the prepaid wallet — there is no explicit plan/tier entity.
**Options:** (a) derive entitlement from connection state — a user whose
active connection is BYOK is unentitled; managed connection ⇒ tasks enabled ·
(b) introduce an explicit plan/tier entity (schema + admin management) that
gates features independently of the active connection.
**Recommendation: (a) for v1** — it matches the stated behavior exactly
("brought his own key ⇒ disabled") on an existing seam with no new schema;
the tooltip copy reads as an upgrade prompt either way. (b) becomes necessary
when a second tier-gated feature family or explicit paid plans ship — design
the entitlement check as one function (`canUseLlmTasks(user)`) so swapping
(a)→(b) touches one seam.
**Status: OPEN.**

### D14 — Task billing model (**blocking**)
**Options:** (a) metered like managed chat — wallet debit with pre-flight
reserve; insufficient balance blocks the call · (b) free to the user,
absorbed as COGS, bounded by quotas (R12) · (c) hybrid — N free attempts per
artifact, then metered.
**Recommendation: none offered** — this is a product/pricing decision the
owner owns. Note the couplings: with (a), R10's gate may reduce to "has
wallet balance"; with (b)/(c), R12's quotas are the only cost bound.
**Status: OPEN — decide before any build/integration work.**

### D15 — Outcome signal shape
**Options:** (a) enum only (`accepted | regenerated | edited | rejected`,
explicit 👍/👎 folded into accepted/rejected) · (b) enum **plus** a separate
numeric rating column (1–5).
**Recommendation:** decide by product intent now — if a numeric rating is at
all plausible in the feature UIs, add the nullable column up front (a cheap
column now vs. a migration later). The enum alone cannot represent it.
**Status: OPEN.**

### D16 — Prompt availability on store/platform outage
**Options:** (a) fail the task features when the prompt source is
unreachable · (b) serve the last-cached active prompt (stale-but-available).
For the **in-house** store this is nearly moot (Postgres down = app down);
for an **adopted platform** (D1) it is a real availability-vs-freshness
decision and should be asked of every candidate (SDK caching/offline story).
**Recommendation: (b) with a bounded staleness window**, logged when it
happens.
**Status: OPEN — feeds the D1 research criteria.**

### D17 — Generated-image candidate storage (for D12)
Repeated avatar generation produces N candidate images per accepted one —
where do the non-accepted ones live? (The current `prompt-store.md` wording
"run row references the blob id" silently implies persisting every candidate;
that is not decided.)
**Options:** (a) **don't persist candidates** — the render is returned to the
client only; on **Accept** the image is written to the existing deduped
avatar `bytea` store and the run row gains its blob reference; rejected
candidates never touch storage (run log still traces the prompt *text* per
attempt) · (b) persist candidates with a TTL (`candidate` status, pruned on
accept/abandon) — enables a "compare my last N rolls" gallery, at the cost of
storage churn and retaining discarded intimate imagery · (c) persist all
candidates under the run-log retention window.
**Recommendation: (a)** — cheapest, matches the privacy/retention posture
(R15, D10) and V2 (re-rolls aren't run-log attempts, so candidate images have
no anchor). Choose (b) only if a pick-of-N gallery UX is wanted.
**Status: OPEN.**

## 5. Owner-verification items

Defaults chosen by the agent without an explicit owner decision — embedded in
`prompt-store.md` and the register above. Each needs a yes/no on review:

- **V1** — An abandoned generation (user navigates away, `outcome` null) is
  *treated as* rejected in analytics.
- **V2** — Avatar flow: "re-roll image" (same prompt, new diffusion seed) is
  **not** a new run-log attempt; "try a different prompt" is (D12).
- **V3** — The **~30-day** raw-body retention number (D10) is invented, not
  derived from any policy.
- **V4** — Fallback chain length capped at **~3** models per version.
- **V5** — Responder-picker failure default = **last-active character** (D7's
  deterministic fallback) — a placeholder, not a product decision.
- **V6** — R10/D13 edge: a user who *has* a wallet/managed access but is
  *currently switched to* a BYOK connection — are task features disabled?
  ("Brought his own key" = possesses one, or is actively using one?)
- **V7** — Tooltip copy "Update your tier to use this feature" is placeholder
  copy; "tier" as a user-facing word implies plans that don't yet exist as an
  entity (D13).
- **V8** — 👍/👎 folded into the outcome enum rather than stored separately
  (see D15).
- **V9** — Impersonate's run-log `input` embeds the rendered **chat
  transcript** (unlike creation tasks, whose inputs are single fields) — the
  heaviest privacy payload in the run log. Confirm the R15/D10
  retention+access policy is acceptable for it, or exempt impersonate from
  raw-input logging (keep only metadata + output).

## 6. Anticipated future requirements (pre-decide cheaply, don't build)

Plausible next asks the design should not paint into a corner:

- **F1 — Quotas as monetization.** "N free generations, then top up" — the
  run log already counts attempts per user/task; keep the quota check
  co-located with the entitlement seam (D13) so this becomes one function
  later.
- **F2 — Template variants.** Per-locale or per-context (e.g. SFW/NSFW)
  variants of one task's template. Breaks the "one active version per task"
  invariant — if plausible, the uniqueness key should anticipate a variant
  dimension (`UNIQUE(task, variant) WHERE active`) even while only
  `variant = 'default'` exists.
- **F3 — Streaming task output.** Long generations (sample dialogues) may
  want streaming UX — adds `ttft_ms` and moves the run-log write from
  call-completion to stream-completion. Not v1; noted so the executor keeps a
  single write point.
- **F4 — More task families.** The §1 catalog is the living list (title
  generation, tags, lorebook entries, impersonate, etc. are now catalogued
  there); the registry (D3) absorbs each addition as one entry + one seeded
  template.
- **F5 — Automated evals.** Curated datasets + LLM-as-judge on prompt edits —
  already a D1 selection criterion; becomes a real requirement once the
  prompt count grows past a handful.

## 7. Out of scope (explicitly)

- Editing the chat composer, summariser, or extractor prompts at runtime (D2,
  unless the owner overrides).
- Non-admin prompt editing; per-user task-prompt overrides (D11).
- Automated eval harness (curated datasets + LLM-as-judge on every edit) as a
  v1 deliverable — but it is now a **selection criterion** in the D1 platform
  research, since an adopted platform may include it.
- Multi-step agentic pipelines / nested tracing (no such pipelines exist in
  the task family; the memory tier has its own telemetry).

## 8. Decision → design traceability

| Decision | Where the recommended option is designed |
| --- | --- |
| D1 | **owner research pending** — `prompt-store.md` is the build option; `prompt-observability.md` records the earlier (now partially superseded) analysis |
| D2 | `prompt-store.md` §Scope (two-tier boundary) |
| D3, D4 | `prompt-store.md` §3 (resolver, task validation) — registry to be expanded on confirmation |
| D5 | `prompt-store.md` §1 schema + §3b model routing (fallback chain) |
| D6 | `prompt-store.md` §1 schema + output lifecycle |
| D7 | to be added to `prompt-store.md` on confirmation (registry field) |
| D8 | `prompt-store.md` §"What this deliberately does not do" |
| D9 | `prompt-store.md` §5 admin UI (draft→activate); test-run to add |
| D10 | `prompt-store.md` §1 retention — to be revised to tiered on confirmation |
| D11 | `prompt-store.md` §"What this deliberately does not do" |
| D12 | to be added to `prompt-store.md` on confirmation |
| D13 | to be added to `prompt-store.md` on confirmation (entitlement seam + UI gating) |
| D14 | **not designed anywhere yet** — blocking product decision; on (a)/(c) the design reuses the wallet reserve/settle + pricing seams |
| D15 | `prompt-store.md` §1 outcome column — rating column to add if (b) |
| D16 | to be folded into `prompt-store.md` §3 resolver (in-house) and the D1 candidate questionnaire (adopt) |
| R11–R23, U1–U5 | **new requirements, not yet designed** — folded into `prompt-store.md` (or the integration design) after the owner clarifies them |

## 9. Confirmation checklist

Sequencing:

1. **D14 first** (billing) — it can reshape R10/D13 and R12, and applies to
   build and adopt alike.
2. **D1** (the platform research) — decides whether the remaining decisions
   are build decisions or integration decisions.
3. **D2–D17** and the **V1–V8** verification items; clarify the open
   requirements **R11–R23** (billing details, rate limits, moderation scope,
   admin-access policy, latency budgets, analytics events) along the way.

On confirmation this document's statuses flip to DECIDED; if the outcome of
D1 is build, `prompt-store.md` is finalized to match and its build order
becomes the plan of record; if adopt, `prompt-store.md` is rewritten as the
integration design against the chosen platform.
