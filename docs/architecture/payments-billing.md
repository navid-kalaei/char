# Feature Reference — Payments & Metered Billing

> Planning prompt + decisions for char's prepaid credit wallet. Hand this to a
> planning agent (it produces a PLAN, not code) or use it as the spec of record.

> **Now implemented.** For the built reserve/settle mechanics (pre-flight reserve
> gate, reasoning-model reserve multiplier, exact-cost settle) see
> [`./billing-reserve-and-reasoning.md`](./billing-reserve-and-reasoning.md). The
> "Planning Prompt" section below is the original historical spec; where its stack
> notes disagree with today's code, the code is truth (this app now runs on
> **Next.js 16** with **Drizzle ORM** + numbered migrations, not raw SQL).

## Decisions (locked)

- **Model:** prepaid credit wallet, metered per token. User adds a card, tops up
  with real money (**$10.00 minimum**), and is debited as they consume tokens.
- **Pricing:** matches OpenRouter's published per-model rates (separate
  prompt-token and completion-token rates per model).
- **Commission:** a single **global** percentage on top of OpenRouter cost, uniform
  for all users. **0% for now** (effective price == OpenRouter exactly). Lives in
  exactly ONE place so it's trivial to change later.
- **Providers:** lean on Better Auth's official Stripe integration
  (`@better-auth/stripe`) for the Stripe side; PayPal hand-rolled behind the same
  internal seam. Providers are only funding sources for the wallet — they are NOT
  charged per inference.
- **Source of truth:** wallet balance in our DB decides "can this user run inference."
- **Pre-flight reserve gate (decided):** before a turn starts, estimate its MAXIMUM
  possible cost for that model and BLOCK the request if `balance < maxCost`. This is
  per-model (expensive model + big output cap ⇒ higher required minimum), mirrors
  OpenRouter's own up-front rejection, and guarantees a started stream can always finish.
  Debit the ACTUAL cost after the turn and release the unused reserve.
  - **Reasoning models:** these bill hidden reasoning tokens as completion **beyond
    `max_tokens`** (often 2–5× the visible output), so the reserve sized from the
    visible cap under-covers them. Each catalog model carries an optional
    `reasoningReserveMultiplier` that widens the reserved completion (the HOLD only —
    never the charge; the settle is always the exact branded cost for real tokens).
    Full model + tuning reference: **[`./billing-reserve-and-reasoning.md`](./billing-reserve-and-reasoning.md)**.
  - **Proactive UX notice (not a second enforcement point):** on a fresh/empty
    chat, `resolveChatCreditGate()` (`src/lib/billing/chat-billing.ts`) runs a cheap,
    ADVISORY check — managed connection, no usable BYOK connection anywhere
    (active or saved profile), and balance short of a conservative nominal-floor
    turn cost — to show an upfront "add credit or connect your own key" notice
    before the user types. It never blocks a send; `reserveTurn` above remains
    the sole authority, so a race (balance changes between page load and send)
    still falls through to the normal 402 `insufficient_credit` path.

---

## The two "cost" numbers are deliberately different (not a bug)

The admin UI shows two money figures that will **never** reconcile, and forcing
them to agree would be wrong. They answer different questions:

- **`usage_event.cost_usd`** (Admin → Analytics, "Inference cost") is an
  **observability** figure covering **EVERY inference, including BYOK** — the
  usage log records a row whatever connection served the turn (`src/lib/billing/usage-log.ts`;
  a catalog turn logs the branded model under provider `char`, BYOK logs the real
  source). Since 2026-08-05 (spend-tracking G1/G3) that is literally every managed
  call: wand/prompt tasks record `kind='task'` and the image/publish content
  screens record `kind='screen'` (no screen ever gets a wallet row of its own;
  the publish/card screens are platform-paid and this row is their only cost
  trace, while the image screen's share is priced into the image and its actual
  cost also lands in the image debit's `baseCostMicro` — `src/lib/images/screen-price.ts`,
  2026-10-14), alongside `chat`/`summary`/`extraction`.
  For a managed call it holds char's **provider COGS** (the provider's own
  reported cost when we get one, else our market-rate estimate from
  `src/lib/billing/usage-pricing.ts`) — never the branded charge; for a BYOK turn it holds
  **the user's own spend**, money char never touched. Writes are best-effort —
  `recordUsage` never throws, so a row can be missing.
- **`wallet_ledger` debits** (Admin → Billing, "Spent (revenue)") are
  **money**: the branded all-in charge (COGS + commission) actually debited from a
  user's prepaid balance. `settleMeteredTurn` is a documented **no-op for BYOK**
  (`src/lib/billing/chat-billing.ts`), so BYOK contributes **nothing** here. This is char's
  revenue; `providerCostUsd` on the same ledger row is what we paid, and the gap is
  margin.

So Analytics ≥ Billing structurally, and the gap tracks **BYOK adoption** (plus the
estimate error on unpriced models and any dropped best-effort write) — it is not a
drift signal. **Do not add reconciliation logic between them, and do not alert on
their delta.** If you need "what did char earn/spend on inference", read the wallet
ledger (Billing); if you need "how much inference is happening across the whole
platform", read `usage_event` (Analytics).

---

## Planning Prompt

```
You are planning a payments + billing feature for "char" — a Next.js 16 (App Router,
TypeScript) AI character-chat app. DO NOT write implementation code yet. Produce a
complete, reviewable implementation PLAN. Enter plan mode and present it for my approval
before any code is written.

## The billing model (decided — build to this)
A PREPAID CREDIT WALLET, metered per token:
- A user adds a credit card and tops up their wallet with real money. MINIMUM top-up is
  $10.00. Funds become a credit balance held in OUR database.
- As the user runs inference, we DEBIT their wallet by the cost of the tokens consumed.
- Per-model pricing: different models cost different amounts. Pricing MUST MATCH OpenRouter's
  published per-model rates (separate prompt-token and completion-token rates per model).
- COMMISSION: a single GLOBAL commission percentage applied on top of the OpenRouter cost,
  uniform across ALL users. For now it is 0% (so effective price == OpenRouter exactly).
  In future I will raise it. It MUST live in exactly ONE place and be trivial to change —
  one config value, read everywhere through one pricing function. No commission math
  duplicated across the codebase.
- Wallet balance in OUR DB is the source of truth for "can this user run inference."
- Payment providers (Stripe + PayPal) are ONLY funding sources that add money to the wallet.
  They are NOT charged per inference. Metering happens internally against the wallet.

## Providers

> **Superseded by the shipped code.** The recommendations below were the
> planning brief; the implementation rejected both (@better-auth/stripe is
> subscription-shaped — we use the raw `stripe` SDK; PayPal was never built).
> The live design is the payment-provider registry
> (`src/lib/billing/payment-providers.ts` + `payment-providers-server.ts`) and
> the "Adding a payment provider" runbook in
> `billing-reserve-and-reasoning.md` §9.

- Use Better Auth's official Stripe integration (@better-auth/stripe) for the Stripe side
  (card storage + top-up payments) — we are already on Better Auth ^1.6.13. Justify exactly
  which Better Auth primitives you use vs. what you hand-roll.
- PayPal as a second funding source for top-ups (no Better Auth plugin exists — hand-rolled
  behind the same internal seam). Both providers fund the same wallet via the same internal
  "credit the wallet" path.

## Stack you MUST conform to (read these before planning)
- Next.js 16 App Router. API routes in src/app/api/* (see existing: auth, usage, admin,
  settings, connection). Server route handlers, no separate backend.
- Auth: Better Auth ^1.6.13 (src/lib/auth/auth.ts), admin plugin. App data is Postgres
  via **Drizzle ORM** (`src/db/schema/*`, the scoped `db` client), with numbered Drizzle
  migrations in `migrations/` (`0000_baseline.sql` … `0015`) applied at boot. Better Auth
  owns its own tables (created by `@better-auth/cli migrate`, not Drizzle).
- IDENTITY INVARIANT (critical): the ONLY thing that scopes a user's data is the verified
  session.user.id (current-user.ts). NEVER take userId from request body/params. Every
  wallet row, ledger entry, and webhook reconciliation maps to that verified id.
- REUSE the existing usage system — this is the heart of metering:
  - src/lib/usage-log.ts + usage-pricing.ts already track per-inference token usage and cost.
  - Per the usage-cost-accuracy work, we already capture PROVIDER-REPORTED usage
    (stream_options.include_usage for streams, usage object for non-stream); the wallet debit
    MUST use provider-reported token counts when available, falling back to the estimator
    only when they're absent. Do not re-invent token counting.
  - The plan should make usage-pricing.ts the single home of per-model rates + the commission
    multiplier, and have the wallet debit flow through it.
- Admin: /admin + the `app_settings` Postgres table (JSONB doc-store) + readEffectiveSettings for instance-wide config.
  The global commission % and (if applicable) the OpenRouter price-table refresh belong in
  the admin/settings layer so they're changeable without a deploy. Admin also needs to view a
  user's balance + ledger and comp/refund credit.
- Email: Resend (src/lib/email/*) for receipts and low-balance notices.
- Analytics: PostHog — emit funnel events (topup_started, topup_succeeded, balance_low,
  balance_exhausted).
- Errors: upstream-error.ts classifier + ERROR_MARKER convention — never leak raw provider
  error bodies to the browser; new payment routes classify+log the same way.
- Secrets: write-only server-side, mirroring the existing connection/BYOK secret model.
  Stripe/PayPal keys never reach the client. Sandbox/test keys vs live keys.

## The plan must cover
1. **Pricing source of truth**: how we obtain and keep OpenRouter per-model rates current
   (synced table vs. hardcoded snapshot vs. live fetch) — recommend one, with how staleness
   is detected and how an unknown/new model is handled (fail safe: refuse rather than charge
   $0 or guess). Define the ONE pricing function: cost(model, promptTokens, completionTokens)
   = openRouterRate × tokens × (1 + commission). Show where commission lives and how I change it.
2. **Data model** (Drizzle schema + a numbered migration, matching the existing `migrations/` style):
   - wallet/balance per user (keyed to session.user.id),
   - an append-only LEDGER (every credit from a top-up and every debit from an inference;
     balance is derived/checkable from the ledger — prove it can't drift),
   - topup/payment records, provider_customer_id mappings, webhook_events (idempotency+audit).
   - Money stored in integer minor units (cents / micro-dollars) — pick one and justify;
     never floats. Specify rounding rules for sub-cent per-token costs.
3. **Top-up flow** (Stripe + PayPal): server-created sessions/orders with server-side amounts
   (never client amounts), $2 minimum enforced server-side (lowered from $10 for the Studio's dollar packs, 2026-08-10), UX states end to end, both
   providers on one friendly funding surface, mobile-first.
4. **Metering / debit flow** with a PRE-FLIGHT RESERVE GATE (decided design):
   - PRE-FLIGHT: before starting a turn, estimate its MAXIMUM possible cost =
     promptTokens × model.promptRate + maxCompletionTokens × model.completionRate × (1 +
     commission), where promptTokens comes from the tokenizer and maxCompletionTokens is the
     request's max_tokens cap (or the model's max output if uncapped). If
     `balance < maxCost`, BLOCK the request before it starts and return a clear
     "insufficient credit, add funds" state — do NOT begin streaming. This is inherently
     per-model: an expensive model with a large output cap requires a higher minimum balance
     than a cheap one (the behaviour seen in OpenRouter / OpenWebUI).
   - RESERVE: hold the estimated maxCost against the balance for the duration of the turn so
     concurrent turns can't double-spend it.
   - SETTLE: after the turn, debit the ACTUAL cost from provider-reported usage and RELEASE
     the unused portion of the reserve back to available balance. Because we reserved the
     ceiling up front, a started stream can always finish — no mid-stream cut-off, no
     meaningful negative balance.
   - Optionally layer a small flat floor (e.g. block below $0.X) on top as a buffer — note it
     but the accurate reserve check is the primary gate.
   - Handle concurrent inferences double-spending the same balance via atomic reserve/debit
     (row locking on the wallet, available = balance − outstanding reserves).
5. **Webhooks as source of truth for top-ups**: signature verification (both providers),
   idempotency via webhook_events dedupe, event set (payment succeeded/failed, refund,
   dispute/chargeback), and crediting the wallet ONLY on settled funds. Out-of-order/replayed
   events. Chargeback → claw back wallet credit (and handle if already spent).
6. **Accuracy invariants** (state them explicitly and test them):
   - wallet balance == sum(credits) − sum(debits) at all times,
   - no inference is served without sufficient (or reserved) balance,
   - no top-up grants credit without settled funds,
   - effective charge == OpenRouter rate × tokens × (1 + commission), to the defined rounding.
7. **Failure & edge cases**: tab closed mid-topup, webhook before redirect, duplicate top-up
   clicks, refund to wallet, partial refund, currency (assume USD — confirm), card declined,
   PayPal pending/echeck, price-table updated mid-session, model with no known price.
8. **Security review**: STRIDE pass on the money path — no client-trusted amounts, webhook
   signature + replay protection, idempotency keys, authz on every route, atomic ledger writes,
   PCI scope (provider-hosted card entry only — confirm we never touch raw PAN), rate limiting
   on top-up + balance endpoints.

## TESTING IS A FIRST-CLASS DELIVERABLE — specify, don't hand-wave:
- No real charges: Stripe test mode + `stripe` CLI webhook fixtures, PayPal Sandbox. Wire for
  local + CI.
- Pricing tests: cost() matches OpenRouter rates for a spread of models with DIFFERENT
  prompt/completion rates; commission=0% is exact; flipping commission to e.g. 10% changes
  every model's effective price correctly and in only that one place; rounding is correct and
  never under/over-charges systematically.
- Ledger/accuracy tests: balance == credits − debits after random interleavings; concurrent
  debits can't double-spend (race test); balance never silently goes wrong.
- Pre-flight reserve gate tests: request is BLOCKED before streaming when
  `balance < estimatedMaxCost`; the SAME balance is blocked on an expensive model but allowed
  on a cheap one (per-model floor); an uncapped max_tokens request reserves the model's max
  output and blocks accordingly; after a turn the actual cost is debited and the unused
  reserve is RELEASED (available balance restored); concurrent turns can't both reserve the
  same funds.
- Webhook tests: valid/invalid/expired signatures; same event twice → one credit (idempotency);
  out-of-order delivery; refund and chargeback claw-back (including when funds already spent).
- Integration: full top-up → webhook → balance credited for BOTH providers; full inference →
  provider-reported usage → correct debit; insufficient-balance block; declined card.
- Follow the repo's harness conventions (node scripts/*-tests.mjs like test:context /
  test:personas, isolated test user, mock/sandbox providers). Propose `npm run test:billing`.
- Define the ship gate: which tests MUST pass before this can go live.

## Output format
Plan doc: recommended architecture (pricing function + commission seam + DDL + provider
abstraction) → phased steps → full test plan → security checklist → open risks. Call out
every place a wrong decision could over/under-charge a user or grant unpaid usage. Recommend
the smallest first shippable slice (suggest: Stripe-only top-up + metered debit + 0% commission,
PayPal deferred) and what to defer.
```

---

## Open questions to resolve during planning

- ~~Mid-stream balance exhaustion~~ — **DECIDED**: pre-flight reserve gate (estimate max cost
  → block before start if `balance < maxCost` → reserve the ceiling → debit actual after →
  release unused reserve). See the Decisions section and item #4 of the prompt.
- **OpenRouter price syncing** — periodic sync of their rate table vs. a hardcoded snapshot
  bumped manually. Unknown/new model must fail safe (refuse, don't charge $0).
- **Currency** — assume USD unless confirmed otherwise.
- **First shippable slice** — suggested: Stripe-only top-up + metered debit + 0% commission;
  PayPal deferred.
