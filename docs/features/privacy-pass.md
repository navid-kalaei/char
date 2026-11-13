# Privacy pass (the paid entitlement for private chats)

> **Status:** built 2026-11-12/13 (`src/lib/privacy/`, `/api/privacy/pass`, migration 0109, and
> the UI in "UI surfaces"). Ships dark behind `CHAR_PRIVATE_CHATS`. Architecture of what the pass
> protects: `docs/architecture/private-chats.md`. Decision record: roadmap
> `private-encrypted-chats.md` §11.

## What it is

A wallet-debited, fixed-length pass — **not** a Stripe subscription (decision recorded in
`docs/roadmap/monetization/pricing.md`: a card subscription cannot honour "pay anonymously with
crypto"). One ledger debit per period from the user's **paid** balance; no auto top-up.
State is derived from the `privacy_pass` row and the clock (`pass-state.ts`); nothing stores
"active" or "lapsed".

## Constants — `src/lib/privacy/pass-config.ts` (the only place)

`PRIVACY_PASS_PRICE_MICRO`, `PASS_PERIOD_DAYS`, `PASS_GRACE_DAYS`, `PASS_RENEWAL_WARNING_DAYS`,
`PASS_RETRY_INTERVAL_MS`, `PRIVACY_PASS_SOURCE`, `DEFAULT_PRIVACY_PASS_INTERVAL_MS`. A drift test
(`pass-config.test.ts`) fails if a bare copy of a literal appears elsewhere in `src/`. Read the
file for the numbers; at writing: $5.99, 30-day periods, 5-day grace, warning 3 days before end,
grace retries at most daily.

## "Paid" balance

`paidAvailableFrom` in `src/lib/billing/wallet.ts`: balance − held reserves − promo remaining.
"Promo remaining" (`heldAndPromoMicro`) counts EVERY grant with money left, including a grant
that has expired but not yet been clawed back — expiry does not turn promo into paid money.
The pass is bought only through `withPaidOnlyDebit`: under the wallet lock, one
debit, `consumePromo: false`, idempotent on (`privacy_pass`, `${userId}:${periodStartMs}`),
written in the same transaction as the `privacy_pass` row it buys. Welcome/promo credit can
never pay for it (402 `insufficient_credit`, `availableUsd` is the paid figure).

## Buying

`POST /api/privacy/pass` `{ consent: true, attemptKey: uuid }` → `purchaseOrRenewPass`.
Order of checks, all before the wallet is touched: launch switch (403 `private_unavailable`),
two-factor enrolled (403 `two_factor_required`; read from the user row, not the possibly stale
session cookie). Then under the lock: active → 200 `already: true`, no debit; grace → the new
period starts at the old `period_end`; none/lapsed/ended → a new period starting now.
A purchase turns auto-renew on. The purchase ledger row's `meta` carries `consentAt` (the
instant of the request; `consent: true` is schema-required) and the `attemptKey`. Idempotency
comes from the active-state check under the wallet lock and the period's ledger key: if the
ledger key already exists (`applied: false`) the call returns `already`, extends nothing and
sends no receipt.

**Open owner decision:** renewing after a lapse starts a fresh period at `now`, so a user who
lets grace run out gets 35 days (30 + the unpaid grace) per debit, against 30 for one who
renews in grace (that period continues from the old `period_end`).

## State machine

| State | When |
|---|---|
| none | no row |
| active | `now < period_end` (and not ended) |
| grace | `period_end ≤ now < period_end + grace`, auto-renew on |
| lapsed | `ended_at` set (clawback/admin, no grace) · auto-renew off and past `period_end` (no grace) · past grace |

Entitled = active or grace (`isEntitledState`; one predicate: `privateChatsEntitled` in
`entitlement.ts`, which also requires the launch switch on).

- **Renewal:** the sweep renews a pass **in grace** (`grace_only`), i.e. renewal is attempted
  from `period_end`, once per `PASS_RETRY_INTERVAL_MS`. While active it only sends the
  warning. Each period's emails are deduped by stamps holding the `period_end` they were sent for
  (stamped BEFORE sending: at-most-once).
- **Missed grace:** if the sweep was down longer than grace, a pass that reaches `lapsed` with
  grace never observed gets ONE renewal attempt first (`missed_grace`). That renewal starts a
  NEW period at `now` — never continuing from the old `period_end`: continuing would sell a
  period that began (and after a long gap already ended) in the past, and the next tick would
  see that period as "missed" too and debit again, once per missed period. Only if the attempt
  fails is the pass stamped lapsed and mailed. (A renewal IN grace does continue from
  `period_end`.)
- **Sweep with the loop off:** state is derived from the clock, so with
  `CHAR_PRIVACY_PASS_INTERVAL_MS=0` passes still go to grace and lapse; nothing renews and no
  email goes.
- **Paging:** a tick pages by keyset `(period_end, user_id)` in batches of `SWEEP_BATCH` until a
  short page — there is no cap per tick.
- **Deleted / banned accounts are never renewed.** `retireDeletedUser`
  (`auth/account-cleanup.ts`) and BOTH ban doors — `banUser` (`community/removal.ts`) and the
  admin users route's `ban` action (`app/api/admin/users/route.ts`) — set `auto_renew = false`;
  the due query also skips users that no longer exist or are banned. An unban leaves renewal off
  for the user to turn on.
- **Renewal warning:** claims the day's billing-notice slot (`claimRenewalWarningSlot`) BEFORE
  stamping. A taken slot means skip unstamped and retry next tick. With reminders off it claims
  nothing and stamps as done. The slot is per-process memory (known limit: not shared across
  replicas or restarts).
- **Cancel** (`PATCH { autoRenew: false }`): runs to `period_end`, no refund, then lapses with no
  grace (mail `cancelled`). A cancel during grace lapses at once and sends the `lapsed` mail.
  Re-enable works only while the period is still running; after that the user buys again.
- **Top-up hook:** `renewPassIfInGrace` after a Stripe/NOWPayments credit (`stripe.ts`,
  `nowpayments.ts`): a pass in grace renews at once; a lapsed one does not.
- **Clawback hook:** `endPassIfOverdrawn` ends the pass (`endPassForClawback`: `ended_at`,
  `ended_reason = 'clawback'`, no grace, mail `ended_clawback`) when PAID money — balance minus
  all promo remaining, holds NOT subtracted (a turn hold must not end a pass) — is below zero.
  Called after a refund/dispute (`stripe.ts`, two sites) and after a negative admin adjustment
  (`api/admin/users/[id]/billing/route.ts`). `ended_reason` also allows `'admin'`, but nothing
  writes it.
- **Out of credit ≠ expired:** a pass in grace still works. The grace mail states the real
  grace length (`PASS_GRACE_DAYS`).

## What a lapsed user can and cannot do

| Can | Cannot (403 `private_pass_lapsed`) |
|---|---|
| Read and open existing private chats (they hold the key) | Create a private chat |
| Delete a private chat | Send a private turn |
| Copy to a normal chat; publish a copy | Append messages / edit text / add or replace swipes |
| Archive, select a swipe, hide, change reply length (no text) | Make private (convert a normal chat) |
| Buy again (also past grace) | |

Exception: a turn that started before the lapse may still store its reply, for 10 minutes
(`IN_FLIGHT_TURN_WINDOW_MINUTES`, entitlement.ts). In `PATCH /api/chats/[id]` only a reply store
gets the window (`patchIsReplyStore`: `addSwipe` or `editIndex` alone; never a clear, rewind,
title or note). `POST …/private/messages` accepts ANY number of appends inside the window — there
is no "once" rule (known limit). Enforcement is in the routes and `startNewChat`, not the UI.

A user's "Delete" of a private chat is a SOFT delete (the ciphertext row stays and a
`chat_deleted` row is added). Only Make private's `hardDeleteChat` removes rows. Open owner
decision: whether deleting a private chat should be a hard delete.

## 2FA

Required to **buy**. Disabling 2FA is refused while a pass is active/in grace (even with the
launch switch off) or the user owns any LIVE (not trashed) private chat (`twoFactorLockedByPrivate`, called by the
Better Auth before-hook on `/two-factor/disable` in `src/lib/auth/auth.ts`). See
`docs/architecture/auth.md` §11.

## Emails (`pass-emails.ts`, templates in `email/templates.ts`)

Kinds: `activated`, `renewed`, `renewal_warning`, `grace_started`, `grace_ending`, `lapsed`,
`cancelled`, `ended_clawback`. Content-free: price, date, day count and a billing link; no chat
text, title or character name. **Respect the `privacyPassReminders` setting (default on):**
`renewal_warning`, `grace_started`, `grace_ending`. Always sent: receipts (`activated`,
`renewed`), `lapsed`, `cancelled`, `ended_clawback`. A `renewal_warning` yields to a low-balance
notice (one billing notice per user per day).

## UI surfaces — as of this tree

All over `GET/POST/PATCH /api/privacy/pass`, through `src/components/private-chat/pass-client.ts`
(`usePass`, `fetchPass`, `buyPass`, `setAutoRenew`; the price always comes from the view):
- **Settings → Privacy:** `pass-card.tsx` (loading and failed-load are their own states; one
  primary button that follows the state; cancel/resume; the **reminders toggle** for
  `privacyPassReminders`), mounted in `settings/privacy/privacy-settings.tsx`.
- **Purchase dialog:** `pass-purchase-dialog.tsx` — no-2FA (links to enrolment), normal (price,
  balance, balance after, UNTICKED consent), short on paid balance (confirm becomes "Add funds"
  via the top-up sheet; the purchase resumes with the same `attemptKey` once ticked), inline
  failures.
- **Settings → Billing:** `billing/private-pass-line.tsx`, one status line linking to Privacy.
- **Chat room:** `chats/[id]/private-pass-ui.tsx` — grace banner above the messages and, when
  lapsed, a panel that replaces the composer (copy-to-normal offered); `chat-panel.tsx` flips to
  lapsed inline on any `private_pass_lapsed`.
- **Starting a private chat:** the pass gate in `private-start.tsx` (no pass / lapsed → purchase
  dialog, then the same start continues).

Not built: visual-crawl rows or flows for these states, and an admin view of a user's pass.

## Env

- `CHAR_PRIVATE_CHATS` (launch switch; unset = OFF). Gates new chats, purchases, the sweep and
  all private writes (via `privateChatsEntitled`); never reading, deleting, copying out.
  **Open owner decision:** with the switch off, existing private chats are read-only even for an
  active pass and the sweep pauses, so paid days burn; there is no tool to extend periods.
- `CHAR_PRIVACY_PASS_INTERVAL_MS` — sweep cadence; compose defaults 3600000; `0` = sweep off
  (`check:env` warns while the switch is on: nothing renews and no mail goes; passes still go to
  grace and lapse by the clock). Blank would parse as 0, hence the explicit compose default.

## Operator runbook

- **See a user's pass:** `SELECT * FROM privacy_pass WHERE user_id = '…';` — `period_end`,
  `auto_renew`, `ended_at`/`ended_reason`, stamps. State = per the table above. The money is in
  `wallet_ledger` (`source = 'privacy_pass'`, `ref_id = userId:periodStartMs`).
- **Renewals failing:** the loop logs `[privacy-pass] renewed=… grace=… lapsed=… warned=…
  failed=…` only when something happened (`docker logs`); per-user failures go to
  `reportError("privacy-pass.sweep")` and retry next tick. Check `failed` first, then that the
  interval is not 0 and the loop line `[privacy-pass] enabled` appears at boot. The sweep is
  fleet-locked (one instance per tick); a user whose paid balance is short simply stays in grace
  and lapses (`insufficient` is not a failure).
- **Switch sales off:** unset `CHAR_PRIVATE_CHATS`, restart (no rebuild). New private chats and
  purchases are refused and the sweep stops debiting. Every existing private chat stays
  readable, deletable and copyable, but it is read-only for EVERYONE, including an active pass
  (`privateChatsEntitled` requires the switch), and paid days keep burning. This is not a
  pause button; do it only knowing that.
- **Refund a pass:** no tool; refunds are manual ledger work.
