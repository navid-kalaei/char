# char — Pricing Plan

> **One principle:** you pay for **memory, not the model.** The plan unlocks how much your
> companion remembers; the model that does the talking is a separate, pay-for-what-you-use choice.

> ⚠️ Prices below are committed recommendations anchored to the companion-app market
> (Character.AI+ ~$9.99, Replika Pro ~$19.99 — recalled ~2026, verify live). Allowance/credit
> figures marked _(placeholder)_ must be set from real COGS (`char-models.yaml`) and usage
> (`stats:threads`) before launch.

---

## The three rails

Pricing is split across three independent things, so each is priced cleanly:

| Rail | What it is | How it's billed |
|---|---|---|
| **Plan** (subscription) | Memory + features | Recurring monthly/annual charge (fixed, predictable) |
| **Credits** (model usage) | Chatting on **our** models | **Prepaid**, pay-as-you-go, always cost + margin |
| **BYOK** | Chatting on **your own** key | You pay your provider directly; $0 inference to us |

Memory is the product we charge a subscription for. Inference is never subsidized — it's prepaid
or BYOK. So the platform never fronts uncovered model cost.

---

## Plans

| Plan | Monthly | Annual (eff./mo) | The promise |
|---|---|---|---|
| **Free** | **$0** | — | **Short memory** — try it, no card needed |
| **Plus** | **$9.99** | **$69.99/yr** ($5.83) | **Long-term memory** |
| **Premium** | **$19.99** | **$149.99/yr** ($12.50) | **Perfect memory** — Privacy Pack included |

### Free — $0
- Chat **free with your own key**, or use our models with **pay-as-you-go credits**
- Remembers the recent conversation (short-term memory only)
- A handful of characters
- Baseline privacy: never trained on, never sold, encrypted, deletable

### Plus — $9.99/mo
Everything in Free, plus:
- Remembers your **whole story**, start to now (long-term memory & recall)
- Your **cast of characters**, kept consistent
- **Pin** facts that must never be forgotten
- Turn anyone you meet into a **saved character**
- Far richer memory in every reply (larger context)

### Premium — $19.99/mo
Everything in Plus, plus:
- Remembers you **across every chat** (cross-chat / persistent companion memory)
- The **deepest memory** offered (largest context)
- **Unlimited** characters remembered
- **Privacy Pack included**
- Priority on everything

---

## Privacy Pack (add-on)

**$5.99/mo** ($49.99/yr — $4.17/mo). Add to **Free or Plus**; **included in Premium**.

- Disappearing / zero-retention chats
- Hide & PIN-lock conversations
- Sign up with no email; pay anonymously with crypto
- Priority, guaranteed hard-delete

> **Baseline privacy is always free for everyone** (no training, no selling, encryption, delete
> anytime). The Privacy Pack sells *extra control*, never the baseline — paywalling the baseline
> would read as "we exploit free users' data."
>
> **Note:** the Privacy Pack covers memory-compatible privacy only. True end-to-end / on-device
> privacy conflicts with server-side memory (embeddings/summaries need plaintext) and is a
> separate "maximum privacy" mode with a stated trade-off — never bundled here.

---

## Model usage & billing (how "pay-as-you-go" works)

**Prepaid — the user always pays before using our models. Never charged at month-end.**

1. The user funds a **prepaid wallet** (credits).
2. Each message **draws the balance down** in real time, priced **per model** (premium models cost
   more per message).
3. A **pre-flight check** confirms enough balance *before* generating — no balance, no generation.
4. When the balance runs low, **auto top-up** refills the card-charged wallet — within a **cap the
   user sets** — so chatting is never interrupted. (Manual top-up also available.)

**Why prepaid, not postpaid (month-end billing):**
- Postpaid means fronting a month of compute, then *hoping* the card clears — failed cards = pure
  loss; chargebacks (highest on adult content) risk a **Stripe ban**.
- Prepaid is also what consumers expect for credits (OpenRouter, OpenAI API are prepaid).
  Postpaid is a B2B/cloud norm, not a consumer one.

**BYOK:** bring your own key → pay us **nothing** for chat. Still requires a memory plan.

### Optional "feels unlimited" hybrid _(decision pending)_
The companion audience expects flat/unlimited chatting; a bare credit meter can feel stingy. The
**safe** way to meet that expectation is a **dollar-bounded included allowance**: the plan price
already covers $X of usage _(placeholder)_, so it *feels* unlimited for normal use but can never
lose money (included credit ≤ price). Past it, prepaid credits resume. Default for now: **pure
prepaid** (strictest, no subsidy); enable the bounded allowance if friction in conversion shows up.

---

## Value ladder & levers

- **Plus + Privacy = $15.98**, just $4 under Premium ($19.99) → nudges "wants both" buyers up to
  the highest-margin plan.
- **Free + Privacy = $5.99** → converts privacy-motivated users who'd never pay for memory.
- **Annual ~30–42% off** pulls cash forward (good for the prepaid model).

**Open levers to test at launch:**
1. **Plus $9.99 vs $7.99** — A/B; demand is price-elastic.
2. **Pure prepaid vs bounded-allowance hybrid** — friction vs margin safety.
3. **First-touch:** BYOK-only free chat (zero cost) vs a tiny one-time welcome credit (better
   conversion, fixed small cost).
4. **Regional pricing** — high geographic elasticity in this category.

---

## Subscription lifecycle

- **Cancel / downgrade → retain, never delete.** Memory data is kept; the companion simply
  remembers less at the lower tier. Re-subscribe and everything returns instantly (a strong
  win-back lever). Deletion only via long-inactivity cleanup, with warning.
- **Upgrade → backfill from the always-retained transcript.** Richer memory layers rebuild in the
  background (embeddings continuous for all; deeper extraction on upgrade). Framed as "unlocking
  your full history."
- **Invariant:** raw messages are never deleted — only derived memory + injection depth are
  tier-gated.

---

## What's a placeholder / to validate

- Real **per-model rates** and the **included-allowance size** → from `char-models.yaml` × usage.
- **Conversion rate** (the dominant revenue driver) → from PostHog / `/admin/analytics` post-launch.
- **Competitor prices** → verify live before committing.

_See `docs/features/MEMORY-AND-DYNAMIC-CHARACTERS.md` §12 for the full monetization rationale, unit
economics, and privacy-axis analysis._
