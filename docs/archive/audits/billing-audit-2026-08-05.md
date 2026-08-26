# Billing / payment-system audit — 2026-08-05

> Deep audit of the payment system: accuracy, race conditions, double-spend,
> over/under-charging, provider-cost vs user-charge, and code quality. Every
> claim marked ✓ was verified by **executing** tests against the real dev
> Postgres and (for webhooks) a live isolated server with real Stripe
> test-mode events — not by reading code alone.

> **Follow-up:** everything found here (F1–F5) is now fixed; the remaining
> open items across pricing/billing/observability/safety live in the living
> ledger [`billing-open-gaps.md`](../../operations/billing-open-gaps.md).

## Verdict

The core money path is sound. Race conditions, double-spend, double-credit,
over/under-charging, and ledger drift are defended **by construction** (single
writer + row locks + DB unique constraints) and proven by the suites below.
Two findings are worth fixing (F1, F2); the rest are minor or accepted.

## What was verified by execution (all passing on this date)

| Suite | Proved |
|---|---|
| `test:billing:wallet` (57 ✓, real Postgres) | Concurrent distinct debits: no lost updates. Concurrent **same-refId** debits: exactly one applies — proves the partial unique index `(source, ref_id) WHERE ref_id IS NOT NULL` live. Negative-balance alerts fire. Ledger == balance after every scenario. |
| `test:billing:invariants` (15 ✓) | Property-based: `balance == Σ ledger` over random interleavings; clawback never over-claws in any order/duplication; reserve ≥ settle; integrity sweep catches a planted 1 µUSD drift. |
| `billing-tests.mjs` (43 ✓, live HTTP + Stripe test mode) | Forged signature → 400. Replayed `checkout.session.completed` → one credit. 5 concurrent credits → no lost update. Refund + chargeback clawback idempotent under replay. Non-USD refused. EFW auto-refund without double-claw. Missing-charge dispute alerts instead of vanishing. |
| `test:billing:reconcile` (20 ✓) | Leaked settles finished *exactly* from the durable anchor; in-flight streams never swept; un-metered holds released without charge. |
| `test:billing:pricing` (36 ✓), `:reserve` (8 ✓), `:fake` (19 ✓), timing/margin vitest (19 ✓), `test:concurrency` (10 ✓) | Commission single-seam; segment-safe price matching; reserve ≥ settle incl. reasoning blow-up + cross-tokenizer failover; compile-time `TTL < grace ≤ abandon`. |
| `npm run billing:integrity` (live dev DB) | Both real wallets reconcile exactly with their ledgers. |

## Why the architecture holds

- **One writer.** `src/lib/billing/wallet.ts` is the only module that writes
  `wallet_ledger` / `wallet.balance_micro` (grep-verified). Every mutation runs
  under `SELECT … FOR UPDATE` on the wallet row — gate checks, settles,
  credits, clawbacks are serialized per user; no double-spend window.
- **Reserve status flip + ledger debit share one transaction** — a crash can't
  charge without releasing or vice versa.
- **Idempotency is a DB constraint**, not app logic: partial unique
  `(source, ref_id)` makes webhook replays / duplicate settles structurally
  unable to double-apply.
- **Charge accuracy:** settle prefers provider-reported token counts (includes
  hidden reasoning tokens); charge = branded catalog price × real tokens;
  integer µUSD; reserve rounds up, settle rounds to nearest. The pad and the
  reasoning multiplier only ever widen the *hold*, never the charge.
- **Fire-and-forget settle is backstopped twice:** durable settle anchor
  (`recordSettleInputs`, awaited before the async debit) + 5-min advisory-locked
  reconcile loop + daily ledger-integrity scan — all ON by default in
  `src/instrumentation-node.ts`, fleet-safe.

## Findings (ranked)

### F1 — Async payment methods can pay without ever crediting — MEDIUM (conditional) — **FIXED 2026-08-05**

> `checkout.session.async_payment_succeeded` now credits through the same
> idempotent helper as `completed` (no double-credit: `completed` is `paid` only
> for sync methods); `async_payment_failed` alerts + marks the topup `failed`;
> `checkout.session.expired` closes stale rows. Verified in `billing-tests.mjs`
> TEST 3b. **Operator action:** subscribe the Dashboard webhook to the three new
> event types (operator backlog). Original finding below.

`src/lib/billing/stripe.ts` handles only `checkout.session.completed` and
requires `payment_status === "paid"`. Checkout is created without
`payment_method_types` (correct per Stripe best practice), so the **Dashboard**
decides which methods are offered. If any delayed-notification method is
enabled (ACH, Cash App in some flows, bank debits), the session completes with
`payment_status: "unpaid"` → `applied: false` **with no anomaly alert**, and the
later `checkout.session.async_payment_succeeded` is unhandled → **the user paid
and silently never gets credit**.

Fix (small): handle `checkout.session.async_payment_succeeded` through the same
credit path (event.id keying already makes it idempotent), and
`alertPaymentAnomaly` on `completed` + unpaid. Alternatively restrict Checkout
to instant methods via a payment-method configuration. Also unhandled:
`checkout.session.expired` — abandoned `payment_topup` rows sit at `"created"`
forever (cosmetic).

**First step: check the production Stripe Dashboard → Settings → Payment
methods to see whether this is live or theoretical.**

### F2 — Nothing enforces or alerts on charge ≥ provider cost — MEDIUM (operational) — **FIXED 2026-08-05**

> **Fixed** in two layers: a runtime `negative-margin` payment anomaly in
> `applyLedger` (`src/lib/billing/wallet.ts`, fires when `meta.baseCostMicro`
> exceeds the debited amount; tested in `billing-wallet-tests.ts`), and a
> deploy-time margin check in `scripts/check-catalog.mjs` (exit 1 when a branded
> price sits below a backend's declared or OpenRouter-published cost). The check's
> first live run immediately caught a real case: **char-screen priced $0.30/M
> output vs $0.75/M backend cost** — repriced same day to $0.50/$1.50 (≈2× the
> live OpenRouter cost, the house rule; platform-paid model, no user impact).
> All five catalog models verified against live OpenRouter pricing; `check:catalog`
> green. Original finding below for the record.

"Am I paying the source more than I charged?" is *observable* but not
*guarded*: per-turn margin is recorded (`baseCostMicro` in ledger meta) and
summed in admin dashboards (`margin-sql.ts`), but neither `check:catalog` nor
`char-health.ts` validates branded price ≥ backend cost, and there is no
negative-margin payment anomaly. An admin typo pricing a model below its
backend rate loses money on every turn until someone opens the dashboard.

Fix (few lines): in `settleTurn`/`settleMeteredTurn`, when
`baseCostMicro > actualMicro`, fire `alertPaymentAnomaly("negative-margin", …)`.
Optionally add a price-vs-declared-cost check to `check:catalog`. Note: the
live catalog declares `cost` on only one backend; the rest use
provider-reported cost (fine) or the estimate table.

### F3 — Margin analytics silently incomplete — LOW — **PARTIALLY FIXED 2026-08-05**

> Wand-task settles now persist `baseCostMicro`/`baseCostEstimated` (drift-guarded
> in `task-exec-tests.ts`), so llm_task debits are in margin analytics and covered
> by the negative-margin anomaly. Image debits still omit COGS (static measured
> cost, not per-call) — tracked with the wider visibility gaps in
> `ai-spend-tracking.md` (G2). Original finding below.

The `margin-sql.ts` comment "every debit producer sets baseCostMicro today" is
stale. Verified: the prompt-task executor's settle meta (`kind: "llm_task"`,
`src/lib/prompts/task-executor.ts`) and the image settle meta
(`src/lib/images/generate.ts`) omit `baseCostMicro`. Both legs exclude those
rows consistently (margin isn't *wrong*), but wand-generation and image revenue
are invisible to margin dashboards.

### F4 — Task-executor settle has no durable anchor — LOW — **FIXED 2026-08-05**

> `task-executor.ts` now writes `recordSettleInputs` (awaited) before the settle,
> matching chat/images — a failed settle is finished exactly by the reconciler
> instead of released uncharged. Original finding below.

Unlike chat and images, `task-executor.ts` (~line 493) calls `settleTurn`
without `recordSettleInputs` first. Its settle is awaited (narrower window than
chat's fire-and-forget), but if that call fails the reconciler finds a
cost-less hold and releases it → one free generation. Bounded, logged; the
anchor pattern is two lines away.

### F5 — Minor — **top-up cap FIXED 2026-08-05**

- ~~No server-side **maximum** on top-up amounts~~ — **fixed**: $500/top-up cap,
  single-sourced in `src/lib/billing/topup-limits.ts` (server gate + client
  form derive from the same constants). Verified in `billing-tests.mjs` TEST 2.
- Top-up double-click throttle is in-process only (fine single-instance,
  documented as such in the route).
- Restricted Stripe key (`rk_`) + IP allowlist — already in the operator
  backlog; still worth doing.

## Known, documented, accepted residual risks (bounds verified real)

- A reasoning turn can exceed its hold once before the gate locks; settle stays
  exact; `settle-exceeds-reserve` alerts.
- A stream > 10 min (RESERVE_TTL) can have its hold expired by a concurrent
  reserve → one bounded negative dip.
- Summariser / extraction debits are ungated riders (bounded negative,
  idempotent on their refIds).
- `recordUsage` is best-effort — feeds analytics only, never billing.

## Not verified (honest gaps)

- `billing-realchat-verify.mjs` (spends real OpenRouter credit) — not run; it
  remains the documented ship-gate for the real-provider path.
- Production Stripe Dashboard payment-method config (decides whether F1 is
  live).
- Admin comp-credit HTTP test (no `CHAR_ADMIN_EMAIL` set) and metered-inference
  HTTP test (server not booted with `CHAR_FAKE_INFERENCE`) — both skipped
  loudly; the DB-level suites cover those paths.
