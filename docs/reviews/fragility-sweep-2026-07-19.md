# Fragility sweep — 2026-07-19

Follow-up to the retired `docs/archive/code-quality/code-fragility-audit.md`
(complete 2026-07-08). This sweep covers code added **after** that audit closed
(prompt-management stack, Langfuse platform, discover catalog, analytics) plus
categories the audit's tooling missed. Four parallel searches: magic numbers /
duplicated constants, env & config wiring, external-boundary validation,
concurrency / error-handling / isolation.

**Confirmed clean (checked, not bugs):** no cross-user isolation bug found;
Langfuse REST responses are `safeParse`d; background loops are HMR-guarded +
fleet-locked + re-entrancy-guarded; `llm_task_run` mutations userId-scoped with
unique-index backstops; `llm_prompt`/`published_character` admin writes properly
gated; prompt-funnel event strings compile-checked; `RAW_BODY_RETENTION_DAYS`
single-sourced. **SillyTavern runtime decoupling is complete** — no ST server,
service, URL, or session anywhere in `src/`; every source routes directly to
real provider base URLs via the AI SDK (`providers.ts`), and
`docker-compose.yml:8` declares the independence. Remaining ST mentions are
deliberate interchange formats (card v2/v3, `.jsonl` chat import/export,
lorebook types, `{{char}}/{{user}}` templating) plus naming residue → #20.

Legend: `[ ]` open · `[x]` fixed · `[-]` won't fix (add one line why).

---

## 🔴 Tier 1 — fix first

### 1. Langfuse platform silently dead in prod — env never forwarded

- [x] Fixed 2026-07-19: all four vars (+ `CHAR_LANGFUSE_TIMEOUT_MS`/`_DELETE_BUDGET_MS`)
  forwarded in the compose `environment:` block; drift guard added
  (`src/lib/env-contract.test.ts`, `npm run test:env-contract`, runs in `npm test`).
  `docker-compose.prod.yml` passes env via an explicit `environment:` map
  (ends at `CHAR_INTEGRITY_INTERVAL_MS`). `CHAR_PROMPT_PLATFORM` and
  `LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY` are **not in it**, and the app service
  has no `env_file:`. The Langfuse prod overlay
  (`docker-compose.langfuse.prod.yml:9`) even instructs the operator to set
  `LANGFUSE_HOST` in `.env.production` — which the app container never reads.
- **Failure:** operator passes the full `check:env` Langfuse validation, deploys
  the overlay, and `resolvePlatformKind()` (`src/lib/prompts/platform.ts:416`)
  reads blank → **FakePlatform**. Zero traces written, and the per-user trace
  erasure (privacy obligation, R15b) never runs. `check:env` validates the
  *file*, not what the container receives → false green.
- **Fix:** forward the vars in the compose `environment:` block (or switch the
  app service to `env_file: .env.production`). Then add a drift guard: make
  `check:env` (or a test) diff its required-var list against the compose
  `environment:` keys so the next new var can't silently miss the block.

### 2. Same root cause — documented knobs not forwarded to the container

- [x] Fixed 2026-07-19: every var below forwarded (numerics with explicit defaults
  mirroring code defaults — an empty-but-set var parses as 0, not "default");
  `CHAR_LLM_TASKS` forwarded too (a kill switch must work without a deploy). Same
  drift guard as #1 prevents recurrence. Missing from the `environment:` block while documented in
  `.env.production.example` / validated by `check:env`:
  - `CHAT_RATE_PER_MIN` / `CHAT_RATE_PER_DAY`
  - `CHAR_IMPORT_RATE_*`, `CHAR_EXPORT_RATE_*`, `CHAR_LLM_TASK_RATE_*`
  - `CHAR_IMPORT_MODERATION` (moderation kill-switch)
  - `CHAR_TRUST_PROXY_HOPS` (`src/lib/client-ip.ts:34` — wrong hop trusted for
    the rate-limit/abuse IP key behind multi-hop proxies; security-relevant)
  - `CHAR_RETENTION_INTERVAL_MS`, `CHAR_MEMORY_JOB_INTERVAL_MS`
    (`src/instrumentation-node.ts:289,215` — privacy-retention job can't be
    moved to external cron as documented)
  - Lower-stakes tuning vars: `CHAR_MODEL_CAPS_TTL_SECONDS`,
    `CHAR_PROMPT_RELOAD_TTL_MS`, `CHAR_LANGFUSE_TIMEOUT_MS`,
    `CHAR_LANGFUSE_DELETE_BUDGET_MS`, `CHAR_CATALOG_SOURCE`
- **Failure:** every documented override is silently ignored in prod; defaults
  hold, tuning doesn't. **Fix:** same as #1 (forward or `env_file`) + the drift
  guard covers this class permanently.

### 3. Account-deletion erasure is internally inconsistent (product/legal decision)

- [x] Fixed 2026-07-19: resolved as **bounded retention, then erasure** (owner
  decision). `src/lib/auth/account-erasure.ts` — `DELETED_ACCOUNT_RETENTION_DAYS = 30`
  (deliberately its OWN constant, not `RAW_BODY_RETENTION_DAYS`: different policies
  about different data, and one shared constant would silently move both).
  `eraseExpiredDeletedAccounts()` runs on the existing daily retention sweep and
  hard-deletes chats past the window — messages/swipes/entities/scene snapshots come
  free via the chat FK cascade, but `vector_memory` (raw message text, NO FK) and the
  `chat_active`/`chat_archive`/`chat_deleted` registries are deleted explicitly, since
  a cascade-only erasure would leave the conversation readable in the embedding store.
  Billing and `analytics_event` rows survive; so does the tombstone, which is both the
  audit record and the queue (`contentErasedAt` stamped only after a fully successful
  erase = the idempotency predicate + the retry contract). Tests:
  `npm run test:account-erasure` (35) — boundary drift guard, completeness incl. the
  no-FK vector rows, survival, cross-user isolation, idempotency, and an INJECTED
  mid-erase failure proving the tombstone stays unstamped and the next tick retries.
  **Still open:** whether user-authored characters/personas/lorebooks should also
  expire — tracked in `open-gaps-2026-07-19.md`.
- `retireDeletedUser` (`src/lib/auth/account-cleanup.ts:61-73`) purges
  `llm_task_run` citing a "legal/ToS hard requirement" to erase raw
  user-authored content — but leaves the **same raw intimate content** in
  `chat`, `chat_message`, `message_swipe`, `chat_memory_entity`,
  `chat_scene_state`, and `vector_memory` indefinitely (chat rows are never
  deleted, so the cascade FKs on the memory tables never fire).
- **Decision needed:** either the purge requirement is real → cascade is
  incomplete (extend deletion to chat + derived tables), or retention is
  acceptable → fix the overstated comment and document the retention posture.
  On an 18+ platform this deserves an explicit call, not an accident.
- Related known expectation: [[character-delete-soft-delete-expectation]]
  (owner wants soft-delete for characters) — decide both together.

### 4. `AUTH_DISABLE_RATELIMIT` raw truthiness read

- [x] Fixed 2026-07-19: routed through `truthyEnv` (=0/=false/=off can no longer
  disable), added to the env-flags conformance-test SITES table, and `check:env`
  now hard-fails a prod env file that sets it.
  `src/lib/auth/auth.ts:156` — `enabled: !process.env.AUTH_DISABLE_RATELIMIT`.
  Dodges `disabledEnv`/`truthyEnv` AND the lint rule (which only bans
  `=== "1"` / `Number()`). Setting `=0` or `=false` (operator meaning "do NOT
  disable") is a truthy string → auth rate limiting silently **off**.
- Prod is currently safe only by accident (var not forwarded, see #1/#2); any
  non-compose deploy or local misuse hits it.
- **Fix:** one line through `src/lib/env-flags.ts`; consider widening the lint
  ban to bare `!process.env.X` / `process.env.X ?` boolean coercions.

---

## 🟠 Tier 2 — real bugs / drift traps

### 5. `1_000_000` micro→USD re-hardcoded on two money paths

- [x] Fixed 2026-07-19: both sites now import `MICRO_PER_USD`.
  `src/lib/prompts/platform.ts:295` and
  `src/lib/memory/memory-backfill.ts:114` divide by the bare literal while
  `MICRO_PER_USD` (`src/lib/billing/usage-pricing.ts:155`) is imported by ~15
  other files. The exact "constant exists, literal used anyway" anti-pattern.
- **Fix:** import the constant. Two lines.

### 6. `kind = 'chat'` wire string re-typed in raw SQL (4 sites)

- [x] Fixed 2026-07-19: `USAGE_KIND_CHAT` exported from `usage-log.ts`
  (`satisfies UsageEvent["kind"]`) and bound as a SQL parameter at all four
  sites; drift-guard in `discover-constants.test.ts` fails if a bare literal
  returns. `src/lib/discover/discover-trending.ts:54`,
  `discover-popularity.ts:32`, `discover-engaging.ts:45`,
  `src/lib/analytics/admin-analytics.ts:126` — literal `ue.kind = 'chat'` vs.
  the typed union in `src/lib/billing/usage-log.ts:24`.
- **Failure:** rename the enum value → three Discover shelves silently return
  empty (queries swallow errors; no 500, no alert) and admin turn counts drop
  to zero. **Fix:** export a constant from `usage-log.ts` and interpolate it
  in the SQL.

### 7. Provider inference response cast `as GenerateResponse`, no zod

- [x] Fixed 2026-07-19: one tolerant schema in
  `src/lib/inference/completion-response.ts` (`readCompletionBody` +
  `completionText`), used at all four sites; `classification.ts`'s
  `GenerateResponse` now derives from it; hostile-body vitest suite added
  (JSON null/array/HTML 200 → classified error, no TypeError, no body leak).
  `src/lib/prompts/task-executor.ts:478`,
  `src/lib/memory/summariser.ts:169` (same shape:
  `src/lib/entity-extraction/index.ts:366`, `card-moderation.ts`) —
  `(await res.json()) as GenerateResponse` on the OpenAI-compatible provider
  response. Field access is mostly defensive but `json.error` is unguarded — a
  non-object 200 body (JSON `null`/array) throws a raw `TypeError`.
- **Fix:** one shared zod schema for the non-streaming completion shape,
  `safeParse` at all four sites. Clearest breach of "zod at every external
  boundary" in the new code.

### 8. No timeout/AbortSignal on the task-generation provider call

- [x] Fixed 2026-07-19: `AbortSignal.timeout(TASK_PROVIDER_TIMEOUT_MS)` (60 s,
  per attempt — covers the fallback loop too since both route through
  `callModel`); abort→release PROVEN by test (hang server + file catalog in
  `test:task-exec`: generation_failed, heldMicro 0, no debit, claim row kept
  as failed attempt). `src/lib/prompts/task-executor.ts:472` (and the fallback
  loop at `:280`) calls `nonStreamNativeGenerate` with no `signal` — the param
  exists and is used elsewhere (`provider.ts:415`).
- **Failure:** a hung provider pins `POST /api/tasks/generate` indefinitely
  with a held wallet reserve + open claim row; the reserve is eventually swept
  but the socket/request isn't. The streaming chat path's no-signal drain is a
  documented design; this non-streaming path has no such justification.
- **Fix:** AbortSignal with a wall-clock budget (a named constant, per #5's
  lesson).

### 9. `chat_memory_entity` check-then-insert race, no unique index

- [x] **FIXED** (fix/memory-entity-unique): the recovery `applyExtraction` now
  runs under `withChatTx` (serialization only — pointer still held, still
  unbilled), and migration 0021 adds `UNIQUE (chat_id, name)` after a
  deterministic per-chat merge of existing dupes (keeper: user > pinned >
  oldest; salience folded MAX). Writers handle the conflict (on-conflict merge
  / 23505→409). Proof: `test:concurrency` Test 7, `test:entity-merge-migration`.
  Details: `docs/architecture/storage-guarantees.md` §"chat_memory_entity uniqueness".
- Original finding: truncation-recovery `applyExtraction`
  (`src/lib/entity-extraction/index.ts:1078`, writes via
  `src/lib/memory/chat-memory-entities.ts:383-489`) runs **outside**
  `commitExtraction`'s `withChatTx` lock and dedups via lock-free
  SELECT → match → INSERT. Schema (`src/db/schema/chat-memory.ts`) has **no
  unique index on (chat_id, name)** — only non-unique `chat_idx`.
- **Failure:** truncation recovery racing the next turn's locked commit inserts
  duplicate entities; memory drawer shows dupes, roster double-counts salience.
  The inline "applyExtraction dedups by name" comment is false under
  concurrency.
- **Fix:** unique index on `(chat_id, name)` (migration) + on-conflict
  handling — DB constraint over app code.

### 10. Privacy floor `MIN_USERS = 3` duplicated

- [x] Fixed 2026-07-19: one `DISCOVER_PRIVACY_MIN_USERS` in
  `discover/discover-constants.ts`, imported by both; trending's
  `MIN_RECENT_USERS = 2` left alone (deliberately different) and pinned so by
  the drift-guard test. `src/lib/discover/discover-segments.ts:37` and
  `discover-engaging.ts:26` each declare it; both comments *claim* they match.
  It's a k-anonymity threshold — lower one and forget the other and one shelf
  exposes single-user behavior while the comment still says they agree.
  (Trending's `MIN_RECENT_USERS = 2` is deliberately different.)
- **Fix:** one shared `DISCOVER_PRIVACY_MIN_USERS` constant.

### 11. Langfuse per-user trace delete: no re-drive on incompleteness

- [x] Fixed 2026-07-19: erasure is now a durable obligation. `pending_trace_erasure`
  (migration 0022) is written by `deleteUserTaskRuns` **before** the first attempt and
  cleared only on VERIFIED completion — `deleteTraces` returns
  `TraceDeleteResult {complete, found}` and done means `complete && found === 0` (an
  enumeration pass, which tolerates Langfuse's ~40s+ asynchronous deletion; a 2xx on
  the DELETE proves nothing). `drivePendingErasures()` drains it from the EXISTING
  daily retention sweep (inside its advisory lock — no new loop). No give-up branch:
  the attempt is counted before it runs, a throw/overrun keeps the row, and past
  `MAX_ERASURE_ATTEMPTS` (30) it reports `prompt.erasure.stuck` every tick and still
  retries. Tests: `test:prompt-lifecycle` (overrun → later tick completes; outage →
  retried; past cap → reported + row survives; idempotent) and `test:langfuse:retention`
  against the real stack. Design: `langfuse-integration-plan.md` Phase 3.
- `src/lib/prompts/platform.ts:321-406` +
  `src/lib/prompts/run-lifecycle.ts:96-105` — `deleteTraces(userId)` is
  budget-bounded (30s, `MAX_DELETE_PAGES`); on overrun it `reportError`s and
  returns. The account is already gone, so nothing retries — leftover traces
  stay queryable until the **age-based** prune catches them
  (`RAW_BODY_RETENTION_DAYS` = 30).
- **Failure:** erasure silently deferred up to a month for any user whose
  delete exceeds budget. **Fix:** persist a pending-erasure row (userId is all
  that's needed) and let the existing retention loop re-drive it to completion.

---

## 🟡 Tier 3 — clean when nearby

### 12. "30 days" chargeback window hardcoded 4× + baked into names + UI label

- [x] Fixed 2026-07-19: `CHARGEBACK_WINDOW_DAYS` in `billing/timing.ts` (pure,
  client-importable) drives the four SQL windows (`make_interval`) and the
  dashboard card labels; wire field names kept (historical — commented on
  `RiskCounts`). `src/lib/billing/wallet-analytics.ts:150-153` repeats
  `interval '30 days'` four times; field names `chargebacks30dMicro` etc.
  (lines 134-137) flow through `src/app/api/admin/billing/risk/route.ts:40-43`
  to the `"Chargebacks (30d)"` label in
  `src/app/(app)/admin/billing/risk-review.tsx:155`. Change the window and the
  money-risk dashboard label silently means a different period.
- **Fix:** `CHARGEBACK_WINDOW_DAYS` constant, interpolate into SQL, derive the
  label from it; neutral field names.

### 13. `revalidate: 300` copied across 5 ranking modules

- [x] Fixed 2026-07-19: one `DISCOVER_REVALIDATE_SEC` in
  `discover/discover-constants.ts`, imported at all five sites; "matches the
  others" comments deleted; drift-guarded.
  `discover-trending.ts:89`, `discover-popularity.ts:49`,
  `discover-segments.ts:72`, `discover-engaging.ts:75`,
  `src/lib/characters/public-library.ts:76` — each comment asserts it matches
  the others; no shared constant.
- **Fix:** one `DISCOVER_REVALIDATE_SEC`.

### 14. Analytics sink swallows errors outside `report-error`

- [x] Fixed 2026-07-19: the catch still `console.warn`s and never throws, but now also
  calls `reportError("analytics.recordEvent", …)` through a module-local throttle
  (`shouldReportSinkFailure`, 5-min window) carrying `suppressedSinceLastReport` —
  report-error has no dedup of its own, and this is the app's highest-frequency call,
  so an unthrottled report would flood the backend one event per request. Window
  pinned in `test:prompt-lifecycle`.
- `src/lib/analytics/analytics-events.ts:109-125` — catches every failure,
  `console.warn` only. A persistent `analytics_event` write problem (bad JSONB,
  pool exhaustion) is invisible to Sentry; the R22 prompt-adoption funnel
  under-reports with no alert.
- **Fix:** keep best-effort semantics, but route the catch through
  `src/lib/report-error.ts` (rate-limited if noisy).

### 15. Tokenizer snapshot cast unvalidated

- [x] Fixed 2026-07-19: per-entry zod validation in
  `parseModelWindowSnapshot` — a malformed entry is dropped + reported
  (console + report-error), the rest still serve; `test:context-budget` pins
  the drop/report behavior AND that the committed snapshot is fully valid.
  `src/lib/prompts/tokenizer.ts:215` —
  `(JSON.parse(...).models ?? {}) as Record<string, SnapModel>` on
  `data/model-context-windows.json`. Parse failure is caught, but a
  structurally-wrong entry (string `c`, missing `o`) silently corrupts
  context-window / cost math. Internal artifact, but silent-corruption class.
- **Fix:** small zod schema, drop invalid entries loudly.

### 16. `86_400_000` inline ~10× under 5 ad-hoc names

- [x] Fixed 2026-07-19: one `MS_PER_DAY` exported from `src/lib/now.ts`;
  the three bare literals and the local `MS_PER_DAY`/`DAY_MS` aliases now
  import it. `DEBOUNCE_MS` (billing/notify) and the
  `DEFAULT_*_INTERVAL_MS` (instrumentation-node) left as-is — same value,
  different meaning. Fully bare: `src/app/(app)/admin/analytics/ui.tsx:17`,
  `admin/analytics/page.tsx:578`, `admin/users/[userId]/user-activity.tsx:62`.
  Local aliases elsewhere: `MS_PER_DAY` (`run-lifecycle.ts:28`), `DAY_MS`
  (`(public)/page.tsx:45`, `discord/discord-funnel.ts:32`), etc.
- **Fix:** one exported `MS_PER_DAY` (natural home: alongside
  `billing/timing.ts`'s time invariants, or `src/lib/now.ts`).

### 17. `NEXT_PUBLIC_FORCE_CAPTCHA` missing Dockerfile ARG / compose build arg

- [x] Fixed 2026-07-19: wired as Dockerfile ARG+ENV + compose build arg +
  documented in `.env.production.example`; the env-contract guard now enforces
  this wiring for every documented `NEXT_PUBLIC_*` var read in src/.
  Referenced at `src/components/auth/turnstile.tsx:29`,
  `src/lib/auth/auth.ts:53`; not wired as a build arg → always empty in the
  prod client bundle. Currently harmless (both sites OR with
  `NODE_ENV === "production"`), but violates the deploy-env convention and
  will bite whoever next trusts it. **Fix:** wire it or delete the var.

### 18. Minor consistency items

- [x] Fixed 2026-07-19: unified into `DISCOVER_SHELF_SIZE` — all three carried
  the identical "ranked ids to keep — feeds the capped row" comment, so they
  are conceptually one value. Discover shelf cap `40` triplicated
  (`TREND_CAP`/`SEGMENT_CAP`/`ENGAGING_CAP`).
- [x] Fixed 2026-07-19: extracted `resolveAppUrl()` in `billing/app-url.ts`;
  both sites use it (stripe keeps its `origin` override on top).
  `APP_URL || BETTER_AUTH_URL || "http://localhost:3000"` fallback chain
  duplicated in `billing/stripe.ts:65` and `billing/notify.ts:21`; the
  localhost tail can land in a Stripe return link if both vars are unset
  (low risk — `BETTER_AUTH_URL` is check:env-required).
- [x] Fixed 2026-07-19: replaced with `asStrArray` in `db/coerce.ts`
  (filters non-strings/nulls, `[]` on non-array).
  `src/lib/analytics/admin-analytics.ts:289,477` — raw-SQL `array_agg`
  cast `as string[]` (possible `null` elements).

### 19. Mystery configuration — env flags read by the app but documented nowhere

Diff of `process.env.*` reads in `src/` vs `.env.production.example` and
`scripts/check-env.mjs` (2026-07-19). An operator cannot discover these; several
are safety-relevant.

- [x] Fixed 2026-07-19: all documented in `.env.production.example` (the three
  dangerous ones in a new ⚠ EMERGENCY-ONLY block, deliberately NOT compose-
  forwarded) and hard-failed by `check:env` when set.
  **Dangerous-if-misused, fully undocumented** (not in example, not in
  check-env):
  - `CHAR_MIGRATE_NONFATAL` (`src/instrumentation.ts:29`) — makes boot
    **migration failures non-fatal**. Set-and-forgotten in prod = app serving
    traffic on a half-migrated schema.
  - `CHAR_ALLOW_UNRESERVED_REASONING` (`src/instrumentation.ts:101`) —
    overrides a boot-time billing-safety gate.
  - `AUTH_DISABLE_RATELIMIT` — see #4.
  - `CHAR_LLM_TASKS` (`src/lib/prompts/task-executor.ts:72`, `disabledEnv`) —
    kill-switch for the whole LLM-tasks feature; invisible to operators.
  - `CHAR_CATALOG_SOURCE` (`billing/char-catalog.ts:335`) — file/db catalog
    mode selector, raw string compare, undocumented.
- [x] Fixed 2026-07-19: all documented in the example (`DRIZZLE_MIGRATIONS_DIR`
  allowlisted in the guard instead — migrator-image knob, never an app-container
  var); `CHAR_PROMPT_INSPECTOR` line gained an `=1` form so the guard's parser
  sees it. **Tuning knobs, undocumented:** `CHAR_LANGFUSE_TIMEOUT_MS`,
  `CHAR_LANGFUSE_DELETE_BUDGET_MS`, `CHAR_PROMPT_RELOAD_TTL_MS`,
  `DRIZZLE_MIGRATIONS_DIR`, `CHAR_PROMPT_INSPECTOR` (gates the dryRun prompt
  inspector — security-adjacent, should be documented as such),
  `CHAR_IMPORT_MODERATION` (in check-env but missing from
  `.env.production.example`).
- [x] Verified 2026-07-19: all three newer seams are read ONLY inside the
  `isFakeExtractionEnabled()` block (`entity-extraction/index.ts:422`), which is
  `NODE_ENV !== "production" && CHAR_FAKE_EXTRACTION` — NODE_ENV containment is
  inherited. They were missing from check:env's denial list → added (same E as
  `_FINISH`/`_THROW`), and listed in the example's dev-only block. The
  no-mystery-vars guard (`env-contract.test.ts`) now closes the class.
  **Test seams (`CHAR_FAKE_*`):** `CHAR_FAKE_INFERENCE` is documented as
  triple-contained (NODE_ENV + flag + check:env), but the newer siblings
  `CHAR_FAKE_EXTRACTION_ESCALATED*`, `CHAR_FAKE_STRUCTURED_THROW` are absent
  from check-env — **verify** they sit behind the same NODE_ENV containment as
  the original seam; if not, add them to the check:env prod guard.
- **Fix (class-level):** document each prod-relevant var in
  `.env.production.example` + check-env, then add a **no-mystery-vars guard**:
  a script/test that greps `process.env.[A-Z_]+` reads in `src/` and fails on
  any var not in the documented set (with an explicit allowlist for framework
  vars like `NODE_ENV`/`NEXT_RUNTIME` and the contained `CHAR_FAKE_*` seams).
  Pairs with #1's compose-drift guard: together they close both halves
  (undocumented var; documented-but-unforwarded var) permanently.

### 20. SillyTavern naming residue (runtime decoupling is DONE — this is comment/type debt)

- [x] Fixed 2026-07-19: `StMessage` → `WireMessage` (6 files; the name now matches
  the existing `WireRole`), and both module docblocks rewritten to describe the
  OpenAI-compatible provider contract. Each keeps a short HISTORICAL NOTE saying the
  ST server is gone and that the cited path does not exist — deleting the reference
  outright would leave the next contributor to rediscover the dead end. Also swept
  the in-file leftovers the item didn't list (`ST /status`, "ST forwards these",
  "resolved by ST", three `ProviderDef` field comments). DELIBERATELY LEFT: the
  genuine interchange layer (`chat-import/st-*` incl. `StMessageLine` /
  `ParsedStMessage`, card v2/v3, lorebook types) and the accurate provenance notes
  in `memory/embedder.ts` / `memory/vector-store.ts`, which say what those modules
  replaced and cite a real archived doc — they don't send anyone hunting for a live
  ST runtime, which is this item's actual failure mode.
- `src/lib/connection/connection.ts:1-10,83,92` — module comment says it
  builds "SillyTavern request bodies for `/api/backends/chat-completions/
  {generate,status}`" and cites `st/src/endpoints/backends/chat-completions.js`
  — a path that **no longer exists in this repo**. The types are named
  `StMessage`, "Build the body for ST generate". In reality this is the
  OpenAI-compatible wire shape sent directly to providers.
- `src/lib/connection/providers.ts:5-6` — same stale contract citation. (Fixed with the above.)
- **Failure mode:** a future contributor goes hunting for a SillyTavern server
  that doesn't exist, or "fixes" the shape against the wrong (external ST)
  contract. Pure mystery-configuration fuel.
- **Fix:** rename `StMessage` → `WireMessage` (or similar), rewrite the two
  module comments to describe the OpenAI-compatible contract, and sweep the
  remaining ST-attribution comments (`personas.ts:25`, `memory/embedder.ts`,
  `memory/vector-store.ts`) to say "format-compatible with SillyTavern" only
  where import/export compatibility is the actual point. Keep the genuine
  interchange layer (`chat-import/st-*`, card v2/v3, lorebook types) as-is.

---

## Post-sweep additions — verification pass (2026-07-19, after batches A–C)

A code-level audit of the landed batches found these **same-class instances the
original findings never enumerated** — no earlier or later batch covers them.
Batch H in the fix-prompts doc closes them.

### 21. Same-class leftovers from #5/#6

- [x] Fixed 2026-07-19: both display paths now divide by `MICRO_PER_USD`, and
  `usage-log.ts:256` uses `USAGE_KIND_CHAT` in the query-builder form. The guards
  matter more than the three edits — both gaps existed because the #6 guard was a
  FILE LIST checking only the raw-SQL spelling, so it couldn't see the
  query-builder form or a new file. Now in `discover-constants.test.ts`: an explicit
  `eq(usageEvent.kind, "chat")` check, and a scan of EVERY file under `src/` for
  division by the bare literal, where each hit must be allowlisted with a reason.
  The allowlist is what keeps the three meanings apart (µUSD, per-million-TOKEN
  pricing, "1.2M" count formatting) — a blanket replace would have been a worse bug
  than the drift. Both guards negative-tested by reintroducing the exact regressions.
- µUSD→USD conversion with a bare `1_000_000` in two DISPLAY paths:
  `src/app/(app)/settings/billing/billing-form.tsx:153` (`heldMicro / 1_000_000`)
  and `src/app/(app)/admin/analytics/page.tsx:47` (`micro / 1_000_000`) —
  import `MICRO_PER_USD`. (NOT the count-formatting "1.2M" in `charts.tsx` /
  `admin-user-cells.tsx`, and NOT `usage-pricing.ts`'s per-million-TOKEN math —
  same number, different meanings, leave those.)
- `src/lib/billing/usage-log.ts:250` — `eq(usageEvent.kind, "chat")` was still a
  bare literal in the very file that exports `USAGE_KIND_CHAT`; the #6
  drift-guard only covers the raw-SQL form, not the query-builder form.

### 22. #8's hang class at the five remaining no-signal provider calls

- [x] Fixed 2026-07-19: all nine remaining sites now pass
  `AbortSignal.timeout(...)`, replicating #8's pattern with a module-local constant
  whose comment justifies the number — summariser (60s, inside `RESERVE_TTL_MIN`),
  entity extraction incl. both `structuredGenerate` calls (60s), health probe (15s —
  it MEASURES latency, so a hang corrupted its own report), connection-test route
  (15s), card moderation (30s). Also fixed the adjacent hole the item didn't name:
  `nativeListModels` had no signal PARAMETER at all, so the connection-test route
  stayed hangable — it now bakes in a 10s ceiling. Permanently guarded by
  `npm run test:provider-signal` (static scan, 11 sites; negative-tested by
  introducing a regression and confirming it fails).
- Every other `nonStreamNativeGenerate` caller passes NO AbortSignal, and
  the structured-extraction path passes none through its `opts.signal`:
  - `src/lib/memory/summariser.ts:140,152` — **highest weight**: runs inside
    chat-turn processing while a wallet reserve is held; the exact failure
    shape #8 fixed for tasks.
  - `src/lib/entity-extraction/index.ts` structured + free-text calls — same
    maintenance path.
  - `src/lib/characters/card-moderation.ts:148` — fail-open, low stakes, but a
    hang pins the import request.
  - `src/app/api/connection/test/route.ts:104` and
    `src/lib/billing/char-health.ts:107` — interactive/health probes; a hang
    pins a request or the health loop.
- **Fix:** named per-path budget constants (mirror `TASK_PROVIDER_TIMEOUT_MS`),
  summariser/extraction first; prove the summariser abort path releases its
  turn like the #8 test does.

### 23. `discover-segments` has no `kind` filter (product decision)

- [ ] `src/lib/discover/discover-segments.ts` counts ALL `usage_event` kinds
  (chat + summary + extraction), unlike the other three shelves which filter
  `kind = ${USAGE_KIND_CHAT}`. Distinct-user counting mostly neutralizes the
  skew (maintenance rows belong to the same user), but the shelf's own comment
  says "chatted with". Default: add the filter for consistency; the ranking may
  shift marginally.

### Verified-dropped (do NOT re-fix)

- `src/lib/discord/discord-widget.ts:27` `revalidate: 300` — Discord fetch
  cache, a different concern that merely shares the number with
  `DISCOVER_REVALIDATE_SEC`. Correct as-is.
- Batch C test residuals: the malformed-200 contract is proven at unit level
  (`completion-response.test.ts`), not through a full `runTask`; moderation
  fail-open on a malformed envelope is structurally guaranteed by its
  try/catch. Accepted — full-flow duplicates would re-test the same seam.

---

## Known-deferred — do NOT re-fix (audit residuals, deliberate)

- `card-moderation.ts` hand-rolled `parseVerdict` + co-located prose POLICY
  (audit #5/#6 — safety path, deliberately not zod-ified).
- SSRF resolve-then-pin TOCTOU window (audit #27 residual, documented in
  `ssrf.ts`).
- `Number(x) || fallback` in `instrumentation-node.ts:47-49` /
  `model-capabilities.ts:97` (audit #20 — scoped eslint-disable, `0` not
  meaningful there).
- Extra provider EOT tokens in `response-cleaner.ts` (audit #7 residual).
- Per-tenant / A-B prompt overrides (audit #5 "optional, larger").

---

## Suggested attack order (leverage ÷ effort)

1. **#4** — one-line `env-flags` fix, closes a real auth-safety footgun.
2. **#1 + #2 + drift guard** — one compose edit fixes a whole class; the
   check:env↔compose diff guard prevents recurrence.
3. **#5, #6, #10, #13** — mechanical constant extractions, ~30 min total.
4. **#7 + #8** — shared completion-response schema + AbortSignal on the task
   executor.
5. **#9** — migration (unique index) + on-conflict.
6. **#3** — schedule the product/legal decision; code follows the decision.
7. **#19** — document the mystery flags + add the no-mystery-vars guard (pairs
   with #1's compose-drift guard: the two together close the whole env class).
8. **#11, #12, #14–#18, #20** — as touched.
