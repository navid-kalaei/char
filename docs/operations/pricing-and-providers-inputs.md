# What I need from you — pricing, providers, and the production cutover

> **Status: PARTLY RESOLVED, 2026-08-16.** Written at the end of the 3× repricing
> pass as an intake list. **A-3, E-1 and E-2 are now answered and implemented**
> (struck through below); everything else is still blocked on a decision or a
> value only the owner can supply.
>
> | Item | Answer | State |
> |---|---|---|
> | **A-1 / A-2** providers + fallbacks | *no second key exists* | **STILL OPEN** — nothing to fail over to |
> | **A-3** the two fake credentials | delete both | **DONE** |
> | **E-1** suggestion price | yes, 3× | **DONE** — 2,100 |
> | **E-2** build price | 61,200 flat (3× worst case) | **DONE** |
> | B, C, D, E-3, E-4, F | — | still open |
>
> Each item states **what I need**, **why it is blocked**, **what happens if it
> stays unanswered**, and **my recommendation** — so the cheapest possible reply
> is "recommendation, recommendation, recommendation, here are the keys".
>
> Companion: [`margin-integrity-remaining-work.md`](margin-integrity-remaining-work.md)
> (the ordered runbook), [`price-drift.md`](price-drift.md) (the pricing rules),
> [`image-model-pricing.md`](image-model-pricing.md) (the image half),
> [`environment-replay-book.md`](environment-replay-book.md) (the cutover).

---

## 0. ~~Correction first — "3× everywhere" is not yet true~~ → CLOSED 2026-08-16

*Kept as the record of what was wrong.* Two user-facing flat prices were still at
2× after the repricing pass, because they are hand-measured constants in code
rather than catalog rows and the reprice tool only walks catalogs. **Both are now
at 3×** (E-1 and E-2 below):

| Constant | File | Was | Now | Basis |
|---|---|---|---|---|
| `SUGGESTION_PRICE_MICRO` | `src/lib/characters/creator-schema.ts` | 1,400 ($0.0014) | 2,100 ($0.0021) — **removed 2026-09-17** (B13: now cost-plus) | 3 × $0.000688 measured/card, 2026-08-12 |
| `CREATOR_BUILD_PRICE_MICRO` | `src/lib/characters/creator-schema.ts` | 34,000 ($0.034) | **61,200** ($0.0612) | 3 × 20,400 measured/build (WORST-CASE ultra portrait) |

Both doc comments now state `MARGIN_TARGET × the MEASURED cost` and name the
policy module, instead of claiming a 2× rule they had stopped following.

**The reason this was invisible is now fixed too.** `catalog:reprice` cannot see
a constant in code, and nothing else compared these prices to the house margin —
so a full repricing pass walked straight past them and nothing went red.
`src/lib/characters/creator-schema.test.ts` is the drift guard fragility rule 3
prescribes: it asserts the *relationship* (`price ≥ measured cost × MARGIN_TARGET`,
and an upper bound so a fat-fingered digit is caught too), so the next change to
`MARGIN_TARGET` fails until both prices follow. The measured costs are now named
constants (`SUGGESTION_COST_MICRO`, `CREATOR_BUILD_COST_MICRO`) rather than
figures buried in prose, which is what makes that assertion possible.

---

## A. Providers and fallbacks — the main blocker

> **2026-08-16 update.** A-3 is **DONE**; **A-1 and A-2 remain OPEN**, and they
> are open for the same single reason: *there is still exactly one OpenRouter
> key*. Asked and answered — no second key exists. Adding a second backend on
> the same credential would be theatre, so no fallbacks were added. **There is
> still no failover anywhere.**

**Fallbacks are still not implemented.** What changed today is only that the
`credentials:` block no longer *claims* they are.

> **STALE, 2026-09-06.** The inventory below is the 2026-08-16 snapshot and is
> no longer accurate: the catalog now holds **20 models**, and 13 backends carry
> their own `providerPrefs` HOST pin (`char-deep-0813`, `char-flash`, …) — the
> per-model routing that did not exist when this was written. The A-1/A-2
> question it asks (a second *credential*, for failover) is still open and still
> unanswered; the "one backend per model" picture around it is not. For how a
> host pin is chosen and audited, see
> [`provider-selection.md`](provider-selection.md); run
> `npm run provider:survey` for the live inventory.

### The current state, measured *(2026-08-16 snapshot — see the note above)*

```
CREDENTIALS (staging + production)
  or-primary     provider=openrouter  key=sk-or-v1-be18328…
  or-secondary   provider=openrouter  key=sk-or-v1-be18328…   ← same key
  openai-main    provider=openrouter  key=sk-or-v1-be18328…   ← same key

  distinct keys: 1 across 3 named credentials

BACKENDS PER MODEL — every model has exactly ONE
  char-prime     aion-labs/aion-2.0
  char-rp        aion-labs/aion-rp-llama-3.1-8b
  char-saga      sao10k/l3.3-euryale-70b
  char-screen    qwen/qwen2.5-vl-72b-instruct
  char-extract   mistralai/mistral-small-24b-instruct-2501
  char-concept   z-ai/glm-5.2
```

Two consequences worth stating plainly:

- **There is no failover anywhere.** If `aion-labs/aion-2.0` goes down,
  `char-prime` is dead — no second backend to route to. The `provider.order`
  pin added in P5 (`["deepinfra","decart"]`, `allow_fallbacks: true`) is
  OpenRouter choosing a *host* for one model id; it is not our catalog choosing
  an alternate *model*.
- **The credential names imply redundancy that does not exist.**
  `or-secondary` is not a secondary anything, and `openai-main` is named as if
  it were OpenAI while being `provider: openrouter` with the same key. One
  revoked or rate-limited key takes down **every model at once**.

### A-1 · Which providers, besides OpenRouter?

**Need:** the list, and a key for each.
**Why blocked:** a provider that is not already in `ProviderDef`
(`src/lib/inference/provider.ts`) needs a code entry — routing, usage parsing
and the cost seam all switch on it. I cannot invent which ones you have
accounts with.
**If unanswered:** everything stays single-provider; an OpenRouter outage is a
total outage.
**Recommendation:** at minimum a **second OpenRouter key on a different
account** — that is zero code (a new `credentials` entry) and removes the
single-key failure mode today. Direct providers (Novita, DeepInfra, Together)
are a bigger piece of work; worth it only if you want to cut the OpenRouter
margin, not for resilience.

> **STILL OPEN, 2026-08-16.** Answer received: no second key exists. So this is
> the state we are in — single provider, single key, total outage on a
> revocation. It is now *honestly represented* in the catalog rather than
> disguised by three credential names, which is all A-3 could buy.

### A-2 · Per model, what is an acceptable fallback?

**Need:** for each of the 6 models, either "same model, different host/key" or
"this specific other model".
**Why blocked:** this is a product decision, not a technical one. Putting
`l3.3-euryale-70b` behind `aion-2.0` changes what a user gets **mid-conversation**
when failover fires — different voice, different behaviour, same chat.
**If unanswered:** no fallbacks get added.
**Recommendation:** same model on a second key for all six. It is the only
option with no user-visible behaviour change, and it covers the realistic
failure (key/account problem) rather than the rare one (a model delisted).

> **STILL OPEN, 2026-08-16 — blocked on A-1, not on a decision.** The
> recommendation is accepted in principle; it cannot be executed because "a
> second key" does not exist yet. **When one does, this is a catalog-only
> change:** add the credential, then a `priority: 2` backend naming the same
> model on it for each of the six entries, and re-run
> `npm run catalog:reprice -- <catalog>` (it prices a multi-backend model off
> its MOST EXPENSIVE backend, so same-model backends move nothing). No code.

> **Pricing is already ready for this.** `npm run catalog:reprice` prices a
> multi-backend model off its **most expensive** backend, because
> `allow_fallbacks: true` means any of them can serve — pricing off the pinned
> one would sell under cost the moment routing moved. Adding backends will not
> require redoing the pricing work.

### ~~A-3 · What should happen to `or-secondary` and `openai-main`?~~ → DONE 2026-08-16

**Need:** real distinct keys, or delete them.
**Why blocked:** they are currently dead weight that misleads a reader into
believing there is redundancy.
**If unanswered:** they stay, and the next person to read the catalog is misled
the same way I was.
**Recommendation:** **delete both** unless A-1 gives them real keys. A name that
lies is worse than an absence. (`openai-main` in particular should not claim
OpenAI while pointing at OpenRouter.)

> **DONE.** Both deleted from `data/char-models.{staging,production}.enc.yaml`
> and the dev `data/char-models.yaml`. Nothing referenced them — every backend
> in all three already named `or-primary` — so this was pure dead weight and the
> deletion changed no routing. The `example` template keeps all three **on
> purpose**: its keys are three *different* placeholders and its `char-fast`
> entry is the only worked example of the multi-backend failover shape.
>
> **And it now cannot come back.** `scripts/check-catalog.mjs` (deploy.sh step
> 3/8) gained a guard beside the existing placeholder-credential rule: two
> credential names holding the same key under the same provider and proxy is an
> **ERROR, exit 1**. Same bar as the placeholder rule — deterministic, ours, and
> fixed by a deletion. It handles both credential shapes (char's `.apiKey`
> object and image's bare string), and it does **not** fire on the legitimate
> case of one key routed through two different providers or proxies. Verified by
> running it against the pre-edit staging catalog, where it reports
> `or-secondary = or-primary, openai-main = or-primary` and exits 1.
>
> This closes the *misleading* half of the problem. It does not add redundancy —
> see A-1/A-2, still open.

---

## B. Legal and licensing

You raised the legal risk; I acted on the part I could verify and stopped at the
part I could not.

### What I already changed

`name` and `description` state the real model on every entry — the display name
is what a user reads and what makes a claim.

**Corrected again 2026-08-16** after the owner pointed out the first pass had not
actually done this: names like "Aion RP Llama 3.1 8B", "Euryale L3.3 70B" and
"Mistral Small 24B Instruct" were *our tidied-up versions* of the real names, i.e.
still a rename. Every display name is now the publisher's own name, **verbatim
from OpenRouter's `/api/v1/models`** — nothing hand-written, nothing shortened:

| id | name (verbatim upstream) | was | description |
|---|---|---|---|
| `char-prime` | `AionLabs: Aion-2.0` | Aion 2.0 | Runs on aion-labs/aion-2.0. |
| `char-rp` | `AionLabs: Aion-RP 1.0 (8B)` | Aion RP Llama 3.1 8B | Runs on aion-labs/aion-rp-llama-3.1-8b. **Built with Llama.** |
| `char-saga` | `Sao10K: Llama 3.3 Euryale 70B` | Euryale L3.3 70B | Runs on sao10k/l3.3-euryale-70b. **Built with Llama.** |
| `char-screen` | `Qwen: Qwen2.5 VL 72B Instruct` | *(unchanged)* | Runs on qwen/qwen2.5-vl-72b-instruct. |
| `char-extract` | `Mistral: Mistral Small 3` | Mistral Small 24B Instruct | Runs on mistralai/mistral-small-24b-instruct-2501. |
| `char-concept` | `Z.ai: GLM 5.2` | GLM 5.2 | Runs on z-ai/glm-5.2. |

Applied to **all four** catalogs — dev, staging, production and the `example`
template (whose `char-fast` / `char-prime` / `char-smart` had been teaching the
branded-name habit: they now read `OpenAI: GPT-4o-mini` and
`Anthropic: Claude Sonnet 4`).

**And it is now checked.** A hand-copied name drifts — repin a backend and the
old name sits there still making a claim. `scripts/check-catalog.mjs` compares
each entry's display name against its **primary backend's** upstream name and
**WARNs** on a mismatch (warn, not error: the authority is a third party's
metadata, and this file's rule is that live OpenRouter data never blocks a
deploy). Verified by rebranding one entry back to "Char Prime" — it warns.

Model **`id`s were left unchanged** — they were already decoupled from display
names, so no migration was needed and the 16 task pins, the `llm_prompt` rows and
all ledger/usage history keep working.

### B-1 · Is "Built with Llama" the right attribution, and is it enough?

**Need:** confirmation against your documents.
**Why blocked:** **I inferred this. Nobody told me.** Two models are Llama
derivatives (`aion-rp-llama-3.1-8b` → Llama 3.1, `l3.3-euryale-70b` → Llama
3.3). The Llama Community License requires a "Built with Llama" notice **and**
that a derivative model's *name* begin with "Llama". I did the notice; I did
**not** rename them to start with "Llama", because it reads oddly in a picker and
that felt like your call.
**If unanswered:** you ship an attribution I guessed at.
**Recommendation:** have whoever raised the legal concern confirm. If the naming
clause applies to us, the change is one line per model.

> **STILL OPEN, and the verbatim-name change does NOT close it.** Using the
> publisher's own name helps — `char-saga` now reads
> `Sao10K: Llama 3.3 Euryale 70B`, which contains "Llama" where our shortened
> "Euryale L3.3 70B" did not. But the Llama Community License clause as quoted
> requires the derivative's name to **begin** with "Llama", and both of ours
> begin with the vendor prefix (`Sao10K:` / `AionLabs:`). Note also that
> `char-rp`'s upstream name — `AionLabs: Aion-RP 1.0 (8B)` — drops "Llama"
> entirely, so for that model the **description** is now carrying the whole
> attribution. Still a question for whoever produced your documents.

### B-2 · Do the other four models carry obligations?

**Need:** whether `aion-labs`, `sao10k`, Qwen, Mistral or z-ai/GLM impose
attribution, naming, or use restrictions (particularly for adult content).
**Why blocked:** I have not read their licences, and I am not the right party to
interpret them for you.
**If unanswered:** unknown exposure.
**Recommendation:** worth one pass by whoever produced your documents,
especially the adult-content angle given the platform.

### B-3 · Does anything else user-facing still carry a branded model name?

**Need:** a decision on scope.
**Why blocked:** I changed the catalog. I have not audited marketing copy,
onboarding, the pricing page, or help text for phrases like "Char Prime".
**Recommendation:** say the word and I will grep the UI and docs for the old
branded names and report every surface.

---

## C. Production environment values

`deploy.sh` step 2/8 runs `check:env` and **blocks on any ERROR**, so each of
these is a deploy that stops.

### C-1 · Blocking — 2 errors today

| Value | Need | Recommendation |
|---|---|---|
| `CHAR_HTTP_PORT` | the port prod binds on the shared host | `3000` (staging already holds 3001) |
| public origin | the real hostname, in **both** `NEXT_PUBLIC_APP_URL` and `BETTER_AUTH_URL` | must be `https://` — prod cookies are Secure |

Currently the origin is `http://localhost:3000`, which would point every OG card
and sitemap URL at the deploy host's own loopback.

### C-2 · Not caught by `check:env`, but a foot-gun

`COMPOSE_PROJECT_NAME` is **blank** in the production env file while staging sets
`char-staging`. Blank means docker derives the project from the directory name.
Staging and prod share one docker daemon **and one compose file**, so an unnamed
second stack is how you end up driving the wrong containers.
**Recommendation:** set it explicitly, e.g. `char-prod`.

### C-3 · Two API keys, currently `CHANGE_ME`

| Key | File | Effect if unfilled |
|---|---|---|
| production OpenRouter | `data/char-models.production.enc.yaml` | `check:catalog` exits 1 — deploy blocked (by design) |
| production Novita | `data/image-models.production.enc.yaml` | same |

Both scaffolds are complete and priced at 3×; they are deliberately
un-deployable until these are filled:

```bash
npm run catalog:edit -- data/char-models.production.enc.yaml
npm run catalog:edit -- data/image-models.production.enc.yaml
```

**Open question:** should production share staging's OpenRouter key, or get its
own? **Recommendation: its own** — one revocation, one blast radius.

### C-4 · Warnings that would ship a broken product

Not deploy-blocking, but each is a feature that silently does not work:

| Warning | What breaks |
|---|---|
| `STRIPE_SECRET_KEY` is `sk_test_…`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` blank | no real money moves; the in-page top-up sheet falls back to hosted Checkout |
| `CHAR_R2_*` blank | image generation has **no store** — every read/write throws |
| Cloudflare purge unset | a moderated image stays served from the edge up to 24 h |
| `RESTIC_REPOSITORY` blank | off-host backups OFF — backups die with the host disk |
| `DISCORD_OPS_WEBHOOK_URL` blank | deploy/nightly/backup/disk failures are silent |
| Turnstile off, Discord login off, `CHAR_GALLERY` off | launch defaults — **decide**, don't drift into them |

---

## D. Staging

### D-1 · Staging has no billing webhook

**Need:** a Discord webhook URL for a staging billing channel.
**Why it matters:** `check:env` only *warns* about this on staging (it is an
ERROR solely when `CHAR_ENV=production`), so the alert channel is **silently
off** — which is precisely the failure mode the whole margin-alerting plan
exists to prevent, one environment down. The sweeps run and alert nobody.
**Recommendation:** add one pointing at a muted staging channel. Every message is
stamped `[staging]` by `CHAR_ENV`, so it can never be confused with production.

```bash
npm run env:edit -- .env.staging.enc          # add DISCORD_BILLING_WEBHOOK_URL
npm run check:discord -- .env.staging.enc     # must print ✓
```

---

## E. Pricing decisions

### ~~E-1 · Raise `SUGGESTION_PRICE_MICRO` to 3×?~~ → DONE 2026-08-16

**Need:** yes/no. **1,400 → 2,100** ($0.0014 → $0.0021 per card dealt).
**Why blocked:** it is a user-facing price change; the number itself is
mechanical (3 × the $0.000688 measured 2026-08-12).
**Recommendation:** **yes.** It is the same house rule, and its own doc comment
already claims to follow it.

> **DONE — 1,400 → 2,100.** A full hand of 6 now costs $0.0126. No other site
> needed touching: every surface reads it through `creatorDealEstimate()`, and
> both test suites derive their expectations from the constant.

### ~~E-2 · `CREATOR_BUILD_PRICE_MICRO` — and the tier problem underneath it~~ → DECIDED 2026-08-16

**Need:** a decision, and it is not just a number.
**Why blocked:** the constant's own comment records a **KNOWN VARIANCE** — the
measurement assumed a standard-tier (`quick`) portrait at 1,250 µUSD COGS. An
**ultra-tier** user's portrait costs ~5,000 µUSD, making the same build ~20,400
instead of 16,665. So:

| | standard tier | ultra tier |
|---|---|---|
| measured cost | 16,665 | ~20,400 |
| **today at 34,000** | 2.04× | **1.67×** — already below the OLD 2× rule |
| flat 3× on standard (50,000) | 3.00× | 2.45× — **still short of 3×** |
| 3× on the worst case (61,200) | 3.67× | 3.00× |

**"At least 3×" for every user means 61,200** ($0.061), nearly double today's
price. A flat 50,000 satisfies 3× only for standard-tier users.
**Recommendation:** **price by tier** rather than pick one flat number — the
build price already knows which portrait tier it is buying. If you want the
one-line version instead, **61,200** is the only flat number that honours "at
least 3×"; 50,000 is the "3× for the common case" compromise. Tell me which and
I will implement it.

> **OWNER DECISION: 61,200 flat** (3× the worst case). Implemented — 34,000 →
> **61,200** ($0.0612), i.e. 3.67× for a standard-tier user and 3.00× for an
> ultra-tier one. Every user now clears the house rule, which was the point;
> standard-tier users carry the extra margin.
>
> **Per-tier pricing stays open as a refinement**, and is deliberately NOT a
> one-liner. It needs the price FROZEN on the build row at reserve time — the
> way `portraitModelId` already is — because `studioQuality` is a per-user
> setting a user can flip *mid-build*, which would otherwise reserve at one
> price and settle at another. That means a migration + a column + threading the
> price through the ~7 sites in `creator-build.ts` that currently read one
> constant. Recorded in `margin-integrity-remaining-work.md` §5 as C11.

### E-3 · Re-measure `char-concept`'s declared cost?

**Need:** yes/no.
**Why it matters:** its declared backend cost is `$0.50/$3.15` while glm-5.2
currently lists at `$0.308/$0.968`. `MARGIN_TARGET` multiplies **whatever is
declared**, so at 3× this prices it near **4.9× / 9.8×** of real cost.
`catalog:reprice` now warns about this on every run.
**Recommendation:** **leave it.** It is a deliberately conservative anchor, and
glm-5.2 swung $1.19 → $0.308 within two days — pricing off today's promotional
low is exactly the mistake `price-drift.md` §5a warns against. It is internal
(users pay the flat suggestion price, not these token rates), so the effect is
bookkeeping, not billing. Revisit if it is ever repinned to a user-facing model.

### E-4 · The fee-aware `MARGIN_WARN`

**Need:** the top-up size distribution (F-2 below) first.
**Why blocked:** `MARGIN_WARN = 2.0` was set proportionally to the new target,
not derived from actual payment fees. Stripe takes ~2.9% + 30¢, which is ≈4.4% of
a $2 minimum top-up.
**Recommendation:** leave at 2.0 until F-2 is answered; it is deliberately
conservative.

---

## F. Two questions only production data can answer

Both need **real traffic**. Staging cannot answer them — it runs test Stripe keys
and unrepresentative volume. Full queries are in
[`margin-integrity-remaining-work.md`](margin-integrity-remaining-work.md) §3.

### F-1 · Was 2026-08-14 a real cost increase, or only a headline move?

Compare provider-reported `cost_usd` per token on `usage_event` for
`char-concept` either side of the date. **Partial evidence already in:** P6's
first price-history rows show glm-5.2 at `$0.308/M` — down ~74% from the
`$1.19/M` that turned CI red, and below the ~$0.50/M it sat at when the price was
originally set. The headline moved 2.4× up and back inside 48 hours.

### F-2 · How small are top-ups really?

Blocks E-4. Note both rails use a **different terminal status** — Stripe writes
`succeeded`, NOWPayments writes `finished`; filtering on `succeeded` alone
silently drops every crypto top-up.

---

## G. The shortest possible reply

If you want to unblock the most work with the least typing:

1. **A-1 → then A-2:** a second OpenRouter key on a different account. This is
   the one that unblocks the most: with it, fallbacks are a catalog-only edit.
   ~~A-2 "same model, second key"~~ · ~~A-3 "delete or-secondary and openai-main"~~ — A-3 **done**
2. **B-1:** "attribution is fine" / "rename them to start with Llama"
3. **C-1 + C-2:** the hostname, `CHAR_HTTP_PORT=3000`, `COMPOSE_PROJECT_NAME=char-prod`
4. **C-3:** the two production keys (via `catalog:edit`, not in chat)
5. **D-1:** a staging billing webhook URL
6. ~~**E-1:** "yes" → 2,100~~ — **done**
7. ~~**E-2:** "by tier" / "61,200" / "50,000"~~ — **done**, 61,200

Everything else in this document has a recommendation I am happy to proceed on
if you simply say "your call".
