# Novita custom-checkpoint outage — 2026-08-28 (OPEN)

**Status: OPEN.** Image generation is down in production and has been since at
least 2026-08-27.

Novita accepts our render tasks and never schedules them. The tasks sit in
`TASK_STATUS_QUEUED` and eventually fail with
`reason: "waiting in the queue for too long"`. This affects **every** row in the
image catalog and **both** entry points (plain generation and the Studio's ↪
Reference img2img).

Nothing about our request is the variable, and nothing is announced. The
evidence for both claims is below, followed by an ordered plan.

Re-check at any time with **`./scripts/novita-doctor.sh`** (self-contained curl
battery, no repo deps; safe to paste into a support ticket).

---

## 1. What is broken

`POST /v3/async/txt2img` and `POST /v3/async/img2img` — the only Novita
endpoints that accept a `model_name: "<checkpoint>.safetensors"`, and therefore
the only ones that can render our roster.

Reproduced against, in order of how much it rules out:

| probe | result |
|---|---|
| `ponyRealism_v22MainVAE_822476`, our catalog params (832×1216, 32 steps) | `QUEUED` → killed at our 90 s wall clock |
| `realvisxlV50…Lightning` (`quick`, 6 steps) | `QUEUED` → killed |
| bare `512×512`, 6 steps, prompt `"a red apple on a table"` | task `1f2fa858-786a-4273-b907-6bd5262dae86` → **`FAILED / "waiting in the queue for too long"`** |
| **stock** `dreamshaper_8_93211.safetensors`, 512×512, 20 steps, minimal body — nothing of ours in the frame | task `3bc46106-e819-442e-8e88-231fff555d38` → **`FAILED / same reason`** |
| the same via `scripts/novita-doctor.sh` | task `31b8a3d4-e990-49ea-aeda-55096a902f57` → **`FAILED / same reason`** |
| `img2img`, stock `dreamshaper_8`, 512×512 | task `0197814c-79d9-4f7f-b5b7-d172baf6d08c` → `QUEUED` through 6 polls |
| the full 324-cell eval matrix (`npm run eval:images`) | 6 real attempts, all stalled; the runner's stall guard aborted the remaining 318 cells |

A stock Novita checkpoint with a minimal body at the smallest useful size fails
identically to ours. **Checkpoint, resolution, step count, sampler, prompt and
negative prompt are all ruled out.**

## 2. What is NOT broken

Each of these was verified, and each removes a suspect:

- **The API key.** `GET /v3/user` → 200. `npm run check:novita` passes.
- **The balance.** `availableBalance` 32 600 = **$3.26**
  (unit is 1/10000 USD), `pendingCharges` 0, `outstandingInvoices` 0.
- **The checkpoints.** `ponyRealism_v22MainVAE_822476` and the rest are still
  listed with `status: 1`. ⚠ The default `/v3/model` page returns only **20**
  rows, so our checkpoints *look* delisted until you pass
  `pagination.limit=100` — do not conclude a checkpoint is gone from the short
  page.
- **Async as a mechanism.** `POST /v3/async/flux-1-dev` — same submit, same
  `task-result` polling — went `PROCESSING → SUCCEED` in **~10 s**.
- **GPU availability for this account.** `POST /v3beta/flux-1-schnell` returns
  200 with real PNG bytes in ~1–4 s.
- **Our provider code.** `images/providers/novita.ts` posts the same body shape
  that fails from raw curl. There is no bug of ours in this path.

So it is not the key, not the balance, not the models, not async, not capacity
in general, and not our code. It is Novita not scheduling *custom-checkpoint*
tasks for this account.

## 3. Nothing was announced

Checked 2026-08-28:

- **[Release notes](https://novita.ai/docs/release-notes.html)** — no
  deprecation. The newest entry is **February 2024** and *adds* features to
  `/v3/async/txt2img` (civitai model-URL search, SDXL Lightning LoRA). Stale
  page, not a sunset notice.
- **[txt2img API reference](https://novita.ai/docs/api-reference/model-apis-txt2img)**
  — still live, still marketed as current. No deprecation or migration banner.
- **[status.novita.ai](https://status.novita.ai/)** — "all services online". It
  monitors the API Gateway, Website, Sandbox and the LLM models (Kimi K3,
  GLM 5.2, MiniMax M3, Hunyuan 3). **It does not monitor image generation at
  all**, so this class of outage is structurally invisible there. A green status
  page is no evidence either way.
- **[StatusGator](https://statusgator.com/services/novita-ai)** — last
  acknowledged outage 2026-08-03, nothing since.

Treat this as an **unannounced outage or an account-level scheduling problem**,
not a deprecation we missed.

## 4. Endpoint inventory

Measured on our key, 2026-08-28. Route existence probed by POSTing `{}`:
`404` = absent, anything else = present (free — no render).

| endpoint | kind | takes our checkpoints? | state |
|---|---|---|---|
| `/v3/async/txt2img` | async | ✅ **only route that does** | ❌ **stalled** |
| `/v3/async/img2img` | async | ✅ (Studio ↪ Reference) | ❌ **stalled** |
| `/v3beta/flux-1-schnell` | sync | ❌ fixed FLUX | ✅ works — 4× 200 with bytes, 1× `429 "failed to schedule worker"`; latency **1.1 s / 3.8 s / 168.7 s** |
| `/v3beta/flux-1-dev` | sync | ❌ fixed FLUX | ⚠ exists (`400` on empty body); **never actually rendered — unproven** |
| `/v3/async/flux-1-dev` | async | ❌ fixed FLUX | ✅ works — `PROCESSING → SUCCEED` ~10 s |
| `/v3/async/upscale` | async | n/a | ⚠ **untested** |
| `/v3/txt2img`, `/v3/sync/txt2img`, `/v3beta/txt2img`, `/v3beta/txt2img-sync`, `/v3beta/sd-txt2img`, `/v3beta/sdxl`, `/v3beta/stable-diffusion-xl`, `/v3beta/img2img`, `/v3/sync/img2img`, `/v3beta/flux-1-kontext-dev` | — | — | ❌ `404` absent |
| ~25 further guessed names (`sd-3-5`, `qwen-image`, `seedream`, `hunyuan-dit`, `kolors`, `playground-v2-5`, `ideogram-v3`, `recraft-v3`, `wan-2-2-t2i`, `minimax-image-01`, …) | — | — | ❌ `404` absent |

**Two conclusions from this table:**

1. **There is no sync escape hatch.** Every sync route is a fixed first-party
   FLUX model; none takes a `model_name`. Sync is not a workaround for the
   stall, it is a different product.
2. **Sync would be the wrong shape for us anyway.** One of three identical
   `flux-1-schnell` calls blocked for **168 seconds**. Studio turns render
   multiple images, so that is N held Next.js request slots for minutes with no
   way to resume after a client disconnect. Async gives us a durable `task_id`
   instead — which is what §6.2 below is built on.

⚠ Enumeration caveat: routes were found by guessing names, so a route nobody
guessed is indistinguishable from one that does not exist. The Novita console's
Model API page is authoritative.

## 5. Why "just migrate to FLUX" is not the fallback

All 18 catalog rows are `explicitCapable`, and **14 of the 18** exist
specifically to render adult content — that is the product. FLUX refuses
hardcore; `scripts/image-director.mjs` records the same finding in a comment
("FLUX refuses hardcore mixed-gender acts and generic SDXL ignores head-count;
only booru-trained Pony models render an explicit scene"). There is no Pony, no
Illustrious, and not even a plain SDXL route on the newer surface.

Migrating to FLUX **deletes the roster rather than porting it**. It is also a
product lie in the smaller sense: the catalog sells branded styles, and silently
rendering "Realistic" on a different checkpoint is not the thing the user paid
for.

The real fallback is **a second provider hosting the same civitai checkpoints** —
fal.ai, Replicate, RunPod serverless, or self-hosted Comfy.

## 6. What to do — ordered

### 6.0 Open a Novita ticket (do this first; costs nothing)

Only Novita can restore the current roster. Paste-ready:

> Our account's `/v3/async/txt2img` and `/v3/async/img2img` tasks are accepted
> and then never scheduled. They sit in `TASK_STATUS_QUEUED` with `eta: 0` and
> an empty `reason`, and after roughly 20 minutes fail with
> `"waiting in the queue for too long"`. This has been continuous since at least
> 2026-08-27.
>
> Failing task ids: `31b8a3d4-e990-49ea-aeda-55096a902f57`,
> `3bc46106-e819-442e-8e88-231fff555d38`,
> `1f2fa858-786a-4273-b907-6bd5262dae86` (txt2img) and
> `0197814c-79d9-4f7f-b5b7-d172baf6d08c` (img2img).
>
> These reproduce with **your own stock checkpoint** —
> `dreamshaper_8_93211.safetensors`, 512×512, 20 steps, `Euler a`, CFG 7,
> `image_num: 1` — so nothing about our prompt, resolution or model choice is
> involved.
>
> Meanwhile `POST /v3beta/flux-1-schnell` returns 200 with an image in ~2 s and
> `POST /v3/async/flux-1-dev` succeeds in ~10 s on the same API key, so the key,
> the balance ($3.26, no pending charges or outstanding invoices) and general
> capacity are all fine. The problem is specific to custom-checkpoint task
> scheduling for this account.
>
> Is this an account restriction, a capacity issue, or a deprecation? Nothing is
> noted in the release notes, the txt2img reference is still published as
> current, and status.novita.ai does not appear to monitor image generation.

### 6.1 Circuit breaker (hours) — makes the outage honest

> **DONE 2026-09-01** — `images/failure-watch.ts` `noteProviderRender` /
> `providerUnavailable`, gated in `generate.ts` before the reserve; per
> provider; `CHAR_IMAGE_BREAKER_THRESHOLD` / `_OPEN_MS`. Suite: `test:images`.

Today a stalled queue makes every user watch a spinner for the full 90 s
(`GENERATION_TIMEOUT_MS`, `images/render.ts`) before a refund. Trip a breaker
after N consecutive provider timeouts in a window and return "image generation
is temporarily unavailable" **before** the reserve is taken — an instant honest
answer instead of a 90-second lie, and no reserve/release churn. The counting
machinery already exists in `images/failure-watch.ts`.

This does not restore service. It is damage control.

### 6.2 Reclaim sweeper — stops paying for results we throw away

> **DONE 2026-09-01** — `image_render_task` (migration 0076) +
> `images/render-tasks.ts` on the reconcile tick; interactive routes return
> **202 pending** and the client polls `GET /api/images/tasks/[ref]`; the
> delivery tail lives in `images/deliver.ts`. One correction to the text below:
> the reserve needs no extension — `settleTurn` debits an EXPIRED reserve too
> (only released/settled are skipped), so a late delivery bills for ~60 min.
> Novita has no durable task API; only the runpod rows go pending.

**This is not today's failure mode** (see §7 — a task that never renders does
not bill). It is insurance against the *other* one, which
`images/failure-watch.ts` already documents in its header: bytes get produced,
a later stage fails, the user is fully refunded, and the platform silently eats
full COGS at zero revenue.

Root cause: `novitaRender` throws at 90 s and `taskId` is a **local const** — it
goes on the floor. If Novita completes that task afterwards the bytes sit at a
presigned URL for **7 days** (`X-Amz-Expires=604800`) and we never fetch them.

Fix — make the task id outlive the request:

1. **Persist before polling.** An `image_render_task` row (`task_id`, `user_id`,
   `model_id`, `reserve_id`, prompt, `submitted_at`, `state`), written the moment
   Novita returns a task id.
2. **On the 90 s timeout, do not refund.** Mark the generation `pending` and
   return a job-shaped response. The reserve must outlive the request
   (`RESERVE_TTL_MIN` is 10 min — extend or re-reserve on this path).
3. **Reclaim on the reconcile tick** that already runs `sweepImageFailureSpike`:
   re-poll open task ids and, on `SUCCEED`, resume the **existing** pipeline from
   step 6 — store → screen → record → settle. On `FAILED`, or past the 7-day URL
   expiry, release the reserve.

Turns "pay and lose it" into "pay and deliver it late", reuses every stage below
the provider call, and composes with the Studio's zero-balance queue.

### 6.3 Second provider — the only actual cure

> **DONE 2026-09-01** — Runpod serverless (ComfyUI worker + `char-vol`);
> `providers/runpod.ts`, 7 catalog rows live, Novita rows dormant. Plan +
> measurements: `docs/roadmap/engineering/runpod-image-generation.md`.

`render.ts` is already built for this and its header spells out the contract:
add the id to `imageBackendSchema.provider` (`images/image-catalog.ts`), `tsc`
then **fails** at the `assertNever` switch, write `providers/<id>.ts`, add the
case, add catalog rows. **`generate.ts` is never edited.** That exhaustiveness
error is the enforcement.

Budget it honestly: a new provider means re-picking checkpoints, re-measuring
COGS (`operations/image-model-pricing.md`), re-pricing at `MARGIN_TARGET`, and
re-running the quality matrix — which is exactly what `npm run eval:images`
(`operations/evals.md` § Image eval matrix) now exists to do.

## 7. Cost impact

**This outage is costing users, not COGS.** All three probe tasks ended
`FAILED`, and the balance moved 33 000 → 32 600 across the whole investigation —
about **$0.04**, which is the ~8 FLUX renders used for diagnosis and nothing
else. A task that never renders does not appear to bill. Charges post batched and
lagged (`operations/image-model-pricing.md`), so treat that as strong inference
rather than proof.

The blocked layer-3 eval baseline is a separate, non-monetary cost: see the
session-10c leftovers in
`docs/roadmap/engineering/llm-audit-execution-sessions.md`.

## 8. Open gaps

- `/v3beta/flux-1-dev` is proven to **exist** but has never been rendered on
  (~$0.01 to close).
- `/v3/async/upscale` is untested. Upscale is a different task type on the same
  submit + `task-result` machinery, so whether it stalls narrows where the
  boundary sits — useful ticket evidence, nothing more (~$0.01).
- Whether a stalled task bills is inferred from the balance, not confirmed by an
  invoice line.
- The route inventory is guess-based; see the §4 caveat.
