# Code quality audit — 2026-08-13

Static scan of `src/` (767 TS/TSX files, ~137k lines, 200 client components, 117
API routes) on branch `main` @ `48867cb3b`, against:

- `vercel-react-best-practices` (70 rules, 8 categories)
- `vercel-composition-patterns`
- `stripe-best-practices` (API version `2026-05-27.dahlia`)
- this repo's own fragility guards (`CLAUDE.md` §"Code hygiene")

**15 findings: 4 defects, 1 Stripe gap, 5 waterfall/N+1, 2 bundle, 3 structural,
3 minor.** Nothing was executed — no runtime repro, no `db:explain`, no bundle
measurement. Scope caveats at the bottom.

Suggested order: **B3 → W1 → W3 → B4 → S1 → the rest.**

---

## Checklist

- [x] **B3** — `creator-build.ts` claim loop strands rows in `picked` (HIGH) — **fixed 2026-08-13**
- [x] **W1** — `/api/chat` serialises 3 independent awaits (HIGH) — **fixed 2026-08-13**
- [x] **W3** — `remix.ts` 2N sequential queries on the Discover path (HIGH) — **fixed 2026-08-13**
- [x] **B4** — Novita responses parsed + cast, never validated (MED) — **fixed 2026-08-13**
- [x] **S1** — no `idempotencyKey` on any Stripe create call (MED) — **fixed 2026-08-13**
- [x] **B1** — SSR'd admin table hydration mismatch on dates (MED) — **fixed 2026-08-14, 3 more sites than the finding named**
- [x] **B2** — server components render container TZ as local time (MED) — **fixed 2026-08-14**
- [x] **W2** — `getSession()` starts late on 4 public pages (MED) — **fixed 2026-08-14; the doc's diff was unsafe as written**
- [x] **W4** — `lorebooks.ts` per-id ownership query, redundant (MED) — **fixed 2026-08-14; surfaced [L1](#l1--createlorebook--updatelorebook-link-character-ids-they-never-verify) below**
- [x] **L1** — `createLorebook`/`updateLorebook` link character ids they never verify (LOW) — *found while fixing W4* — **fixed 2026-08-14**
- [ ] **D2** — one `next/dynamic` across 200 client components (MED)
- [x] **X2** — no rate limit / concurrency cap on the 4 LLM-spend routes (MED) — **fixed 2026-08-14; the "no rate limit" half was WRONG (all four are limited one layer down) — the concurrency cap was the real gap**
- [x] **W5** — `published-images.ts` sequential blob purge (LOW) — **fixed 2026-08-14**
- [x] **D1** — `usehooks-ts` barrel not in `optimizePackageImports` (LOW) — **fixed 2026-08-14, config accepted by Next (unmeasured)**
- [ ] **X1** — god components vs. the repo's own rule (LOW)
- [x] **X3** — dev OOM guard is dead under Turbopack (LOW) — **fixed 2026-08-14 (comment only)**
- [x] **m1** — `key={i}` on an editable controlled list (LOW) — **fixed 2026-08-14, reproduced in a real browser both ways**
- [ ] **m2** — 55 bare `db.select()` (LOW)
- [x] **m3** — 3 grid `<img>` without `loading="lazy"` (LOW) — **fixed 2026-08-14**

---

# Defects

## B3 — Multi-row suggestion claim is a loop with a best-effort JS rollback

**Severity: HIGH — unrecoverable state**
**File: `src/lib/characters/creator-build.ts:711–745`**

Claiming N build suggestions runs N sequential
`UPDATE … SET status='picked' WHERE status='dealt' RETURNING` statements
**outside any transaction**. When row *k* is unclaimable, the code walks back
over the *k−1* already-claimed rows issuing individual reverting UPDATEs — the
comment concedes "best effort".

A connection drop, pod restart, or throw anywhere in that unwind leaves
suggestions stranded in `picked`: no build owns them, and the claim predicate
(`status='dealt'`) can never match them again. Unrecoverable without manual SQL.
This is a credit-spending path — exactly where the repo's advisory-lock
convention (`withChatTx` / `mutateDoc`, `docs/architecture/storage-guarantees.md`)
exists.

**Fix.** One statement inside a transaction, then compare counts:

```ts
const claimed = await db
  .update(creatorSuggestion)
  .set({ status: "picked" })
  .where(and(
    eq(creatorSuggestion.userId, userId),
    eq(creatorSuggestion.ideaId, ideaId),
    sql`${creatorSuggestion.id} = ANY(${sql.param(wanted)}::text[])`,
    eq(creatorSuggestion.status, "dealt"),
  ))
  .returning({ id: …, name: …, hook: …, blurb: …, tags: … });

if (claimed.length !== wanted.length) throw /* rolls the tx back */;
```

Deletes the loop and the unwind together. Note `= ANY(…::text[])` not
`inArray` — matches the existing convention in `remix.ts:256` and `profiles.ts`.

### Fixed — 2026-08-13

`creator-build.ts:706` is now one `UPDATE … = ANY(…::text[]) … RETURNING` inside
one `db.transaction`; a short claim throws a private `ClaimShort` and the
**database** reverts every row it flipped. 36 lines → 14, and the JS unwind is
gone. Return contract, error code, message and schema all unchanged, so slices
5–7 are unaffected.

**One behavioural change, deliberately neutralised.** `RETURNING` has no ordering
guarantee, but `claimed` feeds the loop that creates each character — so its
order drives the build tab strip, the cast grid, and the library's newest-first
sort. The claim re-keys the returned rows through `wanted` to restore pick order;
that re-keying doubles as the all-or-nothing count check. Verified non-vacuous:
with the re-keying removed, Postgres returned insertion order and the new test
failed (`One,Two` vs the expected `Two,One`).

`test:creator-build` §6b adds five cases — **115 passed, 0 failed**. §6's existing
"claim rolled back" check turned out to be testing the *balance* gate, which
refuses before the claim is ever reached; §6b funds the user past it so a mixed
selection lands in the claim itself.

**What the tests do not prove.** Atomicity under interruption isn't testable
without fault injection — it now holds by construction (the database performs the
rollback), not by assertion. The suite covers the contract and the ordering.

---

## B1 — SSR'd admin table formats dates in two different locales

**Severity: MEDIUM — admin-only surface**
**File: `src/app/(app)/admin/admin-users-table.tsx:82` (`fmtDate`, `fmtRelative`)**
**Call sites: lines 308, 314, 316, 402, 409, 411**

`AdminUsersTable` is a client component whose `users` prop comes straight from
the server page (`admin/page.tsx` → `fetchUsersPage`), so it renders on both
sides. `new Date(iso).toLocaleDateString(undefined, …)` resolves `undefined` to
the **container's** locale/timezone on the server and the **browser's** on
hydration. With `TZ=UTC` in production, any timestamp near midnight renders a
different day on each pass; `month: "short"` differs outright on a non-English
browser.

This is the only place the guard is missing — the codebase has 10
`suppressHydrationWarning` sites and 11 `useIsClient` imports, including the
neighbouring `admin/billing/payment-rails.tsx:22` and
`admin/promo/[id]/campaign-detail.tsx`.

### Fixed — 2026-08-14, reproduced in a real browser before and after

**Two corrections to the finding above.**

1. *"With `TZ=UTC` in production"* — **there is no `TZ` anywhere in the app's
   production config.** The only hit in the repo is
   `docker-compose.langfuse.yml:183`, a different stack.
   `docker-compose.prod.yml`, the `Dockerfile` and `.env.production.example` set
   neither `TZ` nor `LANG`/`LC_ALL`. The conclusion survives for a different
   reason — `node:24-bookworm-slim` has no `/etc/localtime`, so Node falls back
   to UTC on its own — but the **locale** half is the bigger one and is
   unconditional: with no `LANG` and full ICU, the server resolves `undefined`
   to its own default on *every* row, not just rows near midnight.
2. The finding treats this as a locale/zone problem. `fmtRelative` also reads
   **`Date.now()`**, so it mismatches with an identical zone *and* an identical
   locale — the server's clock at render and the browser's at hydration are
   minutes apart on a cold page. That is the same reason `ago()` in
   `payment-rails.tsx` is wrapped.

**The one-file scope was wrong.** The finding checked three neighbours and
declared this "the only place the guard is missing". Auditing every SSR-fed
formatter found **three more live sites**, and the browser pass found a fourth
the date-shaped search could never have found:

| Site | Verdict |
|---|---|
| `admin/admin-users-table.tsx` `fmtDate` ×4, `fmtRelative` ×2 | the finding; fixed |
| `admin/users/[userId]/chats/admin-chat-viewer.tsx` `fmtDateTime` ×3 | `chats` comes straight from the async page; fixed |
| `admin/promo/[id]/codes-panel.tsx:256` | `codes` seeded from the server page via `campaign-detail`; fixed. Its sibling `redemptions-panel.tsx:118` was **already** wrapped, which is what makes this one an oversight rather than a judgement call |
| `admin/admin-user-cells.tsx:56` `TokensCell` `title` | **not a date** — `sent.toLocaleString()` renders `3.276` vs `3,276`. Found only by the browser pass |

`fmtDate`/`fmtRelative`/`fmtDateTime` now **return a
`<span suppressHydrationWarning>` instead of a string**, so all nine call sites
are guarded by construction and a tenth cannot be added unguarded. `TokensCell`
is fixed differently — `toLocaleString("en-US")`, pinning the locale as
`char-count.tsx:30` already does — because a tooltip's thousands separator has
no reason to vary, and pinning removes the mismatch instead of hiding it.

**Measured, not reasoned.** A throwaway dev server on :3001 with
`LC_ALL=de-DE NEXT_DIST_DIR=.next-b1`, driven by an English browser, makes the
mismatch deterministic on every row instead of only near midnight. The server
HTML really does carry `10. Aug. 2026`.

| State | Result |
|---|---|
| before (guard removed again as a break test) | `Uncaught Error: Hydration failed because the server rendered text didn't match the client` → `admin-users-table.tsx:325`, `+ Aug 12, 2026` / `- 12. Aug. 2026` |
| after | three `/admin` renders, **zero** hydration errors, zero browser-forwarded errors |

The `TokensCell` diff (`+ title="3,276 sent…"` / `- title="3.276 sent…"`) is
what the *fixed* date build still reported — it is how that fourth site was
found at all.

**Not proven / not done.**

- **No automated test.** Hydration is not observable from vitest without
  rendering the whole table under a router mock, and a static guard here is
  either brittle (line-anchored) or vacuous (the `toLocale` call now sits in a
  helper, nowhere near the `suppressHydrationWarning` a grep would look for).
  The check is the reproducible browse recipe above; it is worth re-running
  when this table changes.
- `suppressHydrationWarning` silences the warning and **keeps the server text**,
  so an admin briefly sees the container's rendering. That is the trade
  `payment-rails.tsx` already made; the alternative (`useIsClient`, also in the
  repo) costs a placeholder frame.
- `/` (Discover, signed in) was spot-checked clean, so `discordOnline` and the
  other `toLocaleString()` numerics are client-fetched. Every other page is
  unchecked — the sweep covered SSR-fed *date* formatters plus whatever the two
  browse passes happened to render.
- `admin-users-table`'s `relativeText` duplicates `formatRelativeTime`
  (`src/lib/relative-time.ts`) against rule 3, but their contracts differ (a
  year-bearing date past a day vs month/day past a week), so collapsing them
  would change what an admin sees. Left alone deliberately.

**Not affected** (checked — all fetch after mount, so nothing renders on the
server pass): `settings/billing/billing-form.tsx:305`,
`settings/billing/topup-offers.tsx:26`, `admin/billing/admin-billing.tsx:545`,
`admin/billing/risk-review.tsx:26`, `components/usage/usage-table.tsx:34`,
`components/images/image-library.tsx:348`,
`characters/character-history.tsx:216`, `import/chat-import-panel.tsx:42`,
`settings/account/account-form.tsx:60`.

**Belongs to B2, not here:** `admin/analytics/charts.tsx:41` is a server
component (no `"use client"`), so it is a third file for that finding, which
currently lists two.

Green: `typecheck` (both projects), `lint`.

---

## B2 — Server components render the container's timezone as if it were the reader's

**Severity: MEDIUM — silently wrong data**
**Files:**
- `src/app/(app)/admin/users/[userId]/page.tsx:53`
- `src/app/(app)/admin/users/[userId]/user-activity.tsx:27`
- `src/app/(app)/admin/analytics/charts.tsx:41` (found during B1 — also a server
  component, so it belongs to this finding)

Both are server components (no `"use client"`) calling
`toLocaleDateString(undefined, …)` / `toLocaleString(undefined, …)`. There is no
second render to mismatch against, which is worse than B1: the output is
silently and permanently the container's UTC clock, labelled as a plain local
time. An admin reading a user's last-active timestamp is off by their UTC offset
with nothing on screen saying so.

### Fixed — 2026-08-14, measured with the server in Asia/Tokyo

Took the second option: **`timeZone: "UTC"`, plus a visible marker wherever the
value is actionable.** The bug in "silently wrong" is the *silence* — a client
boundary in three server pages to show the admin's own zone is a bigger diff for
a nicety, and it re-creates B1's two-render problem. The upgrade path is written
into the code as a `ponytail:` comment, not lost here.

An exhaustive sweep (`toLocale*` in every file under `src/app` + `src/components`
without `"use client"`) found **exactly three** date sites — the two named, plus
`admin/analytics/charts.tsx:41`, which this finding did not list.

| Site | Treatment |
|---|---|
| `admin/users/[userId]/page.tsx:53` `fmtDate` | pinned; `<Field label="Joined (UTC)">`, `"Last seen (UTC)"`, and `until … UTC` on the ban expiry |
| `admin/users/[userId]/user-activity.tsx:27` `fmtWhen` | pinned + `timeZoneName: "short"` — it shows a time of day, so the error was a whole UTC offset, not a day boundary. Renders `Aug 3, 06:12 p.m. UTC` in a 10px chip; four extra characters |
| `admin/analytics/charts.tsx:41` `fmtAgo` | pinned, no marker — it is the >30-day coarse fallback (`"Jul 3"`) where a suffix is noise |

**Measured.** A throwaway dev server on :3002 with `TZ=Asia/Tokyo
NEXT_DIST_DIR=.next-b2` (+9 from UTC, so both the hour and the calendar day
move), against a user whose `createdAt` is `2026-08-03T22:39:04Z`:

| State | `fmtWhen` chip | `fmtDate` |
|---|---|---|
| pins removed (break test) | `Aug 4, 03:12 a.m.` — no zone shown | `Aug 4, 2026` |
| fixed | `Aug 3, 06:12 p.m. UTC` | `Aug 3, 2026` |

The break is worth reading twice: the *label* stayed `"Joined (UTC)"` while the
value silently rendered Tokyo. A label is not the fix — the pin is.

Server components have no hydration error to trip over, so unlike B1 there is no
console signal at all; the SSR HTML is the whole output, which is why plain
`curl` was enough to measure this and why nothing would ever have reported it in
production.

**Not proven / not done.**

- **`fmtAgo` was not exercised.** Its `toLocale` branch only fires past 30 days
  and the dev data is all within the last fortnight. Pinned by inspection.
- **Locale is still the container's** for these three files — `undefined` as the
  locale argument is unchanged. That is cosmetic, not wrong data: with a named
  month (`month: "short"`) there is no ambiguity, only `Aug 3` vs `3. Aug.`
  styling. The same is true of the server-rendered numerics
  (`page.tsx:188–189`, `charts.tsx:17`, `public-header.tsx:39`) — grouping
  separators only. `char-count.tsx` already pins its own.
- **Postgres buckets days in its own session zone**, a separate axis from Node's.
  Checked in dev only: `SHOW TimeZone` → `Etc/UTC`, so the `date_trunc('day', …)`
  labels and these renders now agree. Prod's setting was not inspected.
- No automated test. The check is the reproducible recipe above.

Green: `typecheck` (both projects), `lint`, `test:guards`.

---

## B4 — Novita responses are parsed and cast, never validated

**Severity: MEDIUM — paid path**
**File: `src/lib/images/novita.ts:117, 130`** (now `src/lib/images/providers/novita.ts`)

```ts
const taskId = (JSON.parse(submitText) as { task_id?: string }).task_id;
…
const poll = JSON.parse(pollText) as { task?: {…}; images?: […] };
```

Neither is inside a `try`. A 200 carrying an HTML error page — proxy, CDN
interstitial, maintenance splash — throws a bare `SyntaxError` that escapes the
surrounding `Novita …` error vocabulary entirely, so `upstream-error.ts` never
sees a shape it recognises. The user gets a generic failure on a path that has
already reserved credit.

Violates **fragility rule 4** (zod `safeParse` at *every* external boundary,
provider responses included — never `as T` a raw shape) and **rule 10** (the cast
makes `tsc` green over a value nothing has checked).

### Fixed — 2026-08-13

Shipped inside a larger change the owner asked for in the same breath — an
**open/closed provider seam**, because the file was being rewritten anyway and
B4's schemas would otherwise have been written twice. The two are separable in
the diff: B4 is `parseBody` + the two schemas; everything else is the seam.

**B4 proper.** `providers/novita.ts` now routes both bodies through one
`parseBody(schema, text, what)`: `JSON.parse` in a `try`, then `safeParse`. Both
failure modes throw inside the existing `Novita …` vocabulary with a 300-char
body slice, so `upstream-error.ts` classifies them and a CDN interstitial can no
longer escape as a bare `SyntaxError` on a path that already reserved credit.
The `as T` casts are gone (rules 4 + 10).

**The seam** (not an audit finding — owner request, "how do I not be locked into
Novita"):

- `src/lib/images/render.ts` is new and is the ONLY module `generate.ts` calls.
  It owns the 90 s wall clock (handed down as a deadline), `IMG2IMG_STRENGTH`,
  the whole `CHAR_FAKE_IMAGE` seam, and a `switch (provider)` ending in
  `assertNever`.
- `novita.ts` → `providers/novita.ts`, wire protocol only. It takes the deadline
  and reads `init.strength` off the request instead of importing a constant —
  which also removes what would have been a runtime import cycle.
- `image-catalog.ts`'s `z.literal("novita")` → `z.enum(IMAGE_PROVIDERS)`. Adding
  an id there is now a **compile error** at the switch until the case is written.
  This replaces a comment that promised exactly this dispatcher while
  `generate.ts` called `novitaRender` by name and no dispatcher existed.

**Two guards, both verified by breaking the code:**

| Guard | Break | Result |
|---|---|---|
| `assertNever` in the switch | add `"fal"` to `IMAGE_PROVIDERS` | `tsc`: `'"fal"' is not assignable to 'never'` |
| `spend-guard-tests.mjs` (new `PROVIDER_DIR` rule: only `render.ts` may import `providers/*`) | import `novitaRender` in `generate.ts` | 1 failing, named |

The import rule is what stops the seam rotting back into a comment: a provider
reached directly would bypass the wall clock, the fake seam **and** the spend
guard. It fired immediately on a false positive — a comment in
`image-catalog.ts` containing the seam's name — which is the substring scan
working as designed; the comment was reworded.

**B4's own test: `src/lib/images/providers/novita.test.ts`** (6 cases, under
`npm test`). It stubs `fetch` and drives the real submit → poll → download path
rather than exporting internals. Verified non-vacuous, and the two halves are
independently load-bearing:

| Break | Result |
|---|---|
| revert `parseBody` to `JSON.parse(text) as T` | 4 of 6 fail |
| keep the `try`, drop only the `safeParse` | 1 fails (the missing-`task_id` case) |

Two cases exist to catch the opposite mistake — a schema too strict to accept a
real success, and one that stops reading the provider's documented failure
`reason`. Both would break every generation silently.

Green: `typecheck`, `lint`, `test:guards`, `npm test` (565), `test:images` (168),
`test:studio` (131), `test:creator-build` (115).

**Not proven.** No call was made against real Novita — every test runs on a
stubbed `fetch` or `CHAR_FAKE_IMAGE`, so the schemas are asserted against the
shapes the old code already assumed, not against a freshly captured live
response. If Novita's success body carries a field this rejects, it fails
closed (a refunded `generation_failed`), not open. The seam has exactly one
implementation, so "adding a provider is additive" is proven by the compile
error, not by a second provider actually existing.

---

# Stripe

## S1 — No idempotency keys on any Stripe create call

**Severity: MEDIUM — money path**
**File: `src/lib/billing/stripe.ts`**
- `:98` `customers.create`
- `:134` `checkout.sessions.create`
- `:236` `paymentIntents.create`

The file carries exactly one `idempotencyKey` — `efw-${event.id}` on the
fraud-record refund at `:665`. The three creates that take a user's money have
none.

`getOrCreateStripeCustomer` (`:91`) is a read-then-create with no lock: two
concurrent top-up taps both find no stored customer, both call
`customers.create`, and the loser's Customer is orphaned in Stripe forever. The
**database** side is already defended (`onConflictDoNothing` + re-read at
`:103–107`) — Stripe's side is not.

For `paymentIntents.create`, a client retry after a network timeout mints a
second PaymentIntent for the same intent to pay; both are chargeable, and only
the webhook's per-`payment_topup`-row gate stops the double credit.

### Fixed (customer) — 2026-08-13, verified against the real Stripe test API

The owner authorised live test-mode calls, so this one was measured rather than
reasoned. **Everything below is an observed result, not a recollection.**

**The bug is real, and worse than "an orphan".** Two concurrent
`createTopupPaymentIntent` calls for a user with no `payment_customer` row
produced **2 Stripe Customers**, and the two PaymentIntents attached to only
**1** — so the other is orphaned in Stripe forever with nothing in the app
pointing at it. After adding `{ idempotencyKey: `cust-${userId}` }`: **1
customer**. Same script, before and after.

**Two live-verified caveats of a 24 h key**, both now documented at the call
site. Each needs the `payment_customer` row to vanish AND a second call inside
24 h, so both are rare, and both fail closed:

- replaying with **different params** throws `StripeIdempotencyError` (400) —
  `"Keys for idempotent requests can only be used with the same parameters…"`;
- a replay returns the **cached response even after the object was deleted** at
  Stripe (`deleted:false` on a customer that no longer exists), so we would
  store a dead id.

### The doc's advice for the other two calls was WRONG

> "a request-scoped id (e.g. the `payment_topup` row's `randomUUID()`, generated
> *before* the Stripe call) collapses retries onto one object"

It does not. **An idempotency key only collapses requests that REPLAY THE SAME
KEY.** A retry is a fresh HTTP request that re-enters the handler and mints a
fresh UUID — a different key — so two objects. Measured: two creates with freshly
generated keys → `pi_3U47IADqi6Z2k4fa1AgwxsjO` vs `pi_3U47IBDqi6Z2k4fa3ql38yY4`.
`cust-${userId}` works precisely *because* it is derived from stable identity,
which is the property the advice missed.

Two further facts that reshape the finding:

- **stripe-node already handles its own network retries.** `RequestSender.js`
  sends `stripe-node-retry-<uuid>` on every POST when `maxNetworkRetries > 0`
  (default **2**, confirmed at runtime). That layer was never exposed, for any
  of the three calls.
- **`/api/billing/topup/intent` already has a 2 s per-user cooldown** before the
  Stripe call (`topupCreateGate`), plus an hourly cap of 10. In-memory and
  per-replica, so not durable — but it is what stands between a double-tap and a
  double charge today.

So the remaining exposure is narrower than "MED, money path": a retry from OUR
caller, more than 2 s apart, on the **saved-card path only** (create + a
server-side `confirm` = a real second charge; an abandoned Checkout Session or
unconfirmed PI is never charged and is clutter).

### Fixed (payment intent) — 2026-08-13, owner-authorised, measured live

The owner asked for the client-supplied key, so it shipped. The browser mints
**one UUID per top-up attempt**, holds it in a ref, and resends it on every
retry of that same attempt; it is retired on success and on close, so the next
top-up is a new attempt. Route takes it as an optional zod `uuid()`
(`/api/billing/topup/intent`), and the key is

```
topup-${userId}-${attemptKey}-${cents}-${savedPaymentMethodId ?? "new"}
```

Every segment is load-bearing:

- `userId` — namespaced, so a guessed key cannot reach another user's intent;
- `attemptKey` — the only part that makes a *retry* a replay;
- `cents` and the payment-method slot — because Stripe **400s** a key replayed
  with different params (`StripeIdempotencyError`). Without them, editing the
  amount in the open sheet and resubmitting would hard-fail on a money path
  instead of buying the new amount. Measured: with them, the edit mints a
  distinct intent and does not 400.

**The second bug, found only by charging a real test card.** An idempotent
create-*replay* returns the **cached create response**, so `pi.status` still
reads `requires_confirmation` long after the intent succeeded. The old code
then blindly re-confirmed, Stripe threw `payment_intent_unexpected_state`, and
the catch mapped it to `CardDeclinedError` + `markTopupStatus(pi.id, "failed")`
— a **decline shown to a user whose card had just been charged**, with the
top-up row flipped to `failed`. (The webhook credits off the event regardless of
row status, so no money was lost — but the user was told the opposite of the
truth.) `isUnexpectedStateError` (`stripe.ts:51`) now re-reads the live intent
and returns its real status.

`paymentIntents.confirm` stays **deliberately unkeyed** — it is the operation
whose *current* server-side state we need; a cached confirm response would
re-introduce exactly the staleness above. The guard pins that too
(`MUST_STAY_UNKEYED`), so a future "add keys everywhere" pass fails instead of
silently undoing this.

`checkout.sessions.create` was analysed and **left unkeyed on purpose**: an
abandoned Session is never charged, so a duplicate is clutter, not money, and a
24 h key would make a legitimate second checkout replay a stale URL.

**Guard: `npm run test:stripe-idempotency`** (new, in `test:guards`). Every
`.create` in `stripe.ts` must carry a written decision — keyed with a *pinned,
identity-derived* key pattern, or explicitly unkeyed with a reason — plus the
two negative decisions (`confirm` stays unkeyed; `payment_intent_unexpected_state`
stays handled). 6 decisions total. Verified non-vacuous three ways:

| Break | Result |
|---|---|
| drop the key (the pre-S1 state) | `customers.create — MUST pass an idempotencyKey` |
| swap it for `randomUUID()` (this doc's own suggestion) | `not the identity-derived one this guard pins` |
| add an undecided `setupIntents.create` | `a Stripe create with no idempotency decision recorded here` |

The second row is the point: the guard rejects the fix this document originally
recommended.

**Live-fire: `npm run test:billing:idempotency`** (new,
`scripts/billing-idempotency-livefire.mjs`) — 11 checks that drive the app's own
`createTopupPaymentIntent` against the **real Stripe test API**, because neither
of the two facts above (cached-replay status, `unexpected_state` on re-confirm)
is observable through a mock. Card entry uses the named test method
`pm_card_visa`, never a raw PAN. **Not in CI** (external dependency): it refuses
a live key outright (exit 2) and skips loudly with no test key (exit 0) — run it
before any prod deploy that touches the top-up path. Result: **11 passed, 0
failed**. Both server halves were then broken deliberately:

| Break | Result |
|---|---|
| A — drop the attempt key | `✗ 🔒 the card was charged EXACTLY ONCE — 2 charges` (+2 more) |
| B — stop handling `unexpected_state` | `✗ the retry does NOT throw CardDeclined at a charged user — CardDeclinedError`, `✗ 🔒 …and its row was not flipped to failed — {"status":"failed"}` |
| C1 — never retire the client key | in-sheet vitest: a second top-up replays the first attempt |
| C2 — retire it on every send | in-sheet vitest: `retires the key once a payment goes through` fails |

**Not proven.** Nothing was run in live mode. The concurrency checks race two
calls inside one process, not across replicas. The 24 h key TTL is Stripe's
documented behaviour, not something a two-minute test can observe. And break C3
showed the key-clear at the top of the `confirming` effect is **redundant** with
`resetAndClose()` as the component is wired today — it is kept as
defence-in-depth against a future path that confirms without closing, and it is
not independently covered by a test.

Green: `typecheck` (both projects), `lint`, `test:guards` (incl. the new
`test:stripe-idempotency`), `test:billing`, `test:billing:idempotency` (11/11).
**Pre-existing and
unrelated:** `test:billing:invariants` fails 4 checks on a drifted wallet
(`Xsp5ES9…`, cached 947304 vs summed 936440) left in the dev DB — identical
failures on stashed `main`.

**Everything else in the Stripe integration checked clean** — see the clean list
at the bottom.

---

# Waterfalls & N+1

Batching discipline is generally strong (132 `Promise.all` sites), which is why
these five stand out.

## W1 — Three independent awaits serialised in the hottest route in the app

**Severity: HIGH — every turn, every user**
**File: `src/app/api/chat/route.ts:107, 130, 160`**

```ts
await preloadTokenizer(settings.connection.model, turnTokenizerId);   // :107  local table
…
const byokCaps = charModel ? null : await getModelCapabilities(…);     // :130  HTTP round-trip
…
const cardOverridesTrusted = !(await isImported(userId, lineageId));  // :160  Postgres
```

None depends on another. `getModelCapabilities` is a provider HTTP call
(`unstable_cache`d, so a miss is a full remote round-trip). All three run back to
back before the composer, before the reserve, before a single token streams.

Rule `async-parallel`. This cost lands on **every message every user sends**.

### Fixed — 2026-08-13

All three now START at `:118` and are awaited where each is first needed.

**A hidden dependency made the obvious fix wrong.** Folding all three into one
`Promise.all` at the far end — the natural reading of `async-parallel` — would
have introduced a silent defect. `preloadTokenizer` resolves into
`tokenizer.ts`'s module-level `loaded` map, and `isExactTokenizer` /
`countTokens` read that map **synchronously**. So the tokenizer must be *awaited*
before the budget at `:161`, not merely started. Get it wrong and nothing throws:
the budget quietly falls back to char/4 and picks `SAFETY_MARGIN_HEURISTIC`
instead of `SAFETY_MARGIN_EXACT` — a wrong margin on every managed turn.

The shipped shape: start all three, `await Promise.all([tokenizerReady,
capsPending])` immediately before the budget, `await importedPending` at its
existing site. The `charModel` ternary is preserved so a managed turn still makes
no capabilities round-trip.

**Independence verified before editing**, not assumed:
- `getModelCapabilities(source, model)` and `isImported(userId, lineageId)` take
  only values available at `:94`; neither reads tokenizer state.
- `fetchModelMap` swallows every error into `{}` behind its own 5 s abort, and
  `preloadTokenizer` catches internally — so neither can reject.
- the sole early return in the function is at `:74`, before any of the three
  start, so there is no window for an unhandled rejection on an eager promise.

**Guard: `test:context-budget` §11.17**, four source-order assertions pinned the
same way §11.16 pins the overflow ordering — `tsc` cannot see a reorder that
moves an await past its synchronous reader. Every index comparison is written
`>= 0 &&` first, because a vanished anchor is `indexOf === -1` and would satisfy
a bare `<` vacuously. Verified non-vacuous: simulating the exact naive refactor
(tokenizer folded into the late await) fails 3 of the 4.

Green: `typecheck`, `lint`, `test:guards`, `test:context-budget` (113),
`test:inference` (189), `test:token-clamp` (36), `test:billing:fake` (19),
`test:chat-credit-gate` (7), `test:e2e:smoke` (29).

**Not measured.** The win is one round-trip removed from a three-stage chain; no
before/after latency number was taken.

---

## W2 — `getSession()` starts late on four public pages

**Severity: MEDIUM — public / shared-link pages**
**Files:**
- `src/app/(public)/c/[id]/[[...slug]]/page.tsx:197 → 207 → 222`
- `src/app/(public)/u/[handle]/page.tsx:115 → 118`
- `src/app/(public)/p/[id]/[[...slug]]/page.tsx`
- `src/app/(public)/s/[id]/[[...slug]]/page.tsx`

`c/[id]` has six sequential await stages before first byte. The clearest one:
`getSession()` sits inside the `Promise.all` at `:222`, so it does not begin
until `resolveCharacter` (`:197`) and `resolveCard` (`:207`) have both returned —
despite depending on neither. `u/[handle]:115` repeats it exactly:
`resolveProfile`, then `getSession`.

Rule `async-api-routes`: start the promise at the top, await it where the value
is needed. These are the pages that receive shared links.

**Fix.**

```ts
const sessionP = getSession();          // top of the component
const row = await resolveCharacter(id);
…
const [versions, creators, session] = await Promise.all([…, …, sessionP]);
```

One line moved, one round-trip removed, on four pages.

### Fixed — 2026-08-14

**The diff above is unsafe as written, and the reason is measured, not argued.**
`getSession()` is deliberately not `cache()`d (`current-user.ts:28` — a memo that
bleeds across requests would hand one user another's session) and it is
explicitly allowed to REJECT: the ban gate's DB read "propagates like any other
infrastructure failure — never fail-open". Meanwhile every one of these four
pages has exits between the hoist point and the await:

| Page | Exits in between |
|---|---|
| `c/[id]` | two `notFound()`, the tombstone `return`, and the canonical-slug `permanentRedirect()` — **which fires on every non-canonical shared link**, i.e. the normal case |
| `p/[id]` | four `notFound()`, the tombstone `return`, a slug redirect |
| `s/[id]` | `notFound()`, the tombstone `return`, a slug redirect |
| `u/[handle]` | one `notFound()` |

Start the promise at the top and take any of those exits, and it is left
floating. So the hoist ships as a named helper rather than a bare call:

```ts
export function prefetchSession(): ReturnType<typeof getSession> {
  const pending = getSession();
  pending.catch(() => {});   // the whole reason this is a function
  return pending;
}
```

`.catch` attaches a handler without swallowing anything — the returned promise
still rejects when awaited, on the paths that actually use the value. All four
pages now read `const sessionPending = prefetchSession();` as their first
statement and await it where the value is first needed (in the existing
`Promise.all` for `c`/`p`/`s`; before the fan-out for `u`).

**What the floating rejection actually costs — measured, because the guess was
wrong.** A temporary seam made `prefetchSession` reject, and the exit paths were
driven on a dev server:

| | `/c/…/wrong-slug` | `/c/<tombstoned>` | log |
|---|---|---|---|
| `.catch` present | 308 | 200 | clean |
| `.catch` removed | 308 | 200 | `⨯ unhandledRejection: Error: …` **once per request** |

So it is **not** a crash — Next installs its own `unhandledRejection` handler and
the server stayed up, serving correctly. What the guard buys is that a session
read failing during a redirect does not raise a phantom error that
`report-error.ts` would ship to Sentry as a page failure that did not happen.
Smaller than "the server dies", still worth one line.

**Verified end to end** with the fix in place — every page and every exit shape,
0 `unhandledRejection` in the log:

```
/c/<id>/wrong-slug 308   /c/<id> 308   /c/<tombstoned> 200
/u/<handle> 200   /u/no-such-handle 404   /p/<junk> 404   /s/<junk> 404
```

**The "minor" note about `viewContext` is wrong — deliberately not done.**
`recordView(…, await viewContext(viewerId))` inside a `Promise.all` array does
block the array literal, but `viewContext` (`community/views.ts:68`) is
`await headers()` plus two synchronous reads. `headers()` resolves out of
request-scoped async storage; it is not I/O. The cost of the inline await is one
microtask before `recordView` starts, not a round-trip. Hoisting it would be
churn on three lines for no measurable win.

**Guard: `npm run test:session-prefetch`** (new, in `test:guards`). Three of the
four ways to undo this are invisible to `tsc` *and* to a passing page render:

| Break | Result |
|---|---|
| drop the `.catch` | `MUST attach a rejection handler to the started promise` |
| make the helper `async` + `await` (still typechecks, still returns a Promise, silently serial again) | `must NOT await… restores exactly the serialisation W2 removed` |
| a page goes back to an inline `getSession()` | `calls getSession() directly. That is the serial read W2 removed` |
| a page hand-rolls `const x = getSession()` without the helper | `hand-rolled unguarded hoist; call prefetchSession() so it carries the .catch` |

All four verified to fail, then restored (7 invariants upheld). A *new* public
page is not required to prefetch — many have no exits to worry about — but the
last check stops one from hand-rolling the unguarded version.

**Not proven / not done.**

- **The win is not benchmarked.** `getSession` is 1–2 DB round-trips (the Better
  Auth session read, then the ban PK lookup) now overlapping the page's own
  resolves instead of following them. Reasoned from the call graph; no
  before/after timing was taken, and dev-server numbers would not be meaningful.
- Verification pitfall worth recording: `: > logfile` while the server holds the
  fd leaves NUL padding, and `grep -c` then silently returns nothing rather than
  `0`. The first Case B run read as "no unhandled rejection" for that reason
  alone. Re-run against a fresh log, or `tr -d '\0'` first.

Green: `typecheck` (both projects), `lint`, `test:guards`.

---

## W3 — Remix provenance issues two queries per row, sequentially

**Severity: HIGH — Discover path**
**File: `src/lib/community/remix.ts:257–261`, via `resolveEdge` at `:182`**

The row fetch is properly batched — one `= ANY($1::text[])` with a comment
explaining why. Then the loop undoes it:

```ts
for (const r of rows) {
  const source = await resolveEdge(r);   // → getVersionCardId, then getCard
  if (source) out.set(r.child, source);
}
```

That's **2N sequential round-trips** on a function the code itself documents as
being called with "the whole live catalog" from Discover.

### Fixed — 2026-08-13

**The doc's advice was one query too many.** It proposed three round-trips (batch
the version ids, batch the cards, assemble). But the `(public_id, seq)` pair the
version lookup needs is a COLUMN of the row already being fetched — so both
halves are joins, not second queries. `remix.ts:188` adds them to the existing
statement:

```
inner join published_character_version on (pcv.public_id = cr.source_public_id
                                       and pcv.seq       = cr.source_version_seq)
inner join character_card              on cc.card_id     = pcv.card_id
```

**1 + 2N queries → 1.** `resolveEdge` is gone; the loop is pure assembly through
a new pure `toRemixSource` (`card` is jsonb, so it still goes through
`parseStoredCard` — rule 4). `remixSourceForLineage` runs the same two joins, so
the resolution is spelled ONCE (rule 3): `pinnedVersion` / `pinnedCard` /
`edgeColumns` are shared constants, not a second hand-written copy.

**Semantics preserved deliberately.** Both joins are INNER, which is the same
drop the per-row resolver did (`if (!cardId) return null`). Neither carries a
liveness predicate — the old call passed `includeRemoved: true`, because a
tombstoned original must keep naming itself in a chain (§1.3). A liveness filter
creeping into either join would fail silently: the map would just be smaller.

**EXPLAINed at scale** (rule 14 — `db:explain` clones ONE table, so a 4-table
fixture was built by hand: 200k catalog rows, 40k remixes, 200k version rows,
200k cards, all indexes cloned). Both new joins are index scans on their PKs
(`published_character_version_public_id_seq_pk`, `character_card_pkey`). Cost of
adding them: **+0.1 ms at a 500-id batch, +10 ms at 5000**, against the ~1000
sequential single-row round-trips they replace. Two honest caveats: the
per-row lookups measured 0.017 ms + 0.013 ms of *server* time each, so the real
saving is round-trip latency, which this fixture cannot measure; and the plan
carries a **pre-existing** `Seq Scan on character_remix` (the planner hash-joins
the whole 40k-row table rather than probing `character_remix_pkey` per id) —
present in the OLD shape too, unchanged by this fix, and worth its own look if
the remix table grows.

**Guard: `test:character-remix` §9**, which drives `remixSourcesFor` DIRECTLY
rather than through HTML — Discover STACKS a remix under its parent's card, so a
second child's badge never renders as its own tile and the batch path has no
honest HTML surface. The suite now runs under `ts-register` (the pattern
`community-removal-tests.mjs` already uses) so it can import `remix.ts`.

The fixture is what makes it non-vacuous: two of the three children are remixes
of the **same** original at **different** pinned versions (seq 1 → `Astrid N`,
seq 2 → `Astrid N Reborn`), and the third is a remix of a remix. Verified by
breaking the code three ways and re-running:

| Break | Result |
|---|---|
| version join forgets `seq` (pins v1 always) | 4 fail — the sibling names v1 |
| `isNull(parentCatalog.removedAt)` added to the where | the §1.3 tombstone check fails |
| map keyed by `sourcePublicId` instead of `child` | 13 fail |

Green: `typecheck`, `lint`, `test:guards`, `test:character-remix` (63),
`test:character-publish` (108).

**Not proven.** No before/after latency was taken against a real network hop —
the win is 2N round-trips removed, reasoned from the plan, not profiled. The
`lineageAncestors` chain walk is still one query per hop and was left alone: it
is depth-capped at 12, each hop genuinely depends on the previous one, and real
chains are one or two long. `test:db-residue` fails on this machine, from
`charlore-*` / `reroll-repro-user` rows that predate this change.

---

## W4 — Lorebook ownership check queries per id, then queries them all anyway

**Severity: MEDIUM**
**File: `src/lib/lorebooks/lorebooks.ts:436`**

```ts
const wanted = [...new Set(lorebookIds)];
for (const id of wanted) await ownedBook(userId, id);   // N sequential SELECT … LIMIT 1
const owned = await db.select({ id: lorebook.id })
  .from(lorebook).where(eq(lorebook.userId, userId));   // ← the same information, in one query
const ownedIds = owned.map((o) => o.id);
```

Not just N+1 — **entirely redundant with the query two lines below it.**

**Fix.** Move the `ownedIds` query up, then:

```ts
const missing = wanted.find((id) => !ownedIds.includes(id));
if (missing) throw new LorebookError(404, "Lorebook not found");
```

N queries become zero extra. Keep the 404 semantics identical — `ownedBook`
throws `LorebookError(404)` today and callers depend on it.

### Fixed — 2026-08-14

Took the fix one rung further than the advice above. The doc says "move the
`ownedIds` query up and check membership against it" — but that query fetches
**every book the user owns**, and its only consumer is a `DELETE` that already
narrows to one character's handful of rows. So:

- **ownership** is one query over the *wanted* ids only
  (`WHERE user_id = $1 AND id IN (…)`), and a short row count is the 404 — the
  same `LorebookError(404, "Lorebook not found")` the loop threw, because callers
  depend on it. `wanted` is the editor's selection, a handful, so `inArray` is
  correct here: the list is bounded by the UI, not by data.
- **the delete** keeps its ownership scoping but takes it from an
  **owned-parent subquery** (the CLAUDE.md rule-6 shape for a child table)
  instead of a fetched id list.

Net: N+1 sequential selects plus a whole-library read become **one** bounded
query, and the delete stops depending on the size of the user's library at all.

**Run, not just typechecked** (rule 15). Generated SQL:

```sql
select "id" from "lorebook" where ("lorebook"."user_id" = $1 and "lorebook"."id" in ($2, $3, $4))

delete from "lorebook_character"
 where ("lorebook_character"."character_id" = $1
        and "lorebook_character"."lorebook_id" in (select "id" from "lorebook" where "lorebook"."user_id" = $2))
```

**EXPLAINed at 200 k rows** on a hand-built two-table fixture with the real
indexes (`db:explain` clones only one table, so it cannot do this shape):

| Query | Plan |
|---|---|
| ownership | `BitmapAnd` of `lorebook_user_idx` + `lorebook_pkey` — 0.061 ms |
| delete | `Bitmap Index Scan on lorebook_character_pkey (character_id = …)` → 5 rows, then a **Memoized PK lookup** per row for the subquery — 0.048 ms |

No sequential scan in either. The subquery never materialises: the PK prefix
`character_id` narrows first, and ownership becomes a per-row index probe.

**Verified `npm run test:character-lorebook`, 40 passed.** Break-tested:

| Break | Result |
|---|---|
| drop the ownership 404 | `✗ B cannot attach A's book (404)` |
| drop the delete's owned-parent scoping | **passed 37/37 — a coverage hole, see below** |

**The second break exposed an untested defence, now covered.** Removing the
delete's ownership scoping left every existing check green, because no test ever
produced a junction row pointing at *another* user's book. Three checks were
added to §6 of the suite to build that state and assert A's edit leaves it
alone; the same break now fails with
`✗ A's lore edit does NOT delete B's junction row` (39/40).

**Not proven / not done.**

- The timings above are a local Postgres on a synthetic fixture, not production.
  What the EXPLAIN establishes is the *plan shape* (no seq scan, no
  library-sized read), which is the durable claim; the millisecond numbers are
  not.
- `ownedBook` is unchanged and still used by the other lorebook mutations; only
  this function stopped calling it in a loop.
- **L1 below was found, not fixed** — it is a separate defect and gets its own
  pass.

Green: `typecheck` (both projects), `lint`, `test:guards`,
`test:character-lorebook` (40), `test:lorebooks` (10), `test:lorebook-store` (14).

---

## W5 — Blob purge deletes one hash at a time

**Severity: LOW — removal path**
**File: `src/lib/community/published-images.ts:431`**

```ts
const urls = await purgeImageCache(unique);              // correctly batched
for (const hash of unique) await deleteBlobIfUnreferenced(hash);   // not
```

Each iteration is a reference-count query plus an R2 delete. A moderation cascade
over a large gallery walks this serially, and the function is documented as never
allowed to throw, so a slow R2 just extends the removal.

**Fix.** `await Promise.allSettled(unique.map(deleteBlobIfUnreferenced));` —
preserves the never-throws contract.

### Fixed — 2026-08-14

As written (wrapped in a lambda so the array index isn't passed as a second arg).
A slow R2 now widens the removal instead of lengthening it.

---

# Bundle

## D1 — `usehooks-ts` is a barrel import in seventeen client files

**Severity: LOW — one-line fix**
**Files:** `chat/[id]/character-sheet.tsx`, `chat/[id]/chat-image-mode.tsx`,
`chat/[id]/message-row.tsx`, `components/app-theme-shell.tsx`,
`components/memory-drawer.tsx`, `components/token-count.tsx`,
`components/ui/confirm-dialog.tsx`, `components/model-picker-dialog.tsx`,
`components/ui/image-lightbox.tsx`, `components/ui/modal.tsx`,
`components/discover/discover-feed.tsx`, `components/discover/character-peek.tsx`,
`components/images/image-settings.tsx`, `components/images/image-studio.tsx`,
`components/community/reaction-bar.tsx`, `components/community/share-sheet.tsx`,
`lib/hooks/use-nsfw-gate.ts`

Every one imports a single tiny hook (`useIsClient`, `useLocalStorage`,
`useSessionStorage`, `useMediaQuery`) through the package index, which re-exports
the whole library. `next.config.mjs` sets no `optimizePackageImports`, and
`usehooks-ts` is **not** in Next's built-in default list the way `lucide-react`
is. Rule `bundle-barrel-imports`.

**Fix.** In `next.config.mjs`:

```js
experimental: {
  proxyClientMaxBodySize: "24mb",
  optimizePackageImports: ["usehooks-ts"],
},
```

Zero call sites change. (`lucide-react`, imported in 61 client files, is already
covered by Next's default list — no action needed.)

### Fixed — 2026-08-14 (config accepted, effect UNMEASURED)

Added to `experimental` in `next.config.mjs`; a dev boot lists it under
"Experiments" with no "Unrecognized key" warning, so Next took it. The bundle
delta was **not** measured — the finding didn't measure one either. If it matters,
measure before and after rather than trusting the flag.

---

## D2 — One `next/dynamic` across two hundred client components

**Severity: MEDIUM**
**Only occurrence: `src/app/chat/[id]/chat-panel.tsx:9`**

Heavy, conditionally-opened UI ships in the entry chunk regardless:

| Component | Lines | Opens on |
|---|---|---|
| `components/images/image-studio.tsx` | 1057 | studio entry |
| `components/memory-drawer.tsx` | 1036 | drawer toggle |
| `components/community/character-publish-flow.tsx` | 716 | publish button |
| `app/chat/[id]/publish-chat.tsx` | 700 | publish button |
| `components/model-picker-dialog.tsx` | — | ⌘K / picker |

None renders until a user opens a drawer, dialog, or flow.

**Fix.** `next/dynamic` with `ssr: false` on the five, following the pattern
already in `chat-panel.tsx`. Optionally `bundle-preload` on hover/focus of the
trigger.

**Leave alone:** `components/message-content.tsx` pulls `react-markdown` +
`remark-gfm` + `rehype-raw` + `rehype-sanitize` into the chat bundle, but it is
load-bearing on first paint. Deferring it would trade bundle size for a visible
transcript flash.

---

# Structural

## X1 — God components, against the repo's own stated rule

**Severity: LOW — debt, not defect**
**Rule: `CLAUDE.md` §"Building a feature" — "match conventions … no god components"**

| File | Lines |
|---|---|
| `app/(public)/c/[id]/[[...slug]]/page.tsx` | 1753 |
| `app/chat/[id]/chat-panel.tsx` | 1119 |
| `components/images/image-studio.tsx` | 1057 |
| `components/memory-drawer.tsx` | 1036 |
| `components/app-nav.tsx` | 912 |
| `app/chat/[id]/chat-image-mode.tsx` | 847 |
| `components/images/image-library.tsx` | 812 |

`c/[id]/page.tsx` holds the page, the lightbox view (`ImageLightbox`, `:1347`),
the tombstone view (`TombstonedCharacter`, `:1696`), and nine presentational
helpers. The lightbox is already a distinct component in everything but filename
— it has its own `Promise.all`, its own `recordView`, its own return.

Worth pairing with `architecture-compound-components`: at this size the tell is
usually a growing set of boolean props deciding which of several components the
file is being asked to be.

---

## X2 — The four LLM-spending routes have no rate limit

**Severity: MEDIUM — availability**
**Routes with no limiter:**
- `src/app/api/chat/route.ts`
- `src/app/api/tasks/generate/route.ts`
- `src/app/api/studio/turns/[turnId]/images/route.ts`
- `src/app/api/characters/[id]/sections/[key]/reroll/route.ts`

16 routes import the rate limiter; 13 of them are cheap community actions
(reactions, favourites, comments, reports). The four that call a paid model are
not among them. (`/api/images/generate` is the one spend route that *is*
limited.)

The wallet reserve caps what a burst **costs**, not how much of the box it
occupies. Image generation already recognised this and added a semaphore
(`src/lib/images/concurrency.ts`, cap 16 via `CHAR_IMAGE_MAX_CONCURRENT`). Chat
has no equivalent, and each concurrent turn holds a tokenizer, a composed prompt,
and an open upstream stream — on an 8 GB production host.

**Fix.** A per-user in-flight cap on `/api/chat`, modelled directly on
`images/concurrency.ts`. Cheaper than a rate limiter and closer to the actual
constraint. If it ships as a new env knob, fragility rule 2 applies (`numEnv`,
not `Number(process.env.X)`) and the `secrets-ship-with-validation` convention
means a `check:env` rule alongside it.

### The headline was WRONG — all four routes ARE rate limited

The scan grepped for a limiter import **in the route file**. All four call theirs
one layer down, where every other gate for that flow lives:

| Route | Limiter | Bucket |
|---|---|---|
| `/api/chat` | `prepare-chat-turn.ts:152` → `checkChatRateLimit` | `chat` (30/min, 2000/day; 2FA-satisfied admins exempt) |
| `/api/tasks/generate` | `task-executor.ts:289` → `checkTaskRateLimit` | `llm_task` |
| `/api/characters/[id]/sections/[key]/reroll` | same executor (`rerollSection` → `runTask`) | `llm_task` |
| `/api/studio/turns/[turnId]/images` | `generateStudioTurnImage` → `generateImage` | `image_generate` **+ the image semaphore** |

So the studio route was never unguarded — it inherits the image cap the finding
holds up as the good example. The finding's own *Fix* paragraph is the part that
was real: no route had a **concurrency** cap, and concurrency, not rate, is what
the box's memory pays for.

### Fixed — 2026-08-14, verified live against a running server

Shipped as the missing cap, not a second rate limiter:

- **`src/lib/slot-pool.ts`** — the counter, extracted from
  `images/concurrency.ts` rather than copied (rule 3). Release is idempotent,
  `cap <= 0` disables, and the cap is re-read on every acquire so a knob change
  needs no restart. `images/concurrency.ts` now uses it; behaviour and API
  unchanged.
- **`src/lib/inference/chat-concurrency.ts`** — `CHAR_CHAT_MAX_CONCURRENT`
  (`numEnv`, default **64**), `Retry-After: 10`. Per-PROCESS, like the image cap.
  64 is deliberately generous and, unlike the image cap's 16, **not** backed by a
  measured per-turn footprint — a turn is serial per user, so it means 64 people
  mid-generation; lower it after watching real RSS.
- **`src/app/api/chat/route.ts`** — the turn body became `runTurn()`, wrapped by
  a `POST` that takes the slot FIRST (before the reserve, so a refused turn
  leaves no wallet hold) and releases it in a `finally` for every non-streaming
  exit. A streaming turn hands the slot to the pump via `claimSlot()`.
- **`src/lib/inference/pump.ts`** — new `onStreamEnd` option, called once on
  every termination path (normal, transport error, bodyless upstream, client
  disconnect) and **before** persist + close: releasing after close would race a
  client that starts its next turn the instant the stream ends.

Not a `check:env` rule: this is a tuning knob, not a credential, and it follows
the precedent of `CHAR_IMAGE_MAX_CONCURRENT` — documented in
`.env.production.example`, forwarded in `docker-compose.prod.yml` (the
`env-contract` vitest guard fails if it is documented but not forwarded).

**Tests.** `src/lib/slot-pool.test.ts` (pool semantics incl. the
double-release-frees-one case and the `numEnv` garbage-value fallback);
`npm run test:pump` (+4: `onStreamEnd` fires exactly once on all three exit
paths, and before persist); `npm run test:billing` TEST 7b (HTTP, nightly —
server booted at cap 1, three parallel turns).

**Measured, not argued.** A live probe against `next dev` with
`CHAR_CHAT_MAX_CONCURRENT=1`, `CHAR_FAKE_INFERENCE=1` and a 2 s fake stream:

```
wave: [{s:503, ms:103, code:"busy"}, {s:503, ms:114, code:"busy"}, {s:200, ms:2376}]
```

Exactly one seated; the other two refused in ~110 ms — i.e. before the model
call, so no reserve and no charge — with `Retry-After`. A turn after the wave was
seated again (streaming release), and a turn after a 400 was too (the
early-return release). The probe was a scratch script, not a committed suite;
what it proves is covered in CI by the three suites above.

---

## X3 — The dev OOM guard is dead code under Turbopack

**Severity: LOW**
**File: `next.config.mjs` — the `webpack(config, { dev })` hook**

Sixteen lines of carefully-reasoned comment set
`config.cache.maxMemoryGenerations = 1` to stop a 6.7 GB dev crash. Next 16 runs
`next dev` on **Turbopack** by default, and the `webpack()` hook is never invoked
unless `--webpack` is passed. `npm run dev` is `next dev -H 127.0.0.1` — no flag.

Not a bug today (the OOM was webpack's). It becomes one the moment someone reads
the comment and believes the guard is active.

**Fix.** One sentence in the comment: *applies only to `next dev --webpack`.*

### Fixed — 2026-08-14

The comment now opens with the scope (Turbopack is the default; the hook is never
called without `--webpack`), so the guard can't be misread as live. Code
unchanged — it is still correct for anyone who falls back to webpack.

---

## L1 — `createLorebook` / `updateLorebook` link character ids they never verify

**Severity: LOW — no data leak, but an unvalidated cross-user write**
**File: `src/lib/lorebooks/lorebooks.ts:250` and `:281`**
*Found 2026-08-14 while fixing W4, by break-testing the defence W4 preserves.*

Both mutations hand `input.characterIds` straight to `setCharacterLinks`, which
inserts `(lorebook_id, character_id)` rows. **Neither checks that the caller owns
those characters**, and `lorebook_character` has a foreign key on `lorebook_id`
only — nothing on `character_id`. Every other write in this file is
`userId`-scoped; these two are the exception.

So user B can create a lorebook with `characterIds: [<A's characterId>]` and
land a junction row pointing at A's character. Reachable through the normal API;
the W4 test suite now does exactly this as a fixture.

**What it is NOT.** Both read paths — `lorebooksForCharacter` (the inference
path) and `lorebookIdsForCharacter` (the editor) — join through
`lorebook.userId = $viewer`, so **B's book is never injected into A's chat and
never shown to A**. Verified: `A never sees B's book on A's character` passes.
There is no content leak and no oracle; B learns nothing from the write.

What it does buy B is a junk row in A's namespace, and it is the reason
`setLorebookLinksForCharacter`'s delete must stay ownership-scoped — without
that scope, A's own lore edit would silently delete B's row (W4's second break).
The defence works; the write that makes it necessary shouldn't be possible.

**Fix.** Validate ownership of `characterIds` in both mutations before linking,
the way `setLorebookLinksForCharacter` now validates book ids — one query over
the requested ids scoped by `userId`, short count → 404. Then add the
cross-user rejection to `test:character-lorebook` beside the existing checks.
Consider a `character_id` foreign key as the data-layer backstop.

### Fixed — 2026-08-14

`assertOwnedCharacters()` (`lorebooks.ts`) is the mirror of the book-side check
W4 introduced: one bounded `inArray` over `character_lineage` scoped by
`userId`, short count → `LorebookError(404)`. Called by `createLorebook`
**before the insert** (a rejected link must not leave a half-created book) and by
`updateLorebook` before the update. No FK added — the check is at the same layer
as every other ownership rule in this file, and a constraint would not know
*whose* character it is anyway.

**The test fixture had to invert.** `test:character-lorebook` used the L1 hole
itself to produce the cross-user junction row it needed for W4's
"A's lore edit does NOT delete B's row" check. That row is no longer reachable
through the API, so it is now planted with direct SQL — the delete's ownership
scope is defence in depth and must not rot just because the write that reached it
is closed. Added beside it: both mutations reject a foreign character id, neither
writes a row, and a positive control (A can still pre-link A's own character), so
the guard can't degrade into a blanket refusal. **44 passed.**

`test:lorebook-store` used synthetic ids (`"charA"`) that no longer validate; it
now creates real characters via `createCharacterCard`. **14 passed.**
`test:lorebooks`, `test:creator-build`, `test:short-ids` unaffected.

---

# Minor

## m1 — Array index as key on an editable list

**File: `src/app/(app)/characters/character-form-sections.tsx:273`**

Alternate greetings render `<div key={i}>` around a controlled `<Textarea>`.
Values stay correct (they're controlled), but removing greeting #1 of 3 re-binds
every surviving textarea to a different DOM node: focus, cursor position, scroll
offset and IME composition all jump to the wrong row.

**Fix.** Give each greeting a stable id when it's added, key on that. (Other
`key={i}` sites in the repo are read-only lists — fine as-is.)

### Fixed — 2026-08-14, reproduced in a real browser both ways

The wire shape stays a bare `string[]` (that's what the card stores), so the ids
live in the component: `useState` seeded from the current rows, realigned during
render when `greetings` is replaced from outside (form load, revert) or grown by
Add, and spliced explicitly on remove — dropping the *trailing* id would hand the
removed row's key to a survivor, which is the bug itself.

**Measured** against the real editor (`/characters/<id>/edit`, seeded character
with three greetings). Each textarea was tagged with a `data-probe` attribute and
a caret set at offset 4 in row 3, then row 1 was removed:

| | surviving rows after removing #1 |
|---|---|
| `key={i}` (before) | `[{probe:0, "BRAVO two", sel:9}, {probe:1, "CHARLIE three", sel:13}]` |
| stable ids (after) | `[{probe:1, "BRAVO two", sel:0}, {probe:2, "CHARLIE three", sel:4}]` |

Before, the DOM node that had held "ALPHA one" (`probe:0`) is reused to render
"BRAVO two" and the caret is gone — that re-binding IS the focus/cursor/IME jump.
After, each surviving row keeps its own node and row 3 keeps its caret at 4.
Add-then-remove-middle also holds: a new row takes a fresh id, and removing the
middle row leaves the other three nodes untouched. No console errors.

**One sibling left alone:** `admin/prompts/[task]/prompt-detail-view.tsx:259`
(fallback models) is also an editable removable list on `key={i}`, but its rows
are `<Select>`s — no caret, no composition, and the value is controlled, so the
symptom is at most a focus ring moving. Not worth the state.

## m2 — Fifty-five bare `db.select()` calls

**Files:** `lib/studio/`, `lib/memory/`, `lib/chat/`, `lib/personas/`,
`lib/lorebooks/`, `lib/images/`

`SELECT *` over-fetches now and widens silently later: add a column to
`chat_memory_entity` and all of these start hauling it across the wire and into
serialised RSC props (`server-serialization`). Naming columns also turns a
dropped column into a compile error instead of a runtime `undefined`.

Not worth a sweep — fix opportunistically, and prefer explicit columns in new code.

## m3 — Grid images without `loading="lazy"`

**Files:** `chat/[id]/chat-image-mode.tsx:790`, `chat/[id]/publish-chat.tsx:696`,
`components/studio/studio-character-picker.tsx:115`

The sibling grids in `chat/[id]/gallery-panel.tsx:259` and
`chat/[id]/chat-header.tsx:153` already set it. **No CLS risk** — every `<img>`
in the repo sits in an explicitly sized container. Purely the off-screen fetch.

**Fixed — 2026-08-14.** All three now match their siblings.

---

# Checked and clean

Things a scan like this usually finds, that this codebase does not have.

- **Stripe, everything except S1.** Latest API version pinned
  (`2026-05-27.dahlia`) in all three places, no `payment_method_types` anywhere,
  raw body read via `req.text()` before parse on both webhooks, signature
  verified before any wallet mutation, dynamic payment methods left on,
  `saved_payment_method_options` used correctly.
- **The NOWPayments IPN parse is safe** despite looking unguarded.
  `route.ts:55` calls `JSON.parse(rawBody)` outside a try — but
  `ipnSignature` (`nowpayments-ipn.ts:78`) returns `null` on invalid JSON, so
  `verifyIpnSignature` is false and the route 400s before reaching it. Worth a
  one-line comment noting the dependency; not a bug.
- **No derived-state-in-effect.** Every `useEffect` that calls a setter is a DOM
  subscription, an observer, or an explicit signal — and the two intentional
  exceptions (`characters/character-history.tsx:104, 113`) carry a scoped
  `eslint-disable` with a rationale.
- **No components defined inside components**, no `dangerouslySetInnerHTML`, no
  `onClick` on a non-interactive element that isn't an `aria-hidden` overlay.
- **Effect cleanup is real.** Timers cleared, streams cancelled, sequence guards
  on debounced fetches (`token-count.tsx:61`). `test:client-cleanup` is working.
- **Server/client boundary is right.** Only two `page.tsx` files are wholly
  `"use client"` (`forgot-password`, `reset-password` — both correct), no client
  layouts, `@huggingface/transformers` correctly in `serverExternalPackages` and
  dynamically imported (`lib/memory/embedder.ts:29`).
- **Body-size ceiling, security headers, sitemap caching and the Sentry build
  config** are all deliberate and documented — including why
  `proxyClientMaxBodySize` lives under `experimental`.
- **`reactCompiler: true`** is on, which is why the near-total absence of manual
  `useMemo`/`useCallback` is correct rather than an oversight.

---

# Scope & honesty

**Static reading only.** Nothing here was reproduced at runtime, no query was
EXPLAINed, no bundle was measured. Severity on W1–W5 is reasoned from call-path
shape, not from a profile — `npm run db:explain` (fragility rule 14) and a bundle
analyser would sharpen or deflate several of them.

**Not covered:**
- the 90+ files under `scripts/`
- SQL in `migrations/`
- test correctness (the suites were read for *coverage*, not for whether they
  assert the right things)
- auth and 2FA gates — they have dedicated suites (`test:2fa`) and a static route
  guard (`test:route-guard`), and were not re-derived here
- design / accessibility beyond the mechanical checks in m3 and the clean list
- `lib/prompts`, `lib/memory` and `lib/billing` were sampled at their entry
  points rather than read end to end

**Verify before acting on B1/B2** — confirm the production `TZ` and the Node
`--icu` build, since a small-icu image collapses all `toLocale*` output to
English regardless and changes the shape of the mismatch.
