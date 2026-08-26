# Margin integrity — everything still to do

> **2026-08-17 — simplified.** The margin subsystem was cut back by owner decision: the R2 auto-breaker, the daily catalog sweep (`margin-watch.ts`), price history (`provider_price_history`), the 1-day window, the trailing-median COGS baseline, the blind-streak/unresolved trackers and the promo-funded stamp were REMOVED (see git history). What runs now: the write-time price guard, the per-debit `negative-margin` / `wallet-went-negative` alerts, and ONE daily billing-watch tick (7d realized sweep + absolute $10/day platform-COGS cap + Monday heartbeat). Sections below describing removed machinery are historical.
> **Audit 2026-08-22:** ST-1 (staging deploy) and ST-2 (staging billing webhook) are DONE
> (2026-08-18) — though staging is already ~106 commits behind `main` again. ST-4 and the
> §4 knobs `CHAR_MARGIN_WATCH_INTERVAL_MS`/`CHAR_PLATFORM_COGS_SPIKE_X` are obsolete
> (breaker/margin-watch deleted); ST-3's cited `margin-watch.ts:392` is gone — the heartbeat
> is now the stateless Monday tick in `realized-margin-watch.ts`. Still-real items are
> indexed in `docs/BACKLOG.md` §3.

> **Status: the code half is SHIPPED and verified — and running NOWHERE.**
> Written 2026-08-16 at the close of the verification round recorded in
> [`margin-integrity-plan.md`](../archive/margin/margin-integrity-plan.md) §8, then re-scoped the
> same day against the real deployment state.
>
> **Staging runs `ea7a1ca69`, which predates `df6abead3` — the first margin
> commit. Zero margin-integrity code is deployed. Production has no CI/CD and
> has not been cut over at all.** Every green result below is a dev-or-CI fact.
>
> That reorders the work. The plan's "prove an alert reaches a human on prod"
> is not the first step any more, because there is no prod; **deploying to
> staging is**, and the prod cutover gets its own readiness checklist (§2) so
> that when it happens it is a checklist rather than a discovery.
>
> That plan is the design and the rationale; **this document is the to-do
> list** — critical path, config, code, tests, each with the exact command and
> what "done" looks like.

Companion reading: [`margin-integrity-plan.md`](../archive/margin/margin-integrity-plan.md) (design
+ the §8 checklist), [`price-drift.md`](price-drift.md) (the incident, the gap
list G1–G10, and the §5 alarm runbook), [`billing-open-gaps.md`](billing-open-gaps.md)
(§O1/§O2/§O7/§O8, §P4), [`deployment.md`](deployment.md) §0,
[`environment-replay-book.md`](environment-replay-book.md) (the prod cutover).

---

## 0. What is already true

So nobody re-verifies it. On branch `margin-integrity` (identical tree to
`main`), 2026-08-16:

| Gate | State |
|---|---|
| `npm run typecheck` · `npm run lint` · `npm run test:guards` | green |
| `npm test` (vitest) | 692/692 (was 687 — +5 from the flat-price drift guard) |
| `npm run test:billing:breaker` + `test:images` | green |
| `npm run test:billing` | 123/124 — **one PRE-EXISTING failure**, see the note under this table |
| `npm run ci:local` | green — 39/39 DB suites, `test:db-residue` clean |
| `npm run check:env` (staging env) | **0 errors**, 2 warnings |
| `npm run check:env` (production env) | **2 errors** — see §2 |

> **The one red gate, and why it is not ours.** `npm run test:billing` ends with
> `scripts/billing-tests.mjs`, whose *live Stripe* leg fails at
> `one-tap with the OWNER's saved card → 200 succeeded` with a 402
> `card_declined` from Stripe. Confirmed **pre-existing** by re-running that
> suite against a clean `main` (2026-08-16): it fails identically there. It is a
> real-Stripe HTTP path, which is why `ci:local` stays green — the CI list
> (`scripts/ci-db-suites.mjs`) does not include it; it is manual/nightly and
> needs live Stripe. Diagnosing the sandbox's saved-card state is its own piece
> of work and is **not done**.
>
> Second, smaller trap in that suite: re-running it back-to-back trips the
> **daily promo redemption rate limit**, which cascades into ~7 additional
> failures that are a harness artifact, not code. Give it an hour between runs,
> or read only the first failure.

Proven **by execution** on the dev stack: the breaker chain against the real dev
catalog through the admin-editor write path; the suggested price arriving on the
alert payload; the N1 throttle collapsing a 25-alert flood to one Discord post
while a distinct model and a distinct scope both got through; and P0's preflight
semantics against a dead webhook (404 → blocks) and an unreachable host
(→ warns). Details in the plan's §8 "Verified by execution".

### The 3× repricing pass is now actually complete

Two user-facing flat prices had been left behind by it — they are hand-measured
constants in code, and `catalog:reprice` only walks catalogs. Closed 2026-08-16
(`pricing-and-providers-inputs.md` §0, E-1, E-2):

| Constant | Was | Now | Multiple of measured cost |
|---|---|---|---|
| `SUGGESTION_PRICE_MICRO` | 1,400 | **2,100** | 3.05× |
| `CREATOR_BUILD_PRICE_MICRO` | 34,000 | **61,200** | 3.67× standard tier / **3.00× ultra** |

The build price is deliberately set off the **worst-case** portrait tier (owner
decision) — the tier is a per-user setting a flat price cannot see, and pricing
off the common case is exactly what had left ultra-tier users at 1.67×.

`src/lib/characters/creator-schema.test.ts` is the drift guard that makes the
next pass see them: it asserts `price ≥ measured cost × MARGIN_TARGET` (plus an
upper bound), so raising `MARGIN_TARGET` fails until both prices follow.

### Credential redundancy was fake and is now gone

`or-secondary` and `openai-main` held the **same key** as `or-primary` in every
environment — three names, one key, and `openai-main` naming OpenAI while
pointing at OpenRouter. Both are deleted from staging, production and dev
(nothing referenced them), and `scripts/check-catalog.mjs` now **exits 1** on two
credentials sharing a key under the same provider/proxy, so it cannot return.

**This removed a lie; it did not add redundancy.** There is still exactly one
OpenRouter key and therefore **still no failover anywhere** — a revocation takes
down every model at once. Fixing that is blocked on a second key
(`pricing-and-providers-inputs.md` A-1/A-2, still open); once one exists, the
fallbacks are a catalog-only edit with no code.

### What a dev force-seed proved about the seed-only trap

*Measured 2026-08-16, after `npm run catalog:seed -- --force` +
`npm run image-catalog:seed -- --force` against dev Postgres.*

The trap in ST-1 is not theoretical and it is not only about staging. **The dev
DB was two passes behind its own YAML** — every repricing and renaming edit had
landed in `data/char-models.yaml` and reached nothing:

| | dev DB before the force-seed | the YAML beside it |
|---|---|---|
| `char-prime` price | 1.2 / 2.4 (**the old 2×**) | 2.4 / 4.8 |
| every image model | 10,000 µUSD (**the old 2×**) | 15,000 µUSD |
| model display names | `Char Prime`, `Char Saga`, … | *(also stale — see below)* |

So an environment can sit at the previous house margin indefinitely while the
committed catalog says otherwise, and no gate anywhere notices: `check-catalog`
validates the FILE, and the sweeps judge the DB — nothing compares the two.
Assume **every** already-booted environment needs the explicit force-seed.

**A second, separate miss:** the legal rename pass (real model names in `name` /
`description`) had been applied to the staging and production catalogs but
**never to the dev YAML**, which still carried `Char Prime` / `Char Roleplay` /
`Char Saga`. Worth remembering that a catalog edit has FOUR files (dev, staging,
production, example) and the dev one is gitignored, so a review diff cannot show
its absence.

**A third, and the one that mattered most:** the rename pass had not really been
a rename to the *real* names at all — "Aion RP Llama 3.1 8B", "Euryale L3.3 70B"
and "Mistral Small 24B Instruct" were our own tidied-up versions, which is still
a rename. Every display name is now the publisher's own, **verbatim from
OpenRouter's `/api/v1/models`**, in all four catalogs, and
`scripts/check-catalog.mjs` WARNs when an entry's name stops matching its primary
backend's upstream name. See `pricing-and-providers-inputs.md` §B.

> **Corroboration for the build price, free.** The post-seed realized-margin
> sweep reported `creator_build` at **1.99×** over 62 real dev debits —
> 1,057,222 µUSD of COGS, i.e. **~17,052 µUSD per build**, against the 16,665
> hand-measured on 2026-08-12. The measurement the new 61,200 price rests on
> holds up against real ledger data. (Those 62 debits were charged at the old
> 34,000; at 61,200 the same group reads ~3.59×.)

### Where the code actually runs

| Environment | State | Verified how |
|---|---|---|
| dev | current | local |
| **staging** | **live and healthy**, `ea7a1ca69` — **67 commits behind**, predates every margin commit | `GET https://staging.char.chat/api/health` → `{"status":"ok","db":true,"version":"ea7a1ca69b53"}` |
| **production** | **not cut over** — no CI/CD, env file still a template | `check:env` against `.env.production.enc` → 2 errors, localhost origin, test Stripe key |

**Nothing in this delivery has ever run outside a dev machine or CI.** Every
claim about it holding up under a real scheduler, a real Discord channel, and a
real multi-container boot is currently untested.

---

## 1. The critical path — staging

Do these in order. ST-1 gates everything else.

### ST-1 · Deploy the 67-commit backlog to staging

Staging auto-deploys on push to the `staging` branch via the self-hosted
runner. The gap spans far more than margin integrity — chat concurrency slots,
lorebook ownership fixes, the studio slices, the creator v2 work — so treat it
as a real release, not a fast-forward.

```bash
git checkout staging
git merge margin-integrity          # or main — identical tree
npm run ci:local                    # predict CI before the runner does
git push origin staging             # this IS the deploy trigger
```

Then watch it land and confirm the new SHA is serving:

```bash
set -a; . ./.env.local; set +a      # CF Access service token
curl -s -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
        -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
        https://staging.char.chat/api/health
```

**Done when:** `version` in that payload is the new SHA and `db` is `true`.

> Watch for migrations in the gap — the backlog includes migration `0052`
> (`provider_price_history`) among others. `deploy.sh`'s rehearsal step runs
> them against a restored backup first; the auto-deploy path should be watched
> the first time after a gap this size.

> **⚠ A catalog change in the YAML does NOT reach an already-deployed
> environment.** Learned the hard way on 2026-08-16: two staging deploys went
> red for a fix that was already committed. `char_catalog` in Postgres is the
> source of truth; `data/char-models.<env>.enc.yaml` is **seed-only**
> (`seedCatalogIfAbsent` writes it only when the doc is ABSENT). `deploy.sh`
> syncs the YAML into the `char-data` volume, and past first boot **nothing
> reads it again**. Pushing a catalog change to a live environment is an
> explicit operator step:
>
> ```bash
> # 1. DIFF FIRST — a force seed clobbers admin edits, which live only in the DB
> docker exec <env>-postgres psql -U char -d char -t -c \
>   "SELECT jsonb_agg(m->>'id') FROM char_catalog, jsonb_array_elements(data->'catalog') m WHERE id='global';"
> # 2. then reimport, with THAT ENV's CHAR_SECRETS_KEY
> npm run catalog:seed -- --force
> ```
>
> **Use `CHAR_SECRETS_KEY` specifically, not `BETTER_AUTH_SECRET`.** The
> credentials block is re-encrypted on write and `secret-box` prefers
> `CHAR_SECRETS_KEY`; seeding with the other one leaves a catalog the app cannot
> decrypt. (A `grep -E '^(CHAR_SECRETS_KEY|BETTER_AUTH_SECRET)='` picks whichever
> comes FIRST IN THE FILE, which is the wrong one — grep does not order by
> pattern. That is exactly how it was got wrong.)
>
> Bonus: `--force` runs one realized-margin sweep immediately after importing
> (plan N2), so this doubles as a live exercise of the R2 breaker path.

### ST-2 · Give staging a billing webhook

**Staging currently has none.** `check:env` only *warns* about that on staging
(it is an ERROR solely when `CHAR_ENV=production`), so nothing will complain —
the alert channel is just silently off. Which is precisely the failure mode P0
exists to prevent, one environment down.

`DISCORD_OPS_WEBHOOK_URL` is already set on staging, so this is a second webhook
in a second channel, not new plumbing. Keep billing and ops separate — different
urgency, different notification settings.

```bash
npm run env:edit -- .env.staging.enc     # add DISCORD_BILLING_WEBHOOK_URL
npm run check:discord -- .env.staging.enc  # POSTs a real ping; must print ✓
```

Every message is stamped `[staging]` by `CHAR_ENV`, so it can never be mistaken
for a production alert.

**Done when:** `check:discord` prints `✓ webhook accepted the ping` and the
ping is visible in the channel.

### ST-3 · Prove the alert path on staging

*The staging stand-in for plan P0 / `price-drift.md` G1. Not a substitute for
doing it on prod later — but it is the only place it can be proven today, and
it de-risks the cutover.*

`lastHeartbeatAt` starts at `0` (`src/lib/billing/margin-watch.ts:392`) and the
warmup is 180 s (`src/instrumentation-node.ts:378`), so the **first**
margin-watch tick after any boot posts a heartbeat. A restart is enough — no
synthetic anomaly needed.

On the host. **There is no `docker-compose.staging.yml`** — staging runs the
*same* `docker-compose.prod.yml`, isolated by `COMPOSE_PROJECT_NAME=char-staging`
(from `.env.staging.enc`) and `CHAR_HTTP_PORT=3001`. Both stacks share one
daemon on `5.78.204.241`, so **the `-p` flag is what keeps you off production** —
omit it and you are driving the wrong stack:

```bash
DC="docker compose -f docker-compose.prod.yml -p char-staging"
$DC ps                       # confirm you're on staging before touching anything
$DC restart char
sleep 200
$DC logs --since 10m char \
  | grep -E 'margin-watch|realized-margin|platform-cogs|payment-anomaly'
```

Expect:

```
[margin-watch] enabled — every 86400s (first sweep in 180s)
[margin-watch] heartbeat posted — N model(s) checked
[realized-margin] swept N group(s) — M below policy
[platform-cogs] N day-bucket(s)
```

Then in the channel:

```
📊 **[staging] margin watch heartbeat**
N model(s) checked · worst ratio X.XX× (…) · N priced debits in 7d
pricing fetch OK · last successful pricing read: …
below-floor groups: unknown (realized sweep hasn't reported yet)
```

`below-floor groups: unknown` on the *first* heartbeat is correct, not a bug —
the realized sweep warms up at 6 min and the heartbeat rides the 3 min tick, so
it has not reported into the process yet (fragility rule 7: never render an
unknown as a reassuring `0`).

**Done when:** the heartbeat is in the channel **and** it pushed a notification
to a human. Discord defaults a channel to "Only @mentions" — set it to **All
Messages**, or every alert is silent. That last half is the entire point.

### ST-4 · Breaker live-fire on staging

What staging adds over the proven dev run: the **real scheduler**, the **real
Discord channel**, and a **real multi-container boot** — the three things a dev
script cannot fake.

1. `/admin/char-models` → under-price one user-facing model that is neither the
   default nor the extraction pin.
2. Ensure the 7-day leg clears both floors: $1 volume (`MIN_ALERT_VOLUME_MICRO`)
   and $5/day of loss (`BREAKER_LOSS_FLOOR_MICRO_PER_DAY`). Seed traffic or wait.
3. Restart the container to re-arm the 6-minute warmup, or wait for the daily tick.
4. Expect **two** messages: one `realized-margin-loss` for the group *and* a
   separate `margin-breaker-tripped` under its own scope.
5. Expect the model to leave the picker and managed turns on it to 503
   `managed_model_unavailable`.
6. Re-enable at `/admin/char-models` — that button is also the breaker reset.
7. **Revert the price.**

Staging access needs the CF Access service token in `.env.local` plus
`npm run staging:smoke-user` for a seeded login.

---

## 2. Production cutover readiness

*The goal stated by the owner: when prod happens, the deploy should be smooth.
`deploy.sh` step 2/8 runs `check:env` and blocks on any ERROR, so **every error
below is a deploy that stops**. Fix them before the cutover, not during it.*

`.env.production.enc` was last touched 2026-08-09 and is still essentially the
template. `check:env` against it today:

### Blocking — 2 errors

| Error | What to set |
|---|---|
| `CHAR_HTTP_PORT not set` — staging and prod share one host, so both would default to 3000 and collide at bind time | `CHAR_HTTP_PORT=3000` (staging already holds 3001) |
| *(not caught by `check:env`)* `COMPOSE_PROJECT_NAME` is **blank** in the prod file while staging sets `char-staging` | set it explicitly (e.g. `char-prod`). Blank means docker derives the project from the directory name — on a host that already runs `char-staging` from the same compose file, an unnamed second stack is a foot-gun waiting for the cutover |
| the public origin is `http://localhost:3000` — every OG card and sitemap URL would point at the deploy host's own loopback | the real prod origin, in **both** `NEXT_PUBLIC_APP_URL` and `BETTER_AUTH_URL`, `https://` |

### Will not block, but ships a broken product

| Warning | Why it matters at cutover |
|---|---|
| `STRIPE_SECRET_KEY` is `sk_test_…` | no real money can move; also `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is blank, so the studio top-up sheet falls back to hosted Checkout |
| `CHAR_R2_*` blank | image generation has **no usable store** — every read/write throws |
| Cloudflare purge not configured | a moderated image stays served from the edge for up to 24 h |
| `RESTIC_REPOSITORY` blank | off-host backups OFF — backups die with the host disk |
| `DISCORD_OPS_WEBHOOK_URL` blank | deploy/nightly/backup/disk failures are silent |
| Turnstile, Discord login, `CHAR_GALLERY` | deliberate launch defaults — decide, don't drift into them |

### Already correct in the prod file

- `CHAR_ENV=production` ✓
- `DISCORD_BILLING_WEBHOOK_URL` is set **and passes the full-string format
  rule** ✓ — so the margin alert channel is the one thing already configured.
- None of `CHAR_MARGIN_WATCH_INTERVAL_MS`, `CHAR_REALIZED_MARGIN_INTERVAL_MS`,
  `CHAR_PLATFORM_COGS_SPIKE_X` is present. **Absent = blank = ON at the 24 h
  default**, which is the correct state. An explicit `0` would disable the
  sweep — and for the realized one, the R2 breaker with it.

### Verify without touching anything

```bash
sops exec-file --input-type dotenv --output-type dotenv \
  .env.production.enc 'node scripts/check-env.mjs {}'
```

`sops exec-file` decrypts to a transient file and removes it — no plaintext ever
lands on disk. **Done when this exits 0.**

The full cutover (host, runner, DNS, backups, cron) is
[`environment-replay-book.md`](environment-replay-book.md); this section is only
its margin-integrity slice.

---

## 3. The two data questions

Both need **real traffic**, so both are post-cutover. Staging cannot answer
them: it runs test Stripe keys, so its `payment_topup` rows are not real
top-ups, and its usage volume is not representative.

### DQ-1 · Was 2026-08-14 a real cost increase?  *(plan §6.4)*

The cheapest question on this list and the strongest possible evidence for the
whole plan's thesis: if the real per-call cost never moved and only the
published headline did, that is the argument for guarding on realized margin
rather than published price.

> **Partial answer already, 2026-08-16 — from P6's very first observation.**
> Running the catalog sweep once on dev wrote the first `provider_price_history`
> rows, and `z-ai/glm-5.2` now lists at **in $0.308/M · out $0.968/M**. The
> 2026-08-14 incident was that same model's input jumping to **$1.19/M**. It has
> since fallen ~74%, to *below* the ≈$0.50/M it sat at when `char-concept` was
> originally priced. So the published headline moved up 2.4× and back down
> inside 48 hours, on the model whose reprice turned CI red.
>
> That is the plan's thesis in one row: **the published price is volatile enough
> that guarding on it produces false alarms**, which is exactly what P4 stopped
> blocking `main` for and what P1 replaced with realized margin. It does not
> fully close DQ-1 — that asks what we were *actually billed*, below — but it
> reframes it: the burden of proof is now on the headline having meant anything.

`usage_event` records provider cost in **real columns** (not JSONB): `model`
holds the **branded** id, `cost_usd` the provider figure, `price_known` says
whether the provider actually reported it.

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
carry table guesses rather than provider figures; exclude them or you are
comparing against our own estimate. Columns verified against the live schema
2026-08-16.

### DQ-2 · How small are top-ups really?  *(plan §6.8)* — blocks C9

Stripe takes ~2.9% + 30¢, which is ≈4.4% of a $2 minimum top-up. This decides
whether payment fees are a rounding error or a real bite out of `MARGIN_WARN`.

**The two rails use different terminal statuses** — Stripe writes `succeeded`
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

The **median** is the number that matters — a few large top-ups drag the mean
above the size most transactions actually are, and it is the typical transaction
the 30¢ fixed fee punishes. Stripe's bite on a median top-up of $M is roughly
`2.9% + 0.30/M`. Columns and statuses verified against the live schema
2026-08-16.

### DQ-3 · Tune the guesses from a month of sweep data  *(plan §6.1)*

`MIN_ALERT_VOLUME_MICRO` ($1/window, `src/lib/billing/margin-policy.ts:37`) and
the warn threshold are starting guesses. After a month of real sweeps, compare
what fired against what should have. The floor exists for plan §3 principle 4 —
an alert that pages on three cheap turns trains people to ignore the channel.

---

## 4. Configuration reference

| Var | Correct value | Verified by | Notes |
|---|---|---|---|
| `DISCORD_BILLING_WEBHOOK_URL` | a full webhook URL | `check:env` **errors** on blank *or* malformed when `CHAR_ENV=production` (`scripts/check-env.mjs:211-221`); `check:discord` POSTs a live ping | SECRET, SOPS custody. Set on prod ✓, **missing on staging** (ST-2) |
| `CHAR_MARGIN_WATCH_INTERVAL_MS` | **blank** (= 24 h) | `check:env`, then the boot log line | `0` = OFF |
| `CHAR_REALIZED_MARGIN_INTERVAL_MS` | **blank** (= 24 h) | same | `0` = OFF **and disables the R2 breaker** |
| `CHAR_PLATFORM_COGS_SPIKE_X` | **blank** (= 3×) | `check:env` | Needs ~5 days of history and a median over $1/day before it speaks |

**The static/live split is deliberate.** `check:env` proves a value is *shaped*
right; only `check:discord` proves it is *alive*. A well-formed but deleted
webhook passes the first and fails the second — verified by fault injection.
Preflight semantics: **401/403/404 → exit 1, blocks the deploy**;
**429/5xx/network → warn, exit 0** (a vendor's bad minute must not block a
deploy).

Nothing new needs adding to `.env.production.example`, `deployment.md` §0, or
`scripts/check-env.mjs` — all three were checked and are accurate.

---

## 5. Code still to change

Ordered by value. None is blocking; all are honest residuals recorded rather
than hidden.

### C1 · `/admin/analytics` still shows blended margin during a promo  — size S

The R1 marker (`PROMO_FUNDED_KEY`) is stamped on **every** debit
(`src/lib/billing/wallet.ts:275-284`), and the realized-margin sweep reports
`cashRatio` and `promoFraction` beside the blended ratio. But
`src/lib/billing/wallet-analytics.ts` (the dashboard aggregates, ~lines
273/324/347/361) never reads it — so during a campaign the dashboard still
*looks* ~2× on turns that brought in $0 cash. The data exists on every row; only
the read is missing.

Keep blended as primary — per plan **N3** the blended ratio is what should drive
judgement, because the cash ratio inverts during every promo. Add cash as a
second column, never a replacement.

### ~~C2 · `servedHost` is recorded only on the chat settle~~ → CLOSED 2026-08-16 (task→model→route)

`usage_event` gained per-serve attribution columns (`task`, `served_model`,
`served_credential`, migration 0054): the task executor, the internal callers
(screens, opener, creator deal/build) and the chat route now record which real
backend/credential answered on EVERY row, and chat additionally records the
serving host as before. Original item kept below for context.

### C2 (original) · `servedHost` is recorded only on the chat settle  — size S

P5 pinned `provider.order` for **all** managed calls
(`src/lib/inference/provider.ts:109,171`), but the served host reaches the ledger
only through the streaming chat path (`src/lib/billing/chat-billing.ts:191`,
`src/app/api/chat/route.ts:509`). The summariser, task executor, entity
extraction and the structured screens take the pin without recording the host.
Low-volume and platform-paid, so it bought nothing in the shipping slice. Worth
doing the first time the pin is questioned and you want evidence from more than
one surface.

### ~~C3 · A dropped Discord POST is still indistinguishable from delivery~~ → CLOSED 2026-08-16

`postDiscordBilling` now checks `res.ok`: a non-2xx or network failure is
`console.error`-ed and reported to Sentry via `reportError`
(`discord.billing/post-failed` — a scope that never posts back to Discord, so no
recursion). Original item kept below for context.

### C3 (original) · A dropped Discord POST is still indistinguishable from delivery  — size XS

`src/lib/report-error.ts:131-137` is `void fetch(...).catch(() => {})` with no
`res.ok` check, so a 429 or 5xx reads exactly like a successful post. The N1
throttle makes *hitting* the rate limit far less likely; it does not make the
failure visible. Compensating controls: the deploy-time `check:discord`
preflight and the weekly heartbeat catching a dead channel from the other side.
The fix is to read the status and `console.error` on a non-2xx — deliberately
**not** to alert, which would recurse. Recorded in `billing-open-gaps.md` §O8.

### C4 · `npm run test:billing` omits `test:billing:breaker`  — size XS

`package.json:56` chains fourteen suites and skips the breaker one. CI is fine —
`scripts/ci-db-suites.mjs:40` includes it — so this is a *local-run* footgun:
someone touching the breaker and running `npm run test:billing` gets a green
that proves nothing about their change.

### C5 · Every alerting counter is in-process  — size M, only if the fleet grows

The heartbeat cadence (`margin-watch.ts:392`), the unresolved-below-floor
summary (`:352`), the pricing-fetch health streak, and the N1 alert throttle
(`report-error.ts:74`) all live in module state. A restart re-arms them; on a
multi-instance fleet the heartbeat can land on an instance that never ran the
sweep, where it honestly reports "unknown" rather than a false `0`. Correct for
one instance, marked `ponytail:` at each site with the upgrade path. **Do not do
this until we actually run more than one instance.**

### C6 · Refunds are not netted from the revenue leg  — accepted bias (plan N10)

`revenueMicroSql` (`src/lib/billing/margin-sql.ts:59-62`) sums debit rows only.
A refunded turn keeps counting as revenue, so margin reads slightly *better*
than reality. Small and known; listed so nobody rediscovers it as a bug.

### C7 · Image margin is overstated by its screen cost  — accepted bias

The 2× image markup covers a moderation screen whose cost the sweep's cost leg
does not record (the screen is platform-paid, in `usage_event`, not the ledger).
Also noted in `billing-open-gaps.md` §O2.

### C8 · Stale line in `deployment.md`  — size XS

Line ~663 shows a cron using `docker compose … exec -T app`; the compose service
is **`char`** (`docker-compose.prod.yml:76`). The command as written fails.

### ~~C10 · Margin alerts arrive in Discord with no readable summary~~ → CLOSED 2026-08-16

`discordAnomalyMessage` now extracts the margin shape into the facts line:
`model`/`task`/`product`, `window`, `ratio (cash ratio)`, `rev/cogs`, and
`bleeding $X/day` — the model id is in the readable text, not only the JSON
blob. Original item kept below for context.

### C10 (original) · Margin alerts arrive in Discord with no readable summary  — size XS

*Found 2026-08-16 by firing the real alerts into the real channel — invisible to
every test, because the tests assert the payload, not the message a human reads.*

`formatDiscord` (`src/lib/report-error.ts:206-220`) builds its facts line from
`userId`, `amountUsd`/`amountMicro`, `provider`/`source`, `refId`/`eventId`/…,
`ips` and `suppressedCount`. **No margin alert carries any of those.** So:

- `catalog-margin-risk` renders its facts line as just `openrouter pricing` (the
  `source` field) — **the model id is not in the human-readable part at all**,
  only inside the JSON blob.
- `realized-margin-thin` / `-loss` render an **empty** facts line: a title, then
  a raw JSON dump.

The payloads are complete and correct; the *presentation* buries the one thing a
human needs at a glance. Fix: teach the extractor the margin shape — `model` /
`modelId`, `group`, `ratio` vs `floor`/`warn`, and `breaker` when present, e.g.

```
🚨 **[production] payment-anomaly: realized-margin-thin**
`char-rp` · chat · 1.25× (warn 2.0×) · breaker: not-a-proven-7d-loss
```

Worth doing before ST-3, since ST-3's whole purpose is a human reading these.

### ~~C11 · The build price is flat (freeze half)~~ → PARTLY CLOSED 2026-08-16

The freeze mechanism shipped: `creator_build.price_micro` (migration 0055) is
frozen at enqueue (and re-frozen on a re-charging retry), and every money site
(reserve, settle anchor, both settles, via `buildPriceMicro()`) reads the ROW —
so per-tier pricing is now a pricing decision, not a plumbing project. The same
freeze shipped for `creator_deal.model_id`/`price_micro` (migration 0053, the
nominee per-model prices). **→ OPEN:** actually pricing the build by portrait
tier. Original item kept below for context.

### C11 (original) · The build price is flat where the COST is per-tier  — size M

`CREATOR_BUILD_PRICE_MICRO` is one number for a build whose COGS is 16,665
(standard portrait) or ~20,400 (ultra). It is set to 3× the worst case, so no
user is under-charged — standard-tier users simply carry 3.67×.

Pricing by tier is the better answer and is **not** a one-liner: the price must
be FROZEN on the build row at reserve time, the way `portraitModelId` already is
(`creator-build.ts` `batchModel`), because `studioQuality` is a per-user setting
that can be flipped **mid-build** — otherwise the pass reserves at one price and
settles at another. That means a migration + a column + threading the resolved
price through the ~7 sites in `creator-build.ts` that read the constant today
(the reserve, the settle anchor, the two settle calls, and the soft 402 checks),
plus `creatorDealEstimate()` becoming tier-aware so the quote matches the debit.

### ~~C12 · Platform-COGS spike alarm double-counted creator spend~~ → FOUND & FIXED 2026-08-16

`platform-cogs-watch.ts` separated its two legs by `dedup_key IS NULL`, assuming
`kind='task'` had exactly two producers. Creator deal + build ALSO write
`kind='task'` rows with NULL dedup keys while their COGS settles into the ledger
— so every creator card/build counted twice in the spike alarm. Fixed with an
explicit money-classification of every LLM task (`LEDGER_COVERED_TASKS` /
`PLATFORM_ONLY_TASKS` / `USER_METERED_TASKS` in `platform-cogs-watch.ts`),
enforced by a guard test that fails whenever a task in `TASK_DEFS` is left
unclassified. Rows predating the `usage_event.task` column keep the old
heuristic and age out of the 15-day window.

Considered and deliberately NOT done alongside: grouping the realized-margin
sweep by `meta.task` as well as (kind, model). Splitting groups by task dilutes
each group's volume under `MIN_ALERT_VOLUME_MICRO` and would SILENCE thin-margin
alerts that fire today; the per-task question is answerable ad hoc from
`usage_event.task` + `wallet_ledger.meta->>'task'` instead.

### C9 · The fee-aware `MARGIN_WARN`  — blocked on DQ-2

`src/lib/billing/margin-policy.ts:26`. When it changes,
`src/lib/billing/margin-policy.test.ts:22` pins the value and will fail — update
the pin in the same commit; that failure *is* the record of the decision.

---

## 6. Tests

### Before handing back any change to this area

```bash
npm run typecheck            # BOTH projects — never `npx tsc --noEmit` alone
npm run lint
npm run test:guards
npm test                     # vitest — includes creator-schema.test.ts, the
                             # flat-price drift guard against MARGIN_TARGET
```

### After touching anything billing- or margin-shaped

```bash
npm run test:billing         # the aggregate — see C4, it omits the breaker
npm run test:billing:breaker # run explicitly until C4 lands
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

### What CI covers and what it does not

| Suite | Runs |
|---|---|
| `test:billing:{wallet,margin,history,breaker,promo,…}` | every PR (DB job) |
| `test:images` — **the home of R4's live-cost assertion** | **nightly only** (`scripts/ci-http-suites.mjs:37`) |
| `test:billing:idempotency`, `test:billing:livefire` | manual / nightly — need real Stripe |

R4's assertion being nightly-only matters: a PR landing an unmeasured live image
model goes green and fails ~24 h later.

### One-off recipes worth keeping

- **Validate an encrypted env without decrypting to disk** —
  `sops exec-file --input-type dotenv --output-type dotenv <file>.enc 'node scripts/check-env.mjs {}'`.
- **Fault-inject the alert path** — point `DISCORD_BILLING_WEBHOOK_URL` at a
  well-formed but nonexistent webhook; `alertPaymentAnomaly` must neither throw
  nor leak an unhandled rejection; `scripts/discord-preflight.mjs` must exit 1
  against it and exit 0 against an unreachable host.
- **Blind-detector check** — call `noteSweepHealth(true)` three times; expect
  `margin-watch-blind` on the **third**, not the second. Asserted in
  `scripts/billing-catalog-tests.ts:485-487`.
- **Breaker live-fire on a real catalog** — snapshot the whole `char_catalog`
  doc row first and restore it in `finally`. The in-process catalog cache means a
  raw `UPDATE` is invisible to `loadCharConfig` in the same process, so verify
  the revert with a direct SQL read, not through the app.
- **New query?** `npm run db:explain -- --table <t> --rows 200000 …` before it
  ships (fragility rule 14), and **run it once** — `tsc` cannot see invalid SQL
  in a `sql` template (rule 15).
- **Validate every catalog the way `deploy.sh` step 3/8 does**, without
  decrypting to disk:

  ```bash
  for f in data/char-models.{staging,production}.enc.yaml \
           data/image-models.{staging,production}.enc.yaml; do
    sops exec-file "$f" 'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/check-catalog.mjs {}'
  done
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/check-catalog.mjs data/char-models.example.yaml
  ```

  **Both production catalogs exiting 1 is CORRECT** — they still hold
  `CHANGE_ME` credentials, and that failure is the thing stopping a
  half-configured catalog from reaching production (§2, C-3). Never "fix" it by
  filling in a placeholder. Staging and the example template must exit 0.
- **After any edit to an encrypted catalog, confirm the credentials are still
  ciphered** — only that block is encrypted, the roster is plaintext by design:
  `grep -c 'ENC\[AES256_GCM' <file>` (char: 2 per credential + 1 MAC; image: 1
  + 1 MAC). To edit one non-interactively, use `EDITOR=<script> sops <file>` so
  sops owns decrypt → edit → re-encrypt and the MAC stays valid; `sops -e` from
  a temp file outside `data/` fails with "no matching creation rules found".

---

## 7. Deliberately not doing

Recorded so the next reader does not re-derive them. Full rationale in the plan's
§5 and §6.

- **Auto-repricing off live costs.** Prices are quoted before the user commits;
  they cannot float. Drift is a signal we want to see, not smooth away.
- **Cost-plus pricing for managed chat.** Owner decision 2026-08-16 (plan §6.6):
  **no** — keep fixed, quotable branded prices. Revisit only if drift events get
  frequent enough that the repricing cadence itself becomes a burden.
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
