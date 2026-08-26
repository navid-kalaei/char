# Fragility fix prompts — batch handoff for AI agents

Companion to `docs/archive/reviews/fragility-sweep-2026-07-19.md` (the findings tracker). Each
batch below is a **self-contained prompt**: paste it into a fresh agent session
as-is. Run the batches **in order** (A's drift guards then police every later
batch). One batch = one branch = one PR.

Finding #3 (account-deletion erasure) is **not** here — it needs your
product/legal decision first; a contingent prompt is at the bottom.

> ## ✅ ALL BATCHES COMPLETE — do not re-run
>
> **Audited 2026-07-19 against the CODE, not the checkboxes** (three parallel
> read-only audits of A–D, plus direct verification of E–H). Every batch is
> implemented. The prompts below are kept as a record of what was asked and as
> reusable templates — but running one now would be a no-op at best.
>
> The audit was not a formality: it found that **B was silently incomplete** —
> `admin-analytics.ts:785` still held a bare `eq(usageEvent.kind, "chat")`, a
> third site that both the #6 and #21 fixes missed *because both of their drift
> guards were scoped to a file list*. Fixed in `097df83d1`, and the guard now
> walks all of `src/`. Lesson worth keeping: **a file-list guard only catches
> what someone remembered to list.** Prefer an all-source scan with an explicit
> allowlist.
>
> **Residuals — NOT batches, tracked in `open-gaps-2026-07-19.md`:**
> 1. **#23** (`discover-segments` kind filter) — the one work item never done;
>    parked pending a product decision, not blocked on engineering.
> 2. **Summariser hang test** — Batch H item 2 asked for a *proven* abort→degrade
>    test using the never-responding-server harness; a static signal guard
>    (`npm run test:provider-signal`) shipped instead. The path is traced and
>    statically guarded, **not proven**. Harness to copy: `scripts/task-exec-tests.ts:79`.
> 3. **Batch G doc updates** — `docs/architecture/auth.md` (account lifecycle) and
>    `storage-guarantees.md` were named by the prompt and skipped. The latter still
>    describes account deletion as leaving partial state.
> 4. **`TASK_PROVIDER_TIMEOUT_MS` is per-ATTEMPT, not per-run** (surfaced by the
>    audit, in no batch): a 3-model fallback chain of hung providers can burn
>    3 × 60s while holding a wallet reserve.

| Batch | Scope | Model | How to run | Risk | Status |
|-------|-------|-------|-----------|------|--------|
| A | Env wiring + mystery flags + 2 drift guards (#1 #2 #4 #17 #19) | **Opus** | Direct prompt (no plan mode, no `/feature`) | Med — security-relevant config | ✅ done — code-verified; both guards live in `env-contract.test.ts`, run in `npm test` |
| B | Constant extraction, byte-identical (#5 #6 #10 #12 #13 #16 #18) | **Sonnet** | Direct prompt | Low — mechanical | ✅ done — **was PARTIAL**; third `kind` site fixed + guard widened (`097df83d1`) |
| C | Task-executor hardening: zod + timeout (#7 #8 #15) | **Opus** | Direct prompt | Med — boundary + billing path | ✅ done — zero `as GenerateResponse` left; abort→settle **proven** by a real hang harness |
| D | `chat_memory_entity` unique index + race (#9) | **Fable** | **Plan mode first**, approve, then implement | High — migration + concurrency + existing-data merge | ✅ done — migration 0021 merges duplicates field-aware before the index; 2-process race test |
| E | Erasure re-drive + error reporting (#11 #14) | **Opus** | **Plan mode first** | Med — privacy-obligation design | ✅ done — merged to main; sink attribution added after (migration 0023) |
| F | SillyTavern naming residue (#20) | **Sonnet** | Direct prompt | Low — rename only, zero behavior | ✅ done — `StMessage` → `WireMessage`; genuine `chat-import/st-*` interchange left intact |
| G | Account-deletion erasure (#3) | **Fable** | Plan mode, after YOUR decision | High — irreversible deletes | ✅ done — **decision was neither (a) nor (b)**: bounded 30-day retention *then* erasure. 2 doc updates outstanding |
| H | Verification-pass leftovers: stray µUSD literals, remaining provider timeouts, segments kind filter (#21 #22 #23) | **Opus** | Direct prompt | Med — one billing-path timeout | ⚠️ **partial** — #21 ✅, #22 ✅ (but hang test not proven), **#23 open** |

Why these modes: `/feature` is tuned for user-facing product features; these are
hardening batches whose definition-of-done is spelled out inside each prompt, so
the skill adds ceremony without value. Plan mode is reserved for D/E/G, where a
design choice exists that you should see before code is written.

Every prompt already includes: the security bar, the exact test suites, the doc
files to update, and the instruction to tick the checkboxes in the sweep doc.

---

## Batch A — env contract: wiring, mystery flags, drift guards ✅ DONE

**Model: Opus · Direct prompt · Branch: `fix/env-contract`**

```text
Read docs/archive/reviews/fragility-sweep-2026-07-19.md findings #1, #2, #4, #17, #19 in full
before touching anything, then fix all five. They share one root cause: the env
contract (what .env.production.example documents and scripts/check-env.mjs
validates) has drifted from what the app container actually receives
(docker-compose.prod.yml passes env via an explicit `environment:` map, NOT
env_file, so any unlisted var is silently dropped).

Work items:

1. (#1) Forward the Langfuse platform vars in the docker-compose.prod.yml app
   service `environment:` block: CHAR_PROMPT_PLATFORM, LANGFUSE_HOST,
   LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY — using the same
   ${VAR:-default} style and a comment matching the block's existing voice.
   Without this, an operator who configures Langfuse per the docs silently gets
   FakePlatform (src/lib/prompts/platform.ts resolvePlatformKind reads blank):
   zero traces AND the per-user trace erasure privacy obligation never runs.

2. (#2) Forward the other documented-but-unforwarded runtime vars in the same
   block: CHAT_RATE_PER_MIN, CHAT_RATE_PER_DAY, CHAR_IMPORT_RATE_* ,
   CHAR_EXPORT_RATE_*, CHAR_LLM_TASK_RATE_*, CHAR_IMPORT_MODERATION,
   CHAR_TRUST_PROXY_HOPS, CHAR_RETENTION_INTERVAL_MS,
   CHAR_MEMORY_JOB_INTERVAL_MS, CHAR_MODEL_CAPS_TTL_SECONDS,
   CHAR_PROMPT_RELOAD_TTL_MS, CHAR_LANGFUSE_TIMEOUT_MS,
   CHAR_LANGFUSE_DELETE_BUDGET_MS, CHAR_CATALOG_SOURCE. Cross-check each var's
   exact name at its read site in src/ before adding — do not guess spellings.

3. (#4) src/lib/auth/auth.ts:156 currently reads
   `enabled: !process.env.AUTH_DISABLE_RATELIMIT`. Replace with the project's
   env-flags helper (src/lib/env-flags.ts — use the disable-semantics helper so
   =0/=false/=off mean "not disabled") so AUTH_DISABLE_RATELIMIT=0 can never
   turn auth rate limiting OFF. Add this flag to the env-flags conformance test
   (src/lib/env-flags.test.ts has a table of flag→file→helper entries; follow
   that pattern). This is a security fix: auth rate limiting protects against
   password guessing and signup abuse.

4. (#17) NEXT_PUBLIC_FORCE_CAPTCHA is read in src/ but is not a Dockerfile ARG
   nor a compose build arg, so it's always empty in the prod client bundle.
   Wire it exactly like the existing NEXT_PUBLIC_* build args (Dockerfile ARG +
   ENV + docker-compose build arg — copy the NEXT_PUBLIC_DISCORD_AUTH_ENABLED
   wiring as the template).

5. (#19) Document the mystery flags. Add to .env.production.example (commented,
   with one-line explanations, matching the file's voice) and to
   scripts/check-env.mjs where appropriate: CHAR_MIGRATE_NONFATAL,
   CHAR_ALLOW_UNRESERVED_REASONING, AUTH_DISABLE_RATELIMIT, CHAR_LLM_TASKS,
   CHAR_CATALOG_SOURCE, CHAR_LANGFUSE_TIMEOUT_MS, CHAR_LANGFUSE_DELETE_BUDGET_MS,
   CHAR_PROMPT_RELOAD_TTL_MS, CHAR_PROMPT_INSPECTOR, CHAR_IMPORT_MODERATION
   (already in check-env, missing from the example). For the dangerous ones
   (CHAR_MIGRATE_NONFATAL, CHAR_ALLOW_UNRESERVED_REASONING,
   AUTH_DISABLE_RATELIMIT) the comment must say plainly they are dev/emergency
   flags that must stay unset in prod. Also VERIFY that the test seams
   CHAR_FAKE_EXTRACTION_ESCALATED, CHAR_FAKE_EXTRACTION_ESCALATED_FINISH, and
   CHAR_FAKE_STRUCTURED_THROW are contained the same way CHAR_FAKE_INFERENCE is
   (NODE_ENV production guard + check:env refusing them in prod). If any is not
   contained, add it to the same containment; report what you found either way.

6. Build TWO permanent drift guards (this is the point of the batch):
   a. compose-forwarding guard: a script or vitest test that parses the
      docker-compose.prod.yml app service `environment:` keys and fails if any
      RUNTIME var required/known by scripts/check-env.mjs is missing from the
      block. Wire it into `npm run check:env` or as a test:* script in
      package.json.
   b. no-mystery-vars guard: greps `process.env.[A-Z_]+` reads under src/ and
      fails on any var absent from the documented set (.env.production.example
      + check-env), with an explicit inline allowlist for framework vars
      (NODE_ENV, NEXT_RUNTIME) and the NODE_ENV-contained CHAR_FAKE_* seams.
   Keep both dependency-free (node + existing devDeps only). Each guard must
   FAIL before your fixes and PASS after — demonstrate this in your report by
   temporarily reverting one wiring line.

Conventions (CLAUDE.md is loaded — follow it): env booleans/numbers only via
src/lib/env-flags.ts; no new dependencies; match existing comment style.

Verification (all must pass): npx tsc --noEmit, npm run lint, npm test,
npm run check:env, npm run test:2fa (you touched auth.ts), plus your two new
guards. Run the env-flags test file directly as well.

Docs to update: docs/operations/deployment.md (§0 agent runbook + the env
section — mention both guards and the forwarding requirement),
.env.production.example (per item 5). Update docs/archive/reviews/fragility-sweep-2026-07-19.md:
tick #1, #2, #4, #17, #19 checkboxes [x] with a one-line note each.

When everything passes, commit on a new branch fix/env-contract using the
git-committer agent. Report honestly: list every var wired, every var
documented, the seam-containment verdict, and anything you could NOT verify.
```

---

## Batch B — constant extraction (byte-identical behavior) ✅ DONE

**Model: Sonnet · Direct prompt · Branch: `fix/shared-constants`**

```text
Read docs/archive/reviews/fragility-sweep-2026-07-19.md findings #5, #6, #10, #12, #13, #16,
#18 in full, then fix all of them. This batch is purely mechanical constant
extraction: RUNTIME BEHAVIOR MUST BE BYTE-IDENTICAL. If any existing test's
output changes, you made a mistake — stop and re-check rather than updating the
test.

Work items:

1. (#5) src/lib/prompts/platform.ts:295 and
   src/lib/memory/memory-backfill.ts:114 divide costMicro by a bare 1_000_000.
   Import MICRO_PER_USD from src/lib/billing/usage-pricing.ts instead (it
   already exists and is used by ~15 files). These are money paths.

2. (#6) The literal `ue.kind = 'chat'` is re-typed in raw SQL at
   src/lib/discover/discover-trending.ts:54, discover-popularity.ts:32,
   discover-engaging.ts:45, and src/lib/analytics/admin-analytics.ts:126, while
   the authoritative union lives in src/lib/billing/usage-log.ts:24. Export a
   constant (e.g. USAGE_KIND_CHAT) from usage-log.ts and interpolate it into
   those queries via the existing sql template mechanics (check how other
   trusted constants are interpolated in those files — parameter or sql.raw of
   a known-safe constant; never interpolate anything user-derived).

3. (#10) MIN_USERS = 3 is declared independently in
   src/lib/discover/discover-segments.ts:37 and discover-engaging.ts:26 — it is
   a k-anonymity privacy floor and the two comments claim they match. Create
   ONE shared constant (e.g. DISCOVER_PRIVACY_MIN_USERS) in an appropriate
   discover module and import it in both. Do NOT touch trending's
   MIN_RECENT_USERS = 2 — that one is deliberately different.

4. (#12) src/lib/billing/wallet-analytics.ts:150-153 repeats
   interval '30 days' four times, and the window leaks into field names
   (chargebacks30dMicro etc., lines 134-137) through
   src/app/api/admin/billing/risk/route.ts:40-43 into the "Chargebacks (30d)"
   label in src/app/(app)/admin/billing/risk-review.tsx:155. Add a
   CHARGEBACK_WINDOW_DAYS constant, interpolate it into the SQL, and derive the
   UI label string from it so label and query can never disagree. Renaming the
   wire field names is OPTIONAL — if you rename, update every consumer; if not,
   add a comment on the field explaining the name is historical and the window
   is CHARGEBACK_WINDOW_DAYS.

5. (#13) revalidate: 300 is copied across discover-trending.ts:89,
   discover-popularity.ts:49, discover-segments.ts:72, discover-engaging.ts:75,
   and src/lib/characters/public-library.ts:76, each commented "matching the
   others". Single-source one DISCOVER_REVALIDATE_SEC constant and import it at
   all five sites; delete the now-redundant "matches X" comments.

6. (#16) 86_400_000 (one day in ms) appears bare at
   src/app/(app)/admin/analytics/ui.tsx:17, admin/analytics/page.tsx:578, and
   admin/users/[userId]/user-activity.tsx:62, and under ad-hoc local names
   (MS_PER_DAY in run-lifecycle.ts:28, DAY_MS in (public)/page.tsx:45 and
   discord/discord-funnel.ts:32). Export ONE shared MS_PER_DAY from a sensible
   cross-cutting home (src/lib/now.ts fits the project's lib-root rules) and
   replace the bare literals and local aliases with the import. Leave
   DEBOUNCE_MS in billing/notify.ts and the DEFAULT_*_INTERVAL_MS in
   instrumentation-node.ts alone — same value, different meaning.

7. (#18) Three minor items: (a) unify the discover shelf caps TREND_CAP /
   SEGMENT_CAP / ENGAGING_CAP (all 40) into one DISCOVER_SHELF_SIZE ONLY if
   after reading the three modules you judge they are conceptually one value —
   otherwise leave and note why. (b) Extract the duplicated
   `process.env.APP_URL || process.env.BETTER_AUTH_URL || "http://localhost:3000"`
   chain from src/lib/billing/stripe.ts:65 and src/lib/billing/notify.ts:21
   into one resolveAppUrl() helper in the billing domain. (c) In
   src/lib/analytics/admin-analytics.ts:289 and :477 the raw-SQL array_agg
   result is cast `as string[]` — replace with a small runtime coercion that
   filters non-strings/nulls.

Add drift-guard coverage per the project convention (CLAUDE.md hygiene rule 3):
for #6 and #10, a small test that fails if the bare literal reappears or the
constants diverge (grep-based or value-equality — match the style of existing
drift-guard tests, e.g. the chat-import limits one).

Verification (all must pass): npx tsc --noEmit, npm run lint, npm test,
npm run test:billing, plus the discover/analytics-related test:* suites listed
in package.json that cover the files you touched.

Docs: none of these change architecture; only update
docs/archive/reviews/fragility-sweep-2026-07-19.md — tick #5, #6, #10, #12, #13, #16, #18 with
a one-line note each (including any "left as-is because..." verdicts).

When everything passes, commit on a new branch fix/shared-constants using the
git-committer agent. Report honestly, listing any site you deliberately left
unchanged and why.
```

---

## Batch C — task-executor hardening: zod boundary + timeout ✅ DONE

**Model: Opus · Direct prompt · Branch: `fix/task-executor-hardening`**

```text
Read docs/archive/reviews/fragility-sweep-2026-07-19.md findings #7, #8, #15 in full, then fix
all three. Also read docs/architecture/zod-validation.md and the task-executor
flow end to end (src/lib/prompts/task-executor.ts, including the
reserve→claim→call→settle sequence) BEFORE editing — #8 touches a billing path
and the reserve/settle ordering invariants in src/lib/billing/timing.ts must
not be disturbed.

Work items:

1. (#7) The non-streaming provider completion response is consumed via
   `(await res.json()) as GenerateResponse` with no validation at FOUR sites:
   src/lib/prompts/task-executor.ts:478, src/lib/memory/summariser.ts:169,
   src/lib/entity-extraction/index.ts:366, and the equivalent in
   src/lib/characters/card-moderation.ts. Define ONE shared zod schema for the
   OpenAI-compatible non-streaming completion shape (choices/message/content,
   usage, error) in the inference domain (src/lib/inference/ — near the
   existing provider response handling; check what partial schemas already
   exist there and REUSE/extend rather than duplicating). safeParse at all four
   sites. On parse failure: classify via src/lib/upstream-error.ts and report
   via src/lib/report-error.ts — never leak the raw provider body to the
   client, and never let a malformed 200 body (JSON null, array, HTML) throw a
   raw TypeError. Keep the schema TOLERANT (optional fields, passthrough of
   unknown keys is fine) — the goal is safe access, not strictness that breaks
   working providers. CAUTION for card-moderation.ts: its verdict PARSER
   (parseVerdict) is deliberately hand-rolled and out of scope — only the HTTP
   response envelope gets the schema, do not touch the verdict parsing.

2. (#8) src/lib/prompts/task-executor.ts:472 (and the fallback-model loop at
   ~:280) calls nonStreamNativeGenerate with NO AbortSignal, while the signal
   param exists and is used elsewhere (src/lib/inference/provider.ts:415). Add
   an AbortSignal.timeout with a NAMED constant for the budget (place it with
   the executor's other constants; pick a value consistent with the task-type
   maxTokens and document the reasoning in a comment). On abort: the existing
   error path must run so the claim row is marked failed and the reserve is
   settled/released — trace this and prove it in a test. A hung provider must
   no longer pin the request indefinitely while holding a wallet reserve.

3. (#15) src/lib/prompts/tokenizer.ts:215 casts the parsed
   data/model-context-windows.json snapshot `as Record<string, SnapModel>`.
   Add a small zod schema; on a malformed entry, drop that entry and report
   via report-error (fail loud in dev, degrade gracefully in prod) instead of
   silently feeding wrong numbers into context-window/cost math.

Security bar for this batch: these are external-boundary fixes. Tests MUST
cover the hostile/failure paths, not just happy paths:
- provider returns JSON null / an array / HTML with 200 status → classified
  error, no raw TypeError, no raw body leaked in the API response
- provider hangs → request aborts within budget, claim marked failed, reserve
  not leaked (assert via the ledger/reserve state the billing tests use)
- malformed snapshot entry → dropped + reported, other entries still served
Extend the existing suites rather than inventing new harnesses:
npm run test:task-exec patterns for the executor, the memory-tests scripts for
summariser/extraction, and the existing tokenizer tests. Use the CHAR_FAKE_*
seams for provider fakery — do not add new fake seams without mirroring the
existing NODE_ENV containment.

Verification (all must pass): npx tsc --noEmit, npm run lint, npm test,
npm run test:task-exec, npm run test:billing, the memory test scripts covering
summariser/extraction, and the tokenizer/context-budget suites.

Docs: update docs/architecture/zod-validation.md with the new shared completion
schema (where it lives, that all non-streaming provider reads must use it). If
docs/architecture/prompts.md describes the task-executor flow, add the timeout
budget to it. Tick #7, #8, #15 in docs/archive/reviews/fragility-sweep-2026-07-19.md.

When everything passes, commit on a new branch fix/task-executor-hardening
using the git-committer agent. Report honestly — especially whether the
abort→settle path is PROVEN by a test or only traced by reading.
```

---

## Batch D — `chat_memory_entity` uniqueness + race (#9) ✅ DONE

**Model: Fable · PLAN MODE FIRST — approve the plan before any code · Branch: `fix/memory-entity-unique`**

```text
Enter plan mode. Do not write code until I approve the plan.

Read docs/archive/reviews/fragility-sweep-2026-07-19.md finding #9,
docs/architecture/storage-guarantees.md, docs/operations/db-migrations.md, and
then the actual code paths end to end: src/lib/entity-extraction/index.ts
(applyExtraction around :1078 and commitExtraction), 
src/lib/memory/chat-memory-entities.ts:383-489, and the schema in
src/db/schema/chat-memory.ts.

The problem: the truncation-recovery applyExtraction path runs OUTSIDE
commitExtraction's withChatTx advisory lock and dedups entities via a lock-free
SELECT→match→INSERT, and chat_memory_entity has NO unique index on
(chat_id, name). Concurrent extraction (truncation recovery racing the next
turn's locked commit) can insert duplicate entities; the drawer shows dupes and
the injection roster double-counts salience. The inline "dedups by name"
comment is false under concurrency.

Your plan must decide and justify:
1. The constraint shape: unique on (chat_id, name)? Case/whitespace
   normalization first? Check how matchExisting and the entity-resolution
   scoring (best-match write-side resolution) compare names — the DB constraint
   must agree with the app-level matching semantics, or near-duplicate variants
   ("Alice" vs "alice") will conflict where the app intended a variant merge.
2. Existing-data cleanup: production may already contain duplicates; the
   migration must MERGE them (decide the merge rule: keep highest salience?
   newest? merge fields?) BEFORE creating the index, in the same migration,
   deterministically. Respect per-user isolation: all cleanup scoped through
   the chat's owning user.
3. Write-path change: on-conflict handling (upsert/merge) at the insert sites
   so the constraint is a backstop, not a new crash path — a violation must
   never surface to the user or kill an extraction pass.
4. Whether applyExtraction should ALSO take the chat advisory lock
   (withChatTx), or whether the unique index alone is sufficient — read the
   truncation-recovery design (pointer held, deliberately un-committed) before
   proposing; do not break its billing semantics (truncation recovery is
   deliberately not billed).

After I approve: implement via a Drizzle migration per
docs/operations/db-migrations.md (app tables only — nothing Better Auth here),
fix the false comment, and add tests:
- concurrency: two racing extraction commits for the same chat produce ONE
  entity row (extend npm run test:concurrency — it already forks a second
  process for advisory-lock tests; follow that pattern)
- migration merge: seed duplicate rows, run the migration, assert the
  deterministic merge result
- cross-user isolation: the cleanup/merge for user A's chats cannot touch user
  B's rows (this is the project's non-negotiable invariant)
- normal extraction + truncation recovery still pass: run the memory test
  scripts (test:memory and the memory-tests items covering truncation recovery)

Verification: npx tsc --noEmit, npm run lint, npm test, npm run test:memory,
npm run test:concurrency, and a local migration run against a scratch database
(never against live data).

Docs: update docs/architecture/storage-guarantees.md (the new uniqueness
invariant + which paths hold the lock) and tick #9 in
docs/archive/reviews/fragility-sweep-2026-07-19.md.

When everything passes, commit on a new branch fix/memory-entity-unique using
the git-committer agent. Report honestly: state plainly whether the race is
CLOSED by the constraint or only narrowed, and what the merge rule does to
pre-existing duplicate data.
```

---

## Batch E — erasure re-drive + error-report routing (#11, #14) ✅ DONE

**Model: Opus · PLAN MODE FIRST · Branch: `fix/erasure-redrive`**

```text
Enter plan mode. Do not write code until I approve the plan.

Read docs/archive/reviews/fragility-sweep-2026-07-19.md findings #11 and #14, then the code:
src/lib/prompts/platform.ts:321-406 (deleteTraces + its budget),
src/lib/prompts/run-lifecycle.ts (retention loop + account-cleanup hook),
src/lib/auth/account-cleanup.ts, src/instrumentation-node.ts (how the retention
loop is scheduled/locked), and src/lib/analytics/analytics-events.ts:109-125.

Problem #11 (the design item): the per-user Langfuse trace delete is bounded by
a 30s budget and MAX_DELETE_PAGES; on overrun it reportErrors "incomplete" and
returns. The account is already deleted, so NOTHING re-drives the erasure — the
user's traces stay queryable until the age-based prune (RAW_BODY_RETENTION_DAYS
= 30 days). This silently defers a privacy-erasure obligation on an 18+
platform. Your plan must propose the re-drive mechanism; the natural shape is a
small pending_erasure table (userId + attempts + timestamps) written BEFORE the
first delete attempt and cleared only on VERIFIED completion, drained by the
existing retention loop each tick (respect its existing advisory-lock and
re-entrancy guards — no new loop). Plan must cover: crash between account
delete and first attempt (row written first = safe), Langfuse being DOWN during
deletion (row persists, retried next tick), attempt capping + loud report if it
NEVER completes (never a silent give-up), and idempotency (deleting traces for
an already-clean userId is a no-op). Note deletion latency in Langfuse is
asynchronous (~40s+) — completion verification must tolerate that.

Problem #14 (mechanical, include in same branch): analytics-events.ts swallows
every sink failure to console.warn only. Keep the best-effort/never-throw
semantics (analytics must never break a user request) but route failures
through src/lib/report-error.ts, rate-limited/deduped so a persistent DB issue
produces a bounded number of reports rather than a flood — check report-error's
existing dedup capabilities first and reuse them if present.

Security/privacy bar: #11 IS a privacy control. Tests must cover the failure
paths: budget exceeded → pending row survives and a later tick completes the
delete; Langfuse unreachable → retried, not dropped; completed → row cleared,
no re-delete loop; and the account-cleanup hook ordering (row exists before the
user row is gone). Extend the existing suites: test:prompt-lifecycle and the
langfuse retention tests (they run against the local Langfuse stack — it must
be up: npm run langfuse:up; if it is not available, use the FakePlatform
seam for the logic tests and say clearly in your report which assertions ran
against the real stack and which did not).

If the pending_erasure table is new: Drizzle migration per
docs/operations/db-migrations.md.

Verification: npx tsc --noEmit, npm run lint, npm test,
npm run test:prompt-lifecycle, the langfuse retention suite, and
npm run test:analytics (you touched the events sink).

Docs: update the Langfuse/prompt-lifecycle architecture doc (the one
describing R15b erasure) with the re-drive design; tick #11 and #14 in
docs/archive/reviews/fragility-sweep-2026-07-19.md.

When everything passes, commit on a new branch fix/erasure-redrive using the
git-committer agent. Report honestly, including the real-stack vs fake-seam
test coverage split.
```

---

## Batch F — SillyTavern naming residue (#20) ✅ DONE

**Model: Sonnet · Direct prompt · Branch: `fix/st-naming-residue`**

```text
Read docs/archive/reviews/fragility-sweep-2026-07-19.md finding #20, then fix it. This is a
RENAME/COMMENT-ONLY batch: zero behavior change, no logic edits, no test-output
changes. The SillyTavern runtime decoupling is already complete (inference goes
directly to providers via the AI SDK; docker-compose.yml:8 declares no ST
dependency) — what remains is misleading naming that sends readers hunting for
a server that does not exist.

Work items:

1. src/lib/connection/connection.ts — the module comment claims it builds
   "SillyTavern request bodies for /api/backends/chat-completions/..." and
   cites st/src/endpoints/backends/chat-completions.js, a path that no longer
   exists anywhere. Rewrite the module comment to describe what it actually is:
   the OpenAI-compatible chat-completions wire shape sent directly to
   providers. Rename the St-prefixed exported types (StMessage, and any
   StGenerateBody-style siblings) to Wire-/OpenAI-compat-appropriate names,
   updating ALL importers (use project-wide search; intra-lib imports use the
   @/lib/... alias so this is mechanical). Rename local comments like "Build
   the body for ST generate" accordingly.

2. src/lib/connection/providers.ts:5-6 — same stale contract citation; rewrite.

3. Sweep the remaining ST-attribution comments and adjust to say
   "format-compatible with SillyTavern" ONLY where import/export compatibility
   is genuinely the point: src/lib/personas/personas.ts:25,
   src/lib/memory/embedder.ts, src/lib/memory/vector-store.ts,
   src/lib/prompts/templating.ts, and any comment your search finds that
   implies a LIVE SillyTavern dependency. DO NOT touch the genuine interchange
   layer — src/lib/chat-import/st-*.ts, character card v2/v3 handling,
   lorebook-types.ts keep their names and framing (ST file-format
   compatibility is their actual purpose).

Constraints: no logic changes whatsoever. If a rename would change a
user-visible string, a wire field, a DB value, or anything serialized — STOP
and leave that one, noting it in your report. Type renames only.

Verification: npx tsc --noEmit (this is the main proof for a rename), npm run
lint, npm test, npm run test:inference, npm run test:connection-picker. All
must pass with zero test modifications.

Docs: grep docs/ for the renamed type names and update references (skip
docs/archive/ — history stays as written). Tick #20 in
docs/archive/reviews/fragility-sweep-2026-07-19.md.

When everything passes, commit on a new branch fix/st-naming-residue using the
git-committer agent. Report any comment you intentionally left and why.
```

---

## Batch G — account-deletion erasure (#3) ✅ DONE (decision made: bounded retention, then erase)

**Model: Fable · Plan mode · Branch: `fix/account-erasure` · Run LAST**

> **RESOLVED 2026-07-19 — neither (a) nor (b) as written.** The owner chose a
> third option: **bounded retention, then erasure.** Chat content survives
> `DELETED_ACCOUNT_RETENTION_DAYS = 30` after account deletion (so a late abuse
> report or chargeback can still be investigated), then is hard-deleted by the
> daily retention sweep — see `src/lib/auth/account-erasure.ts` and finding #3 in
> the sweep doc. Implemented without a new table: the `deleted_account_audit`
> tombstone is the queue. Tests: `npm run test:account-erasure` (35).
> **Outstanding from this prompt:** the `docs/architecture/auth.md` and
> `storage-guarantees.md` updates it asked for were not done.
>
> The (a)/(b) text below is kept as the record of the question that was asked.

Decide first: when a user deletes their account, should their raw content
(`chat`, `chat_message`, `message_swipe`, `chat_memory_entity`,
`chat_scene_state`, `vector_memory`) be **(a) erased** like `llm_task_run`
already is, or **(b) retained**, with the "legal/ToS hard requirement" comment
in `account-cleanup.ts` corrected and the retention posture documented?

Then paste ONE of these:

**If (a) — erase:**

```text
Enter plan mode. Do not write code until I approve the plan.

Decision made: account deletion must ERASE the user's raw content, consistent
with the existing llm_task_run purge in src/lib/auth/account-cleanup.ts
(retireDeletedUser), which cites a legal/ToS requirement to purge raw
user-authored content.

Read account-cleanup.ts, the FK graph for chat, chat_message, message_swipe,
chat_memory_entity, chat_scene_state, and vector_memory in src/db/schema/, and
docs/architecture/storage-guarantees.md. Also read finding #3 in
docs/archive/reviews/fragility-sweep-2026-07-19.md and finding #11 / Batch E's pending_erasure
mechanism if it has landed (fix/erasure-redrive branch) — deletion of large
chat histories may exceed a request budget the same way Langfuse deletes do,
and should reuse that re-drive pattern rather than inventing a second one.

Your plan must cover: deletion order respecting FKs (child tables via CASCADE
or explicit deletes — verify which FKs actually cascade rather than assuming);
strict per-user scoping on EVERY delete (the project's non-negotiable
invariant — a bug here is a catastrophic cross-user data loss, so every delete
is scoped by userId or an owned-parent subquery, and tests must prove user B's
data survives user A's deletion); batching for large histories; interaction
with the published_character catalog (published entries are designed to
survive publisher deletion — do NOT delete those, confirm against
docs and the discover-catalog design); avatar blobs (bytea, deduped — check
refcounting before deleting); and idempotency if the cleanup crashes midway
and re-runs.

Tests are the batch: cross-user isolation (A deleted, B intact — byte-for-byte
on B's rows), completeness (every listed table empty for the deleted userId),
crash-resume (kill mid-cleanup, re-run, converges), and published-character
survival. Extend the existing account-cleanup/test suites; run
npm run test:secrets, test:character-store, test:chat-export,
test:characters-native (the cross-user isolation suites), test:memory, and
npm test, npx tsc --noEmit, npm run lint.

Docs: update docs/architecture/auth.md (account lifecycle) and
storage-guarantees.md; fix the account-cleanup.ts comments to state the full
posture. Tick #3 in docs/archive/reviews/fragility-sweep-2026-07-19.md.

Commit on fix/account-erasure via the git-committer agent when green. Report
honestly — especially any table you did NOT erase and why.
```

**If (b) — retain:**

```text
Decision made: account deletion RETAINS chat content; only llm_task_run raw
bodies are purged. The current code is correct; the comments and docs are not.

In src/lib/auth/account-cleanup.ts, rewrite the retireDeletedUser comment so it
no longer implies a general purge requirement: state precisely WHY llm_task_run
is purged and that chat/memory content is retained by policy. Document the
retention posture in docs/architecture/auth.md (account lifecycle section) —
what is kept, what is purged, and the age-based backstops that still apply
(RAW_BODY_RETENTION_DAYS for task-run bodies and Langfuse traces). Tick #3 in
docs/archive/reviews/fragility-sweep-2026-07-19.md as [x] with "decision: retain; docs
aligned". No behavior change, so verification is npx tsc --noEmit + npm run
lint + npm test. Commit on fix/account-erasure via the git-committer agent.
```

---

## Batch H — verification-pass leftovers (#21 #22 #23) ⚠️ PARTIAL — #23 still open

**Model: Opus · Direct prompt · Branch: `fix/verification-leftovers`**

```text
Read docs/archive/reviews/fragility-sweep-2026-07-19.md findings #21, #22, #23 (the
"Post-sweep additions" section) in full. These are same-class instances the
original sweep never enumerated, found by a code-level audit after batches A–C
landed. Respect the "Verified-dropped" list in that section — do not touch
those sites.

Work items:

1. (#21) Import MICRO_PER_USD (src/lib/billing/usage-pricing.ts) at the two
   display-path µUSD→USD conversions:
   src/app/(app)/settings/billing/billing-form.tsx:153 and
   src/app/(app)/admin/analytics/page.tsx:47. Do NOT touch the "1.2M"
   count-formatting in charts.tsx / admin-user-cells.tsx or usage-pricing.ts's
   per-million-token math — same number, different meanings. Also replace the
   bare literal in eq(usageEvent.kind, "chat") at src/lib/billing/usage-log.ts
   (~:250) with USAGE_KIND_CHAT, exported in the same file. Byte-identical
   runtime behavior for all of #21.

2. (#22) Give the five remaining no-signal provider calls an
   AbortSignal.timeout with a NAMED per-path budget constant, mirroring
   TASK_PROVIDER_TIMEOUT_MS in src/lib/prompts/task-executor.ts (which also
   documents the reasoning pattern to follow):
   - src/lib/memory/summariser.ts:140,152 — do this one FIRST and prove it:
     it runs inside chat-turn processing while a wallet reserve is held. Trace
     what catches the throw (the chat route's summariser call site) and assert
     the turn degrades the way an ordinary summariser error already does —
     extend the memory test scripts with a hang test modeled on the #8 harness
     in scripts/task-exec-tests.ts (local never-responding HTTP server +
     file-only char catalog via CHAR_MODELS_CONFIG/CHAR_CATALOG_SOURCE).
   - src/lib/entity-extraction/index.ts — thread a signal through BOTH the
     free-text call and the structured path's opts.signal
     (src/lib/inference/provider.ts structuredNativeGenerate already accepts
     it). Same budget family as the summariser.
   - src/lib/characters/card-moderation.ts:148 — timeout lands in the existing
     fail-open catch (verdict ALLOW); small budget, it generates ~200 tokens.
   - src/app/api/connection/test/route.ts:104 and
     src/lib/billing/char-health.ts:107 — short probe budgets; a hang must not
     pin the request/health loop.
   Use test seams (an injectable timeout like RunTaskArgs.providerTimeoutMs),
   NOT env vars — batch A's no-mystery-vars guard fails on undocumented env
   reads. Do not disturb the reserve/settle ordering invariants
   (src/lib/billing/timing.ts).

3. (#23) Add `kind = ${USAGE_KIND_CHAT}` to the discover-segments query
   (src/lib/discover/discover-segments.ts), aligning it with the other three
   shelves and its own "chatted with" comment. This may shift the ranking
   marginally — say so in the commit body. If you find evidence the omission
   was deliberate (a comment, a test asserting otherwise), STOP and report
   instead of changing it.

Verification (all must pass): npx tsc --noEmit, npm run lint, npm test,
npm run test:task-exec, npm run test:billing, npm run test:memory,
npm run test:inference, plus the discover/analytics suites
(test:analytics, test:analytics-chatrun, test:analytics-demographics).

Docs: tick #21, #22, #23 in docs/archive/reviews/fragility-sweep-2026-07-19.md with a
one-line note each. No architecture docs change unless you add a new shared
constant module (you should not need one).

When everything passes, commit on a new branch fix/verification-leftovers
using the git-committer agent. Report honestly — especially whether the
summariser abort→degrade path is PROVEN by a test or only traced.
```

---

## Operating notes

- **Order (historical — all batches are now complete):** A → B → C → D → E → F,
  G last (it depends on E's re-drive pattern if you choose erase). Land each
  branch before starting the next — A's guards and B's constants are imported by
  later batches. **H** (verification-pass leftovers, added 2026-07-19 after A–C
  landed) is independent of D–G — run it any time after C is merged; it builds on
  C's timeout pattern and hang harness.
- **What the 2026-07-19 code audit taught us,** worth applying to the next sweep:
  the checkbox trackers were *wrong* — batch B read as complete while a third
  `kind = 'chat'` site survived, because the guards written to prevent exactly
  that drift were scoped to a hand-maintained file list. **Audit against the code,
  and prefer all-source scans with an explicit allowlist over file lists.** Also:
  a guard you have never watched FAIL is not yet a guard — negative-test each one
  by reintroducing the regression it exists to catch.
- **Model rationale:** Sonnet for mechanical byte-identical edits (B, F);
  Opus where a schema/timeout/reporting design must fit existing billing and
  error-handling seams (A, C, E); Fable where a mistake destroys data —
  migration + concurrency (D) and irreversible deletes (G).
- **Every batch:** the agent updates the sweep-doc checkboxes, so
  `docs/archive/reviews/fragility-sweep-2026-07-19.md` stays the single progress tracker.
- If an agent reports a test it could NOT run (e.g. Langfuse stack down), treat
  the batch as unverified on that axis and re-run before landing.
