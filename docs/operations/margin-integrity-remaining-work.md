# Margin integrity — everything still to do

> **Status: the code half is SHIPPED and verified; what remains is operator work,
> two data answers, and a short list of known residuals.** Written 2026-08-16 at
> the close of the verification round recorded in
> [`margin-integrity-plan.md`](margin-integrity-plan.md) §8. That plan is the
> design and the rationale; **this document is the to-do list** — configuration,
> operations, code, and tests, each with the exact command and what "done" looks
> like.
>
> Nothing here is scheduled. Work top-down: §1 item 1 is worth more than
> everything else in this file combined, and several later items are blocked on
> its data.

Companion reading: [`margin-integrity-plan.md`](margin-integrity-plan.md) (design
+ the §8 checklist), [`price-drift.md`](price-drift.md) (the incident, the gap
list G1–G10, and the §5 alarm runbook), [`billing-open-gaps.md`](billing-open-gaps.md)
(§O1/§O2/§O7/§O8, §P4), [`deployment.md`](deployment.md) §0.

---

## 0. What is already true

So nobody re-verifies it. As of 2026-08-16, on branch `margin-integrity`
(identical tree to `main`):

| Gate | State |
|---|---|
| `npm run typecheck` · `npm run lint` · `npm run test:guards` | green |
| `npm test` (vitest) | 687/687 |
| `npm run test:billing` + `test:billing:breaker` + `test:images` | green |
| `npm run ci:local` | green — 39/39 DB suites, `test:db-residue` clean |
| `npm run check:env` | 0 errors |

Proven **by execution** on the dev stack (not just by tests): the breaker chain
against the real dev catalog through the admin-editor write path; the suggested
price arriving on the alert payload; the N1 throttle collapsing a 25-alert flood
to one Discord post while a distinct model and a distinct scope both got
through; and P0's preflight semantics against a dead webhook (404 → blocks) and
an unreachable host (→ warns). Details in the plan's §8 "Verified by execution".

**Never proven on production.** Every row above is a dev or CI fact. That is the
whole of §1.

---

## 1. Operations — the ordered runbook

### OP-1 · Prove an alert reaches a human, on prod  ⟵ start here

*Closes: `price-drift.md` G1's last half · plan P0's one manual half ·
`billing-open-gaps.md` §O1.*

**Why first.** Every other item in this document is worth zero until this is
true. A guard nobody hears is not a guard.

**Why it's cheap.** `lastHeartbeatAt` starts at `0`
(`src/lib/billing/margin-watch.ts:392`), so the **first** margin-watch tick after
any boot posts a heartbeat, and the warmup is 180 s
(`src/instrumentation-node.ts:378`). Restart the app, wait ~3 minutes, and a real
message lands in the channel on its own — no synthetic anomaly needed. On top of
that, `deploy.sh` step 2/8 runs `check:discord`, which POSTs a live ping and
exits 1 on a 401/403/404, so a green deploy is already half the proof.

**Step 0 — is this code even on prod?** Prod deploys are manual, so it may not
be out there yet.

```bash
ssh -i ~/.ssh/hetzner_ed25519 root@5.78.204.241
ls -d /opt/char /srv/char 2>/dev/null        # this repo's docs reference both — find the real one
cd <that dir>
git log --oneline -1
docker compose -f docker-compose.prod.yml ps
```

If `git log` does not show `b5c825870` or later, **deploy first**
([`deployment.md`](deployment.md) §0) and come back. The deploy's step 2/8 hands
you the `check:discord` half for free.

**Step 1 — force a heartbeat.**

```bash
docker compose -f docker-compose.prod.yml restart char
sleep 200
docker compose -f docker-compose.prod.yml logs --since 10m char \
  | grep -E 'margin-watch|realized-margin|platform-cogs|payment-anomaly'
```

Expect roughly:

```
[margin-watch] enabled — every 86400s (first sweep in 180s)
[margin-watch] heartbeat posted — N model(s) checked
[realized-margin] swept N group(s) — M below policy
[platform-cogs] N day-bucket(s)
```

**Step 2 — look at the Discord channel.**

```
📊 **[production] margin watch heartbeat**
N model(s) checked · worst ratio X.XX× (…) · N priced debits in 7d
pricing fetch OK · last successful pricing read: …
below-floor groups: unknown (realized sweep hasn't reported yet)
```

`below-floor groups: unknown` on the *first* heartbeat is correct, not a bug —
the realized sweep warms up at 6 min and the heartbeat rides the 3 min tick, so
it has not reported into the process yet (fragility rule 7: never render an
unknown as a reassuring `0`). Later heartbeats carry a number.

**Step 3 — the part that is genuinely unproven.** Delivery is not receipt.
Confirm *you were notified*, not merely that the message exists:

- Discord → right-click the billing channel → **Notification Settings** → **All
  Messages**. A Discord server defaults to "Only @mentions", which makes every
  alert silent.
- Verify it reaches your phone, if that is where a weekend alert has to land.

**Done when:** a heartbeat has appeared in the channel *and* it pushed a
notification to a human. Tick the first box in the plan's §8.

---

### OP-2 · Confirm both sweeps are actually running on prod

Both loops are opt-out by env var, and `0` disables them silently — including
the R2 breaker, which rides the realized-margin tick.

```bash
npm run env:edit -- .env.production.enc     # inspect, don't guess
```

Check `CHAR_MARGIN_WATCH_INTERVAL_MS` and `CHAR_REALIZED_MARGIN_INTERVAL_MS`.
**Blank/unset is correct** — that is ON at the 24 h default. An explicit `0` is
OFF.

The log lines from OP-1 step 1 are the runtime confirmation. If
`[margin-watch] enabled` never appears, the var is `0`.

**Done when:** neither var is `0` and both log lines appear after a restart.

---

### OP-3 · Answer §6.4 — was 2026-08-14 a real cost increase?

*The cheapest question on this list and the strongest possible evidence for the
whole plan's thesis.* If the real per-call cost never moved and only the
published headline did, that is the argument for guarding on realized margin
rather than on published price.

`usage_event` records provider-reported cost per call in real columns (not
JSONB): `model` holds the **branded** id, `cost_usd` the provider figure, and
`price_known` says whether the provider actually reported it. Compare
`char-concept` either side of 2026-08-14:

```bash
docker compose -f docker-compose.prod.yml exec -T postgres psql -U char -d char -c "
  SELECT date_trunc('day', created_at)::date       AS day,
         COUNT(*)                                  AS calls,
         SUM(prompt_tokens)                        AS in_tok,
         SUM(completion_tokens)                    AS out_tok,
         ROUND(SUM(cost_usd) / NULLIF(SUM(prompt_tokens + completion_tokens), 0) * 1e6, 4)
                                                   AS usd_per_m_tok,
         COUNT(*) FILTER (WHERE NOT price_known)   AS estimated_rows
    FROM usage_event
   WHERE model = 'char-concept'
     AND created_at BETWEEN '2026-08-10' AND '2026-08-20'
   GROUP BY 1 ORDER BY 1;"
```

Read `usd_per_m_tok`, not raw cost — call volume and prompt length both move, so
only the **rate** answers the question. `estimated_rows > 0` means those days
carry table guesses rather than provider figures; exclude them or the comparison
is against our own estimate. Columns verified against the live schema
2026-08-16.

**Done when:** the answer is written into `price-drift.md` §6 G7's open question
and the plan's §8 box is ticked.

---

### OP-4 · Answer §6.8 — how small are top-ups really?

Blocks OP-5. Stripe takes ~2.9% + 30¢, which is ≈4.4% of a $2 minimum top-up —
so this decides whether payment fees are a rounding error or a real bite out of
`MARGIN_WARN`.

**Both rails use a different terminal status** — Stripe writes `succeeded`
(`src/lib/billing/stripe.ts:426,541`), NOWPayments writes `finished`
(`src/lib/billing/nowpayments.ts:502`). Filtering on `succeeded` alone silently
drops every crypto top-up:

```bash
docker compose -f docker-compose.prod.yml exec -T postgres psql -U char -d char -c "
  SELECT provider,
         COUNT(*)                                            AS topups,
         ROUND(MIN(amount_micro)  / 1e6, 2)                  AS min_usd,
         ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY amount_micro)::numeric / 1e6, 2)
                                                             AS median_usd,
         ROUND(AVG(amount_micro)  / 1e6, 2)                  AS mean_usd,
         ROUND(MAX(amount_micro)  / 1e6, 2)                  AS max_usd,
         ROUND(SUM(amount_micro)  / 1e6, 2)                  AS total_usd
    FROM payment_topup
   WHERE status IN ('succeeded', 'finished')
   GROUP BY 1 ORDER BY 1;"
```

The **median** is the number that matters — a handful of large top-ups drag the
mean above the size most transactions actually are, and it is the typical
transaction that the 30¢ fixed fee punishes. Stripe's bite on a median top-up of
$M is roughly `2.9% + 0.30/M`. Columns and statuses verified against the live
schema 2026-08-16.

**Done when:** the distribution is written into the plan §6.8 and the box ticked.

---

### OP-5 · Set the fee-aware `MARGIN_WARN`  *(blocked on OP-4)*

Today's `1.5` (`src/lib/billing/margin-policy.ts:26`) was chosen to *leave room*
for fees, not derived from them. With OP-4's distribution, compute the real
effective break-even and reset the constant. This is code — see **C9** — but the
decision is an operator one.

---

### OP-6 · Tune the guesses from one month of real data  *(plan §6.1)*

`MIN_ALERT_VOLUME_MICRO` ($1 per window,
`src/lib/billing/margin-policy.ts:37`) and the warn threshold are both starting
guesses. After a month of sweeps, look at what actually fired and what should
have. The purpose of the floor is plan §3 principle 4 — an alert that pages on
three cheap turns trains people to ignore the channel.

---

### OP-7 · Staging live-fire of the whole path

The dev equivalent is proven (plan §8 "Verified by execution"). What staging
adds is the **real scheduler**, the **real Discord channel**, and a **real
multi-container boot** — the three things a dev script cannot fake.

1. Deploy to staging (push to `staging` auto-deploys via the self-hosted runner).
2. At `/admin/char-models`, under-price one user-facing model that is neither the
   default nor the extraction pin.
3. Seed or wait for enough priced debits that the 7-day leg clears the $1 volume
   floor and the $5/day loss floor.
4. Wait for the daily tick (or restart the container to re-arm the 6-minute
   warmup).
5. Expect in the channel: one `realized-margin-loss` **and** a separate
   `margin-breaker-tripped`. Expect the model to leave the picker and managed
   turns on it to 503 `managed_model_unavailable`.
6. Re-enable it at `/admin/char-models` — that button is also the breaker reset.
7. **Revert the price.**

Staging access needs the CF Access service token in `.env.local` plus
`npm run staging:smoke-user`.

---

### OP-8 · Standing habit — after any prod catalog edit

- Re-run `npm run check:catalog` (it is also `deploy.sh` step 3/8).
- **`npm run catalog:seed -- --force` RE-ENABLES a breaker-tripped model.** It
  runs one sweep immediately afterwards, which re-trips it if it is still
  underwater — but diff the DB doc against the YAML first, because a force seed
  also clobbers admin edits.

---

## 2. Configuration

Everything here already has a documented default; this is the verification list,
not new work.

| Var | Correct prod value | Verified by | Notes |
|---|---|---|---|
| `DISCORD_BILLING_WEBHOOK_URL` | a full webhook URL | `check:env` **errors** on blank *or* malformed when `CHAR_ENV=production` (`scripts/check-env.mjs:211-221`); `check:discord` POSTs a live ping (`scripts/discord-preflight.mjs`) | SECRET — SOPS custody. The only PUSH path an alert takes to a human |
| `CHAR_MARGIN_WATCH_INTERVAL_MS` | **blank** (= 24 h) | OP-2 | `0` = OFF |
| `CHAR_REALIZED_MARGIN_INTERVAL_MS` | **blank** (= 24 h) | OP-2 | `0` = OFF **and disables the R2 breaker** |
| `CHAR_PLATFORM_COGS_SPIKE_X` | **blank** (= 3×) | `check:env` | Needs ~5 days of history and a median over $1/day before it says anything |

**The static/live split is deliberate.** `check:env` can prove a value is
*shaped* right; only `check:discord` can prove it is *alive*. A well-formed but
deleted webhook passes the first and fails the second — verified by fault
injection during the verification round. Preflight semantics: **401/403/404 →
exit 1, blocks the deploy**; **429/5xx/network → warn, exit 0** (a vendor's bad
minute must not block a deploy).

Nothing new needs adding to `.env.production.example`, `deployment.md` §0, or
`scripts/check-env.mjs` — all three were checked and are accurate.

---

## 3. Code still to change

Ordered by value. None of these is blocking; all are honest residuals recorded
rather than hidden.

### C1 · `/admin/analytics` still shows blended margin during a promo  — size S

The R1 marker (`PROMO_FUNDED_KEY`) is now stamped on **every** debit
(`src/lib/billing/wallet.ts:275-284`), and the realized-margin sweep reports
`cashRatio` and `promoFraction` beside the blended ratio. But
`src/lib/billing/wallet-analytics.ts` (the dashboard's aggregates, lines
~273/324/347/361) never reads it — so during a campaign the admin dashboard
still *looks* ~2× on turns that brought in $0 cash. The data to split it exists
on every row; only the read is missing.

Keep the blended figure as the primary — per plan **N3** the blended ratio is
what should drive judgement, because the cash ratio inverts during every promo.
Add cash as a second column, not a replacement.

### C2 · `servedHost` is recorded only on the chat settle  — size S

P5 pinned `provider.order` for **all** managed calls
(`src/lib/inference/provider.ts:109,171`), but the served host reaches the ledger
only through the streaming chat path (`src/lib/billing/chat-billing.ts:191`,
`src/app/api/chat/route.ts:509`). The summariser, the task executor, entity
extraction and the structured screens take the pin and do not record the host.

They are low-volume and platform-paid, so this bought nothing in the shipping
slice. It becomes worth doing the first time the pin is questioned and you want
evidence from more than one surface.

### C3 · A dropped Discord POST is still indistinguishable from delivery  — size XS

`src/lib/report-error.ts:131-137` is `void fetch(...).catch(() => {})` with no
`res.ok` check, so a 429 or a 5xx reads exactly like a successful post. The N1
throttle makes *hitting* the rate limit far less likely; it does not make the
failure visible.

Compensating controls today: the deploy-time `check:discord` preflight, and the
weekly heartbeat catching a dead channel from the other side. The fix is to read
the status and `console.error` on a non-2xx — deliberately **not** to alert,
which would recurse. Already recorded honestly in `billing-open-gaps.md` §O8.

### C4 · `npm run test:billing` omits `test:billing:breaker`  — size XS

`package.json:56` chains fourteen suites and skips the breaker one. CI is fine —
`scripts/ci-db-suites.mjs:40` includes it — so this is a *local-run* footgun
only: someone touching the breaker and running `npm run test:billing` gets a
green that proves nothing about their change. Add it to the chain.

### C5 · Every alerting counter is in-process  — size M, only if the fleet grows

The heartbeat cadence (`margin-watch.ts:392`), the unresolved-below-floor
summary (`:352`), the pricing-fetch health streak, and the N1 alert throttle
(`report-error.ts:74`) all live in module state. A restart re-arms them and, on a
multi-instance fleet, the heartbeat can land on an instance that never ran the
sweep — it then honestly reports "unknown", never a false `0`.

This is correct for one app instance and is marked `ponytail:` at each site with
the upgrade path (persist a timestamp row). **Do not do this until we actually
run more than one instance.**

### C6 · Refunds are not netted from the revenue leg  — accepted bias (plan N10)

`revenueMicroSql` (`src/lib/billing/margin-sql.ts:59-62`) sums debit rows only.
A refunded turn keeps counting as revenue, so margin reads slightly *better*
than reality. Small and known; listed so nobody rediscovers it as a bug.

### C7 · Image margin is overstated by its screen cost  — accepted bias

The 2× image markup covers a moderation screen whose cost the realized sweep's
cost leg does not record (the screen is platform-paid and lives in
`usage_event`, not the ledger). Also noted in `billing-open-gaps.md` §O2.

### C8 · Stale line in `deployment.md`  — size XS

Line ~663 shows a cron using `docker compose … exec -T app`; the compose service
is **`char`** (`docker-compose.prod.yml:76`). The command as written fails.

### C9 · The fee-aware `MARGIN_WARN`  — blocked on OP-4

`src/lib/billing/margin-policy.ts:26`. See OP-5. When it changes,
`src/lib/billing/margin-policy.test.ts:22` pins the value and will fail — update
the pin in the same commit; that failure *is* the record of the decision.

---

## 4. Tests

### Before handing back any change to this area

```bash
npm run typecheck            # BOTH projects — never `npx tsc --noEmit` alone
npm run lint
npm run test:guards
npm test                     # vitest
```

### After touching anything billing- or margin-shaped

```bash
npm run test:billing         # the aggregate — see C4, it omits the breaker
npm run test:billing:breaker # run it explicitly until C4 lands
npm run test:billing:margin  # the realized sweep, executed against Postgres
npm run test:billing:promo   # R1's stamp + its replay coverage
npm run test:billing:history # P6, executed against Postgres
```

Postgres must be up (`colima start`, then the `char-postgres` container).

### Before pushing

```bash
npm run ci:local             # predicts CI; runs the single-source DB suite list
```

`scripts/ci-db-suites.mjs` **is** the list — never copy it into YAML.
`test:db-residue` runs last and fails if any suite left rows behind.

### What CI does and does not cover

| Suite | Runs |
|---|---|
| `test:billing:{wallet,margin,history,breaker,promo,…}` | every PR (DB job) |
| `test:images` — **the home of R4's live-cost assertion** | **nightly only** (`scripts/ci-http-suites.mjs:37`) |
| `test:billing:idempotency`, `test:billing:livefire` | manual / nightly — need real Stripe |

R4's assertion being nightly-only is worth knowing: a PR that lands an unmeasured
live image model goes green and fails ~24 h later.

### One-off recipes worth keeping

- **Fault-inject the alert path** — point `DISCORD_BILLING_WEBHOOK_URL` at a
  well-formed but nonexistent webhook and confirm `alertPaymentAnomaly` neither
  throws nor leaks an unhandled rejection; run `scripts/discord-preflight.mjs`
  against it and expect exit 1; against an unreachable host, expect exit 0.
- **Blind-detector check** — call `noteSweepHealth(true)` three times and expect
  `margin-watch-blind` on the **third**, not the second. Already asserted in
  `scripts/billing-catalog-tests.ts:485-487`.
- **Breaker live-fire on a real catalog** — snapshot the whole `char_catalog`
  doc row first and restore it in `finally`; the in-process catalog cache means
  a raw `UPDATE` will not be visible to `loadCharConfig` in the same process, so
  verify the revert with a direct SQL read, not through the app.
- **New query?** `npm run db:explain -- --table <t> --rows 200000 …` before it
  ships (fragility rule 14), and **run it once** — `tsc` cannot see invalid SQL
  in a `sql` template (rule 15).

---

## 5. Deliberately not doing

Recorded so the next reader does not re-derive them. Full rationale in the plan's
§5 and §6.

- **Auto-repricing off live costs.** Prices are quoted before the user commits;
  they cannot float. Drift is a signal we want to see, not smooth away.
- **Cost-plus pricing for managed chat.** Owner decision 2026-08-16 (plan §6.6):
  **no** — keep fixed, quotable branded prices. Revisit only if drift events
  become frequent enough that the repricing cadence itself is a burden.
- **A bigger safety buffer.** The 2026-08-14 event cleared a full 2× buffer in
  one step. Detection speed and repin cost are the levers, not headroom.
- **A maintained multi-host benchmark pipeline.** Re-run the survey by hand when
  the routing pin is in question.
- **A margin dashboard v2.** The gap was a *push* channel, not another page.
- **Auto-tripping internal pins or flat-price products.** Creator/build debits
  carry no model key, and disabling an internal pin takes a fail-closed product
  down platform-wide over sub-cent losses. Alert plus the `price-drift.md` §5
  runbook is the whole response there — which means `human_response_time` stays
  unbounded for those, by choice.
