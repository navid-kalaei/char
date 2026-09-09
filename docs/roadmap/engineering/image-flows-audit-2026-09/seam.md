# Audit — the shared image seam (generate → render → providers → durable tasks → deliver → screen → billing → storage)

Scope: `src/lib/images/{generate,render,deliver,render-tasks,screen,store,blobs,tiles,purge,provenance,concurrency,failure-watch,image-catalog,visual-identity}.ts`, `providers/{runpod,novita}.ts`, `comfy-workflow.ts`, `src/app/img/[hash]/route.ts`, `src/app/api/images/route.ts`, `src/app/api/images/tasks/[ref]/route.ts`, `src/db/schema/images.ts`, the image loop in `src/instrumentation-node.ts`, and the wallet calls they make. Every claim below was read in the code; line numbers are from the working tree on 2026-09-09.

Severity scale: critical / high / medium / low / nit.

---

## A. Findings

### A1 · HIGH — a durable job that finishes late is polled only once a MINUTE, so the "5 s tick" delivers ~60 s after completion
- `render-tasks.ts:54` `LEASE_MS = 60_000`; `leaseDueTask` (`:176-187`) sets `next_poll_at = now + LEASE_MS` on every lease; `sweepOne` returns `"polled"` on a still-pending job (`:308`) **without shortening `next_poll_at`**. So after the first pickup (≤5 s after `markRenderTaskPending`, `:116-122`), each subsequent status read is 60 s apart.
- The 5 s loop (`instrumentation-node.ts:307-333`, commit 694360a04) only fixes *first* pickup; the lease comment at `instrumentation-node.ts:303-304` admits "the per-row poll cadence is still the lease window". The docs' own end-to-end measurement says the reclaimed image lands "~6 min later" (`runpod-image-generation.md:517`).
- Failure scenario: a Runpod job that completes at t=95 s (5 s past the 90 s deadline) is delivered at t≈150–155 s; a user watches a skeleton tile for a minute after the image exists.
- Fix shape: on `"polled"`, `UPDATE … SET next_poll_at = now + POLL_INTERVAL` (e.g. 5 s). Keep the 60 s lease only for the window in which a delivery tail is running (or lease at short interval and rely on SKIP LOCKED).

### A2 · HIGH — the breaker counts a *pending* (late-but-successful) render as a provider failure; a single 4-image batch on a cold endpoint can open it for 5 minutes
- `render.ts:156-163`: `RenderPendingError` passes through the `catch` → `noteProviderRender(provider, "failed")`. Comment at `:144-147` says this is intended.
- `failure-watch.ts:31-33`: threshold 3 consecutive, open 5 min. `.env.production.example:293-294` ships those defaults.
- Measured reality: "one image of every four took this path" on a 4-image chat batch (`runpod-image-generation.md:496-497`); cold SDXL worker boot ≈30 s (`:437`) and the fleet's `CHAR_IMAGE_MAX_CONCURRENT=16` lets 16 renders queue on one endpoint, so several of a batch crossing 90 s together is the normal cold-start shape, not an outage.
- Failure scenario: 3 of a 4-image studio turn go `pending` on a cold endpoint → breaker OPEN → every user on that provider gets 503 `model_unavailable` for 5 min (`generate.ts:213-219`) while the worker was simply warming and the 3 images are delivered fine by the sweeper. The `image-tests.ts:1398-1400` comment shows the suite is *aware* pending trips it and works around it rather than asserting it shouldn't.
- Fix shape: `noteProviderRender(provider, "pending")` as a neutral outcome (neither resets nor counts), or count it with a separate, higher threshold.

### A3 · MEDIUM — no idempotency between "bytes delivered" and "task closed": a crash (or the swallowed close) re-delivers the same job as a second image
- In-request path: `deliverRenderedImage` inserts the `generated_image` row and settles (`deliver.ts:110-124, 199-212`), THEN `closeRenderTask(...).catch(() => {})` (`generate.ts:434`) — a failed close is silently swallowed and the row stays `running` with `next_poll_at = startedAt + 4 min` (`render-tasks.ts:106`).
- Sweeper path: `finish(row, "delivered", …)` at `render-tasks.ts:332` runs AFTER `deliverRenderedImage` at `:319` in a separate statement; a crash between the two leaves the row `pending` and leased for 60 s.
- Runpod retains a COMPLETED result for 30 min (`render-tasks.ts:42`), so the re-poll returns the same bytes → a second `generated_image` row (new id, same hash), `putBlob` idempotent, `settleTurn` no-ops (already settled — `wallet.ts:577-590`), and `appendTurnImage` (`studio/turns.ts:716-735`) has **no dedupe**, so the turn shows the picture twice.
- Failure scenario: DB blip on the close update after a successful studio image → 4 minutes later the same image is attached again to the turn and listed twice in My images. Money is safe (one debit); the product state is not.
- Fix shape: write the terminal task status inside `deliverRenderedImage`'s record step (same transaction as the row insert), or have `sweepOne` skip a `running` row whose `flow_id` already has a `generated_image` (add the task id to `params` or a column). Also stop swallowing the close error — at minimum `reportError` it.

### A4 · MEDIUM — the sweeper's lease (60 s) is shorter than the delivery tail's worst case (screen 60 s default / 90 s ceiling + R2 put + sharp tile)
- `render-tasks.ts:54` vs `screen.ts:62-63` (`SCREEN_TIMEOUT_MS = 60_000`, ceiling 90 s) — `sweepOne` holds the lease across the full tail (`:319`) with no lease extension.
- With one prod host this is masked by the per-process `running` guard (`instrumentation-node.ts:310-314`); on ≥2 replicas a second sweeper leases the same row mid-tail and delivers it again (A3's duplicate, without needing a crash). The header comment `render-tasks.ts:14-16` claims "instances never collide on a row" — true only while the tail is < 60 s.
- Fix shape: set the lease to ≥ the tail ceiling (e.g. 3 min) *and* keep the pending-poll cadence short (A1) — they are two different numbers that currently share one.

### A5 · MEDIUM — the ONE hard block keys on `verdict === "refuse"`, not on `minor`; an inconsistent classifier answer (`allow`/`flag` + `minor: true`) is delivered
- `deliver.ts:104` downgrades only `refuse && !minor`; nothing upgrades `minor && verdict !== "refuse"`. `imageScreenResultSchema` (`tasks.ts:2073-2079`) allows the combination; the prompt merely *asks* for both fields to agree (`tasks.ts:960, 964`).
- Failure scenario: the judge model returns `{ verdict: "flag", minor: true, … }` (a structured-output model hedging) → the image is stored, delivered and servable with the abuse flag on it. This is the single axis the platform calls fail-closed.
- Fix: one line — treat `raw.minor === true` as `refuse` regardless of verdict (and `explicit: true`).

### A6 · MEDIUM — `check:env` only WARNS when R2 is entirely unconfigured in a production env file
- `scripts/check-env.mjs:456-459`: all four `CHAR_R2_*` blank → `W(...)`, with the text "required before the image generator ships". The generator has shipped; `blobs.ts:93-100` throws on every put/get under `NODE_ENV=production` when they are blank.
- Failure scenario: a prod env file missing R2 passes `check:env`, deploys, and every generation renders on Runpod (COGS burnt), then throws at `stage: "store"` → refund. The failure-spike alert (`failure-watch.ts:104-141`) is the only thing that would notice, one tick later. A partial set is already `E`; the blank set should be `E` under `charEnv === "production"` as the screen flag is (`:587-595`).

### A7 · MEDIUM — a sweeper row can be stuck open forever when the catalog can't load or the credential/poll throws every time
- `sweepOne` calls `loadImageCatalog()` (`render-tasks.ts:279`) and `imageCredentialKey` (`:292`) BEFORE the retention check (`:294`). If either throws, `sweepImageRenderTasks` catches (`:270-273`), leaves the row leased and retries every 60 s — `attempts` increments (`:178`) but nothing bounds it, and the expiry branch that would release the hold and cancel the job is never reached.
- Failure scenario: `image_catalog` doc becomes unreadable (bad decrypt after a key rotation) → every open task re-alerts `images.render-tasks/sweep` once a minute indefinitely, holds are only freed by the wallet reconciler's 60 min abandon (`wallet.ts:682-745`), and a Runpod job is never cancelled.
- Fix shape: do the retention/expiry check before anything that can throw, and cap `attempts` (mark `failed` + release + cancel past N).

### A8 · MEDIUM — `releaseReserve` only releases `held`; an `expired` hold on a failed durable task is left to the reconciler (funds locked up to 60 min)
- `wallet.ts:783-795` matches `status = "held"` only. A hold flips to `expired` after `RESERVE_TTL_MIN = 10` (`timing.ts:28`) — lazily, under the same user's next `reserveForTurn` (`wallet.ts:488-500`). The image tail then calls `releaseReserve` on failure/expiry (`deliver.ts:317`, `render-tasks.ts:284`) → no-op on an `expired` row.
- `heldMicro` counts only `held` (`wallet.ts:356-361, 508-513`), so an `expired` hold does not block spending — money is not *lost* — but the row stays open until the reconciler abandons it (`DEFAULT_ABANDON_MIN = 60`), and a late settle in that window would still debit (`wallet.ts:582`). `render-tasks.ts:6-10` describes this as "verified"; it is verified only for the settle half.
- Failure scenario: durable task expires at 25 min; the user generated another image at minute 12 (which flipped the hold to `expired`); `releaseReserve` no-ops; the reserve shows as open in ops views until minute 60. Low money risk, real ops confusion. Fix: let `releaseReserve` match `["held","expired"]` like `settleWithMeta` does.

### A9 · LOW — a job submitted to Runpod is orphaned (runs up to 25 min of GPU) when `onSubmitted` (the task-row insert) throws
- `runpod.ts:191-192`: `/run` has returned an id; `await hooks?.onSubmitted(taskId)` throws (DB error) → the error propagates as a plain provider failure → `generate.ts:437-467` refunds; nobody cancels. Because durable jobs carry `executionTimeout = RENDER_TASK_RETENTION_MS` (`runpod.ts:180-185`), the orphan may burn 25 min of worker time.
- Fix: wrap the hook call; on throw call `runpodCancel` best-effort before rethrowing.

### A10 · LOW — bytes hit R2 (PNG + WebP tile) BEFORE the screen runs
- `deliver.ts:66-72` store + tile, then `:76-85` screen. On a minor-refuse the object is deleted (`:165`), on a screen throw `recordRenderFailure` deletes it (`:316`). Window is seconds, and `/img/[hash]` filters `refuse` (`provenance.ts:42`, `library.ts:239`) — but a crash between put and delete leaves unscreened bytes in the bucket with no row pointing at them (no orphan sweep exists: `blobs.ts:195` "the future orphan sweep"). Reorder (screen → store) or add the orphan sweep.

### A11 · LOW — the realised seed is discarded on the Runpod path, so `params.seed = -1` rows are not reproducible
- `runpod.ts:163` picks `randomInt(0, SEED_MAX)` when `r.seed === -1` and never reports it back; `store.ts:27` documents "-1 = provider-chose-random (we don't read the realized seed back)". The row is called the provenance/reproducibility record (`store.ts:15-16`). Every raw `POST /api/images` and studio render without an explicit seed is unreproducible. Fix: choose the seed in `generate.ts` (one line) so the request and the row carry the same number — the creator path already does this.

### A12 · LOW — the credential is read AFTER the reserve and the slot
- `generate.ts:332` `imageCredentialKey(model)` inside the try → `render.ts:188` throws "credential is not configured" → refund path. Money is safe, but a dead credential costs a reserve/release churn + a slot per request and shows up as `generation_failed`, not `model_unavailable`. Move the empty-key check next to the breaker check (`:213`).

### A13 · LOW — `recordSettleInputs` failure goes to `console.warn`, and `settleTurn` failure to `logUpstreamError`
- `deliver.ts:205, 212`. Neither is an upstream error; a swallowed settle-anchor failure means the reconciler cannot finish a lost debit (the anchor is what it replays — `wallet.ts:705-712`). Report both via `reportError` (they are the "money trail broke" signal).

### A14 · NIT — `leaseDueTask` maps the raw row with `as unknown as Record<string, unknown>` + `String()` coercions (`render-tasks.ts:191-218`) and `findUserRenderTask` casts `row.status as ImageRenderTaskStatus` (`:149`); rule 4 asks for a zod parse at the JSONB/raw boundary (params IS parsed at `:281`, the rest is not). `fakeTimedOut` (`render.ts:107`) grows per distinct prompt — dev only. `data/image-models.yaml:11` comment still says Novita is the only provider.

### A15 · NIT — the seam does not cap `prompt`/`negative` length or enforce the subject anchor
- `generate.ts:328-329` composes whatever the caller passes. The raw route caps at 4 000 / 2 000 (`api/images/route.ts:60-61`); studio and creator prompts are LLM/server-composed. Not an injection surface (ComfyUI text is a JSON string value, `runpod.ts:172`), but a second caller without a cap would ship an unbounded body to Runpod. The count+gender+adult anchor is a CALLER contract (`visual-identity.ts:133-135`), not enforced here — the raw `POST /api/images` accepts an arbitrary prompt and relies wholly on the screen.

---

## B. Done correctly (with evidence)

- **One boundary, ordered gates.** `generateImage` is the only production caller of `renderImage` besides the admin playground (spend guard `scripts/spend-guard-tests.mjs:29-48` enforces that `providers/*` are imported only by `render.ts`). Gate order kill-switch → ownership → catalog → breaker → reference → rate → slot → reserve is exactly as documented (`generate.ts:189-308`), and every rejection before the reserve holds no money.
- **Refund on every failure path.** One `catch` (`generate.ts:437-467`) → `recordRenderFailure` releases the hold and purges the blob for provider, store, screen and record failures; screen-refuse refunds inside the tail (`deliver.ts:165-166`); sweeper failure/expiry/orphan all release (`render-tasks.ts:284, 298, 310, 321`). Asserted in `image-tests.ts:923-988` and the durable section `:1329-1383`.
- **Settle survives an expired reserve and a lost debit.** `settleWithMeta` accepts `held|expired` (`wallet.ts:582`); the anchor is written first (`deliver.ts:199`) so `reconcileUnsettledReserves` replays it (`wallet.ts:705-712`); TTL 10 < retention 25 < abandon 60 (`timing.ts:28-30`, `render-tasks.ts:44`).
- **Slot is released on every path** — single `finally` (`generate.ts:469-471`), idempotent release (`slot-pool.ts:32-38`); the `pending` return also frees it.
- **Durable path defects from 2026-09-08 are fixed as described.** `deadlineExit()` thrown from loop top, post-sleep, and out of an aborted read (`runpod.ts:203-226`); durable `executionTimeout = jobBudgetMs = RENDER_TASK_RETENTION_MS` (`runpod.ts:180-185`, `generate.ts:383`); both have unit tests (`runpod.test.ts:82, 180-220`). Non-durable deadline cancels the job (`runpod.ts:205-207`).
- **Screen runs on the PLATFORM credential (rule 10).** `screen.ts:170-200`: model from the active prompt pin, credential via `getCredentialFrom(cfg, primary.credential)` from `char_catalog`, `managed: true`; `cogsClass: "platform"` (`tasks.ts:~1062`). No user connection is ever consulted. It is fully fail-closed (`screen.ts:249-251`, any throw → refund), and `image_screen` is not reachable via `/api/tasks/generations` (`image-tests.ts:782`).
- **Screen-off is a deliberate, guarded state.** `imageScreenEnabled()` defaults OFF (`screen.ts:53-55`) but `check:env` makes that a hard ERROR in a production env file (`check-env.mjs:583-595`), and off stamps `explicit: true` so public surfaces blur (`screen.ts:148-150`).
- **Fake seams are contained.** `isFakeImageEnabled()` requires `NODE_ENV !== "production"` (`render.ts:90-92`); `check:env` errors on `CHAR_FAKE_IMAGE` in prod (`check-env.mjs:518-519`); the fake screen rides `isFakeInferenceEnabled()`; fake renders still go through store/screen/row/settle.
- **Isolation.** `generated_image` reads are `userId`-scoped (`provenance.ts:38-44`, `library.ts:235-241`, `render-tasks.ts:145, 158`); the reference must be the same user's AND the same lineage (`generate.ts:236`); `/img/[hash]` authorizes per row, treats stored-minor as logged-out, and returns one identical 404 for unknown/foreign/refused/missing (`img/[hash]/route.ts:39-61`). The hash is a 256-bit content key, not enumerable (`blobs.ts:15-19`); a public `r2.dev` endpoint is a `check:env` error (`check-env.mjs:467-468`). Isolation is asserted in `image-tests.ts:480-652, 888-892, 991-992, 1107-1166, 1228-1231, 1339-1340`.
- **Provider responses are zod-parsed** (`runpod.ts:39-46, 79-91`; `novita.ts:39-48`); stored JSONB `params` parsed at both read sites (`generate.ts:246`, `render-tasks.ts:281`); catalog doc and YAML parsed by one schema (`image-catalog.ts:199-240`); `assertNever` closes every provider switch (`render.ts:197, 219, 232`).
- **Prompt/JSON safety.** User text is a JSON string value inside the ComfyUI graph (`runpod.ts:169-176`); node ids are literals in `comfy-workflow.ts`; route caps prompt 4 000 / negative 2 000 / seed `0..2^31-1` (`api/images/route.ts:60-62`); `modelId` must be an ENABLED catalog row (`image-catalog.ts:384-388`); dims come from the catalog or the owned reference row, never the request; catalog quality prefix/negatives are applied server-side and never stored (`generate.ts:328-329`).
- **Money/COGS visibility.** Catalog writes refuse an enabled model with no measured cost, under margin, or with a dangling credential (`image-catalog.ts:283-300`); debits stamp `baseCostMicro` (`deliver.ts:195-198`, asserted `image-tests.ts:853-866`); failure spike + breaker alert Discord independently of GlitchTip (`failure-watch.ts:119-135`).
- **Errors never leak upstream detail.** Provider bodies are sliced to 300 chars into the thrown Error (`runpod.ts:29`), routed to Sentry via `logUpstreamError`/`reportUpstream`; the client gets the fixed messages in `deliver.ts:324` and `render-tasks.ts:165-167`; the pending-poll message is asserted not to contain provider text (`image-tests.ts:1373-1374`).
- **Streaming serve.** `/img/[hash]` streams (`blobs.ts:153-181`, `route.ts:71-82`), forces `image/png`/`image/webp` + `nosniff`, `private` cache for owner reads.
- **Test coverage that exists:** happy path + exact debit, soft-refuse delivered as flag, minor-refuse refund, screen-error refund, provider-failure refund, insufficient balance (no hold), rate limit, busy 503 (`image-concurrency-tests.ts`), durable 202 → sweep delivers/fails/expires with hold assertions, breaker trip/half-open, foreign/unknown/refused parity on every read, tile 404 parity, delete + blob purge, provider unit tests for deadline mid-sleep both branches.

## C. Coverage gaps (what no suite asserts)

- Duplicate delivery after a crash/failed close (A3) and two sweepers on one row (A4).
- Pending-poll latency (A1) — nothing measures time-to-delivery after completion.
- `minor: true` with a non-refuse verdict (A5).
- A sweeper row whose catalog/credential load throws (A7) — only the "model gone" orphan branch is covered.
- `releaseReserve` on an `expired` hold (A8) — `heldOf` in tests only sums `held`, so the test at `image-tests.ts:1383` would pass either way.
- Orphaned Runpod job on `onSubmitted` failure (A9).
- Sweeper delivery to a deleted subject: the FK cascade removes the task row (`schema/images.ts:169-178`) so the case cannot be observed — but the hold is then only freed by the 60 min abandon and the Runpod job is never cancelled; not asserted anywhere.
