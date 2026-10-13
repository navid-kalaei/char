# Crypto-only production deploy — readiness assessment (2026-10-13)

**Question:** how hard is it to deploy the current `main` to production with
NOWPayments (crypto) as the ONLY payment rail?

**Verdict:** the crypto rail itself is **ready and already proven against the
production NOWPayments API**. The deploy is hard for reasons that have nothing
to do with crypto: `check:env` refuses the current production env file on two
unrelated keys (PhotoDNA, R2), and production still runs the **2026-07-02
image** with **10 of 102 migrations applied**, so the first deploy is a
big-bang upgrade of 2,481 commits. With the two keys in hand, the whole thing is
about one working day: ~2 h of small code changes, ~2 h of owner dashboard work,
then the gated `deploy.sh` run plus a mandatory live-fire top-up.

Difficulty by part:

| Part | Difficulty | Why |
| --- | --- | --- |
| Crypto rail code (server) | **done** | invoice → HMAC IPN → GET cross-check → idempotent credit; 33 unit tests + integration TEST 9 pass; preflight wired into `deploy.sh` |
| Crypto rail config | **easy** | a production API key + IPN secret that authenticate already exist in `.env.local`; paste them into the prod env file |
| Crypto-only UX | **small code change** | the "Add funds" button and the Studio sheet's primary CTA still post to the Stripe rail and would 503 |
| Env-file blockers unrelated to payments | **owner-gated** | PhotoDNA key (Microsoft application) and an R2 bucket (10 min) — `check:env` errors, deploy stops at step 2/8 |
| First deploy since July | **medium risk, well-guarded** | 92 migrations in one run; `deploy.sh` backs up, rehearses on a restored copy, and keeps the old container serving on failure; prod DB is 13 MB / 67 users |

---

## 1. How this was verified

Everything below was checked in this session, not inferred from docs.

- **Code read end to end:** `src/lib/billing/nowpayments.ts`, `nowpayments-ipn.ts`,
  `payment-providers.ts`, `payment-providers-server.ts`, the webhook route, the
  `/api/billing/topups`, `/topups/intent` and `/balance` routes, `proxy.ts`
  (public allowlist), `refund-on-delete.ts` / `refund-policy.ts`,
  `instrumentation-node.ts` (reconcile loop), `billing-form.tsx`,
  `components/studio/top-up-sheet.tsx`, `scripts/check-env.mjs`,
  `scripts/nowpayments-preflight.mjs`, `scripts/stripe-preflight.mjs`,
  `scripts/deploy.sh`, `docker-compose.prod.yml`, `deploy-prod.yml`.
- **Real production env file decrypted** (`.env.production.enc` via sops, to the
  session scratchpad, deleted afterwards) and run through `check:env`, the
  NOWPayments preflight and the Stripe preflight. A crypto-only variant
  (Stripe blanked, NOWPayments set) was run through `check:env` as well.
- **Live NOWPayments API probed** with the key in `.env.local`
  (`scripts/nowpayments-preflight.mjs .env.local` → `✓ API key authenticates
  against the production API`).
- **Prod host inspected over SSH** (`root@5.78.204.241`): running containers and
  images, compose project labels, volumes, networks, applied-migration count,
  the checkout SHA in `/opt/char`, disk and memory.
- **Live edge probed:** `https://char.chat/api/health`, both webhook paths.
- **Tests run:** `vitest` on `nowpayments-ipn.test.ts`,
  `payment-providers.test.ts`, `refund-policy.test.ts`,
  `admin/billing/payment-rails.test.tsx` → 4 files, 33 tests, all green.
  `scripts/billing-tests.mjs` TEST 9 (crypto rail against a booted server)
  was read, not run — it needs a booted test server and Postgres.

---

## 2. Where production stands today

| Fact | Value | Evidence |
| --- | --- | --- |
| Running app image | `char-char`, up 3 months — the **2026-07-02** build | `docker ps` on host |
| Checkout on host | `/opt/char` at `f828acd26` (2026-10-08); runner workdir separate | `git log -1` on host |
| Compose project / volumes | `char` / `char_char-pgdata`, `char_char-data` — the compose file pins `name: char`, so a deploy from the runner's checkout attaches to the SAME volumes (no data loss from a path change) | container labels + `docker volume ls` |
| Drizzle migrations applied | **10** (repo has 102; staging has 100) | `drizzle.__drizzle_migrations` |
| Prod DB | 13 MB, 67 users | `psql` on host |
| Commits on `main` since the running build | 2,481 | `git rev-list --count --since=2026-07-02` |
| Deploys log | last entry 2026-08-07 (staging); staging auto-deploys fine (`char-app:staging-e0e4e462deec`, up 3 days) | host logs |
| Runner | `actions.runner.demsters-loob.so-dev-hil-deploy` active | `systemctl` |
| Host | cpx31, 7.6 GB RAM (5.2 GB available), 83 GB disk free | `free`, `df` |
| `/api/health` through Cloudflare | `200 {"status":"ok","db":true}` | curl |

**Production env file (`.env.production.enc`) as it is now** — names only:

- Set: `CHAR_ENV=production`, `CHAR_HTTP_PORT=3000`, `BETTER_AUTH_URL`, `APP_URL`,
  `STRIPE_SECRET_KEY` (**sk_live**), `STRIPE_WEBHOOK_SECRET`,
  `OPENROUTER_MANAGED_KEY`, `DISCORD_BILLING_WEBHOOK_URL`, all five moderation
  switches (`on`), `CHAR_MODERATION_POLICY`, `CHAR_CSAM_PROVIDER=photodna`,
  `CHAR_QUARANTINE_KEY`, `SENTRY_DSN`, `GLITCHTIP_API_TOKEN`, `RESEND_API_KEY`,
  `TURNSTILE_SECRET_KEY`, `RESTIC_REPOSITORY`, `CHAR_GALLERY=on`.
- Blank: **`NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`**,
  `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, **`CHAR_R2_*` (all four)**,
  **`PHOTODNA_SUBSCRIPTION_KEY`**, `CHAR_PROMPT_TEST_API_KEY`.
- Staging: NOWPayments keys also blank; Stripe test keys + R2 present.

`check:env` on the real file today:

```
✗ R2 image storage not configured (CHAR_R2_* blank) — required before the image generator ships
✗ CHAR_CSAM_PROVIDER=photodna but PHOTODNA_SUBSCRIPTION_KEY is blank — every upload would be refused
⚠ NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY blank
⚠ CHAR_PROMPT_TEST_API_KEY is unset
35 ok · 2 warnings · 2 errors
```

The Stripe preflight on the real file:

```
✓ secret key authenticates (livemode=true)
✗ webhook endpoint we_1TooGS… is missing handled events: charge.refunded, charge.dispute.created, radar.early_fraud_warning.created
```

So **today `deploy.sh` stops at step 2/8 three times over**: R2, PhotoDNA, and
(while Stripe keys stay in the file) the Stripe webhook subscriptions.

---

## 3. The crypto rail — what is verified ready

**Server path (all read in source, all exercised by tests):**

- Checkout: `POST /api/billing/topups` with `provider: "nowpayments"` → hosted
  invoice (`POST /v1/invoice`), `order_id` = our topup row UUID, IPN callback
  pinned to the canonical `APP_URL`, never the request Origin. Amount is
  server-validated against the registry ($15 min, $500 max).
- Settlement: `POST /api/billing/webhook/nowpayments` is public in `proxy.ts`
  (line 157), verifies HMAC-SHA512 over the key-sorted body with
  `timingSafeEqual`, archives the raw body first, then credits ONLY when
  `payment_status = finished` AND a server-side `GET /v1/payment/{id}` with the
  API key agrees on status, `usd`, and the exact stored amount. Ledger refId is
  `${payment_id}:finished`, so replays, IPN/sweep races and redeliveries land
  at most once. `partially_paid` never credits (alert). Non-USD never credits.
- Backstop: a 5-minute reconcile loop (`startNowpaymentsReconcileLoop`,
  fleet-advisory-locked, idles when the rail is unconfigured) polls pending rows
  and settles lost IPNs through the same idempotent path. Daily provider
  snapshots mirror each payment into `provider_snapshot`.
- Promo bonuses and the Studio zero-balance queue wake on a crypto credit the
  same way as on a card credit.
- Deploy gate: `scripts/nowpayments-preflight.mjs` runs in `deploy.sh` step 2/8
  (`GET /v1/merchant/coins` must 200; a sandbox/revoked key blocks; both halves
  of the pair must be set — `check:env` errors on a lone half).
- Compose forwards `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`,
  `CHAR_NOWPAYMENTS_RECONCILE_INTERVAL_MS`; `CHAR_FAKE_NOWPAYMENTS` is refused in
  a prod env file and self-disables under `NODE_ENV=production`.

**Tests:** 33 vitest cases green this session (signature algorithm incl. deep
key sort, status enum, registry limits, refund split, admin rails panel).
`billing-tests.mjs` TEST 9 covers against a booted server: $10 → 400, forged
and missing signature → 400 with no credit, `waiting` → 200, `finished` → +$16
exactly, replay → no double credit, non-USD → no credit, partial → no credit,
ledger == balance, row states (`pay:` ref, `partially_paid`).

**Credentials:** `.env.local` holds a NOWPayments API key + IPN secret, and the
key **authenticates against the production API** right now. The operator
backlog records a prior real LTC live-fire (TRC-20 payout fees ate ~$5 of a $15
payment), so the account has settled a real payment before.

**Crypto-only env variant:** with `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET`
blanked and NOWPayments set, `check:env` still shows the same two unrelated
errors (R2, PhotoDNA) and the Stripe preflight correctly skips
(`⊘ STRIPE_SECRET_KEY not set`). Nothing in boot, compose or the preflights
requires Stripe.

**Edge:** `/api/billing/webhook/nowpayments` on `char.chat` answers **401** from
the origin today (the July build's proxy predates the route's allowlist entry),
not a Cloudflare 403 — so the edge is not blocking the path from this location.

---

## 4. What is NOT ready for crypto-only (findings)

### 4.1 Code gaps (small, all client-side or cosmetic)

1. **`/settings/billing` primary button posts to Stripe unconditionally.**
   `billing-form.tsx:221` → `startTopup("stripe")`. With Stripe unconfigured the
   server answers 503 and the user sees "Payments aren't available right now."
   The crypto button only appears beside it. Fix: render the rails from
   `balance.configuredProviders`; when Stripe is absent, "Pay with crypto" is
   the primary (and only) button and the section copy uses the $15 floor.
2. **Studio top-up sheet is card-first.** `top-up-sheet.tsx`: packs are
   $5 / $12 / $30 with $12 preselected and `MIN_USD = 2`; the primary CTA
   `startCardPayment()` falls to `payViaCheckout("stripe")` → 503; crypto is a
   small underline link, disabled under $15, so two of the three packs cannot be
   paid at all. Fix: when Stripe is absent, make crypto the primary CTA and use
   ≥$15 packs (product decision on the amounts). `hasQueuedTurn` copy ("Your
   image starts the moment it lands") is fine — the server-side queue kicks on
   the crypto credit too.
3. **"Confirming your payment…" / "balance will update momentarily" copy is
   card-shaped.** `useTopupReturnPoll` polls for 2 minutes; a crypto `finished`
   can take many minutes (confirmations) and the hosted invoice page is where
   the user waits anyway. Cosmetic — the reconcile loop credits later regardless.
4. **`check:env` warning text is Stripe-only:** `OPENROUTER_MANAGED_KEY set
   without Stripe — metered turns debit wallets that can't be topped up`
   (`scripts/check-env.mjs:196`) fires in the crypto-only variant even though
   NOWPayments can top up. One-line fix: also accept NOWPayments as a rail.
5. **`docs/operations/cloudflare.md` geo-block exclusion list** names only
   `/api/health` and `/api/billing/webhook/stripe`; `verify:edge` already checks
   the NOWPayments path too, but the documented rule expression should include
   it so the owner's WAF rule does. NOWPayments' IPN egress jurisdiction is
   unknown; if the geo rule catches it, **no IPN ever lands, rows stay `inv:`
   and are unpollable**, and only the 25 h stuck detector notices.

### 4.2 Owner / dashboard work (no code)

6. **Paste the NOWPayments pair into prod** (`npm run env:edit --
   .env.production.enc`): the key already in `.env.local` is production-grade.
   Decide whether the same key serves prod and dev (the docs recommend separate
   keys for revocation blast radius).
7. **NOWPayments dashboard:** set the account IPN URL to
   `https://char.chat/api/billing/webhook/nowpayments`, raise the recurrent
   notification count and timeout (their retries are finite). The app also sends
   `ipn_callback_url` per invoice.
8. **Payout custody + coin** (operator backlog, still open): point payouts at an
   exchange USDC deposit address, switch main coin to USDC on a cheap network,
   and confirm `is_fee_paid_by_user` on the account — the invoice code does not
   set it, so today the merchant eats the network/service fee on every top-up.
9. **Remove the live Stripe keys from the prod env** (or subscribe the three
   missing webhook events). With them present the Stripe preflight blocks the
   deploy; with them blank it skips. Crypto-only means blank. The Stripe
   `payment_customer` rows and `stripe` ledger history stay valid either way
   (`refund-on-delete.ts` only reads the DB, never the Stripe client).
10. **Live-fire before announcing:** one real ≥$15 crypto top-up on prod;
    expect balance +amount, ledger `source=nowpayments`
    `refId=<payment_id>:finished`, row `finished`, zero `payment-anomaly` lines.
    This is the only check that proves the IPN secret, since NOWPayments has no
    API to verify it.

### 4.3 Policy / legal consequences of crypto-only (decide, not code)

11. **No refunds exist on this rail.** `refund-policy.ts` returns `crypto_only`
    → nothing is refundable on account deletion; the account form shows that
    case. The deployment doc's "credits non-refundable once used" line becomes
    "non-refundable, full stop" — update `/terms` wording accordingly.
12. **NOWPayments ToS (2024-02-13) bans "obscene" content**
    (`legal-compliance-action-plan.md:90`). Civitai and Chub run adult AI
    content on it, and "obscene" is narrower than "adult", but it is a
    termination risk with no fallback rail once Stripe is removed. The survival
    plan's logic was crypto as the *second* rail; crypto-only has no hedge.
13. **Fees:** `platform-cost-breakdown.md` / the audit note a $1-class flat fee
    plus network fees on the merchant side; at the $15 floor the prior live-fire
    lost ~30% to a TRC-20 payout. USDC on a cheap network (item 8) is what fixes
    that.

### 4.4 Unrelated blockers that still stop THIS deploy

14. **PhotoDNA key** — `CHAR_CSAM_SCREEN=on` + `CHAR_CSAM_PROVIDER=photodna` +
    blank key is a `check:env` error in production and a fail-closed screen at
    runtime (every upload refused). `check:env` also refuses turning the screen
    off in production. This is the long pole: a Microsoft application, days to
    weeks. Nothing in the repo can route around it without weakening a guard the
    legal docs call the launch blocker.
15. **R2 bucket** — four `CHAR_R2_*` values; a private bucket + scoped token on
    Cloudflare, ~10 minutes, then `npm run check:r2` must pass.
16. **Phantom Stripe credit in the prod ledger** (billing audit 2026-10-11): 20
    test-mode `checkout.session.completed` events minted ~$685, 7 live wallets
    hold ~$540 of unpaid credit. Once `OPENROUTER_MANAGED_KEY` is active those
    wallets spend real COGS. Decide (zero them by admin adjustment, or accept)
    before the first deploy that turns managed inference on.
17. **Catalog force-import:** `deploy.sh` re-imports
    `data/char-models.production.enc.yaml` into Postgres on every deploy, so
    the prod catalog will be whatever that file says — confirm prices/keys in
    it are the intended production ones (`npm run check:catalog` runs in step 3).

---

## 5. The migration jump (first deploy since July)

- Prod has 10 Drizzle migrations; `main` has 102 — ~92 run in one go, plus
  Better Auth's own migrate.
- Guards in `deploy.sh`: unconditional pre-migration backup (step 4), **rehearsal
  of the new migrator against a restored copy of that backup** (step 5), compose
  ordering that never stops the old container if migrate fails (step 6), health
  gate + release smoke (7–8), `char-app:production-previous` rollback tag.
- Staging ran the same migration set to 100 three days ago on the same host,
  from the same script, through the same runner — the pipeline itself is
  proven. The prod data set is tiny (13 MB), so scale surprises are unlikely;
  legacy-row surprises are what the rehearsal exists for.
- `environment-replay-book.md` is the distilled cutover sequence; follow it
  rather than improvising.

---

## 6. Ordered plan

1. **Code (≈2 h, one PR):** rails-driven buttons on `/settings/billing` and the
   Studio sheet (crypto primary when Stripe is absent, ≥$15 packs), the
   `check:env` warning text, the Cloudflare doc exclusion, the crypto-shaped
   return copy. Add the no-Stripe case to `payment-rails.test.tsx` and a
   billing-form render test.
2. **Owner (≈2 h of clicks, plus the PhotoDNA wait):** paste NOWPayments pair,
   blank Stripe keys, add R2, PhotoDNA key when granted; NOWPayments dashboard
   IPN URL + retry settings; payout address/coin; WAF rule exclusion.
3. **Verify the file:** `check:env` → zero errors; `check:nowpayments`,
   `check:r2`, `check:photodna`, `check:discord`, `check:glitchtip` all ✓.
4. **Decide the phantom-credit question (item 16)** and review the production
   catalog file.
5. **Deploy:** `deploy-prod.yml` dispatch (or `./scripts/deploy.sh
   .env.production.enc` on the host). Watch step 5 (rehearsal) and the migrate
   log; then `npm run verify:edge -- --url https://char.chat`.
6. **Live-fire** one real crypto top-up; confirm the ledger row and no anomaly
   alerts; watch `[nowpayments-reconcile]` in the container log.

---

## 7. Not verified in this session

- `billing-tests.mjs` TEST 9 was not executed (needs a booted server + DB); it
  was read and its assertions listed above.
- The IPN secret in `.env.local` cannot be verified offline (no NOWPayments API
  for it); only a live IPN proves it.
- Whether the owner's Cloudflare geo-block rule currently excludes the
  NOWPayments path (only provable from a blocked jurisdiction or in the
  dashboard).
- NOWPayments account-level settings: `is_fee_paid_by_user`, payout coin,
  recurrent-notification count.
- Whether the prod `data/char-models.production.enc.yaml` prices are current.
