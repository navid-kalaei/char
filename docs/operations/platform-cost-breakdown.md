# Platform cost breakdown — what running Char costs, per unit and per month

*Snapshot 2026-08-24. Every number cites its source; when a source moves, update
this file. For "which surfaces burn provider money and are they charged", see
[`ai-spend-tracking.md`](ai-spend-tracking.md) — this doc is the dollar view.*

The pricing rule behind everything user-billed: **sell = `MARGIN_TARGET` (3×,
since 2026-08-16) × measured provider cost** — `src/lib/billing/margin-policy.ts`.
So user-paid COGS comes back with ~67% gross margin; the buckets below are what
we pay.

---

## 1. Inference COGS — OpenRouter (user-paid, recovered at 3×)

Source: `data/char-models.yaml` (prices + pinned `backends[].cost`). Per million
tokens, in / out:

| Model | We pay | We charge |
|---|---|---|
| char-deep-0813 **(default)** | $0.66 / $1.98 | $2.00 / $6.00 |
| char-deep (0423) | $1.30 / $2.60 | $3.90 / $7.80 |
| char-flash (0423) | $0.13 / $0.28 | $0.40 / $0.90 |
| char-flash-0731 | $0.14 / $0.28 | $0.50 / $0.90 |
| char-v32 | $0.29 / $0.43 | $0.90 / $1.30 |
| char-glm | $0.75 / $3.15 | $2.30 / $9.50 |
| char-minimax | $0.30 / $1.20 | $0.90 / $3.60 |
| char-mimo | $0.14 / $0.28 | $0.50 / $0.90 |
| char-mimo-pro | $0.435 / $0.87 | $1.40 / $2.70 |
| char-magnum | $3.00 / $5.00 | $9.00 / $15.00 |
| char-prime, char-rp | ~$0.80 / $1.60 | $2.40 / $4.80 |
| char-aion3 | $3.00 / $6.00 | $9.00 / $18.00 |
| char-aion3-mini | $0.70 / $1.40 | $2.10 / $4.20 |
| char-saga | ~$0.67 / $0.77 | $2.00 / $2.30 |
| char-cydonia | ~$0.30 / $0.50 | $0.90 / $1.50 |
| char-hermes | ~$0.13 / $0.40 | $0.40 / $1.20 |
| char-extract (memory) | $0.05 / $0.08 | $0.20 / $0.30 |
| char-concept (creator) | $0.77 / $2.56 | $1.50 / $9.50 |
| char-screen (vision critic) | **$0.80** / $1.00 | $0.80 / $2.30 |

*"We pay" is the UNDISCOUNTED list rate of the worst host each model is pinned
to (2026-08-25) — not the discounted rate, because discounts lapse and a price
has to hold for weeks (`margin-policy.ts`).*

- A typical char-prime turn measures ≈ **$0.007 charged** (~$0.0023 cost) —
  `creator-build-benchmark-2026-08-18.md`.
- Memory summariser + extractor are extra background calls per turn but are
  **metered to the user, co-gated with the reply** — margin-positive, not
  overhead (`memory-cost-and-combined-pass.md`).
- ⚠ char-screen's input leg is at **1.00× break-even** since OpenRouter's
  2026-08-14 price jump, and screens are platform-paid (bucket 3) — open
  decision in `char-screen-margin-2026-08-17.md`.
- ⚠ char-deep-0813 (the default since 2026-08-25) keeps `allow_fallbacks` on so
  the default model cannot go down, and its hosts are bimodal: the two preferred
  hosts cost $0.66/$1.98, the other thirteen $1.32–$1.45 / $3.96–$4.36. A turn
  served off that wall during an outage of both preferred hosts earns ~**1.38×**
  — profitable, but under the warn band. `check:catalog` cannot see this (it
  compares against the single declared `cost`, not the reachable host set) and
  the per-debit negative-margin anomaly will not fire at 1.38×; the **daily
  realized-margin sweep** is the thing that would surface it. Remedy if it does:
  reprice to $4.00 / $11.90.
- Refresh: `npm run catalog:reprice -- <catalog> ` previews against live
  OpenRouter list; `scripts/check-catalog.mjs` warns under `MARGIN_WARN` (2×)
  on every deploy.

## 2. Image COGS — Novita (user-paid, 3×)

Source: measured 2026-08-03, `image-model-pricing.md` + `data/image-models.yaml`.
Billing depends on **step count only** across our roster:

| Tier | We pay / image | We charge |
|---|---|---|
| Quality (28–32 steps, all styles) | $0.005 | $0.015 |
| Quick (6-step Lightning) | $0.00125 | $0.00375 |

Novita publishes no price for this API — re-measure per the protocol in
`image-model-pricing.md` rather than trusting anything listed.

## 3. Platform-paid COGS (billed to nobody — pure overhead)

Alarmed at **$10/day** (`PLATFORM_COGS_DAILY_CAP_MICRO`,
`src/lib/billing/margin-policy.ts`).

| Item | Cost | Notes |
|---|---|---|
| Safety screens (char-screen: `image_screen`, `publish_screen`) | ~$0.001–0.002 per screened item | Input-heavy, input leg at break-even (see bucket 1 ⚠); scales with image + publish volume |
| Studio free-first-image grant | ~$0.02 per new user | One standard image price + $0.005 headroom (`src/lib/billing/promo/studio-free-grant.ts`) |
| Studio LLM opener | fraction of a cent per session | Platform-paid pattern, studio slice 5 |
| Promo grants | operator-controlled | Caps: $100 max grant, $5 custom-code (`promo-config.ts`) |

## 4. Payment rails

| Rail | Fee | Effective bite |
|---|---|---|
| Stripe | ~2.9% + $0.30 per top-up | ~5.9% at a $10 top-up; **~17.9% at the $2 minimum** |
| NOWPayments crypto | fixed network/processor fees | Why its minimum is $15 (`src/lib/billing/payment-providers.ts`) |

## 5. Fixed monthly infra

| Item | ~Cost/mo | Notes |
|---|---|---|
| Prod Hetzner host (8 GB RAM floor) | ~$16 | App + Postgres + GlitchTip on one box; 6 GB proven too small (`deployment.md` §resource sizing) |
| Staging host | ~$16 | Second box: own R2 bucket, Resend sender, Stripe test keys |
| Cloudflare R2 (image bytes) | $0–5 | 10 GB free then $0.015/GB-mo, zero egress; grows with the gallery |
| Resend email | $0–20 | Free to 3k emails/mo |
| Cloudflare CDN/Access, GlitchTip | $0 | Free tier / self-hosted |
| Domain | ~$1 | |

**Fixed total today: ~$35–60/mo.** Not a cost but a cap: the
`OPENROUTER_MANAGED_KEY` must carry a hard monthly spend limit in the
OpenRouter dashboard (`deployment.md`) — the wallet caps each user, nothing
else caps the aggregate bill.

---

## Unit-economics summary (assumption-flagged)

With the 3× rule, per **paying** user at $10/mo spend: ~$3.33 provider COGS +
~$0.59 Stripe → **~$6.08 contribution**. At an assumed 10% payer conversion and
~$0.20/registered-user/mo of bucket-3 overhead: **~$0.40 net per registered
user per month**, minus fixed costs → break-even around **~150 registered
users**. Conversion and spend-per-payer are guesses to replace with ledger
data; the COGS and fee numbers above are measured/coded.

## Maintenance triggers — update this file when…

- `MARGIN_TARGET` / `MARGIN_WARN` / `PLATFORM_COGS_DAILY_CAP_MICRO` change
  (`margin-policy.ts`).
- A catalog reprice or backend swap lands (`data/*-models*.yaml`) — especially
  the open char-screen decision.
- Novita costs are re-measured (`image-model-pricing.md` protocol).
- Top-up minimums or rails change (`payment-providers.ts`).
- Hosting changes (prod swap, bigger box, paid Cloudflare tier).
