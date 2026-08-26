# char-screen margin warning — 2026-08-17 deploy annotation

**Status: OPEN — operator decision pending.** Captured from the staging deploy
of `9bef29883` (Deploy staging run 32076718311), whose catalog check annotated:

> `"char-screen"` margin is THIN (under the 2× house warn band) on
> [qwen/qwen2.5-vl-72b-instruct (OpenRouter pricing: in $0.80/M, out $1/M) →
> 1.00×] — still profitable, so this does not fail the build. Note: the band
> catches price CREEP, not a single jump.

## What happened, concretely

`char-screen` is the internal vision critic — it runs the
`image_screen`/`publish_screen` safety judgments (`src/lib/prompts/tasks.ts`).
Its catalog entry was priced 2026-08-05, when OpenRouter listed
qwen2.5-vl-72b-instruct at **$0.25/M in, $0.75/M out**, making the catalog's
`0.8 / 2.3` price a healthy ~3.2×/3.1×.

OpenRouter has since raised the **input leg to $0.80/M** (a 3.2× cost jump).
The input-leg margin is now exactly **1.00× — break-even**; the output leg
(2.3 ÷ 1.0 = 2.3×) is still above the warn band. The check reports the worst
leg, hence "1.00×".

Two softeners specific to this model:

- Screen calls are **PLATFORM-paid** — never metered to a user (the catalog
  price only bounds internal accounting), so no user is over- or
  under-charged. The damage is that platform COGS on screening roughly
  tripled on the input leg.
- Screening prompts are input-heavy (an image + instructions in, a small
  structured verdict out), so the input leg is the one that dominates this
  model's real spend — the thin leg is unfortunately the busy one.

## Why it warned instead of failing the deploy

Deliberate policy split in `scripts/check-catalog.mjs` (see its header):

- price below an **operator-declared** `backends[].cost` → hard ERROR, deploy
  blocked (our own bug);
- price thin against **OpenRouter's LIVE pricing** → loud warn, exit 0 —
  blocking deploys on a vendor's pricing page would let any OpenRouter host
  stop us shipping a security fix (this happened 2026-08-14: z-ai raised a
  price and `main` went red with no commit).

Runtime enforcement lives where money actually moves: the per-debit
negative-margin anomaly (`src/lib/billing/wallet.ts` applyLedger) and the
daily realized-margin sweep. Policy constants are single-sourced in
`src/lib/billing/margin-policy.ts`: `MARGIN_TARGET = 3.0` (house rule,
2026-08-16), `MARGIN_WARN = 2.0`, `MARGIN_FLOOR = 1.0` (real break-even is
above 1.0 because of Stripe fees).

The annotation's own caveat is honest: the warn band catches price *creep*;
the 2026-08-14 jump (+138%) cleared the band in one step.

## The decision to make (pick one)

1. **Reprice and keep the backend.** Jumps the price back to
   `MARGIN_TARGET × current list rate` (never creeps back to just-above-the-
   band — hysteresis, price-drift.md §5a):

   ```
   npm run catalog:reprice -- data/char-models.staging.enc.yaml           # preview
   npm run catalog:reprice -- data/char-models.staging.enc.yaml --write   # apply
   npm run catalog:reprice -- data/char-models.production.enc.yaml --write
   ```

   Then deploy (deploy.sh decrypts, validates, syncs the catalog). Because
   char-screen is platform-paid, this is bookkeeping hygiene — it does NOT
   reduce the platform's actual spend.

2. **Swap the screening backend.** The real cost question: is
   qwen2.5-vl-72b at $0.80/M-in still the right vision critic, or should a
   cheaper vision-capable model take the pin? Constraints on a replacement:
   `vision: true` + `structuredOutput: true` (both deploy-gated —
   check:catalog + boot/health verify the vision pin; a mis-flagged
   structured-output backend 400s every screen call), and the provider must
   be `adult_ok` (content-policy class check in check-catalog). The screen
   tasks resolve through `lib/prompts/task-binding.ts` and never through user
   bindings/BYOK ("generation may be BYOK; judgment never").

3. **Do nothing** — accept break-even on the input leg of a platform-paid
   internal task. Cheapest today; the warn re-annotates on every deploy, and
   platform-COGS growth is bounded by the daily
   `PLATFORM_COGS_DAILY_CAP_MICRO` alarm ($10/day) in margin-policy.ts.

Option 2 is worth pricing out before defaulting to 1: screening volume scales
with image generation, and the input leg is the expensive one now.

## Related reading

- `docs/operations/price-drift.md` — repricing formula + hysteresis (§5a),
  where runtime protection lives (§4)
- `docs/archive/margin/margin-integrity-plan.md` + `margin-integrity-remaining-work.md`
- `docs/operations/image-model-pricing.md` — the 2× measured-cost runbook the
  catalog comment references (predates the 3× house rule for text models)
- `scripts/check-catalog.mjs` header — the full split-by-cost-source rationale
