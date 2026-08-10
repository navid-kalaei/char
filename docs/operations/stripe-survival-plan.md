# Stripe survival plan

> Action plan distilled from `legal-risk-and-content-compliance.md` (§0–§2) and
> the 2026-08-04 code audits (image screen, anonymous surface, Stripe
> integration). Ordered by **risk reduced ÷ effort**. Work top-down; items
> 1, 2, 6 together take about an hour and carry most of the protection.
>
> Context: ~0 customers today, ≤50 users projected in two months. At that
> volume detection is **event-driven, not time-driven** — the realistic
> triggers are the first-payout URL/description check and the first
> chargeback/complaint. This list is built around those two events.

Audit baseline (verified in code, 2026-08-04):
- Image/publish screens are fail-closed with apparent-minor + real-person
  likeness axes; no unscreened path to a public surface; fake seams blocked in
  prod (`src/lib/images/screen.ts`, `src/lib/community/publish-screen.ts`,
  `scripts/check-env.mjs:363-371`). **Nothing urgent there.**
- Refund/dispute webhooks correctly claw back wallet balance; negative balance
  blocks spend (`src/lib/billing/stripe.ts:256-338`,
  `src/lib/billing/wallet.ts:671-707`). No free-spend window.
- The site self-labels adult sitewide: `rating: adult` + RTA meta
  (`src/app/layout.tsx:38`), permissive robots, full sitemap. See item 6.

---

## 1. Stripe Dashboard profile — descriptor + business description

**Status:** ☐ &nbsp; **Effort:** 10 min &nbsp; **Type:** Dashboard, no code

No `statement_descriptor` is set anywhere in code (repo-wide grep: zero hits),
so card statements show the unpinned account default. The checkout product
string is `"Char credit top-up"` (`src/lib/billing/stripe.ts:145`) — neutral,
fine.

Do:
- [ ] Check the account-level statement descriptor in the Stripe Dashboard.
      Set it to something recognizable + googleable (prevents "what is this
      charge?" disputes). Record the chosen value here.
- [ ] Review the business description/website on the account profile. Bar:
      **favorable but never false** — e.g. "prepaid credits for AI character
      chat and image generation". Never "adult", never a lie.

Why first: this controls *which termination class* you'd get — honest-merchant
prohibited-business (recoverable) vs. misrepresentation (MATCH list: owner
named personally, 5 years, all card processing). Everything else only matters
if this is right.

## 2. Refund-on-request, iron rule

**Status:** ☐ &nbsp; **Effort:** policy only &nbsp; **Type:** Ops habit

Any user who asks for a refund gets one, instantly, no questions, from the
Dashboard. A $10 refund is infinitely cheaper than a $10 dispute (disputes
count toward the ~1% network ratio that kills adult-adjacent merchants; the
fee alone exceeds the refund). The webhook side already claws back wallet
balance on refund — negative balances block further spend
(`src/lib/billing/wallet.ts:671-707`) — so the only cost is the money itself.

- [ ] Write the one-line rule into the support playbook / your own head.
- [ ] Make sure billing support email is monitored daily (same habit as the
      24 h moderation SLA).

## 3. Auto-refund on `radar.early_fraud_warning.created`

**Status:** ☑ code done 2026-08-05 — Dashboard step pending &nbsp; **Effort:** small code change &nbsp; **Type:** Code

An EFW is Stripe saying "this charge is likely to become a dispute"; refunding
**before** the dispute files means it never counts against the chargeback ratio.

- [x] `radar.early_fraud_warning.created` case in the dispatcher
      (`src/lib/billing/stripe.ts`): full refund via `refunds.create`
      (`reason: "fraudulent"`, idempotency key `efw-<event.id>`); the existing
      `charge.refunded` webhook does the wallet clawback via `clawbackForCharge`.
      Transient refund failure → 500 (Stripe retries); permanent → alert + no-op.
- [x] Alerts: `stripe-early-fraud-warning` on every EFW (human sees each one),
      `stripe-efw-refund-failed` on a permanent refund failure.
- [x] Webhook tests: `scripts/billing-tests.mjs` TEST 5e (real test-mode refund,
      no wallet move on the EFW itself, clawback on the follow-up
      `charge.refunded`, already-refunded → applied:false) + 5f (missing charge).
- [ ] **Dashboard**: subscribe the live webhook endpoint to
      `radar.early_fraud_warning.created` (documented in
      `docs/operations/deployment.md` payments-hardening).

## 4. Crypto rail for wallet top-ups

**Status:** ☑ built (2026-08-09) — prod keys + live-fire remain (open-gaps
operator list) &nbsp; **Effort:** a few days &nbsp; **Type:** Feature

Not to hide from Stripe — to convert a termination email from extinction into
a bad month. Civitai did this in emergency mode with zero leverage (May 2025);
do it calmly now. The prepaid µUSD wallet is rail-portable by design: one new
top-up path, same ledger, product untouched.

- [x] Pick provider: **NowPayments** (hosted, what Civitai chose) — implemented
      2026-08-09 as `src/lib/billing/nowpayments.ts` per the billing doc §9
      runbook.
- [x] New top-up path alongside Stripe checkout: hosted invoice → HMAC-verified
      IPN + server-side GET cross-check → idempotent credit on
      `(nowpayments, <payment_id>:finished)` — same pattern as
      `checkout.session.completed`, plus a 5-min reconcile poll (their IPN
      retries are finite).
- [x] **Direct crypto only. Never a card-fronted on-ramp** (MoonPay-style
      widget in checkout = transaction-laundering configuration — worse than
      either rail alone; see legal doc §2). The hosted invoice is coin-direct.
- [x] Follow the feature playbook: zod on the webhook boundary, signature
      verification, failure-path tests (`billing-tests.mjs` TEST 9 +
      `nowpayments-ipn.test.ts` + the wallet-suite sweep case), env docs +
      `check:env` pairing.

## 5. Draft the adult-processor application

**Status:** ☐ &nbsp; **Effort:** one afternoon &nbsp; **Type:** Writing, no code

Underwriting at Segpay/CCBill takes weeks. Having the application pre-written
banks that lead time before it's needed. File it only when: Stripe asks
questions, growth makes the exposure real, or you decide to migrate.

- [ ] Draft application answers: corporate details (Canadian entity), product
      description, content policy, moderation process (publish/image screens,
      report SLA, removal cascades — the "Audit baseline" above and its
      file:line citations are your evidence), age-gating, refund policy,
      projected volume.
- [ ] Collect the docs they ask for: ToS/AUP, privacy policy, 2257-adjacent
      statement (n/a for pure-AI content, but they'll ask — pre-write the
      explanation), moderation policy (`config/moderation-policy.yaml` is the
      seed).
- [ ] Store in a private folder with a "file this when X" note.

## 6. The RTA posture decision

**Status:** ☐ &nbsp; **Effort:** a decision, zero code &nbsp; **Type:** Strategy

The site self-labels adult on **every page**: `rating: adult` + RTA meta
(RTA = "Restricted To Adults", the machine-readable label parental filters
and classifiers read) sitewide (`src/app/layout.tsx:38`), robots.txt fully permissive with a
"cooperate with classification" comment (`src/app/robots.ts:10-19`), sitemap
lists every NSFW character (`src/lib/community/sitemap.ts:56-161`). Any
reviewer or crawler that reads meta (RTA exists to be machine-read)
classifies the site as adult on page one — **the "clean AI app at first
glance" play is already off the table.**

Decision (recommended: **keep the label**): removing an honesty signal
specifically to dodge processor classification is the misrepresentation
direction — the five-year-tail one. Keeping it means accepting: survival
rests on items 1–5 (honest profile, zero disputes, exits ready), and
**Stripe-motivated surface-cosmetics work is worthless** — don't spend on it.

- [ ] Confirm and record the decision here so future surface work isn't
      accidentally justified by Stripe reasoning.

## 7. Two public-surface bugs (complaint reduction)

**Status:** ☐ &nbsp; **Effort:** two small diffs &nbsp; **Type:** Code

Indirect Stripe relevance (complaints on third-party surfaces are a review
trigger) but also plain bugs against design intent, found in the 2026-08-04
audit:

- [ ] **`/t/nsfw` is a live anonymous index of every NSFW character.**
      `TAG_STOPLIST` is applied to chip rendering only, never to the route
      param (`src/app/(public)/t/[tag]/page.tsx:84-107`). Guard `resolveTag`
      with `isBrowsableTag` → 404 for stoplisted tags.
- [ ] **OG cards ignore the character `nsfw` tag.** Blur is driven only by
      the image-classifier hash check, and the subtitle prints **raw** tags —
      an NSFW character with an unflagged (imported) avatar unfurls full art
      captioned "nsfw" into Discord/Twitter (`src/lib/community/og.ts:126,159`).
      Make OG treat `characterIsNsfw()` as explicit (blur) and render
      `displayTags()` instead of raw tags.

## 8. At growth: the SFW-by-construction slice

**Status:** ☐ deferred &nbsp; **Effort:** feature-sized &nbsp; **Trigger:** before the first marketing push — not before user #50

Deferred deliberately (two-month risk budget). Scope is specced in the legal
doc §2 ("auth-gating" + "publish-time screening") + the content-graph notes:

- Anonymous visitors get NSFW **server-excluded everywhere**, not just
  Discover — today `/c/[id]` (full description + greeting), `/s/[id]` (full
  transcripts), `/gallery` (unblurred art), `/u/[handle]`, `/t/[tag]` all
  serve NSFW to a cookie-less request; only Discover strips
  (`src/app/(public)/(discover)/page.tsx:324-326`). Exclusion belongs in the
  queries (a `liveOnly()`-style predicate), not per-page filters.
- One `effectiveNsfw()` resolver: own label OR any-ancestor NSFW (character →
  its published chats/images/remixes), computed in the same JOIN as liveness —
  never a cached post-filter.
- Screens emit an SFW/NSFW verdict (conservative: unsure → NSFW) so the label
  stops being tag-only/admin-only; small-text screening for the non-rooted
  types (comments on SFW pages, bios, tag strings).
- Vendor classifier (Sightengine or Hive: apparent-minor + celebrity classes)
  as a second layer inside `image_screen`, still fail-closed.
- Periodic logged-out self-crawl of production, grepped like a monitoring
  vendor would.

## 9. Data survival — assume the account is already terminated (shipped 2026-08-10)

**Status:** ☑ code done &nbsp; **Type:** Code (runs automatically)

When a processor terminates an account, dashboard AND API access go with it —
anything not already copied into our infrastructure is gone. Three layers now
guarantee nothing we depend on lives only at the provider:

- **Webhook payload archive** — every signature-verified delivery's raw body is
  stored in `webhook_event` BEFORE dispatch (both rails). This is the complete,
  replayable history of every money event a provider ever sent us. Raw bodies
  (customer PII) are scrubbed after `CHAR_WEBHOOK_ARCHIVE_RETENTION_DAYS`
  (default 180 — covers the chargeback window); the structured row is forever.
- **Daily provider snapshots** — `provider_snapshot` mirrors each configured
  rail's own records (Stripe charges/checkout sessions/refunds/disputes/
  payouts; NOWPayments payments) via a windowed re-pull
  (`CHAR_SNAPSHOT_INTERVAL_MS`, window `CHAR_SNAPSHOT_WINDOW_DAYS` — raise once
  to backfill deeper). Deliberately NO customer objects (`payment_customer`
  already maps user ↔ customer id; customer records are pure PII).
- **Drift reconcile** — the same sweep diffs snapshots against `payment_topup`
  and alerts (`provider-drift`) on settled-uncredited / amount-mismatch /
  unknown-at-provider, so divergence surfaces while we still have API access.
  Admin view: `GET /api/admin/billing/providers`.

What deliberately stays unexportable: **card tokens** (a hostile termination
forfeits the vault migration). The prepaid wallet makes that survivable — the
user re-enters a card on the replacement rail at next top-up; no revenue
depends on stored payment methods.

Related decision: **promotions use NO Stripe Coupons** — codes and top-up
bonuses live entirely in our ledger (`src/lib/billing/promo/`, billing doc §9
"promo ledger contract"), so campaigns keep working mid-migration and apply
identically on the crypto rail.

Operational habit that still matters: keep the Stripe payout schedule at its
fastest — the 90–180 day termination hold applies to whatever balance is
sitting at the provider.

---

## Explicitly NOT doing

- **Preemptive migration to an adult processor** — revisit at real revenue or
  the first Stripe question (their 10–15% + reserves vs. current ~0 revenue).
- **Adding PayPal** (decided 2026-08-05) — same adult-prohibition class as
  Stripe but with harsher enforcement history and a 180-day balance freeze on
  termination. It doubles exposure to the same review event without hedging
  anything; the real hedges are the crypto rail (item 4) and the drafted
  adult-processor application (item 5). Revisit only for a future
  SFW-by-construction product line.
- **Card→crypto on-ramps** in checkout — transaction-laundering shape.
- **sticky.io / multi-MID orchestration** — stage-two, after one high-risk MID
  exists and revenue justifies redundancy.
- **Removing the RTA/adult self-label to look cleaner** — misrepresentation
  direction; see item 6.
- **Any Stripe-motivated cosmetic hiding of the public surface** — forfeited
  by the RTA posture; surface work is justified by product/complaint logic
  only (items 7, 8).
