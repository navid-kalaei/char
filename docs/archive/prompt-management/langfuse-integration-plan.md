# Iteration 6 — Adopt Langfuse (self-hosted) as the derived trace platform

> **ARCHIVED 2026-08-22.** Shipped 2026-07-18; every §7 checkbox re-verified
> against the code on archive. Runbook: `docs/operations/langfuse-local-dev.md`.

Status: **SHIPPED (2026-07-18)** — all four phases done, verified end-to-end against a
real local Langfuse (v3.221.1). Closes the prompt-management v1 build
(`prompt-management-build-plan.md` iteration 6): `FakePlatform` swapped for the real
self-hosted platform behind `CHAR_PROMPT_PLATFORM` (default `fake`). Decision of record:
**D1 = ADOPT Langfuse, self-hosted.** See the "Definition of iteration closed" checklist
(§7) for the per-item verification.

> **Read first:** `prompt-management-requirements.md` §0 (residency + the two gates),
> `prompt-store.md`, and `langfuse-integration-plan.md` (this doc). The platform-
> selection research that picked Langfuse is summarised at the bottom.

---

## 0. The load-bearing design decision (read before anything)

**Postgres stays the system of record. Langfuse is a DERIVED, rebuildable trace sink
— nothing more.** This is not a detail; it is the whole safety model:

- **Prompts are NOT moved to Langfuse.** `getActivePrompt()` keeps reading the
  authoritative `llm_prompt` Postgres row. The `/admin/prompts` editor you already
  built stays the prompt CMS. We do **not** adopt Langfuse's prompt-management
  feature — it duplicates what exists and would make serving prompts depend on
  Langfuse availability. `PromptPlatform.getActive` continues to read Postgres in
  the real adapter exactly as `FakePlatform` does today.
- **Only `writeTrace` and `deleteTraces` talk to Langfuse.** Traces are a derived
  copy for the observability/eval UI. Langfuse down = degraded dashboard, never data
  loss and never a broken task.
- **Every Langfuse call is best-effort and non-blocking.** `writeTrace` must never
  throw into the task path; `deleteTraces` must never fail an account deletion. Both
  are timeout-bounded; failures go to `report-error.ts`.

If you internalise one thing: **the app must behave identically whether
`CHAR_PROMPT_PLATFORM=fake` or `=langfuse`, except that the latter also mirrors
traces to a dashboard.** That property is what every test asserts and what makes the
swap reversible.

---

## 1. What Langfuse costs you (so the plan is honest)

Self-hosted Langfuse v3 is **five stateful services**: its own Postgres (control
plane), **ClickHouse** (trace store), **Redis/Valkey** (cache + BullMQ queue),
**S3/MinIO** (raw event/media blobs), plus **Web + Worker** app containers.

- Realistic floor: an **8 GB** box to boot, **16 GB / 4-vCPU** for production comfort.
  (**Empirically confirmed in the Phase 0 spike, 2026-07-17:** the stack OOM-killed its
  Postgres on a 6 GB / no-swap Colima VM; a bump to 10 GB + swap was needed to run it
  reliably. Do not attempt to boot the stack under 8 GB.)
  ClickHouse alone wants **4–8 GB RAM** and runs its own background merges; Redis is
  small (**100–500 MB**, but `maxmemory-policy=noeviction` — the queue errors rather
  than evicting, so monitor depth); MinIO grows with retention.
- **You cannot offload any of it to managed services** (ClickHouse Cloud, Upstash,
  AWS S3) — the no-egress gate forbids intimate content leaving your infra. The
  residency requirement that motivated adopting a platform is exactly what forces you
  to self-host the whole stack.
- Backups now cover **3 stores** (Langfuse-Postgres + ClickHouse + MinIO), not one.

This is the operational tax. The plan below isolates it behind an env flag so you can
turn it off instantly and so the app never hard-depends on it.

---

## 2. Patterns to stick with (non-negotiable — these prevent the bug classes)

1. **The SDK is imported in EXACTLY ONE module** (`src/lib/prompts/platform.ts`), the
   golden rule from the build plan. A grep-guard test fails the build if the Langfuse
   SDK is imported anywhere else. The rest of the app knows only the `PromptPlatform`
   interface (`getActive` / `writeTrace` / `deleteTraces`).
2. **Postgres authoritative, Langfuse derived** (§0). `getActive` reads Postgres.
3. **Best-effort, timeout-bounded, never-throw** platform calls. Wrap every Langfuse
   call in a bounded timeout + `try/catch` → `reportError`; the return path to the
   task is unaffected. Mirror the existing `writeTrace` contract comment.
4. **Selector through `env-flags.ts`.** `CHAR_PROMPT_PLATFORM` is a closed union
   (`fake | langfuse`) resolved once; `default: assertNever`. Never
   `process.env.X === "..."`. Config numbers (timeouts, TTLs) go through `numEnv`.
5. **zod `safeParse` at the Langfuse response boundary** (fragility rule 4). Anything
   read back from the SDK/REST is validated, never `as T`.
6. **Secrets via env, scrubbed.** `LANGFUSE_SECRET_KEY` lives in env like
   `STRIPE_SECRET_KEY` — never committed, never logged, added to the
   `sentry-scrub.ts` allowlist so it can't leak in a trace. (DB-stored creds would use
   `crypto/secret-box.ts`, but env is correct here.)
7. **Single-source constants.** Reuse `RAW_BODY_RETENTION_DAYS` from
   `run-lifecycle.ts` — the Langfuse prune uses the SAME window, no second literal.
8. **Don't destabilise the memory tier (C4).** Langfuse only ever sees the task-prompt
   family (`llm_task_run`). The summariser/extractor pipelines are untouched.
9. **No new user-facing behaviour.** No new routes expected. If an admin "open in
   Langfuse" deep-link is added, it is `withAdmin` and logs the access (R15), like the
   existing raw-run reveal.

---

## 3. Security considerations (this is an 18+ content platform — these are gates, not polish)

- **No-egress hard guard.** `LANGFUSE_HOST` must point at your own self-hosted
  instance. `npm run check:env` MUST **fail the deploy** if `LANGFUSE_HOST` matches
  `cloud.langfuse.com` / `*.langfuse.com` while `CHAR_PROMPT_PLATFORM=langfuse` — an
  accidental cloud host would exfiltrate intimate content. This guard is the single
  most important line of code in the iteration.
- **Blob deletion actually happens (Langfuse issue #8834).** Older Langfuse left raw
  payloads in MinIO after a trace delete. **Verify on the exact version you deploy**
  that `deleteTraces(userId)` removes the ClickHouse rows AND the MinIO objects.
  Iteration test asserts it. If it doesn't, per-user erasure silently leaves intimate
  bodies in blob storage — a direct legal/ToS breach (R15b). This is the T5 gate.
- **Trace payloads are intimate content.** Same retention (D10c), access (R15), and
  backup-encryption posture as the main DB. The Langfuse datastores are a **second
  intimate-content corpus** — encrypt backups at rest.
- **Langfuse is a second privileged surface.** Admins viewing traces in the Langfuse
  UI is raw-content access. Put Langfuse behind your network perimeter (private
  network, not public), enable its RBAC/SSO to match the admin+2FA posture (C3), and
  treat its login as equivalent-strength admin auth.
- **Network posture.** App → Langfuse over an internal Docker/private network only.
  MinIO and ClickHouse are never publicly exposed. The Langfuse Web console is
  admin-only (VPN / SSO / IP-allowlist).
- **Per-user isolation preserved.** Every trace is tagged `userId`; deletion is by
  `userId`. Never send another user's id; the id comes from the same session-derived
  value the run row uses.
- **Secret hygiene.** `LANGFUSE_SECRET_KEY` (write-scoped) + public key in env,
  scrubbed from Sentry, never in logs or client bundles (they are server-only; no
  `NEXT_PUBLIC_` prefix).

---

## 4. The phases

Each phase is independently shippable and reversible (the flag defaults to `fake`
until the very end). Ship → `/review` → `/ship` before the next.

### Phase 0 — Spike + gate verification (NO app code, a go/no-go)

Stand up Langfuse locally on Colima, create a project, and **prove the two hard gates
by hand** before writing a line of adapter code. If a gate fails on the version you
can self-host, the whole iteration stops and you stay in-house (Plan B). Deliverables:
a working `docker-compose` for the Langfuse stack, API keys in local env, and a
written PASS/FAIL on: (a) fully self-hosted, no egress; (b) per-user trace deletion
that removes ClickHouse rows **and** MinIO blobs (#8834).

### Phase 1 — The `LangfusePlatform` adapter (writeTrace + deleteTraces)

Implement the real adapter in the ONE module, selector-gated, still defaulting to
`fake`. `getActive` keeps reading Postgres. All iter-1..5 tests stay green (they run
against `fake`); new tests cover the Langfuse path against the local instance.

### Phase 2 — Deploy pipeline + config + observability + kill switch

Wire `LANGFUSE_*` + `CHAR_PROMPT_PLATFORM` through `.env.production.example`,
`check:env` (incl. the no-egress guard), the Dockerfile/compose, and
`deployment.md` §0 + §8 (the Langfuse stack, migrate-before-boot, health, and the
3-store backup/restore). Failures route through `report-error.ts`.

**Carried from Phase 0 (spike, 2026-07-17) — bake these into the real compose:**

- **Pin every image to a digest, not a floating tag.** The upstream compose pins
  nothing (`langfuse/langfuse:3`, `clickhouse-server` = `latest`, etc.), so dev and
  prod silently drift. Pin all six to `tag@sha256:…`; these are the exact digests the
  Phase 0 gates passed against (Langfuse **v3.221.1**, the latest 3.x — no v4 exists):
  - `langfuse/langfuse:3.221.1@sha256:d9f082c0a7c18e967ae11b2ea1cb769644d125c5f27c559bd03108e2eb36acc2`
  - `langfuse/langfuse-worker:3.221.1@sha256:dbdb379956060ea0dbe3cb30c139bed9dad99b2ec37e28b9018486d066251763`
  - `clickhouse/clickhouse-server@sha256:1d1f6508eba2dccce2cee9913907c5f7766327debc57a6b1991f2c9e3176c163` (v26.6.1.1193)
  - `cgr.dev/chainguard/minio@sha256:ea6398ea08fa9643fca474c06167c05ef97d1614429a9892eea47584af4e108d` (RELEASE.2026-06-04)
  - `redis:7.4.9@sha256:33d7c9a245edd95e6703a0addbeaa48fe40c3b3b4783627a72085155462ebfdb`
  - `postgres:17.10@sha256:0af65001d05296a2ead57ac4a6412433d8913d1bb5d0c88435a7d1e1ee5cb04b`

  Digests freeze security patches too — add Renovate/Dependabot (both grok
  `tag@sha256`) so pins are bumped deliberately, not left to rot.
- **Port collision with `next dev`.** `langfuse-web` defaults to `:3000`, which the
  Char dev server owns (`next dev`, no `-p`; `BETTER_AUTH_URL`/`APP_URL` hardcode
  `localhost:3000`). For local coexistence, publish langfuse-web on a different host
  port (spike used `127.0.0.1:3100`) **and** set `NEXTAUTH_URL` to match, or auth
  callbacks break. In prod (separate host/domain) drive the port + `NEXTAUTH_URL` from
  env rather than hardcoding, so the fix doesn't just move the divergence.
- **Bind data services to localhost / the private network only** (§3 network posture).
  The upstream compose exposes `langfuse-web` on `0.0.0.0:3000`; the rest should be
  `127.0.0.1`-bound or internal-only. Never publicly expose ClickHouse/MinIO/Redis/PG.

### Phase 3 — Cascade-delete + retention on the derived copy

Confirm the account-delete path (`deleteUserTaskRuns` → `platform.deleteTraces`) now
reaches Langfuse, and extend the retention loop so old Langfuse traces are pruned on
the SAME `RAW_BODY_RETENTION_DAYS` window (Langfuse OSS TTL is Enterprise-gated, so we
drive it from our loop via the delete API). R15c: retention applies to raw bodies
wherever they live.

#### Erasure is a durable obligation, not a single best-effort call (sweep #11)

Clearing the derived copy is network work under a wall-clock budget
(`CHAR_LANGFUSE_DELETE_BUDGET_MS`, 30s) and a page cap, against a platform that may be
down — and by the time it runs the account row is already gone, so **nothing else can
ever re-drive it**. Originally an overrun just `reportError`d and returned, leaving a
deleted user's intimate traces queryable until the age-based prune caught them up to
`RAW_BODY_RETENTION_DAYS` later: a privacy obligation deferred silently. The design
now:

- **`pending_trace_erasure`** (migration 0022; `user_id` PK, `attempts`, `created_at`,
  `last_attempt_at`) records the obligation. `deleteUserTaskRuns` writes the row
  **before** the first attempt, so a crash anywhere after account deletion still
  leaves the erasure on the books. It holds an opaque user id only.
- **Completion is VERIFIED by enumeration, not by a 2xx.** Platform deletion is
  worker-queued (Langfuse takes ~40s+ to actually drop a trace), so `deleteTraces`
  returns `TraceDeleteResult { complete, found }` and erasure counts as done only when
  `complete && found === 0` — a pass that ran to completion and listed nothing. The
  typical account-delete pass enumerates the traces it deletes (`found > 0`), so the
  row normally clears on the next drain; the ~40s latency is absorbed by the gap
  between ticks.
- **`drivePendingErasures()` drains the queue from the EXISTING daily retention sweep**
  (`runRetentionPrune`, `instrumentation-node.ts`) — inside its advisory lock and
  re-entrancy guard, so one instance per fleet per tick. No new loop, no new schedule.
- **No give-up branch.** The attempt is counted *before* it runs (a crash-loop
  escalates instead of spinning at attempt 0); a throw or an incomplete pass keeps the
  row; past `MAX_ERASURE_ATTEMPTS` (30 ≈ a month of daily ticks) it is reported as
  `prompt.erasure.stuck` **every tick and still retried**. The row is never dropped
  unverified.
- **Idempotent** — driving an already-clean user id enumerates zero traces and simply
  clears the row; an unconfigured platform reports `{complete: true, found: 0}` (there
  is no derived copy to erase), so the queue never accumulates on the fake path.
- **Attributed to a sink.** `pending_trace_erasure.platform` (migration 0023) stamps
  `promptPlatformKind()` at mark time, and the drain only touches rows matching the
  currently-configured sink. This closes the flip hazard: FakePlatform has no durable
  copy and reports "nothing found" for every user, so a `langfuse → fake` change would
  otherwise have let it silently certify erasures against a Langfuse instance that
  still held the traces. Rows belonging to another sink are never attempted and never
  cleared — they are reported as `prompt.erasure.orphaned` each tick, since changing
  `CHAR_PROMPT_PLATFORM` with erasures outstanding means those obligations can no
  longer be discharged from this deployment.

Covered by `npm run test:prompt-lifecycle` (budget-overrun → later tick completes;
platform outage → retried not dropped; past the cap → reported, row survives;
idempotent no-op) and by `npm run test:langfuse:retention` against the **real** stack
(the obligation drains to verified-complete through genuine asynchronous deletion).

### Phase 4 — End-to-end verification + close the iteration

Full E2E against a real Langfuse: generate a task → trace appears → record outcome →
delete the user → trace + blob gone → retention prunes old traces. Grep-verify SDK
isolation. All suites pass against BOTH adapters. Docs (README, deployment, build
plan, CLAUDE.md if an invariant changed) + memory updated. Iteration 6 marked shipped
→ v1 build complete.

---

## 5. Copy-paste agent prompts (one per phase)

> **These prompts are self-contained.** Each one carries the context a fresh agent
> needs — what the repo is, what the phase must do, and the exact acceptance
> criteria — so you can paste it into an agent with an empty context window and it
> can act immediately. The "read this doc" line is an *optional* depth pointer, not a
> prerequisite. **How to run each:** see the delivery-mechanism table in §6 — short
> version: **Phase 0 = paste directly** (a spike), **Phases 1–4 = `/feature`** (they
> ship code + tests + docs). Run them **in order**, one `/ship` between each.

### Phase 0 prompt — paste DIRECTLY into a fresh agent (not `/feature`; it's a spike)

```
CONTEXT. This repo is "Char" (/Users/navid/typescript/loob) — a Next.js + Postgres
multi-user AI character-chat app, 18+ only, with strict per-user data isolation. It has
a prompt-management feature whose LLM task-run traces we want to mirror to a self-hosted
observability platform. We've decided on Langfuse (self-hosted, v3). Before writing any
adapter code, this SPIKE must prove Langfuse can be self-hosted AND can truly erase one
user's data. If either fails on a version we can self-host, we abort and stay in-house.
Container runtime here is Colima (not Docker Desktop): run `colima start` if `docker`
isn't responding, and check `docker context` first.

PREREQUISITE — NETWORK ACCESS. This spike pulls Docker images and reads Langfuse's live
docs/API. You need internet + working Docker (Colima). If either is unavailable, STOP
and report that; do not fake it. The exact Langfuse compose, image tags, and API shapes
DRIFT — do not trust any endpoint from memory; fetch the current ones from the URLs
below (WebFetch) and confirm before using them.

TASK. Stand up self-hosted Langfuse locally and produce a PASS/FAIL report on two gates.
Do NOT write, edit, or migrate any application code, and do NOT edit project docs — the
only file you may add is a throwaway docker-compose for the spike (put it under the
scratchpad dir or a clearly-temporary path, not into the app).

STEPS.
1. Get the OFFICIAL Langfuse self-host compose — do NOT hand-roll one. Fetch the current
   self-hosting guide at https://langfuse.com/self-hosting/docker-compose and the compose
   at https://github.com/langfuse/langfuse/blob/main/docker-compose.yml (raw:
   https://raw.githubusercontent.com/langfuse/langfuse/main/docker-compose.yml). It
   brings up SIX services: Langfuse's own Postgres, ClickHouse, Redis/Valkey, MinIO
   (S3-compatible blob store), plus the langfuse "web" and "worker" containers. Pin the
   langfuse-web/langfuse-worker image tags to >= 3.95.0 (check the latest 3.x release on
   https://github.com/langfuse/langfuse/releases). Bring it up under Colima
   (`colima start` if docker isn't responding; check `docker context` first). Confirm the
   web console at http://localhost:3000 loads and is healthy, and `docker compose ps`
   shows ClickHouse + MinIO + Redis + both langfuse containers up.
2. In the web console (http://localhost:3000) create an account → organization → project,
   then Settings → API Keys → create a key pair (public pk-lf-... + secret sk-lf-...).
   Save both to a local env file for the later phases; do NOT commit them.

3. GATE 1 — SELF-HOST / NO EGRESS. Prove the whole thing runs on your own box with no
   dependency on Langfuse's cloud. Grep the compose + any generated runtime config for
   any *.langfuse.com / cloud.langfuse.com host; there must be none used as a DATA
   endpoint (image-registry / docs references are fine). Confirm every data service binds
   to localhost / the internal compose network only (`docker compose ps` port mappings).
   Record exactly how you verified it.

4. GATE 2 — PER-USER ERASURE incl. BLOB DELETION (the make-or-break gate).
   Background: on an 18+ platform, when a user deletes their account we must erase their
   content everywhere. Langfuse stores trace bodies in BOTH ClickHouse (structured) AND
   MinIO (raw blobs). Langfuse issue #8834 reported that older versions left the MinIO
   blobs behind after a trace delete — deleting a trace did NOT actually erase the raw
   content. Verify erasure reaches BOTH stores on the version you deployed.
   Concrete how-to (confirm each API against the live reference —
   https://api.reference.langfuse.com and https://langfuse.com/docs before calling):
   a. CREATE traces the EASY way — use the official Langfuse JS SDK (`npm i langfuse` in a
      throwaway scratch script), NOT the raw ingestion REST API, which is a batched
      envelope and fiddly. Point it at LANGFUSE_HOST=http://localhost:3000 with your keys.
      Create 3 traces: two with userId "probe" and one with userId "keep" — in the SDK a
      trace's owning end-user is the `userId` field (e.g. `langfuse.trace({ userId,
      name, input, output })`; call `await langfuse.flushAsync()`). Give each a bit of
      input/output text so it has a real body in MinIO. Confirm all 3 appear in the UI
      (Tracing view; you can filter by User).
   b. RECORD the MinIO "before" state: open the MinIO console (usually
      http://localhost:9090, creds from the compose's MINIO_ROOT_USER/PASSWORD) OR use
      the `mc` client via `docker compose exec`; find the langfuse bucket (name is in the
      compose env, commonly `langfuse`) and note/count the objects backing the traces.
   c. DELETE the probe user's traces. Find the current end-user trace-deletion path in
      the API reference — Langfuse supports deleting traces filtered by userId (this is
      the GDPR end-user erasure path, e.g. a DELETE on /api/public/traces with a filter/
      body; it is NOT the same as deleting a Langfuse login/org member — do not use that).
      Confirm the exact method+shape from the reference, then delete by userId="probe".
   d. VERIFY all three: (i) the two probe traces are gone from the UI and ClickHouse;
      (ii) the "keep" trace still exists (erasure was scoped, not a wipe); (iii) CRUCIALLY
      re-list the MinIO bucket and diff against (b) — the probe objects must be gone. The
      delete is processed by the worker queue and can take minutes; wait and re-check
      before concluding.

DELIVERABLE. A short written PASS/FAIL report covering: the Langfuse version tested;
GATE 1 result + how verified; GATE 2 result for EACH of ClickHouse-rows-gone,
keep-trace-survives, and MinIO-blobs-gone, with the exact commands/queries you ran; and
a clear recommendation. If GATE 2 (esp. the MinIO blob deletion) FAILS on this version,
say plainly: STOP — do not adopt Langfuse, stay in-house. Also hand back the compose
file path and the API keys (local only). No app code, no migrations, no project-doc edits.
```

### Phase 1 prompt — use `/feature`

```
/feature Build the LangfusePlatform adapter — iteration 6, phase 1 of adopting
self-hosted Langfuse as a DERIVED trace sink for the prompt-management feature.

CONTEXT (act on this even without opening other docs). This repo is "Char", a Next.js +
Postgres multi-user AI character-chat app (18+, strict per-user isolation). The
prompt-management feature already has: versioned prompts in the Postgres `llm_prompt`
table, execution traces in `llm_task_run`, and a single adapter seam
`src/lib/prompts/platform.ts` defining `interface PromptPlatform` with three methods
(getActive / writeTrace / deleteTraces) and today's only implementation, `FakePlatform`
(deterministic, zero-network test double). LOAD-BEARING RULE: Postgres is the system of
record; Langfuse is a derived, rebuildable copy used only for the observability/eval
dashboard. Prompts are NOT moved to Langfuse — `getActive` keeps reading the Postgres
`llm_prompt` row. Only writeTrace + deleteTraces talk to Langfuse, and both are
best-effort: Langfuse being down must never fail a task or an account deletion. This
phase assumes Phase 0 already proved a local self-hosted Langfuse works (LANGFUSE_HOST /
keys available locally). Deep detail is in
docs/archive/prompt-management/langfuse-integration-plan.md §0/§2/§3.

SCOPE.
- Add `class LangfusePlatform implements PromptPlatform` IN THE ONE MODULE
  src/lib/prompts/platform.ts. The Langfuse SDK/REST client may be imported ONLY there
  (golden rule). Add a test that greps the codebase and FAILS if the Langfuse SDK is
  imported in any other file.
- getActive(task, variant): UNCHANGED behaviour — read the authoritative Postgres
  `llm_prompt` active row, exactly as FakePlatform does (share the logic; do not fork
  it). Prompts are not in Langfuse.
- writeTrace(run: TaskRunTrace): map the run to a Langfuse trace — trace.userId =
  run.userId, name = run.task, metadata = {promptId, version, attempt, groupId, model},
  input = run.input, output = run.output, plus cost (run.costMicro) and duration
  (run.durationMs). Best-effort: a bounded timeout, wrapped in try/catch, NEVER throws
  into the caller; on failure call reportError("prompt.langfuse.writeTrace", err, {...})
  and return. Validate any SDK response shape with zod safeParse (never `as T`).
- deleteTraces(userId): erase all of that user's traces via Langfuse's trace-delete REST
  API, filtered/batched by userId. Best-effort, NEVER throws; the deletion may be async
  (queued, ~minutes) — fire it and don't block. On failure reportError. Validate
  responses with zod.
- Selector: a closed union env flag CHAR_PROMPT_PLATFORM ('fake' | 'langfuse'), resolved
  ONCE via src/lib/env-flags.ts helpers (never process.env.X === "..."), with a
  `default: assertNever` switch. getPromptPlatform() returns the FakePlatform when unset
  or 'fake', the LangfusePlatform when 'langfuse'. Read host/keys/timeouts from env;
  add the Langfuse secret key to the sentry-scrub.ts allowlist so it can't leak.

TESTS.
- New suite `test:langfuse` (wire it into package.json + CI) exercising writeTrace and
  deleteTraces against a LOCAL Langfuse, and SKIPPING cleanly when LANGFUSE_HOST is
  unset (mirror how existing suites skip when the DB URL is absent) so CI without a
  Langfuse still passes.
- The SDK-isolation grep test described above.
- PROVE every existing iteration-1..5 prompt suite still passes with CHAR_PROMPT_PLATFORM
  unset/'fake' (behaviour must be identical to today). Run npm run test:route-guard if
  you touch any route (you likely won't). Finish with npx tsc --noEmit + npm run lint.

NOT IN SCOPE (later phases — do not do these now): the deploy pipeline / env docs /
check:env guard (phase 2); wiring cascade-delete + retention to Langfuse (phase 3);
adopting Langfuse's own prompt-CMS (explicitly rejected — getActive stays Postgres); the
full E2E close (phase 4). Keep the flag defaulting to 'fake' — production is unchanged.
```

### Phase 2 prompt — use `/feature`

```
/feature Wire self-hosted Langfuse through the deploy pipeline — iteration 6, phase 2.

CONTEXT. Repo "Char": Next.js + Postgres multi-user AI character-chat app, 18+, strict
per-user isolation, deployed via Docker Compose. Phase 1 already added a
`LangfusePlatform` behind the CHAR_PROMPT_PLATFORM flag ('fake' | 'langfuse', default
'fake') and routes its failures through src/lib/report-error.ts. Self-hosted Langfuse v3
is a heavy stack (its own Postgres + ClickHouse + Redis/Valkey + MinIO + web + worker).
The defining constraint: this is an 18+ platform and trace bodies are intimate user
content, so NOTHING may egress to a third party — Langfuse MUST be our own self-hosted
instance, never *.langfuse.com. This phase makes the config shippable and guarded; it
does NOT change runtime behaviour (flag still defaults to 'fake'). Detail:
docs/archive/prompt-management/langfuse-integration-plan.md §1/§3 and docs/operations/
deployment.md §0/§8.

SCOPE.
- .env.production.example: add LANGFUSE_HOST, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY,
  and CHAR_PROMPT_PLATFORM (blank/'fake' = OFF). Document each with a one-line comment.
  Keys are SERVER-ONLY — no NEXT_PUBLIC_ prefix.
- The compose for the Langfuse stack: start from the OFFICIAL upstream self-host compose
  but (a) PIN ALL SIX images to tag@sha256:digest — the exact digests validated in
  Phase 0 are listed in §4 Phase 2 above (Langfuse v3.221.1); the upstream compose pins
  nothing and will drift dev vs prod. Add Renovate/Dependabot to bump pins deliberately.
  (b) Do NOT publish langfuse-web on :3000 for local dev — it collides with `next dev`
  (Char owns :3000; BETTER_AUTH_URL/APP_URL hardcode it). Publish on a distinct host port
  and set NEXTAUTH_URL to match (or auth callbacks break); drive port + NEXTAUTH_URL from
  env in prod. (c) Bind data services (ClickHouse/MinIO/Redis/PG) to localhost/private
  network only; never 0.0.0.0. Resource floor is 8 GB (Phase 0 confirmed 6 GB OOM-kills PG).
- npm run check:env: when CHAR_PROMPT_PLATFORM=langfuse, (a) require all three LANGFUSE_*
  vars to be present, and (b) THE CRITICAL GUARD — FAIL THE BUILD/DEPLOY if LANGFUSE_HOST
  matches cloud.langfuse.com or any *.langfuse.com host. An accidental cloud host would
  exfiltrate intimate content; this no-egress check is the single most important line in
  the iteration. Also fail if a LANGFUSE_* key is exposed as NEXT_PUBLIC_.
- docs/operations/deployment.md §0 (the executable agent runbook) + §8: document the
  self-hosted Langfuse stack (the six services), the compose to bring it up,
  migrate-before-boot ordering, health checks, resource sizing guidance (realistic floor
  8 GB, comfortable 16 GB / 4 vCPU; ClickHouse wants 4–8 GB; Redis uses
  maxmemory-policy=noeviction so monitor queue depth), and a THREE-store backup/restore
  procedure (Langfuse-Postgres + ClickHouse + MinIO), encrypted at rest — the Langfuse
  datastores are a second intimate-content corpus.
- Observability: confirm the phase-1 writeTrace/deleteTraces failures report with sane
  scopes and that LANGFUSE_SECRET_KEY is in the sentry-scrub allowlist (add if missing).
- Kill switch: with CHAR_PROMPT_PLATFORM unset/'fake', the app makes ZERO Langfuse
  network calls. Add a test asserting this.

TESTS. check:env PASSES with a valid self-hosted langfuse config; check:env FAILS on a
*.langfuse.com host and FAILS on a missing key; a kill-switch test (platform=fake ⇒ no
Langfuse client instantiated / no external call). Then npm run check:env, tsc, lint.

NOT IN SCOPE: cascade-delete/retention wiring (phase 3); the E2E close (phase 4). Do not
flip the production default off 'fake'.
```

### Phase 3 prompt — use `/feature`

```
/feature Cascade-delete + retention for the Langfuse derived copy — iteration 6, phase 3.

CONTEXT. Repo "Char": 18+ multi-user AI character-chat app, Postgres + Next.js, strict
per-user isolation. Two existing mechanisms in src/lib/prompts/run-lifecycle.ts already
handle the AUTHORITATIVE Postgres copy of LLM task-run traces:
  (1) deleteUserTaskRuns(userId) — called from the account-delete hook
      (retireDeletedUser in src/lib/auth/account-cleanup.ts); it DELETEs the user's
      llm_task_run rows and already best-effort calls platform.deleteTraces(userId).
  (2) pruneRawTaskBodies({retentionDays}) — a batched retention sweep, run on a daily
      advisory-locked loop, that scrubs raw input/output out of task-run rows older than
      RAW_BODY_RETENTION_DAYS (a single-sourced constant) while keeping aggregate stats.
Phase 1 added the LangfusePlatform (writeTrace/deleteTraces) behind CHAR_PROMPT_PLATFORM.
Langfuse is a DERIVED copy: Postgres deletion is what legally counts; the Langfuse
delete is best-effort. On an 18+ platform, R15b (account deletion) and R15c (retention)
require raw bodies to be erased WHEREVER they live — including Langfuse's ClickHouse +
MinIO. Langfuse's own retention-TTL is Enterprise-gated, so on OSS WE must drive
retention via its delete API. Detail: docs/archive/prompt-management/langfuse-integration-
plan.md §0/§3.

SCOPE.
- Cascade-delete: confirm + TEST that with CHAR_PROMPT_PLATFORM=langfuse the account
  delete path (retireDeletedUser → deleteUserTaskRuns → platform.deleteTraces) actually
  reaches Langfuse. The authoritative Postgres DELETE must succeed and is what counts;
  the Langfuse deleteTraces is best-effort and its failure must be reportError'd, never
  thrown into the delete flow.
- Retention: extend the SAME daily sweep that scrubs Postgres raw bodies so that, when
  Langfuse is active, it ALSO prunes Langfuse traces older than the SAME window via the
  delete API. REUSE RAW_BODY_RETENTION_DAYS — absolutely no second literal (single-source
  constant rule; add a drift-guard if you introduce any derived value).
- Blob-deletion gate: on the Langfuse version you deploy, VERIFY (in a test) that
  deleteTraces removes BOTH the ClickHouse rows AND the MinIO blobs (Langfuse issue
  #8834 — older versions left blobs behind). If blobs survive, FAIL LOUD — leaving raw
  intimate bodies in blob storage after erasure is a legal/ToS breach (R15b).

TESTS (against a local Langfuse, skipping cleanly when LANGFUSE_HOST is unset):
cascade-delete reaches Langfuse AND the authoritative Postgres rows are gone; the
Langfuse retention prune uses the single-sourced window; the ClickHouse+MinIO
blob-deletion assertion; a residency check (deleting a user removes their traces
including blobs). Keep every fake-path suite green. Then tsc + lint.

NOT IN SCOPE: the full E2E close + doc finalization (phase 4).
```

### Phase 4 prompt — use `/feature`

```
/feature Close iteration 6 — end-to-end verification + docs for the self-hosted Langfuse
integration (final phase).

CONTEXT. Repo "Char": 18+ multi-user AI character-chat app, Postgres + Next.js. Over
phases 1–3 we added a LangfusePlatform adapter behind CHAR_PROMPT_PLATFORM
('fake' | 'langfuse', default 'fake') that mirrors prompt-management task-run traces to a
self-hosted Langfuse (writeTrace), erases a user's traces on account deletion
(deleteTraces, incl. ClickHouse + MinIO blobs), and prunes old traces on the shared
retention window. Postgres stays the system of record; Langfuse is a derived copy; the
app must behave IDENTICALLY whether the flag is 'fake' or 'langfuse' except that the
latter also mirrors traces. There is a CHAR_FAKE_INFERENCE seam that fakes the provider
HTTP response so metered task runs execute for zero real spend — use it for the E2E.
Detail: docs/archive/prompt-management/langfuse-integration-plan.md §4 and the iteration-6 row
of docs/archive/prompt-management/prompt-management-build-plan.md.

SCOPE.
- Full E2E against a REAL local Langfuse (CHAR_PROMPT_PLATFORM=langfuse + fake inference,
  zero spend): run an enhance_description task generation → assert the trace appears in
  Langfuse with the correct userId / metadata / cost / duration → record an outcome →
  delete that user → assert the trace AND its MinIO blob are gone → run the retention
  prune → assert old traces are pruned.
- Grep-verify the Langfuse SDK is imported ONLY in src/lib/prompts/platform.ts.
- Run EVERY iteration-1..5 prompt suite against BOTH CHAR_PROMPT_PLATFORM=fake AND
  =langfuse; they must pass identically. Run npm run test:route-guard, npx tsc --noEmit,
  npm run lint.
- Docs: update the README (self-hosting now includes the Langfuse stack), deployment.md
  §0/§8 (keep the runbook executable), CLAUDE.md IF any invariant changed, and mark
  iteration 6 SHIPPED in prompt-management-build-plan.md. Save a memory capturing the
  final adapter design + the no-egress and #8834 gates.

REPORT HONESTLY at the end: what is tested against real Langfuse vs. only fake, and any
residual risk (e.g. the #8834 blob-deletion behaviour being version-dependent). NOT IN
SCOPE: the gated future expansions E1–E8 (A/B, eval-CI, semantic search, streaming,
quotas, etc.).
```

---

## 6. How to deliver each phase to your agent

| Phase | Mechanism | Why |
| --- | --- | --- |
| **0 — Spike + gates** | **Pass the prompt directly** (a normal message). Optionally in **plan mode** if you want it to lay out the compose approach for approval first. | It's an ops investigation ending in a go/no-go decision, not a code change. `/feature`'s definition-of-done (tests, migrations, route-guard) doesn't apply — there's no code to test. |
| **1 — Adapter** | **`/feature`** | Real code touching the platform seam + new tests. `/feature` will enter **plan mode** first (it's sizable) — approve the plan, then let it build. |
| **2 — Deploy pipeline** | **`/feature`** | Env/build-arg/check:env/docs changes are literally items 6–7 of the definition-of-done; `/feature` enforces them. |
| **3 — Cascade + retention** | **`/feature`** | Security-sensitive (deletion + retention on intimate content) — `/feature`'s test-both-paths + security-pass bar is exactly what you want here. |
| **4 — Close** | **`/feature`** | E2E + docs + honest-report is the definition-of-done's finish line. |

**Rule of thumb:** if the task writes product code, routes, migrations, or config that
ships, use **`/feature`** and let it plan-mode first. If it's exploration, a spike, or
a decision with no shippable diff (Phase 0), **pass it directly**. Use **plan mode on
its own** only when you want to review an approach before any work starts and it isn't
a full feature — Phase 0 is the only such case here.

Do them **in order**, one `/ship` at a time. The flag defaults to `fake` through
Phases 1–3, so nothing changes in production until Phase 4 flips it deliberately.

---

## 7. Definition of "iteration closed"

- [x] Phase 0 gate report: self-host ✓, per-user deletion removes ClickHouse **and**
      MinIO (#8834) ✓ — on the exact version (v3.221.1) deployed. `test:langfuse:retention`
      re-confirms the #8834 blob erasure on every run.
- [x] `LangfusePlatform` implemented in the ONE module (`src/lib/prompts/platform.ts`);
      SDK-isolation grep test green (`test:langfuse`, plus independent grep).
- [x] `getActive` still reads Postgres; prompts never moved to Langfuse.
- [x] Every iter-1..5 suite passes against BOTH `fake` and `langfuse` — identical
      27/28/19/26/40.
- [x] `check:env` no-egress guard rejects a `*.langfuse.com` host (incl. `us.cloud.…`).
- [x] Cascade-delete + retention reach Langfuse on the single-sourced
      `RAW_BODY_RETENTION_DAYS` window; failures reported, never thrown
      (`test:langfuse:retention` 14/14).
- [x] Deploy pipeline: `.env.production.example` + `check:env` + Dockerfile/compose +
      `deployment.md` §0/§8/§10 (incl. 3-store encrypted backup/restore) updated.
- [x] E2E verified end to end (`test:langfuse:e2e` 12/12 on a real run); README + build
      plan + memory updated; iteration 6 marked **SHIPPED**. **v1 build complete.**

---

## Appendix — why Langfuse (platform selection summary)

Deep research (fan-out search → adversarial verification, 2026-07-17) evaluated
Langfuse, Phoenix, Opik, Lunary, Helicone, Literal AI, and others against the two hard
gates. Result:

- **Langfuse — PASS both gates + best value.** Self-hostable (MIT). Per-user deletion
  via the trace-delete REST API filtered by `userId` (data-deletion feature shipped
  Apr 2025; Langfuse advises tagging traces with `userId` for GDPR erasure).
  *Verified nuance:* the docs' "delete a user account → cascade foreign keys" refers to
  Langfuse's own **login accounts**, NOT app end-users — end-user erasure is the
  `userId`-filtered trace delete, not an FK cascade. Best-in-class prompt CMS (which we
  deliberately do NOT adopt) and an OTel/ingestion TS SDK that instruments rather than
  proxies. Risks: heavy footprint (ClickHouse+Redis+MinIO), retention TTL EE-gated on
  OSS, and issue **#8834** (blob left after delete) — all handled by this plan.
- **Phoenix — runner-up.** Low footprint (Postgres/SQLite only, no gating) but deletion
  is by individual `trace_id` (no user filter → client-side enumeration), and it's an
  eval/tracing tool, not a prompt CMS.
- **Opik — viable, weaker.** Self-hostable, TS SDK, but delete by explicit UUID array
  only (no user filter), same enumeration problem as Phoenix.
- **Helicone — DISQUALIFIED.** Maintenance mode (acquired by Mintlify, Mar 2026), open
  self-host bugs.
- **Literal AI — DISQUALIFIED.** Self-hosting ended Oct 31 2025.
