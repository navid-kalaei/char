# Stripe webhooks — the ONE event checklist

The complete list of webhook events the Stripe Dashboard endpoint must be
subscribed to. This doc is the single source for that list — deployment.md and
operator-backlog.md point here. **Update this file whenever
`dispatchStripeEvent` (src/lib/billing/stripe.ts) gains or loses a case.**

## The endpoint (per environment)

| Env | Endpoint URL | Secret |
|---|---|---|
| prod | `https://char.chat/api/billing/webhook/stripe` | its `whsec_…` → `STRIPE_WEBHOOK_SECRET` in `.env.production.enc` |
| staging | `https://staging.char.chat/api/billing/webhook/stripe` | its `whsec_…` → `.env.staging.enc` |
| local dev | `stripe listen --forward-to localhost:3000/api/billing/webhook/stripe --events <list below>` | printed by `stripe listen` → `.env.local` |

⚠ **One endpoint per environment — never create a second one** to "add events":
the signing secret would change and every existing delivery would 400. Add
events to the EXISTING endpoint (Dashboard → Developers → Webhooks → endpoint →
*Add events*).

## Events to subscribe (all 9)

Dashboard-configured events. A handler without its event is dead code — the
failure is silent (Stripe simply never calls us).

| Event | What breaks without it |
|---|---|
| `checkout.session.completed` | **Hosted-Checkout top-ups never credit** — the primary card rail before slice 2, still the fallback + crypto-adjacent path. |
| `checkout.session.async_payment_succeeded` | A delayed-method payer (bank debit etc.) pays and is **never credited** (audit F1). |
| `checkout.session.async_payment_failed` | Failed delayed payment: no alert, `payment_topup` row stuck in `created` (trips the topup-stuck watch instead). |
| `checkout.session.expired` | Abandoned checkouts leave forever-`created` topup rows (noise in the stuck-topup sweep). |
| `payment_intent.succeeded` | **In-sheet (Payment Element / saved-card) top-ups never credit** — studio slice 2's whole rail. Queued studio turns never kick. |
| `payment_intent.payment_failed` | Failed in-sheet payment leaves its `payment_topup` row `created` (stuck-watch noise; nothing was credited either way). |
| `charge.refunded` | Refunds don't claw back wallet credit — refunded money stays spendable. Also the EFW auto-refund's clawback half. |
| `charge.dispute.created` | Chargebacks don't claw back credit and never surface in `/admin/billing` Risk. |
| `radar.early_fraud_warning.created` | No auto-refund before the dispute files — the charge lands on the chargeback ratio (survival plan item 3). |

Copy-paste list (CLI `--events` / API `enabled_events`):

```
checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,payment_intent.succeeded,payment_intent.payment_failed,charge.refunded,charge.dispute.created,radar.early_fraud_warning.created
```

## Companion env var (slice 2)

The in-sheet rail also needs `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (BUILD-TIME:
Dockerfile ARG + compose build arg, added to the encrypted env file + rebuild)
— same mode as `STRIPE_SECRET_KEY`; `npm run check:env` fails on a mismatch.
Blank = the sheet falls back to hosted Checkout (payments still work, in-sheet
does not appear).

## Verify BEFORE deploying (automated)

`npm run check:stripe -- <env file>` (scripts/stripe-preflight.mjs; accepts
`.enc` files, decrypts via sops) asks Stripe's LIVE API:

- the secret key authenticates (a rolled/revoked key fails here, not in prod),
  and its live/test mode matches `CHAR_ENV`;
- an enabled webhook endpoint exists for this env's `BETTER_AUTH_URL` and
  subscribes to **every event `dispatchStripeEvent` handles** (the required
  list is parsed from the code's own `case` labels, so it can't drift).

`deploy.sh` runs it automatically after `check:env` — proven misconfig blocks
the deploy; "Stripe unreachable" only warns. `check:env` additionally catches
the static classes: malformed `whsec_…` (paste artifacts like a trailing `=` —
the 2026-08-11 staging outage), pk/sk mode mismatch, pk/sk from different
Stripe accounts.

The ONE thing no preflight can check is whether `STRIPE_WEBHOOK_SECRET`
matches the endpoint's signing secret (Stripe never returns it) — that needs
the post-deploy check below.

## Verify after clicking

- Dev/staging: `npm run test:studio:livefire` (real `stripe trigger` +
  `stripe listen` delivery: Checkout rail AND the PaymentIntent rail) and the
  `test:billing:livefire` recipe in
  `billing-reserve-and-reasoning.md` §7.
- Prod: make a small real top-up, watch
  `docker compose … logs char | grep -E "payment-anomaly|webhook"`, confirm the
  ledger credit; Dashboard → Webhooks shows the delivery 200.
- **Receipt link**: `npm run test:billing:idempotency` (live-fire, test-mode
  Stripe) proves the whole chain pre-deploy — real charge → webhook credit →
  Stripe's hosted `receipt_url` stored on `payment_topup` → replay-safe. In
  prod, the same small real top-up above should leave `receipt_url` on the row
  and a "View receipt" link on `/settings/billing/payments`. Missing link +
  settled credit ⇒ the best-effort `captureReceiptUrl` fetch failed (it never
  blocks the money); Stripe's emailed receipt still went out.

## Not Stripe

NOWPayments (crypto) uses its own IPN URL configured in the NOWPayments
dashboard — see the operator list in `billing-open-gaps.md`, not this doc.
