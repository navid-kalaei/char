# Operator backlog — manual tasks outside the repo

One flat list of everything the **owner** must do by hand — dashboard clicks,
registrations, account config, habits. Nothing here is done by deploying code.
Each line links to the doc that owns the detail (single-source: the detail
lives THERE, this is only the index). Tick items here as you do them, and add
new owner-actions here as they come up.

## Stripe / payments — detail: [`stripe-survival-plan.md`](stripe-survival-plan.md)

> **The complete webhook-event list lives in
> [`stripe-webhooks.md`](stripe-webhooks.md)** (all 9 events, per-env
> endpoints, the copy-paste list, verify steps). The three webhook items below
> are the per-batch history; when in doubt, reconcile the Dashboard against
> that doc.

- [ ] **Subscribe the webhook to the slice-2 PaymentIntent events**
      (`payment_intent.succeeded`, `payment_intent.payment_failed` — handlers
      shipped 2026-08-11, dead code until clicked): without the first, every
      IN-SHEET top-up (Payment Element / saved card) is paid but never
      credited, and queued studio turns never fire. Same endpoint, same
      signing secret; staging too. While there, add
      `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` to both encrypted env files
      (build-time — takes a rebuild; `check:env` verifies the mode pairing).
- [ ] **Subscribe the live webhook to `radar.early_fraud_warning.created`** —
      Dashboard → Developers → Webhooks → the existing
      `https://char.chat/api/billing/webhook/stripe` endpoint → add the event
      (do NOT create a second endpoint; the signing secret must stay the same).
      The auto-refund handler shipped 2026-08-05 and is dead code until this is
      clicked. Also add it to any staging/test-mode endpoint. See
      [`deployment.md`](deployment.md) payments-hardening.
- [ ] **Subscribe the same webhook to the async-payment session events** (audit
      F1, handlers shipped 2026-08-05, dead code until clicked):
      `checkout.session.async_payment_succeeded` (credits a delayed-method
      top-up — without it a bank-debit payer is never credited),
      `checkout.session.async_payment_failed` (alert + topup marked failed),
      `checkout.session.expired` (closes stale topup rows). Same endpoint, same
      signing secret; add to staging too.
- [ ] **Statement descriptor + business description** (survival plan §1, 10 min) —
      recognizable + googleable descriptor; description favorable but never false.
- [ ] **Adopt the refund-on-request iron rule** (survival plan §2) — any refund
      ask → instant Dashboard refund, no questions.
- [ ] **Record the RTA posture decision** in the survival plan (§6) — recommended:
      keep the label; then never justify surface cosmetics with Stripe reasoning.
- [x] **Pick the crypto-rail provider** (survival plan §4) — picked NowPayments;
      rail built 2026-08-09 (billing doc §9). Remaining operator halves —
      prod/staging keys + dashboard IPN URL + live-fire — are in
      `billing-open-gaps.md`'s NOWPayments operator list.
- [ ] **Switch the NOWPayments main/payout coin to USDC** (on a cheap non-TRON
      network) — USDT is delisted from CSA-registered Canadian exchanges, so
      cashing out means an extra swap, and the live-fire run showed TRC-20
      payout fees eating ~$5 of a $15 payment. **Blocked until the first real
      USDC payment lands** (proves the USDC pipeline end to end); until then
      leave the current config alone.
- [ ] **Payout custody: stop using consumer hot wallets for revenue.** Decision
      (2026-08-10): point the NOWPayments payout address directly at the
      Canadian exchange's USDC (Solana) deposit address (Kraken/Coinbase
      Canada) — funds land where they're sold for CAD anyway; no wallet app, no
      gas, no derivation-path surprises, and the exchange CSV doubles as the
      tax ledger. Verify the deposit address is static, match the network
      exactly, and run one small test payout first. Add a hardware wallet
      (Ledger + Phantom/Solflare) only if balances start accumulating between
      cash-outs. The seed phrase currently imported into both Trust Wallet and
      Exodus is RETIRED for business use — same seed in multiple apps also
      derives DIFFERENT Solana addresses per app (derivation paths), which
      already caused a "missing" transfer confusion.
- [ ] **Draft the adult-processor application** (survival plan §5) — one
      afternoon of writing, banks weeks of underwriting lead time.
- [ ] **Swap the server's `sk_` secret key for a restricted key (`rk_`)** —
      Dashboard → API keys → create restricted key with only: Checkout Sessions
      (write), Customers (write), Charges (read), Refunds (write). Least
      privilege caps the blast radius of a leaked key. Do it for live mode at
      minimum.
- [ ] **IP-allowlist the live API key** to prod's egress IP (Dashboard, on the
      key) once the server IP is stable.

## Legal — detail: [`legal-risk-and-content-compliance.md`](legal-risk-and-content-compliance.md) §6

- [ ] **Register a DMCA agent** with the US Copyright Office (~$6, online).
- [ ] **Lawyer-reviewed ToS/AUP + privacy policy** — one consult with a
      Canadian tech lawyer (governing law, arbitration, user-content
      responsibility).
- [ ] **Write the real-person-likeness policy** for image gen (the screen
      already enforces a likeness axis; the written policy is the missing half).

## CSAM upload screen (L19) — detail: [`deployment.md`](deployment.md) §8 (`CHAR_CSAM_SCREEN`) · [`moderation-runbook.md`](moderation-runbook.md) §3, §7

The engineering half shipped 2026-10-08 and is tested against the FAKE
provider only. It is **not live-fired**: no PhotoDNA credential exists yet.
Production's encrypted env already says `CHAR_CSAM_SCREEN=on` +
`CHAR_CSAM_PROVIDER=photodna` with a blank key, so `check:env` and the PhotoDNA
preflight **block every prod deploy until the key is set**. Staging runs the
screen `off` (a warning) because the fake provider is refused there.

- [ ] **Apply for Microsoft PhotoDNA Cloud Service** —
      <https://www.microsoft.com/en-us/photodna/cloudservice> (free for
      qualified services; a third-party vetting step issues the key). From the
      API portal (<https://developer.microsoftmoderator.com/apis>) copy
      subscription Key 1, and confirm the Match endpoint the portal documents
      is `https://api.microsoftmoderator.com/photodna/v1.0/Match` (if not, set
      `PHOTODNA_MATCH_URL` to it).
- [ ] **Set the key in production**: `npm run env:edit -- .env.production.enc`
      → `PHOTODNA_SUBSCRIPTION_KEY=<key>` (`CHAR_CSAM_SCREEN=on` and
      `CHAR_CSAM_PROVIDER=photodna` are already there). Prove it:
      `npm run check:env -- <decrypted file>` shows `✓ PHOTODNA_SUBSCRIPTION_KEY
      set`, and `npm run check:photodna -- .env.production.enc` must print
      `✓ key authenticates; Match endpoint accepts the adapter's request
      (Status 3000, IsMatch=false …)`. A 401/403 or a non-3000 Status means the
      key or the adapter's request shape is wrong — fix before deploying.
- [ ] **Arm staging too**: `npm run env:edit -- .env.staging.enc` →
      `CHAR_CSAM_SCREEN=on`, `CHAR_CSAM_PROVIDER=photodna`,
      `PHOTODNA_SUBSCRIPTION_KEY=<key>`; then
      `npm run check:photodna -- .env.staging.enc`.
- [ ] **Post-deploy live check** (the one leg no preflight reaches): upload an
      ordinary persona avatar on the deployed host and confirm it saves; then
      confirm in GlitchTip there is no `csam-screen.misconfig` event.
- [ ] **Enable the Cloudflare CSAM Scanning Tool** on the zone (deployment.md
      §8·4) — the edge backstop on cached public bytes, independent of the
      in-app screen.
- [ ] **Register as an ESP with NCMEC** so a CyberTipline report can be filed
      the day a match lands (moderation-runbook.md §3, §7·1).
- [ ] **Know where the evidence key lives.** `CHAR_QUARANTINE_KEY` was generated
      for staging and production on 2026-10-08 and is stored ONLY in the
      SOPS-encrypted env files. It decrypts every quarantined CSAM match; if the
      age key that opens those files is lost, the evidence is lost. Keep the age
      key backed up off the server, and never rotate `CHAR_QUARANTINE_KEY`
      without re-sealing existing rows.
- [ ] **Read the new incident procedure once** (moderation-runbook.md §3):
      legal hold first (admin user page → Account → Legal hold), remove, ban,
      file the reports, record the number, release only after the window. A
      CSAM upload match already places the hold and emails the details; the file
      for the report comes out with `npm run quarantine:export`.
- [ ] **Make sure production can send email** — the match alert is an email to
      every admin; with no `RESEND_API_KEY` it never arrives (the Email section
      below). Until then the GlitchTip event `csam-screen.match` is the only
      alert, so add a GlitchTip alert rule on it.
- [ ] **Take the counsel questions to a lawyer** —
      [`csam-evidence-capture-and-preservation.md`](../roadmap/engineering/csam-evidence-capture-and-preservation.md)
      §7: does a hash match alone give "actual knowledge"; NCMEC, Canadian
      police / Cybertip.ca, or both; is storing the encrypted original right;
      who may access evidence; delete or keep after the window; backups of
      encrypted evidence; whether the generic "isn't available right now" /
      "can't be deleted" answers count as tipping off under the MRA; and
      whether images our generation screen blocks should be preserved too. Also
      ask whether Bill C-16's 12-month preservation period is in force yet.

**Decisions this work left with you** (each is code-ready once decided):

- [ ] **One ban path or two?** The admin users panel still bans through Better
      Auth (temporary bans, free-text reason); the moderation queue bans through
      `banUser()` (permanent, tombstones all public content). The legal plan
      wanted one path. Both now preserve a held user's sessions, so this is a
      product choice, not a safety gap. Detail: legal-resilience-plan.md, S1
      Leftovers.
- [ ] **What happens to `image_render_task` when an account is deleted?** It
      holds image prompts and is not classified in `ERASURE_COVERAGE`
      (`src/lib/auth/account-erasure.ts`), so `npm run test:account-erasure`
      fails until you pick erased / scrubbed / survives. (Pre-existing, not
      caused by the CSAM work.)
- [ ] **Build any of the evidence items you did not pick?** Preservation clock
      (CyberTipline number + `reported_at` + automatic purge after the window),
      an access log of quarantine reads, an admin view of quarantine rows, and
      an AI classifier for new / AI-generated material (needs a vendor:
      Hive, Thorn Safer). Today the hold's reference + end date and the export
      script cover the first three by hand. Detail: the evidence doc's "Build
      status" table.

**One-time housekeeping:**

- [ ] **Delete the history-rewrite backup ref** once you are happy with the
      branch: `git update-ref -d refs/original/refs/heads/visual-regression`
      (left by the 2026-10-08 trailer rewrite; it pins the old commits).

## Production env file (audit O1) — detail: [`deployment.md`](deployment.md) §8 R2 + "Off-host backups"

Paste with `! npm run env:edit -- .env.production.enc` (never into a chat).
After pasting, `CHAR_ENV=production` `check:env` must show ONE error (PhotoDNA,
tracked above) and `npm run check:r2` / `check:nowpayments` must pass.

- [ ] **R2 bucket** `char-images-prod` — PRIVATE (*Public Development URL*
      Disabled, no custom domain) + an Object Read & Write token scoped to it
      → `CHAR_R2_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY`. Never
      staging's bucket or key (`check:r2` refuses both).
- [ ] **Restic** — B2 bucket + bucket-scoped key, repo path ≠ staging's
      (e.g. `b2:char-backups:prod`); passphrase `openssl rand -hex 32` **into
      the password manager first** → `RESTIC_REPOSITORY/PASSWORD`,
      `B2_ACCOUNT_ID/KEY`.
- [ ] **`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`** — `pk_live_…` from the SAME
      account as the `sk_live` already set (build-time).
- [ ] **`CHAR_PROMPT_TEST_API_KEY`** — a DEDICATED OpenRouter key (not the
      managed one; `check:env` refuses a copy).
- [ ] **NOWPayments** — production (not sandbox) API key + IPN secret; IPN URL
      in their dashboard per `.env.production.example`.
- [ ] **PostHog** — `NEXT_PUBLIC_POSTHOG_KEY` (+ `_HOST`, `_REPLAY_SAMPLE`;
      build-time).
- [ ] **`EMAIL_FROM`** still reads `loob <noreply@char.chat>` — rename the
      display name to Char.

## Email

- [ ] **Production email is live**: Resend domain verified, `RESEND_API_KEY` +
      `EMAIL_FROM` set in the encrypted prod env (`npm run env:edit`). Without
      it: no verification emails, no top-up receipts, and — critical — no
      moderation-report alerts (`underage`/`nonconsensual` reports email every
      admin immediately; see `.env.production.example`).
- [ ] **Daily inbox habit** — one monitored address covering support + billing +
      abuse, checked daily. Backs both the 24 h moderation SLA
      ([`moderation-runbook.md`](moderation-runbook.md)) and the
      refund-on-request rule above.
- [ ] **Reply-able receipts (the reply-to-refund path)** — today every email is
      sent from `noreply@…` with no `Reply-To`, so a customer replying to a
      top-up receipt (e.g. to ask for a refund) is silently dropped. Two halves:
      (1) owner: create the receiving mailbox — Cloudflare → char.chat →
      Email Routing → `support@char.chat` → forward to the monitored inbox
      above; (2) code (in-repo task): `sendEmail` gains an env-configurable
      `replyTo` pointing at that address. Refunds stay a manual Dashboard
      action per the iron rule — never automate a refund off an inbound email
      (the sender is trivially spoofable).

## Edge / infra — detail: [`cloudflare.md`](cloudflare.md) (its own ordered owner list)

- [ ] Work the Cloudflare owner-action list: trusted-proxy hop count (task 0 —
      possible live misconfig), origin lock-down, UK/US-states geo-block kept
      current with new age-verification laws.

## Creator flow rework (2026-08-18) — one-time, after deploying the branch

- [x] Push the GLM serving-host lock to each live environment's DB catalog. *(staging pushed 2026-08-18; prod: nothing to push — no live catalog yet, the enc YAML carries it for bring-up.)*
      The committed `data/char-models.<env>.enc.yaml` now carries
      `providerPrefs: {order: [deepinfra, decart], allowFallbacks: false}` +
      cost 0.77/2.56 on the `char-concept` backend, but the YAML is
      SEED-ONLY — a deployed environment past first boot never re-reads it
      (the 2026-08-16 red-staging lesson in `deploy.sh`'s catalog comment).
      Per env: diff the DB doc against the YAML first (admin edits live only
      in the DB; a force-seed clobbers them), then
      `npm run catalog:seed -- --force` with that env's `CHAR_SECRETS_KEY`.
      Until this runs, creator builds serve off the global DeepInfra
      *preference* (fallbacks allowed) instead of the measured lock —
      functional, just slower on bad days (benchmark §11).
      **STAGING: done 2026-08-18** (deploy of `e7e2291d6`). The DB doc's only
      delta from the YAML was exactly this change (cost 0.5/3.15 → 0.77/2.56 +
      the `providerPrefs` block) — no admin edits, no breaker state, so nothing
      was clobbered. Applied by writing the YAML's plaintext half
      (`catalog`/`defaultModelId`/`extractionModelId`) over `data` while
      PRESERVING `credentials_enc`, which reaches the same end state as a
      force-seed without re-encrypting credentials under a hand-fetched key
      (deploy.sh's wrong-`CHAR_SECRETS_KEY` footgun). Verified: DB == YAML with
      zero diff, `/api/health` loads the catalog with `unresolved: []`.
      **PRODUCTION: nothing to push — verified 2026-08-18.** Prod (`char-app`,
      image `char-char` built 2026-07-02) predates the catalog→Postgres work:
      its DB has NO `char_catalog` table, `/api/health` still answers the old
      `{status,db}` shape, and its volume YAML is the 3-model catalog
      (char-prime/char-rp/char-saga) with no `char-concept` at all. The pin has
      no surface to land on until prod is deployed — and when it is, it lands
      for FREE: deploy.sh syncs the YAML into the volume and, with the doc
      absent, `seedCatalogIfAbsent` imports it at boot. The force-seed step
      becomes mandatory for prod only from its SECOND deploy onward.

## URL cutover (2026-08-21) — one-time, before/with the branch deploy

- [ ] **Point the OpenRouter PKCE return URL at `/settings/connection`.**
      openrouter.ai → your app's OAuth/PKCE settings → change the allowed
      `callback_url` from `https://char.chat/connection` to
      `https://char.chat/settings/connection` (and the staging origin's, if it
      is registered separately). The page moved in the URL cutover; the app
      builds the outbound URL from `CONNECTION_PATH` so **nothing in the repo
      or the env files needs changing** — but until the dashboard matches,
      "Connect with OpenRouter" returns to a 404 and no key is exchanged.
      Manual key paste is unaffected, so this is degraded, not broken. Detail:
      [`deployment.md`](deployment.md) provider table.
- [ ] **Re-check any bookmarked/pasted admin links you keep.** The cutover is a
      HARD cutover with no legacy redirects: `/admin` now 308s to
      `/admin/users`, but `/library`, `/import`, `/connection`, `/gallery`,
      `/chat/<id>`, `/characters/<id>/edit`, `/characters/ideas/…`,
      `/admin/char-models` and `/admin/moderation/item?kind=&id=` all **404**.
      Old Discord payment-anomaly alerts still carry `?userId=` (now `?user=`)
      — the param is simply ignored, so the page opens unscoped rather than
      erroring. Nothing to fix in the repo; just don't chase the 404s.

## Recurring (not one-offs)

- [ ] Periodic **logged-out self-crawl** of production, grepped like a
      monitoring vendor would (legal doc §2) — repeat, don't tick.
- [ ] Keep the **complaint-response habit**: fast replies, honored takedowns,
      SLA met.
