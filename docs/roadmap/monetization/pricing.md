# char — Pricing Plan

> **One principle:** you pay for **memory**. The plan unlocks how much your companion
> remembers — and, on our models, **which of our models you can reach** (better tiers →
> better models). The talking is a separate pay-as-you-go choice: **bring your own key and
> any model is yours; use our managed models and your tier decides the lineup.**

> ⚠️ Prices below are committed recommendations anchored to the companion-app market
> (Character.AI+ ~$9.99, Replika Pro ~$19.99 — recalled ~2026, verify live). Allowance/credit
> figures marked _(placeholder)_ must be set from real COGS (`char-models.yaml`) and usage
> (`stats:threads`) before launch.

---

## The three rails

Pricing is split across three independent things, so each is priced cleanly:

| Rail | What it is | How it's billed |
|---|---|---|
| **Plan** (subscription) | Memory + features + **which of our models you can use** | Recurring monthly/annual charge (fixed, predictable) |
| **Credits** (model usage) | Paying for tokens on **our** models (the ones your tier unlocks) | **Prepaid**, pay-as-you-go, always cost + margin |
| **BYOK** | Chatting on **your own** key — **any** model it supports, never gated by us | You pay your provider directly; $0 inference to us |

Memory is the product we charge a subscription for. Inference is never subsidized — it's prepaid
or BYOK. So the platform never fronts uncovered model cost.

**Model access — the one place a plan touches *which* model, not just memory.** On **BYOK**, the
user brings any model their key supports and we never gate it. On our **managed** models, the
**plan tier decides which of our models are available** — starter models on Free, premium/frontier
models higher up. This is a deliberate, small softening of "not the model," **scoped to our own
catalog only** (BYOK keeps full model freedom). Two separate things: the **tier gates *access*** to
a managed model; **credits/allowance pay for the *usage*** on top.

> ### What the subscription includes (and what it doesn't)
> A plan buys **memory + features** — *not* a blank cheque for model usage. Chatting on
> our models is paid through **prepaid credits**, or is free on **BYOK** — a separate
> thing from the plan. The honest one-liner: **the plan makes your companion remember and
> do more; the credits (or your own key) pay for the talking.**
>
> **Can a plan just "include" the tokens?** *Partly* — and it should (see the bounded
> allowance under *Model usage & billing* below). But a plan can **never** include a full
> plan-price worth of tokens, because the gap between the price and the included tokens is
> exactly where the memory margin lives:
>
> ```
> Plan price   =   memory + features margin   +   included token allowance
>                  └──── must be > 0 ────┘         └──── so this is < price ────┘
> ```
>
> A "$20 plan = $20 of tokens + all the features" bundle would give the memory away for
> free and lose money on compute — the exact *subsidize-inference* trap this model avoids.
> **So: include *some* usage to kill the double-charge friction, never *all* of it.**

---

## Plans

| Plan | Monthly | Annual (eff./mo) | The promise |
|---|---|---|---|
| **Free** | **$0** | — | **Short memory** — try it, no card needed |
| **Plus** | **$9.99** | **$69.99/yr** ($5.83) | **Long-term memory** |
| **Premium** | **$19.99** | **$149.99/yr** ($12.50) | **Perfect memory** — Privacy Pack included |

### Free — $0
- Chat **free with your own key** (any model it supports), or use our **starter models**
  with **pay-as-you-go credits**
- Remembers the recent conversation (short-term memory only)
- A handful of characters, **personas** (~2), and **lorebooks** (~2)
- Edit your characters freely, with a **one-step undo** if a change goes wrong
- Baseline privacy: never trained on, never sold, encrypted, deletable — and **portable**: export & import your characters and chat sessions anytime

### Plus — $9.99/mo
Everything in Free, plus:
- Remembers your **whole story**, start to now (long-term memory & recall)
- Chat on **more of our models** — the standard lineup, beyond the free starters
- Your **cast of characters**, kept consistent — plus room to build with **more
  personas** (~5) and **more lorebooks** (~10)
- **Pin** facts that must never be forgotten
- Turn anyone you meet into a **saved character**
- **Go back** through your recent character edits — undo a bad change or try a new
  personality (keeps your last few versions)
- Far richer memory in every reply (larger context)

### Premium — $19.99/mo
Everything in Plus, plus:
- Remembers you **across every chat** (cross-chat / persistent companion memory)
- The **deepest memory** offered (largest context)
- Chat on **our best / premium models** — the full managed lineup, including the
  frontier tier
- **Unlimited** characters, **personas**, and **lorebooks**
- A **long edit history** for every character — jump back to an earlier version whenever
  you want
- **Privacy Pack included**
- Priority on everything

---

## Privacy Pack (add-on)

**$5.99/mo** ($49.99/yr — $4.17/mo). Add to **Free or Plus**; **included in Premium**.

- Disappearing / zero-retention chats
- Hide & PIN-lock conversations
- Sign up with no email; pay anonymously with crypto
- Priority, guaranteed hard-delete
- Priority, full-fidelity data portability — bulk export & re-import of all your characters and chat sessions

> **Baseline privacy is always free for everyone** (no training, no selling, encryption, delete
> anytime, and **export/import your data anytime** — your characters and chats are yours to take
> with you). The Privacy Pack sells *extra control* (priority, guaranteed, full-fidelity), never
> the baseline — paywalling the baseline would read as "we exploit free users' data."
>
> **Private (zero-access) chats — built for this Pack, 2026-11-12.** Researched in
> `docs/roadmap/engineering/private-encrypted-chats.md`; its §11 records how they would be sold,
> what happens when the Pack lapses (read-only, never deleted) and the publish/share rules.
> **Decided (built 2026-11-12/13):** private chats are sold as a wallet-debited 30-day pass paid from the paid balance, not a Stripe subscription (a card subscription cannot honour the "pay anonymously with crypto" bullet above). As built: `docs/features/privacy-pass.md`, `docs/architecture/private-chats.md`. The pass covers private chats only; the other Pack bullets are not built.
>
> **Note:** the Privacy Pack covers memory-compatible privacy only. True end-to-end / on-device
> privacy conflicts with server-side memory (embeddings/summaries need plaintext) and is a
> separate "maximum privacy" mode with a stated trade-off — that mode is **Incognito** (below).

---

## Incognito Mode (maximum privacy)

A zero-retention session where **nothing is stored in the database.** You bring your data in
at the start and take it with you at the end — the server keeps no characters, no personas, no
chat transcripts, no derived memory. The **only** things we record are what we're legally and
operationally required to: **billing usage and token consumption** (so the prepaid wallet can
be drawn down and metered correctly).

**How it works:**
- **Import on entry** — you load your characters and chat sessions from a local export at the
  start of the session; they live only in the session, never persisted server-side.
- **Export on exit** — you download everything before you leave; once the session ends, it's
  gone from our side with nothing to delete because nothing was written.
- **Metering only** — each message still draws the prepaid wallet down and logs token
  consumption + cost. This is the minimum needed to bill our models, and it carries **no chat
  content** — just counts and amounts (model, tokens, µUSD). BYOK sessions meter nothing.

**The trade-off (state it plainly):** Incognito turns **off server-side memory.** Long-term
recall, cross-chat memory, the self-writing lorebook, and embeddings all need plaintext stored
on the server — Incognito by definition doesn't store it. So Incognito is the deepest privacy
we offer **at the cost of the memory that is the rest of this product's value.** It's a mode you
switch into deliberately, not the default.

**Positioning:** Incognito is the "maximum privacy" mode the Privacy Pack note points to — it is
**not** the Privacy Pack (which sells *memory-compatible* privacy: priority delete, anonymous
signup, hidden/PIN-locked chats — all while memory keeps working). Whether Incognito is free,
Premium-only, or its own toggle is _(decision pending)_; since it removes our COGS-bearing memory
work rather than adding to it, the natural home is **bundled with the Privacy Pack / Premium** as
the top of the privacy axis.

---

## Character revisions (version history)

When you edit a character, Char quietly keeps the earlier versions — so you can **go
back** if a change goes wrong (or you just liked them better before). Think of it as
**undo for your characters.** How far back you can go is tiered:

| Plan | How far back you can go | In plain words |
|---|---|---|
| **Free** | **1 step** — undo your last edit | "Oops — undo that." |
| **Plus** | **~3 steps** — your recent versions | A safety net for everyday editing |
| **Premium** | **~10 steps** — a long history | Go back to almost any earlier version |

> **Naming note:** this gates the *automatic* save history (depth-capped), **not** the
> deferred Phase-2 *named* revisions. See `docs/roadmap/character-editing-and-revisions.md`.

### Server-cost impact: effectively zero
Revisions are **not a meaningful cost**, and gating them is **not a cost-recovery lever** —
it's pure value segmentation. Why:
- **No inference.** A revision is a stored character card, not an LLM call. The only metered
  cost on this platform is inference (credits/BYOK); revisions never touch it. 1 vs 3 vs 10
  vs unlimited all cost the same $0 of compute.
- **Storage is rounding-error.** Cards are content-addressed text (~2–15 KB each) and
  avatars are deduplicated — an edit that doesn't change the avatar adds **zero** image
  bytes (`src/lib/characters/character-store.ts`). Ten text revisions ≈ tens of KB; at cloud
  block-storage rates (~$0.10–0.25/GB-mo) that is **far under $0.001/user/year**.
- **The cap doesn't even reclaim storage.** Snapshots are immutable and each chat pins to
  the exact one it ran against, so old snapshots can't be deleted anyway. The "limit" caps
  how many restore points a user can *reach*, not bytes on disk.

**Conclusion:** allowing 10 vs 3 vs unlimited revisions costs us ≈ $0. So price revisions
for *willingness to pay and ladder differentiation*, never to recover COGS.

### User impact
- **Free (1 undo):** can undo the most recent edit — a basic "oops" safety net, while the
  deeper history stays a paid perk. **Chosen over "current-only" (zero undo):** version
  history + revert already ship to *everyone* today, so removing undo from free users would
  feel like a takeaway and likely spike "I ruined my character" support load. One undo keeps
  the safety net while still reserving the deep trail for Plus/Premium.
- **Plus (3):** comfortable safety net for normal editing; enough to A/B a couple of
  personality tweaks.
- **Premium (10):** the power-creator tier — heavy iteration, a deep trail. Reinforces
  Premium as the "serious about your characters" plan.

### Bundle it — don't sell it as a plugin
**Decision: include revision depth in the plans; do not offer it as a separate add-on.**
- **It costs nothing**, so there's no COGS to recover via an add-on — the only reason an
  add-on (the Privacy Pack) exists is to sell an *orthogonal* axis.
- **It's on the core axis.** Our one principle is *you pay for memory/depth* — a character's
  revision history *is* depth. Bundling adds another concrete bullet to Plus/Premium and
  strengthens the ladder; a standalone "revisions plugin" would fragment the value prop and
  add SKU/billing complexity for a free-to-serve feature.
- Contrast with the **Privacy Pack**, which *is* an add-on precisely because privacy is
  orthogonal to memory. Revisions are not — they belong **inside** the ladder.

---

## Personas & lorebooks (value segmentation)

Two more cheap-to-serve levers, priced on the **same logic as revisions**: for
*willingness to pay and ladder differentiation*, **never to recover COGS**.

| Asset | Free | Plus | Premium | What it is |
|---|---|---|---|---|
| **Personas** (who *you* are in a story) | ~2 | ~5 | **∞** | Saved identities you switch between |
| **Lorebooks** (reusable worlds) | ~2 | ~10 | **∞** | Canon authored once, reused across many characters |

_(Counts are placeholders — tune from real usage, not cost.)_

### Server-cost impact: effectively zero
Like revisions, these are **stored text, not inference**. A persona is a small record
(+ a deduplicated avatar); a lorebook is keyword-triggered text entries. Neither ever
makes an LLM call, so 2 vs 10 vs unlimited all cost the same ≈ $0 of compute. Price them
for *how much a user wants them*, not to recover anything.

### Why they ladder well
- **Personas** are core to immersive roleplay — a light cap on Free nudges invested
  users up without blocking the core loop (everyone gets at least one). ⚠️ Keep Free's
  cap generous enough that the *first* experience never feels crippled.
- **Lorebooks** reward the worldbuilders — the power users who exploit the
  **author-once, reuse-everywhere** model (one book bound to many characters). Deep
  worldbuilding is a Premium-shaped behaviour, so an unlimited tier is a natural
  "serious creator" hook, paralleling the 10-revision workbench.

### Bundle, don't sell as add-ons
Same call as revisions: **include these in the plans**, don't fragment into plugins.
They're on the core *depth* axis (more selves, more worlds = more of the product), so
they thicken the Plus/Premium bullets rather than becoming standalone SKUs. Only
*orthogonal* value (privacy) earns a separate add-on.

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

### Included allowance — "feels unlimited" without losing money _(recommended default)_
The companion audience expects flat/unlimited chatting; a bare credit meter *on top of* a
subscription feels stingy **and confusing** — a user who paid reasonably assumes "I can now chat."
The fix is a **dollar-bounded included allowance**: each plan bakes in **$X of model usage**
_(placeholder)_, so normal use *feels* unlimited and never touches the wallet; prepaid credits only
resume once a heavy user exceeds it. The invariant that keeps it safe: **included allowance <
plan price** (the difference is the memory margin), so it can never lose money.

**Recommendation: make the bounded allowance the DEFAULT, not an afterthought.** A subscription a
user can't actually chat on without a *second* payment converts poorly and reads as double-charging.

> **Worked example — Premium ($19.99):** ≈ **$12** memory/features margin **+ ≈ $8 included token
> usage**. A normal user staying under ~$8/mo of usage never sees a wallet; a heavy user tops up
> prepaid past it. We never lose money (included ≤ price − memory margin), and the product feels
> like a normal subscription.

_(**Fallback — pure prepaid:** plan buys features only, every managed token paid separately.
Strictest margin, most signup friction. Keep it for cases with no managed tokens to include —
notably **BYOK plans**, where the user's own key already covers inference.)_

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
5. **Revision caps (1 / 3 / 10)** — free to serve, so tune for behavior not cost: raise
   Free toward 1-undo if support load spikes; raise Premium if creators ask.
6. **Persona & lorebook caps (~2 / ~5–10 / ∞)** — also free to serve; keep Free
   generous enough that the first session never feels crippled, and let unlimited be a
   Premium worldbuilder hook. Tune from `stats:threads` usage, not cost.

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

_See `docs/archive/memory/memory-and-dynamic-characters.md` §12 for the full monetization rationale, unit
economics, and privacy-axis analysis._
