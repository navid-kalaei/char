# Signup credit — agent prompts (flat $1 welcome credit)

*Written 2026-10-14. Companion to
[signup-credit-and-onboarding-funnel.md](signup-credit-and-onboarding-funnel.md).
Decision taken: ship the FLAT $1 grant; the milestone checklist stays open.*

Three prompts, run in order. Prompt 1 fixes the admin profit numbers first, because
`/admin/billing` currently counts promo-funded spend as revenue and margin — harmless
at $0.10 studio grants, a lie at $1 per signup. Prompt 2 ships the grant. Prompt 3
pings Discord when the grant's budget runs out (added 2026-10-14, after Prompt 2
shipped: today the grant stops silently at the cap).

## How to run

- **Model:** Opus 5.5 (`/model opus`). Money, auth hooks, a migration and the admin
  dashboard are involved; don't use a smaller model.
- **Slash command:** `/feature` (the project's definition-of-done skill), with the
  prompt as its argument. Start in plan mode (Shift+Tab until "plan mode") so the
  agent proposes before editing; approve, then let it build.
- **Order:** Prompt 1 in a fresh session → review → `commit` → Prompt 2 in a fresh
  session → review → `commit` → Prompt 3 in a fresh session → review → `commit`.
  After each: `/code-review high`.
- **Preconditions:** Colima + Postgres up, `.env.local` with `SENTRY_DSN`; don't run
  `test:billing` in parallel with another booted suite.

---

## Prompt 1 — make the admin profit numbers honest about promo-funded spend

```
Goal: /admin/billing's platform overview must stop reporting promo-funded spend as
revenue and margin. We are about to add a $1-per-signup welcome credit (next slice),
which will multiply giveaway spend; the dashboard has to be honest BEFORE that lands.

Facts (verified in the codebase, start here, don't re-derive):
- Page: src/app/(app)/admin/billing/platform-overview.tsx. Data:
  src/lib/billing/wallet-analytics.ts. The ONE SQL definition of revenue/cost/margin:
  src/lib/billing/margin-sql.ts (revenueMicroSql / costMicroSql / marginMicroSql over
  the "priced debit" subset). wallet-analytics splices those fragments at four sites:
  per-user leaderboard, platform totals, daily series, breakdowns.
- "Spent (revenue)" = all debits. "Margin" = revenue − provider cost. Neither excludes
  a debit that was funded by promo credit. Promo granted / reversed / outstanding are
  separate cards; the "Promo granted" hint says "codes + top-up bonuses", which is
  already stale (studio_first_free exists).
- Promo credit is spent FIRST, FIFO: wallet.ts consumePromoRemaining (≈L205) runs in
  the same locked tx as every non-promo debit and RETURNS the µUSD taken from grants,
  but applyLedger (≈L280) discards that return value. The comment at ≈L203 refers to
  "the stamp in applyLedger, plan R1"; verify whether any per-row record of promo
  funding exists today. Read scripts/billing-promo-tests.ts STAMP_USER cases (≈L288-312)
  for the insert-first ordering trap: the insert runs first and promo is consumed only
  when the insert applied, so a replayed (source, refId) debit never re-consumes.

Required outcome:
1. Every debit row records how much of it was promo-funded: meta.promoFundedMicro
   (name the key ONCE in margin-sql.ts like BASE_COST_KEY, never retype it), written in
   the same transaction as the debit, from consumePromoRemaining's return value,
   without breaking the insert-first idempotency. If a record already exists, reuse it.
2. margin-sql.ts gains ONE definition of promo-funded revenue over the priced-debit
   subset, and margin becomes (revenue − promoFunded) − provider cost: giveaway spend
   has real provider cost and zero cash, so it must show as negative margin, not
   positive. All four wallet-analytics sites derive from the same fragments; no site
   gets a hand-copied expression.
3. The overview shows it: "Spent (revenue)" keeps the gross number with a line
   "of which promo-funded $X"; "Margin" is on cash revenue, hint updated; "Promo
   granted" hint lists every kind (codes, top-up bonuses, free grants). Note the cutoff
   date in the hint: rows older than this change carry no stamp and read as cash
   (historic overstatement, acceptable, say so in the hint).
4. The per-user leaderboard and the daily series use the same cash margin.

Do NOT touch: the per-model price calculator on /admin/models, cost-plus.ts,
realized-margin-watch, platform-cogs-watch (they reason about charge vs cost per
row; promo funding doesn't change either). Don't change the promo engine's FIFO.

Tests (must add, must run, report real output):
- Extend scripts/billing-promo-tests.ts (npm run test:billing:promo): after a
  promo-funded debit, the ledger row's meta.promoFundedMicro equals min(grant
  remaining, debit); a partly-cash debit stamps only the promo part; a replayed debit
  stamps nothing new; a promo-source row (expiry/clawback) carries no stamp.
- A DB-backed check in the billing suite (extend scripts/billing-realized-margin-tests.ts
  or billing-spend-tests.ts, whichever already reads wallet-analytics): user with a
  $0.30 grant, debit $0.30 with baseCostMicro $0.10 → gross spent $0.30, promo-funded
  $0.30, cash revenue $0, margin −$0.10; a second user paying cash $0.30 with the same
  cost → margin +$0.20; platform totals sum both.
- src/lib/billing/margin-sql.test.ts: the new fragments filter on the SAME
  priced-debit predicate (drift guard against subtracting over mismatched subsets).
- npm run typecheck, npm run lint, npm run test:guards, npm run test:billing. Any new
  query is EXPLAINed per CLAUDE.md rule 14 (meta->>'promoFundedMicro' aggregate over
  wallet_ledger at 200k rows; it is an aggregate over the existing filtered set, say
  what the plan shows).
- /browse pass on /admin/billing as the dev admin (2FA-enrolled; see the dev
  browser-pass notes in docs/) showing the three figures after seeding one
  promo-funded and one cash debit; include an error path (window with no rows renders
  "couldn't load" vs "$0" correctly, rule 7).

Docs: docs/architecture/billing-reserve-and-reasoning.md ("The promo ledger contract"
section) and docs/architecture/promotions.md: document the stamp key and that margin is
cash margin. Add the ledger meta key to wherever ledger meta keys are listed.

Report: what is tested vs not, the real test output, and any historic rows caveat.
Do not claim the dashboard is "correct" — say what it now measures.
```

---

## Prompt 2 — flat $1 welcome credit on signup

```
Goal: every new, email-verified, onboarded account gets a one-time $1.00 wallet credit
that expires 14 days after grant. Flat grant only; the milestone checklist in
docs/roadmap/monetization/signup-credit-and-onboarding-funnel.md stays OPEN and is out
of scope. Decisions below are made; don't re-ask them, do ask about anything else that
is genuinely ambiguous before building.

Decisions:
- Amount $1.00 (1_000_000 µUSD), expiresDays 14, both admin-editable campaign config.
  Seeded campaign budget $200 (hard loss ceiling; at the cap the grant silently stops
  and an admin raises it on /admin/promo). Amount is capped at MAX_CUSTOM_CODE_GRANT_MICRO
  ($5) in the zod schema: this is handed to anyone with a mailbox, treat it like a
  guessable code.
- Once per PERSON, not per account: key the redemption on promoDedupeKeys(userId)
  (src/lib/billing/promo/promo-identity.ts, verified-email HMAC, audit F7). An
  unverified address falls back to userId there, which would let delete-and-re-signup
  farm it, so the grant REFUSES unverified users outright.
- Grant condition: emailVerified AND onboarding complete (birthdate stored, not a
  minor: reuse the existing predicates in src/lib/auth/current-user.ts, don't re-type
  them). Minors never receive credit. Because verification and onboarding can happen
  in either order (REQUIRE_EMAIL_VERIFICATION=0 in dev, Discord users arrive
  pre-verified), ONE idempotent function ensureSignupGrant(userId) is called from the
  two moments either condition becomes true: the server-side onboarding-completion
  step (find it: where birthdate + handle are persisted) and Better Auth's
  emailVerification.afterEmailVerification in src/lib/auth/auth.ts. Each call is a
  no-op unless both conditions hold. Never throws; never blocks signup/onboarding;
  failures go through src/lib/report-error.ts.
- No new env vars. No new promo framework.

Build shape (mirror src/lib/billing/promo/studio-free-grant.ts, which is the existing
system-triggered claim-once grant; read it and its .test.ts first):
- promo-config.ts: new kind "signup_grant" in PROMO_CAMPAIGN_KINDS, config schema
  { amountMicro (≤ MAX_CUSTOM_CODE_GRANT_MICRO), expiresDays (required, ≤ 365) },
  strict; parseCampaignConfig gets its case (switch is exhaustive, lint enforces).
- src/db/schema/billing.ts: add the kind to the enum; a Drizzle migration re-creating
  promo_campaign_kind_chk with the new value exactly like migrations/0047 did, plus its
  down file and checksums (npm run test:migration-checksums; docs/operations/db-migrations.md).
- src/lib/billing/promo/signup-grant.ts: singleton campaign "signup-grant" seeded
  absent-only (ON CONFLICT DO NOTHING) with amount/expiry/budget above, status active,
  created_by 'system'; the grant is the guarded UPDATE (active + under budget) +
  INSERT ON CONFLICT on (campaign_id, dedupe_key) + credit() with source PROMO_SOURCE,
  refId = redemption id, meta { campaignId, kind: "signup_grant" }, expires_at from
  the campaign's CURRENT config (an admin edit changes the next grant, never a past
  one). Return { granted: boolean }.
- Labels and unions, ONE declaration each: ledger-labels.ts PROMO_META_KIND_LABEL
  ("Welcome credit"), admin promo-ui.tsx CAMPAIGN_KIND_LABEL, and the user-facing
  grant kind union that is currently hand-typed in BOTH promo.ts (UserPromoGrant) and
  src/app/api/promo/grants/route.ts: derive one from the other (rule 11) rather than
  adding the literal in a third place.
- /admin/promo: campaign-detail.tsx must let an admin EDIT signup_grant config
  (today `editable` is false only for studio_first_free; keep that, make signup_grant
  editable); create-campaign-form.tsx and promo-admin.ts createCampaign must EXCLUDE
  system-owned singleton kinds (signup_grant AND studio_first_free, check whether
  studio is excluded today and fix if not) client- and server-side. Pause/end on the
  campaign is the kill switch; verify it works.
- Visibility, one line, no new component: after a successful grant at onboarding
  completion, the destination shows one dismissable line ("You have $1.00 to explore,
  it expires in 14 days", amount/expiry from the grant, not hardcoded) using whatever
  notice/toast primitive already exists. If no such primitive exists, skip this and
  say so in the report; do not build one. The billing page already lists active promo
  grants via activePromoGrants; confirm the new kind renders there with its label.
- Account deletion: src/lib/billing/refund-on-delete.ts reads promo via
  activePromoGrants and promo never raises the refund cap; confirm an unspent welcome
  credit does not become refundable money and add a check.
- Do not grant to scripts/seed-visual-fixtures.ts accounts (the seed bypasses
  onboarding); visual baselines are x86 and can't be regenerated on this Mac, so
  report rather than touch them if a page changed.

Tests (must add, must run, paste real output):
- Extend scripts/billing-promo-tests.ts (npm run test:billing:promo), following the
  existing studio-grant block (≈L620-700, person() helper with real verified "user"
  rows): verified+onboarded person → granted once, balance 1_000_000, expires_at ≈ now
  + 14 d; second call → no second row, balance unchanged; concurrent 5× calls → exactly
  one row; unverified user → refused, balance 0; verified but not onboarded → refused;
  stored minor → refused; delete the account, sign up again under an alias of the same
  mailbox → refused, balance 0; a different person → granted; campaign paused →
  refused; budget exhausted → refused; a chat-style debit consumes the grant FIFO and
  (from the previous slice) stamps meta.promoFundedMicro; the existing expiry sweep
  claws back the remainder once expires_at passes; editing amountMicro on the campaign
  changes the next person's grant only.
- src/lib/billing/promo/signup-grant.test.ts (vitest): config schema rejects
  amount > $5, missing expiresDays, unknown keys; the campaign seed uses the config
  schema's own constants (drift guard against a bare literal).
- npm run typecheck, npm run lint, npm run test:guards, npm run test:migration-checksums,
  npm run test:2fa (auth.ts was touched), npm run test:billing, npm run test:db-residue.
- /browse pass in dev: sign up a fresh user, verify via the link in the dev mail sink
  (CHAR_FAKE_EMAIL_LOG), complete onboarding, see the one-line notice and the $1.00
  balance and the "Welcome credit" row on the billing page; then an error path: pause
  the campaign on /admin/promo, sign up another user, confirm no credit and no error
  shown to the user. Also: /admin/billing shows the grant under Promo granted and the
  user's spend as promo-funded, not cash margin.

Docs to update: docs/architecture/promotions.md (kinds list and §9 "signup credit
deferred" → shipped, flat only), docs/operations/promotions-runbook.md (pause, raise
amount, raise budget), docs/roadmap/monetization/signup-credit-and-onboarding-funnel.md
header (flat $1 shipped <date>; milestone flow still open),
docs/operations/billing-audit-2026-10-11.md line "Signup bonus: none exists",
docs/roadmap/engineering/open-items-audit-2026-10-07.md M19, and CLAUDE.md only if an
invariant changed (it shouldn't). Remember docs/operations/deployment.md §0 if the
migration needs anything beyond the boot-time apply (it shouldn't).

Report: what is tested vs not, real suite output, the migration number, and the exact
admin steps to pause the grant or change the amount. Never claim "perfect".
```

---

## Prompt 3 — Discord alert when the welcome-credit budget runs out

Self-contained: run it in a fresh session after Prompt 2 is committed. It does not
depend on this file's other prompts beyond the shipped `signup_grant` campaign.

```
Goal: when the welcome credit's campaign budget is exhausted (the $200 bar on
/admin/promo/signup-grant), post ONE message to the billing Discord channel so I
know to raise the budget or let it stop. Today the grant stops silently: users see
nothing (correct) and neither do I (wrong). Decisions below are made; don't re-ask
them, do ask about anything else that is genuinely ambiguous before building.

Context (verify each against the code before relying on it):
- The grant: src/lib/billing/promo/signup-grant.ts, ensureSignupGrant(userId).
  Inside its transaction it locks the singleton row (`SELECT config ... FOR UPDATE`
  on promo_campaign id 'signup-grant'), then a guarded UPDATE folds status + window
  + budget (`granted_micro + amount <= budget_micro`); 0 rows → `throw new GrantSkip()`
  → returns { granted: false }. It never throws to callers. Architecture:
  docs/architecture/promotions.md §5.6; ops: docs/operations/promotions-runbook.md
  "The welcome credit".
- The Discord seam: src/lib/report-error.ts. postDiscordBilling(content) is the ONE
  Discord seam (fire-and-forget, never throws, no-ops without
  DISCORD_BILLING_WEBHOOK_URL, logs + reports a failed POST). alertPaymentAnomaly is
  for money ANOMALIES (🚨 headline, Sentry error level) — this is not one; it is an
  expected operational event. Its in-memory throttle (10 min, per process) is NOT an
  exactly-once guarantee. discordAnomalyMessage shows the house message style:
  env tag first (`[${process.env.CHAR_ENV || "dev"}]`, dev and prod share a server),
  one facts line, then an absolute admin link via resolveAppUrl().
- DISCORD_BILLING_WEBHOOK_URL already exists and is validated by
  scripts/check-env.mjs. No new env var.

Decisions:
- Trigger = the moment a grant is REFUSED BECAUSE OF THE BUDGET (granted + amount >
  budget), not "granted_micro >= budget_micro": at $199.50 granted with a $1 amount
  the campaign is already unable to grant. A refusal for pause/end/window is NOT a
  budget event and must never alert. To tell them apart, read status, window,
  budget_micro and granted_micro in the same `FOR UPDATE` select the grant already
  does (one query, the row is locked), not a second guess after the fact.
- Exactly once per budget value, across replicas and restarts: the marker is a
  promo_audit row (actor 'system', action 'budget_exhausted', detail
  { budgetMicro, grantedMicro, amountMicro }) inserted with
  `... WHERE NOT EXISTS (SELECT 1 FROM promo_audit WHERE campaign_id = $id AND
  action = 'budget_exhausted' AND (detail->>'budgetMicro')::bigint = $budget)`
  while holding the campaign row lock, so concurrent refusals serialize and only the
  first inserts. Raising the budget re-arms the alert automatically (new value); it
  also shows up in the campaign page's audit trail for free. No migration, no new
  column. Accepted edge: an admin who lowers the budget back to a value that already
  alerted gets no second alert.
- THE TRAP: the grant transaction currently throws GrantSkip on refusal, which ROLLS
  BACK anything written in it, the audit marker included. Restructure so the budget
  branch commits its marker (return a discriminated result from the transaction
  instead of throwing for the expected refusals, or write the marker in its own
  short transaction that re-takes the row lock). Prove it with the test below, not
  by reading the code.
- Post AFTER the transaction commits, only when THIS call inserted the marker
  (rowCount 1). Never inside the transaction, never awaited by the grant path,
  never throws: ensureSignupGrant's contract ("never throws, never blocks
  verification or onboarding") is unchanged.
- Message (postDiscordBilling, not alertPaymentAnomaly):
  `💸 **[<env>] Welcome credit budget used up**` then one facts line
  `$<granted> of $<budget> granted · <N> people · grant $<amount>` then the absolute
  link to the campaign page. µUSD rendered as dollars with 2 decimals; N = count of
  promo_redemption rows for the campaign. No user ids, emails or names: this is an
  aggregate event. Add an `adminPromoCampaignUrl(id)` page builder to
  src/lib/app-urls.ts (none exists today; hand-built admin paths fail
  `npm run test:community-urls`) and use it here.
- Scope: the signup_grant campaign only. Write the claim-marker + message as a small
  helper in src/lib/billing/promo/ so codes/top-up bonuses could call it later, but
  do NOT wire them in this slice. No 80/90% early-warning alert (not asked; the
  budget bar on /admin/promo already shows the fill).
- Runbook: docs/operations/promotions-runbook.md "The welcome credit" gets what the
  message means and the two responses (raise the budget, or leave it and the grant
  stays off). promotions.md §5.6 gets one paragraph. No deployment.md change (no
  new env, no new step); confirm that rather than assume it.

Tests (must add, must run, paste real output):
- Extend the welcome-credit block in scripts/billing-promo-tests.ts
  (npm run test:billing:promo). It snapshots and restores the dev 'signup-grant'
  row; keep that, and delete the promo_audit rows it creates. Capture Discord by
  setting DISCORD_BILLING_WEBHOOK_URL to a dummy https URL and replacing
  globalThis.fetch with a recorder for the block (restore it in finally). Cases:
  budget exhausted → refused AND exactly one POST whose body names the env, the
  dollar figures and the campaign link, and exactly one 'budget_exhausted' audit row;
  5 concurrent refused calls → still one POST, one row; call resetAlertThrottle()
  then refuse again → still no new POST (proves the DB marker, not the in-memory
  throttle, is the guard); raise the budget via updateCampaign → grants resume and
  no POST; exhaust the new budget → a second POST naming the new budget; campaign
  PAUSED (budget fine) → refused, zero POSTs; fetch recorder that rejects / returns
  500 → ensureSignupGrant still returns { granted: false } without throwing; webhook
  env unset → no POST, no throw, marker still written (so a later webhook config
  doesn't fire a stale alert).
- Vitest for the message builder (pure): dollars not µUSD, env tag first, link from
  the builder, and no userId/email field even when one is passed in.
- npm run typecheck, npm run lint, npm run test:guards, npm run test:billing,
  npm run test:db-residue.
- Live check in dev, if .env.local has DISCORD_BILLING_WEBHOOK_URL: on your own
  `next dev` port (never the running :3000 one), set the dev signup-grant budget to
  its granted_micro (or seed a $1 budget), onboard one fresh verified user (the
  verify-link minting trick is in the dev-browser-pass memory), and confirm the
  message arrives in the channel once; a second fresh user produces no second
  message. Restore the campaign row and delete the test users afterwards
  (wipeTestFootprint). If there is no webhook in .env.local, say so; do not post to
  a production channel.

Report: what is tested vs not, real suite output, a screenshot or quote of the
message as delivered (or why it wasn't live-tested), and the exact admin step to
re-arm it (raise the budget). Never claim "perfect".
```

---

## Prompt 1 — status and leftovers (2026-10-14)

Built on branch `feat/promo-funded-cash-margin` (`1315272f2`..`5ffc79789`) and
merged to `main` 2026-10-14 (not pushed). What it now measures: `/admin/billing`
margin = cash charge (debit − `meta.promoFundedMicro`) − recorded provider cost,
over priced debits.

Leftovers, most urgent first:

- **Bisect hazard, merged as-is.** Commit `1315272f2` alone fails typecheck and
  `margin-sql.test.ts` (it carries the new `marginMicroSql` and the whole promo test
  file, whose analytics section needs `getPlatformStats().promoFundedMicro` from
  `d3c504e92`). The merge result is green; skip `1315272f2` if you ever bisect.
- **Unpriced debits hide their promo share — matters for Prompt 2.** "Of which
  promo-funded" and cash margin only count debits carrying `baseCostMicro`. Image
  debits on a model with no `costMicroPerImage` are written with `cogs: "none"`
  (`images/deliver.ts`), so a welcome credit spent on such a model is invisible to both
  (57 such debits in the dev DB). Either declare a cost on every enabled image model
  before the $1 grant ships, or give "of which promo-funded" its own all-debits
  fragment.
- **Historic rows read as cash.** Debits before 2026-10-14 carry no stamp, so margin
  over windows reaching back past the deploy is overstated by the promo they spent.
  Prod never ran the 2026-08-16 stamp, so prod has no stamped rows at all before this
  deploys. Shrinks to nothing once 90 days pass.
- **Realized-margin sweep still reads blended** (deliberate, per the prompt). The
  `billing-audit-2026-10-11.md` checklist item is ticked with that caveat. If a cash
  view of the sweep is wanted later, it's a new decision.
- **Test gaps:**
  - The platform-total checks in `test:billing:promo` assert exact before/after
    differences, so a dev server writing debits mid-run makes them fail. Rerun on
    an idle DB before reading it as a regression.
  - The per-model / per-character breakdown's cash margin has no DB assertion. Only
    the `margin-sql.test.ts` drift guard and the browse pass cover it.
  - The "empty window" browse check used a canned empty response, so it tested
    rendering only. The forced-500 "Couldn’t load stats." path was real.
- **Pre-existing, will grow:** the windowed platform totals seq-scan `wallet_ledger`
  (no `created_at` index; EXPLAIN at 200k rows: Seq Scan, 3,742 buffers, ~310 ms
  locally). The new promo-funded sum didn't change the plan. Revisit when the ledger
  is large.
- **Prompt 2 pointers moved:** the studio-grant block in `scripts/billing-promo-tests.ts`
  is now ≈L690-770 (was ≈L620-700). The cash-margin analytics checks live in that
  same file, not in the realized-margin/spend suites (neither reads wallet-analytics).
  The "stamps meta.promoFundedMicro" expectation in Prompt 2's test list is now real.

---

## Prompt 2 — status and leftovers (2026-10-14)

Built 2026-10-14 directly on `main`, **uncommitted** at the time of writing. What
shipped: `ensureSignupGrant` (`src/lib/billing/promo/signup-grant.ts`), the
`signup_grant` kind (migration `0102_signup_grant_kind` + down + checksums), the
`signup-grant` singleton ($1.00 / 14 days / $200 budget, seeded on the first
eligible person), triggers in `afterEmailVerification` + `/api/onboarding` +
`/api/community/handle`, the admin editor (max $5, expiry required), system kinds
refused on create (client, route zod and `createCampaign`). Docs:
`promotions.md` §5.6, runbook "The welcome credit". `test:billing:promo` 177/0.

Leftovers, most urgent first:

- **Commit it.** Everything is in the working tree on `main`; branch first, then
  `commit` (git-committer).
- **Check that prod can actually spend the credit.** `billing-audit-2026-10-11.md`
  found prod running without a managed model key. If that still holds, a new user
  gets $1.00 they cannot spend on chat. Confirm before relying on the grant for
  activation.
- **The grant stops silently at the $200 budget.** Users see nothing (correct);
  neither do you. Prompt 3 is the fix.
- **No in-product notice.** The prompt's "one dismissable line" was skipped: no
  app-wide toast/notice primitive exists (only the chat room's `NoticeStrip`).
  Users see the credit on the billing page ("Includes $1.00 promo credit ·
  expires …", a "Welcome credit" activity row) and the sidebar wallet badge.
  Building a notice is a new component — your call.
- **Existing users get nothing; paused-window signups never catch up.** The grant
  fires only at verification or onboarding completion after the deploy. Accounts
  already onboarded never qualify, and anyone who completes signup while the
  campaign is paused does not get it once it is re-activated. Intended ("new
  accounts"); a backfill would be a separate one-off.
- **Latent: the change-email hole in the OTHER once-per-person grants.** Better Auth
  runs `afterEmailVerification` on a change-email verification too, with a NEW
  address = a new promo dedupe key. The welcome credit also blocks by `user_id`, so
  it is safe. The studio free image, promo codes and the first-top-up bonus key only
  on the email HMAC (+ the pre-F7 userId), so changing your address would re-earn
  each. Not live today: change-email is not enabled in `auth.ts`. It becomes live the
  day someone turns it on. Fix = the same `OR user_id = $userId` prior check in
  `studio-free-grant.ts` and `promo.ts` (redeem + first-top-up bonus), with tests.
- **Unpriced debits hide the welcome credit's spend** (Prompt 1 leftover, now real
  money): an image debit on a model with no `costMicroPerImage` is written with
  `cogs: "none"`, so welcome credit spent on it is invisible to "of which
  promo-funded" and cash margin on `/admin/billing`.
- **Accepted risk:** a genuinely new mailbox per account still earns $1.00 each time.
  The $200 budget is the loss ceiling; the real cost is the provider cost of what
  gets spent, and the unspent rest is clawed back at expiry.
- **Small fix shipped alongside:** the backstop sweep's recovered-credit label read
  `code_id ? "promo_code" : "topup_bonus"`, so a recovered studio or welcome grant was
  labelled a top-up bonus on the ledger. It now uses the campaign's real kind.
- **Test gaps:**
  - The verify link in the browse pass was minted with Better Auth's own
    `createEmailVerificationToken` (the dev mail sink records only to/subject), then
    sent to the real `/api/auth/verify-email`, so the hook ran for real; the email
    body's link itself was not clicked.
  - The promo-funded spend on `/admin/billing` was produced by a direct `debit()`
    with `meta.kind: "chat"`, not a real paid chat turn.
  - No Discord-signup browser pass (the verified-first path is covered at function
    level in the suite).
  - `test:visual` not run (baselines are x86). Only the admin campaign editor for
    `signup_grant` changed visually; the visual fixtures never trigger the grant
    (`seed-visual-fixtures.ts` writes rows directly, no route or hook).
  - The suite borrows the dev DB's `signup-grant` row and restores it in `finally`;
    a run killed mid-block (SIGKILL) can leave it paused or with a test config.

---

## Notes

- Prompt 1 is the "be careful about the profit calculator" part: the per-model price
  calculator on `/admin/models` is unaffected; what drifts is `/admin/billing`'s
  revenue/margin cards, because promo credit spends through the same ledger as cash.
- If the agent asks "flat or milestone", the answer is flat; if it asks about
  `REQUIRE_EMAIL_VERIFICATION` in prod, it is `1` in `.env.production.example`.
- Grant budget $200 = the first 200 verified signups; raise it on `/admin/promo` when
  you see conversion, no deploy needed.
