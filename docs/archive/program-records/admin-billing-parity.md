# Task: bring the admin billing surface to parity with the user billing dashboard

You are working in the Char repo (`~/typescript/loob`) — a Next.js App Router +
Drizzle/Postgres app with a prepaid µUSD wallet. Read `CLAUDE.md` first and
follow it exactly (it is the project contract: auth wrappers, zod at every
boundary, URL single-sourcing, test bar, honest reporting). Post-edit and Stop
hooks run typecheck/lint/guards automatically — a hook failure is your bug.

## What already exists (shipped 2026-08-25 — do NOT rebuild any of it)

The USER billing dashboard is complete. Everything below is already built,
tested, and is the layer you must REUSE:

- **Server reads (user-scoped, directly reusable for admin — just pass the
  target user's id):** `src/lib/billing/spend-summary.ts`
  - `getSpendSummary(userId, sinceDays)` → daily spent/added series (µUSD) +
    spend-by-category totals + day×category cells. Reads the typed
    `wallet_ledger.spend_category` column (CHECK-constrained; stamped on every
    debit at the `applyLedger` chokepoint). Never touches jsonb, never leaks
    COGS.
  - `getPaymentsHistory(userId, {limit, offset})` → non-debit ledger entries
    (each with `receiptUrl` joined from `payment_topup.receipt_url`), `total`,
    and an `attempts` strip (pending/failed/expired top-ups; NOWPayments
    statuses already normalized — `finished`/`refunded` count as settled).
  - `getSpendEvents(userId, {day, category, limit, offset})` → drill-down rows.
  - `ledgerEntryToWire(entry)` → the USD-at-the-edge wire mapping.
- **Categories:** `src/lib/billing/spend-categories.ts` — `SPEND_CATEGORIES`
  (5 values: chat / images / studio_chat / studio_images / character),
  `SPEND_CATEGORY_LABEL`, `debitCategory`. Do not add categories.
- **Wire schemas:** `src/lib/validators.ts` — `SpendSummaryResponseSchema`,
  `PaymentsResponseSchema`, `LedgerEntrySchema`. One declaration per wire
  shape (fragility rule 11): derive/extend, never re-type.
- **Labels/details:** `src/lib/billing/ledger-labels.ts` —
  `ledgerEntryLabel`, `ledgerDetailRows`. The admin page already imports both.
- **Charts:** `src/components/charts/charts.tsx` — dependency-free `LineChart`,
  `BarList`, `Breakdown`, `StatCard`, `Card`, `fmtUsd`, `fmtNum`. No chart
  libraries; keep it that way.
- **User pages (reference implementations):**
  `src/app/(app)/settings/billing/spend-overview.tsx` (chart + category bars,
  incl. the rule-13 failed-load state), `payments/payments-table.tsx`
  (paginated table + attempts strip + receipt link + expandable
  `ledgerDetailRows`), `usage/usage-history.tsx` (day×category drill-down).
- **Admin panel today:** `src/app/(app)/admin/billing/admin-billing.tsx` — a
  per-user Detail view (balance, lifetime stats, ledger list with expandable
  details, comp-credit form) fed by
  `GET /api/admin/users/[id]/billing` (`src/app/api/admin/users/[id]/billing/route.ts`,
  path builder `adminUserBillingApi` in `src/lib/api-urls.ts`).

## What to build (admin side)

Extend the ADMIN per-user billing view so an admin investigating an account
can see the same money picture the user sees:

1. **Spending section** on the selected user's detail panel: spend-by-category
   `BarList` (labels from `SPEND_CATEGORY_LABEL`) + daily spend `LineChart`,
   with a 30/90-day window toggle. Data via `getSpendSummary(targetUserId, days)`.
2. **Payments section**: recent non-debit entries with `ledgerEntryLabel`,
   expandable `ledgerDetailRows`, a "View receipt" link when `receiptUrl` is
   non-null, and the pending/failed/expired **attempts strip**. Data via
   `getPaymentsHistory(targetUserId, …)`.
3. **Receipt link in the existing admin ledger list**: the current ledger
   entries in the detail panel should render the receipt link too, where one
   exists (you may need to extend the existing admin billing route's entry
   payload with `receiptUrl` — reuse `getPaymentsHistory`'s join or its
   approach; do NOT re-implement the join differently).

API design (your call, but justify it): either extend the existing
`GET /api/admin/users/[id]/billing` payload, or add sibling admin endpoints
(e.g. `GET /api/admin/users/[id]/spend?days=`). Whatever you choose:
every route uses **`withAdmin`** (never `withUser`, never a hand-rolled role
check — `withAdmin` is also where 2FA enforcement lives), every query param is
zod-validated (400 on garbage), every path is spelled once in
`src/lib/api-urls.ts`, responses convert µUSD→USD at the edge like the
existing routes, and response shapes get zod schemas in `validators.ts`
(reuse/extend the existing ones — the admin spend payload should BE
`SpendSummaryResponseSchema` unless you have a stated reason).

## Hard constraints

- **No new dependencies.** No chart libraries. Match existing idioms.
- **No COGS/margin figures in these new payloads** unless the existing admin
  route already exposes them — the new endpoints reuse the user-safe readers.
- **Do not touch** `BalanceResponseSchema` or any consumer of the
  `/api/billing/balance` SWR key (pinned by `balance-schema.test.ts`).
- **Do not modify** `spend-summary.ts` query semantics, `spend-categories.ts`,
  or the `wallet_ledger.spend_category` / `usage_event.metered` columns. If
  you believe a schema change is needed, stop and ask — it almost certainly
  isn't.
- The admin user id in the URL is whatever `adminUserBillingApi` takes today —
  follow the existing route's resolution, don't invent a new ref scheme.
- Client data fetching: `useApiQuery(key, ZodSchema)` from
  `src/lib/hooks/use-api-query.ts`. A failed load renders its own error state
  with a retry — NEVER an empty/$0 chart (CLAUDE.md fragility rules 7/13).
- Pre-column history: debits older than migration 0071 have NULL
  `spend_category` and are excluded from category views by decision — do not
  "fix" this with a backfill or COALESCE-in-query.

## Mandatory verification (the task is not done until ALL of this is green)

1. `npm run typecheck` (both projects) and `npm run lint` — clean.
2. `npm run test:route-guard` — your new/changed admin routes must pass the
   static withAdmin guard.
3. **Extend `scripts/billing-spend-tests.ts`** (run:
   `npm run test:billing:spend`) with function-level checks for anything new
   you added server-side (e.g. if you extended the admin billing payload,
   assert its entries carry `receiptUrl` for a seeded topup row). Follow the
   suite's existing fixture + cleanup pattern (`cleanup()` deletes by user id;
   `npm run test:db-residue` must stay green afterwards).
4. `npm run test:guards` and the full `npm test` (vitest) — green.
5. **Runtime probe of the auth gates** (CLAUDE.md: verify gates at runtime,
   never by reading code): boot an isolated dev server (separate port +
   `NEXT_DIST_DIR`, e.g. `NEXT_DIST_DIR=.next-adminqa PORT=3198 npx next dev
   -H 127.0.0.1 -p 3198`; NEVER touch a running dev server or the live
   `.next`). Then verify with curl/browse:
   - anonymous → new admin endpoints return 401,
   - a NON-admin session → 403/blocked (account:
     `nav-qa-step2@local.dev` / `NavQaStep2!2026`),
   - an admin WITH 2FA satisfied → 200 (account:
     `browse-promo-admin@local.dev` / `BrowsePromoAdmin!2026`, TOTP secret
     `GJGHU2TOJY2FMWDSKRRUUOBTGJBHUZBUNU2EE5LCPFGGO4ZXIVHQ` — mint the
     2FA-satisfied cookie via sign-in then POST
     `/api/auth/two-factor/verify-totp` with a code from `scripts/totp.mjs`;
     see the memory file `dev-browser-pass-account.md` for the full recipe).
6. **A `/browse` UI pass as the admin** covering: the new Spending +
   Payments sections rendering with real seeded data (seed ledger rows for a
   throwaway user THROUGH `debit()`/`credit()` from
   `src/lib/billing/wallet.ts` so `spend_category` gets stamped — raw INSERTs
   won't categorize; delete every seeded row afterwards), the receipt link,
   the attempts strip, AND one failure path (kill the API mid-session →
   the error state must render, not $0). Screenshot evidence.
7. Kill your dev server and delete its dist dir when done.

## Report

End with an honest report: what shipped (files + routes), what's tested vs.
not, the auth-probe matrix results (anon / non-admin / admin), and any
deliberate simplifications. Never claim "perfect". If docs changed behavior
(`docs/architecture/ui-url-inventory.md` only covers user-facing pages; admin
pages generally aren't listed there — state whether you added anything), say
so. Do not commit unless explicitly asked.
