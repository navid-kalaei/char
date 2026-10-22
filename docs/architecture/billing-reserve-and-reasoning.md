# Billing — reserve/settle model, reasoning reserve, and reliability safeguards

> **Status:** Implemented (2026-06-26). Reference for the managed-inference money
> path: how a turn is pre-authorized (reserved) and charged (settled), the
> per-model **reasoning reserve multiplier**, and the webhook/alerting safeguards.
> Scope: **managed (Char-catalog) turns only** — BYOK turns do zero wallet writes.

---

## 1. The two-step money path

Every managed turn moves money in two steps against the prepaid µUSD wallet
(`src/lib/billing/wallet.ts`, orchestrated by `src/lib/billing/chat-billing.ts`):

1. **Reserve** — *before* the turn. A temporary **hold** on the user's available
   credit, sized to the turn's estimated maximum cost. If the hold exceeds
   available credit the turn is refused with `402 insufficient_credit` **before any
   provider call**. (`reserveTurn` → `reserveForTurn`.)
2. **Settle** — *after* the stream finishes. The **actual debit** =
   `branded price × the provider's REAL token counts`. The unused part of the hold
   is released. (`settleMeteredTurn` → `settleTurn`.)

```
available credit ──reserve(hold)──▶ turn runs ──settle(debit actual)──▶ release the rest
                   ▲ gate: refuse if hold > available
```

**Key invariant the design aims for:** `reserve ≥ settle` for a turn, so the gate
never authorizes less than the eventual charge. Section 2 explains how the reserve
is sized to hold this; Section 4 covers the one case (reasoning models) that needs
the multiplier.

---

## 2. How the reserve is sized

`reserveTurn` (`src/lib/billing/chat-billing.ts`) computes the hold from three pieces:

```ts
// prompt tokens: estimated with the REAL backend model's tokenizer (preloaded),
// NOT the branded id (which has no tokenizer → char/4 undercounts dense text).
const realModel = charModel.backends[0]?.model ?? charModel.id;
await preloadTokenizer(realModel);
const estPrompt = estimateMessagesTokens(messages, realModel);

// completion tokens: the cap, widened for reasoning models (see §4).
const reserveCompletion = Math.ceil(effMaxTokens * reasoningReserveMultiplier);

// hold = the padded estimate (usage-pricing reserveMicro: quote × RESERVE_PAD)
// × PRICE_CEILING_FACTOR — the most a cost-plus turn can be charged
// (cost-plus.ts managedReserveMicro).
const maxCostMicro = managedReserveMicro(charModel.price, estPrompt, reserveCompletion);
```

- **Where `effMaxTokens` comes from (2026-09-03): `resolveReplyCap`**
  (`src/lib/billing/reply-cap.ts`) — the ONE resolver every consumer uses (the chat
  route, the credit gate, the token readout, the on-demand extractor). It turns the
  user's reply length into two numbers that are deliberately different:
  - `visible` — what the user asked for: the composer's reply reserve and the hold's
    `effMaxTokens` (reserveTurn multiplies it by the reasoning multiplier ITSELF, so it
    is never handed `provider`). Precedence: the chat's `replyTokensOverride` (⋯ menu →
    "Reply length…") → `connection.maxTokens` (Settings → Connection). Bounded by the
    `maxContextTokens` budget, the model's real output limit when known, and the
    platform ceiling `REPLY_TOKENS_CEILING` (16 384, `prompts/context-budget.ts`).
  - `provider` — the `max_tokens` the model is sent: `visible` widened by the same
    `reasoningReserveMultiplier` the hold uses (`reasoningOutputCap`), clamped to the
    model's output limit. This is what stopped a reasoning model's hidden thinking
    from eating the visible reply (255 of a 300 cap went to DeepSeek's reasoning; the
    reply was cut mid-sentence and then trimmed away).
  - `0` = **model max**: the model's real `max_completion_tokens` (cached OpenRouter
    caps, min across catalog backends; BYOK caps otherwise), bounded by the ceiling.
    Never truly uncapped — the hold and a looping reply stay bounded.
  - Default is `DEFAULT_REPLY_TOKENS` (`0` = model max, since 2026-09-03; was 1024)
    for NEW users; migration `0087` moved EXISTING users (and their saved
    connection profiles) to `0` too on 2026-09-12, because the seed only ever
    reached rows that lacked the field — per-chat overrides were left alone.
    `CHAR_DEFAULT_MAX_TOKENS`
    seeds it (blank = code default, and it is now blank in every env file;
    `check:env` rejects values above the ceiling) and
    `test:context-budget` fails if compose or `.env.production.example` reintroduce a
    literal. Unit: `reply-cap.test.ts`; store + isolation: `test:chat-store`; HTTP:
    `test:e2e:smoke` ("Reply length" block).
- **Real-tokenizer prompt estimate** — the settle uses the provider's real token
  count; estimating the reserve with the same tokenizer keeps the two aligned.
  (The branded catalog id, e.g. `char-prime`, resolves to no tokenizer, so without
  this the reserve fell back to the char/4 heuristic and undercounted CJK/code.)
- **`RESERVE_PAD = 1.3`** (`usage-pricing.ts`, the ONE constant chat, tasks and
  the studio grant share) — a flat 30% margin on the whole estimate. Absorbs two real-world drifts: a failover backend whose tokenizer
  counts differently (measured: llama3 ≈ +24% vs tiktoken on dense text), and a
  provider that bills slightly more than our counts.
- **`reasoningReserveMultiplier`** — widens the reserved *completion* for reasoning
  models (see §4). Default `1` (no change).

> Pricing is integer µUSD (`MICRO_PER_USD = 1_000_000`). Reserve rounds **up**
> (`toMicroCeil`) so it never under-holds; settle rounds to nearest. "Decision B":
> the branded catalog price is the all-in price — the commission multiplier is
> **not** stacked on managed turns (`commissionPercent = 0`).

---

## 3. What the user is charged (vs held)

**The hold and the charge are different things.** The multiplier and the pad change
only the **hold**; they never change what the user pays.

- **Charge (settle):** always `branded price × the provider's real prompt+completion
  tokens`. Exact. Independent of which backend served (failover-safe). The COGS
  (`baseCostMicro`, the provider's own cost) is recorded in the ledger meta for
  margin analytics.
- **Hold (reserve):** a temporary pre-authorization, released down to the actual
  charge at settle. Its only user-visible effect is **how much available credit a
  turn needs to start** (and therefore when the `402` gate trips).

---

## 4. The reasoning reserve multiplier

### The problem

A **reasoning model** emits hidden reasoning tokens that the provider **bills as
completion tokens, beyond `max_tokens`**. Confirmed on a real turn: with the cap at
256, the model billed **512** completion tokens; with the cap at 40 on a complex
prompt it billed **80** (≈2×). A simple prompt at the same cap billed within the cap
— reasoning is triggered by task complexity.

Because the reserve sizes completion from the visible cap (`effMaxTokens`), it
**under-covered** reasoning turns: the hold was smaller than the eventual charge, so
the gate authorized less than the turn cost. Not an over-charge (the user still pays
exactly for real usage), but a low-balance wallet could dip negative for one turn
before the gate locked.

### The fix

A per-model catalog field that multiplies the **reserved completion** only:

```yaml
# data/char-models.yaml
catalog:
  - id: char-prime
    # … price, contextWindow …
    reasoningReserveMultiplier: 3   # widen the completion HOLD 3×
    backends:
      - { credential: or-primary, model: aion-labs/aion-2.0, priority: 1 }
```

`reserveCompletion = effMaxTokens × reasoningReserveMultiplier`, then the usual pad.
Parsed in `src/lib/billing/char-catalog.ts` (default `1`, clamped to `[1, 10]` so a
typo can't lock huge holds).

### The `reasoning: true` flag and the boot backstop (Item 13)

The multiplier is what actually sizes the hold; the **`reasoning: true`** flag is how
the app *knows a model needs one*. It drives the **boot gate**
(`findUnreservedReasoningModels` → `instrumentation.ts`): the server **refuses to
start** when a model with `reasoning: true` has no `reasoningReserveMultiplier > 1`.

This gate used to key off a **name-sniffing regex** kept in `char-catalog.ts` *and*
duplicated in `scripts/check-catalog.mjs` (two sources of truth). A regex false
negative failed to warn the admin; worse, a regex *typo* could refuse boot outright.
Item 13 replaced the boot-path regex with the explicit flag:

- **Boot gate** = the flag only. Fatal on `reasoning: true` without a multiplier; it
  never sniffs a name, so a rename is covered iff you flag it and a typo can't block
  boot. It does **not** police unflagged models — that's the deploy check's job.
- **`npm run check:catalog`** = the authoritative deploy-time detector (OpenRouter
  `supported_parameters`, static name list fallback). It is the sole remaining home
  of the regex. It **errors** when a model is detected-or-flagged as reasoning with no
  multiplier (fails the deploy), and **warns** when a backend *looks* like reasoning
  but `reasoning: true` is unset (set the flag so the boot backstop covers it).

> **Scope of the footgun (correcting the audit):** a regex false negative does **not**
> "under-reserve the wallet every turn." The per-turn reserve reads
> `charModel.reasoningReserveMultiplier` directly (`chat-billing.ts`), never the regex.
> The regex only fed the boot gate + `check:catalog`; a miss failed to *warn the admin*,
> who could then ship a reasoning model with no multiplier → the pre-flight **HOLD**
> under-covers (a low-balance wallet dips negative for one turn, then the gate locks).
> The **settle is always exact.**

### Effect

| | Multiplier `1` (off) | Multiplier `3` (reasoning) |
|---|---|---|
| Reserved completion | `effMaxTokens` (e.g. 256) | `effMaxTokens × 3` (e.g. 768) |
| Hold during the turn | ~too small for reasoning | covers the reasoning blow-up |
| **Actual charge** | correct | **same — correct** |
| `reserve ≥ settle`? | No for reasoning turns | **Yes** |
| Wallet near $0 | can dip negative once, then locks | gate refuses earlier — stays ≥ 0 |
| Credit needed to *start* a turn | lower | higher (released at settle) |

Verified on real inference: char-prime (multiplier `3`) held ~$0.003 and covered
reasoning settles of ~$0.001–0.002 (including a 512-completion turn) — `reserve ≥
settle` on every run, charge always exact.

### Choosing the value

- **Only set it for reasoning models.** Check each catalog model's backend; leave
  non-reasoning models at the default `1` (no over-holding).
- **Too high** → users need more spare credit to begin a turn (the hold is larger,
  though released seconds later at settle).
- **Too low** → the reserve under-covers; the wallet can briefly go negative.
- `3` covers the observed ~2× overage with margin. The **settle-exceeds-reserve
  alert** (§5) tells you empirically if a model needs a different value.

---

## 5. Reliability safeguards

- **Money-anomaly alerts** (`alertPaymentAnomaly`, `src/lib/report-error.ts`) — on
  events that must never pass silently, **always** log `[payment-anomaly] <scope> {…}`
  (ids + amounts, no secrets) to the container — traceable via
  `docker compose … logs char | grep payment-anomaly` even with no error backend —
  **and** push to Sentry/GlitchTip (tag `kind:payment_anomaly`) when `SENTRY_DSN` is
  set, **and** post to a Discord channel when `DISCORD_BILLING_WEBHOOK_URL` is set
  (content truncated under Discord's 2000-char cap; the URL is a SECRET — SOPS
  custody). Fire-and-forget; never block billing. (GlitchTip push verified
  end-to-end against a self-hosted instance; console + Discord channels covered
  by `billing-wallet-tests.ts` and `report-error.test.ts`.)
- **`wallet-went-negative`** — emitted from `applyLedger` whenever a balance-reducing
  event leaves the wallet in the red (`crossedZero` flags the first crossing). The
  payload (`userId/kind/source/refId/amountMicro/previous→newBalanceMicro/crossedZero`)
  *is* the trace of how a user went negative.
- **`settle-exceeds-reserve`** — emitted from `settleTurn` when a settle is larger
  than its held reserve. Quantifies residual drift and flags any model whose
  reasoning multiplier / pad needs tuning.
- **`negative-margin`** (audit F2, 2026-08-05) — emitted from `applyLedger` when a
  debit's recorded provider COGS (`meta.baseCostMicro`, the same key margin
  analytics filter on) EXCEEDS the amount charged: char paid upstream more than it
  billed. The charge stays exact (the user received the service); the alert makes a
  mispriced model loud on the FIRST turn instead of waiting for someone to open the
  margin dashboard. Payload carries `chargedMicro`/`baseCostMicro`/`marginMicro` +
  `baseCostEstimated` (so a substring-table guess is distinguishable from a real
  provider-reported loss). Covers every debit that records `baseCostMicro`
  (chat settle, summariser, extraction, wand tasks, images, reconcile replay).
  Three static/periodic layers back it up: `mutateCatalog` **rejects** an admin
  edit that prices a model below a backend's declared cost (save-time, offline);
  `npm run check:catalog` fails the deploy on a **declared** cost violation and
  reports an OpenRouter-published one as a loud non-blocking warning (§6 —
  margin-integrity-plan.md P4: a third party must not be able to block a deploy;
  live-pricing enforcement is the sweep's job); and the **daily margin watch**
  (`margin-watch.ts`, ON by default, `CHAR_MARGIN_WATCH_INTERVAL_MS=0` opts out)
  re-compares the LIVE (DB) catalog against OpenRouter's live pricing and fires
  **`catalog-margin-risk`** per losing model/backend pair — an upstream reprice
  between deploys alerts within a day.
- **Chargeback resolution** (`stripe.ts`) — a `charge.dispute.created` whose
  `charges.retrieve` fails is **classified**: a transient error (network/5xx/429)
  re-throws so the webhook 500s and Stripe **retries** (a chargeback is never lost);
  a permanent error (4xx / `resource_missing`) alerts + no-ops. Unresolved
  credits/clawbacks on checkout/refund alert rather than vanish.
- **Currency guard** — non-USD webhook events are rejected + alerted (the wallet is
  µUSD-as-USD; a non-USD amount would mis-credit).
- **Async payments** (audit F1, 2026-08-05) — Checkout runs without
  `payment_method_types`, so delayed-notification methods can pay: `completed`
  arrives `unpaid` (credits nothing, normal), the settled
  `checkout.session.async_payment_succeeded` credits through the same
  idempotent path. `async_payment_failed` alerts
  (`stripe-async-payment-failed`) + marks the topup row `failed`;
  `checkout.session.expired` marks it `expired`. The Dashboard webhook must
  subscribe to all three (operator backlog).
- **Early fraud warning auto-refund** (`stripe.ts`) — `radar.early_fraud_warning.created`
  alerts (`stripe-early-fraud-warning`) then issues a full refund
  (`reason: "fraudulent"`, idempotency key `efw-<event.id>`) so the charge never
  becomes a dispute counting against the chargeback ratio
  (`docs/operations/stripe-survival-plan.md` item 3). The wallet clawback rides the
  refund's own `charge.refunded` webhook — the EFW case never touches the wallet.
  Refund failure is classified like dispute lookups: transient re-throws (Stripe
  retries), permanent alerts (`stripe-efw-refund-failed`) + no-ops.
- **Payment-pattern watch** (`payment-watch.ts`, 2026-08-09) — the PATTERN half of
  anomaly detection, provider-agnostic over the payment registry; the per-event
  smells above stay at their call sites. Five detectors: **`webhook-signature-burst`**
  and **`webhook-replay-burst`** (in-process counters fed by the webhook route's
  rejection branches and by settled credits the `(source, ref_id)` key rejected —
  5 in 10 min alerts, ≤1 alert/hour per provider), plus an hourly sweep
  (`startPaymentWatchLoop`, fleet advisory-locked, ON by default,
  `CHAR_PAYMENT_WATCH_INTERVAL_MS=0` opts out) firing **`topup-stuck`** (a
  `payment_topup` row still `created`/`waiting` past 25h — the webhook never
  arrived; the "user paid, credit never landed" silent failure), **`topup-velocity`**
  (≥5 checkout creations per user per hour — card-testing; the per-checkout max
  bounds size, this bounds frequency), and **`clawback-rate`** (≥3
  refunds+chargebacks across providers in 7d, with the credits ratio in the
  payload — the account-termination metric, pushed instead of waiting on the
  admin risk page). Read-only; alert-deduped per process (a redeploy re-alerting
  a STILL-stuck topup is intentional). The velocity detector's **enforcement
  half** lives in the topup route: a hard per-user cap on checkout creations
  (`CHAR_TOPUP_MAX_PER_HOUR`, default 10 → 429 `rate_limited`, alert
  `topup-cap-blocked` once per user-hour) — alarm at 5, wall at 10, both
  counting the same `payment_topup` rows via `recentTopupCreations()`.
  **Payloads are actionable, not just counts**: signature bursts list the
  distinct source IPs (block at the proxy), replay bursts list the targeted
  `userId·refId` pairs, stuck/velocity/cap findings carry `userId` + USD
  amounts, clawback-rate names its top offenders — and every user-bearing
  alert includes an `adminUrl` deep link (`/admin/billing?userId=<id>`
  preselects the account). The Discord message title is stamped with the
  environment (`[production]`/`[staging]`/`[dev]` via `CHAR_ENV`, forwarded by
  compose — dev and prod share one Discord server, so every message
  self-identifies even in a notification preview), then leads with a compact
  facts line (user · $amount · provider/source · transaction ref · IPs — each
  present whenever the payload carries it; `amountMicro` is rendered as
  dollars), then the admin deep link — taken from the payload or DERIVED
  centrally from `userId`, so legacy wallet scopes (`wallet-went-negative`,
  `negative-margin`, …) link without call-site edits — then the full JSON
  payload as the lossless record. A signature burst deliberately has no user:
  the attacker is unauthenticated, the IP list IS the identity. Billing alerts
  and ops alerts (`DISCORD_OPS_WEBHOOK_URL`) are separate channels by design —
  money anomalies and infra failures have different readers and urgency.
- **NOWPayments reconcile poll** (`nowpayments.ts`
  `runNowpaymentsReconcileSweep`, 2026-08-09) — the crypto rail's IPN retries
  are FINITE and store-configured, so a lost `finished` would strand a paid
  top-up. A 5-min fleet-advisory-locked loop
  (`CHAR_NOWPAYMENTS_RECONCILE_INTERVAL_MS`, ON by default, idles when the rail
  is unconfigured, zero pending rows → zero provider calls) polls pending
  `payment_topup` rows via their `pay:<payment_id>` refs and settles through
  the SAME idempotent credit path as the webhook (same
  `${payment_id}:finished` refId → an IPN/sweep race credits once).
  Cooperation with the topup-stuck detector, not duplication: the sweep alerts
  only old rows in statuses that detector can't see
  (`confirming`/`confirmed`/`sending` → `nowpayments-reconcile-stuck`, plus
  `nowpayments-reconcile-lookup-failed` on a permanent poll 404); rows that
  never received any IPN keep their `inv:` ref (unpollable — the list endpoint
  needs account-JWT auth we don't custody), stay `created`, and remain the
  stuck detector's to flag. The rail's per-event guards alert from the module
  like Stripe's: non-USD price, unattributable settled money, `partially_paid`
  underpayment (NEVER credits — manual reconciliation), GET-cross-check
  mismatch (a leaked IPN secret alone cannot forge a credit), and `refunded`
  (persist + alert; crypto has NO clawback path).

---

## 6. Configuration reference

| Setting | Where | Default | Purpose |
|---|---|---|---|
| `reasoning` | per-model in `data/char-models.yaml` | `false` | Explicit "reasoning model" flag; drives the boot gate (must pair with a multiplier). |
| `reasoningReserveMultiplier` | per-model in `data/char-models.yaml` | `1` | Widen reserved completion for reasoning models (clamped 1–10). |
| `tokenizer` | per-model in `data/char-models.yaml` | *(sniffed)* | Explicit tokenizer id for managed budget math (Item 13); one of `o200k_base`/`cl100k_base`/`llama3`/`llama`/`mistral`, else falls back to sniffing the primary backend. |
| `RESERVE_PAD` | `src/lib/billing/usage-pricing.ts` | `1.3` | Flat margin on the whole reserve for tokenizer/count drift. |
| `PRICE_CEILING_FACTOR` | `src/lib/billing/margin-policy.ts` | `1.5` | Cost-plus (2026-09-06): the hold and the charge clamp are this × the estimate; OpenRouter `max_price` is this × the estimate's cost basis. |
| catalog `price` | per-model | — | The ESTIMATE (USD per 1M in/out tokens): the hold and ceiling basis under cost-plus (charge = provider cost × `MARGIN_TARGET`, clamped at `PRICE_CEILING_FACTOR` × this); tracks the market nightly (`provider-selection.md` §5). |
| `CHAR_PAYMENT_WATCH_INTERVAL_MS` | env | `3600000` (1h) | Payment-pattern sweep cadence; `0` disables the loop (burst counters stay live). |
| `CHAR_PAYWATCH_STUCK_HOURS` | env | `25` | Age at which a non-terminal `payment_topup` row alerts `topup-stuck` (default clears Stripe's 24h session expiry). |
| `CHAR_PAYWATCH_TOPUPS_PER_HOUR` | env | `5` | Checkout creations per user per hour that alert `topup-velocity`. |
| `CHAR_PAYWATCH_CLAWBACKS_7D` | env | `3` | Refund+chargeback count over 7 days that alerts `clawback-rate`. |
| `CHAR_TOPUP_MAX_PER_HOUR` | env | `10` | Hard cap on checkout creations per user/hour (429 past it; `0` disables). |
| `DISCORD_BILLING_WEBHOOK_URL` | env (SECRET) | unset | Discord channel for every `payment-anomaly` alert; unset = channel off. |
| `NOWPAYMENTS_API_KEY` / `NOWPAYMENTS_IPN_SECRET` | env (SECRET) | unset | Crypto-rail credentials — both-or-neither (`check:env` enforces); unset hides the rail entirely. |
| `CHAR_NOWPAYMENTS_RECONCILE_INTERVAL_MS` | env | `300000` (5 min) | Crypto reconcile poll cadence; `0` disables the loop (the stuck detector still covers `created`/`waiting`). |

The committed `data/char-models.example.yaml` documents `reasoningReserveMultiplier`
on the example reasoning model; `data/char-models.yaml` (gitignored, real keys) is
the live catalog.

**Preflight validation (deploy gate):** `npm run check:catalog`
(`scripts/check-catalog.mjs`) reads the catalog, queries OpenRouter's model metadata
to detect reasoning backends (`supported_parameters` contains `reasoning` /
`include_reasoning` — authoritative), and **exits 1** if any model that is *detected
or flagged* (`reasoning: true`) as reasoning is missing `reasoningReserveMultiplier`.
It also **warns** when a backend looks like reasoning but `reasoning: true` is unset
(set it so the boot gate — which is flag-only — covers the model too), and **exits 1**
when a model's branded `price` is BELOW a backend's cost on either leg (per-1M input or
output) — operator-declared `backends[].cost` first, else OpenRouter's published pricing
from the same `/models` fetch; an unverifiable backend only warns. Falls back to a
static name list (with a warning) when the API is unreachable or for non-OpenRouter
providers; exits 0 when there's no catalog (BYOK-only). Run it after any catalog edit
— see the deploy doc's
[Managed model catalog & reasoning costs](../operations/deployment.md#managed-model-catalog--reasoning-costs).

---

## 7. Tests

| Suite | Covers |
|---|---|
| `npm run test:billing:reserve` | reserve ≥ settle on dense prompts, completion overage, cross-tokenizer drift, the reasoning multiplier (pure pricing + real tokenizers). |
| `npm run test:billing:invariants` | property-based: balance == Σledger, reserve ≥ settle within pad incl. completion drift, clawback never over-claws, idempotency. |
| `npm run test:billing:routing` / `:catalog` | catalog parse (incl. the new field) + failover billing. |
| `node scripts/billing-tests.mjs` | HTTP webhook path: credit/refund/chargeback idempotency, dispute classification, currency guard, EFW auto-refund (Stripe test mode). Also the topup route's provider-registry dispatch (explicit/unknown `provider`), and **TEST 9 — the NOWPayments rail**: per-rail limits, HMAC-gated credit, replay idempotency, forged/missing signature, partial-payment + unattributable + currency alerts, and the GET-cross-check refusal (hermetic: dummy keys + `CHAR_FAKE_NOWPAYMENTS` fake only the provider HTTP on the self-booted server). |
| `node scripts/billing-realchat-verify.mjs` | **REAL** managed turns (no fake seam): charge = branded × real tokens, reserve ≥ settle (incl. reasoning models), balance/invariant. Spends a few cents of real OpenRouter credit. |
| `npm test` → `payment-providers.test.ts` | registry shape: unique lowercase ids (safe as ledger `source` + `sql.raw` splice), sane per-provider limits, the pinned Stripe $10/$500 (F5). |
| `npm test` → `margin-sql.test.ts` | fragment text incl. `topupsMicroSql` + the drift guard that fails if a hand-written `source IN (…)` list returns to wallet-analytics.ts. |
| `npm run test:billing:wallet` | (among others) clawback budgets are per-`(source, chargeId)` — same charge-id string on two rails never shares a cumulative budget — the payment-watch sweeps executed against real Postgres (stuck topup found + alerted once, velocity, clawback-rate, per-process dedupe), and the NOWPayments reconcile sweep (poll → settle → idempotent re-run; `inv:` rows left to the stuck detector). |
| `npm test` → `payment-watch.test.ts` | burst-counter logic: 5-in-10-min threshold, window expiry, 1h alert cooldown, per-(kind, provider) isolation — incl. the promo-redeem failure burst (the alerting backstop for the fail-open DB limiter). |
| `npm run test:billing:promo` | the promo engine against real Postgres: redeem happy/double/concurrent-exhaustion/uniform-invalid/budget-cap, FIFO promo-first spend + expiry clawback (capped at balance; chargebacks don't decrement), top-up bonuses (percent/min/clamp, first-topup-only, per-user cap, budget refusal, per-topup idempotency, full clawback on refund/dispute), the backstop sweep (missing-credit re-credit), admin code policy (custom-code $5 ceiling, normalization, status machine), and the balance invariant for every touched user. |
| `billing-tests.mjs` **TEST 10** | promo + archive over HTTP: 401/403-unverified/uniform-400/409/429 on `/api/promo/redeem`, then a **signed synthetic checkout event** (hermetic — dummy webhook secret injected on the self-booted server) asserting the `webhook_event` payload archive (raw body byte-equal, outcome stamped, user attributed), the top-up bonus riding the real rail hook, and replay safety. |
| `npm test` → `provider-reconcile.test.ts` / `promo-config.test.ts` | the pure halves: snapshot-vs-mirror drift kinds (settled-uncredited / amount-mismatch / unknown-at-provider), and the config schemas, code normalizer/generator, status machine, custom-code policy constants. |
| `npm test` → `nowpayments-ipn.test.ts` | the IPN wire contract: deep-key-sort HMAC-SHA512 vs an independent reference implementation, key-order independence, tamper/malformed-header rejection (no throws), schema coercions (string/number ids, uppercase currency), status-partition drift guard. |

**Scripted live-fire (promo + clawback):** `npm run test:billing:livefire`
(`scripts/billing-livefire-promo.mjs`) automates the closest-to-production run:
real `stripe trigger` fixture session (metadata overrides matching what
`createTopupCheckout` stamps) → REAL Stripe-signed delivery via `stripe listen`
→ credit + top-up bonus + payload archive, then a real API refund →
`charge.refunded` delivery → cumulative clawback + full bonus withdrawal →
ledger invariant. Needs the Stripe CLI + a test-mode key in `.env.local`; skips
loudly otherwise, and REFUSES to run on a live key. Not in CI (external
dependency) — run it before prod deploys that touch billing.

**Live-fire webhook verification** (beyond the synthetic suite): boot an isolated dev
server with `STRIPE_WEBHOOK_SECRET=$(stripe listen --print-secret)`, run
`stripe listen --forward-to localhost:<port>/api/billing/webhook/stripe`, then make
Stripe generate the real event. `stripe trigger` does **not** support
`radar.early_fraud_warning.created`; instead create a charge with the documented test
token — `stripe charges create -d source=tok_createIssuerFraudRecord` (the token for
EFW card `4000000000005423`). Always use named `tok_`/`pm_card_` tokens from
[docs.stripe.com/testing](https://docs.stripe.com/testing) — **never post raw card
numbers to the API**, even test ones (blocked + triggers an account advisory email).

---

## 8. Limitations

- The reserve is a **best-effort pre-authorization**, not a hard cap. Even with the
  multiplier + pad, an unusually heavy reasoning turn can exceed the hold; this is
  bounded to a single turn, then the negative balance locks the gate and the
  `settle-exceeds-reserve` alert fires. The **charge is always exact** regardless.
- The multiplier and the `reasoning` flag are manual per-model settings — the app
  does not auto-detect reasoning models at runtime (deliberate: the boot gate must be
  a fast, offline, deterministic check). Set both when adding/changing a reasoning
  backend; `npm run check:catalog` is the authoritative detector that catches a missed
  flag before deploy.

---

## 9. Adding a payment provider (runbook)

The wallet is provider-agnostic by construction: provider-keyed tables
(`payment_customer` PK `(provider, userId)`, `payment_topup` unique
`(provider, provider_ref)`, `webhook_event` PK `(eventId, provider)` — **no
migration needed** for a new rail), ledger idempotency on `(source, ref_id)`,
and per-`(source, chargeId)` clawback budgets. Stripe is the template rail; a
new one (crypto processor, adult-friendly gateway, …) is a **new module + two
registry entries + its own webhook route** — zero edits to shared route logic.

### Checklist

1. **Pure registry entry** — `src/lib/billing/payment-providers.ts`: add the id
   to `PAYMENT_PROVIDER_IDS` and a `PAYMENT_PROVIDERS` entry (label + limits).
   Choose `minTopupMicro`/`maxTopupMicro` **deliberately per rail**: the max is
   fraud/chargeback exposure (card rails), the min covers fixed processor fees
   (crypto rails often need a higher floor). Keep the module pure/client-safe.
2. **Provider module** — `src/lib/billing/<provider>.ts`, copied from the
   `stripe.ts` shape: `is<P>Configured()` reading its env secrets, a
   `createTopupCheckout()` returning the hosted-checkout URL (amount is
   server-authoritative; re-validate against the registry limits and throw
   `InvalidAmountError` from `payment-error.ts`), customer mapping through
   `payment_customer`, topup rows through `payment_topup` (free-text `status` —
   add provider-specific states like `partially_paid` as needed).
3. **Switch entry** — add the id + its env keys to `RAIL_KEYS` in
   `scripts/check-env.mjs` (pinned to `PAYMENT_PROVIDER_IDS` by
   `payment-rails-env.test.ts`), and list it in `CHAR_PAYMENT_RAILS` in each env
   file where it should take money (see "Switching rails" below).
3b. **Server registry entry** — `src/lib/billing/payment-providers-server.ts`:
   one `PAYMENT_PROVIDER_BACKENDS` entry. The topup/create + balance routes now
   dispatch to the rail; **do not edit them**. Import direction is one-way:
   `payment-providers-server → <provider module> → payment-providers (pure)` —
   a provider module must never import the server registry (shared helpers live
   in `webhook-audit.ts`, `notify.ts`, `payment-error.ts`).
4. **Webhook route** — `src/app/api/billing/webhook/<provider>/route.ts`, copied
   from the Stripe one. Every item is a MUST:
   - Read the **raw body** (`req.text()`) BEFORE any parsing; verify the
     provider's signature/HMAC over it before ANY wallet mutation; unsigned or
     forged → 400 and nothing else happens.
   - Credit **only provider-verified settled events** — never on checkout
     creation, client redirect, or "pending"/"confirming" states.
   - Credit the **provider-reported settled amount**, never a client- or
     metadata-supplied value. The wallet is µUSD-as-USD: a non-USD amount →
     `alertPaymentAnomaly` + no credit (see the Stripe currency guard).
   - Settled money you can't attribute to a user → `alertPaymentAnomaly`, never
     silent (the user paid; support must reconcile by hand).
   - Every wallet mutation carries `source = <provider id>` and a `refId`
     unique per event — that pair IS the idempotency guard. If the processor
     has no globally-unique event id (several adult processors send bare
     postbacks), **construct** one — e.g. `` `${transactionId}:${eventType}` ``
     — stable across redeliveries, distinct across events, and document the
     recipe in the module header.
   - Refunds/chargebacks go through `clawbackForCharge` (cumulative-delta,
     budgeted per `(source, chargeId)`). Check whether the processor reports
     refunds **cumulatively per charge** (Stripe) or **per event** — pass the
     cumulative figure either way.
   - `archiveWebhookEvent(provider, {id, type, rawBody, userId?})` right AFTER
     signature verification, BEFORE dispatch, and `markWebhookOutcome` after —
     the payload archive is the provider-loss survival copy of every money
     event. **NEVER an idempotency gate**: nothing may skip dispatch because an
     archive row exists (the ledger `(source, ref_id)` key is the money guard),
     or a mid-failure + provider retry would be blocked as "already seen".
   - Call `applyTopupBonus({userId, provider, topupKey, topupMicro,
     providerTxRef?})` on EVERY settled delivery (replays included — the
     per-topup dedupe key makes it idempotent, and redelivery is what heals a
     bonus lost to a crash). The hook **never throws** — a promo bug must not
     500 a money webhook. On card rails, pass the charge-linking ref
     (`providerTxRef`) so refund/dispute handlers can claw the bonus back via
     `bonusRedemptionsForProviderTx` + `clawbackPromoGrant` (crypto rails skip
     this — no chargebacks, no clawback).
   - Implement `exportSnapshots({windowDays})` on the backend entry (item 3) —
     a windowed re-pull of the provider's own records into `provider_snapshot`
     for the daily data-survival loop; the drift diff against `payment_topup`
     is provider-agnostic (`provider-reconcile.ts`).
   - Failure discipline: transient (network/5xx/429) → rethrow so the route
     500s and the provider retries; permanent → `alertPaymentAnomaly` + 200
     no-op (see `isPermanentStripeError`). If the processor does NOT retry
     failed webhooks, a 500 loses money events — add a reconciliation poll.
   - Wire the payment-watch burst counters (§5): `noteWebhookSignatureFailure("<provider>")`
     in every signature-rejection branch, `noteBlockedReplay("<provider>")`
     when a settled credit returns `applied:false`. The sweeps
     (stuck/velocity/clawback-rate) cover the new rail automatically via the
     registry — zero edits in `payment-watch.ts`.
5. **Three allowlist edits** (the route is unauthenticated-by-signature —
   security rule 5, each edit gets a comment): `src/proxy.ts` `isPublic`
   (exact-match path), `scripts/route-guard-tests.mjs` `PUBLIC_ALLOWLIST`,
   `scripts/verify-edge.ts` webhook path list. `npm run test:route-guard`
   fails until the middle one is right.
6. **Env custody** — `.env.production.example` (+ staging), the SOPS-encrypted
   real files (`npm run env:edit -- <file>`), a `scripts/check-env.mjs` block
   (secret ⇒ webhook-secret pairing, live-key-prefix guard on staging — mirror
   the Stripe checks), then `npm run check:env`.
7. **Tests** — extend `scripts/billing-tests.mjs` with signed-fake-event cases
   (credit, replay idempotency, clawback, currency guard) for the new rail, add
   a §7 table row, and run the suites in §7 plus `npm run test:guards`.
8. **Per-rail decisions to write in the module header**: credited amount gross
   vs net (quasi-merchant-of-record processors report net-of-VAT); chargeback
   semantics (crypto rails have none — the refund path simply doesn't exist);
   the refId recipe (item 4); settlement finality (confirmations threshold).

### The promo ledger contract (2026-08-10)

Promotions (redemption codes + top-up bonuses — `src/lib/billing/promo/`) are
**provider-agnostic by design**: no Stripe Coupons, every campaign mechanic in
our ledger, so promos survive losing any rail and behave identically on all of
them. The money contract:

- ONE ledger source, `PROMO_SOURCE = "promo"` (`margin-sql.ts`), asserted
  **not** a rail id by `payment-providers.test.ts` — promo grants must never
  inflate `topupsMicroSql` "real money in" or share a rail's idempotency
  namespace. `ref_id` is always the `promo_redemption.id` (grants),
  `expire:<id>` (expiry sweeps), or `clawback:<id>` (bonus clawbacks).
- The grant amount is **snapshotted** onto `promo_redemption.amount_micro`;
  credits and sweeps read that column, never the mutable campaign config.
- Caps are guarded UPDATEs (status+window+kind+budget folded into the WHERE,
  0-rowcount aborts the tx); lock order is campaign → code everywhere.
- Expiring grants: spend consumes promo credit FIRST (soonest expiry first) via
  `promo_redemption.remaining_micro`, decremented inside `applyLedger`'s
  existing wallet-row-locked tx; the expiry sweep claws back the remainder,
  **capped at the current balance** (expiry never creates a negative wallet).
- The backstop sweep (`sweepPromoGrants`, riding the 5-min reconcile loop — NOT
  payment-watch, which is contractually no-money-writes) re-credits redemption
  rows whose ledger credit never landed, re-evaluates recent provider credits
  for missed bonuses, and expires lapsed grants. All idempotent.
- **The promo-funded stamp (restored 2026-10-14).** Every non-promo debit whose
  spend consumed promo credit carries `meta.promoFundedMicro` (`PROMO_FUNDED_KEY`,
  `margin-sql.ts`) = the µUSD `consumePromoRemaining` took from grants, i.e.
  `min(grant remaining, debit)`. It is written by a same-transaction UPDATE of
  the row `applyLedger` just inserted — never computed before the insert and
  passed via `opts.meta`, which would double-consume promo on a replayed
  `(source, refId)` debit. Absent = 0 = all cash (an all-cash debit stays one
  write). Promo-source rows (grants, `expire:`, `clawback:`) never carry it.
  Suite: `test:billing:promo` (stamp, partial, replay, promo-row cases).
- **Admin margin is CASH margin.** `marginMicroSql` = revenue − `promoFundedMicroSql`
  − cost, all three over the same priced-debit predicate (drift-guarded in
  `margin-sql.test.ts`). `/admin/billing`'s Margin card, per-user leaderboard,
  daily series and model/character breakdowns all splice it; a wholly
  promo-funded turn reads as negative margin. "Spent (revenue)" stays gross,
  with the promo-funded share shown under it. Debits before 2026-10-14
  (`PROMO_FUNDED_STAMP_SINCE`) carry no stamp and read as cash, so historic
  margin is overstated by whatever promo they spent (the stamp briefly existed
  2026-08-16→17, so a few rows from then do carry it). The realized-margin sweep
  and platform-COGS watch still compare charge vs cost per row (blended) on
  purpose: promo funding changes neither.

### Switching rails on/off — `CHAR_PAYMENT_RAILS` (2026-10-21)

Which rails may **start** a top-up is operator config, not "whichever rails
have keys": `CHAR_PAYMENT_RAILS=stripe,nowpayments` (comma list, or `none`),
mandatory in every deploy env file (`check:env` error + compose `:?`). A rail is
**active** = listed AND keyed (`activeProviderIds()` in
`payment-providers-server.ts`, parsed by the pure `parsePaymentRails`). Active
gates exactly three things: hosted checkout (`/api/billing/topups` → 503
`config`), the in-sheet PaymentIntent (`/topups/intent`, Stripe), and
`activeProviders` on `/api/billing/balance`, which the billing form and the
Studio sheet render buttons from (card off ⇒ crypto is primary, on $15+ packs).
It deliberately does **not** gate webhooks, the NOWPayments reconcile loop,
snapshots or refunds — those key off `configured()`, so switching a rail off
never strands a payment already in flight; keep its keys until those land.
Unset at runtime (dev, CI) = every keyed rail. `/admin/billing` shows a keyed
but unlisted rail as "Switched off". Suites: `payment-rails-env.test.ts`
(parser + check-env), `top-up-sheet.rails.test.tsx`, `billing-form.test.tsx`,
`npm run test:payment-rails` (HTTP, own server: no door bypasses a switched-off
rail; its in-flight webhook still credits).

### Rail #2 shipped (NOWPayments, 2026-08-09)

The crypto rail executed this runbook end-to-end — registry entries + one
provider module (`nowpayments.ts` + pure `nowpayments-ipn.ts`) + its webhook
route + the three allowlist edits + env custody + tests, with zero shared-route
edits — and unlocked the minimal provider picker: `/api/billing/balance` now
returned the keyed rails (now `activeProviders` — see "Switching rails") and
the billing form renders "Pay with crypto" for that rail. Its live-fire recipe: their sandbox is broken (dead
signup captcha), so the end-to-end is one real ~$15+ LTC invoice; IPNs can't
reach localhost, so either tunnel (`cloudflared tunnel --url
http://localhost:<port>` + `APP_URL=<tunnel url>` for the session) for real
IPN + signature verification, or let at least one IPN/manual repoint give the
row its `pay:<payment_id>` ref and the reconcile poll settles it. Unpaid
invoices expire harmlessly; structural probes with the real key are safe.

Still deferred: an `availableProviders(user)` steering policy (e.g. which rail
a given user/content tier sees) and per-rail fee accounting.
