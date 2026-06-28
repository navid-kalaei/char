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
- Edit your characters — **current version only** (no saved revision history)
- Baseline privacy: never trained on, never sold, encrypted, deletable — and **portable**: export & import your characters and chat sessions anytime

### Plus — $9.99/mo
Everything in Free, plus:
- Remembers your **whole story**, start to now (long-term memory & recall)
- Your **cast of characters**, kept consistent
- **Pin** facts that must never be forgotten
- Turn anyone you meet into a **saved character**
- Keep **3 saved revisions** per character — revert a bad edit, branch a personality
- Far richer memory in every reply (larger context)

### Premium — $19.99/mo
Everything in Plus, plus:
- Remembers you **across every chat** (cross-chat / persistent companion memory)
- The **deepest memory** offered (largest context)
- **Unlimited** characters remembered
- Keep **10 saved revisions** per character — a creator's deep iteration trail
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

When you edit a character, every save is kept as a restorable **revision** — so you can
revert a bad edit or branch a personality. How many we keep is tiered:

| Plan | Revisions kept per character | What it feels like |
|---|---|---|
| **Free** | **1** (current only — no restore points) | Edit freely, but no undo trail |
| **Plus** | **3** | A safety net: revert recent mistakes |
| **Premium** | **10** | A creator's workbench: iterate deeply |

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
  bytes (`src/lib/character-store.ts`). Ten text revisions ≈ tens of KB; at cloud
  block-storage rates (~$0.10–0.25/GB-mo) that is **far under $0.001/user/year**.
- **The cap doesn't even reclaim storage.** Snapshots are immutable and each chat pins to
  the exact one it ran against, so old snapshots can't be deleted anyway. The "limit" caps
  how many restore points a user can *reach*, not bytes on disk.

**Conclusion:** allowing 10 vs 3 vs unlimited revisions costs us ≈ $0. So price revisions
for *willingness to pay and ladder differentiation*, never to recover COGS.

### User impact
- **Free (1):** can edit, but a bad edit is unrecoverable — a small, on-brand "short memory"
  limit. ⚠️ Trade-off: v1 already ships invisible history + revert to *everyone*, so this
  *removes* a built safety net from free users and may raise "I ruined my character" support
  load. Milder option: give Free a single undo (revert last edit only).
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
5. **Revision caps (1 / 3 / 10)** — free to serve, so tune for behavior not cost: raise
   Free toward 1-undo if support load spikes; raise Premium if creators ask.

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

_See `docs/roadmap/memory-and-dynamic-characters.md` §12 for the full monetization rationale, unit
economics, and privacy-axis analysis._
