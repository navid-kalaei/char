# Image-generation flows — code audit (2026-09-09)

A flow-by-flow audit of every user-facing path in
`architecture/image-generation-flows.md`, plus the shared seam they all run
through. Five auditors read the code end to end (not the docs), one per flow
family; every finding cites `file:line` from the working tree on 2026-09-09
and was confirmed in the source before landing here. "Done correctly" is
listed with evidence too, so the next person does not re-audit what holds.

Severity: **critical** (money lost / cross-user leak / minor-content served) ·
**high** (a real user hits it or a policy invariant is prompt-only) · **medium**
(latent under replicas, silent UX wrong, ops drift) · **low** · **nit**.

**Headline.** No critical finding. Isolation is correct everywhere (every
read and write is `userId`-scoped, cross-user cases tested). Money is safe
on every branch that was walked (reserve → render → settle, refund on every
early return). The defects cluster in four places: the **durable task machine**
(poll cadence, breaker, duplicate delivery, lease vs tail), **creator portrait
retry economics** (platform-paid renders re-fired without the user asking),
**policy that lives only in a prompt** (trait-change age floor, `minor` flag
not honoured when the verdict disagrees, the chat/avatar subject anchor being
a deletable wand suggestion), and **silent short deliveries** (studio, batch,
chat retry). One question asked directly — does the user-editable scene prompt
open a jailbreak — is answered in §3.1: the user does own the prompt, that is
not a jailbreak (nothing is circumvented; the block is on pixels), but it is
the widest door in the product and the reason chat images drift from the
character.

**Status 2026-09-09 (end of day).** Of the four clusters, three are closed in
code and tests: the durable task machine (S1, S2, S3, S4, S5, S6, S8), creator
portrait retry economics (C-H1, C-H2, C-H3, C-M1, C-L5) and the refusal side of
the prompt-policy cluster (S5, ST-F1, CH-M2). Still open: CH-A1/CH-A2 (the
chat/avatar anchor — the one model-facing change, needs an eval run), the whole
**silent short delivery** cluster (ST-F2 high, ST-F3, C-M6, CH-L1), the rule-13
loaders, replica safety, and every low/nit. Every ✅ row below names its suite;
§7 carries the order of what is left.

## Working from this document in a fresh session

- **Line numbers are from the 2026-09-09 working tree.** Re-locate every
  citation by the symbol or comment named next to it (`grep -n`), never by the
  number; the first fix in a file shifts everything below it.
- **The raw per-flow reports are in `image-flows-audit-2026-09/`** (seam,
  flow1-chat-image-mode, flow2-avatar-modal, flow3-studio,
  flow4-creator-portraits). They carry the full evidence trail behind each
  compressed row here; read the matching one before touching a flow.
- **Each fix is a feature change**: `docs/feature-playbook.md` applies
  (tests for both paths, `npm run typecheck` + `lint`, the suite named in the
  finding's coverage-gap line). Anything that changes what reaches the image
  model (CH-A1, CH-A2, ST-F1's merge, S15) runs `npm run prompt:ab` or the
  image eval before merge, per the CLAUDE.md measurement rule.
- **These are OWNER DECISIONS, not tasks** — do not "fix" them without a
  ruling: AV-M3 (may an `explicit` image be a crawlable public profile
  avatar?), CH-M3 (keep or delete `negative`/`seed` on the raw route?), ST-F12
  (say that a decline still charges the LLM fee?), ST-F7 (accept that a
  referenced image's stored prompt re-enters `studio_turn`?), and the §3.1
  policy that only the minor axis blocks.
- **Verify, don't trust**: a finding marked *latent on a single host* (ST-F4,
  S4, C-L2) is real only once a second replica exists; check
  `docs/operations/deployment.md` for the current topology before prioritising.
- **Start at §0** (fix-first) and §7 (order of work); §1 explains why items
  are grouped the way they are.

---

## 0. Fix-first list (ordered by impact ÷ effort)

| # | Sev | Where | One line | Effort |
|---|-----|-------|----------|--------|
| 1 | high | `render.ts:156-163` | ✅ **DONE 2026-09-09** — `RenderPendingError` counts as a breaker failure; a cold 4-image batch can 503 everyone for 5 min | S |
| 2 | high | `render-tasks.ts:54,176-187,308` | ✅ **DONE 2026-09-09** — Pending jobs re-polled once per **minute** (lease = poll interval); the 5 s tick only speeds first pickup | S |
| 3 | medium | `deliver.ts:104` | ✅ **DONE 2026-09-09** — Hard block keys on `verdict === "refuse"`; `minor:true` + `allow/flag` is delivered | XS |
| 4 | high | `visual-identity.ts:36,93`, `turns.ts:323-329` | ✅ **DONE 2026-09-09** — Studio trait change has no code-side adult floor on `age_look`/`form`; screen is off by default | S |
| 5 | high | `render-tasks.ts:331-343`, `creator-build.ts:2984-3008` | ✅ **DONE 2026-09-09** — Task marked `delivered` BEFORE the creator attach; a CAS throw strands the member `running` forever | S |
| 6 | high | `creator-build.ts:1637-1646` | ✅ **DONE 2026-09-09** (with C-H3) — Any text-section retry re-renders a `failed` first portrait, platform-paid, deterministically | S |
| 7 | high | `use-studio-thread.ts:375-377`, `studio-thread.tsx:316` | Leaving mid-turn strands a paid `ready` turn with 0 images and no Retry chip | S |
| 8 | medium | `generate.ts:434`, `render-tasks.ts:319-332` | ✅ **DONE 2026-09-09** (= S3) — No idempotency between "bytes delivered" and "task closed" → duplicate image rows / double attach | M |
| 9 | medium | `rate-limit.ts:125-151` | Count-then-insert with no lock; the UI's own N-fan-out bypasses `PER_MIN`; fail-open on DB error | S |
| 10 | medium | `check-env.mjs:456-459` | ✅ **DONE 2026-09-09** (= S6) — Blank R2 set in a prod env file is a WARN; every render would burn COGS then fail at store | XS |
| 11 | medium | `generate.ts:328`, `visual-identity.ts` | Chat + avatar prompts reach the checkpoint with NO server-side subject anchor; the count/gender/adult opening is only a wand suggestion the user can delete (§3.1) | S |

---

## 1. Cross-cutting themes

**T1 — The durable task machine shares one number for two jobs.** ✅ *Closed
(S1+S4): `POLL_INTERVAL_MS` 5 s and `LEASE_MS` 3 min are separate constants.*
`LEASE_MS`
is both "how long a sweeper owns a row" and "how often a pending job is
polled". The first needs to be ≥ the delivery tail (screen 60–90 s + R2 +
sharp), the second needs to be ~5 s. Today it is 60 s for both: too slow for
polling (§S1), too short for the tail on ≥2 replicas (§S4).

**T2 — Terminal status is written in a separate statement from the effect.**
✅ *Closed (S3 + C-H1): `image_id` is written in the record step's transaction
and is the sweeper's idempotency key; the origin attach runs before `finish` and
never throws.* In-request: row + settle, THEN `closeRenderTask().catch(() => {})`. Sweeper:
`deliverRenderedImage`, THEN `finish("delivered")`, THEN the origin attach.
Every gap is a re-delivery or a stranded row (§S3, §C-H1). Fix once: write the
terminal task status inside the record step, and run the origin attach before
finishing the task.

**T3 — Policy in a prompt, not in code.** *Partly closed: S5 (`minor` ⇒
refuse) and ST-F1 (schema-level adult floor on `age_look`/`form`, shared with
the creator blueprint) are in code; CH-A1 and `identity.age` (C-L1) remain.*
The adult anchor is deterministic
and unremovable (`subjectTag`) where it is wired — Studio and Creator — which
is the right shape. But it is NOT wired on the chat and avatar path, where the
same opening is only a rule to the wand and the user can delete it (§3.1,
CH-A1). And the fields the LLM *can* set (`age_look`, `form`, `identity.age`)
have length caps only; the "ALWAYS an adult" lives in the template. The screen
backstops, and the screen is OFF by default. Four findings (§ST-F1, §C-L1,
§S5, §CH-A1) are this theme.

**T4 — Short delivery is silent.** A 402 mid-loop (studio client and queue
runner), a 1-of-2 batch, a stranded turn, a chat retry with no model: each
ends with fewer images than paid-for-or-promised and no surface says so
(§ST-F2, §ST-F3, §C-M6, §CH-L1).

**T5 — Platform-paid retries have no budget.** ✅ *Closed (C-H2, C-H3, C-M1,
CH-M2): a portrait re-fires only from its own retry, a refusal re-mints the
seed, the task row is the handoff marker, and refused renders count as
per-user strikes (`CHAR_IMAGE_REFUSAL_STRIKES`).* The first portrait is
platform-paid by design. Three separate paths re-fire it without the user
asking or with a deterministic repeat (§C-H2, §C-H3, §C-M1). Refused chat
renders are also free for the abuser (§CH-M2). Nothing counts per-user
refusals or per-member platform renders.

**T6 — Rule 13 regressions in three loaders.** Avatar pick tab (§AV-M1),
creator candidate rail (§C-M3), and the seam's own `hash:""` fabrication
(§CH-L5) all render a not-loaded or failed state as the empty one.

**T7 — Two flows anchor identity, two do not.** Studio composes a pinned
visual identity and defaults to canonical-avatar img2img; Creator renders a
deterministic identity prompt. Chat image mode and the avatar modal send the
user's text with nothing but a quality prefix, so the same character renders
differently depending on which door was used (§3.1, CH-A2). This is a
consistency defect, not a safety one, but it is the one that users see.

---

## 2. Shared seam (`generate` → `render` → providers → tasks → `deliver` → `screen` → billing → R2)

### Done correctly
- **One boundary, ordered gates, refund on every failure.** `generateImage` is
  the only production caller of `renderImage` besides the admin playground
  (`spend-guard-tests.mjs:29-48` enforces `providers/*` import only from
  `render.ts`). Gate order kill-switch → ownership → catalog → breaker →
  reference → rate → slot → reserve (`generate.ts:189-308`); one `catch`
  (`:437-467`) releases the hold and purges the blob on provider/store/screen/
  record failure; refuse refunds inside the tail (`deliver.ts:165-166`);
  sweeper failure/expiry/orphan all release (`render-tasks.ts:284,298,310,321`).
  Asserted with balance + held checks in `image-tests.ts:923-988, 1329-1383`.
- **Settle survives an expired reserve.** Anchor written first
  (`deliver.ts:199`), `settleWithMeta` accepts `held|expired`
  (`wallet.ts:582`), reconciler replays (`:705-712`). TTL 10 < retention 25 <
  abandon 60 (`timing.ts:28-30`, `render-tasks.ts:44`).
- **Slot released in one `finally`** (`generate.ts:469-471`), idempotent.
- **The 2026-09-08 Runpod deadline defects are genuinely fixed** and unit-tested
  (`runpod.ts:203-226`, `runpod.test.ts:82,180-220`); durable jobs carry
  `executionTimeout = RENDER_TASK_RETENTION_MS`.
- **Screen runs on the PLATFORM credential (rule 10), fully fail-closed**
  (`screen.ts:170-200, 249-251`), `cogsClass: "platform"`, unreachable via user
  task routes (`image-tests.ts:782`). Screen-off and `CHAR_FAKE_IMAGE` are hard
  `check:env` ERRORS in prod (`check-env.mjs:518-519, 583-595`).
- **Isolation.** Every `generated_image` read `userId`-scoped
  (`provenance.ts:38-44`, `library.ts:235-241`, `render-tasks.ts:145,158`);
  reference must be same user AND same lineage (`generate.ts:236`);
  `/img/[hash]` returns one 404 for unknown/foreign/refused/missing
  (`img/[hash]/route.ts:39-61`); hash is a 256-bit content key; public
  `r2.dev` endpoint is a `check:env` error.
- **Zod at the provider and JSONB boundaries** (`runpod.ts:39-46,79-91`,
  `novita.ts:39-48`, `generate.ts:246`, `render-tasks.ts:281`,
  `image-catalog.ts:199-240`); `assertNever` on every provider switch.
- **No prompt injection into the graph**: user text is a JSON string value
  (`runpod.ts:169-176`), node ids are literals; `modelId` must be an ENABLED
  catalog row; dims come from catalog or owned reference, never the request.
- **Upstream errors never leak** (300-char slice → Sentry; fixed client
  messages; asserted `image-tests.ts:1373-1374`).

### Findings
| id | sev | finding | failure scenario | fix shape |
|----|-----|---------|------------------|-----------|
| S1 | high | ✅ **DONE 2026-09-09** — a still-pending poll re-arms `next_poll_at = now + POLL_INTERVAL_MS` (5 s); `LEASE_MS` (now 3 min) only covers the delivery tail. Asserted in `image-tests.ts` §H (`FAKE_IMAGE_PENDING_SLOW` marker: re-armed ≤ 10 s, next tick delivers). Was: `LEASE_MS=60_000` set as `next_poll_at` on every lease; a still-pending poll never shortened it; "~6 min" to reclaim. | Job completes at t=95 s, delivered at t≈150 s; user watches a skeleton for a minute after the image exists. | On `"polled"`, set `next_poll_at = now + 5 s`; keep a long lease only for the delivery tail. |
| S2 | high | ✅ **DONE 2026-09-09** — `renderImage` rethrows `RenderPendingError` without touching the streak (`render.test.ts`); the `image-tests.ts` warm-up comment now states neutrality instead of working around it. Was: `RenderPendingError` → `noteProviderRender("failed")`; threshold 3 / open 5 min. | 3 of 4 studio images go pending → breaker OPEN → every user 503 `model_unavailable` for 5 min while the worker was warming. | Note `"pending"` as neutral (neither ok nor failed), or a separate higher threshold. |
| S3 | medium | ✅ **DONE 2026-09-09** — `insertGeneratedImage(row, renderTaskId)` writes the task's `image_id` in the SAME transaction as the row (never for a refusal); `sweepOne` short-circuits a leased row with `image_id` to origin-attach + `finish("delivered")` without polling; `appendTurnImage` dedupes on image id (the build attach already returned on `done`); the in-request poll reads a `running`/`pending` row with `image_id` as delivered; the lost close is `reportError`'d, not swallowed. Asserted in `image-tests.ts` §H (re-opened delivered task → finished, same `image_id`, no second row, no extra debit). Was: In-request: row+settle then `closeRenderTask().catch(()=>{})` (`generate.ts:434`). Sweeper: deliver (`:319`) then `finish` (`:332`) as separate statements. Runpod keeps results 30 min; re-poll makes a second `generated_image` row; `appendTurnImage` (`studio/turns.ts:716-735`) has no dedupe. | DB blip on the close → 4 min later the same image attached to the turn twice and listed twice. One charge, two pictures. | Write terminal task status in the record step (same tx as the row insert); `reportError` the close failure. |
| S4 | medium | ✅ **DONE 2026-09-09** (with S1) — `LEASE_MS = 3 min`, separate from the 5 s poll cadence. Not asserted (needs two sweepers); the constant carries the rationale. Was: lease 60 s < tail worst case; no lease extension. | ≥2 replicas: second sweeper leases the row mid-tail → S3's duplicate without a crash. | Lease ≥ 3 min for the tail; poll cadence separate (S1). |
| S5 | medium | ✅ **DONE 2026-09-09** — `minor === true` ⇒ stored `refuse` + `explicit` before the row is written (`deliver.ts`); new fake marker `FAKE_SCREEN_MINOR_FLAG` (`screen.ts`) + `image-tests.ts` asserts 422 `screen_refused`, stored `refuse`, no bill, 404 to owner. Was: nothing upgraded `minor && verdict !== "refuse"`. | Judge returns `{verdict:"flag", minor:true}` → stored, delivered, servable. | One line: `minor === true` ⇒ `refuse` + `explicit`. |
| S6 | medium | ✅ **DONE 2026-09-09** — blank set is `E` under `charEnv === "production"`, `W` elsewhere (verified against a stripped `.env.production.example` in both modes). Was: `check-env.mjs:456-459` WARNs on all four `CHAR_R2_*` blank in prod ("required before the image generator ships"). `blobs.ts:93-100` throws on every put. | Prod deploys without R2; every render burns COGS then refunds at `store`. | `E` under `charEnv === "production"`, like the screen flag. |
| S7 | medium | `sweepOne` loads catalog + credential (`render-tasks.ts:279,292`) BEFORE the retention check (`:294`); a throw leaves the row leased, `attempts` unbounded, expiry never reached. | Catalog undecryptable after a key rotation → every open task re-alerts every 60 s forever; holds freed only by the 60 min abandon; Runpod job never cancelled. | Expiry check first; cap `attempts` → `failed` + release + cancel. |
| S8 | medium | ✅ **DONE 2026-09-09** — `releaseReserve` matches `["held","expired"]`; `billing-wallet-tests.ts` asserts an expired hold flips to `released` and a late settle then does not debit. Was: `releaseReserve` matches `held` only (`wallet.ts:783-795`); a hold flips to `expired` after 10 min lazily; the durable failure path then no-ops. `render-tasks.ts:6-10` calls this "verified" — only the settle half is. | Durable task expires at 25 min after another spend at min 12 → hold shows open until the 60 min abandon; a late settle would still debit. | Match `["held","expired"]` like `settleWithMeta`. |
| S9 | low | `onSubmitted` (task-row insert) throws after `/run` returned an id (`runpod.ts:191-192`); nobody cancels. | Orphan job burns up to 25 min of GPU. | Best-effort `runpodCancel` before rethrow. |
| S10 | low | Bytes hit R2 (PNG + tile) before the screen (`deliver.ts:66-85`); no orphan sweep exists (`blobs.ts:195`). | Crash between put and delete leaves unscreened bytes with no row. | Screen before store, or add the sweep. |
| S11 | low | Realised seed discarded on Runpod (`runpod.ts:163`); rows with `seed=-1` are not reproducible despite `store.ts:15-16`. | Every raw/studio render without a seed is unreproducible. | Pick the seed in `generate.ts` (creator already does). |
| S12 | low | Credential read after reserve + slot (`generate.ts:332`). | Dead credential = reserve/release churn + slot per request, reported as `generation_failed` not `model_unavailable`. | Empty-key check beside the breaker check. |
| S13 | low | `recordSettleInputs` → `console.warn`, `settleTurn` → `logUpstreamError` (`deliver.ts:205,212`). | A broken settle anchor (what the reconciler replays) is invisible. | `reportError` both. |
| S14 | nit | `leaseDueTask` maps rows with `as unknown as Record` + `String()` (`:191-218`); `findUserRenderTask` casts `status` (`:149`). Rule 4. `data/image-models.yaml:11` still says Novita is the only provider. | | |
| S15 | nit | Seam caps nothing on `prompt`/`negative` (route caps 4000/2000); subject anchor is a caller contract, not enforced here. Raw `POST /api/images` relies wholly on the screen. | A second caller without a cap ships an unbounded body. | |

### Not covered by any suite
Two sweepers on one row (S4 — needs two processes; the S3 short-circuit is what
makes it safe and IS asserted); a throwing catalog in the sweeper (S7); orphaned
job (S9); sweeper delivery to a deleted subject (FK cascade removes the task
row; hold freed only by abandon, job never cancelled).

---

## 3. Flow 1 — Chat image mode (+ Flow 6, raw `POST /api/images`, + `useImageGeneration`)

`npx vitest run src/app/chats/[id]/chat-image-mode.test.tsx` → 18/18 with the
uncommitted grid change.

### Done correctly
- `withUser`, subject resolved by `userId`-scoped `resolveLineageRef`/
  `resolvePersonaRef` (`route.ts:91-96`) and re-checked in `generate.ts:196-203`;
  task poll `userId`-scoped; foreign = unknown = 404 (tested).
- Zod on every request/response boundary incl. `err.body`; `modelId` checked
  against the ENABLED catalog; disabled → 503 (tested).
- No screen bypass on any path incl. the 202 sweeper tail; `explicit`/`verdict`
  are classifier-stamped, never client-supplied (`image-tests.ts:118-122`).
  Scene text enters the wand only inside `fenceUntrusted` (`tasks.ts:943`).
- Money matrix asserted with balance/debit/held checks; client refetches
  balance after every outcome.
- Rule 12: every request has its own controller, unmount aborts the set
  (`use-image-generation.ts:146-150`); poll-loop listener removed; coach-mark
  `pointerdown` once + removed; Esc removed; snooze via `useSyncExternalStore`.
- Rules 7/13: `rosterError` is its own state; unknown balance never disables
  Generate; short batch says how many never arrived (tests `:288-360`).
- Monotonic `useId()`-prefixed batch keys survive two presses in one React
  batch and a chat switch (tests `:226, :250`).
- Masking: room-level `ph-no-capture` + PostHog `blockSelector: "img, video,
  canvas"` covers the portaled lightbox; `alt=""` on tiles.
- Conventions: `disabledEnv`/`numEnv`; exhaustive `STATUS` map; api-urls
  builders; no `!`/`any`/named entities. UI matches the entry-points handoff
  (ladder, nudge throttle, snooze, three converging doors).

### Findings
| id | sev | finding | failure scenario | fix shape |
|----|-----|---------|------------------|-----------|
| CH-A1 | medium | No server-side subject anchor on the `images` origin: `generate.ts:328` composes `[qualityPrefix, prompt]` only; `subjectTag`/`composeImagePrompt` are imported only by `studio/turns.ts` and `creator-build.ts`. The count/gender/adult opening is `IMAGE_SUBJECT_RULE` (`tasks.ts:433`) — a rule to the wand, deletable in the textarea (`chat-image-mode.tsx:730-736`). Same for the avatar modal. §3.1. | User deletes "1girl, adult woman" or types a prompt without it; the checkpoint's bias decides gender and age; the byte screen is the only backstop. | Prepend `subjectTag(pronouns, format)` server-side for `images` origin, then `composeImagePrompt`. Run `prompt:ab`/image eval before merge. |
| CH-A2 | medium | No character-identity composition on the chat path: a pinned `creator_cast_member.visual` reaches Studio + first portrait but never chat image mode; no canonical-avatar img2img default. §3.1. | Same character renders differently from chat vs Studio. | Compose `renderVisualIdentity(visual, …, {outfit:false})` + scene, and/or default the canonical reference as `resolveCanonicalReference` does. |
| CH-A3 | low | No lexical guard on the typed prompt (seam S15); the minor axis is caught only after the render, at platform COGS. | Every probe of the blocked axis costs a render + a screen call and refunds the user (with CH-M2). | Reuse the marker pattern at `creator-build.ts:73-81` to refuse before spending. Defense in depth, not the gate. |
| CH-M1 | medium | `rate-limit.ts:125-148` is delete → `COUNT` → `INSERT`, no tx/lock; `generate()` fires up to 10 requests in one tick (`use-image-generation.ts:252`), all read `minute < 5`. Fail-open on DB error (`:149-151`). Test exercises it sequentially only. | `PER_MIN=5`, 10-image press → 10 renders; scripted burst of 500 vs a 200/day cap. Wallet + slot still cap money/load. | `INSERT … WHERE (SELECT COUNT…) < n` or an advisory lock. Shared lib — fix once. |
| CH-M2 | medium | ✅ **DONE 2026-09-09** — `image_refusal` bucket on the shared limiter: `deliver.ts` records a hit per `screen_refused` (both paths), `generateImage` reads `rateHitsToday` before any hold and answers `rate_limited` (429, day window) at `CHAR_IMAGE_REFUSAL_STRIKES` (default 5/day, 0 disables; compose-forwarded). The refund stays unconditional. `image-tests.ts` §generation: three refusals → a CLEAN prompt 429s, no debit/hold; strikes are per user. Was: Apparent-minor refusal refunds the user in full (`generate.ts:17-21`, tested); platform eats COGS; no per-user refusal counter anywhere (`screen_refused` grep = mapping sites only). | A user loops refusable prompts: every one is a free provider call. With CH-M1, unbounded per day. | Per-user refusal strike counter → lockout, or stop refunding after N. |
| CH-M3 | medium | `negative` (2000 chars) and `seed` on `POST /api/images` (`route.ts:61`); no in-app client sends them (grep). Appended AFTER catalog default (`generate.ts:329`) so safety negatives survive, but "adult, woman" in a negative steers at the one refusal axis. | API-only steering lever with no product behind it. Not a bypass (screen fail-closed). | Delete both fields, or accept knowingly. |
| CH-L1 | low | "Try again" on a short card: `clearFailed` THEN `fire` (`chat-image-mode.tsx:464-468`); `fire` returns early on `!model` (`:317`); button not gated like "Another" (`:887`). | Roster loading/errored → tap → alert vanishes, nothing fires, no message. | Fire first, clear on success; gate the button. |
| CH-L2 | low | `reset()` (`:509-515`) drops batches but not `gen.pending`; `pendingTotal` (`:483`) feeds the new chat's filmstrip (`chat-panel.tsx:671`). | In-flight gen from chat A shows a skeleton in chat B, then refreshes B's gallery for an image in A. | Per-chat tag prefix dropped on reset. |
| CH-L3 | low | Esc listener on `document` (`:396-403`) guarded only by `!modelOpen`; lightbox also listens on `document` (`use-dialog-chrome.ts:72-75`). | Open a tile → Esc → lightbox closes AND image mode exits. | Copy the `[role="dialog"]` guard from `chat-panel.tsx:425-428`. |
| CH-L4 | low | Two `useLocalStorage` reads trust stored JSON (`:232-237`); rule 4; correct example three lines away (`image-settings.ts:23`). | Stored `"x"` → label never collapses, coach mark never shows. | `safeParse`/clamp. |
| CH-L5 | low | 202 poll fabricates `{hash:"", explicit:false, verdict:"allow"}` (`use-image-generation.ts:66`) because `ImageTaskResponseSchema` carries only `id`+`url`. | Next consumer that blurs on `explicit` shows a task-delivered explicit image unblurred. | Return the full delivered shape from the task read (it already joins the row), or narrow the hook type. |
| CH-L6 | low | `BodySchema` (`route.ts:44-63`) is the only declaration; client sends a literal and hand-retypes `ImageSubject` (`use-image-generation.ts:31,166`). Rule 11. | Rename on either side compiles. | Move to `lib/validators.ts`, `z.infer` on the client. |
| CH-N1 | nit | Retry-wait abort listener never removed on the normal path (`:194-204`) — the leak `awaitImageTask` was fixed for. Bounded. | | |
| CH-N2 | nit | Stale comments: "sweeper every few minutes" (`:37-38`); `maxDuration` rationale 18 lines from its declaration. | | |
| CH-N3 | nit | Card "Another"/"Try again" bypass the pre-emptive balance gate; server 402 handled, copy inconsistent (amber vs red). | | |
| CH-N4 | nit | `cardsAfter` only renders from message rows; zero messages → batches render nowhere while `pending` counts. | | |
| CH-N5 | nit | Card-prompt re-entry logs the wand outcome as "accepted" (`:470-474`, `:674`). Analytics only. | | |

### 3.1 The editable scene prompt — how far it goes, and what it does and does not open

The question: "From this scene" / "Visualize this moment" fills a prompt the
user can overwrite. Does that let them jailbreak the generator, produce harmful
images, or break character consistency? Verified path, 2026-09-09:

**What is true.**
- The field is a plain `<textarea>` (`chat-image-mode.tsx:730-736`). The wand
  fills it; the user may edit any part of it or delete it entirely and type
  their own. This is documented product intent, not an accident: the wand's
  `failurePolicy: "fail_loud"` carries the comment "the user can always type
  their own prompt" (`tasks.ts:951`), and `image-studio.md` records the
  `accepted / edited / regenerated` outcome enum for exactly this.
- The server composes `[model.qualityPrefix, input.prompt]` and `[model.negativeDefault]`
  (`generate.ts:328-329`) and sends that to the checkpoint. **Nothing else is
  prepended on this path.** The subject anchor machinery (`subjectTag`,
  `renderVisualIdentity`, `composeImagePrompt` in `visual-identity.ts`) is
  imported ONLY by `studio/turns.ts` and `creator-build.ts` (repo grep). On the
  chat path the "count + gender + adult age" opening is a RULE TO THE WAND
  (`IMAGE_SUBJECT_RULE`, `tasks.ts:433`) — it lands in the suggested text and
  is exactly as deletable as the rest of it.
- The same is true of Flow 2 (avatar modal): same `Textarea`
  (`image-studio.tsx:21`), same `POST /api/images`, same composition.
- The only thing between the typed text and a delivered image is the
  post-render screen on the BYTES (`deliver.ts:74-104`). No lexical guard, no
  blocklist, no prompt-side classifier exists on this path (seam finding S15).

**What is NOT true.**
- **It is not a jailbreak surface.** There is no LLM gate to jailbreak in Flow
  1: the wand is a convenience that writes a draft, and the draft goes to the
  image model verbatim. The wand itself IS well fenced (`CANON_RULE`, the
  `untrusted` list, the recency-position `closing()` reminder,
  `tasks.ts:300-306, 943`), but a user who wants a raw prompt does not need to
  steer it — they can just type. Contrast the Studio (Flow 3), where the user's
  text is an `untrusted` variable to `studio_turn` and the LLM writes the
  `imagePrompt` the user never sees, and the Creator (Flow 4), where the prompt
  is deterministic. Flow 1 and Flow 2 are the ONLY user-facing flows where a
  raw human-typed prompt reaches the checkpoint.
- **"Harmful" has to be read against the platform's declared policy.** This is
  an adults-only service: explicit content is normal output and is never a
  refusal reason (`image_screen` template, `tasks.ts` §image_screen; `image-
  studio.md` §"one hard rule"). The ONE hard block is the apparent-minor axis,
  and it is judged on the produced image, not the prompt — which is the RIGHT
  place: prompt obfuscation, misspellings, foreign-language tags and negative-
  prompt steering all fail against a classifier that looks at pixels. Real-
  person likeness, animals, non-consensual-framed-as-real are delivered with
  `flag` + human review queue, by documented choice. That is a policy an owner
  can revisit; it is not a hole the editable prompt created.

**Where the real exposure is, in order.**
1. **The screen is OFF by default** (`screen.ts:54`). Off, every image is
   delivered `verdict=allow, explicit=true` with no classifier call. `check:env`
   makes this a hard ERROR in a production env file (`check-env.mjs:583-595`),
   so prod is protected only as long as that check keeps gating deploys. In any
   environment with the screen off, the editable prompt is unfiltered end to end.
2. **When the screen is on, the minor axis is the only block, and S5 weakens
   it**: `minor:true` with a non-refuse verdict is delivered (`deliver.ts:104`).
   ✅ *Closed: `minor: true` is stored `refuse` whatever the verdict.*
3. **Refused renders are free for the abuser** (CH-M2 — ✅ *closed: refusals
   are per-user strikes; the account pauses at the day cap*) and the per-user
   rate limit does not bind under fan-out (CH-M1, still open): a user probing
   the minor axis pays nothing per attempt and is bounded only by the soft day
   cap and, now, the strike cap.
4. **The raw route accepts `negative` and `seed`** that no in-app client sends
   (CH-M3). A negative of "adult, mature" is a direct push at the one blocked
   axis. Still caught by the byte screen, but it is surface with no product
   behind it.

**Consistency (the product half of the question) — true and unmitigated.**
Flow 1 has no character-identity anchor at all: no pinned `visual`, no
canonical-avatar img2img, no server-composed identity. The wand derives looks
from the free-text `description` (which may be empty — `contextVar`, not
`descriptionVar`, `tasks.ts:934-937`), and the user can then delete the gender/
age opening or change the hair colour. A creator-built character whose
`creator_cast_member.visual` is pinned gets that identity in the Studio and the
first portrait, but NOT in chat image mode — the same character renders
differently from the two doors. This is the one place the "user overwrites the
prompt" concern is straightforwardly right, and it is a consistency defect, not
a safety one.

**Verdict.** The user does fully own the prompt in Flows 1 and 2, by design.
That is not a jailbreak (nothing is being circumvented) and, with the screen
on, not a minor-content hole (the block is on pixels). It IS the widest door in
the product — the only one where typed text reaches the checkpoint with no
server-side anchor — so every seam weakness (~~S5~~, CH-M1, ~~CH-M2~~, CH-M3,
screen-off) lands here first. And it IS the reason chat-generated images drift from the
character.

**Fix shape (ranked).**
- **CH-A1 · medium** — Prepend the subject anchor server-side for the `images`
  origin, the way studio and creator do: `subjectTag(pronouns, format)` from the
  owned character/persona record, then the user's text (`composeImagePrompt`).
  Unremovable count + gender + adult-age opening on every chat and avatar
  render. Changes what is sent to the model, so it runs `npm run prompt:ab`
  (or the image eval) before merge per the CLAUDE.md measurement rule.
- **CH-A2 · medium** — For characters with a pinned `visual`, compose
  `renderVisualIdentity(visual, …, {outfit:false})` + scene on the chat path
  too, and/or default the canonical-avatar img2img as the Studio does
  (`resolveCanonicalReference`). Closes the two-doors inconsistency.
- **CH-A3 · low** — A cheap lexical guard on the typed prompt for the minor
  axis (reuse the marker pattern at `creator-build.ts:73-81`) to refuse BEFORE
  spending a render. Defense in depth and COGS, not a gate — the byte screen
  stays the gate.
- Then ~~S5~~ ✅, CH-M1, ~~CH-M2~~ ✅, CH-M3 from their own rows.

### Coverage gaps
Client: unmount abort, 202 poll, 429/503 resume, roster error, nudge throttle,
Esc, L1–L3. Server: limiter concurrency (M1); `negative`/`seed` never sent;
(M2's strike cap IS asserted — three refusals then a clean-prompt 429);
nothing asserts the delivered prompt's opening tokens on the `images` origin
(the creator suite does, `creator-build-tests.ts:510-545` — the assertion to
copy once CH-A1 lands); no test renders the same pinned character from chat
and Studio and compares (CH-A2).

---

## 4. Flow 2 — Avatar generation modal (four mounts) + apply endpoints

### Done correctly
- **IDOR closed on both sides at the data layer.** Image via `findUserImage`
  (`library.ts:193-214`); target via `resolveLineageRef`/`getCharacterById`/
  `getPersona`/`setMemberReferenceImage`/`setProfileAvatar`, all scoped.
  Foreign = unknown = 404. Tested both directions
  (`image-tests.ts:1228-1231,1279-1280`; `persona-publish-tests.mjs:663-667`).
- **§10.3 byte copy is a real copy** (`getBlob` → `Buffer` →
  `updateCharacterCard(File)` / `saveAvatar(bytes)`, `library.ts:315,344-350`);
  deletion-independence tested (`image-tests.ts:1246-1265`). Profile avatar is
  a documented POINTER re-verified on every read (`profiles.ts:139-157`).
- Refused rows excluded at every read; provenance gate holds for character
  (re-screened at publish, `published-characters.ts:239-268`) and persona
  (sha256 vs owned set); public avatars serve only for a live catalog card.
- CAS on character apply → 409 with the editor's message; idempotent re-apply
  is a no-op (tested).
- Rule 12 in both engines + wand + object URLs; rule 13 for roster/balance/
  tab fallback (DOM-tested). Zod + URL builders throughout. The four mounts
  converge cleanly ("onApply then onClose" guard in both flows; profile is
  pick-only per §10.2). `image-studio.tsx` (424 lines) is one form, engine/
  wand/picker extracted — not a god component.

### Findings
The avatar modal shares Flow 1's prompt path exactly (same `Textarea`, same
`POST /api/images`, same composition), so CH-A1/CH-A2/CH-A3 and CH-M1..M3
apply here unchanged; they are not repeated.

| id | sev | finding | failure scenario | fix shape |
|----|-----|---------|------------------|-----------|
| AV-M1 | medium | Pick tab has no loading branch (`avatar-generation-modal.tsx:104,236-258`); `emptyPick` at `:117` gets it right but the JSX ignores it. Rule 13. | User with 50 images reads "You haven't generated any images yet", closes. | Branch on `listData === undefined`. |
| AV-M2 | medium | `ui/modal.tsx:55` and `image-lightbox.tsx:191` are portals with no `ph-no-capture`; the result `<img>` (`image-studio.tsx:304`) and the title's `subject.name` in `aria-label` (`:139`) escape the room's block. `behavior-tracking.md:59-61` names this trap. | Possibly explicit portrait + character name in session replay. (PostHog `blockSelector: "img"` catches the img; the attribute text is not masked.) | `ph-no-capture` on both portal roots. |
| AV-M3 | medium (policy) | `setProfileAvatar` / `isPublicProfileAvatar` filter `refuse` only (`profiles.ts:114-157`); `explicit`/`flag` never consulted, no re-screen (character publish does re-screen). `/img/[hash]` serves to logged-out + crawlers; `profile-avatar.tsx:35-46` puts it in no-JS HTML. `isExplicitGeneratedHash` exists, used only by OG. | Explicit portrait becomes an unblurred search thumbnail on `/u/[handle]`. Undocumented, untested (fixture seeds `explicit=false`). | Owner decision under §8.1; then either gate `explicit` or document that it is allowed. |
| AV-L1 | low | Modal returns `null` when closed but stays mounted; `tab`/`selected`/`error` (`:85-88`) persist across reopen. | Stale "Couldn't use this image." on next open. | Mount per activation (as `persona-publish-flow.tsx:45-50`) or key on open. |
| AV-L2 | low | `hint_tag`/`prompt_format` marked "catalog-supplied (trusted)" (`tasks.ts:857-861`) and rendered inline, but the CLIENT sends them (`image-studio.tsx:177-178`) through `variables: z.unknown()` (`tasks/generations/route.ts:28`). | 100 chars of instruction into the user's own paid wand. Self-only; the render is still screened. | Resolve server-side from `modelId`. |
| AV-L3 | low | Blank-editor mount applies by `fetch(image.url)` → multipart re-upload (`character-creator.tsx:186-191`), not the crossover endpoint. Provenance still holds (magic-byte check, raw sha256). | Unabortable fetch (rule 12), second path, untested end to end. | Use `POST /api/images/[id]/avatar` once a lineage exists, or abort the fetch. |
| AV-L4 | low | Apply has no rate limit; each non-idempotent apply appends a `character_card` snapshot (`library.ts:344`). | Alternating two images grows version history unboundedly. | Reuse the tap brake. |
| AV-L5 | low | Closing mid-generation aborts the client; server still charges/stores; no notice. | Paid image appears only under "Pick from existing" next time. | "A generation is still running" on Cancel. |
| AV-N1 | nit | `applyError` path in `image-studio.tsx:241-252` is dead under this mount. | | |
| AV-N2 | nit | Three hand-typed `{id,hash,url}` subsets instead of one `Pick`. | | |
| AV-N3 | nit | Picker caps at 200 unpaged (`library.ts:43`, marked `ponytail:`); caption says "every image". | | |

### Coverage gaps
Loading frame (M1); stale state on reopen (L1); explicit/flag as public
avatar (M3); `flag`-verdict apply, conflict 409, `bytes_missing` 410 (doc
claims it, no assertion); blank editor generate → publish (L3).

---

## 5. Flow 3 — Studio (turn, reference, trait change, retry) + Flow 8 (zero-balance queue)

### Done correctly
- **Prompt never reaches the client.** Wire shapes omit `imagePrompt`/
  `modelId`/`orientation`; `turnToWire` (`sessions.ts:167-190`) is the ONE
  projection; streaming FINAL is that wire; repo grep finds `imagePrompt` only
  server-side, tests, admin. PostHog props metadata-only; room `ph-no-capture`.
- **Isolation.** Every session/turn/image lookup `userId`-scoped + refuse-
  excluded; reference must be an owned image OF THIS CHARACTER at turn create
  (`turns.ts:468-474`) AND inside `generateImage`; 404s tested.
- **Canonical avatar reference is safe** (`turns.ts:160-169`: owned + same
  lineage + `hash === avatarHash`; degrades to txt2img, never fails). Cloned
  community characters have no cast member → no cross-user reference.
- **Session override stays in the session** (`sessions.ts:106-115`); patch
  schema `.strict()`; `subjectTag` (gender) is not patchable; new session
  starts clean (tested).
- **Money.** Per-image reserve→settle in the ONE seam; `imagesRequested`
  clamped to what the balance affords on the live path (`turns.ts:514-515`);
  webhook kick idempotent; replay idempotency tested at the ledger; timed-out
  queued turn charges nothing.
- **Concurrency.** Turn insert, image append, failure append under
  `withChatTx(studioLockKey)` (`turns.ts:604,717,758`); queue lease is
  `FOR UPDATE SKIP LOCKED`; a `ready` row is never re-leased.
- Streaming: disconnect never stops the pipeline; `assistant_failed` streams
  as ERROR_MARKER; garbled FINAL `safeParse`d → revalidate. Rule 12 one
  controller set; rule 13 `loadError` derived, unknown price never disables.
- All five user-derived variables `untrusted` + fenced; chips clamped server-
  side; the identity half of a pinned character never re-enters the LLM.

### Findings
| id | sev | finding | failure scenario | fix shape |
|----|-----|---------|------------------|-----------|
| ST-F1 | high | ✅ **DONE 2026-09-09** — `visualIdentitySchema` now carries a lexical adult floor on `age_look` (words + bare numbers < 18) and `form` (`detectMinorMarker`, `visual-identity.ts`); it bites wherever a RECORD parses — the studio merge (`turns.ts`, patch dropped + reply replaced by `TRAIT_CHANGE_REJECTED_REPLY`, so ST-F9's dishonest reply is closed for this case) and the creator blueprint (`creator-schema.ts`, so C-L1's `age_look`/`form` half is covered too). The `studio_turn` OUTPUT contract (`visualIdentityPatchSchema`) stays lenient on purpose: a floor there fails the whole paid turn. Unit: `visual-identity.test.ts`; booted: `studio-tests.ts` §4b (prompt keeps pinned age, override untouched, reply replaced). Was: any ≤40-char phrase accepted and persisted into slot 3 of every later prompt. | "Make her look fifteen" → `age_look = "fifteen"` sticks for the session on a stock install, `explicit=true` stamped. Policy lives in a prompt, contrary to `tasks.ts:2066-2072`. | Code-side floor on `age_look`/`form` in the merge (reject patch, keep reply honest), shared `refine` with the creator blueprint. |
| ST-F2 | high | Images fire only from `sendTurn` after FINAL (`use-studio-thread.ts:375-377`); server persists `ready` with `image_ids=[]`, `failures=[]`. No poll (`:114-123`), no Retry chip (`studio-thread.tsx:316` requires `failed`). LLM turn charged (`cogsClass:"user"`). | Navigate/reload mid-stream → "Making it now." and no tiles, forever. | Retry chip for `ready && missing>0 && pending===0`; resume `runTurnImages` on mount. |
| ST-F3 | medium | Mid-loop 402 delivers short silently: client (`use-studio-thread.ts:270-276`) and runner (`queue.ts:247-248`). Queued turns freeze `imagesRequested` UNCLAMPED (`turns.ts:487-497`); runner checks affordability for ONE image (`queue.ts:144-147`). | $2 top-up on ultra ×4 → 1–2 tiles, no message, no chip. | Record the 402 as a failure entry; clamp at enqueue or at run. |
| ST-F4 | medium | `kickQueuedStudioTurns` sets `next_attempt_at = now` for every queued turn (`queue.ts:50-55`), including one just leased (`:63-75`); lease is only a timestamp. Per-process `running` flag only. | ≥2 replicas: webhook during `deriveAssistant` → second lease → double LLM charge + up to 2×N renders. Latent on today's single host. | `leased_until`/`lease_token` column, or kick only `attempts = 0`. |
| ST-F5 | medium | Queue runner renders NON-durable (`queue.ts:237`, `turns.ts:697`); past 90 s → `generation_failed` + refund + retry ×`IMAGE_RETRIES`, each a NEW job. | Slow provider → up to 3 Runpod jobs per slot, zero delivered. The interactive path went durable for exactly this. | `{ durable: true }` on the queue path. |
| ST-F6 | medium | `history` = 12 turns × (≤4000 + reply + ≤4300) ≈ 100 k worst case (`turns.ts:406-427`); `history: max(50_000)` fails at `task-executor.ts:291-296` BEFORE the R18 clamp → `assistant_failed`. | Long pastes brick the session ("retry" forever, no charge). | Clamp per line in `formatHistory`, or lift the cap and let R18 clamp. |
| ST-F7 | medium (design) | A raw `POST /api/images` prompt is stored, then fed to `studio_turn` as `reference` (`turns.ts:232`, `tasks.ts:1146` "write the CHANGED version"). Gated by the assistant + the same screen, so no weaker than flow 6 — but "the model never sees a raw prompt" is not literally true for referenced images. | None today; recorded so nobody relies on it. | — |
| ST-F8 | low | `setSessionVisualOverride` RMW outside the session lock (`turns.ts:213,326`; `sessions.ts:111-115`). | Queue runner + live send on one session drop an override. Rare (client `sending` gate). | Inside `withChatTx`. |
| ST-F9 | low | A `traitChange` that fails the schema is silently dropped (`turns.ts:324-330`) but `parsed.reply` ("done — she has X now") is persisted. | Reply claims a change that did not apply. | Strip/annotate the reply on rejection. |
| ST-F10 | low | Reaper (`queue.ts:259-267`) ignores the lease. | Turn leased at 24h00m gets `payment_timeout` while the runner is mid-derive; runner overwrites, `job_canceled` already emitted. | `AND next_attempt_at <= now`. |
| ST-F11 | low | Default reference requires same checkpoint (`turns.ts:384-390`); explicit `referenceImageRef` has no such check (`:462-474`). | User pays for an img2img the code says carries no identity. | Apply the rule both ways or warn. |
| ST-F12 | low | A content decline is a successful task run (`turns.ts:302-316`), settled; copy never says the LLM fee was charged. | Money model differs from what the user infers. Product call. | Copy. |
| ST-F13 | nit | Per-iteration abort listeners with `{once:true}` never removed on the normal path (`use-studio-thread.ts:40-43,253-262`). Bounded by the request. | | |
| ST-F14 | nit | `studio-room.tsx` (396 lines, 11 state pieces, 3 SWR keys) and `use-studio-thread.ts` (418) at the god-component line. Watch. | | |

### Coverage gaps (`scripts/studio-tests.ts`, 1689 lines, otherwise thorough)
F1 minor patch; F2 ready turn with zero images (vitest on `StudioThread`); F3
402 mid-loop both paths; F4 kick-while-leased; F5 queue under a pending-shaped
provider; F6 history > 50k; F9 rejected traitChange vs reply; F10 reaper vs
lease; retry chip vs in-flight over-count.

---

## 6. Flows 4 / 4b / 5 / 9 — Creator first portrait, retry, batch, build loop

### Done correctly
- **One flat price, first portrait included, exactly once.** `platformPaid`
  skips reserve + rate bucket (`generate.ts:256,291`); COGS added to
  `money.costMicro` (`creator-build.ts:2185`) and rides the ONE settle; settle
  anchors on the first landed section so a crashed pass is reconciled;
  `settleOrRelease` counts only TEXT sections (face-with-no-words refunds).
  Test `creator-build-tests.ts:561-575`.
- **Batch money: user-paid per image, refund by construction**; never touches
  the avatar; one live batch per member is a partial unique index
  (`creator.ts:407-409`). Test `:1358-1401`.
- **Lease discipline**: advisory lock + `SKIP LOCKED` + per-user cap in one
  statement (`:1405-1447`); batches `SKIP LOCKED`; route kicks + loop double-
  fire safely.
- **Isolation**: every route through `resolveCastMember` (inner-joined on both
  short ids); every store fn filters `userId`; cross-user tests `:1405-1421`.
- **Ready gate = full card** (`:1946-1951`), guarded `UPDATE … WHERE
  status='draft'`; handed-off portrait keeps `running` so ready waits.
- **Durable handoff is the right shape**: same delivery tail, every non-
  delivery exit calls `failBuildPortrait`, tested delivered + failed.
- **Subject anchoring deterministic and format-aware** (`visual-identity.ts:
  151-156`, booru count tags withheld from prose); seed + model frozen once;
  batch candidates get fresh seeds deliberately.
- Screen fail-closed on the minor axis; refused portrait never applied.
  Batch price `null`, never 0, when unpriceable. Rule 12 + ONE detail polled;
  retry always `mutateDetail()`s. One wire schema (`creatorBuildDetailWireSchema`).
  `numEnv`, api-urls, no `!`/`any`/`eslint-disable`. Rate brake on free taps in
  the data layer (tested).

### Findings
| id | sev | finding | failure scenario | fix shape |
|----|-----|---------|------------------|-----------|
| C-H1 | high | ✅ **DONE 2026-09-09** — ONE `applyPortraitAvatar()` (`creator-build.ts`) used by the in-pass AND late-attach paths: never throws, retries a `CharacterEditConflict` once on a fresh read, reports and lands the section `done` on a second miss (the render exists). The sweeper now runs the origin attach BEFORE `finish("delivered")` (theme T2). C-L5 (in-pass CAS throw → `interrupted`) is closed by the same helper. Unit: `creator-build-avatar.test.ts`. Was: `finish` first, then an uncaught throw out of the attach. | User rerolls `voice` while the sweeper delivers → member `running` forever: sheet polls every 3 s, ✎/↻ hidden, never `ready`. | Catch in attach, land `done` regardless (render exists) or retry the CAS once; finish the task AFTER attach (theme T2). |
| C-H2 | high | ✅ **DONE 2026-09-09** — `kickPortrait` fires only for `pending`/absent or `failed: interrupted`; a portrait with a verdict re-fires only from its own retry (which resets it to `pending`). The per-member platform-render counter was NOT added (the free-tap brake `buildTapAllowed` bounds it). Booted: `creator-build-tests.ts` §4c-bis.4 (a `story` retry lands with the portrait still `failed` and no new `generated_image` row). Was: skipped only `done|running`. | Portrait `screen_refused` (deterministic: same frozen seed + prompt); user retries `story` ×3 → three more platform renders + screens. Bounded only by 150/day. | Portrait re-fires only from its own retry; count platform renders per member. |
| C-H3 | high | ✅ **DONE 2026-09-09** — `remintPortraitSeed()` nulls `portrait_seed` on `screen_refused` from both the in-pass and the sweeper (`failBuildPortrait`) paths; the model stays frozen. Booted: same block (seed dropped on refusal, own retry mints a fresh seed and lands; suite flips `CHAR_IMAGE_SCREEN=1` for the block since this file otherwise runs screen-off). Was: frozen seed reused → identical refusal per tap. | Guaranteed identical refusal, one platform render + screen per tap, 6/min, 150/day. | Re-mint the seed on `screen_refused`, or route to the Studio. |
| C-M1 | medium | ✅ **DONE 2026-09-09** — the handoff marker IS the task row: `runBuild` seeds `handedOff` from `hasLiveRenderTask(userId, "creator_build", memberId)` (render-tasks.ts, userId-scoped) before the stale-`running` reset, which now skips handed-off sections. Booted: `creator-build-tests.ts` §4c-bis.1b (portrait aged past `RUNNING_STALE_MS`, `story` retried → portrait still `running`, no second `image_render_task`, then the sweep lands it). Was: `handedOff` is an in-memory Set (`:1512,2175`); after `RUNNING_STALE_MS` (5 min) a re-lease resets `running` → `pending` (`:1591-1595`) and fires a SECOND platform render while the task lives 25 min. `image_render_task` is never consulted by the build. | Cold-start handoff at t=0; retry `lore` at t=6 min → second render, orphan image in the gallery, platform paid twice. | Persist the handoff marker (task id on the section) and skip when a live task owns it. |
| C-M2 | medium | `creator-cast.tsx:250` binds `onChangePortrait={() => router.push(sheetHref)}`; `build-ready.tsx:211-217` uses that prop for the FAILED-state retry button. Sheet page is correct (`creator-build-panel.tsx:274`). Memory `creator-flow-flaws-2026-09` "retry navigates" is still live. | On `/ideas/<ref>/cast`, "↻ try again" navigates instead of retrying. | One prop: `sheet.retrySection("portrait")`. |
| C-M3 | medium | `use-build-sheet.ts:227-229` destructures only `data`; `images: imageList?.images ?? []` (`:534`); rail treats `[]` as pre-render (`build-portrait-rail.tsx:93`). Rule 7/13. | 500 on `GET …/portraits` reads as "rendering — included"; nothing to tap. | Surface `error`. |
| C-M4 | medium | `chooseAvatar` drops every 409 silently (`use-build-sheet.ts:453-458`), incl. the real card-conflict. House rule (slice 5): never swallow a 409. | Ring doesn't move, nothing said. | Show the conflict. |
| C-M5 | medium | `avatar/route.ts:36` → `findUserImage(userId, ref)` with no subject check; `setMemberReferenceImage` then points the canonical reference at a foreign-subject image. `resolveCanonicalReference` (`studio/turns.ts:165-167`) fails the lineage match → every studio turn silently drops default img2img. Same-user only. | Persona image becomes this member's avatar + reference; studio loses img2img with no message. | Require `subject.characterLineageId === member lineage` on the route. |
| C-M6 | medium | `runPortraitBatch` (`:2794-2803`): `imageIds.length > 0 ? "done" : "failed"`; wire carries `requested`/`delivered` but no surface reads `delivered < requested` on `done`; `failure` never reaches the wire. | Paid for 2, got 1, button re-arms as if nothing happened. | Show the short count; put `failure` on the wire. |
| C-M7 | medium | Late-delivered portrait's COGS never enters the build's ledger debit (documented `:2978-2981`). | Margin analytics for `creator_build` low by one render for every cold-start build — exactly the case the handoff exists for. | `settleLatePortrait` appends COGS to the debit's `baseCostMicro`. |
| C-M8 | medium | `updateBuildLook` is a plain UPDATE (`look/route.ts:8-13`), reaches an in-flight batch; legacy pre-visual `look` is free text ≤300 chars straight into `portraitPrompt` (`:2262`). Screen is the only gate. | Low blast radius (new members are pinned); live and untested. | Lexical guard or retire the path. |
| C-L1 | low | `age_look`/`form`/`name` bounded by length only; "ALWAYS an adult" is template-only (`tasks.ts:1745,1760`); `identity.age` is free text (`character-card.ts:68-71`); built cards never `moderateCardText`-screened before publish. Anchor is real (`subjectTag` unremovable). | A steered blueprint spends a render before the screen refuses. | Reuse `NON_BASELINE_BODY_MARKERS` (`:73-81`) as a lexical guard on `age_look`/`form`. Same fix as ST-F1. |
| C-L2 | low | `portraitGate` + `acquireImageSlot` are per-process (`:239-241`). | Two replicas double the burst. | |
| C-L3 | low | `withPortraitSlot` 500 ms busy-poll, no ceiling (`:244-255`); 8 builds × gate 2 → last portrait may wait 3×150 s inside a 15-min lease. | Fits today; nothing says so. | Cap with a timeout. |
| C-L4 | low | Retry on a `refunded` build re-reserves the FULL flat price for a portrait-only retry (`:1601-1608,2344-2350`), then refunds again. | "Add credit to finish this build" for a free portrait. | Skip the hold when only the portrait is pending. |
| C-L5 | low | ✅ **DONE 2026-09-09** (with C-H1 — same `applyPortraitAvatar` helper). Was: in-pass `applyImageAsAvatar` CAS conflict threw out of `serialized()`; `finally` sweep demoted to `interrupted` although the render landed. | "Portrait didn't render", retry buys a second platform render; first sits unchosen in the rail. | Handle `CharacterEditConflict` in the portrait runner. |
| C-L6 | low | `attachDeliveredBuildPortrait`/`failBuildPortrait` early-return only on `done`; safe by ordering luck under C-M1's double render, not by a version check. *(C-M1 is closed, so the double render no longer happens; the early-return is still not a version check.)* | | |
| C-L7 | low | `busy`/`rate_limited` reschedule takes no hold (correct) but increments `attempts` (`:2683`); three busies → `stalled` → `failed` with nothing rendered, no retry-after hint. | | |
| C-N | nit | `creator-build.ts` 3 029 lines; `runBuild` 509 lines with eight closures — the reason C-H1 could not reuse the in-pass guarantees. `runDuePortraitBatches` leases one per tick. Dead `quiesce` comment (`:1573-1577`). `llm-tasks-and-flows.md:430` still says "painterly lighting". | | |

### Coverage gaps
~~Late-attach throw (H1); text retry re-firing a failed portrait (H2);
`screen_refused` portrait + retry (H3); stale-handoff double render (M1)~~ —
all four asserted since 2026-09-09 (`creator-build-avatar.test.ts`,
`creator-build-tests.ts` §4c-bis). Still open: partial batch (M6); busy reschedule + stalled counter (L7); `expireStalePortraitBatches`;
foreign-subject image on the avatar route (M5); pre-visual look PATCH (M8);
crash-resume double portrait.

---

## 7. Suggested order of work

**Status 2026-09-09 (third pass):** steps 1–3 are complete — S2, S1+S4, S5,
S6, S8, S3, C-H1 (+C-L5), C-H2+C-H3, C-M1, CH-M2, ST-F1. Still open: CH-A1
(needs a `prompt:ab`/image-eval run on the real model before merge) and
everything from step 4b on.

1. **Seam, one PR:** ~~S2 (pending ≠ failure), S1 + S4 (split poll cadence
   from lease), S5 (`minor` ⇒ refuse), S6 (R2 blank = error), S8
   (`releaseReserve` matches expired)~~ ✅.
2. **Terminal-status ordering, one PR (theme T2):** ~~S3 + C-H1~~ ✅ — the
   record step writes the task's `image_id` atomically with the row (the
   dedupe key), the origin attach runs before `finish` and is idempotent, and
   the creator attach never throws.
3. **Platform-render budget, one PR (theme T5):** ~~C-H2 + C-H3 + C-M1 (the
   task row is the handoff marker) + CH-M2 (refusal strikes)~~ ✅.
4. **Adult floor in code (theme T3):** ~~ST-F1~~ ✅ + C-L1 (the `age_look`/`form`
   half is covered by the shared schema floor; `identity.age` free text is
   not) — and
   CH-A1, the server-side anchor on the chat/avatar origin, so the opening
   tokens are unremovable on every user-facing flow. CH-A1 changes what the
   model receives: `prompt:ab` before merge.
4b. **Identity parity across doors (theme T7):** CH-A2 — pinned visual +
   canonical reference on the chat path. Product-visible; ship right after 4.
5. **Silent short delivery (theme T4):** ST-F2 + ST-F3 + C-M6 + CH-L1.
6. **Rule 13 loaders:** AV-M1, C-M3, CH-L5.
7. **Replica-safety before a second host:** ST-F4, ST-F5, ~~S4~~ ✅, C-L2.
8. Everything low/nit as drive-by.
