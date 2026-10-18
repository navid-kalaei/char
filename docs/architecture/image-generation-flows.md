# Image-generation flows — the complete inventory

Every flow that ends in an image model rendering pixels, in one place. Use it
to answer "what could have fired this render?" and to find the seam a change
must go through. Per-flow product truth lives in `features/image-studio.md`,
`architecture/studio.md`, and the creator docs; this file is the map, not the
territory.

Snapshot 2026-09-08.

---

## 0. The seam (read first)

```
caller ──► generateImage()  src/lib/images/generate.ts
               │   kill switch → subject ownership → catalog → rate limit
               │   → reserve → renderImage() → store → image_screen → row → settle
               ▼
           renderImage()    src/lib/images/render.ts
               ├─ providers/runpod.ts   ComfyUI graph (comfy-workflow.ts) — live
               ├─ providers/novita.ts   /v3/async/txt2img|img2img — dormant
               └─ fake render           CHAR_FAKE_IMAGE
```

- **`generateImage()` is the ONE money/moderation/ownership boundary.** Its
  only callers: `src/app/api/images/route.ts`, `src/lib/studio/turns.ts`,
  `src/lib/characters/creator-build.ts` (first portrait + portrait batch).
- **`renderImage()` has exactly two callers:** `generateImage()` and the admin
  playground's `renderTestImage()` (`src/lib/prompts/flow-playground.ts`). A
  third caller is a bug unless it is another metered boundary.
- **A Runpod render may return `202 pending`.** The durable tail is
  `image_render_task` + `sweepImageRenderTasks()` (`src/lib/images/render-tasks.ts`);
  delivery for every origin converges on `deliverRenderedImage()`
  (`src/lib/images/deliver.ts`), which routes by the row's `origin`:
  `images` | `studio_turn` | `creator_build`.

---

## 1. User-facing flows

| # | Flow | Entry point | Trigger | Produces | Pays |
|---|------|-------------|---------|----------|------|
| 1 | **Chat image mode** | `src/app/chats/[id]/chat-image-mode.tsx` → `useImageGeneration` → `POST /api/images` | ✨ in the composer flips the send bar; Generate fires N requests (`ImageCountStepper`) | N inline images on a result card in the thread + the character library. Origin `images`; wand task `image_prompt_from_scene` | user |
| 2 | **Avatar generation modal** | `src/components/images/avatar-generation-modal.tsx` → `image-studio.tsx` → `POST /api/images` | Open from the character creator, the character publish flow, the public profile avatar, or the persona publish flow (`PersonaAvatarModal`) | ONE image; applying it as avatar is a byte COPY via `POST /api/images/[id]/avatar` (no render). Wand tasks `image_prompt_from_character` / `_persona` | user |
| 2b | **One-click card portrait** | `POST /api/characters/[ref]/portrait` → `lib/images/card-portrait.ts` → `runTask("image_prompt_from_character")` → `generateImage` → `applyImageAsAvatar` | The "Create a portrait" button in the avatar modal's `create` variant (the publish flows' §10.2 gate — chat door and library flow) | ONE image on the roster's DEFAULT model (first enabled row), prompt written server-side from the card (the same metered wand task; outcome recorded `accepted`), identity anchor prepended, screened, and applied as the portrait in the same call. No body, no client-side prompt. Not durable: a timeout refunds and reports | user (wand + image) |
| 3 | **Studio turn** | `/studio/[characterRef]/[sessionRef]` → `use-studio-thread.ts` → `POST /api/studio/sessions/[ref]/turns` then `POST /api/studio/turns/[ref]/images` ×N | Every user message in the Studio | The `studio_turn` LLM task derives a hidden `imagePrompt`, style→model, orientation; then N parallel renders attached to the turn + the library. Origin `studio_turn` | user |
| 3b | **Studio ↪ Reference (img2img)** | same as 3, turn POST carries `referenceImageRef` | Explicit: the reference chip in `studio-composer.tsx`. Implicit: `turns.ts` auto-seeds from the character's canonical avatar when the assistant sets `useReference` (same checkpoint, portrait shot, no session override) | Same as 3, dims follow the reference, `IMG2IMG_STRENGTH = 0.65` (`render.ts`) | user |
| 3c | **Studio trait change** | `turns.ts` → `setSessionVisualOverride` (`sessions.ts`) | The assistant's `traitChange` patch | **No render of its own.** A session-level `VisualIdentity` override that changes every later turn's composed prompt (`visual-identity.ts`) and disables the canonical img2img default | — |
| 3d | **Studio Retry chip** | `retryTurnImages` (`use-studio-thread.ts`) → `POST …/images` | A ready turn came back short | New paid renders for the missing slots. (Silent in-request retries also live in `generateOne` and `useImageGeneration`.) | user |
| 4 | **Creator first portrait** | `runFirstPortrait` (`src/lib/characters/creator-build.ts`) from the build pass | A cast member's build reaches the point where the blueprint's visual identity exists | ONE portrait from a deterministic prompt (`memberPortraitPrompt`, not an LLM task), auto-applied as avatar; seed + model frozen on `creator_cast_member`. Origin `creator_build` | **platform** (inside the flat build price) |
| 4b | **Creator portrait retry** | `POST /api/ideas/[ideaRef]/cast/[memberRef]/sections/portrait/retry` → `retryBuildSection` | Failed portrait section | Re-runs flow 4 | platform (free to the user) |
| 5 | **Creator portrait batch ("↻ 2 more")** | `POST /api/ideas/[ideaRef]/cast/[memberRef]/portrait` → `enqueuePortraitBatch` → `runPortraitBatch` | User taps for more candidates | `PORTRAIT_BATCH_SIZE` candidates rendered in parallel into the member's candidate rail. NEVER auto-applied (avatar only via `POST …/avatar`). Reschedules on `rate_limited`/`busy`. `PATCH …/look` edits the next batch's prompt (409 when a visual identity is pinned) | user, per image |
| 6 | **Raw collection POST** | `POST /api/images` (modelId + subject ref + prompt + negative + seed) | The bare contract flows 1 and 2 use; also the HTTP test suites | One image. `202 + taskId` on durable pending, polled at `GET /api/images/tasks/[ref]` | user |

**Doors that converge, not separate flows:** the filmstrip ✨ tile, the
"Visualize this moment" pill, the chat gallery's Generate tile and its lightbox
"Regenerate here" / "Make an image" pill → flow 1 (inside the room generation
happens in place — `visualize` / `regenerate` on `useChatImageMode`). The four
modal mounts → flow 2. The chat gallery's "Open in Studio ↗" links, the editor
library strip and `/images/[ref]` "Open in Studio" deep-link to
`/studio?prompt=…` (the prompt of an image the user already made); `/start?to=images`, Discover, the sidebar and
the creator's portrait rail + Ready card open the Studio EMPTY — it is a
conversation, and the look reaches the model server-side on every turn → flow 3.

---

## 2. Background / scheduled

All three loops start in `src/instrumentation-node.ts`.

| # | Loop | What it does |
|---|------|--------------|
| 7 | **Durable render-task sweeper** — `startImageTaskLoop` (5 s) → `sweepImageRenderTasks` | Leases open `image_render_task` rows, polls Runpod, delivers via `deliverRenderedImage` or releases the hold. Routes by origin: `images` (client polls) · `studio_turn` → `attachDeliveredStudioImage` · `creator_build` → `attachDeliveredBuildPortrait` / `failBuildPortrait` (+ failure notification). **Finishes renders; never starts one.** Idempotent: `image_id` is written in the same transaction as the `generated_image` row (`insertGeneratedImage`), so a row re-leased with `image_id` set — lost close, crash mid-attach, second replica — is only finished (origin attach + terminal status), never re-polled and re-delivered (audit S3). |
| 8 | **Zero-balance studio queue** — `startStudioQueueLoop` → `leaseDueStudioTurn` / `runQueuedStudioTurn` (`src/lib/studio/queue.ts`) | Studio turns queued for lack of funds. Re-checks balance, runs `deriveAssistant`, then a SEQUENTIAL render loop (non-durable, ×2 silent retries) — real renders fired minutes or hours after the user left. Kicked early by `kickQueuedStudioTurns` from the Stripe / NOWPayments webhooks; `expireStaleStudioTurns` fails 24 h-old ones as `payment_timeout`. |
| 9 | **Creator build loop** — `startCreatorBuildLoop` → `runDueCreatorBuilds` + `runDuePortraitBatches` (+ `expireStalePortraitBatches`) | The restart/durability half of flows 4 and 5. Routes kick their own runs; this loop picks up what a restart dropped. |

---

## 3. Admin

| # | Flow | Notes |
|---|------|-------|
| 10 | **Flow playground image arm** — `/admin/prompts` → `POST /api/admin/prompts/flows` → `startFlowRun` → `runImageArm` → `renderTestImage` | Admin + 2FA; render is a per-run opt-in (`inputs.render`). Chain: `image_prompt_from_character|_persona|_scene` → render → `image_screen`. Calls `renderImage` DIRECTLY — no wallet, no `generated_image` row, no library entry; cost recorded as internal usage. Detached run, polled at `GET /api/admin/prompts/flows/[id]`. |

`GET /api/admin/prompts/images` only lists existing images for the screen
picker; `POST /api/admin/prompts/[task]/test` screens existing bytes. Neither renders.

---

## 4. CLI scripts (real provider spend, outside the app)

| Script | Provider | What it does |
|--------|----------|--------------|
| `scripts/bench-images.ts` — `npm run bench:images` | Runpod pod or throwaway serverless endpoint | Benchmarks ComfyUI graphs (catalog rows via `comfy-roster.ts`) across GPUs; writes images + metrics to `renders/bench/`, re-fetches the real bill |
| `scripts/comfy-render.ts` | Runpod dev pod HTTP | One render per volume checkpoint; PNG + workflow JSON; cold/warm timings |
| `scripts/novita-image.mjs` — `npm run novita:image` | Novita | Single txt2img from a prompt; the primitive the other Novita scripts shell out to |
| `scripts/rp-to-image.mjs` — `npm run rp2img` | Novita | Find message → promptgen → render, three stages |
| `scripts/image-director.mjs` — `npm run director` | Novita + OpenRouter vision | Agentic loop: render N → vision critique → refine → repeat → pick best |
| `scripts/evals/images.ts` — `npm run eval:images` | Novita + vision judge | Eval matrix: every enabled checkpoint × fixtures × fixed seeds; anatomy + identity-consistency scoring against baselines |
| `scripts/image-subject-probe.ts` — `npm run probe:image-subject` | real, via `generateImage` | One real portrait to verify subject/gender anchoring |
| `scripts/studio-e2e-probe.ts` — `npm run probe:studio-e2e` | real Novita | Two real studio turns: landscape txt2img + one img2img from it |

Fake by default (`CHAR_FAKE_IMAGE`): `scripts/image-tests.ts`, `studio-tests.ts`,
`creator-build-tests.ts`, `image-concurrency-tests.ts` drive `generateImage` /
`sweepImageRenderTasks` / batches (`studio-tests.ts` has one live
visual-consistency section). No generation at all: `novita-mock.mjs`,
`novita-preflight.mjs` (`npm run check:novita`), `novita-doctor.sh`.

---

## 5. Looks like generation, is not

- `POST /api/images/[id]/avatar`, `POST …/cast/[memberRef]/avatar`,
  `POST /api/community/profile/avatar`, `POST /api/personas/[id]/avatar` —
  byte copies / picks of an already-generated image (§10.3 crossover).
- `GET /api/avatars/*`, `/api/public-avatars/*`, `/img/[hash]`, `/images/[ref]` — serving.
- Community remix / clone / fork, `POST /api/community/images` — publish or copy existing rows.
- `scripts/avatars-backfill.ts` (persona avatars, disk → Postgres, item #16) — the one avatar storage migration left; character avatars moved Postgres → blob store in 2026-10 (migration `0106` dropped the table).
- `image_screen` / `publish_screen` / `card_screen` — vision-LLM moderation of
  bytes that already exist (`src/lib/images/screen.ts`), platform-paid.
- `/characters/[id]/images` — the retired form studio; 404s.

---

## Adding a flow

A new render path must (a) call `generateImage()`, never `renderImage()`
directly, unless it is admin-only and bytes-without-rows like flow 10; (b) pick
an `origin` and teach `deliverRenderedImage()` where its `202 pending` result
lands; (c) add a row to this file.

---

## Audit

The 2026-09-09 code audit of every flow above, with per-flow findings,
"done correctly" evidence and the test gaps:
`docs/roadmap/engineering/image-flows-audit-2026-09.md`.
