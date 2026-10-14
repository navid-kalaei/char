# Promotions — redemption codes, top-up bonuses & expiring grants

Status: **shipped 2026-08-10** (backend + admin APIs; admin + user UI shipped
2026-08-10 — `/admin/promo` and the `/settings/billing` redeem/offers surface,
§7). Companion docs: the money contract lives in
[`billing-reserve-and-reasoning.md`](billing-reserve-and-reasoning.md) §9
("The promo ledger contract"), the provider-loss posture in
[`../operations/stripe-survival-plan.md`](../operations/stripe-survival-plan.md) §9,
day-to-day operation in
[`../operations/promotions-runbook.md`](../operations/promotions-runbook.md),
and the original product thinking in
[`../roadmap/monetization/tier-subscription-planning.md`](../roadmap/monetization/tier-subscription-planning.md)
§10/§11/§13.

---

## 1. Why it exists, and the one decision everything follows from

Char's revenue is a prepaid µUSD wallet funded by two rails (Stripe cards,
NOWPayments crypto). The promotion engine adds two marketing instruments:

- **Redemption codes** — a typeable code grants wallet credit ("here's $2 to
  try premium models").
- **Top-up bonuses** — a qualifying top-up grants extra credit ("pay $10, get
  $12"). This is the §10.3-recommended *bonus credit* model: the user is always
  charged the real dollars; the offer is extra ledger credit, not a reduced
  price.

**The one decision: the engine is provider-agnostic by construction.** No
Stripe Coupons, no Promotion Codes, no provider-side discount object of any
kind. Every campaign rule, code, grant, cap, and reversal lives in our
Postgres and moves money only through our wallet ledger. Consequences:

- A campaign behaves **identically on every rail** (a crypto top-up earns the
  same bonus as a card top-up).
- Losing a provider account — the existential risk the survival plan §9 is
  built around — cannot touch a running campaign; promotions keep working
  mid-migration to a replacement processor.
- There is no "discount the payment" instrument. If a payment-price discount
  is ever needed (it only makes sense once subscriptions exist), that is a new
  slice — see §9.

## 2. Concepts

The vocabulary deliberately mirrors Stripe's coupon → promotion-code →
discount trio (§10.1 of the planning doc), because that separation is correct:

| Concept | Table | What it is |
| --- | --- | --- |
| **Campaign** | `promo_campaign` | The *rule*: kind, config, budget, window, status. One campaign = one offer. |
| **Code** | `promo_code` | The *typeable key* to a `redemption_code` campaign. Many codes may point at one campaign (a public `SUMMER25X` and 500 generated influencer codes can share one rule/budget). Bonus campaigns have no codes. |
| **Redemption** | `promo_redemption` | The *applied grant*: who, how much (snapshotted), how much is left, when it expires. Also the per-grant accounting record for expiry and clawback. |

Campaign **kinds** (a closed set, `assertNever`-dispatched). Two are
admin-authored (`ADMIN_CAMPAIGN_KINDS`, the only ones the create form and
`POST /api/admin/promo/campaigns` accept):

- `redemption_code` — config `{ amountMicro, expiresDays? }`.
- `topup_bonus` — config `{ minTopupMicro, bonusPercent XOR bonusMicro,
  maxBonusMicro?, everyTopup, perUserCapMicro?, expiresDays? }`.

Two are **system singletons** (`SYSTEM_CAMPAIGN_KINDS`): code seeds the one
row under a fixed id (absent-only, `created_by='system'`) and grants from it;
an admin can pause/end them like any campaign, and `createCampaign` refuses
the kind (`wrong_kind`), so a second row can never exist:

- `studio_first_free` (id `studio-first-free`) — config `{}`; the amount is
  computed live (docs/architecture/studio.md).
- `signup_grant` (id `signup-grant`, shipped 2026-10-14) — the flat **welcome
  credit**, config `{ amountMicro ≤ MAX_CUSTOM_CODE_GRANT_MICRO ($5),
  expiresDays (required, ≤ 365) }`, seeded at $1.00 / 14 days with a $200
  budget. Admin-editable on `/admin/promo/signup-grant`; an edit changes the
  NEXT grant only (amount and `expires_at` are snapshotted on the
  redemption). See §5.6.

Campaign **status machine** (`canTransition` in `promo-config.ts`):
`draft → active ⇄ paused`, anything `→ ended` (terminal). Nothing re-enters
`draft`; `ended` is forever.

## 3. Data model

All in `src/db/schema/billing.ts`, applied by migration `0043`. Money columns
are `bigint` µUSD; ids are `newPublicId()` text (12-char humane ids) except
redemptions/audit rows (uuid). No FKs — the billing-domain convention.

```
promo_campaign                          promo_code
  id            text PK                   id              text PK
  name          text                      campaign_id     text  → campaign
  kind          redemption_code|topup_bonus  code         text UNIQUE (stored NORMALIZED)
  status        draft|active|paused|ended    max_redemptions int NULL (NULL = unlimited)
  starts_at/ends_at  timestamptz NULL     redeemed_count  int
  config        jsonb (zod per kind)      disabled        bool
  budget_micro  bigint NULL  ── hard      expires_at      timestamptz NULL
  granted_micro bigint       ── liability CHECK redeemed_count <= max_redemptions
  created_by    text            ceiling
  CHECK granted <= budget

promo_redemption                        promo_audit (append-only)
  id            uuid PK                   id, campaign_id, actor, action,
  campaign_id   text                      detail jsonb, created_at
  code_id       text NULL (NULL = bonus)
  user_id       text
  amount_micro  bigint   ← SNAPSHOT of the grant at redemption time
  remaining_micro bigint ← expiring-grant accounting (see §5.3)
  expires_at    timestamptz NULL
  dedupe_key    text     ← userId (codes) | topup:<provider>:<topupKey> (bonuses)
  UNIQUE (campaign_id, dedupe_key)
```

Key modelling choices:

- **`dedupe_key`, not `UNIQUE(campaign_id, user_id)`**: code redemptions,
  first-top-up bonuses and the studio free grant use the person's promo
  identity (once per PERSON *per campaign* — even across different codes of
  that campaign, and across a deleted-and-recreated account): an HMAC of the
  normalized verified email, `promo-identity.ts` (billing audit F7). An
  unverified user, and rows written before F7, key on the userId.
  `everyTopup` bonuses use the top-up's provider reference, which is what
  lets them grant repeatedly while staying exactly-once *per top-up* across
  webhook redeliveries.
- **`amount_micro` is a snapshot.** The ledger credit, the backstop sweep, and
  the clawback all read the redemption row, never the (mutable) campaign
  config — an admin edit between commit and credit can't change what lands.
- **`granted_micro` is maintained in the same guarded UPDATE that admits a
  grant**, so `budget_micro` is a *hard* ceiling under concurrency, not a
  report. The DB CHECK is a backstop, not the guard.
- Indexes: `promo_code(code)` unique (the lookup), `promo_redemption(user_id,
  expires_at)` (FIFO consumption + expiry sweep), `(created_at)` (backstop
  scan). All verified index-scans at 0.5–1 M rows via `npm run db:explain`.

## 4. The money contract (invariants — new code must preserve these)

Everything promo does to money goes through the existing wallet primitives
(`credit`/`adjust`/`applyLedger` in `src/lib/billing/wallet.ts`), which means
the wallet's core invariant — `wallet.balance_micro == SUM(wallet_ledger)` —
is structurally preserved. On top of that:

1. **One ledger source**: `PROMO_SOURCE = "promo"` (defined in
   `margin-sql.ts`, pinned by tests to never be a payment-provider id). Promo
   grants must never count as "real money in" or share a rail's idempotency
   namespace.
2. **One `ref_id` scheme**: `<redemption uuid>` for grants,
   `expire:<uuid>` for expiry reversals, `clawback:<uuid>` for bonus
   withdrawals. The ledger's `(source, ref_id)` partial unique index is the
   **exactly-once guard for every promo money movement** — and one anti-join
   (`NOT EXISTS … WHERE source='promo' AND ref_id = r.id::text`) finds any
   redemption whose credit never landed.
3. **Guarded UPDATEs with rowcount checks**: every cap/liveness condition
   (status, window, kind, budget, disabled, code expiry, max_redemptions) is
   folded into the UPDATE's `WHERE`; 0 rows affected aborts the whole
   transaction. Under READ COMMITTED, a blocked writer re-evaluates the WHERE
   against the winner's committed row — that is what makes last-slot races and
   budget races correct without `SERIALIZABLE`.
4. **Lock order: campaign row → code row**, in every writer (the bonus path
   locks only the campaign). Deadlock-free by construction, and the campaign
   row lock is the serialization point for per-user bonus rules.
5. **The bonus hook never throws and runs on every settled delivery** —
   a promo bug must never 500 a money webhook, and redelivery is what heals a
   bonus lost to a crash (the dedupe key makes re-runs no-ops).
6. **Bonuses are clawback-aware**: a refund or dispute of the funding charge
   withdraws the FULL bonus (policy: the bonus was conditional on the purchase
   standing; a partial refund still voids it). May take the wallet negative —
   the same accepted posture as `clawbackForCharge`; `wallet-went-negative`
   alerts fire.
7. **Credit and redemption-row are separate transactions on purpose** (the
   wallet lock and the campaign lock are never held together). The only
   failure window — process death between them — is closed by the backstop
   sweep within one reconcile tick (§5.5).

## 5. Flows

### 5.1 Redeeming a code

`POST /api/promo/redeem` (`src/app/api/promo/redeem/route.ts`) → `redeemCode`
(`src/lib/billing/promo/promo.ts`):

```
withUser (session, 18+ lockout, ban gate)
  → rate limit, BEFORE any promo query   per-IP first (3× budget), then per-user
  → zod body { code }
  → verified-email gate                  free credit attracts throwaway accounts
  → normalizeCode()                      trim, strip spaces/dashes, uppercase;
                                         malformed → invalid_code, zero queries
  → resolve code ⋈ campaign (one SELECT) — advisory only; the tx re-checks live
  → parse campaign config (zod)          parse failure = tamper signal → alert
                                         + fail CLOSED
  → ONE TRANSACTION
      (a) UPDATE promo_campaign          granted += amt  WHERE active AND in
                                         window AND kind matches AND
                                         granted + amt <= budget      [0 rows → abort]
      (b) UPDATE promo_code              redeemed_count += 1 WHERE NOT disabled
                                         AND not expired AND under max [0 rows → abort]
      (c) INSERT promo_redemption        amount + remaining snapshot, expiry
                                         computed from config; ON CONFLICT
                                         (campaign, dedupe) → abort   [conflict → already_redeemed]
  → credit({ source:'promo', refId: redemptionId, … })   separate tx, idempotent
  → 200 { amountUsd, balanceUsd }
```

Failure surface, by design **uniform**: unknown code, expired code, disabled
code, exhausted code, paused/ended/not-yet-started campaign, and blown budget
ALL return the same `400 {code:"invalid_code"}` body — the response leaks
nothing about which codes exist or why one stopped working
(anti-enumeration). The only distinct failures: `409 already_redeemed` (the
caller proved the code by redeeming it — nothing left to leak), `403
email_unverified`, `429 rate_limited` (+`Retry-After`). Every failed attempt
feeds `notePromoRedeemFailure` → a payment-watch burst alert (5-in-10-min),
which is the alerting backstop that still fires when the fail-open DB rate
limiter is degraded.

### 5.2 Top-up bonuses

`applyTopupBonus({userId, provider, topupKey, topupMicro, providerTxRef?})` is
called by **both rails** on every settled event:

- Stripe: `creditCheckoutSession` (covers `checkout.session.completed` AND
  `async_payment_succeeded`), `topupKey = session.id`, `providerTxRef =
  payment_intent` — the charge-linking ref clawback needs later.
- NOWPayments: `settleFinishedPayment` (covers the IPN path AND the 5-min
  reconcile sweep), `topupKey = payment_id`. No `providerTxRef` — crypto has
  no chargebacks, so no clawback path exists.

Per active `topup_bonus` campaign (campaigns **stack** — see §9):

```
compute bonus     percent-of-topup (floored) or flat, clamped by maxBonusMicro;
                  0 if topup < minTopupMicro
ONE TRANSACTION
  guarded campaign UPDATE (budget+liveness)          [0 rows → skip, no partial grant]
  if !everyTopup:   any prior redemption in this campaign for this user → skip
  if perUserCapMicro: SUM(user's grants) + bonus > cap → skip WHOLE bonus
  INSERT promo_redemption (dedupe_key = topup:<provider>:<topupKey>)
                                                     [conflict → replay, skip]
credit({ refId: redemptionId, meta: {…, providerTxRef} })
```

The per-user checks run *after* the campaign row lock is taken, so two
concurrent settles for one user serialize and the second sees the first's
committed rows. The whole function is wrapped: any throw →
`alertPaymentAnomaly("promo-bonus-failed")` + `{grantedMicro: 0}` — never a
webhook 500.

### 5.3 Expiring grants (the one piece of wallet surgery)

The wallet stays a single scalar; per-grant expiry accounting lives on
`promo_redemption.remaining_micro`, maintained at the wallet's single write
choke point:

- **Spend consumes promo credit FIRST, soonest-expiry first.** Inside
  `applyLedger` (already inside the per-user `FOR UPDATE` wallet-row
  transaction — no new locking), every plain debit decrements unexpired
  grants' `remaining_micro` in `ORDER BY expires_at NULLS LAST, created_at`
  until the debit is covered or the grants are dry. Worked example:

  ```
  grants: A $0.50 (expires in 1d), B $0.50 (expires in 30d); balance $1.00
  debit $0.30  →  A: 0.20, B: 0.50        (soonest-expiry eaten first)
  debit $0.40  →  A: 0.00, B: 0.30        (overflow rolls into the next grant)
  ```

- **What does NOT decrement remaining**: promo-source rows (expiry/clawback
  carry their own accounting), refunds, chargebacks, and admin adjustments —
  those reverse *purchased* money. Consequence: after a chargeback,
  `remaining` may exceed the balance; that is expected, and the expiry cap
  below is what absorbs it.
- **Expiry sweep** (`expirePromoGrant` in `wallet.ts`, driven by §5.5): for
  each grant with `expires_at <= now()` and `remaining_micro > 0`, one
  wallet-locked transaction zeroes `remaining` and debits
  `min(remaining, max(0, balance))` with `refId expire:<id>` — expiry **never
  creates** a negative wallet (a chargeback may already have; then the
  remainder is zeroed with a smaller or no debit).
- Grants with `expiresDays` unset never expire (`expires_at NULL` sorts last
  in consumption — spent only after every expiring grant).

### 5.4 Clawback (refund/dispute of a bonus's funding charge)

The red-team-critical scenario: top up $10 with a 20% bonus, spend $12,
dispute the $10 — without this flow the $2 bonus is free money.

```
charge.refunded / charge.dispute.created (Stripe webhook)
  → clawbackForCharge(...)                     existing cumulative-delta base clawback
  → clawBonusForProviderTx(payment_intent)     stripe.ts
      → bonusRedemptionsForProviderTx()        finds EVERY stacked bonus by the providerTxRef
                                               recorded in its ledger meta at grant
                                               time — the ONE place the link exists
      → clawbackPromoGrant()                   wallet.ts: full-amount negative
                                               adjustment (refId clawback:<id>,
                                               idempotent → refund THEN dispute on
                                               one charge claws once), remaining
                                               zeroed in the same wallet-locked tx
```

Best-effort by design: a charge with no findable bonus (pre-promo history,
missing payment_intent, bonus granted via the recovered-sweep path) is a
no-op — the base clawback still runs.

### 5.5 The backstop sweep

`sweepPromoGrants()` rides the existing **5-minute reconcile loop** (same
advisory lock; `CHAR_RECONCILE_INTERVAL_MS=0` turns both off) — deliberately
NOT payment-watch, whose contract is observability-only. Three idempotent
parts:

| Part | Heals | How |
| --- | --- | --- |
| (a) re-credit | redemption committed, credit never ran (crash in the gap) | anti-join on `(source='promo', ref_id)`; credits the **snapshotted** amount; the ledger key makes a race with a late inline credit apply-at-most-once |
| (b) missed bonus | crash BEFORE the bonus redemption row existed | re-runs `applyTopupBonus` over the last 48 h of provider credits (only while a bonus campaign is active); per-top-up dedupe makes it a no-op where the bonus landed. A top-up only earns from campaigns that already EXISTED when it settled (`topupAt` vs campaign `created_at`) — without that guard, ACTIVATING a campaign retroactively granted bonuses for up to 48 h of past top-ups |
| (c) expiry | lapsed grants | drives `expirePromoGrant` (§5.3) |

### 5.6 The welcome credit (`signup_grant`)

`ensureSignupGrant(userId)` (`signup-grant.ts`) grants once per PERSON when
the account is **email-verified AND onboarded** (`needsOnboarding` false,
`isMinor` false — the gate predicates, not a copy). It is called from the two
moments either condition becomes true, because they happen in either order
(Discord arrives verified; `REQUIRE_EMAIL_VERIFICATION=0` in dev):
Better Auth's `emailVerification.afterEmailVerification` (`auth.ts`) and the
two onboarding-completion routes (`/api/onboarding`, `/api/community/handle`
— onboarding is two set-once writes, whichever runs second completes it).
Each call is a no-op unless both conditions hold, never throws (failures go to
`reportError("billing.signup-grant")`), and never blocks the response.

Farming guards, beyond the code-style budget cap:
- **Unverified is refused outright** — `promoDedupeKeys` falls back to the
  userId for an unverified address, which delete-and-re-signup would farm.
- Keyed on the verified-email HMAC (F7), so deleting the account and signing
  up again under an alias of the same mailbox is refused.
- **Also blocked by `user_id`**: `afterEmailVerification` re-fires on a
  change-email verification with a NEW address (a new dedupe key); any prior
  redemption by this account blocks a second grant.
- The campaign row is locked `FOR UPDATE` first, so the config read, the
  prior re-check and the guarded budget bump are one serialized decision.

**Budget-exhausted alert** (`budget-alert.ts`). The grant's locked campaign
read also says why a refusal happened; only a refusal BECAUSE OF THE BUDGET
(campaign active and in window, `granted + amount > budget`) alerts, never
pause/end/window. That branch claims a `promo_audit` marker (actor `system`,
action `budget_exhausted`, detail `{ budgetMicro, grantedMicro, amountMicro }`)
with `INSERT … WHERE NOT EXISTS` on the same budget value, while the row lock
is held, and RETURNS a result rather than throwing (a throw would roll the
marker back). Only the call whose insert landed posts, after commit, through
`postDiscordBilling` (an operational event, not an `alertPaymentAnomaly`):
env tag, `$granted of $budget granted · N people · grant $amount`, the
`adminPromoCampaignUrl` link; no user identifiers. Exactly once per budget
value across replicas and restarts; raising the budget re-arms it. Only the
signup grant is wired; codes and top-up bonuses could call the same helper.

Not shipped: the milestone checklist (`docs/roadmap/monetization/signup-credit-and-onboarding-funnel.md`),
and any in-product notice of the grant (no app-wide toast/notice primitive
exists; the billing page shows "Includes $1.00 promo credit · expires …" and a
"Welcome credit" activity row).

## 6. Security model

Threat → the actual defence (not the theatrical one):

| Threat | Defence |
| --- | --- |
| **Guessing generated codes** | Entropy, not rate limits: 12 chars of a 31-char unambiguous alphabet ≈ 59 bits. Infeasible at any request rate. |
| **Guessing custom codes** (`SUMMER25X`) | They are *public-by-design* — guessable by construction. Their real protection is the campaign **budget cap**; that's why a custom code's per-redemption grant is hard-capped at **$5** (`MAX_CUSTOM_CODE_GRANT_MICRO`) and higher-value codes must be generated. |
| **Brute-force / DB load** | Per-IP (3×) then per-user fixed-window limits (`promo_redeem` bucket, `CHAR_PROMO_RATE_PER_MIN/DAY`, 429 + Retry-After). Checked before any promo query. |
| **The limiter fails OPEN** (by design, DB hiccup) | The in-memory `promo-redeem-burst` counter (payment-watch) alerts regardless — detection survives the degradation. |
| **Multi-account farming** | Verified-email gate (throwaways can't redeem), signup friction (5/hr/IP), once-per-person-per-campaign (keyed on the verified email, so deleting and re-creating the account doesn't reset it; a new mailbox still does), and the **budget cap as the hard loss ceiling** — even successful farming can't exceed what the campaign owner budgeted. Device fingerprinting deliberately skipped as disproportionate. |
| **Enumeration / oracle** | One uniform failure body for every unredeemable cause — including a guess that hits a **sibling code** of a campaign the user already redeemed: `already_redeemed` (409) is answered ONLY for the exact code the user's redemption row records (`redeemCode` re-checks `code_id` on conflict); any other code of that campaign stays `invalid_code` and feeds the burst counter. Residual: a timing side-channel between "no such code" (one lookup) and "exists but blocked" (guarded tx) — accepted, because confirming a generated code's existence doesn't help redeem it, and custom codes are public anyway. |
| **Race-based oversell** (last slot, budget, per-user cap, concurrent settles) | Guarded UPDATEs + rowcount aborts + the campaign-row lock (§4.3–4.4); empirically raced in `test:billing:promo` (5 racers, exactly 2 win). |
| **Refund abuse** ("spend the bonus, dispute the charge") | Full bonus clawback (§5.4), negative balances allowed + surfaced, EFW/dispute machinery unchanged. |
| **Webhook-archive DoS** | Only signature-verified payloads are archived; replays collide on the PK; bodies truncated at 64 KB. |
| **Admin mistakes / insider** | `withAdmin` (admin + enrolled 2FA), strict-zod configs with bounded money fields (`MAX_GRANT_MICRO` $100/redemption), `budget < granted` rejected, append-only `promo_audit` on every mutation, status machine prevents resurrecting ended campaigns. |
| **Config tamper / drift** | Stored configs are zod-parsed on every read; a parse failure fails the redemption CLOSED and alerts (`promo-config-invalid`). |

## 7. Admin & user surface

All admin routes `withAdmin` (admin + 2FA), thin wrappers over
`src/lib/billing/promo/promo-admin.ts` (which the DB test suite also calls
directly):

| Route | Does |
| --- | --- |
| `GET/POST /api/admin/promo/campaigns` | list (with per-campaign stats) / create (always `draft`) |
| `GET/PATCH /api/admin/promo/campaigns/[id]` | detail (stats + codes + audit tail) / edit + status transition |
| `GET/POST/PATCH /api/admin/promo/campaigns/[id]/codes` | list / generate (`{count}` bulk XOR `{code}` custom) / disable-enable |
| `GET /api/admin/promo/campaigns/[id]/redemptions` | who redeemed: paginated (`?limit&offset`, newest first), emails resolved via LEFT JOIN |
| `GET /api/admin/billing/providers` | per rail: configured, last webhook, last snapshot export, snapshot count, live drift list |

Expected errors return typed codes (`not_found`, `invalid_config`,
`invalid_transition`, `wrong_kind`, `budget_below_granted`, `code_taken`,
`code_invalid`, `custom_code_too_valuable`) mapped to 400/404/409 by
`adminPromoErrorStatus`.

Two user-facing reads back the billing page (both `withUser`):

| Route | Does |
| --- | --- |
| `GET /api/promo/grants` | the caller's LIVE grants (`remaining > 0`, unexpired), soonest expiry first — the "promo credit, expires Sep 9" line |
| `GET /api/promo/offers` | display-safe projection of ACTIVE `topup_bonus` campaigns (name, min, %/flat, cap, first-only, `expiresDays`, `endsAt`). The projection lives in `activeBonusOffers()` — id/budget/granted/per-user caps never cross the lib boundary. `withUser`, not public, on purpose: logged-out visitors can't enumerate live promos (making it public later is a deliberate `proxy.ts` edit). |

### The UI (shipped 2026-08-10)

- **`/admin/promo`** — campaigns list (status, kind, granted-vs-budget bar,
  redemptions, users, outstanding, codes), a create form whose validation IS
  the imported `promo-config` zod schemas (USD-string inputs, one `usdToMicro`
  conversion at the submit edge; the percent-XOR-flat radio makes the refine
  structurally unviolable), loud amber warnings for budgetless campaigns and
  for activating a bonus while another is live (stacking, §9), and the
  runbook's **"Pause all active"** emergency button (sequential PATCHes —
  still no server-side kill switch).
- **`/admin/promo/[id]`** — stats (incl. reversed), config/schedule editor,
  status buttons derived from `canTransition` (end = destructive confirm,
  "permanent"), codes table (copy, one-click disable, bulk XOR custom
  generation with the $5-ceiling pre-check), paginated redemptions, audit tail.
- **`/settings/billing`** — the redeem card (every API outcome a distinct
  state; a network failure is NEVER rendered as "invalid code"; 429 shows a
  live countdown from `retryAfterSec`; unverified shows a resend-verification
  CTA + the re-sign-in caveat), the promo-credit line under the balance, the
  active-bonus offer lines beside the top-up buttons, and promo-aware ledger
  labels via the shared `src/lib/billing/ledger-labels.ts` map (keys off
  `(source, meta.kind)` — a promo grant is a `credit`, not a new ledger kind).

## 8. Accounting & analytics

`margin-sql.ts` gained `promoGrantedMicroSql` / `promoReversedMicroSql`
(sign-split over the promo source) — and the drift-guard tests extend to them,
so a hand-retyped `source = 'promo'` literal in analytics fails CI.
`getPlatformStats` now reports `promoGrantedMicro` / `promoReversedMicro`
(windowed) and `promoOutstandingMicro` (point-in-time unspent, unexpired
remainder — the giveaway share of wallet liability); the per-user leaderboard
gains `promoMicro`. Per-campaign figures come from `campaignStats`.

Since 2026-10-14 each debit records its promo-funded share in
`meta.promoFundedMicro` (`PROMO_FUNDED_KEY`, stamped by `applyLedger`; contract in
`billing-reserve-and-reasoning.md` §9 "The promo ledger contract"), and the
admin dashboard's **margin is cash margin**: revenue − promo-funded − provider
cost (`marginMicroSql`). "Spent (revenue)" stays the gross debit total, with
`promoFundedMicro` shown under it as "of which promo-funded". A giveaway-funded
turn therefore shows its provider cost as negative margin. Debits older than
the stamp read as cash, so historic margin is overstated by the promo they
spent. The realized-margin sweep still uses the blended charge-vs-cost ratio
(a promo turn is still charged at the branded price, so blended is what
detects a provider reprice mid-campaign). The granted/reversed/outstanding
figures are what tell you the true cost of a campaign — treat
`promoGrantedMicro − promoReversedMicro` as marketing spend (CAC).

## 9. Deliberate non-features & known behaviors

- **No Stripe Coupons / payment-price discounts** — §1. Revisit only with
  subscriptions, and even then the §11 rule holds: what the user *pays* and
  what we *credit* are independent numbers.
- **Signup credit: flat only** (shipped 2026-10-14, §5.6) — $1.00 once per
  verified, onboarded person, 14-day expiry, $200 budget. The milestone
  checklist stays deferred. A genuinely new mailbox per account still earns
  it; the budget cap is the loss ceiling.
- **Bonus campaigns STACK.** Every active `topup_bonus` campaign evaluates
  independently against a top-up; two live 20% campaigns grant 40% total.
  This is a feature (layered promotions) with a footgun (accidental overlap) —
  the runbook's checklist covers it. Codes don't stack per-campaign
  (once-per-person-per-campaign), but a user may redeem codes from different
  campaigns.
- **No credit expiry ≠ no campaign expiry.** Codes and campaigns have
  windows/expiries independent of grant expiry (`expiresDays`).
- **Re-redeeming**: once per person per campaign, forever — including after the
  grant expired and after the account was deleted. (A "come back" offer is a new campaign.)
- **Entitlement grants** (§13's "memory for a month") are out of scope until
  the entitlements layer exists; the `config` jsonb + zod-per-kind design
  leaves room without a migration.

## 10. File & test map

```
src/lib/billing/promo/promo-config.ts   pure: kinds, zod configs, normalizeCode,
                                        newPromoCode, status machine, policy consts
src/lib/billing/promo/promo.ts          engine: redeemCode, applyTopupBonus,
                                        bonusRedemptionsForProviderTx, sweepPromoGrants
src/lib/billing/promo/promo-admin.ts    admin ops + promo_audit + error mapping
src/lib/billing/promo/signup-grant.ts   the welcome credit (§5.6) + its seed constants
src/lib/billing/promo/budget-alert.ts   once-per-budget "budget used up" Discord alert (§5.6)
src/lib/billing/promo/studio-free-grant.ts  the studio free-first-image grant
src/lib/billing/wallet.ts               consumePromoRemaining (FIFO, in applyLedger),
                                        expirePromoGrant, clawbackPromoGrant
src/lib/billing/margin-sql.ts           PROMO_SOURCE + analytics fragments
src/lib/billing/payment-watch.ts        notePromoRedeemFailure burst counter
src/app/api/promo/redeem/route.ts       the user-facing endpoint
src/app/api/admin/promo/**              admin routes (§7)
src/lib/billing/stripe.ts               bonus hook + clawBonusForProviderTx
src/lib/billing/nowpayments.ts          bonus hook (settle path)
src/instrumentation-node.ts             sweep wiring (reconcile loop)
src/lib/billing/ledger-labels.ts        shared (kind, source, meta.kind) → label map
src/app/api/promo/grants|offers/**        user-facing reads (§7)
src/app/(app)/settings/billing/**       redeem-card, topup-offers + wiring
src/app/(app)/admin/promo/**            campaigns list/create/detail UI (§7)
src/app/(app)/admin/billing/payment-rails.tsx  rail health + drift incidents
```

| Suite | Command | Covers |
| --- | --- | --- |
| Promo DB suite (199 checks) | `npm run test:billing:promo` | every §5 flow incl. the §5.6 welcome credit and its budget alert, races, expiry, clawback, sweep, admin policy, per-campaign reversed attribution, the §7 reads (isolation + no-leak), ledger invariant |
| HTTP TEST 10+11 | `node scripts/billing-tests.mjs` | route gates (401/403/409/429/uniform), archive assertions, bonus + refund clawback via signed events, and the §7 reads over HTTP (401s, cross-user isolation, display-safe offers, non-admin 403) — hermetic |
| **Live-fire** | `npm run test:billing:livefire` | the real thing: `stripe trigger` fixture session → `stripe listen` delivery → credit+bonus+archive → real API refund → both clawbacks. Needs the Stripe CLI + a test-mode key; refuses live keys. |
| Pure units | `npm test` | promo-config, provider-reconcile, margin-sql drift guards, payment-watch bursts, `PROMO_SOURCE ∉ rails` |

Env knobs: `CHAR_PROMO_RATE_PER_MIN` (5) / `CHAR_PROMO_RATE_PER_DAY` (20) —
see `.env.production.example`; the sweep rides `CHAR_RECONCILE_INTERVAL_MS`.
