# Money & safety — open gaps ledger

> **2026-08-17 — simplified.** The margin subsystem was cut back by owner decision: the R2 auto-breaker, the daily catalog sweep (`margin-watch.ts`), price history (`provider_price_history`), the 1-day window, the trailing-median COGS baseline, the blind-streak/unresolved trackers and the promo-funded stamp were REMOVED (see git history). What runs now: the write-time price guard, the per-debit `negative-margin` / `wallet-went-negative` alerts, and ONE daily billing-watch tick (7d realized sweep + absolute $10/day platform-COGS cap + Monday heartbeat). Sections below describing removed machinery are historical.
> **Audit 2026-08-22:** P4 and O7's "shipped/closed" claims are among those regressed-by-design
> (the promo-funded stamp and the breaker were deleted). O2's mechanism is now an **absolute**
> `PLATFORM_COGS_DAILY_CAP_MICRO` ($10/day), not 3×-trailing-median; O3's seam list is now
> `nonStreamNativeGenerate/streamNativeGenerate/structuredGenerateWithModel/renderImage`.
> **The top open code gap is S1** (card-import moderation on the user's own connection) — see `docs/BACKLOG.md`.

> The remaining gaps across pricing, billing, observability, cost, and user
> safety **after** the 2026-08-05 hardening wave (audit F1–F5 fixed,
> spend-tracking G1–G3 closed, margin guards + spend-guard shipped — see
> `billing-audit-2026-08-05.md` and `ai-spend-tracking.md`). This is the honest
> "what's left" list; tick items off here as they close.
>
> Verified while compiling: publish endpoints ARE rate-limited (tight defaults
> in the publish routes) — that suspected gap is closed and not listed.

## Top three, ranked

1. **[billing] Stripe Dashboard webhook subscriptions (§B1)** — 5 minutes,
   unlocks two already-shipped protections.
2. **[safety] Card-import moderation skips managed users (§S1)** — the safety
   screen is off for exactly the users on our infrastructure.
3. **[observability] Verify anomaly alerts actually reach a human (§O1)** —
   the entire alerting layer is only as real as its notification rule.

---

## Operator actions — payment-watch rollout (2026-08-09)

The pattern-detection layer (billing-reserve-and-reasoning.md §5 "Payment-pattern
watch": burst counters, stuck/velocity/clawback sweeps, the hourly top-up cap,
Discord alert channel) ships entirely behind existing plumbing — **no
migrations, no CI/pipeline changes** (vitest + `test:billing:wallet` already run
in CI; `docker-compose.prod.yml` forwards every new var with safe defaults; no
`NEXT_PUBLIC_*`/build-arg involved; SOPS files/`.sops.yaml` unchanged). What
remains is operator config, none of it blocking the deploy itself:

- [ ] **`DISCORD_BILLING_WEBHOOK_URL` into the prod env** — `npm run env:edit --
  .env.production.enc`, paste the channel's webhook URL (a SECRET: anyone
  holding it can post). Until set, the Discord channel is silently off
  (console + GlitchTip still fire). Channel scheme: billing and ops
  (`DISCORD_OPS_WEBHOOK_URL`) stay SEPARATE channels (different urgency +
  notification settings); dev/staging/prod separation comes from which webhook
  each env file carries, and every message title is additionally stamped
  `[production]`/`[staging]`/`[dev]` (`CHAR_ENV`) so a message can never
  masquerade across environments. Staging: leave unset, or point at a muted
  `#billing-alerts-staging`. *(Both webhooks encrypted into
  `.env.production.enc` 2026-08-09 — tick after verifying live with the
  deployment §7 alert-chain burst, which is also the only place the real-IP
  facts line can be proven: dev always shows `::1`.)*
- [ ] **GlitchTip email rule on `kind:payment_anomaly`** — now OPTIONAL
  redundancy (Discord posts code-side, §O1), but two channels beat one.
- [x] **`REQUIRE_EMAIL_VERIFICATION=1` in prod** — done 2026-08-09 (was `0`;
  server + `NEXT_PUBLIC_` flags both flipped). Doing so exposed that prod had
  NO email sending at all (`RESEND_API_KEY`/`EMAIL_FROM` missing — receipts and
  password resets were silently no-oping); staging's values were copied in.
  - [ ] Follow-up: mint a DEDICATED prod Resend API key (2-min dashboard task —
    the key is currently shared with staging; separate keys shrink the
    revocation blast radius) and swap it via `npm run env:edit`.
- [ ] **Stripe Radar rules** (Dashboard → Radar): enable "block if CVC
  verification fails"; review the risk-score block threshold. Same Dashboard
  visit as §B1's webhook-subscription task.
- [ ] Tuning knobs if the defaults ever pinch: `CHAR_TOPUP_MAX_PER_HOUR` (10),
  `CHAR_PAYWATCH_STUCK_HOURS` (25), `CHAR_PAYWATCH_TOPUPS_PER_HOUR` (5),
  `CHAR_PAYWATCH_CLAWBACKS_7D` (3) — all documented in
  `.env.production.example`, all forwarded in compose with explicit defaults
  (the `numEnv("") === 0` trap is guarded by the env-contract vitest).

## Operator actions — NOWPayments crypto rail (2026-08-09)

Rail #2 (hosted-invoice crypto top-ups; billing doc §9 executed end-to-end)
ships behind existing plumbing — **no migrations, no CI changes** (the payment
tables were provider-keyed from day one; vitest + `test:billing:wallet` +
`billing-tests.mjs` TEST 9 cover it; compose forwards the new vars with safe
defaults). Remaining operator config, none blocking the deploy:

- [ ] **`NOWPAYMENTS_API_KEY` + `NOWPAYMENTS_IPN_SECRET` into the prod AND
  staging envs** — `npm run env:edit -- .env.production.enc` and
  `npm run env:edit -- .env.staging.enc` (§9 item 6 names staging custody too).
  Both-or-neither: `npm run check:env` errors on a lone half. Until set, the
  rail self-hides (no "Pay with crypto" button; create → 503; reconcile loop
  idles). Dev keys already live in `.env.local`.
- [ ] **NOWPayments dashboard IPN settings** — Settings → Instant Payment
  Notifications: set the IPN URL to
  `https://char.chat/api/billing/webhook/nowpayments` (account default; the app
  also passes `ipn_callback_url` per invoice), and raise "Number of recurrent
  notifications" + timeout — their retries are FINITE and store-configured. The
  5-min reconcile poll backstops lost IPNs regardless
  (`CHAR_NOWPAYMENTS_RECONCILE_INTERVAL_MS`, default on).
- [ ] **Manual live-fire before announcing the rail** — one real ~$16 LTC
  top-up through the hosted invoice (recipe: billing doc §9 "Rail #2 shipped");
  expect balance +$16.00, ledger `source=nowpayments`
  `refId=<payment_id>:finished`, topup row `finished`, zero anomaly alerts.

---

## Pricing / cost

- **P1 — Image COGS is a frozen measurement.** The daily margin watch verifies
  text models against OpenRouter's live pricing, but Novita publishes no price
  for the legacy checkpoint API — `costMicroPerImage` is a manual measurement
  (`image-model-pricing.md` runbook) and a Novita reprice stays invisible until
  a re-measure. Options: scheduled re-measure reminder; check whether Novita's
  newer API reports per-call cost.
- **P2 — Prod catalog still carries the pre-fix prices.** Dev is fixed;
  prod's `char_catalog` DB doc keeps char-screen at 0.30/0.30 until
  `npm run catalog:seed -- --force` runs on the prod host (diff the DB doc vs
  YAML first — admin edits would be clobbered) or the price is edited in
  `/admin`. `check:catalog` will block the next deploy until resolved (by
  design).
- **P3 — Task reserve is sized on the primary model's price** — a pricier
  fallback can settle above its hold. Bounded to one turn;
  `settle-exceeds-reserve` alerts. Accepted residual.
- **P4 — ~~Promo-funded spend counts as full revenue in every margin figure~~ —
  CLOSED for the guards 2026-08-16, open for the dashboard**
  *(2026-08-15, `margin-plan-review.md` R1 / `price-drift.md` G9)*.
  `revenueMicroSql` (`margin-sql.ts:55`) filters on what the wallet was charged,
  never on how it was funded, while `wallet.ts:193` spends promo credit first on
  every debit. During a campaign `/admin/analytics` and the planned realized-margin
  sweep both read a healthy ~2× on turns that brought in **$0 cash**. The split
  exists at platform level (`topupsMicroSql` / `promoGrantedMicroSql`) but the
  debit row carries no funding marker, so it can't be applied per model/product.
  Fix: `consumePromoRemaining` already computes the promo-funded portion — stamp
  it onto the debit meta instead of discarding it.
  **Shipped 2026-08-16 (plan R1, per N9):** the portion is stamped by a
  **same-transaction UPDATE** of the row just inserted (`PROMO_FUNDED_KEY`,
  `margin-sql.ts`) — never by reordering `consumePromoRemaining` ahead of the
  insert, which would double-consume promo on a replayed debit (replay coverage
  in `test:billing:promo`). The realized-margin sweep reports `cashRatio` and
  `promoFraction` beside the blended ratio; per **N3** the **blended** ratio is
  what drives alerts and the breaker, because the cash one inverts during every
  campaign and would page on a healthy promo. The UPDATE is skipped when nothing
  was promo-funded, so absent and 0 read identically.
  *Still open:* `/admin/analytics` (`wallet-analytics.ts`) does not read the
  marker — the dashboard still shows the blended figure, so a campaign still
  *looks* ~2× there. The data to split it now exists on every debit.
  **2026-10-14:** the stamp (removed in the 08-17 simplification) is restored and
  the `/admin/billing` overview now reports CASH margin (`marginMicroSql` =
  revenue − promo-funded − cost). The sweep's `cashRatio`/`promoFraction` stay
  removed. Debits before 2026-10-14 carry no stamp and read as cash.
- **P5 — ~~Image COGS is recorded conditionally~~ — CLOSED 2026-08-16.**
  Was: `images/generate.ts` spread `baseCostMicro` only when
  `model.costMicroPerImage != null`, so a null field inserted a clean row that
  fell out of **both** legs of `pricedDebitPredicateSql` — invisible to margin
  analytics and to the negative-margin anomaly — and nothing asserted that live
  image models had a measured cost. Fixed on both ends (margin-integrity-plan
  P3 + R4/N7):
  1. **The debit seam requires a `DebitCogs`** (`billing/wallet.ts`) —
     `measured` / `estimated` / `none` + reason, on `settleTurn`, `debit` and
     `recordSettleInputs`. Omission is now a compile error, so the image call
     site had to CHOOSE; the stored wire keys (`baseCostMicro`,
     `baseCostEstimated`) are unchanged and byte-identical for every priced
     debit. A `"none"` that smuggles `baseCostMicro` through `meta` throws.
  2. **The image catalog refuses an unmeasured live model** —
     `assertLiveCostsMeasured` on seed + `--force` reimport (both on the deploy
     path); `validateConfig` warns on every load so an existing doc still boots.
  Residual: a **disabled** model may still carry no cost (it bills nothing), and
  the `"none"` variant remains legal by design — it is now a stated, auditable
  choice (`meta.cogsNone`) rather than silence. P1 above is unaffected: images
  still have no live price feed, so the measured figure is only as fresh as the
  last re-measure (`docs/operations/image-model-pricing.md`).

## Billing

- **B1 — Stripe Dashboard webhook events not yet subscribed (operator).** The
  live endpoint needs `radar.early_fraud_warning.created` (EFW auto-refund) and
  the async trio `checkout.session.async_payment_succeeded` / `.async_payment_failed`
  / `checkout.session.expired` (delayed-method crediting). Handlers shipped and
  tested 2026-08-05; **dead code in prod until clicked**. Same endpoint, same
  signing secret. Tracked in `operator-backlog.md`.
- **B2 — Real-provider ship gate not re-run.** `billing-realchat-verify.mjs`
  (spends a few cents of real OpenRouter credit) hasn't run since the F2/F3/F4
  + G1–G3 changes. Run once before the next prod deploy.
- **B3 — Restricted Stripe key (`rk_`) + API IP allowlist** — still open on the
  operator backlog.
- **B4 — Unspent credit on account deletion (policy decided 2026-09-22;
  step (1) + the Terms clause SHIPPED 2026-10-07; step (2) open).** The wallet
  survives as a financial record (`account-cleanup.ts`) and the
  `charge.refunded` webhook claws it back, so a dashboard refund lands in the
  ledger correctly. What shipped: `lib/billing/refund-policy.ts` (pure policy:
  floor, window, header name, `splitRefund`) + `refund-on-delete.ts` (the
  per-user read), the delete dialog's split line + default-on refund checkbox
  (a failed read is its own state and never blocks deletion), the header →
  `afterDelete` → `refundRequested`/`refund` on the `deleted_account_audit`
  tombstone + an `account-deletion-refund-requested` payment-anomaly alert
  (Discord/Sentry, `refId` = user id), the three-way deletion receipt, the
  Terms §7 "Prepaid credit" clause (reads the same constants), and the four
  receipt lines no longer say "no questions asked". Decided 2026-10-07: admin
  comps forfeit like promos; no admin tombstone page (the alert carries the
  Stripe customer ref). Suite: `test:account-refund` (in `ci-db-suites`).
  **Still open — step (2):** automate `refunds.create` at deletion (idempotent
  on the user id) only when volume justifies it. **The policy as built:**
  - *Purchased* credit (`payment_topup`) refunds to the **original payment
    instrument only** — never another card, never a payout. A
    top-up → delete → "refund me elsewhere" loop is card-testing laundry;
    refund-to-source makes it pointless. *Promo/bonus* credit forfeits, and a
    Stripe top-up bonus the user already SPENT comes off the refund (a refund
    cancels the bonus and `charge.refunded` claws it in full; audit F7).
    *NOWPayments crypto* top-ups have no trustworthy refund API → manual only.
  - Limits, stated to the user BEFORE they confirm: Stripe's refund window
    (~180 days from the charge), a floor of about **$1** (Stripe keeps its
    processing fee on a refund, so refunding cents costs more than the cents),
    and never more than purchased-net-of-spend, where spend includes any
    Stripe top-up bonus already used (`bonusConsumedMicro`, audit F7).
  - The delete dialog (`settings/account/account-form.tsx`) must show the
    split ("$4.20 — $4.20 purchased, $0 bonus") and a default-on *"Refund to my
    original payment method"* checkbox; when nothing is refundable it says
    which limit and why. A user who deletes with money on the table must
    have been **told**.
  - Ship order: (1) the dialog + `refundRequested`/amount on the
    `deleted_account_audit` tombstone, refunds still manual; (2) automate
    `refunds.create` at deletion (idempotent on the user id) only when volume
    justifies it.
  - ~~**Blocker first:** the Terms had NO clause on prepaid credit while both
    receipts promised "refund in full, no questions asked".~~ Done 2026-10-07:
    Terms §7 "Prepaid credit" imports the floor/window constants, and the
    receipts now say "purchased credit to your original payment method".

## Observability

- **O1 — Confirm anomalies reach a human.** *Largely closed 2026-08-09:*
  `alertPaymentAnomaly` now posts every anomaly to Discord code-side
  (`DISCORD_BILLING_WEBHOOK_URL`, facts line + admin deep link + JSON payload;
  live-verified end-to-end in dev). *Hardened 2026-08-16 (plan P0):* the webhook
  is now **required in a `CHAR_ENV=production` env file** — `check:env` errors on
  a blank or malformed value instead of passing quietly — and `deploy.sh` runs
  `scripts/discord-preflight.mjs`, which POSTs a ping and BLOCKS the deploy on a
  401/403/404 (deleted/rotated webhook), warning only when Discord itself is
  unreachable. A **weekly heartbeat** from the margin-watch loop
  (`marginHeartbeatMessage`) proves the channel is alive between incidents.
  Remaining: the value is still unverified in the prod env, and the end-to-end
  prod observation (`price-drift.md` §4) has not been run — that is the one
  half no code change can close. Optional: the GlitchTip email rule as a
  second channel.
- **O2 — ~~No aggregate spend alarm~~ CLOSED 2026-08-16** (plan **P8**, finding
  N4). `src/lib/billing/platform-cogs-watch.ts` sums total provider COGS per
  trailing **24h bucket** — `usage_event` for the platform-PAID calls plus the
  ledger's priced debits — and fires `platform-cogs-spike` when the last 24h
  exceeds `CHAR_PLATFORM_COGS_SPIKE_X` (default 3) × the trailing median. It
  rides the realized-margin daily tick and its advisory lock (one query, one
  comparison, no new scheduler). It is the ONLY watcher platform-paid COGS has:
  screens and the studio opener live in `usage_event`, not the ledger, so the
  realized-margin sweep can never see them (revenue is $0 by design).
  Deliberate choices: **median, not mean** (one prior spike would otherwise hide
  the next); **24h buckets, not calendar days** (a partial current day hides the
  spike until it is nearly over); silent below 5 days of history or a median
  under $1/day (3× of 30¢ is not an incident). The two legs are kept disjoint by
  `dedup_key IS NULL` on the `kind='task'` leg — the wand/prompt task executor
  writes a dedup key and is already counted in the ledger leg, the studio opener
  does not; a future metered task producer that omits its dedup key would be
  double-counted (level only — the ratio the alarm uses is unaffected).
  *Still open:* the **fees-aware** number this was also meant to home — every
  figure here is COGS-only and ignores Stripe's ~2.9% + 30¢, refunds,
  chargebacks and promo grants. `MARGIN_WARN` at 1.5× is the current stand-in.
  (`margin-plan-review.md` R5, `price-drift.md` G10.) *~~Also unmodelled:~~
  the image screen's cost — CLOSED 2026-10-14 (billing audit F2): it is now
  priced into the image (`screen-price.ts`) and stamped into the image debit's
  `baseCostMicro`, so the realized sweep reads the true all-in image margin.*
- **O7 — ~~Every margin guard detects; none of them acts~~ LARGELY CLOSED
  2026-08-16** (plan **R2**, decided AUTO-TRIP in §6.7). The realized-margin
  sweep now *acts*: a group proven underwater on the 7-day leg is auto-disabled
  in the catalog through `mutateCatalog` (`breakerDisableModel`, never a raw
  write — a write that skipped `validateConfig` would poison every catalog load
  and turn one bad model into a platform outage). This does not touch the "never
  auto-reprice" policy: nobody's bill changes; the model stops being offered.
  Once disabled, `resolveCatalogModel` returns null → a managed turn 503s
  `managed_model_unavailable` and the model leaves the picker.
  **The N2 guardrails are the safety envelope** — ALL required, and each one is
  a case in `realized-margin-watch.test.ts`: 7-day leg only (the 1-day leg
  alerts but never trips), over the volume floor, COGS not estimated, maps to a
  `showToUsers` catalog model, that model is neither `defaultModelId` nor
  `extractionModelId`, and absolute bleed over $5/day
  (`BREAKER_LOSS_FLOOR_MICRO_PER_DAY`). Everything else is alert-only with the
  binding reason on the payload's `breaker` field — internal pins say
  "repin at /admin/prompts", flat-price/creator rows say "no model key" (their
  debits carry none, N8). A refused catalog write degrades to a loud
  `margin-breaker-failed`. The trip is durable (a who/when/why record in the
  catalog doc, surfaced as "disabled by margin breaker" in
  `/admin/char-models`), distinguishes itself from an admin disable, and is
  cleared by the admin Enable button. `catalog:seed -- --force` re-enables a
  tripped model — so that script now runs one sweep immediately after a force
  import, which re-trips it if it is still underwater. `price-drift.md` G8.
  *Still true:* creator/build products and internal pins can never auto-trip
  (unmappable / too much blast radius), so `human_response_time` remains
  unbounded there — alert + runbook is the whole response.
  - Related: alerts prove **delivery, never receipt** — no acknowledgment, no
    escalation, and the planned "alert once per (scope, group) per process" means
    one unnoticed message on a long-lived process is a permanently missed alert.
    Fix: re-alert while unresolved + an unresolved count in the weekly heartbeat
    (`margin-plan-review.md` R6). **Shipped 2026-08-16:** the spec became "once
    per sweep RUN" (N5), so the daily cadence *is* the re-alert — there is no
    alerted-once set anywhere — and the sweep pushes its still-below-floor
    summary into `noteUnresolvedBelowFloor`, so the weekly heartbeat carries
    *"N group(s) still below floor, oldest Xd"*. Before the sweep has reported in
    a process the heartbeat says **unknown**, never a reassuring 0 (fragility
    rule 7). *Still true:* both counters are in-process, so on a multi-instance
    fleet the heartbeat can land on an instance that never ran the sweep and
    honestly reports "unknown"; and receipt itself is still unacknowledged.
- **O8 — ~~The alert path has no throttle~~ CLOSED 2026-08-16** (plan P0/N1).
  `alertPaymentAnomaly` now throttles its PUSH channels (Discord + Sentry) to
  one post per (scope, dedup key) per 10 min, in-process; the next allowed post
  carries `suppressedCount` (on the facts line and in the JSON) so the flood
  stays visible as a number, and `console.error` stays **unthrottled** — the
  container log remains the lossless record. The dedup key is derived per scope
  so distinct problems never suppress each other: margin scopes key on the
  model, `wallet-went-negative` on the user, everything else on its own refId.
  (`negative-margin` now stamps `model` on its payload — without it every
  underwater turn was a distinct refId and the flood would have passed straight
  through.) *Still true and NOT fixed:* the Discord POST's `.catch(() => {})`
  means a 429/5xx is still indistinguishable from delivery at the call site —
  the throttle makes hitting the rate limit far less likely rather than making
  the failure visible. Detecting a dropped POST needs the response status, which
  is what the weekly heartbeat covers from the other side.
- **O3 — spend-guard's seam list is enumerable.** `test:spend-guard` watches
  the four named provider seams (`nonStreamNativeGenerate`,
  `streamNativeGenerate`, `structuredGenerateWithModel`, `novitaTxt2Img`); a
  future file importing the AI SDK's `generateText`/`streamText` directly —
  bypassing `provider.ts` — slips past. Known blind spot; convention + review
  covers it. If a new seam is added, add it to the SEAMS list in
  `scripts/spend-guard-tests.mjs`.
- **O4 — Users see platform-paid `screen` rows in their own `/usage` list**
  with a cost figure. They were NOT charged (screens are platform COGS;
  card-moderation runs on their own BYOK key), but the page doesn't say so —
  readable as billing. One-line label fix if it generates confusion.
- **O5 — `screen` sub-sources distinguish only by model/provider columns.**
  image_screen → the `char-screen` pin, publish_screen → its pin (currently
  `char-extract`), card moderation → the user's own provider. Clean today;
  blurs if both screens ever pin the same model. An explicit label would need a
  column (or a labeled dedup-key convention).
- **O6 — Langfuse task traces are local-dev only** (prod is Phase 2 of the
  prompt-platform plan). Task input/output in prod lives in `llm_task_run`
  (30-day raw-body retention) + the admin Prompts tab.

## User safety

- **S1 — Card-import moderation doesn't run for managed users.** It calls the
  classifier on the user's own connection/key; managed users have no key →
  fail-open ALLOW, silently. The consistent fix (decided policy: moderation is
  platform COGS, never wallet-charged): route managed users through the cheap
  internal model (`char-extract` pin, like publish_screen) and record it as
  kind=`screen`. Small change; the fail-open posture for *unconfigured*
  instances stays.
- **S2 — Standing legal/ops items (owner-owned, not code):** moderation runbook
  drafted but counsel-unreviewed; DSA gap table open; age-verification posture
  a tracked risk. See `legal-risk-and-content-compliance.md` §6 and
  `stripe-survival-plan.md`.

## Decided policy (context for the above)

- **Moderation/screen cost is PLATFORM cost, never a wallet deduction** —
  decided 2026-08-06. Rationale: the screens protect the platform (processor
  risk, legal exposure), a per-screen charge inverts safety incentives and
  makes refused generations a refund-complaint generator, and the amounts
  (fractions of a cent) don't justify reserve/settle machinery on free actions.
  It is priced into margins instead and kept visible via `usage_event`
  kind=`screen`. **Amended 2026-10-14 (billing audit F2):** "priced into the
  image" is now literal rather than assumed — the 2026-10-11 audit measured
  the image screen at $0.0026/image, outside the markup, netting Venice images
  2.4× not 3×. `src/lib/images/screen-price.ts` derives the screen's share from
  the active pin's catalog price and the loader folds it into every image row's
  price; the settle stamps the screen's ACTUAL cost into the image debit's COGS
  (`cogsClass: "ledger"`). Still no per-screen wallet row, still no charge on
  a refused generation (the hold is released; that screen stays platform-paid,
  bounded by the refusal strikes). The free-action screens (`publish_screen`,
  `card_screen`) and `studio_opener` are unchanged: platform-paid, nothing
  billed to attach them to.
