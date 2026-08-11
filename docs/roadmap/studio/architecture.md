# Chat-driven image Studio — program architecture

The Studio (`/studio`) replaces form-driven image generation with a
conversation: the user picks a character and chats with an assistant that
writes generation prompts behind the scenes; each user turn produces N images
that land in the thread AND the per-character library. Golden goal: chatting →
generating with zero settings friction.

Slice 1 shipped 2026-08-10. The classic form studio
(`/characters/[id]/images`) and the compact avatar modal are untouched and
coexist.

## Program slices

Ready-to-paste `/feature` prompts for slices 2–5 (each self-contained for a
fresh session): [`feature-prompts.md`](feature-prompts.md).

1. **Slice 1 (SHIPPED)** — `/studio` core: nav/shell (4th shell mount, rail
   variant), per-character sessions, the `studio_turn` assistant task,
   chat-driven generation, canvas/filmstrip/library, the ⚙ settings pill
   (quality tier + images-per-turn, server-persisted), in-thread
   error/moderation states with chips (two-strike rule), low-balance amber +
   one-time aside, the zero-balance queue + in-studio top-up sheet (hosted
   Checkout redirect), studio home + first-run states, mobile one-column.
2. **In-page payments (SHIPPED 2026-08-11)** — `@stripe/stripe-js` +
   `@stripe/react-stripe-js`, the `POST /api/billing/topup/intent` route
   (PaymentIntent create + one-tap saved-card confirm), the card Payment
   Element in the sheet, `GET /api/billing/payment-methods` (brand/last4/exp
   only), `payment_intent.succeeded`/`.payment_failed` webhook cases. Rails
   stay Stripe + NOWPayments only (NO Apple/Google Pay — no wallet merchant
   setup exists; wallets pinned `never` on the Element); crypto remains the
   hosted invoice redirect, linked from the sheet. Key mechanics:
   - **The payment_topup row keyed by the PI id is BOTH the hourly
     card-testing-cap counter AND the webhook's "is this PI ours?" gate** — a
     hosted-Checkout payment also emits `payment_intent.succeeded`, but its
     row is keyed by the SESSION id, so the PI credit path ignores it (the
     ledger's (source, ref_id) dedupe canNOT catch that pair: two event ids).
   - The cooldown + hourly cap live in ONE gate (`topupCreateGate`,
     payment-watch.ts) shared by topup/create and topup/intent.
   - `setup_future_usage: "off_session"` saves the entered card;
     `saved_payment_method_options` on hosted Checkout accumulates the same
     list. One-tap = server-side confirm with the pm id (Stripe enforces the
     pm belongs to the session user's customer → foreign/unknown pm 402s).
   - No publishable key baked in (`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`,
     BUILD-TIME) → the sheet falls back to the hosted-Checkout redirect.
   - The webhook endpoint must subscribe to `payment_intent.succeeded` +
     `payment_intent.payment_failed` (deployment.md §payments hardening).
   - Wallet credited ONLY by the webhook: the sheet shows a confirming state
     and polls the shared balance SWR key until the credit lands.
   - Live-fire: `npm run test:studio:livefire` now also drives the PI rail
     (intent route → real test-mode confirm → real signed delivery → credit).
3. **Referencing (↪ Ref)** — Novita img2img + catalog/params extension + the
   single-ref chip flow (studio-internal images only — never uploads).
4. **Community characters** — `allowImageGeneration` opt-in flag on published
   characters + the picker's community section/browse modal; picking one
   SILENTLY CLONES into the user's library (the Discover pattern) so
   generation stays ownership-rooted — no DB CHECK changes.
5. **Polish** — free-first-generation promo (promo engine), LLM lore-hook
   opener (slice 1 ships a deterministic client-composed opener), session
   best-image curation.

## Data model (`src/db/schema/studio.ts`, migration 0044)

- `studio_session` — per-character conversation: `short_id` (humane URL ref),
  `title` + `title_locked` (auto-title = first user message; a manual rename
  locks it forever), `low_balance_warned_at` (the one-time aside gate).
- `studio_turn` — one user message + everything derived from it:
  `status ∈ queued|ready|declined|failed` (DB CHECK), `assistant` JSONB
  (reply/chips/decline/lowBalanceAside), **`image_prompt` + `model_id` +
  `orientation` (SERVER-ONLY — never serialized to a client)**, `image_ids`
  JSONB with **deliberately no FK** to `generated_image`, `failures` JSONB,
  and the queue fields (`attempts`, `next_attempt_at` + a partial lease index
  on `status='queued'`).
- `studio_active` — per-character resume pointer (chat_active's twin).

### Invariants

- **The prompt never reaches the client.** The assistant's derived prompt,
  the resolved model and the orientation live on the turn row; the per-image
  endpoint (`POST /api/studio/turns/[id]/images`) takes an EMPTY body and
  reads them server-side. The wire schemas in
  `src/lib/studio/studio-schema.ts` structurally omit them; `test:studio`
  asserts the raw JSON.
- **Images outlive sessions.** Deleting a session cascades turns only; the
  library keeps every image (no FK from turns to images, by design). Deleting
  the CHARACTER cascades both sessions and images — the subject is gone.
- **The turn row IS the zero-balance queue.** No job table: a broke send
  persists `status='queued'`; the payment webhooks call
  `kickQueuedStudioTurns(userId)` (never throws, idempotent), the runner
  (`startStudioQueueLoop`, `FOR UPDATE SKIP LOCKED`, no fleet lock needed)
  re-checks the balance and runs the same pipeline as the HTTP route; a
  periodic balance re-check makes ANY credit rail fire it within ~2 min even
  without a kick; >24h queued → `failed`/`payment_timeout` (the reaper rides
  the same loop).
- **Failures never charge** — inherited by construction: every image goes
  through `generateImage()` (reserve → generate → screen → settle/release)
  unchanged.
- **All assistant-task inputs are server-assembled** (history, character
  sheet, strike count, style roster) — the task is `internal: true`, so the
  public `/api/tasks/generate` rejects it and nothing is client-forgeable.
  The two-strike rule derives from persisted declined turns.
- **No balance figure anywhere in the studio.** Money speaks through the ⚙
  pill's amber tint, ONE dashed aside per session (server-stamped, fixed
  copy), and the send button's ✦ Top up morph — the composer never locks.

## Quality tiers

`imageModelSchema` gained `tier: "standard" | "ultra"` (default `ultra`, so
only fast-draft models — currently `quick` — opt into `standard` in the YAML).
The user picks a TIER in settings (`studioQuality`/`studioImagesPerTurn` in
`AppSettingsSchema`, read server-side per turn); the assistant emits a style
hint from the tier's roster; `pickStudioModel` (src/lib/studio/models.ts)
resolves both to one model. `tierPriceMicro` = the tier's max price — the
affordability gate can never pass a price the resolved model exceeds.
`PublicImageModel` now carries `tier` (not routing-sensitive); checkpoint /
provider / params still never serialize.

Orientation ("make it landscape") is the assistant's to choose:
`generateImage` accepts `orientation` and swaps/averages the model's
configured dims (832×1216 → 1216×832 / 1024²).

## Code map

- Domain: `src/lib/studio/` — `studio-schema.ts` (pure wire shapes),
  `sessions.ts` (CRUD under `withChatTx` advisory locks), `turns.ts`
  (`createStudioTurn` / `deriveAssistant` / `generateStudioTurnImage`),
  `queue.ts` (kick / lease / run / reap), `models.ts` (tier resolution).
- Task: `studio_turn` in `src/lib/prompts/tasks.ts` (+
  `studioTurnResultSchema`); prompt text tunable in `/admin/prompts`.
- Routes: `src/app/api/studio/**` (all `withUser`; foreign ≡ absent, 404).
- Pages: `src/app/studio/**` — `layout.tsx` is the FOURTH shell mount
  (AppNav `variant="rail"`, gates in the layout); `load-studio.ts` is the RSC
  assembler; `/studio` redirects returning users to their last session.
- Client: `src/components/studio/` — `studio-room.tsx` (the one client
  boundary), `use-studio-thread.ts` (send/poll/per-turn image loop with
  silent ×2 retry + 429 wait), canvas/thread/composer/pills/sheets.
- Loop registration: `startStudioQueueLoop()` in `src/instrumentation-node.ts`
  (`CHAR_STUDIO_QUEUE_INTERVAL_MS`, default 5000, 0=off).
- Stripe: `createTopupCheckout` gained a sanitized `returnPath` (the sheet
  returns the browser to the studio; `safeNextPath` at the route boundary);
  Stripe min top-up lowered $10 → **$2** for the dollar packs
  (`payment-providers.ts`, drift-guarded in `payment-providers.test.ts`).

## Deploy notes (slice 1)

⚠ **Before the first deploy to any environment: add `tier: standard` to the
`quick` model in that environment's ENCRYPTED image catalog**
(`npm run catalog:edit -- data/image-models.<env>.enc.yaml`, then the deploy's
catalog sync / a `--force` reseed). The schema defaults every model to
`ultra`, so an untouched catalog leaves the STANDARD tier EMPTY — and since
`studioQuality` defaults to `standard`, every studio turn would 503
`tier_unavailable` until the catalog carries the field. Local dev is already
reseeded; staging/prod enc files are not (2026-08-10).

Everything else deploys clean: migration 0044 applies at boot, `studio_turn`
seeds absent-only at boot, and every new env knob
(`CHAR_STUDIO_QUEUE_INTERVAL_MS`, `CHAR_IMAGE_FAILURE_ALERT_THRESHOLD`,
`CHAR_IMAGE_MAX_CONCURRENT`) has a compose default.

## Tests

`npm run test:studio` (scripts/studio-tests.ts, wired into
`scripts/ci-http-suites.mjs`): cross-user isolation on every route, the
prompt-never-serialized seam, turn + per-image flow + 409 over-count,
decline/strike derivation, the full zero-balance → webhook-credit → runner →
delivered path with replay idempotency, thread-only delete, the reaper, the
settings round-trip, and never-charge on provider failure. DOM: colocated
vitest under `src/components/studio/` (composer morph, two-strike chip swap,
queued ghosts, top-up sheet math, picker sections).

## Known gaps / watchpoints

- **Live-fire (closed 2026-08-10):** `npm run test:studio:livefire`
  (scripts/studio-livefire.mjs) proves the whole money chain with REAL Stripe
  test-mode delivery — queued turn → `stripe trigger` fixture →
  listen-forwarded signed webhook → credit + kick → the real background
  runner delivers. Not in CI (external dep); run before billing/studio prod
  deploys, like `test:billing:livefire`.
- **Real-model validation (closed 2026-08-10):** `npm run probe:studio-turn`
  runs the real pinned model over five scenarios (plain / variation+history /
  small talk / real-person decline / two-strike). First pass: 13✓ 1⚠ — valid
  JSON every time, good prompts, correct declines; the model drifted to 3
  chips at strike 2, so `deriveAssistant` now CLAMPS decline chips to 2 at
  strike ≥ 2 (covered in test:studio). The template still tunes in
  `/admin/prompts`; re-run the probe after edits. Spends a few cents.
- **Real end-to-end pass (closed 2026-08-10):** `npm run probe:studio-e2e`
  runs ONE genuine turn — real assistant → real Novita render → real
  image_screen on the real bytes → settle — asking for LANDSCAPE, so the
  orientation dim-swap is proven against the live API (recorded 1216×832).
  First pass 7/7, $0.0054 total, PNG left at /tmp/studio-e2e-probe.png.
  Slice 3 (img2img) should extend this probe. Spends a few cents.
- **Failure-spike alert (closed 2026-08-10):**
  `src/lib/images/failure-watch.ts` — ≥ `CHAR_IMAGE_FAILURE_ALERT_THRESHOLD`
  (default 5) `image_generation_failed` events per 15 min alerts GlitchTip
  once an hour, riding the reconcile loop. Users are auto-refunded on
  failures, so only this notices a screen outage burning provider COGS.
- **Concurrency hardening (closed 2026-08-10):** the global generation
  semaphore, streamed `/img/[hash]`, and `maxDuration` shipped —
  `image-pipeline-concurrency-and-memory.md` §3.1–§3.3 (only §3.4, the job
  table, remains future). Load-shaped proof: `npm run test:image-concurrency`.
