# Promotions runbook — running campaigns day to day

Status: **current** (backend + admin UI shipped 2026-08-10). Day-to-day, use
**`/admin/promo`** — every workflow below is point-and-click there. The `curl`
recipes remain the API contract for automation/scripting (each call works with
an admin session cookie, or from the browser devtools console while signed in
as an admin). How the engine works:
[`../architecture/promotions.md`](../architecture/promotions.md).

Prereq for every admin call: an **admin account with 2FA enrolled**
(`withAdmin` refuses un-enrolled admins). All requests need the session cookie
and, for mutations, an `Origin` header matching the site (CSRF check).

---

## 1. Launch a code campaign ("$2 welcome credit")

**UI:** `/admin/promo` → New campaign (kind "Codes", amounts in USD) → it lands
on the campaign page as a draft → generate codes there → Activate. The form
warns loudly when you skip the budget cap.

```bash
# 1) Create (always starts as draft — nothing can redeem yet)
curl -sX POST https://char.chat/api/admin/promo/campaigns \
  -H 'Content-Type: application/json' -H 'Origin: https://char.chat' -b "$COOKIE" \
  -d '{
    "name": "Welcome credit — August",
    "kind": "redemption_code",
    "config": { "amountMicro": 2000000, "expiresDays": 30 },
    "budgetMicro": 500000000,
    "endsAt": "2026-09-01T00:00:00Z"
  }'
# → { "id": "<campaignId>" }
```

Config fields: `amountMicro` = µUSD per redemption ($2 = 2,000,000; hard max
$100). `expiresDays` = the GRANT's life after redemption (unspent remainder is
clawed back); omit for never-expiring credit. `budgetMicro` = **the hard total
ceiling** — see §5. `startsAt`/`endsAt` = the redemption window.

```bash
# 2) Codes — EITHER a batch of unguessable generated codes…
curl -sX POST .../api/admin/promo/campaigns/<id>/codes \
  -d '{ "count": 500, "maxRedemptions": 1 }'          # → 500 one-use codes
# …OR one human code (allowed here only because the grant is ≤ $5):
curl -sX POST .../api/admin/promo/campaigns/<id>/codes \
  -d '{ "code": "SUMMER25X", "maxRedemptions": 1000 }'

# 3) Go live
curl -sX PATCH .../api/admin/promo/campaigns/<id> -d '{ "status": "active" }'
```

Users redeem via `POST /api/promo/redeem {"code":"…"}` (signed-in + verified
email). Codes are case/whitespace/dash-insensitive.

**Which code style, when:** generated codes (12 chars, unguessable) for
anything valuable or targeted — influencer batches, support comps, win-backs.
Human codes (`SUMMER25X`) are *public-by-design*: assume the whole internet has
them the moment one person does; the API refuses them on campaigns granting
over $5, and the budget cap is their real protection.

## 2. Launch a top-up bonus ("pay $10, get $12 — first top-up only")

**UI:** `/admin/promo` → New campaign (kind "Top-up bonus") → Activate on the
campaign page. Both the create form and the Activate confirm list the OTHER
live bonus campaigns (the stacking check below) — read that list.

```bash
curl -sX POST .../api/admin/promo/campaigns -d '{
  "name": "August top-up bonus",
  "kind": "topup_bonus",
  "config": {
    "minTopupMicro": 10000000,
    "bonusPercent": 20,
    "maxBonusMicro": 10000000,
    "everyTopup": false,
    "expiresDays": 60
  },
  "budgetMicro": 1000000000,
  "endsAt": "2026-09-01T00:00:00Z"
}'
# then PATCH status → active. No codes — it applies automatically on settle.
```

Activating does **not** retroactively bonus past top-ups — the backstop
sweep only heals top-ups made after the campaign existed.

`bonusPercent` XOR `bonusMicro` (flat). `everyTopup: false` = first qualifying
top-up per user; `true` + `perUserCapMicro` = repeatable up to a per-user
total. Configs are **strict-validated**: unknown keys are rejected, and
optional fields are *omitted*, never sent as `null`. Applies identically on
Stripe and crypto. **No partial grants**: a bonus that would breach the budget
or per-user cap is refused whole.

> ⚠️ **Bonus campaigns STACK.** Every active `topup_bonus` campaign evaluates
> independently — two live 20% campaigns pay 40%. Before activating one, list
> campaigns and confirm what else is active. Stacking is deliberate (layered
> promos); accidental overlap is the operator's to prevent.

## 3. Monitor

**UI:** `/admin/promo` (list stats + per-campaign detail incl. the redemptions
list — who/when/how much/remaining/expiry) and `/admin/billing` (the three
promo platform cards, the per-user Promo column, and the Payment-rails panel).

- **Per-campaign**: `GET /api/admin/promo/campaigns` — every campaign with
  redemptions, unique users, `grantedMicro` vs `budgetMicro`, outstanding
  (unspent, unexpired) µUSD, code count. `GET …/campaigns/<id>` adds the code
  list (per-code redeemed counts) and the audit tail.
- **Platform accounting**: `/api/admin/billing/stats` now carries
  `promoGrantedMicro` / `promoReversedMicro` (windowed) and
  `promoOutstandingMicro` (current liability). Read
  `granted − reversed` as marketing spend, not revenue.
- **Alerts** (Discord `DISCORD_BILLING_WEBHOOK_URL` + GlitchTip, like every
  payment anomaly):
  - `promo-redeem-burst` — ≥5 failed redemption attempts in 10 min: someone is
    guessing codes. Generated codes are unguessable; if a *human* code
    campaign is live this usually just means the code hit social media.
  - `promo-bonus-failed` — the bonus hook threw. **Money-relevant**: the
    webhook still succeeded (by design), and the backstop sweep will land the
    bonus once the cause is fixed — but read the error; a config bug refuses
    every bonus silently otherwise.
  - `promo-config-invalid` — a stored campaign config no longer parses.
    Redemptions on that campaign fail CLOSED until it's fixed (PATCH a valid
    config).
  - `wallet-went-negative` with a `promo_clawback` meta — a bonus clawback on
    already-spent credit; expected abuse posture, shows in the negative-wallet
    admin list.

## 4. Change / pause / end

**UI:** the campaign page — status buttons (End asks for confirmation; it's
terminal), the config/schedule editor, and the one-click Disable toggle in the
codes table.

- `PATCH …/campaigns/<id>` — `status` moves along `draft → active ⇄ paused`,
  anything `→ ended` (terminal; `ended → active` is refused — relaunch = new
  campaign). Pausing takes effect **atomically**: in-flight redemptions
  re-check status inside the transaction, so nothing slips through after the
  PATCH lands.
- Editing `config` re-validates against the kind's schema. Raising
  `budgetMicro` is fine; lowering it below `grantedMicro` is refused
  (`budget_below_granted`).
- Killing one leaked code without ending the campaign:
  `PATCH …/campaigns/<id>/codes {"codeId":"…","disabled":true}`.
- Grant-amount edits apply to FUTURE redemptions only — past grants were
  snapshotted at redemption time.

Every mutation lands in `promo_audit` (who/what/when) — the first place to
look when a campaign's numbers surprise you.

### The welcome credit (`signup-grant`)

The flat signup credit (architecture §5.6) is a system singleton: there is
nothing to create. The row appears (active, $1.00, 14 days, $200 budget) the
first time any verified, onboarded person qualifies. Open it at
**`/admin/promo/signup-grant`** (listed on `/admin/promo` as "Welcome credit").

- **Pause it:** **Pause** on the campaign page (or
  `PATCH /api/admin/promo/campaigns/signup-grant {"status":"paused"}`). New
  people stop getting credit immediately and see nothing (no error, no copy);
  grants already issued keep running to their expiry. **Activate** resumes it.
  People who completed signup while it was paused do NOT get it retroactively:
  the grant only fires at verification / onboarding completion.
- **Change the amount or expiry:** **Edit** → "Credit per new person" (max $5,
  same cap as a guessable code) and "Expires after (days)" (required, 1–365)
  → Save. Applies to the next person only; issued credit keeps its amount and
  expiry.
- **Raise the budget:** **Edit** → "Budget cap (USD)" → Save. At the cap the
  grant stops silently for users (no error, no copy). Don't clear the field:
  an uncapped welcome credit has no loss ceiling.
- **"💸 [env] Welcome credit budget used up" in the billing Discord channel**
  means the grant just refused someone because the next credit no longer fits
  the budget (it can fire with a few cents left, e.g. $199.50 of $200 with a
  $1 grant). New people get nothing until you act. The message names the
  environment, `$granted of $budget granted · N people · grant $amount`, and
  links to this campaign page. Two responses:
  1. **Keep it going:** raise "Budget cap (USD)" as above. That also re-arms
     the alert: it fires once per budget VALUE, so the next exhaustion posts
     again.
  2. **Let it stop:** do nothing. The grant stays off (users see nothing) and
     no further message posts for this budget value; Pause it if you want the
     state to read as deliberate.
  The alert is recorded as a `budget exhausted` row (actor `system`) in the
  campaign's audit trail, which is also the exactly-once marker: it is written
  even when `DISCORD_BILLING_WEBHOOK_URL` is unset or the POST fails, so a
  missed post is not retried. If you lower the budget back to a value that
  already alerted, it will not alert again.
- **End it** only to retire the offer for good (`ended` is terminal, and the
  singleton id can't be recreated without deleting the row).

## 5. Incidents

**A code leaked / is being farmed.** Panic is optional: the campaign
`budgetMicro` is a *hard, race-proof* ceiling — total exposure was decided at
creation time. Then: disable the code (§4), check `campaignStats` for
`uniqueUsers` vs redemptions, and remember every redeemer had a verified
email and passed per-IP/per-user rate limits. This is why **a campaign
without a budget cap should be the exception, not the default.**

**A user disputes a top-up that carried a bonus.** Automatic: the existing
refund/dispute clawback reverses the base credit AND the full bonus
(idempotently — refund then dispute claws once). If the wallet goes negative
it appears on the risk dashboard like any clawback.

**Bonus didn't land after a real top-up.** Check `promo-bonus-failed` alerts;
then remember the backstop sweep re-evaluates the last 48 h of provider
credits every ~5 min while a bonus campaign is active — most "missing"
bonuses land within a tick. A redemption row with no matching ledger row is
the crash-gap state the sweep's part (a) closes the same way.

**Everything promo, at once, in an emergency**: the **"Pause all active"**
button on `/admin/promo` (it PATCHes every active campaign to `paused`,
sequentially, and reports any failure per campaign). There is deliberately no
server-side global kill switch — pausing stays per-rule and auditable.

## 6. Knobs

| Env | Default | Meaning |
| --- | --- | --- |
| `CHAR_PROMO_RATE_PER_MIN` / `_PER_DAY` | 5 / 20 | per-user redeem attempts (per-IP is a fixed 3×) |
| `CHAR_RECONCILE_INTERVAL_MS` | 300000 | the sweep the promo backstop rides; `0` disables settle-reconcile AND promo backstop |
| `MAX_GRANT_MICRO` (const) | $100 | per-redemption ceiling, any code |
| `MAX_CUSTOM_CODE_GRANT_MICRO` (const) | $5 | ceiling for human-chosen codes |

## 7. Verify after touching promo code

```bash
npm run test:billing:promo        # 98-check DB suite (flows, races, expiry, clawback, UI reads)
node scripts/billing-tests.mjs    # TEST 10+11: HTTP gates + archive + bonus + read endpoints, hermetic
npm run test:billing:livefire     # real Stripe test-mode round trip (needs the CLI)
npm test && npm run test:guards   # units, drift guards, route guards
```

Gotcha when testing by hand: the session cookie **caches** `emailVerified` —
after flipping the flag (or clicking the link), sign in again before expecting
`/api/promo/redeem` to accept.
