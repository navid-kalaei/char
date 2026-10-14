# Char billing and profit audit (2026-10-11)

*As of 2026-10-11. Author: Navid Kalaei. Shareable copy: https://claude.ai/code/artifact/e35e7fbb-dd5e-4358-97ee-90419f8b008b*

## Summary

The billing design holds margin on every metered flow (chat, studio, wand tasks, creator deals and builds, images), but the platform has earned $0 to date and several concrete leaks would lose money at launch. The mechanism works: every managed turn is charged exactly 3.00 × the provider's reported cost (verified on 796 chat and 4,214 creator ledger rows in the dev database). The gaps are in what sits around that mechanism.

The facts a reader must know:

1. **Production cannot charge anyone today.** The prod container runs the image built 2026-07-02, its managed OpenRouter key is empty, and live Stripe has never processed a charge. No managed inference has ever run in production.
2. **Prod wallets hold about $540 of credit that nobody paid for.** The prod webhook accepted 20 test-mode Stripe checkout events (the code never checks `livemode`). If the managed key is ever set without clearing those wallets, that credit buys real inference.
3. **Runpod image rows sell below their real cost at every traffic level observed.** Sell price $0.0138, declared cost $0.0046, but the Runpod bill shows $0.12 to $0.15 for a day with one render and $0.018 to $0.023 per image on busy dev days. The two Venice rows are the only profitable image rows. *(Both Runpod rows disabled in both catalogs on 2026-10-13; see F1.)*
4. **The image safety screen costs $0.0026 per image and sits outside the 3× markup**, so Venice images actually net 2.4× and the declared Runpod figure nets 1.9× even before the idle-GPU problem.
5. **Two code paths let value leave without a charge:** a resumed or stalled character build settles at $0 and releases its hold while keeping every landed section, and memory summarisation and extraction debit without a balance gate (the manual memory routes have no gate or rate bucket at all). *(Build settle fixed 2026-10-13; see F3. Memory gate fixed 2026-10-13; see F5.)*

At the current 3× price and the measured fee bite, the platform keeps about 58 cents of every top-up dollar. Fixed cost is about $28 per month, so break-even is roughly $50 of top-ups per month. The profit section models scenarios, but there is no usage history to calibrate conversion or spend per payer.

## Method and evidence

Everything below was read on 2026-10-11 from the repository at the `visual-regression` branch (HEAD `2d9b95df1`), the three application databases, and the providers' own billing APIs. Nothing was changed; every query was a read.

| Source | What was read | How to reproduce |
| --- | --- | --- |
| Code, five traced flows | Chat turn (reserve, stream, settle, memory), images and studio, creator deal and build, payment rails and promos, platform-paid task inventory | Files cited per finding below; start at `src/lib/billing/cost-plus.ts`, `wallet.ts`, `chat-billing.ts`, `src/lib/prompts/tasks.ts` (`cogsClass` per task) |
| Catalogs | Production text and image catalogs decrypted with the project age key | `sops -d data/char-models.production.enc.yaml`, same for `image-models.production.enc.yaml` |
| Prod database | `wallet`, `wallet_ledger`, `payment_topup`, `webhook_event`, `usage_event`, `user` on container `char-postgres`, host 5.78.204.241 | `docker exec -i char-postgres psql -U char -d char` over SSH (recipe in memory note `prod-server-ssh-access`) |
| Staging database | Same tables on `char-staging-postgres` (current code, 87 tables) | Same host, other container |
| Dev database | `usage_event` (per-task token and cost shapes from real model runs), `wallet_ledger` (charge-to-cost ratios by `spend_category` and `chargeBasis`), `generated_image`, `promo_redemption` | Local `char-postgres` container on Colima, `DATABASE_URL` in `.env.local` |
| Stripe | Account country and currency, live `balance_transactions`, live `charges`, `balance` | `GET /v1/account`, `/v1/balance_transactions`, `/v1/charges` with the prod secret key, run on the prod host |
| OpenRouter | Per-key spend limits and account credits | `GET /api/v1/key` and `/api/v1/credits` for the prod, staging, dev, scripts and playground keys |
| Runpod | Account billing by month and day, the `char-images` endpoint config, the `char-vol` volume | Runpod MCP `list-billing`, `list-serverless-billing` (endpoint `w8ddcqzqh3trbw`, daily buckets), `list-network-volume-billing`, `get-endpoint` |
| Novita | Remaining balance | `GET https://api.novita.ai/v3/user` with the dev catalog key |
| Hetzner | Server type and list price | `hcloud server list`, `hcloud server-type describe cpx31` (context `char`) |
| Project docs | `docs/operations/pricing-and-profit.md`, `platform-cost-breakdown.md`, `billing-open-gaps.md`, `image-model-pricing.md`, `docs/architecture/payments-billing.md`, `billing-reserve-and-reasoning.md` | Read for the intended design, then checked against code and bills |

Two cautions when reusing the numbers. Dev-database usage figures come from the developer's own test and benchmark runs, not from real users, so they describe the cost shape of each flow, not real traffic volume. Runpod daily bills on busy days include benchmark renders that never wrote a `generated_image` row, so the busy-day per-image figures are upper bounds; the single-render days are exact.

Severity labels used in the findings: **money-loss** means the platform pays a provider with no matching user charge; **over-charge** means a user is charged for something not delivered; **exposure** means a bounded risk that is alert-only today; **by design** means the code does what the docs say and the cost is accepted.

## State of production money

Production has never taken a real payment and cannot serve a managed turn. Both facts come from live reads on 2026-10-11, not from the docs.

| Fact | Value | Evidence |
| --- | --- | --- |
| Prod app image | `char-char`, built 2026-07-02, up 3 months | `docker inspect char-app` on the prod host |
| Staging app image | `char-app:staging-e0e4e462deec`, built 2026-10-09 | same |
| Prod `OPENROUTER_MANAGED_KEY` | empty (0 characters) | `docker exec char-app printenv`; OpenRouter answers "Missing Authentication header" |
| Prod catalog file | `data/char-models.yaml` dated 2026-07-02, 3,680 bytes | inside the prod container |
| Prod schema | 42 tables; no `generated_image`, `studio_*`, `creator_*`, `promo_*`, `llm_task_run` | `information_schema.tables` |
| Stripe account | country CA, default currency CAD, type standard, charges and payouts enabled | `GET /v1/account` |
| Stripe live activity | 0 charges, 0 balance transactions, balance $0 | `GET /v1/charges`, `/v1/balance_transactions`, `/v1/balance` with the prod `sk_live` key |
| Checkout currency | USD, hard-coded | `src/lib/billing/stripe.ts:163, 282, 292` |
| Users | 67 total, 36 email-verified, 9 created in the last 30 days, first 2026-06-02 | prod `user` table |
| Managed inference ever run in prod | none; `usage_event` holds 4 BYOK rows from July 2026 | prod `usage_event` |

### The phantom credit

The prod ledger shows 19 Stripe credits worth $685 from 12 users and 42 Stripe refunds worth $700 across 42 users, yet live Stripe has zero charges. The credits came from 20 `checkout.session.completed` webhook events (2026-07-18 to 2026-10-05) and the refunds from 42 `charge.refunded` events (2026-08-05 to 2026-08-27), all accepted by prod. These were test-mode events: the Stripe handler verifies the signature but never compares `event.livemode` with the key mode (no `livemode` reference anywhere in `src/lib/billing/stripe.ts` or the webhook route).

The consequences sit in the prod `wallet` table today:

| Wallet state | Count | Amount |
| --- | --- | --- |
| Wallets with positive balance | 7 | about +$540 in total |
| Wallets with negative balance | 37 | $555 in total, each at −$15 |
| Net of all 49 wallets | | −$15 |

The 37 negative wallets belong to users who no longer exist (all 42 refunded user ids are absent from `user`); they are test accounts whose refund event arrived in prod while the matching credit never did. They are residue, not a loss. The 7 positive wallets are the risk: about $540 of spendable credit minted by test events. Setting the managed key in prod without zeroing those wallets would fund that much real inference.

The likely source is the Stripe CLI listener cross-talk already noted in the project memory (`stripe-cli-listener-crosstalk`): a `stripe listen` forwarding to a prod-reachable URL, or the prod webhook secret matching a test-mode endpoint.

## Money spent to date

All spend so far is the owner's development, benchmarking and infrastructure, since no user has been served a managed call. Figures are the providers' own numbers on 2026-10-11.

| Provider | Spent | Period | Source and notes |
| --- | --- | --- | --- |
| OpenRouter, account total | $167.17 of $170.00 credits | lifetime | `GET /api/v1/credits`; covers every key: dev, staging, scripts, playground. Per-key caps: dev $3/day, staging $5/week, scripts $5/week, playground $5/month, all at or near zero spend this period |
| Runpod, September 2026 | $18.94 | 2026-09 | `list-billing`: serverless GPU $8.70, pod GPU $4.61 (dev pods for volume setup), network volume $5.60, disk $0.04 |
| Runpod, October to date | $1.94 | 2026-10-01 to 10-11 | network volume only; the endpoint billed nothing since 2026-09-29 |
| Runpod, August | $0.03 | 2026-08 | volume created at month end |
| Novita | about $4 | lifetime | balance 32,500 units = $3.25 left; the pricing doc recorded $7.35 after measurement on 2026-08-03 |
| Hetzner cpx31 | $20.49 per month | ongoing | `hcloud server-type describe cpx31`: 4 vCPU, 8 GB, 160 GB; plus one primary IPv4 |
| Venice | not read | | the usage endpoint was sunset 2026-09-16; dev ledger shows 110 Venice renders at $0.01 each, about $1.10 |

Two corrections to `docs/operations/platform-cost-breakdown.md` (snapshot 2026-08-24): there is ONE Hetzner box, not two. The single cpx31 (hostname `so-dev-hil`, Hetzner name `char-dev-hil-1`, US West) runs prod, staging, GlitchTip (web, worker, Postgres, Redis) and the legacy `loob-st` SillyTavern container. The host has 7 GB usable RAM with about 2 GB in use and 62 GB of 150 GB disk used. And the Runpod network volume ($5.60 per month for 80 GB at $0.07 per GB) did not exist when that doc was written.

Run rate today, with no users: about $28 per month of fixed infrastructure (Hetzner $21 including the IP, Runpod volume $5.60, domain about $1) plus whatever benchmark inference the owner runs (the OpenRouter account averaged roughly $50 per month over the last three months).

## How billing works

Users prepay into a wallet held in micro-dollars (µUSD, 1,000,000 = $1) and every managed call is reserved against that balance before it runs and settled after. One constant drives every price: `MARGIN_TARGET = 3.0` in `src/lib/billing/margin-policy.ts`.

### The cost-plus seam (per-token flows)

Chat replies, wand tasks, studio turns, rolling summaries, memory extraction and creator deals all charge through `managedChargeMicro` in `src/lib/billing/cost-plus.ts`:

```
charge = min( providerCost × 3 ,  catalogEstimate(tokens) × 1.5 )
hold   = catalogEstimate(promptTokens, outputCap × reasoningMultiplier) × 1.3 × 1.5
```

- `providerCost` is OpenRouter's own `usage.cost` for the call, so the margin is exactly 3× on whatever host served it. Each ledger debit stores `chargeBasis` (`provider_cost`, `ceiling` or `estimate`) and the COGS in `baseCostMicro`.
- The catalog `price` (shown as "~$x in / $y out per 1M") is only an estimate that sizes the hold and caps the charge; the router refuses hosts above the matching `max_price` before the call.
- No provider cost reported means the estimate is charged and an alert fires. A provider cost of $0 on a paid model is treated as missing, never as free.
- BYOK (the user's own key) bills nothing and writes no wallet rows; only `usage_event` records it.
- The hold is taken inside a `SELECT ... FOR UPDATE` on the wallet row, so concurrent turns cannot double-spend. A settle larger than its hold still debits (balance goes negative, gate then blocks further managed spend, alert `settle-exceeds-reserve`).

### Flat and capped prices

| Product | Price rule | Where |
| --- | --- | --- |
| Generated image | `priceMicroPerImage` per catalog row, declared as 3 × `costMicroPerImage`; reserved in full before the render, settled on delivery, released on any failure or screen refusal | `src/lib/images/generate.ts`, `deliver.ts`; prod catalog in `data/image-models.production.enc.yaml` |
| Creator suggestion card | cost-plus per dealt card; dropped cards (near-twins, failures) are released | `src/lib/characters/creator-deal.ts` |
| Creator build | one hold of `CREATOR_BUILD_HOLD_MICRO` = $0.12; settle = min(summed provider cost of landed stages and portrait × 3, $0.12) | `creator-schema.ts`, `creator-build.ts`, `managedCappedChargeMicro` |
| Studio turn | `studio_turn` task via cost-plus, then each image at its row price | `src/lib/studio/turns.ts` |

### Who pays for which LLM task

Every task in `src/lib/prompts/tasks.ts` carries a required `cogsClass`:

| `cogsClass` | Meaning | Tasks |
| --- | --- | --- |
| `user` | metered to the wallet through `runTask` (or the user's own key when BYOK) | the nine wand tasks (`enhance_description`, `generate_personality`, `generate_scenario`, `generate_dialogue_examples`, `generate_first_message`, `generate_alternate_greeting`, `image_prompt_from_character`, `image_prompt_from_persona`, `image_prompt_from_scene`) and `studio_turn` |
| `ledger` | platform-called but settled into the wallet as part of a deal or build | `creator_suggestion` and the twelve `creator_build_*` stages |
| `platform` | the platform pays, never billed, recorded only in `usage_event` with `kind='screen'` or an unmetered `task` row | `image_screen`, `publish_screen`, `card_screen`, `studio_opener` |

The three screens always run on the platform credential (rule 10 in `CLAUDE.md`: "generation may be BYOK; judgment never").

### Funding rails and promos

| Rail or promo | Limits | Notes |
| --- | --- | --- |
| Stripe Checkout and in-sheet PaymentIntent | $2 minimum, $500 per checkout, 10 creations per hour per user | USD only; the platform absorbs the fee; credit is `amount_total` or `amount_received`; idempotent on Stripe `event.id` |
| NOWPayments crypto | $15 minimum, $500 per invoice | credit only on `finished` confirmed by a server-side `GET /v1/payment`; the USD requested is credited, not the USD received |
| Redemption codes | $100 per grant, $5 for human-typed codes, one per person per campaign (verified-email identity, F7) | `src/lib/billing/promo/` |
| Top-up bonus campaigns | percent or fixed, per-user cap, clawed back in full on refund or dispute of the funding charge | none active |
| Studio free first image | one grant per person (verified-email identity, F7) on their first studio send, sized live as the standard-tier image price plus the `studio_turn` hold headroom | `studio-free-grant.ts`; spendable on anything because promo credit is consumed first on every debit |
| Admin comp | `withAdmin` (admin plus 2FA), no magnitude cap | `POST /api/admin/users/[id]/billing` |

Refund on account deletion refunds purchased Stripe credit only, to the original instrument, floor about $1, within Stripe's 180-day window; promo and crypto credit forfeit, and a Stripe top-up bonus already spent comes off the refund (`src/lib/billing/refund-policy.ts`; F7). Refunds are executed manually in the Stripe dashboard; the resulting `charge.refunded` webhook claws the amount back from the surviving wallet.

### Detection layer

The guards are alert-only except one: per-debit `negative-margin` and `wallet-went-negative`, per-turn `cost-plus-margin-clamped` and `cost-plus-margin-no-provider-cost`, a daily realized-margin sweep over a 7-day window per (product, model) that auto-disables a user-visible model proven below cost, and a daily platform-COGS alarm at $10 per day. None of these run in prod today because prod is on the July build.

## Measured unit economics

Provider cost is the average `cost_usd` on dev `usage_event` rows for that flow (real model runs on the production pins); the user charge is 3× that, which the dev ledger confirms row by row. Token counts are averages of prompt and completion tokens.

| Flow | Model served | Sample | Avg tokens in / out | Provider cost | User pays | Platform keeps | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Chat turn, default model | `char-deep-0813` (DeepSeek V4 Pro 0813) | 578 turns | 3,652 / 309 | $0.0031 | $0.0092 | $0.0061 | charge-to-cost ratio exactly 3.00 on 796 ledger rows with basis `provider_cost` |
| Memory extraction per turn | `char-extract` (Mistral Small 3) | 342 | 1,763 / 194 | $0.00018 | $0.00053 | $0.00035 | reserve-less debit, see findings |
| Studio turn, text | `char-glm` (GLM 5.2) | 36 | 2,514 / 196 | $0.0016 | $0.0048 | $0.0032 | plus the images below |
| Studio opener | `char-flash` | 5 | 716 / 103 | $0.00011 | $0 | −$0.00011 | platform-paid, once per session |
| Venice image, Lustify or WAI | Venice hosted | 110 debits | | $0.0100 + $0.0026 screen | $0.0300 | $0.0174 | 2.4× all-in, not 3× |
| Runpod image, Realistic or Anime Soft | ADA_24 serverless | 134 debits | | $0.018 to $0.15 real + $0.0026 screen (declared $0.0046) | $0.0138 | −$0.006 to −$0.14 | loss at every observed density, see findings |
| Image safety screen | `char-screen` (Qwen2.5-VL-72B) | 1,387 | 3,436 / 30 | $0.0026 | $0 | −$0.0026 | runs once per delivered render, including refused ones |
| Creator suggestion card | `char-concept` (GLM 5.2) | 2,603 | 2,243 / 135 | $0.0025 | $0.0075 | $0.0050 | a deal of 6 cards: $0.045 charged |
| Creator build, six landed stages | `char-concept` | about 2,240 each | 1,550 to 2,480 / 290 to 890 | $0.0218 summed | | | blueprint $0.0049, greetings $0.0040, opening $0.0036, profile $0.0034, lore entries $0.0033, dialogue $0.0026 |
| Creator build, whole, incl. Venice portrait | | | | about $0.032 median | about $0.095 (cap $0.12) | about $0.063 | clamps to the cap once summed cost passes $0.040 |
| Wand task (e.g. scene image prompt) | `char-flash` | 38 | 1,488 / 296 | $0.0002 | $0.0006 | $0.0004 | |
| Publish screen | `char-screen` | 8 | 2,210 / 31 | $0.0014 | $0 | −$0.0014 | per publish of a persona, character version or chat chunk |
| Card import screen | `char-screen` | 3 | 2,834 / 38 | $0.0023 | $0 | −$0.0023 | per import |

The dev ledger's realized ratios by spend category confirm the seam: `character` 3.00 (4,214 rows), `chat` 3.00 (796 rows), `images` 3.00 against the declared image cost, `studio_images` 3.00, `studio_chat` 3.00 on cost-plus rows. Rows written before the 2026-09-06 cost-plus cutover (no `chargeBasis`) show 1.98 to 3.32, which is the old flat-price regime and not a current concern.

### How a chat's price grows with its length

The input budget of a managed turn is derived from the model's catalog `contextWindow`, not from the 8,192-token settings default (`src/lib/prompts/context-budget.ts`: input budget = window minus reply reserve). On `char-deep-0813` the window is 1,000,000 tokens and the summariser only folds history that exceeds that budget. Raw history is resent every turn, so the price of a turn climbs with the chat:

| Prompt size | Provider cost at $1.32/M in, $3.96/M out, 300-token reply | User pays |
| --- | --- | --- |
| 4,000 tokens (a fresh chat) | $0.0065 | $0.019 |
| 50,000 tokens | $0.067 | $0.20 |
| 200,000 tokens | $0.27 | $0.80 |
| about 1,000,000 tokens (saturated) | $1.32 | about $4.00 |

The margin holds at 3× throughout, so this is not a loss. It is a product and churn risk: a $10 top-up buys two or three turns in a saturated chat. The catalog comment on `char-deep` records this as an owner decision of 2026-08-19.

## Findings, ranked by money at risk

Each finding states the mechanism, the evidence that proves it, and the fix. "Verified" means read in code or measured from a bill; estimates are labelled.

### F1. Runpod image rows sell below their real cost (money-loss, verified from the Runpod bill)

The two enabled Runpod rows (`realistic-v2` and `anime-soft-v2`) are priced at 13,800 µUSD ($0.0138) against a declared cost of 4,600 µUSD. The declared figure is a 2026-09-01 planning number (warm render seconds times the ADA_24 rate) that excludes worker boot, first checkpoint load and the idle tail. The endpoint `char-images` runs `idleTimeout: 300` seconds, `workers.min: 0`, `max: 2`, FlashBoot on, `queueDelay: 4`. At $1.10 per hour (305.6 µUSD per second) the idle tail alone is about $0.092 per burst of traffic.

Runpod's daily billing for the endpoint against the dev `generated_image` log:

| Day (2026) | Runpod GPU billed | Renders logged | Cost per render |
| --- | --- | --- | --- |
| 09-16 | $0.116 | 1 | $0.116 |
| 09-21 | $0.147 | 1 | $0.147 |
| 09-29 | $0.148 | 0 (bench or staging) | at least $0.148 for one burst |
| 09-05 | $1.158 | 63 | $0.018 (upper bound, includes benches) |
| 09-07 | $1.248 | 56 | $0.022 |
| 09-03 | $1.095 | 48 | $0.023 |

Even on the densest dev day the per-render cost is 1.3× the sell price before the $0.0026 screen; on a sparse day it is 8 to 11×. Break-even at $0.0138 needs roughly 8 renders inside every 5-minute idle window, continuously. The catalog check `assertLiveCostsMeasured` only verifies price = 3 × declared cost, so this is invisible to every static guard; the realized-margin sweep reads the declared cost from the ledger, so it cannot see it either.

Fix: disable the two Runpod rows (`enabled: false` in both encrypted image catalogs, then `image-catalog:seed -- --force`) until traffic is dense, or reprice them at or above $0.03 and set `costMicroPerImage` from the bill per `docs/operations/image-model-pricing.md` §Runpod. The Venice rows (`lustify-v8`, `wai-illustrious`) are profitable and already first in catalog order.

**Done 2026-10-13.** Both rows are `enabled: false` in `data/image-models.production.enc.yaml` and `data/image-models.staging.enc.yaml`, leaving only the two Venice rows enabled. One flag closes every door: the picker roster (`getPublicImageCatalog`), the studio style match and the assistant's `styles` list (`pickStudioModel`), the creator-build portrait default, and the render seam itself (`generate.ts` → `resolveImageModel`, enabled-only) — a remembered client pick of a disabled row falls back to the first enabled one. The in-flight job table (`render-tasks.ts`) deliberately still resolves a disabled row so an already-submitted job is delivered or refunded, never orphaned. Live Runpod read the same day: endpoint `w8ddcqzqh3trbw` has billed no GPU time since 2026-09-29 (October to date $0.00 serverless; 4 idle + 1 throttled workers, `min: 0`, so they cost nothing); the only recurring Runpod charge is the `char-vol` network volume at $5.60 per month, which the catalog cannot switch off — delete it in the Runpod console if Runpod is retired for good (it holds the checkpoints and is not recoverable). The rows land on staging at the next push and on prod at its next deploy; `npm run catalog:local` reseeds the dev database.

### F2. The image screen is outside the 3× image markup (margin erosion, verified)

`image_screen` runs once per delivered render on `char-screen` (Qwen2.5-VL-72B, cost $0.80 per M input) with the full 832×1216 PNG as an image part. Measured over 1,387 dev screens: 3,436 prompt tokens and $0.0026 per screen. The docs call it "fractions of a cent"; it is 0.26 cents, 56% of the declared Runpod COGS and 26% of the Venice COGS. All-in image margins: Venice 2.4×, Runpod at declared cost 1.9×. The platform-COGS alarm sees the spend, the margin sweep does not.

Fix: fold the screen cost into `costMicroPerImage` for every row (the doc's own rule is cost = measured render + screen), or downscale the image sent to the screen (a 512-px thumbnail would cut the vision tokens roughly 4×).

**Done 2026-10-14**, by a third route the owner chose so no screen price is hand-typed into a catalog: `src/lib/images/screen-price.ts` derives the screen's share live from the active `image_screen` pin's branded catalog price (`char-screen`, 3× its backend cost) at the measured token shape (3,500 prompt tokens, 128 cap → ≈8 800 µ), and `loadImageCatalog` folds it into every row's `priceMicroPerImage`, so the hold, the settle, the studio and creator balance gates, the free grant and every price button move together (Venice: $0.03 → ≈$0.039). The settle stamps render COGS + the screen's ACTUAL reported cost into the debit's `baseCostMicro`, so the realized-margin sweep now reads the true all-in ratio; `image_screen` became `cogsClass: "ledger"` and the platform-COGS alarm excludes its usage rows (they were about to be double-counted). A refused image still releases its whole hold (F8 stands). `publish_screen`, `card_screen` and `studio_opener` were checked and stay platform-paid: they guard free actions (publish, import, session open), so there is no billed action to fold them into. Verified: `npm run test:images` pins "served price = render + `imageScreenPriceMicro()`" and "debit = served price, COGS = render + screen usage row"; unit tests in `screen-price.test.ts`. Not done: downscaling the screen's input (a change to what a safety classifier sees — needs its own measured pass).

### F3. A resumed or stalled character build settles at $0 (money-loss, verified in code)

`runBuild` in `src/lib/characters/creator-build.ts` starts every pass with `money.costMicro = 0` (line 1646) and never reads the reserve's `actual_cost_micro` anchor back. A pass that crashed after landing the blueprint and some sections is re-leased with `charge = "held"` and no new reserve. If the retry pass then stalls (`build.attempts > MAX_BUILD_ATTEMPTS`, line 1708), `settleOrRelease` is called with a cost of zero: `managedCappedChargeMicro` returns 0, `settleWithMeta` in `wallet.ts` marks the reserve `settled` and then returns before debiting because `cost === 0` (lines 579 to 603). The hold is gone, nothing was charged, and the character keeps every landed section. Even when the retry pass succeeds, only that pass's legs are summed, so the first pass's provider cost is never charged.

Two related gaps in the same file: a failed stage attempt's cost "never reaches the sum" (header comment, line 38; `takeCost` only runs on landed generations), and a timed-out stage writes a usage row with `costUsd: null` although OpenRouter bills the abandoned generation. The $0.12 cap clamps once summed cost passes $0.040; the 2026-10-01 Together-host doc already shows ledger COGS up to $0.041 per member, and the worst landed case at the output caps is about $0.068 (×3 = $0.20, clamped to $0.12).

Fix: seed `money.costMicro` from the reserve anchor on resume (the anchor already stores the summed COGS), and sum failed and timed-out attempts' costs when the provider reports them.

**Done 2026-10-13** (merged to `main` from `fix/build-resume-settle`; not yet deployed). A pass that finds its build `held` seeds `money.costMicro`/`costKnown` from the reserve's settle anchor through one new reader, `readSettleAnchorCogs` in `wallet.ts` (zod-parses the `baseCostMicro`/`baseCostEstimated` keys `cogsMeta` wrote), so the stall settle and the successful-resume settle both start from what the dead pass spent. Stage cost now flows through ONE sink (`spend`, replacing `takeCost`) that `generateStageOnce` calls for every answered attempt: a landed one as before, a failed one only when the provider reported `costUsd`, so no price-table guess marks the build's COGS estimated. Unchanged: the $0.12 cap, `managedCappedChargeMicro` as the settle seam, the re-anchor on every landing, the portrait kick and in-process delta. Consequence: a build with a failed section can now cost slightly more than a clean one (still capped at the hold), because its failed attempts are real COGS. Tested in `npm run test:creator-build` (§4b, §5c), each check failing with the fix stashed: a stalled resume debits the anchor's COGS × `MARGIN_TARGET` (was no debit), a finished resume debits anchor + full pass (was the second pass only), and a priced pin miss adds one stage's cost to the debit. The dead pass is built from the real writers (`reserveForTurn` + `recordSettleInputs`), because the harness cannot kill a pass mid-flight. Not fixed: a timed-out attempt is still unbilled. The abort leaves no cost and no generation id, and the task rules out an estimate. Also lost: spend after the dead pass's last landing, because the anchor refreshes only on a landing. Both are `ponytail:` comments in `creator-build.ts`.

### F4. Prod accepts test-mode Stripe events (exposure, verified)

No `livemode` check exists in `src/lib/billing/stripe.ts` or the webhook route. This is how $685 of test credit and $700 of test refunds landed in the prod ledger (see State of production money). Fix: reject (or at least alert and skip) any event whose `livemode` disagrees with the key prefix, and zero the seven positive prod wallets before the managed key is set.

**Wallets zeroed 2026-10-14** (see the action list). **`livemode` check deferred 2026-10-13:** it can't be tested end to end without the real Stripe account, so it waits for live Stripe.

### F5. Memory work bypasses the wallet gate (money-loss, bounded, verified)

- The rolling summariser runs before the turn's reserve: `maybeSummarise` at `src/app/api/chats/[id]/messages/route.ts:285`, `reserveTurn` at line 405. It debits through the reserve-less `debit()` in `wallet.ts:755` (comment: "May take the balance slightly negative; bounded and accepted"). Every send appends the user's message even when the turn then 402s, so a zero-balance user's history keeps growing and the summariser keeps firing on the platform key.
- Post-reply extraction (`maybeExtractEntities`, route line 753) is reserve-less by design and bounded because the reply passed the gate.
- The manual routes `POST /api/chats/[id]/memory/extract` and `/memory/backfill` are `withUser` only: no balance read, no `reserveForTurn`, no rate bucket anywhere in `src/lib/memory` or `src/lib/entity-extraction`. Backfill resets pointers and re-runs the whole history in chunks of 8 per lease.

Per call this is $0.0002 to $0.0007 on `char-extract`, so the dollar exposure is small; the hole is that a $0 or negative-balance user can trigger it without limit. Fix: gate the manual routes on `availableMicro > 0` and put them in a rate bucket; move `maybeSummarise` after `reserveTurn` or gate it on balance.

**Done 2026-10-13** (branch `fix/memory-wallet-gate`; not yet deployed). One predicate, `canRunMemoryWork` in `src/lib/prompts/entitlement.ts`, wraps the existing task gate `canUseLlmTasks`. It refuses a managed user whose available balance (balance minus holds) is at or below zero, and always passes BYOK, because a BYOK summary or extraction runs on the user's own key (`settings.connection`, the user's secret) and never touches the wallet. Four call sites use it. (1) `runManualExtraction` returns `insufficient_balance` before any provider call, and `POST …/memory/extract` maps that to 402 `insufficient_credit`. (2) `startBackfill` and `resumeBackfill` refuse before the rollback and pointer rewind, so a broke click neither queues unpaid work nor erases existing memory; `POST …/memory/backfill` returns the same 402. (3) The backfill job runner goes through `runManualExtraction` on every lease, so a build whose wallet runs dry mid-run parks at once as a terminal `zero_balance` failure; Resume continues from the pointer after a top-up. (4) The send route skips the pre-compose `maybeSummarise` for such a user. Both manual routes share a new `memory_manual` rate bucket (6 per minute, 120 per day; 429 with `Retry-After`), checked after the chat lookup so a foreign id is a 404 that burns no allowance. The bucket is fail-open on purpose: each pass is metered to the user, and the limiter shares the wallet's Postgres. The Memory drawer's "update now" now shows the server's 402/429 copy inline; the backfill panel already did.

Why a balance gate and not "move the summariser after `reserveTurn`": `reserveTurn` sizes its hold from the composed prompt, which contains the summary, so moving the summariser changes what a funded user's turn sends and would need a `prompt:ab` pass. The gate changes no funded prompt. `reserveForTurn` refuses whenever available is below the hold, and a managed hold is always positive, so every turn the gate skips would 402 anyway. `prompt:ab` was not run for that reason. Unchanged: the user's message is still appended when the turn 402s (nothing about the fix needed that changed), post-reply extraction stays reserve-less (it only runs after `reserveTurn` passed), and a user just above $0 can still buy one summary or one pass and dip slightly negative before the gate holds (a `ponytail:` comment in the route; a per-call hold would close it).

Tested in `npm run test:memory:cogate` (booted server, faked reply and extraction, a temp file catalog with a 1,200-token managed model so the summariser genuinely fires), 36 checks. Managed at $0: eight sends all 402 and the messages are still appended, with no summary or extraction usage row and no debit. Extract and backfill return 402 at $0 and at −$0.001, and a refused backfill queues no job. Funded: turns 200, the summariser advances `summarisedThrough` and writes summary usage plus `summary` debit rows; extract returns 200 and backfill queues. BYOK at $0: extract and backfill return 200 with no debit. Another user's chat ref returns 404 on both routes. A full `memory_manual` window returns 429 on both. With the `src/` change stashed, 11 of these checks fail (the $0 user got 7 summary debits, and both routes answered 200), and they pass with it restored. `canRunMemoryWork` has a unit test (`entitlement.test.ts`). The drawer's 402 copy was checked in the browser with a patched `fetch`. Not covered by a test: the send-path summariser for a BYOK user (its real provider call can't be faked in that suite, so only the predicate is tested), a backfill job parking mid-run on a drained wallet, and the summariser on a $0-priced catalog model (none exists; a $0 hold would let a broke user's turn run with the summary skipped).

### F6. Stripe fees are underestimated for this account (margin erosion, partly verified)

The code and docs model 2.9% + $0.30 (`margin-policy.ts:37`). The live account is Canadian with CAD as default currency, and every checkout is in USD. Stripe Canada's published pricing adds 0.8% for international cards and 2% for currency conversion when a USD charge settles to a CAD balance, unless a USD-denominated payout account is attached (the exact rates on this account are not verified; read them in the Dashboard). The platform absorbs the fee (the credited amount equals the charged amount, `stripe.ts:435, 554`).

| Top-up | Fee at 2.9% + $0.30 | Fee at 5.7% + $0.30 (intl + FX) |
| --- | --- | --- |
| $2 (floor) | $0.36 (17.9%) | $0.41 (20.7%) |
| $5 (studio pack) | $0.45 (8.9%) | $0.59 (11.7%) |
| $12 (studio default pack) | $0.65 (5.4%) | $0.98 (8.2%) |
| $25 | $1.03 (4.1%) | $1.73 (6.9%) |
| $50 | $1.75 (3.5%) | $3.15 (6.3%) |

The studio sheet steers users to $5, $12 and $30 (`src/components/studio/top-up-sheet.tsx:34`); the billing page offers $10, $25, $50, $100. Disputes cost a further $15 each, which no code models. Fix: attach a USD payout account or confirm the FX rate; consider raising the studio floor pack.

### F7. Deletion refunds ignore consumed bonus, and promos regrant on re-signup (abuse, bounded, verified)

Promo credit is consumed first on every debit (`consumePromoRemaining`, `wallet.ts:203`). `splitRefund` (`refund-policy.ts:64`) treats only the unspent promo remainder as promo, so top up $20, earn a $4 bonus, spend $4, delete with refund: refundable = $20. The platform keeps the Stripe fee and ate the $4 of inference. After the manual refund, the `charge.refunded` webhook claws the bonus back from the surviving wallet, leaving a ghost at −$4 that is never recovered. The studio grant and any first-top-up bonus key on `userId`, so a deleted and re-created account earns them again. Bounded by bonus size and campaign budgets. Fix: net consumed bonus out of the refundable amount, and key one-per-person promos on a durable identity.

**Done (Part A) 2026-10-13** (merged to `main` from `fix/f7-refund-bonus`; not yet deployed).
- **New input.** `splitRefund` stays pure and takes one new input, `bonusConsumedMicro`. It is the part of the user's Stripe top-up bonuses that a refund's claw-back would take beyond what is still in the wallet: the bonus already spent.
- **Where it's read.** `getRefundableSplit` gets it from one new reader, `bonusClawExposureMicro` in `wallet.ts`. Per bonus that `charge.refunded` can find (the grant ledger row's `provider='stripe'` and `providerTxRef`, the same predicate as `bonusRedemptionsForProviderTx`) and hasn't clawed yet, it sums `grant − remaining − expired`.
- **Where it applies.** It comes off the refund itself, after the Stripe cap: `refundable = min(purchased − bonusUsed, window cap)`. The worked example refunds $16. $20 + $4 with $10 spent refunds $10. Applying it only to the cap would still have refunded $14 there and left −$4.
- **Which bonus counts.** Only Stripe top-up bonuses, because only they are conditional on a charge and clawed when it is refunded. Promo codes and the studio grant are unconditional gifts, a crypto bonus's purchase still stands, and a sweep-recovered bonus (no tx ref) is never clawed. Netting any of those would under-refund.
- **Split shape.** It records `bonusUsedMicro` (defaulted to 0, so older tombstones still parse). A new reason, `bonus_used`, covers a balance the spent bonus fully absorbs. The delete dialog states the deduction on the refund checkbox, and `bonus_used` gets its own line.
- **Claw-back fix.** `clawbackPromoGrant` used to claw the whole grant even after the expiry sweep had already clawed its unspent remainder. That was a double-claw on the dispute path too. It now claws `grant − expired`, and the refId prefixes are single-sourced (`PROMO_CLAWBACK_REF_PREFIX`, `PROMO_EXPIRE_REF_PREFIX`).
- **Terms.** The Terms already promised "what you purchased minus what you have used". The code now matches them; before, it paid more.
- **Claw-back can't go negative.** It takes `refund + Σ(grant − expired)` over the refunded charge's bonuses, the split leaves `remaining` of each in the wallet, and the gap is exactly what was netted. So the post-refund wallet ends at ≥ $0 as long as the operator refunds no more than the tombstone's figure.

**Tests.** `refund-policy.test.ts` has 9 new pure cases. `npm run test:account-refund` has 15 new DB checks using the real writers (`applyTopupBonus`, `debit()`, `expirePromoGrant`) and the real `handleStripeEvent` `charge.refunded` branch:
- worked example → $16, and the wallet ends at $0 (was $20 and −$4);
- unspent bonus → $20;
- spent past the bonus → $10, wallet $0;
- already-clawed bonus not netted twice;
- expired bonus nets only the spent $1, wallet $0 (was −$3);
- crypto bonus and promo code not netted;
- cross-user isolation.

`billing-promo-tests` has one more: claw-back after full expiry takes nothing. With the `src/` change stashed, the bug cases fail: $20 refunded and a −$4 wallet, $14 refunded, and −$0.50 from the expiry double-claw. They pass with it restored.

`npm run test:billing:livefire` gains a second scenario against real Stripe test-mode delivery:
- a fixture checkout with a 20% bonus;
- the bonus spent through the real `debit()`;
- the real `POST /api/auth/delete-user` with the refund header;
- the tombstone records paid − bonus;
- `refunds.create` for exactly that amount, then the forwarded `charge.refunded`;
- the wallet ends at $0.

The new reader was EXPLAINed: `(user_id, expires_at)` on a 200k-row `promo_redemption`, and `(source, ref_id)` on a 200k-row promo-heavy ledger. An earlier draft joined on `user_id` too, which made the planner range-scan the user's whole ledger.

**Not covered.**
- The netting counts every unclawed Stripe bonus, even one on a charge the operator then doesn't refund. That errs toward the platform by at most that bonus (a `ponytail:` comment in `refund-policy.ts`).
- An operator who refunds more than the tombstone's figure can still push the wallet negative.

**Done (Part B) 2026-10-13** (same branch, merged to `main`; not yet deployed). Promo codes, the studio free-first grant and first-top-up bonuses (`everyTopup: false`) are now once per PERSON, not per account.
- **The key.** One module, `src/lib/billing/promo/promo-identity.ts`, keys them on `email:<HMAC-SHA256>` of the normalized verified email. Normalization lowercases and trims, strips `+tag` on every domain, and for Gmail drops dots and folds `googlemail.com` into `gmail.com`. The HMAC key is derived by HKDF from `BETTER_AUTH_SECRET`, so there is no new env var or secret.
- **Where it lives.** The key is stored in `promo_redemption.dedupe_key`, so the existing `(campaign_id, dedupe_key)` unique index enforces it. That table is on the erasure "survives" list, so the key outlives account deletion with no schema change and no new destructive door. The legal hold isn't touched.
- **Legacy rows.** Rows keyed on the userId before this change still block the same account: the redeem transaction and the studio lookup check both keys. A studio grant found under another account reads as not eligible, never as this account's credit.
- **Unverified users.** They fall back to their userId, so an unverified sign-up with someone else's address can't spend that person's claim. The redeem route already requires verification.
- **Every-top-up campaigns are unchanged.** They are still keyed per top-up. A redelivered top-up conflicts on the same key, so webhook idempotency holds.

**Tests.** `promo-identity.test.ts` covers the normalization table. `billing-promo-tests` has 14 new checks with real verified `"user"` rows: claim, delete the account, sign up again under an alias of the same mailbox, refused. That holds for codes, the first-top-up bonus and the studio grant. Also checked: a different person is not refused; a sibling code still answers the uniform `invalid_code` (no existence oracle); unverified falls back to the userId; a pre-F7 userId row still blocks; every-top-up campaigns are unchanged. With `promo.ts` and `studio-free-grant.ts` stashed, the four re-signup checks fail (codes and the studio grant granted again, the bonus paid twice); restored, they pass. The identity lookup is an index scan on the unique key at 200k rows.

**Not covered.**
- A genuinely new mailbox per account still gets each grant once. At these grant sizes a new verified mailbox costs more than the grant.
- `perUserCapMicro` on every-top-up campaigns is still per account. Each such bonus needs a real top-up, and Part A nets and claws it.
- A first-top-up bonus earned on a deleted account before this change can't be linked to the person; no such campaign has run.
- Rotating `BETTER_AUTH_SECRET` re-keys every identity. These three are `ponytail:` comments.
- The privacy policy does not yet say a keyed email hash is kept after deletion for promo-fraud prevention. That's legal copy for the owner to write.
- The card-fingerprint key (option 2) was not built.

### F8. Platform pays on every refunded failure (by design, bounded, verified)

| Case | What the platform pays | Bound |
| --- | --- | --- |
| Image refused by the screen after render | render ($0.01 Venice) plus screen ($0.0026); hold released | 5 refusal strikes per user per day |
| Screen error or storage error after render | same | provider breaker |
| Stuck Runpod job | GPU seconds up to the 25-minute execution timeout, about $0.46 | sweeper cancels and refunds |
| Empty chat completion | prompt tokens on the host, hold released; one retry doubles it | chat rate limit 30/min, 2,000/day |
| Dropped creator cards (near-twin, no object) | about $0.0025 per card | 6 deals/min, 150/day, up to 8 cards each, about $5.90/day worst case |
| Free portrait retries after settle | about $0.0126 per render | build bucket 150/day, about $1.90/day worst case |
| Free stage retries after settle | $0.003 to $0.01 per attempt | same bucket |

### F9. Over-charges (small, verified)

- A portrait handed to the sweeper that then fails keeps its share of the build charge (`creator-build.ts:2375-2393`, acknowledged in a code comment); the user gets one free retry.
- Summariser escalation bills an empty-but-not-refused primary attempt alongside the fallback (`chat-summarisation.ts:382`).
- The studio queue admits a turn on the image price, not the `studio_turn` hold (`queue.ts:171`), so a user with a few cents is admitted and then parked for 24 hours with `insufficient_balance`. No money moves; the turn never runs.

### F10. Chat price climbs to about $4 per turn in a saturated chat (product risk, verified)

See the length table in Measured unit economics. Margin is safe; the risk is a user who tops up $10 and gets three turns.

## What was verified correct

These paths were traced end to end and behave as the docs claim. They do not need work before launch.

| Area | What holds | Evidence |
| --- | --- | --- |
| Chat turn | reserve before the call, settle after on the serving backend's reported cost; client disconnect keeps draining and bills; empty completion releases the hold; `finish_reason=length` bills actual tokens; continue, swipe and regenerate use the same route and reserve | `src/app/api/chats/[id]/messages/route.ts:405, 494`; `src/lib/billing/chat-billing.ts:74-117, 148-231` |
| Hold sizing | real composed prompt counted with the backend tokenizer; reply cap times the reasoning multiplier, both sides consistent; chat on `char-deep-0813` runs with reasoning off so hold and request agree | `chat-billing.ts:85-96`; `char-catalog.ts:745-772` |
| Concurrency | `reserveForTurn` runs under `SELECT ... FOR UPDATE` on the wallet row and sums outstanding holds inside the lock | `wallet.ts:176-191, 487-532` |
| Negative balance | every managed gate refuses when available balance is below the hold (`reserveForTurn`), at or below zero for tasks (`entitlement.ts:34`), below the image price for studio (`turns.ts:513`); a negative user can only spend BYOK | |
| Double refund or double settle | `releaseReserve` and `settleTurn` both require status `held` or `expired`; the ledger is unique on `(source, ref_id)` | `wallet.ts:259-268, 577-583, 790-796` |
| Webhook idempotency | Stripe refId is `event.id`, NOWPayments is `payment_id:finished`; replays return `applied:false` and feed the replay-burst alert; `checkout.session.completed` is gated on `payment_status = paid`; a Checkout-originated `payment_intent.succeeded` has no top-up row and is ignored | `stripe.ts:405-448, 520-545`; `nowpayments.ts:461-499` |
| Chargeback and refund claw-back | `charge.refunded` and `charge.dispute.created` debit the wallet by charge id and claw every stacked bonus; early fraud warnings auto-refund | `stripe.ts:487-504, 637-770`; `wallet.ts:870-991` |
| BYOK | a BYOK task binding skips reserve and settle entirely; a BYOK chat turn writes a usage row and no ledger row | `task-executor.ts:390-451, 684-759` |
| Guests | all `/api/chats/*`, `/api/studio/*`, `/api/images`, memory and task routes are `withUser`; the guest studio composer only pushes to `/login`; chat creation seeds the card greeting without inference | `proxy.ts:23-46`; `guest-studio.tsx:63` |
| Images | one render seam (`renderImage` called only from `generate.ts:571` and the admin playground); full price reserved before the provider call; any failure or refusal releases it; no automatic provider failover, so one debit covers one provider job; img2img is priced the same as txt2img and costs less on Runpod | `generate.ts:424-439`; `deliver.ts:217, 252-268, 373`; `dispatch.ts:170-181` |
| Studio | turn gated on the image price, `studio_turn` held and settled through `runTask`, each image its own reserve; parked turns re-check balance and re-reserve at render time; the free grant is one per person (verified-email identity since F7) under a campaign kill switch | `turns.ts:502-509, 712, 740-747`; `queue.ts:170-174`; `studio-free-grant.ts:100-152` |
| Creator | deal reserves per card from the rendered prompt and settles only after the card is persisted; auto-build checks cap times (card hold + $0.12) and each build reserves its own $0.12 before any provider call; import, remix and publish charge the user nothing | `creator-deal.ts:813-848, 916-930`; `creator-build.ts:1399-1401, 1751-1760` |
| Screens on the platform key | `image_screen`, `publish_screen`, `card_screen` resolve the platform credential and are `cogsClass: platform`; card import no longer runs on the user's key | `tasks.ts`; `card-moderation.ts:16-18, 194-211` |
| Free things that cost nothing | embeddings are a local ONNX model (`embedder.ts`); OG images are `next/og` with no model call; the nightly host-health, cost-auto, realized-margin and platform-COGS sweeps read tables and free OpenRouter metadata, no paid probes; the catalog health probe is one `max_tokens: 1` call per backend per 24 hours; CSAM hashing (PhotoDNA) and Cloudflare purge are free | `instrumentation-node.ts:428-553`; `char-health.ts:74` |
| Admin money paths | comp and promo routes are `withAdmin` (admin plus 2FA); promo grants capped at $100 and $5 for typed codes; code redemption is once per person per campaign with a verified-email gate and rate limits | `promo-config.ts:25-27`; `api/promo/redeem/route.ts:58-89` |
| NOWPayments | credit only on a `finished` status re-confirmed server-side; partial payments never credit; no refund path exists, so no claw-back is needed | `nowpayments.ts:400-491` |

## Platform cost inventory

Every cost the platform carries, grouped by what drives it. "Measured" means read from a bill or the dev usage log; "estimated" means arithmetic on verified inputs.

### Fixed monthly

| Item | Per month | Basis |
| --- | --- | --- |
| Hetzner cpx31 (one box: prod, staging, GlitchTip, legacy SillyTavern) | $20.49 plus about $0.60 for the IPv4 | measured, `hcloud` list price |
| Runpod network volume `char-vol`, 80 GB standard, US-IL-1 | $5.60 | measured, September bill |
| Domain | about $1 | docs |
| Cloudflare (CDN, Access, R2 under 10 GB), Resend under 3,000 emails, PostHog Cloud free tier, GlitchTip self-hosted, Discord, PhotoDNA | $0 | free tiers; R2 grows at $0.015 per GB-month, Resend $20 per 50,000 emails after the free tier |
| Total | about $28 | |

At 1,000 paying users the host needs resizing (the next Hetzner tier is cpx41 at $38.49) and R2 and Resend leave their free tiers; budget about $100 per month of fixed cost at that scale.

### Per-unit platform-paid (never billed to a user)

| Item | Unit cost | Trigger | Basis |
| --- | --- | --- | --- |
| `image_screen` | $0.0026 | every delivered render, including refused ones and retries | measured, 1,387 rows |
| `publish_screen` | $0.0014 per persona or character version; chat publishes screen up to `CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS` chunks of 16,000 characters at about $0.0033 each | every publish | measured for persona and character; chat chunk estimated |
| `card_screen` | $0.0023 typical; ceiling $0.15 for a 12-chunk card | every character import | measured and estimated |
| `studio_opener` | $0.0001 | once per studio session | measured |
| Catalog health probe | 1 token per backend per 24 hours, negligible | nightly | code |
| Dropped creator cards | $0.0025 per card | near-twin or failed cards in a deal | measured per call |
| Failed or timed-out build stage attempts | $0.003 to $0.01 per attempt | up to 3 attempts per stage, 12 stages | estimated |
| Refused or failed images | $0.0126 Venice, $0.02 to $0.15 Runpod, plus the screen | screen refusal, storage or provider error after render | measured |
| Stuck Runpod job | up to $0.46 | job that never completes, cancelled at 25 minutes | estimated from the GPU rate |
| Summariser or extraction on a zero-balance user | $0.0002 to $0.0007 per call | finding F5 | measured |
| Owner benchmarks (`prompt:ab`, `provider:survey`, evals, `task-live`) | $0.50 to $2 per `prompt:ab` run; cents per survey | when run | estimated; the OpenRouter account shows about $50 per month |

### Per new user

| Item | Cost | Notes |
| --- | --- | --- |
| Studio free first image grant | $0.08 to $0.10 of promo credit at today's pins (standard-tier price $0.03 plus the `studio_turn` hold headroom); dev grants in August were $0.0075 to $0.00875 under earlier pins | claimed on the first studio send, not at signup; spendable on any flow; the platform's real outlay is the provider cost of what it funds |
| Verification and welcome emails | $0.0008 for two emails once past Resend's free tier | |
| Signup bonus | $1.00 of promo credit per verified, onboarded person, expiring after 14 days; $200 campaign budget (shipped 2026-10-14, `signup_grant`, promotions.md §5.6) | the platform's real outlay is the provider cost of what it funds, and only the spent part; the unspent rest is clawed back at expiry |

### Liabilities, not costs

Prepaid balances are money owed to users, not revenue, until debited. Promo credit is platform-funded and shows as revenue in the margin sweep and the admin analytics when spent. Nothing tells the two apart per debit: the `promoFunded` stamp and the sweep's `promoFraction` were removed in the 2026-08-17 simplification (`billing-open-gaps.md` header), and `consumePromoRemaining` computes the promo share of each debit but `applyLedger` discards it. Platform-level promo granted and reversed totals are still reported (`wallet-analytics.ts`). **Update 2026-10-14:** the per-debit stamp is back (`meta.promoFundedMicro`) and `/admin/billing` subtracts it (cash margin); the realized-margin sweep still reads blended.

## Profit model and scenarios

The platform keeps about 58 cents of every dollar a user tops up, once the findings above are fixed. This is a model built from the measured unit costs; there is no usage history to calibrate how many users pay or how much.

### Contribution per top-up dollar

| Component | Per $1 topped up | Basis |
| --- | --- | --- |
| Provider cost of what the dollar buys | $0.333 | 3× cost-plus on every metered flow |
| Stripe fee | $0.05 to $0.08 | $12 to $25 packs; the higher figure includes international and FX surcharges |
| Platform-paid screens, openers, refunded failures, dropped cards | $0.01 to $0.02 | measured per-unit costs at a mix of chat, studio and creator use |
| Contribution | about $0.58 | |

What moves this number:

- Images on Runpod rows at sparse traffic: each render loses about $0.10 net, so 1,000 such images a month erase $100 of contribution. Venice images contribute $0.017 each (58%), in line with the rest.
- A USD payout account on the Stripe side, or a higher minimum pack, moves the fee line by 2 to 4 cents per dollar.
- Crypto top-ups via NOWPayments carry no card fee but a $15 minimum; the service fee is on the merchant side.
- Promo grants and the studio free image are spent at full provider cost with zero revenue; the realized margin sweep counts them as revenue and no longer reports a promo share, so compare against the platform promo granted and reversed totals until the per-debit split is restored.

### Break-even and scenarios

Fixed cost today is about $28 per month, so break-even is about $50 of monthly top-ups, four or five users on the $12 pack.

| Scenario (per month) | Top-ups | Contribution at 58% | Fixed | Profit |
| --- | --- | --- | --- | --- |
| 50 payers at $12 | $600 | $350 | $28 | about $320 |
| 200 payers at $15 | $3,000 | $1,740 | $40 | about $1,700 |
| 1,000 payers at $15 | $15,000 | $8,700 | $100 | about $8,600 |
| 1,000 payers at $15, half their images on Runpod at sparse traffic | $15,000 | $8,700 minus about $500 | $100 | about $8,100 |

What one user's dollar buys at today's prices, for sizing the packs:

| Activity | Units per $12 pack |
| --- | --- |
| Chat turns on the default model in a fresh chat | about 1,300 turns at $0.0092 |
| Chat turns in a 200,000-token chat | about 15 turns at $0.80 |
| Venice images (with a studio turn each) | about 340 images |
| Character builds | about 125 builds |
| Creator cards | 1,600 cards |

The largest unknowns, in order: payer conversion (the prod user base is 67 accounts with zero paid activity), spend per payer, the share of images routed to Runpod rows, and the average chat length, which decides whether a typical turn costs one cent or one dollar. The first month of real ledger data replaces every assumption here; the realized-margin sweep and `wallet_ledger` by `spend_category` are the queries to run.

## What a $1 million acquisition needs

About 1,900 paying customers at ordinary small-company multiples, with the real uncertainty in the multiple a buyer applies rather than in the per-user maths.

Inputs are the measured ones from this audit: about $15 of top-ups per paying user per month (the $12 studio pack plus a share of $25 packs), of which the platform keeps about 58 cents per dollar. Small software and consumer AI businesses sold on marketplaces such as Acquire.com typically change hands at 2 to 5 times annual revenue, or 3 to 5 times annual profit. Those multiples are approximate market ranges as of 2026, not figures verified for this niche.

| Buyer's multiple | Annual revenue needed | Monthly revenue | Paying customers at $15 per month |
| --- | --- | --- | --- |
| 5× revenue (strong growth story) | $200,000 | $16,700 | about 1,100 |
| 3× revenue (typical small SaaS) | $333,000 | $27,800 | about 1,850 |
| 2× revenue (adult-content discount) | $500,000 | $41,700 | about 2,800 |
| 4× annual profit (58% contribution, about $200 per month fixed) | $435,000 | $36,300 | about 2,400 |

In registered users, at a 5 to 10% payer conversion, that is roughly 20,000 to 55,000 sign-ups. Today the platform has 67 accounts and $0 of live revenue, so any valuation now is for the code and the catalog, not for a revenue multiple.

What pulls the multiple toward the low end for this platform:

- **Adult content** narrows the buyer pool and the payment processors willing to serve it; buyers price that risk in.
- **Prepaid wallets are a liability.** A buyer counts revenue when credit is consumed, not when it is topped up, and inherits every unspent balance.
- **Provider dependence.** The margin rests on OpenRouter and Venice prices the platform does not control, so a buyer discounts the 58% contribution.

What pushes it higher is the work this audit already recommends: fix the Runpod and build-settle leaks so the realized margin matches the 3× design, accumulate twelve months of ledger history showing retention and spend per payer, and attach a USD payout account so the fee line is clean.

## Not verified and open questions

- Stripe's exact international and currency-conversion rates on this Canadian account, and whether a USD payout account is attached. Read them in the Dashboard under Settings, Payments, then Pricing.
- Whether Venice bills a render the platform abandoned at its 90-second client timeout (no cancel endpoint exists). Measure with the Venice usage-history endpoint after a forced timeout.
- The Runpod busy-day cost per image: those days include benchmark renders that never wrote a `generated_image` row, so $0.018 to $0.023 is an upper bound. The single-render days ($0.116 and $0.147) are exact.
- NOWPayments: whether `is_fee_paid_by_user` is set on the account (the invoice code does not set it) and how an under-payment within tolerance is reported. Only a live invoice answers this.
- The image screen's vision token count was measured on 832×1216 renders; a different render size changes the $0.0026.
- The realized-margin sweep, the platform-COGS cap and the Discord billing webhook have never run against real traffic, because prod is on the July build. Their first real alerts will be the first real test of the alerting chain (`docs/operations/billing-open-gaps.md` O1).
- ~~Whether the seven positive prod wallets belong to the owner's own accounts or to real users.~~ Answered 2026-10-14: neither; all seven user ids are deleted accounts.
- The `wallet-went-negative` and `negative-margin` alerts are fire-and-forget; nothing confirms a human reads them.

## Recommended actions, in order

Before the managed key goes into production:

- [x] Zero or delete the seven positive prod wallets minted by test-mode events, and clean the 37 ghost negative wallets of deleted users (F4). Done 2026-10-14: all 44 belonged to deleted users (none of the 49 prod wallets has a live user); each zeroed with an `adjustment` ledger row (`source='admin'`, previous balance in `meta`), ledger now nets to $0. Pre-change dump: `/root/wallet-backup-20261014-020140.sql` on the prod host.
- [ ] Reject Stripe webhook events whose `livemode` disagrees with the key mode, in `src/lib/billing/stripe.ts` (F4). **Deferred 2026-10-13:** can't be tested end to end until the real (live) Stripe account is in use. Do it when live Stripe is set up, and before the managed key goes into prod. Only the live-key path needs live Stripe: the reject path (an event whose `livemode` disagrees with an `sk_test` key) can be tested now with the self-signed events `scripts/billing-tests.mjs` already sends.
- [x] Disable the two Runpod image rows in both encrypted image catalogs until traffic is dense, or reprice them above $0.03 with `costMicroPerImage` taken from the Runpod bill (F1). Done 2026-10-13, both catalogs; not yet deployed.
- [x] Fold the $0.0026 screen into every image row's `costMicroPerImage`, or downscale the image sent to the screen (F2). Done 2026-10-14 — priced in DYNAMICALLY (`screen-price.ts`, no catalog number) rather than typed into the rows; see F2.
- [x] Seed a resumed build's running cost from the reserve anchor, and sum failed and timed-out attempts when the provider reports a cost (F3). Done 2026-10-13: resume seeds from `readSettleAnchorCogs`; failed attempts summed when the provider priced them; timeouts stay unbilled (no figure exists); see F3.
- [x] Gate the manual memory routes on a positive balance and a rate bucket; move the summariser after the turn's reserve (F5). Done 2026-10-13: both routes refuse a managed user at or below $0 available (402) and share the `memory_manual` rate bucket (429). The summariser is balance-gated instead of moved, so no funded prompt changes and `prompt:ab` isn't needed. BYOK is never gated. See F5.
- [ ] Put a hard monthly spend limit on the prod OpenRouter key, as `docs/operations/deployment.md` requires; the dev keys already carry $3 per day and $5 per week caps.

Before announcing payments:

- [ ] Confirm the Stripe fee schedule on the Canadian account and attach a USD payout account if USD settlement avoids the conversion fee (F6).
- [ ] Tick the Stripe Radar rules and consider 3-D Secure on first top-ups; the current exposure is $500 per checkout, 10 per hour (`billing-open-gaps.md` B1, B3).
- [x] Net consumed bonus out of the deletion refund and key one-per-person promos on a durable identity (F7). Done 2026-10-13 (merged to `main`, not yet deployed): the refund nets the spent Stripe bonus so the claw-back ends at $0, and codes, the studio grant and first-top-up bonuses key on a keyed hash of the verified email; see F7.
- [ ] Verify the Discord billing webhook delivers in prod with the deployment §7 alert burst.
- [ ] Release a failed swept portrait's share of the build charge instead of keeping it behind one free retry (F9, `creator-build.ts`).
- [ ] Stop billing the summariser's empty-but-not-refused primary attempt when it escalates to the fallback (F9, `chat-summarisation.ts`).
- [ ] Admit a queued studio turn on the `studio_turn` hold plus the image price, not the image price alone, so a user with a few cents isn't parked for 24 hours (F9, `queue.ts`; the live turn gate in `turns.ts` has the same shape).
- [x] Separate promo-funded spend from cash revenue: stamp each debit with the promo share `consumePromoRemaining` already returns, then subtract it on the admin analytics page. **Done 2026-10-14** (`meta.promoFundedMicro`; `/admin/billing` margin is cash margin). Not done, by decision: the realized-margin sweep stays on the blended ratio.

After the first month of real traffic:

- [ ] Re-measure Runpod cost per image from the bill divided by delivered renders, per `image-model-pricing.md` §Runpod, and decide whether the rows can return — or, if Runpod stays retired, delete the `char-vol` volume ($5.60 per month) and the `char-images` endpoint.
- [ ] Read the realized-margin sweep, the platform promo granted and reversed totals, and the ledger by `spend_category`; replace every assumption in the profit model with ledger numbers.
- [ ] Optional: send the image screen a downscaled render (a 512-px thumbnail cuts its vision tokens roughly 4×), after a measured pass shows the classifier's verdicts don't change (F2).
- [ ] Update `docs/operations/platform-cost-breakdown.md`: one host, the Runpod volume, the measured screen cost, the Stripe account facts.
