# Provider-cost reconciliation — closing the hidden-cost gap

**Status:** proposed (not started) · **Surface:** `/admin/analytics` money figures, the daily
snapshot sweep (`src/lib/billing/provider-snapshots.ts`), `margin-sql.ts`
**Origin:** 2026-10-07 audit of the local dev database after the manual test series.

> Touches money reporting and adds provider credentials to the sweep. Run it through the
> `/feature` playbook (plan mode first). New keys ship WITH their `check:env` rules.

---

## Context / why

The dashboard's "margin" (`marginMicroSql`) is revenue − COGS over **priced ledger debits**.
On the dev DB that read **$134.21** profit ($205.82 charged, $71.93 recorded COGS, 2.86×).
Pulling each provider's **own** bill showed ≈ **$34** of spend the app never recorded, so
net profit is ≈ **$100**. Every gap had the same shape: the provider billed for something
the app could not see. More logging cannot fix that class — only the provider's number can.

### What the audit found (dev DB, 2026-07-29 → 2026-10-07)

| Hidden cost | Amount | Why the ledger missed it |
|---|---|---|
| Runpod total bill $20.29 vs ≈ $1.12 recorded | **$19.17** | Serverless $8.72 (cold starts 200–275 s, idle workers, 10 failed renders) on endpoint `w8ddcqzqh3trbw`; **10 pods $4.62** and **network volume `8ahghawy9z` $6.95** are infra, recorded nowhere. App records a flat catalog `costMicroPerImage`, Runpod bills GPU-seconds. |
| OpenRouter `or-primary` spent $62.65, app logged $56.42 | **$6.23** | 129 build-stage timeouts logged at $0 (`failure_code='timeout'`); 22 deleted test accounts whose `usage_event` rows `wipeTestFootprint()` removed; calls that errored before logging. |
| Platform-paid calls never charged to a user | **$3.87** | `image_screen` $3.56 (1,387 calls), `publish_screen`/`card_screen` $0.22, `prompt_playground` $0.09 — live only in `usage_event`. |
| Prompt test runs on key `sk-or-v1-504…` ($2.36 at provider, $1.16 in `llm_prompt_test_run`) | **$2.36** | Separate key, no ledger row, half of it not even logged. |
| Failed creator-build attempts | **$1.00** | Was by design ("a failed attempt's cost never reaches the sum"); since 2026-10-13 (audit F3) a failed attempt the provider priced is summed into the build's charge. Timeouts still aren't (no figure). Visible as `usage_event.failure_code IS NOT NULL`. |
| Scripts (`eval`, `prompt:ab`, benchmarks) on `OPENROUTER_MANAGED_KEY` | **$1.12** | Run outside the app; no row anywhere. |

Not verifiable from the app: **Venice** actual spend (inference key gets 401 on
`/billing/usage-history`; balance reads work) — app recorded $19.96 as a catalog constant;
**Novita** (no usage API, balance only); **$91.66** of the OpenRouter account's $157.79 is on
keys this project does not reference (other projects or rotated keys — dashboard only).

Confirmed NOT gaps: no refund rows exist; zero BYOK connections; dev image blobs on local disk
(`CHAR_BLOB_DIR`), email faked, embeddings local, Stripe/NOWPayments test mode.

**Correction of an earlier double count:** the 410 untagged `usage_event` task rows (Aug 12–15,
`char-prime`) ARE the ledger's creator-build rows from those days — pre-attribution, already
counted. `platform-cogs-watch.ts` already excludes them via the NULL-dedup heuristic.

---

## 1. Do now — no code

- [ ] **Runpod network volume `8ahghawy9z`** bills monthly whether used or not ($5.60 Sep,
      $1.32 Oct so far). Venice has been primary since 2026-09-11; `realistic-v2` is the only
      enabled Runpod model. Decide: keep as fallback, or disable the model + delete the volume.
      This is the largest *ongoing* hidden cost.
- [ ] **Rotate** the Venice, Novita and Runpod keys in `data/image-models.yaml` (plaintext,
      gitignored, but they were surfaced in a Claude Code session transcript on 2026-10-07).
- [ ] **Create a Venice admin key** so `/api/v1/billing/usage-history` becomes readable.
- [ ] **OpenRouter dashboard:** name the keys behind the other $91.66. Any old key of this
      project = unrecorded project spend.

## 2. Build — daily provider-bill reconciliation

The only mechanism that catches the whole class. Reuses what exists: `provider_snapshot`
table, the `CHAR_SNAPSHOT_INTERVAL_MS` sweep loop (`provider-snapshots.ts`),
`alertPaymentAnomaly`, the admin analytics page.

| Provider | Daily fetch | Notes |
|---|---|---|
| OpenRouter | `GET /api/v1/key` → `usage`, once per key: `or-primary` (catalog), `CHAR_PROMPT_TEST_API_KEY`, `OPENROUTER_MANAGED_KEY` (scripts) | cumulative counter → store, diff day over day |
| Runpod | REST billing by day: serverless + pods + storage (what `list-billing` returns) | key already in the image catalog credentials |
| Venice | balance via `GET /api/v1/api_keys/rate_limits` (works with the inference key) | spend = yesterday − today; a balance **increase** is a top-up → log it, don't net it |
| Novita | balance via `GET /v3/user` (`credit_balance`) | same balance-delta trick |

Then ONE query — **billed − recorded = unattributed** — per provider per day, where
"recorded" = ledger COGS (`costMicroSql`) + platform-paid usage rows, attributed to a
provider via `usage_event.served_credential` / image catalog `backend.provider`.

- Dashboard: a "Provider bill vs recorded" table on `/admin/analytics` with the gap column.
- Alert: `alertPaymentAnomaly` when a provider's daily gap exceeds a threshold
  (`margin-policy.ts` constant; start at $2/day).
- **Daily totals, not per-call attribution.** Runpod idle/cold-start time belongs to no
  render; per-image attribution would be more code and a less honest number.
- New secrets ship with `check:env` rules (pairing + format) and a read-only live preflight
  per the CLAUDE.md rule (pattern: `scripts/stripe-preflight.mjs`).

## 3. Build — fold in what the DB already knows

- A **"platform-paid"** line: screens + playground (`usage_event`, the predicate in
  `platform-cogs-watch.ts`), failed attempts (`failure_code IS NOT NULL`), prompt test runs
  (`llm_prompt_test_run.cost_micro`).
- Headline becomes **net profit = margin − platform-paid − unattributed gap**, replacing
  gross margin.
- Move the "which usage rows does the platform pay for" predicate from
  `platform-cogs-watch.ts` into `margin-sql.ts` so the dashboard and the alarm share one
  definition (fragility rule 3 — it is already prose in two places).

## Skipped on purpose

- Per-image Runpod cost model — daily totals are the honest grain for hourly billing.
- Manual-entry UI for providers without a usage API — balance snapshots cover them.
- Recovering spend of wiped test accounts — gone from the DB by design; the provider-side
  number is the record.

## Rough size

No migration (reuses `provider_snapshot`). Four ~30-line fetchers, one SQL, one admin table,
`check:env` rules for the two extra OpenRouter keys, a vitest for the diff/balance-delta math.
