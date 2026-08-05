# Money & safety — open gaps ledger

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

## Observability

- **O1 — Confirm anomalies reach a human.** Every money anomaly
  (`negative-margin`, `catalog-margin-risk`, `wallet-went-negative`,
  `settle-exceeds-reserve`, `stripe-*`) logs `[payment-anomaly]` + pushes to
  GlitchTip — but GlitchTip's email/alert rules are instance config and
  unverified. Fire a test anomaly and confirm it lands in an inbox; otherwise
  the alerting layer is a log nobody tails.
- **O2 — No aggregate spend alarm.** All guards are per-event; nothing says
  "the platform spent 3× its normal daily COGS today." Per-user rate limits and
  the extraction circuit-breaker bound most runaways, but a daily-COGS
  threshold alert (one query over `usage_event` on the existing daily-loop
  pattern) would catch the class of bug no per-event guard sees.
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
  It is priced into margins instead (the image price's 2× markup explicitly
  covers its screen) and kept visible via `usage_event` kind=`screen`.
