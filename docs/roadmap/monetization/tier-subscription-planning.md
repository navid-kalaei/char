# Tiers, Subscriptions & Entitlements — Planning Reference

> Status: **design/brainstorm reference** (not yet implemented). Captures the full
> planning discussion for the tiered-access + subscription-billing feature.
> Date: 2026-07-09.

## Goal

Add paid **tiers** and **bundles** to Char that grant users:

- access to specific models (and model classes),
- per-model / per-plan **limits** (e.g. a monthly token/µUSD allowance),
- future feature flags (voice, more lorebooks, etc.).

Hard requirements the owner called out:

- **Purchases must be validated** (never trust the client).
- **Renewals are recurrent** (recurring billing).
- **Expired tiers are handled** — access is revoked when a plan lapses.
- **Upgrades charge the correct (prorated) price.**
- **Logs & auditing** are first-class.
- **Admins can upgrade/downgrade** a user's plan.
- **Guards must be easy to reuse** for future features (platform + technical standards).

---

## Division of responsibility (Stripe vs your platform) — read this first

> **Stripe owns the *money* and the *subscription lifecycle*. Your platform owns
> *access*, *consumption*, and *product behavior*. The webhook is the border
> crossing between them.**

**What Stripe solves (offload it):** card handling / PCI / SCA / fraud; the
recurring-billing state machine (renewals, dunning, proration, cancel timing); tax
(calc/collect/remit); discount math (coupons/promo codes); invoices, receipts, and
the Customer Portal; and being the **source of truth for "is this subscription paid
and active?"**. These are commodity, high-risk, non-differentiating — don't build
them.

**What Stripe can't solve (your differentiation):** anything that needs to
understand *what you sell* — that gpt-5 costs more than a free model, that a user
has spent $6.20 of their $8, that they used 1000 tokens today. No third party
understands "µUSD per token per model." Keep it; it's your moat.

**The two golden rules that define the boundary:**
1. **Never enforce access / check "can they spend" on a *live* Stripe call** — read
   your own mirror/wallet (an inference can't wait on Stripe; a Stripe outage must
   not block chat).
2. **Never compute money/proration/tax/discount math yourself** — let Stripe.

Corollary: **the webhook is the *only* place Stripe state enters your system.**
Everything downstream reads your mirror, never Stripe directly.

### Responsibility map

| Requirement | Owner | Where it lives |
|---|---|---|
| Card payment / PCI / SCA | **Stripe** | Checkout / Payment Intents |
| Recurring renewal | **Stripe** | Subscription lifecycle |
| Proration / downgrade timing | **Stripe** | Subscription update |
| Dunning / retry on failed payment | **Stripe** | Smart Retries |
| Tax calc / collect / remit | **Stripe** | Stripe Tax |
| Discount codes & seasonal coupons (subscriptions) | **Stripe** | Coupons + Promotion Codes (§10) |
| Invoices / receipts / self-serve manage | **Stripe** | Customer Portal |
| SoT: "is the sub paid & active?" | **Stripe** | mirrored by you via webhook |
| Boolean feature grants tied to lifecycle | **Stripe** | Entitlements API |
| **— the border —** | **webhook** | your signed, idempotent handler |
| Identity / auth / sessions | **You** | Better Auth |
| `getEntitlements()` — the access layer | **You** | unions Stripe entitlements + comps + wallet |
| Enforcement at the inference boundary | **You** | inference gate + reserve gate |
| Which model maps to which feature/tier | **You** | catalog (Stripe stores only a boolean key) |
| Numeric limits (1000 tok/day, N lorebooks) | **You** | quota counters + plan config |
| Consumption metering (µUSD per inference) | **You** | reserve gate + ledger |
| Wallet buckets (allowance/purchased/signup/promo) | **You** | append-only ledger |
| Bonus-credit promos, signup credit, daily free quota | **You** | ledger + counter |
| Consumption-based revocation ("out of tokens") | **You** | balance check, no Stripe |
| Monthly allowance grant ($8) | **You**, *triggered by* Stripe | `invoice.paid` webhook → ledger grant |
| Admin upgrade/downgrade | **You call → Stripe executes** | admin UI → Stripe API → webhook back |
| Admin comp (free grant) | **You** | ledger/entitlement grant, no Stripe |
| Pricing / margin / COGS | **You** | Stripe charges the number you set |
| Plan versioning / grandfathering | **You** | pin the snapshot; Stripe holds live prices |
| Audit log of entitlement changes | **You** | mirror Stripe events + your own actions |
| Analytics (MRR, churn, ROI, free-tier burn) | **You** | over your mirror + `usage_event` |
| Abuse controls (one-per-customer, verify gate) | **You** | your guards |

### The layered picture
```
      STRIPE  (money + lifecycle)                    YOUR PLATFORM  (access + consumption)
  ┌────────────────────────────────┐            ┌────────────────────────────────────────────┐
  │ Card / PCI / SCA / fraud        │            │ Better Auth (identity, sessions)            │
  │ Recurring billing + renewals    │            │ getEntitlements() — the access layer        │
  │ Proration / upgrades            │  webhook   │ Inference gate (block pro model)            │
  │ Dunning / Smart Retries         │ ─────────► │ Reserve gate + µUSD metering                │
  │ Tax (calc/collect/remit)        │            │ Wallet ledger (allowance/purchased/         │
  │ Coupons / Promotion Codes       │            │   signup/promo buckets)                     │
  │ Invoices / receipts / Portal    │  your API  │ Daily free quota counter                    │
  │ Entitlements API (boolean)      │ ◄───────── │ Numeric limits · model↔feature mapping      │
  │ SoT: "is sub paid & active?"    │  (admin,   │ Audit log · analytics · abuse controls      │
  └────────────────────────────────┘  checkout) │ Pricing / margin / plan versioning          │
                                                 └────────────────────────────────────────────┘
```

### Where each lays, walked through
- **Subscribe to Premium**: *you* create a Checkout session → *Stripe* collects
  payment/tax/promo + creates the subscription → *Stripe* webhooks → *you*
  (signed, idempotent) mirror the sub, credit the $8 allowance, refresh the
  entitlement cache → next inference *you* read the mirror + meter spend.
- **Renewal**: *Stripe* auto-charges + retries a decline + fires
  `invoice.paid`/`payment_failed` → *you* grant fresh $8 (idempotent on invoice id)
  or flip `past_due`+grace. Access follows your mirror, not a live call.
- **User burns their $8 mid-month**: **no Stripe** — *your* reserve gate denies the
  next inference → top-up/upgrade prompt.
- **Admin downgrade**: *you* call the Stripe API → *Stripe* executes + fires
  `subscription.updated` → *you* mirror + write an audit row. An admin **comp** is
  purely your ledger — Stripe never involved.
- **Free user**: **no Stripe whatsoever** — default entitlement + daily quota +
  signup credit, all yours. Stripe enters only when they first pay.

---

## 1. Architecture: what to consider beyond the obvious

### 1.1 An *entitlements* layer, not scattered tier checks (the key decision)

Do **not** let `if (tier === "pro")` spread through the code. Define one derived
function:

```ts
getEntitlements(userId) -> Entitlements
```

that resolves a user's **effective** capabilities from *all* inputs: active tier +
bundles + admin grants + expiry state. Everything (inference gate, UI, limits,
admin) reads from that one object. Future features just declare a capability and
call a guard that mirrors the existing `withUser`/`requireUserId` pattern:

```ts
const ent = await getEntitlements(userId);
if (!ent.can("model:gpt-5")) return denied();
requireEntitlement(userId, "feature.voice");
```

- Capabilities are a **closed discriminated union / registry** (fragility rule #5),
  not scattered strings. One list.
- Tiers **and** bundles both resolve *into* entitlements — a bundle is just another
  grant source that unions in. That's how bundles cleanly "affect the user".
- This seam is what keeps enforcement, UI, and admin from drifting — and what makes
  future guards easy.

### 1.2 Subscription state is a state machine, not a boolean

"Renewal recurrent" + "expired handled" = one lifecycle:
`trialing → active → past_due → grace → expired/canceled`, plus `paused`, `comped`.

- **Dunning**: a failed renewal doesn't instantly kill access — Stripe retries over
  days. Model `past_due` + a **grace window** before revoking. Decide grace length.
- **cancel-at-period-end vs immediate**: a canceling user keeps access until
  paid-through. Revoke at period end, not on the cancel click.
- **Expiry enforcement**: derive-on-read (`expired = now > periodEnd + grace`) is
  safest (matches "derive on the server"), but still run a **sweep job** for the
  *side effects* of expiry (revoke, notify, downgrade allowance). Lazy for reads,
  eager for side-effects.

### 1.3 Source of truth: Stripe is authoritative, your DB mirrors it

"Purchase validated" ⇒ never trust the client; mirror Stripe via **webhooks**;
**reconcile** on a schedule.

- Entitlement flows from `checkout.session.completed` / `customer.subscription.*` /
  `invoice.*` webhooks (same signed-webhook discipline already used for top-ups).
- Handle **idempotency + out-of-order delivery** (webhooks retry and can arrive out
  of sequence) — key on Stripe's event/subscription version, not last-write-wins.
- **Never block a request on a live Stripe call** to check entitlement — read the
  mirror. Run a **daily reconciliation** that pulls Stripe subscriptions and heals
  drift (missed webhooks happen).
- Refunds/chargebacks/disputes must revoke — those are webhook-driven too.

### 1.4 Pricing, proration & plan versioning

- **Let Stripe do proration.** Upgrade = immediate prorated charge; downgrade =
  usually at period end. Don't hand-roll proration math.
- **Plans must be versioned/immutable.** When Pro's price/limits change later,
  existing subscribers should not silently get the new limits. A subscription must
  pin the **plan snapshot it was bought on**, not the live plan definition. This is
  grandfathering — bake it in now; it's very hard to retrofit. Store plan/bundle
  definitions as **versioned, admin-editable, zod-validated data** (likely a
  Postgres singleton doc, mirroring the catalog work).

### 1.5 Enforcement must be server-side, at the inference/data boundary

Hiding a model in the UI is **not** access control. A free-tier user hitting
`/api/chat` with a pro model id directly must be blocked at the same server
chokepoint where metering happens — tie tier→model-access into
`isManagedSource` / catalog resolution + the metering path. UI gating is a
convenience layer on top of the real server gate (the route-group-trap lesson,
applied to entitlements).

### 1.6 How tiers relate to the existing prepaid µUSD wallet (**decide first**)

This platform-specific fork changes the whole design. Three models:

- **(a) Tier = gating only.** Tier controls models + rate limits; spend still draws
  the metered wallet. Simple, orthogonal.
- **(b) Tier = monthly allowance.** Each renewal drops N µUSD into the wallet
  (expiring or rolling), overage draws real balance. *(This is the model the owner
  described — see §7.)*
- **(c) Tier = included quota + metered overage.** Message/token caps per tier, then
  wallet.

Also: **BYOK users** bypass metering, so tiers for them are about *access* only, not
spend. Answering this determines whether tiers are a billing construct or purely an
access construct.

### 1.7 Admin overrides that survive webhooks

Admin upgrade/downgrade/comp must coexist with Stripe-driven state without being
clobbered by the next `subscription.updated`. Define **precedence**: treat a manual
comp as an **independent grant layer** with its own expiry that unions on top, so a
Stripe event can't wipe it. Every admin action is an audited actor.

### 1.8 Auditing — reuse the append-only ledger pattern

**Append-only entitlement/subscription event log**: every transition records actor
(`system`/`stripe`/`admin:<id>`/`user`), reason, before→after, timestamp, and the
triggering Stripe event id. Immutable. Source of truth for disputes ("why did this
user lose access?") and for MRR/churn/failed-payment views in `/admin/analytics`.

### 1.9 Failure modes: fail-closed vs fail-open, explicitly

Fragility rule #7 applies: an entitlement-load failure must **not** silently
downgrade a paying customer to free, nor silently grant premium. Distinguish
"couldn't load entitlement" (`Loaded<T>` → surface/error) from "user has no plan".
Pick the fail direction per surface deliberately — **fail-closed on spending
actions, fail-soft on read UI**.

### 1.10 Concurrency & idempotency

Renewal + webhook retries + admin action can race. Grant/debit through the
advisory-locked `mutateDoc`/`withChatTx` path with CAS so you never double-grant an
allowance or double-apply a plan change. Reuse the 2nd-process concurrency test
harness for entitlement writes.

### 1.11 Testability — inject the clock and fake Stripe

Time is the enemy of subscription testing. Add:

- a **clock seam** (injectable "now") for deterministic renewal/grace/expiry tests;
- a **fake-Stripe / fake-webhook seam** (mirroring `CHAR_FAKE_INFERENCE`) so
  purchase→entitlement, dunning, cancel, refund, proration are unit-testable with
  zero network and zero spend.

Cover the security/failure paths per the definition-of-done: expired user hitting a
pro model, downgraded user mid-chat, admin comp surviving a webhook, double-webhook
idempotency, cross-user isolation of entitlements.

### 1.12 Smaller but real

- **Migration/rollout**: grandfather existing users into a default tier via an
  idempotent backfill.
- **Lifecycle emails**: renewal receipt, payment failed, expiring soon, downgraded.
- **Trials/coupons/referrals** (Stripe supports these; each adds states).
- **Tax** (Stripe Tax) + receipts/invoices for compliance (see §9).
- **Observability**: report webhook-processing failures via `report-error.ts`; a
  silently-unprocessed renewal is a revenue leak.
- **Isolation** (invariant #1): entitlements scoped by `userId`; cross-user test.

---

## 2. Build vs buy — the library/framework landscape

Split the problem into **two layers** — different tools own each:

1. **Billing engine** — recurring charges, proration, dunning, invoices, tax.
2. **Entitlement layer** — "does user X have access to feature/model Y, and what's
   their limit?" (the part you'd otherwise hand-roll).

| Option | What it is | Fit for Char |
|---|---|---|
| **Stripe Billing + Stripe Entitlements API** | Native, free (see §3). Define features, attach to products, Stripe grants/revokes across the lifecycle and fires `entitlements.active_entitlement_summary.updated`. | **Recommended.** Near-zero new surface (already on Stripe), stays inside isolation/self-host model, kills the state-machine + proration code. |
| **Schematic** | Managed entitlement layer *on top of Stripe*; single source of truth for plans+entitlements, real-time flag-style checks, drop-in paywall/pricing React components. | Buy this only if a non-engineer must edit tiers/limits/paywalls frequently. |
| **Stigg** | Entitlement infrastructure; boolean gates **+ numeric limits + usage-based** entitlements via SDK; keeps Stripe as biller. | Consider if tiers have many numeric caps and you'd rather buy than build them. |
| **Lago** (AGPLv3, self-host) | Open-source billing engine; entitlements live *inside* billing; strong usage-based metering. | Only if moving **off** Stripe. Heavier to operate. |
| **Kill Bill** (Apache-2.0) | 15-yr battle-tested OSS billing, huge plugin ecosystem, base-sub + usage overage. | Enterprise-grade; heaviest to operate. |
| **Meteroid** | Newer OSS billing/monetization platform. | Glance if going self-hosted. |
| RevenueCat | Mobile in-app subscriptions. | Not relevant unless shipping native apps. |

**Recommendation for Char:** **Stripe Billing + Stripe Entitlements API**, wrapped
in a thin `getEntitlements()` / `requireEntitlement()` that reads the mirrored
Stripe entitlement summary and unions in admin comps + wallet-allowance logic.
Numeric limits + wallet interaction stay in your code (no 3rd party understands the
µUSD-per-model metering anyway).

**Honest caveat:** none of these solve the platform-specific core —
tier→model-access enforcement at the inference boundary + the prepaid-wallet
interaction. They own the lifecycle and entitlement *storage*; you own the
*enforcement point* + metering integration.

---

## 3. Does Stripe charge extra for Entitlements / the Feature API?

- **No separate or per-call fee** for the Entitlements API or Feature API. Stripe
  doesn't charge per entitlement, feature, or check.
- It's bundled into **Stripe Billing**, which costs **0.7% of billing volume**
  (recurring subscription revenue) — this covers recurring billing, dunning, Smart
  Retries, proration, usage metering, **and** entitlements.
- **Plus standard payment processing** on every charge (~**2.9% + $0.30** in the US)
  — already paid today on wallet top-ups.

**Worked example — $10/month Pro tier:**

| Line | Amount |
|---|---|
| Processing (2.9% + $0.30) | ≈ $0.59 |
| Billing (0.7%) | ≈ $0.07 |
| **Total Stripe fees / subscriber / mo** | **≈ $0.66 (~6.6%)** |

The 0.7% is the *entire* incremental cost of adopting Billing + Entitlements vs
hand-rolling the lifecycle.

Notes:
- **One-time bundles** (not recurring) = processing fee only, **no 0.7%** (not
  billing volume). How you model bundles (subscription add-on vs one-time) changes
  the fee.
- The 0.7% applies **only** to subscription revenue, not to pay-as-you-go top-ups.
- Confirm the live rate at `stripe.com/billing/pricing` for your account/region
  (promos / custom contracts vary).

---

## 4. Testing the lifecycle with the Stripe CLI (test mode)

### 4.1 Local webhook loop — `stripe listen`
```bash
stripe listen --forward-to localhost:3000/api/webhooks/stripe
```
Forwards real test-mode webhooks to local dev + prints a signing secret. Main dev
loop: drive Stripe, watch your handler + `getEntitlements()` react.

### 4.2 Fire individual events — `stripe trigger`
```bash
stripe trigger customer.subscription.created
stripe trigger customer.subscription.updated
stripe trigger invoice.payment_failed      # dunning/grace logic
stripe trigger customer.subscription.deleted
```
Caveat: don't assume `entitlements.active_entitlement_summary.updated` has a canned
trigger. Test entitlements by **driving a real test subscription** (whose product
has features attached) and letting Stripe emit the real webhook through
`stripe listen` — the more faithful test.

### 4.3 **Test Clocks** — the one that matters most
Fast-forward time in a sandbox; Stripe runs the real renewal/expiry/trial-end/
dunning machinery.
```bash
stripe test_helpers test_clocks create --frozen-time <ts>
# create customer + subscription on that clock, then:
stripe test_helpers test_clocks advance --frozen-time <ts+1month>
```
Advance a cycle → renewal fires. Card that fails on renewal → watch
`past_due → dunning → cancel` play out in seconds.

### 4.4 Test cards for failure paths
- `4242 4242 4242 4242` — succeeds.
- `4000 0000 0000 0341` — attaches but **fails on renewal** (dunning/grace/revoke).
- Decline codes for upgrade-charge failures.

### 4.5 Combine with Char's own seams
- Stripe test clock advances time → webhook flips entitlement → `requireEntitlement()`
  should now deny the pro model. Assert in a route test.
- Add a **fake-Stripe/fake-clock seam** (mirroring `CHAR_FAKE_INFERENCE`) so CI runs
  the full **purchase → entitlement → model-access → metered debit** path with zero
  network / zero spend. CLI = interactive verification; fake seam = deterministic CI.

---

## 5. Declaring features via the Stripe CLI (mirrors the API)

Use the raw `stripe post`/`stripe get` form (always matches the API). Test mode.

### 5.1 Declare features (entitlements)
```bash
stripe post /v1/entitlements/features -d "name=GPT-5 access"  -d "lookup_key=model_gpt5"
stripe post /v1/entitlements/features -d "name=Voice replies" -d "lookup_key=feature_voice"
stripe post /v1/entitlements/features -d "name=Lorebooks"     -d "lookup_key=lorebooks"
```
`lookup_key` is immutable and is what `getEntitlements()` checks. Name them like the
capability registry keys.

### 5.2 Create tier products + recurring prices
```bash
stripe post /v1/products -d "name=Pro"                       # -> prod_PRO
stripe post /v1/prices \
  -d "product=prod_PRO" -d "unit_amount=1000" -d "currency=usd" \
  -d "recurring[interval]=month"                             # -> price_PRO_monthly
```

### 5.3 Attach features to the tier
```bash
stripe post /v1/products/prod_PRO/features -d "entitlement_feature=feat_gpt5"
stripe post /v1/products/prod_PRO/features -d "entitlement_feature=feat_voice"
```

### 5.4 Test customer + subscription on a test clock
```bash
stripe post /v1/test_helpers/test_clocks -d "frozen_time=1751000000"      # -> clock_X
stripe post /v1/customers -d "email=t@example.com" -d "test_clock=clock_X" # -> cus_X (+card)
stripe post /v1/subscriptions -d "customer=cus_X" -d "items[0][price]=price_PRO_monthly"
```

### 5.5 Read what the app reads
```bash
stripe get /v1/entitlements/active_entitlements -d "customer=cus_X"
```

### 5.6 Repeatable seed — a fixtures file
```bash
stripe fixtures ./stripe/seed-tiers.json
```
Chains create-feature → product → price → attach → customer → subscription, passing
ids (`${feat_gpt5:id}`). Best for CI: identical real Stripe state each run.

### 5.7 Critical caveat — Stripe features are **boolean**
Stripe entitlements answer *"has `model_gpt5`? yes/no"*. They do **not** store
per-customer **numeric limits** (10 lorebooks, 500 msgs/day). So:
- Store the numeric cap in **feature/price metadata** or your **versioned plan
  config** keyed by tier; read it when the entitlement is present.
- Track **consumption** against the cap in your own DB (wallet/ledger + advisory
  locks). Stripe won't.

This numeric gap is exactly what Stigg/Schematic fill — but for Char's
model-access + µUSD metering, that logic belongs in your code anyway.

---

## 6. Duplicate purchase — should an active Premium user buy Premium again?

**No** — but "disable the button" is too blunt. Two things are conflated:

### 6.1 Never allow a duplicate active subscription
Stripe will happily create a *second* subscription to the same price — preventing
that is **your** guard. Make the CTA **state-driven**:

| Current state | CTA |
|---|---|
| Active on Premium | **"Current plan"** badge — Manage / Cancel |
| On a **lower** tier | **Upgrade** → subscription *update* w/ proration (not new sub) |
| On a **higher** tier | **Downgrade** → scheduled at period end |
| Canceled, still paid-through (`cancel_at_period_end`) | **Resume** (undo cancel) — not buy-again |
| Expired / never subscribed | **Subscribe** |

### 6.2 Enforce on the server, not just the UI
The subscribe route (`withUser` + zod) must, **before** creating Checkout:
- load the user's current subscription, and
- reject / redirect-to-manage if already `active`/`trialing` on that tier.

Add an **idempotency key** on the Stripe create call (+ short lock) so a
double-click can't create two subs. Offload most of this to the **Stripe Customer
Portal** (natively blocks re-buying the current plan; handles upgrade/downgrade/
cancel/resume).

### 6.3 Platform nuance — "out of tokens" ≠ "re-buy Premium"
If a Premium user burns their allowance mid-cycle, that is a **top-up / overage**
(existing pay-as-you-go wallet), **not** a second subscription:
- Re-buy the subscription → **block** (duplicate).
- Need more tokens this month → **top-up** → lands in the *purchased-credit* bucket
  (§7), spent after the expiring allowance.

At the exhausted-user paywall the CTA is **"Top up"** (or "Upgrade for a bigger
monthly allowance"), never "Buy Premium again".

---

## 7. Consumption-based revocation (the $8-allowance model)

**Scenario:** Premium grants "$8 of tokens" per cycle; when consumed, inference
access is blocked until renewal or top-up.

**Key realization:** Stripe can't (and shouldn't) do this. Entitlements are boolean
and change only on *lifecycle* events. "$8 used up" is a *consumption* threshold —
your platform's job. You already have the primitives: µUSD wallet, pre-flight
reserve gate, append-only ledger, metered debit.

**Division of labor:**
- **Stripe** → "is this user Premium, and what allowance do they get?" → grants
  boolean `model_*` entitlements + signals to credit $8 on each renewal.
- **Your wallet** → "can they spend right now?" → the $8 is a balance drawn down per
  inference. When it hits zero, the **existing reserve gate denies** the next call —
  that *is* the revocation. No Stripe state flips; user is still "Premium", just out
  of included allowance.

**Flow:**
1. Renewal `invoice.paid` → credit **8,000,000 µUSD** to allowance, idempotent on
   invoice id (ledger + advisory lock prevents double-grant on retries).
2. Each inference → reserve gate holds estimated µUSD, runs, settles actual as a
   ledger debit (current managed-key path).
3. Balance = 0 → reserve gate can't cover next hold → deny → **classified**
   "you've used your monthly tokens" response (route through `upstream-error` /
   report-error; UI shows *"Renews in N days · top up · upgrade"*, not a 500).
4. Next renewal → balance refills → access resumes automatically (nothing to
   "un-revoke").

"Tokens" is display only; meter in µUSD so it's exact against the bill.

### 7.1 The real design decision — one wallet or two buckets?

Recommend **two logical buckets with a spend priority**:

| Bucket | Source | Expires? | Spend order |
|---|---|---|---|
| **Plan allowance** | $8 granted each renewal | yes — use-it-or-lose-it, resets each cycle | **spent first** |
| **Purchased credit** | Stripe top-ups (existing wallet) | no | spent after allowance |

Implement as two balances, or one balance with **tagged ledger entries**
(`source: allowance|purchased` + `expiresAt`) and a spend fn that consumes
expiring-allowance lots first (closer to the append-only model).

Pin explicitly:
- **Reset vs rollover** — recommend reset (don't accumulate); if rollover, cap it.
- **On downgrade/cancel** — stop granting next cycle; honor current allowance until
  period end (or expire immediately — decide + audit).

### 7.2 Edge cases the reserve gate must handle
- **Last-drop overdraft**: $0.05 left must not start a $0.20 generation. Pre-flight
  reserve prevents this; "available to reserve" = allowance + purchased; clamp
  `maxTokens` to what balance covers (ties into existing SAFETY_MARGIN sizing).
- **Mid-stream exhaustion**: reserve the estimate up front → not cut off mid-reply;
  settle actual after. Small over-reserve deltas → absorb as COGS or clamp (same
  choice as extraction refunds).
- **BYOK users**: bypass entirely (own key, no metering); Premium still gates model
  *access*, not spend.
- **Admin comp**: extra allowance = ledger credit `actor: admin`, fully audited.

### 7.3 Auditing (free from the ledger)
Every event is an append-only row: renewal grant (`+8,000,000 µUSD, source:
allowance, invoice: in_...`), each debit, each reset/expiry, admin adjustments —
with actor + reason. Answers "why is this user at $0"; feeds `/admin/analytics`.

---

## 8. Free tier & onboarding credit

**Scenario:** give everyone free credit on registration, plus limited free model
access — e.g. (A) 1000 tokens/day on one platform-provided model, and/or (B) a
one-time free credit spendable on *any* model (premium included) from their balance.

**Best practice: these are two different mechanisms — run both, keep them
separate.** Conflating them into one "balance" is the classic mistake. They are
different *types*: a **quota** (a counter that resets) vs a **balance** (money that
persists).

| | **A. Recurring free quota** | **B. One-time signup credit** |
|---|---|---|
| Example | "1000 tokens/day on one platform model" | "$X credit usable on any model, premium incl." |
| Job | **Retention** — a forever engagement hook | **Conversion** — taste premium, then upgrade |
| Denominated in | **tokens/requests** (a counter) | **µUSD** (a wallet balance) |
| Resets? | **yes, daily** (use-it-or-lose-it) | **no** — drawn down, then **expires** |
| Model scope | restricted to **cheap free model(s)** | **any** model they're entitled to |
| Modeled as | a **rate-limit / quota counter** | a **granted, expiring wallet bucket** |
| Costs *you*? | tiny (cheap model, capped) | real COGS per token |

Let the **entitlements layer route to the right one by model** (§1.1).

### 8.1 A — daily free quota → entitlement + resetting counter
"Free tier" is just the **default tier** everyone gets on registration — **no Stripe
subscription needed**. Its entitlement grants `model:free-default` + a **numeric
limit** (1000 tokens/day; the per-model-limit from the original goal). Enforce as an
**atomic, replica-safe counter** keyed `(userId, model-class, day)`:

- Reset on a **calendar-day boundary** (UTC or analytics TZ) — simplest/predictable.
- **Atomic increment** (or the reserve pattern) — a naive read-check-write races to
  overspend across replicas (§1.10).
- **Meter with debit = $0 but log the real COGS.** Free-to-user ≠ free-to-you;
  OpenRouter still bills you. Log the usage row with cost = COGS so `/admin/analytics`
  shows free-tier burn (ties into the usage-cost-accuracy path).

### 8.2 B — signup credit → a third ledger bucket
Extends the two-bucket model (§7.1) to three grant sources, all in the same
append-only ledger:

| Bucket | Source | Expires? | Spend order |
|---|---|---|---|
| **Signup credit** | one-time grant on registration | **yes** (e.g. 14–30 days) | **1st** |
| Plan allowance | premium renewal | monthly | 2nd |
| Purchased credit | top-ups | no | 3rd |

Spend **expiring-first** so nothing is wasted. The signup credit is what **gates
premium access for free users**: they can use premium models *while they have
credit*; at zero, premium locks (upgrade prompt) — but the **daily free quota keeps
working forever**, independent of the wallet. That's the whole funnel in one design.

### 8.3 The unified inference gate
```
request model M for a free user:
  if M is a free-tier model (entitlement: model:free-default):
      counter = dailyUsage(userId, today)
      if counter + est <= 1000: allow; increment atomically; log COGS, debit $0
      else: deny -> "Daily free limit reached — resets 00:00 UTC · upgrade"
  else (premium / any other model):
      if walletBalance (signup+plan+purchased) covers reserve:
          allow; meter µUSD via the reserve gate (spend expiring-first)
      else: deny -> "Out of credit — top up · upgrade"
```
Two gates, chosen by model, both driven by the entitlements layer. A free user can
use **both** in a day: burn the daily quota on the free model *and* spend signup
credit on a premium one.

### 8.4 Abuse & cost control (do not skip — free attracts farming)
Proportionate controls (consistent with the local-model threat model — don't
over-engineer, but these are essential):

- **Grant the signup credit exactly once per user — idempotent + audited.** Key on
  `userId`, granted on registration, never re-granted on re-login/re-verify.
  Double-granting free credit is a real bug class; guard with advisory-lock/CAS + a
  ledger row.
- **Require verified email (and/or Discord) before signup credit unlocks premium
  models** — raises the cost of farming. The daily quota can be more lenient.
- **Expire the signup credit** — it's a *trial*, not a permanent balance; bounds
  liability + creates urgency.
- **Hard rate limits on the free quota** — per-day token cap *and* a per-minute
  request cap (stops a script draining it instantly).
- **Restrict free/quota access to genuinely cheap models** — even fully abused,
  bounded cost. Never let the free path touch an expensive model without the credit
  gate.
- **Track free-tier COGS burn** in analytics to see what free costs and tune numbers.

### 8.5 Recommendation
Do **both**:
1. **Free tier = default entitlement** (`model:free-default` + 1000 tokens/day quota)
   — no Stripe, permanent, rate-limited, cheap model only, atomic daily counter,
   COGS-logged.
2. **Signup credit = a one-time expiring wallet grant** (idempotent, verified-gated),
   usable on any model, spent expiring-first — unlocks premium for free users until
   it runs out.

Standard freemium + trial-credit funnel: the daily quota retains everyone at
near-zero cost forever; the signup credit converts by letting them taste premium,
then hitting a clean upgrade wall.

Product calls to pin: **1000 tokens/day is tiny** (a couple of messages — is that the
intended friction?) and define the quota as **input+output tokens on a UTC-day
reset**.

---

## 9. Tax & pricing economics

### 8.1 Tax is a pass-through — NOT a token-price multiplier
Tax (VAT/sales tax) is not your money and not a cost you mark up. You collect it on
top of your price and remit to the government. It never touches margin — **do not
add a tax multiplier to token cost.**

Example — user tops up $10, pays $2 tax:
- The $2 is **not yours** ($12 charged, you hold + remit the $2).
- The wallet is credited **$10** (pre-tax); token pricing is computed against $10.

Setup: **tax-exclusive pricing** + **Stripe Tax** (calculates/collects/remits).
Nuance for prepaid credits: some jurisdictions tax at **top-up**, others at
**consumption** — confirm for your regions (tax advisor). Tax is orthogonal to token
math.

### 8.2 The fee that *does* eat margin: payment processing
Stripe processing ~**2.9% + $0.30** per top-up. This — not tax — is what a 5% token
markup fails to cover.

### 8.3 The math on a $10 top-up (COGS $2/M, charging $2.10/M = 5% markup)

| Line | Amount |
|---|---|
| User tops up (wallet credited) | $10.00 |
| Stripe fee (2.9% + $0.30) | −$0.59 |
| User spends $10 → 4.76M tokens → COGS (×$2/M) | −$9.52 |
| Gross token profit | +$0.48 |
| **Net profit** | **−$0.11 ❌ (loss)** |

At $2.10/M you **lose ~11¢ per $10 top-up** — the payment fee (~5.9%) exceeds the
token margin (~4.8%).

### 8.4 What to actually charge (on a $10 top-up)

| Goal | Price/M | Markup on cost |
|---|---|---|
| Break even after Stripe | ~$2.13/M | ~6.3% |
| **Net 5% profit** after Stripe | ~$2.25/M | ~12% |
| Net 10% after Stripe | ~$2.38/M | ~19% |

Sensitive to top-up size (flat $0.30): $5 top-up ≈ 8.9% fees, $20 ≈ 4.4%. Set a
**minimum top-up** (~$10+) so the $0.30 amortizes.

### 8.5 Clean architecture — don't bury fees in token price
Mixing fees into per-token pricing makes token price depend on top-up size
(incoherent). Keep them separate (fits the single pricing/commission seam):

1. **Token price = COGS × (1 + margin)** — pure, per-inference debit rate.
2. **Payment fees** → recover at the **top-up boundary** (top-up fee, minimum
   top-up, or margin headroom), not per token.
3. **Tax** → added on top at checkout (Stripe Tax), pass-through, never in token
   math.

### 8.6 Honest recommendations
- **5% is too thin** for reselling AI tokens — after ~6% payment overhead you're at/
  below break-even. Most wrappers mark up **20–100%+**. Target **≥15–20%**: $2/M →
  charge **~$2.40–2.60/M**.
- **COGS is likely > $2/M** — OpenRouter adds its own credit-purchase fee and
  per-model prices fluctuate. Define COGS as your **all-in** cost, make margin a
  **config value**, and derive the user price from live COGS — never hardcode.

---

## 10. Discounts, codes & seasonal offers

**Don't hand-roll this.** Stripe has first-class primitives (**Coupons** +
**Promotion Codes**) that correctly handle recurring vs one-time, proration on
upgrade, expiry, redemption caps, and per-customer limits. Hand-rolled discount math
on subscriptions is a classic billing-bug source.
(https://docs.stripe.com/billing/subscriptions/coupons)

> **Scope:** this section is about *discounting a payment* (percent/amount off).
> Codes that *grant features / models / credit* (e.g. "code A → memory for a month +
> $10 tokens") are a **different mechanism** — Stripe coupons can't do that — see
> **§13. Grant / redemption codes**.

### 10.1 Coupon vs Discount vs Promotion — the chain (rule → key → effect)

| Term | What it is | Analogy | Customer-facing? |
|---|---|---|---|
| **Coupon** | the *definition* of the reduction — 25% off (or $5 off) + a duration; the reusable rule | the **policy/recipe** | No — can exist with no code |
| **Promotion Code** | a *typeable code* (`SUMMER25`) that points at a coupon, with its own limits | the **ticket/key** you hand out | Yes — the string they enter |
| **Discount** | the *applied result* on a specific customer/subscription/invoice once redeemed | the **money taken off this bill** | Yes — shows on the invoice |

```
Coupon (the rule)  ──►  Promotion Code (the key)  ──►  Discount (the effect on the bill)
   25% off              "SUMMER25", max 100, exp Aug 31       −$2.50 on this invoice
```

- A **coupon** has no code by itself — you can apply it silently/directly to a
  subscription (an *automatic* seasonal offer, no code needed).
- A **promotion code** always references a coupon; it just adds who/when/how-many.
- **Many codes → one coupon** (`SUMMER25` + `INFLUENCER25` → same 25%-off rule, each
  with its own cap/tracking) lets you measure campaigns without duplicating the rule.
- "Discount" is also the everyday umbrella word for any reduction; in Stripe
  specifically, `Discount` = a coupon applied to a customer/subscription.

### 10.2 Coupon fields that matter
- **Percent vs fixed**: `percent_off: 25` or `amount_off: 500` + `currency`.
- **Duration** (⚠️ people get this wrong on subs):
  - `once` — first invoice only (typical seasonal promo)
  - `repeating` + `duration_in_months: 3` — N renewals
  - `forever` — **every renewal, permanently** — rarely what a seasonal offer wants.
- **`redeem_by`** — coupon expiry (the window's end).
- **`max_redemptions`** — global cap ("first 100 users").
- **`applies_to[products]`** — scope to specific tiers.
- Promotion code adds: **`code`**, its own **`expires_at`** + **`max_redemptions`**,
  **`restrictions.first_time_transaction`** (new customers), **`minimum_amount`**,
  and **`customer`** (bind a code to one user → referral/win-back codes).

### 10.3 Where discounts land in the two revenue flows
**Subscriptions (tiers) → pure Stripe.** Attach the coupon/promo code to the
subscription or Checkout session; Stripe applies the recurring discount and handles
coupon-**plus**-proration on upgrade automatically.

**Top-ups / wallet → a design choice (platform-specific):**

| Model | Mechanism | Effect |
|---|---|---|
| **Price discount** | Stripe coupon on the one-time top-up charge | ambiguous with a µUSD wallet ("how much credit did they get?") |
| **Bonus credit** *(recommended)* | **your ledger** grants extra µUSD | "top up $10, get $12 of credit" — a `source: promo` bucket (optionally expiring) |

For a credit wallet, **bonus credit is cleaner + a stronger offer**: you always
charge/recognize the real dollars, keep µUSD accounting exact, and it reads better.
Trade-off: bonus credit is **your** ledger logic (tagged grant + expiry + audit
row), not a Stripe coupon. So: Stripe coupons for *subscription* discounts,
bonus-credit for *top-up* promos.

### 10.4 Best practices / gotchas
- **Validate server-side** — never trust a client-applied discount (invariant
  #1/#6). Stripe validates promo codes at checkout; if *you* auto-apply a coupon or
  grant bonus credit, verify eligibility server-side.
- **One-per-customer + idempotent** — promo code per-customer limit **and** your own
  guard (idempotent on `userId+code`, advisory-lock/CAS + ledger row); same
  discipline as the signup-credit grant (§8.4).
- **Stacking = one coupon.** Stripe allows only one coupon per subscription/invoice
  by default. Decide explicitly if discounts stack (usually: no).
- **Campaign window ≠ coupon expiry.** `redeem_by`/`expires_at` handle the *end*;
  gate *availability/display* by a start date in your code.
- **Segment eligibility** (win-back, "signed up before X") is *your* logic →
  customer-bound promo codes or targeted bonus credit; don't expose a public code.
- **First-month-free**: prefer a Stripe **trial period** over a 100%-off coupon if
  you want *not* to charge a card upfront (trial delays the charge; a 100% coupon
  still collects a card and charges $0). "3 months 50% off" → `repeating` coupon.
- **Proration interaction**: a `repeating`/`forever` coupon carries to the new tier
  on upgrade — decide if that's intended.

### 10.5 Auditing & analytics
Log every redemption: who, which code/campaign, discount amount, timestamp. Stripe
records it on the invoice/subscription `discount` object, but **mirror it to your
audit log + `/admin/analytics`** to measure campaign ROI, redemption rate, and
discounted-cohort churn/LTV (§1.8).

### 10.6 Testing (Stripe CLI)
```bash
stripe post /v1/coupons -d "percent_off=25" -d "duration=once" -d "redeem_by=<ts>"
stripe post /v1/promotion_codes -d "coupon=<id>" -d "code=SUMMER25" \
  -d "max_redemptions=100" -d "restrictions[first_time_transaction]=true"
```
Apply in a test-mode Checkout, assert the discounted invoice, test expiry via
`redeem_by` + a test clock (§4.3).

---

## 11. Amount paid vs. amount credited (they are independent)

> **What the user *pays* and what you *credit* are two independent numbers. A
> discount reduces the *price*; it does not touch the *grant*. Never derive the
> wallet credit from the payment amount** (for subscriptions).

Look them up from **two different systems:**

- **How much was paid → Stripe tells you.** The `invoice.paid` webhook carries
  **`amount_paid`** (e.g. $15, net of the $5 coupon, tax broken out). Read it for
  your **revenue/accounting** records — never recompute it.
- **How much to credit → your plan config.** The allowance is an attribute of the
  **plan**, not the price. Premium → **$20 (20,000,000 µUSD)** regardless of whether
  they paid $15 (discounted), $20 (full), or $0 (comp). The webhook says *which*
  plan (via `price`/`product` id) + *that* it was paid; your config maps
  product → the $20 grant. (Stripe Entitlements stores only the boolean "has
  Premium"; the number is yours.)

The webhook yields **both** signals at once — `product = prod_PRO` → **credit $20**;
`amount_paid = 1500` → **record $15 revenue**. The $15 and $20 **never reconcile**;
different quantities, different ledgers (money collected vs value granted).

### The distinction: subscription-allowance vs top-up

| Flow | Credit comes from | Rule |
|---|---|---|
| **Top-up (pay-as-you-go)** | the **payment** | pay $15 → credit $15 (payment drives credit) |
| **Subscription allowance** (this case) | the **plan config** | Premium → credit $20, regardless of the $15 paid |

In a top-up you *do* read `amount_paid` to load the wallet; in a subscription you
*don't* — the allowance is a fixed plan benefit decoupled from the price.

### Is $20-for-$15 a loss? Not necessarily
$20 is **retail** credit; your **COGS** is lower (markup — e.g. ~1.6× ⇒ $20 retail
≈ $12.50 COGS), and most users don't consume 100% (**breakage**). So $15 revenue vs
$20 retail grant is usually profitable — the discount is a chosen CAC. Just confirm
the worst case (full $20 consumed) still clears the discounted $15, or accept it as
acquisition cost.

### Mechanics
- **Credit once per period, idempotent on the invoice id** — no double-load on retry.
- **Two records**: money side ($15 → revenue/analytics) + allowance side ($20 →
  wallet ledger, `source: allowance`, expiring). Don't fold them together.
- **µUSD integer math** — $20 = 20,000,000 µUSD.

---

## 12. Refunds, chargebacks & clawbacks

> **Your platform *computes* the refundable amount; Stripe *executes* the money
> movement.** Neither can do the other's job.

### 12.1 "Amount used" has two meanings — decide which
- **Consumption-based** (matches the token model): µUSD/tokens actually spent from
  the allowance. **Only your ledger knows this** — Stripe has no idea. *You* compute
  the deduction.
- **Time-based proration**: fraction of the period elapsed. **Stripe computes this**
  natively on cancel.

### 12.2 The discount is a non-issue on refunds
The coupon was applied at charge time, so Stripe **captured $15, not $20**. A refund
is computed against the **amount paid ($15)** and Stripe **hard-caps** any refund at
the captured amount — you can't refund more than $15. The $5 "off" never enters the
refund math. Automatic.

### 12.3 Who does what

| Step | Owner |
|---|---|
| User requests refund / admin initiates | **You** (admin/support — don't make cash refunds fully self-serve; fraud risk) |
| Compute value consumed from the allowance | **You** — the ledger is the only source |
| Compute refundable = paid − consumed (per policy) | **You** |
| Execute the money refund | **Stripe** — Refund API, capped at $15, reverses tax |
| Revoke entitlement + claw back remaining allowance | **You** |
| Write the audit row (actor, amount, consumed, reason) | **You** |

### 12.4 Worked example
Paid **$15** (after $5 coupon); plan included **$8** allowance; consumed **$6**
(retail). Policy: refund = $15 − $6 = **$9**. *You* compute $9 → call Stripe Refund
for $9 → revoke Premium, expire the remaining $2, write the audit row. *Stripe*
returns $9 + reverses proportional tax.

### 12.5 Gotchas
- **Stripe does NOT return the processing fee on a refund** — you paid ~$0.59 to
  collect $15; refunding, you **eat that ~$0.59** (non-recoverable). A refunded
  transaction is a net loss beyond the refunded amount — factor into policy and into
  retail-vs-COGS valuation.
- **Refund ≤ captured amount** — Stripe enforces; no over-refund.
- **Revoke entitlement + claw back allowance atomically with the refund**, idempotent
  on the refund id (advisory-lock/CAS) — else a user gets refunded *and* keeps
  access/leftover credit.
- **Consumption valuation is a policy call** — deduct used tokens at **retail**
  (fairer to you) or **COGS** (generous). Pin it.
- **Tax** — Stripe reverses the tax portion; don't hand-adjust.
- **Chargebacks** = the involuntary version — same revoke-access flow, driven by a
  `charge.dispute` webhook, and you *also* pay a dispute fee. Handle that path.

---

## 13. Grant / redemption codes (feature + credit bundles)

> Codes like "**A** → memory for a month + $10 tokens" or "**B** → privacy + $5
> tokens + models M1/M2" are **not Stripe coupons.** A coupon only reduces a
> *payment*. These grant *value + access* with no payment required — a **redemption
> code** system on your entitlements + ledger layers.

### 13.1 Two different kinds of "code" — don't conflate

| Kind | What it does | Owner |
|---|---|---|
| **Discount code** (Stripe Promotion Code, §10) | reduces a *payment* | **Stripe** |
| **Grant / redemption code** (A, B) | grants *features + models + credit*, no payment | **You** |

Codes A/B grant value + access (no discount) → purely the second kind. Stripe is
uninvolved unless a code *also* discounts a purchase (§13.5).

### 13.2 Model: a code → bundle-of-grants registry
Each code is a versioned, admin-editable, zod-validated data row (like plan/catalog
config) mapping to a bundle:

```
CODE "A" = {
  entitlements: [ { feature: "memory", durationDays: 30 } ],
  credit:       { microUsd: 10_000_000, source: "promo", expiresDays: 30 },
  limits:       { maxRedemptions: 1000, perUser: 1, expiresAt: <date> },
}

CODE "B" = {
  entitlements: [ { feature: "privacy" },          // permanent (or give a duration)
                  { model: "M1" }, { model: "M2" } ],
  credit:       { microUsd: 5_000_000, source: "promo" },
  limits:       { ... },
}
```

On redemption, your platform (server-side, idempotent):
1. **Validates** — exists, not expired, under cap, not already redeemed by this user.
2. **Applies the bundle** — unions the entitlement grants (each with its own
   `expiresAt`, so "memory for a month" auto-revokes after 30d via derive-on-read) +
   credits the wallet `promo` bucket.
3. **Audits** it (who, code, what granted, when).

It reuses **two mechanisms you already have**: the **entitlements layer** (§1.1) for
feature/model grants + the **wallet ledger** (§7/§8) for credit — unified under one
code. "Memory for a month" = a time-boxed entitlement; "$10 token" = a µUSD grant;
"M1/M2" = model entitlements.

### 13.3 This is the payoff of the entitlements abstraction
Because every guard reads `getEntitlements()`, adding "code C grants X" is a **data
row, not code** — no new `if`-checks. The memory feature just checks
`ent.can("feature.memory")`; it doesn't care whether that came from Premium, an admin
comp, or code A. (This is the "guards easy to reuse for future features" goal.)

### 13.4 Best practices (same discipline as signup credit, §8.4)
- **Idempotent, one-per-user, capped, expiring** — a grant code is free value → a
  farming target. Server-side validation, per-user + global caps, verification gate
  if valuable, advisory-lock/CAS + a ledger row so a double-submit can't double-grant.
- **Stacking / conflict policy** — if a user redeems A then B: entitlements
  **union**, credits **add** (separate buckets), durations run **independently**.
  Decide + document (does re-redeeming memory *extend* or *ignore*?).
- **Expiry is automatic** — grants lapse via derive-on-read; promo credit expires per
  its bucket rule. Nothing to manually revoke.
- **Audit + analytics** — log every redemption; track which codes drive
  retention/conversion in `/admin/analytics`.

### 13.5 If a code must ALSO discount a purchase
It's both kinds at once: attach a **Stripe coupon** for the money-off part **and**
carry the entitlement/credit bundle on your side (the redemption record holds an
optional `stripeCouponId` alongside the grants). Feature/credit grants are always
your job; Stripe only moves money.

---

## 14. Risks, compliance & operational gaps

> The mechanics above are covered; these are the **legal/compliance, involuntary-
> churn, and accounting** realities that don't show up until they bite. The first
> two are **pre-launch blockers**, not features. *(Areas to investigate with a
> payments/tax/legal specialist — not legal advice.)*

### 🔴 Critical — could change the processor choice or freeze funds

1. **⚠️ Adult/NSFW content + Stripe = existential risk (resolve FIRST).** Char has
   "After Dark"/NSFW content, and **Stripe's ToS restricts/prohibits many adult
   categories.** Mainstream processors (Stripe, PayPal, Braintree) routinely
   **freeze accounts + hold funds** (90–180d reserves) for adult content. If the
   paid experience touches NSFW you may need a **high-risk/adult processor**
   (CCBill, Segpay, Verotel, Vendo, Epoch), crypto/alt rails, and/or separation of
   the SFW billing entity from NSFW content. **Verify Stripe's restricted-business
   list against actual content before building on Stripe** — this can reroute the
   entire payments stack.

2. **Prepaid credit is a legal liability, not just a number.** Unused wallet
   balances can fall under **stored-value / gift-card / unclaimed-property
   (escheatment)** law — some US states require remitting unused balances; several
   jurisdictions **prohibit expiring *paid* credit**. Constrains the "purchased
   bucket expires? no" decision: expiring *granted* credit (promo/allowance/signup)
   is fine; expiring *paid* top-ups may be illegal. Answer before launch.

3. **Auto-renewal & cancellation law.** FTC "click-to-cancel", California ARL, EU
   rules require clear renewal disclosure at signup, **advance renewal reminders**,
   and **cancellation as easy as signup** (no retention mazes). Non-compliance =
   fines + chargebacks. Build the cancel flow + emails to this.

### 🟠 Important — money lost or compliance missed

4. **Tax *registration*, not just collection.** Stripe Tax *calculates*; it does not
   register you. Register where you have **nexus** — **EU VAT on digital services to
   consumers has a *zero* threshold** (owe from the first sale cross-border), plus US
   per-state economic nexus. Real trap for a global digital product.

5. **Involuntary churn recovery.** 20–40% of churn is *failed payments*, not
   cancels. Need **Stripe Card Account Updater** (auto-refresh expired cards),
   **pre-dunning** ("card expires soon"), and Smart Retries tuning — separate from
   the dunning *state machine* (§1.2). Without it you silently bleed payers.

6. **Chargeback & fraud management.** Digital goods **+ adult = high chargeback /
   friendly-fraud risk.** Exceed ~**1% chargeback rate** → network monitoring
   programs or termination. Need fraud screening (**Stripe Radar**, below), **3DS/SCA**
   on risky charges, and a dispute-response workflow. Compounds risk #1.

   **What Stripe Radar is / solves:** Stripe's built-in ML fraud detection. It scores
   every payment's fraud risk in real time — trained on Stripe's *entire network*, so
   it recognizes a card/device that committed fraud elsewhere on Stripe even on its
   first hit to your site — and **auto-blocks**, **requests 3DS**, or **allows**
   accordingly. Adds a **rules engine** (block/review/challenge on country, CVC
   mismatch, failed-attempt velocity, etc.), a **manual review queue**, and
   **allow/block lists**. It solves:
   - **Stolen-card payments** — caught before the charge succeeds.
   - **Chargebacks** — stops fraud *before* it becomes a dispute (each dispute =
     amount + dispute fee + a hit to the rate that can get you terminated).
   - **Card-testing attacks** — bots probing thousands of stolen numbers via your
     checkout / **wallet top-up** (a prime cash-out vector) — detected + blocked.
   - **The false-decline balance** — ML catches fraud while minimizing rejected real
     customers, which a naive "block risky countries" rule can't.

   **Why it matters here:** digital goods (instant, no shipping to verify) + prepaid
   top-ups (card-testing / cash-out target) + adult (friendly fraud) make you a
   high-fraud target — fraud control is part of *keeping* a processor, not polish.
   **Cost:** a baseline of Radar is **included** with standard Stripe payments;
   **Radar for Fraud Teams** (custom rules, review queue, analytics) is a small
   per-transaction add-on — budget for it given the risk profile. Confirm current
   rate at Stripe's pricing page.

   **Failed-payment response — do NOT ban the account on "N failed tries."** Wrong
   lever, wrong granularity: most failed payments are *legit* (expired card, wrong
   CVC, insufficient funds, bank declining an adult merchant) — a count-triggered ban
   maximizes false positives and burns real customers. Key on the **pattern**:
   - **N retries of the *same* card** → innocent → friendly error + gentle cooldown.
     **Never a ban.**
   - **N *different* cards from one account/IP/device in a short window** → the
     carding signature → **hard-block the top-up surface + flag for review.**

   Use a **graduated, reversible ladder on the *payment surface*, not the account**:
   (1) soft error + guidance (allow ~3–5 tries) → (2) **cooldown + CAPTCHA** after a
   few fails → (3) **3DS/SCA** on risky retries → (4) **temporary block of payment
   attempts** (this user/IP/device) → (5) review/suspend only on **strong evidence**
   (many distinct cards, confirmed stolen hits, chargebacks). Rules:
   - Key on **IP + device fingerprint + card-velocity**, not solely `userId`
     (carders rotate cards + spin up throwaway accounts).
   - **Blocking payment ≠ blocking the platform** — a declined card must NOT lock a
     user out of the free tier or the balance they already paid for. Restrict only
     the top-up action.
   - **Lean on Radar for detection; your layer does rate-limit + CAPTCHA + cooldown**
     and protects the **decline rate** (the metric that gets *you* flagged). The goal
     of throttling is to stop a flood of declines accumulating against your Stripe
     account — not to punish users.
   - **Audit + alert** on every block and on aggregate decline rate; reserve account
     suspension for confirmed fraud via review, never a silent count-triggered ban.
   - Suggested defaults: ~**3–5 attempts / same card** then cooldown; **≥3 distinct
     cards** from one account/IP/device in a short window → hard-block + flag.

7. **Revenue recognition / deferred revenue / breakage.** A $20/mo charge is a
   **liability earned over the month**; **prepaid wallet balance is unearned
   revenue** until consumed; **breakage** (unspent credit) has its own treatment.
   Matters for taxes, audits, diligence — structure the ledger to support it now.

### 🟡 Worth knowing — operational & technical

8. **Idempotency keys on *outbound* Stripe calls too** (create-subscription/refund/
   checkout), not just webhooks — so a retry/double-click can't duplicate charges.
9. **Metering reconciliation & negative balances.** Policy for **provider-reported
   cost ≠ estimate** (usage-cost-accuracy) and for **negative balance** (claw back on
   next top-up as debt, or eat it?).
10. **Webhook reliability engineering** — monitoring/alerting on webhook failures, a
    **replay** path, reconciliation backstop (Stripe retries only ~3 days). A dead
    endpoint = revenue + entitlement drift.
11. **PCI scope — stay on Stripe Checkout/Elements.** Never build custom card fields
    (jumps from trivial SAQ-A into heavy PCI-DSS). One-way door.
12. **Multi-currency, local payment methods, wallets** — presentment currency, PPP
    pricing, Apple/Google Pay, region-local methods; material conversion impact.
13. **Metrics to run on:** MRR/ARR, **voluntary vs involuntary churn**, LTV, CAC,
    ARPU, cohort retention, **failed-payment recovery rate**, **breakage** — in
    `/admin/analytics`, not just raw revenue.
14. **Operational tooling** — support needs to comp, refund, resend receipts, answer
    "why did this charge happen?" or every billing question is an eng ticket.

### On the horizon (not urgent)
Gifting subscriptions; team/multi-seat plans; pause-instead-of-cancel; SLA/outage
credits (inference down during a paid period → extend?); B2B invoicing with tax IDs
(EU reverse-charge).

**Headline:** resolve **(1) whether Stripe will process the NSFW content** and
**(2) the legal status of the prepaid wallet** *before* writing billing code — they
are showstoppers. Everything else here is important but incremental.

---

## 15. Vendor lock-in & the `PaymentProvider` abstraction

> Staying on Stripe creates **some** lock-in — but it's **moderate, mostly your
> architectural choice**, and the boundary design (Division of responsibility)
> already minimizes it. Stripe is also relatively migration-friendly.

### 15.1 What's actually sticky
- **Card tokens** (the big one) — you never hold PANs; Stripe stores tokens. Leaving
  = a **PCI-compliant vault migration** (Stripe transfers tokenized cards to another
  compliant processor). Portable, but a formal process, not a CSV export.
- **Stripe-native features** — Radar, Tax, Billing (proration/dunning/Entitlements),
  Checkout, Portal, test clocks. The more you adopt, the more you'd rebuild. Radar +
  Tax are the hardest to replicate.
- **API + webhook integration code** — your code speaks Stripe's schema.
- **Live subscription state + billing anchors** — recreated on migration (after the
  card migration).

### 15.2 What's NOT locked (the valuable part)
- **Customers, emails, money** — your DB / your bank, not trapped.
- **Plan/pricing definitions** — versioned Postgres config → you own them; Stripe
  just holds prices you can recreate.
- **Entitlements, wallet, ledger, metering, enforcement** — all yours by design.
  Stripe owns only money + lifecycle behind the webhook seam.

### 15.3 The key insight
**The boundary architecture *is* the anti-lock-in strategy.** The coupling surface is
small + isolated: a billing adapter (checkout / create-update-subscription / refund)
+ webhook ingest. Everything else is already Stripe-agnostic.

### 15.4 How to shrink it further (cheap, do now)
1. **Put Stripe behind a `PaymentProvider` port** — the app calls
   `provider.createCheckout()` / `provider.refund()`, never the Stripe SDK scattered
   everywhere. Swapping processors = replacing one adapter.
2. **Keep the source of truth in your DB** (already the plan) — never rely on Stripe
   as the *store* for anything you'd migrate.
3. **Mirror every depended-on Stripe state** via webhooks (already done) — survive a
   Stripe outage / know who's active without calling Stripe.
4. **Weigh each Stripe-only feature vs its coupling** — Tax + Radar worth it;
   Entitlements API optional (you can keep the mapping in your own config).
5. **Store plan ↔ processor-price-id mapping in config** — re-pointing is a config
   change.

### 15.5 The NSFW synergy (why multi-processor is probably right anyway)
The adult-content risk (§14.1) may **force a second processor** (Stripe for
SFW/cards + a high-risk processor for adult). That *requires* the `PaymentProvider`
abstraction — which is the same thing that kills lock-in. Designing for
**multi-processor from the start** solves both at once, and mitigates the scarier
dependency: 100%-through-one-processor means all revenue + a **90–180 day fund hold**
if Stripe freezes you; splitting revenue removes that single point of failure.

### 15.6 The honest caveat
**Some lock-in is rational — don't over-engineer processor-agnosticism.** A fully
abstract billing engine (or self-hosting Lago/Kill Bill) to avoid all coupling is a
big cost that rarely pays off early. Target **"moderate, deliberately-bounded
coupling behind an adapter"** — not "avoid Stripe," not "processor-agnostic on day
one."

---

## 16. Payment processor alternatives

> "Alternative to Stripe" means two different things — a processor that *permits
> adult content* (the group that matters for §14.1) vs a general billing platform.
> Names below are from general knowledge — **not verified** for current terms, fees,
> region coverage, or fit to your exact content; confirm before committing.

### 16.1 🔴 High-risk / adult-friendly processors (the group that matters for NSFW)
These *permit* adult content, which Stripe/Adyen/Braintree restrict (§14.1) — the
only group that actually solves the NSFW problem:
- **CCBill**
- **Segpay**
- **Verotel**
- **Vendo**
- **Epoch**

### 16.2 Mainstream card processors (Stripe-equivalent; card-vault migration targets)
General-purpose, but carry the **same adult-content restrictions as Stripe** — solve
"another big processor," not the NSFW problem:
- **Adyen**
- **Braintree** (PayPal)

### 16.3 Open-source / self-hostable billing engines (replace Stripe *Billing*, not the gateway)
Own the subscription/billing logic; still need a payment gateway underneath (§2):
- **Lago** (AGPLv3, self-host; entitlements built in)
- **Kill Bill** (Apache-2.0, battle-tested)
- **Meteroid** (newer OSS)

### 16.4 Entitlement / subscription-management layers (on top of Stripe — not replacements)
Add entitlement/limit/paywall management above Stripe (§2):
- **Schematic** (Stripe-native entitlement layer)
- **Stigg** (entitlement infra, numeric limits)
- **Chargebee**, **Recurly**, **Maxio** (subscription-management platforms)

**Practical takeaway:** the group that actually fits your situation is the
**high-risk/adult processors (CCBill, Segpay, Verotel, Vendo, Epoch)** — Adyen/
Braintree inherit Stripe's adult restrictions. Realistic architecture (§15.5):
**Stripe behind a `PaymentProvider` port for the SFW/card side + one high-risk
processor for the adult side.**

---

## 17. Open decisions (owner's to make)

1. **Wallet interaction model** (§1.6 / §7) — gating-only vs monthly-allowance vs
   quota+overage. *(Leaning: monthly-allowance, two-bucket.)*
2. **Plan/bundle definitions as versioned Postgres data** (§1.4) — recommended yes,
   matching the catalog work.
3. **Bucket design** (§7.1 / §8.2) — signup → allowance → purchased, expiring-first,
   use-it-or-lose-it.
4. **Fail direction per surface** (§1.9) — fail-closed on spend, fail-soft on reads.
5. **Bundle modeling** — recurring add-on vs one-time (affects Stripe fees, §3).
6. **Token margin %** and **minimum top-up** (§9) — recommend ≥15–20% + $10 minimum.
7. **Grace-window length** and **downgrade timing** (§1.2).
8. **Free-tier numbers** (§8) — daily quota size (1000 tok/day is tiny) + reset TZ;
   signup credit amount + expiry (14–30d); verification gate before premium unlock.
9. **Top-up promo mechanism** (§10.3) — ✅ DECIDED + SHIPPED 2026-08-10: bonus
   credit, provider-agnostic, NO Stripe Coupons (`src/lib/billing/promo/` — the
   promo ledger contract in billing-reserve-and-reasoning.md §9). Redemption
   codes (§13's credit half) shipped in the same slice with **expiring grants**
   (per-grant `remaining_micro`, promo-spends-first FIFO, expiry clawback) —
   the subscription session can reuse that machinery for expiring allowance
   buckets. Signup credit (§8.2) deliberately DEFERRED to that session; it
   slots in as a new campaign kind.
10. **Discount stacking policy** (§10.4) — allow stacking or one coupon only
    *(leaning: one only)*.
11. **Refund basis** (§12.1) — consumption-deduction vs time-proration vs both.
12. **Refund consumption valuation** (§12.5) — retail vs COGS *(leaning: retail, to
    cover the non-refunded processing fee)*.
13. **Grant-code stacking policy** (§13.4) — extend vs ignore on re-redeem; how
    multiple codes' entitlements/credits/durations combine.
14. **🔴 Payment processor for NSFW** (§14.1) — Stripe vs high-risk/adult processor
    vs split — **pre-launch blocker**.
15. **🔴 Paid-credit expiry policy** (§14.2) — can/should purchased top-ups expire,
    given stored-value/escheatment law — **pre-launch blocker**.
16. **Multi-processor from day one?** (§15.5) — single `PaymentProvider` adapter now
    vs build the abstraction for Stripe + a high-risk processor upfront.
17. **Which high-risk processor** (§16.1) — CCBill / Segpay / Verotel / Vendo / Epoch,
    pending a verified comparison (terms, fees, region, API).

---

## 18. Sources

- Stripe Entitlements — https://docs.stripe.com/billing/entitlements
- Create a feature — https://docs.stripe.com/api/entitlements/feature/create
- Attach a feature to a product — https://docs.stripe.com/api/product-feature/attach
- Test your Billing integration — https://docs.stripe.com/billing/testing
- Simulate subscriptions (test clocks) — https://docs.stripe.com/billing/testing/test-clocks/simulate-subscriptions
- `stripe trigger` — https://docs.stripe.com/cli/trigger
- Webhooks with subscriptions — https://docs.stripe.com/billing/subscriptions/webhooks
- Coupons & promotion codes — https://docs.stripe.com/billing/subscriptions/coupons
- Stripe Billing pricing — https://stripe.com/billing/pricing
- Stripe pricing & fees — https://stripe.com/pricing
- Schematic (entitlements for Stripe) — https://schematichq.com/blog/entitlements-for-stripe
- Schematic vs Lago — https://schematichq.com/blog/schematic-vs-lago-choosing-between-speed-and-openness-in-modern-billing
- Stigg (entitlements) — https://www.stigg.io/blog-posts/metronome-alternatives
- Kill Bill — https://github.com/killbill/killbill
- Meteroid (OSS billing) — https://www.meteroid.com/blog/best-open-source-billing-systems-for-saas-paas-and-iaas-in-2026

---

## Related internal docs

- `docs/architecture/auth.md` — auth, isolation, 2FA (the guard patterns to mirror).
- Payments & billing (prepaid µUSD wallet, reserve gate, ledger, Stripe webhooks) —
  the primitives this feature builds on.
- `docs/archive/code-quality/code-fragility-audit.md` — rules #5 (closed unions), #6 (isolation), #7
  (Loaded<T>), #8 (locks/CAS) that this feature must obey.
