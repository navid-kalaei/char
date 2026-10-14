# AI spend tracking — every surface that burns provider money

> Inventory of every code path that calls a paid AI provider, and whether that
> call is (a) **charged** to a user wallet, (b) **usage-recorded** (visible in
> analytics), and (c) **COGS-recorded** (its real provider cost lands somewhere
> queryable). Compiled 2026-08-05 by tracing call sites (not from docs);
> follow-up to `billing-audit-2026-08-05.md`. Update this table when adding any
> feature that calls a provider.

## The inventory

| # | Surface | Trigger | Paid with | Charged to user? | Usage recorded? | COGS recorded? |
|---|---|---|---|---|---|---|
| 1 | Managed chat turn (`api/chat/route.ts`) | user sends a message | OpenRouter managed key | ✓ reserve/settle, branded price | ✓ `usage_event` kind=`chat` | ✓ ledger meta `baseCostMicro` |
| 2 | BYOK chat turn | user sends a message | **user's own key** | n/a (their money) | ✓ `usage_event` (observability) | n/a |
| 3 | Summariser (`memory/chat-summarisation.ts`) | rides a managed turn | managed key | ✓ idempotent `debit` | ✓ kind=`summary` | ✓ |
| 4 | Entity extraction (`entity-extraction/index.ts`) | rides a managed turn / import backfill | managed key | ✓ idempotent `debit` | ✓ kind=`extraction` | ✓ |
| 5 | Wand tasks — 9 user-facing (`prompts/task-executor.ts`: enhance_description, generate_personality/scenario/dialogue_examples/first_message/alternate_greeting, image_prompt_from_character/persona/scene) | user clicks a wand | managed key | ✓ reserve/settle, branded price | ✓ `usage_event` kind=`task` + `llm_task_run` (Prompts tab) | ✓ ledger meta + usage row |
| 6 | `image_screen` (`images/screen.ts`) | **every** image generation | managed key (char-screen) | ✗ deliberate — platform COGS inside the per-image markup | ✓ `usage_event` kind=`screen` (2026-08-05) | ✓ same row (provider cost / backend-cost fallback) |
| 7 | `publish_screen` (`community/publish-screen.ts`) | every persona/character/chat publish | managed key (char-extract pin) | ✗ deliberate — free feature, platform-paid | ✓ `usage_event` kind=`screen` (2026-08-05) | ✓ same row |
| 8 | Image generation (`images/generate.ts`) | user generates an image | **Runpod** serverless (`credentials.runpod`, per GPU-second) since 2026-09-01; Novita rows dormant | ✓ fixed per-image price (`MARGIN_TARGET` × measured cost) | `generated_image` row + PostHog events (not an LLM → no `usage_event`) | ✓ `baseCostMicro` = catalog `costMicroPerImage` on the debit (2026-08-05) |
| 9 | Avatar generation (creator + AvatarGenerationModal) | user | Novita key | ✓ same `POST /api/images` path as #8 | same as #8 | same as #8 |
| 10 | Admin health probe (`billing/char-health.ts`) | admin opens the health panel | managed key | ✗ platform | ✗ | ✗ (tiny bounded probes — accepted) |
| 11 | Memory embeddings (`memory/embedder.ts`) | every turn / import backfill | **local ONNX (free)** | — | — | — |
| 12 | Model-capability lookups, `check:catalog` | boot/deploy/UI | public metadata endpoints (free) | — | — | — |
| 13 | Connection probe-test (BYOK `/status`) | user tests their connection | user's own key | n/a | ✗ (negligible, allowlisted in spend-guard) | n/a |
| 14 | Card import moderation — `card_screen` (`characters/card-moderation.ts`) | user imports a character card | **managed key (char-screen pin)** — since 2026-08-27 (audit F1); was the user's own connection, which for the managed cohort was a keyless 401 → fail-open ALLOW | ✗ deliberate — platform-paid, like the other two screens | ✓ `usage_event` kind=`screen`, metered=false, task=`card_screen` | ✓ same row |

**Every user-triggered surface that spends real money IS charged** (1, 5, 8, 9)
— no free rides found. The gaps are all **visibility** gaps, plus the two
deliberate platform-paid screens.

## The gaps — ALL CLOSED 2026-08-05

> G1: both screens now record `usage_event` kind=`screen` rows (real + fake
> seams; the fail-closed contract untouched — recording is fire-and-forget).
> G2: image debits stamp `baseCostMicro` from the catalog's `costMicroPerImage`,
> entering margin analytics + the negative-margin anomaly.
> G3: wand tasks record `usage_event` kind=`task` (COGS semantic), and the
> Analytics "Inference cost" total (an unfiltered `sum(cost_usd)`) now covers
> every managed call. `usage_event.kind` gained the two values by migration
> 0042 (single `USAGE_KINDS` list feeds the TS union AND the DB CHECK).
> Original gap descriptions kept below for the record.

### G1 — the screens burn invisibly, and scale with free actions

`image_screen` (#6) runs on **every** image generation; `publish_screen` (#7) on
**every** publish. Both are deliberately platform-paid (correct call — a
fail-closed safety screen shouldn't be a user line-item), but neither records
tokens, cost, or even a counter anywhere. The provider's reported cost is
captured in-process (`provider.ts` `readOpenRouterCost`) and **discarded**.
You cannot answer "what did screening cost last month" from any table; a
screen-model price hike or a publish-spam wave shows up only on the OpenRouter
invoice. Note `publish_screen` guards a **free** endpoint — its abuse ceiling is
whatever rate limit the publish flows have, not a wallet.

**Recommendation:** persist a run record per screen call. Cheapest honest shape:
an `llm_task_run` row (both screens already ARE registered tasks with prompt
rows, so admin → Prompts analytics would pick them up) with `costMicro` = 0-charge
and the provider cost in a COGS field/meta — or, lazier, a `usage_event` with a
new kind. Either way the burn becomes a queryable series instead of an invoice
surprise.

### G2 — image COGS is an assumption, not a measurement

Image debits (#8/#9) charge 2× the **statically measured** Novita cost
(`docs/operations/image-model-pricing.md`), but no per-call cost is recorded and
image debits carry no `baseCostMicro` — so image margin is invisible to
`margin-sql` dashboards AND to the `negative-margin` anomaly. If Novita reprices
the checkpoint API, nothing in the system notices until a manual re-measure.

**Recommendation:** stamp the current measured cost (from the image catalog) as
`baseCostMicro` on the image settle meta. Static is fine — it makes the margin
assumption *visible and alertable* instead of implicit, and the negative-margin
anomaly then fires the day the price table says you're selling below the
recorded cost.

### G3 — wand tasks are absent from the platform usage log

`usage_event` (admin → Analytics, "all inference happening on the platform")
only knows kinds `chat`/`summary`/`extraction`. Wand-task inference (#5) is
visible only in the Prompts tab (`llm_task_run`), and screens/images not at all
— so the Analytics "Inference cost" figure **undercounts** real platform
inference. Not wrong per its own docs (the two-numbers note in
`payments-billing.md`), but worth knowing when reading that dashboard.

**Recommendation:** optional — either add kinds to `usage_event` or note the
exclusion in the dashboard UI. The margin/ledger view (Billing) is complete for
charged surfaces either way.

## Fixed alongside this inventory (2026-08-05)

- **Wand-task COGS now recorded** (G-was/F3, #5): `task-executor.ts` settles now
  persist `baseCostMicro` + `baseCostEstimated` (provider-reported cost →
  declared backend cost → estimate table, same resolution as chat), so llm_task
  debits appear in margin analytics and are covered by the `negative-margin`
  anomaly. Drift-guarded in `scripts/task-exec-tests.ts`.
- **Wand-task settles anchored** (audit F4): `recordSettleInputs` is written
  before the settle, so a failed settle is finished exactly by the reconciler
  instead of released uncharged (free generation).

## Invariants to keep

- A new feature that calls a provider must land in this table with all three
  columns answered — "platform-paid" is a fine answer, "unrecorded" should not be.
  **Enforced since 2026-08-05** by `npm run test:spend-guard` (in `test:guards`,
  `scripts/spend-guard-tests.mjs`): any file referencing a provider-calling seam
  (`nonStreamNativeGenerate` / `structuredGenerateWithModel` / `novitaTxt2Img` /
  …) must also reference a metering entry point or carry an allowlist entry with
  a reason. Its first sweep found row 14 (card import moderation — fully
  unrecorded spend).
- **Price-below-cost is guarded at three altitudes**: admin edits are rejected at
  save (`mutateCatalog` → `assertPriceCoversDeclaredCosts`), deploys fail
  (`check:catalog`), and the daily margin watch (`margin-watch.ts`) re-checks the
  live catalog against OpenRouter's live pricing (`catalog-margin-risk` anomaly)
  — plus the per-debit `negative-margin` anomaly at settle time.
- The user charge never depends on the estimate table (`usage-pricing.ts` PRICES)
  — branded catalog price only (audit-verified).
- Every debit that records COGS uses the `baseCostMicro` meta key from
  `margin-sql.ts` (`BASE_COST_KEY`) — that key drives margin analytics AND the
  `negative-margin` anomaly. Its sibling keys, also named once in `margin-sql.ts`:
  `baseCostEstimated`, `chargeBasis`, and `promoFundedMicro` (`PROMO_FUNDED_KEY`,
  the promo-funded share; `/admin/billing` subtracts it for cash margin).
- **Recording it is no longer optional** (2026-08-16, margin-integrity-plan P3):
  `settleTurn` / `debit` / `recordSettleInputs` all take a REQUIRED `DebitCogs`
  (`billing/wallet.ts`) — `measured` / `estimated` / `none` + a reason. The seam
  writes the same two wire keys it always did; what changed is that a producer
  can no longer stay silent, and a `"none"` row is a stated choice (`cogsNone`)
  rather than an absence. Every live image model must also declare a measured
  `costMicroPerImage` — the image catalog refuses to seed one that doesn't.
