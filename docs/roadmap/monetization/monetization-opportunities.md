# char — Monetization Opportunities (candidates to consider)

> **Status: brainstorm, not committed.** This is a menu of *possible* monetization levers
> to weigh — it is **not** the pricing plan. The committed plan is
> [`pricing.md`](pricing.md); fold an item from here into it only after deciding to.

## How to read the tags

- **[COGS]** — burns real compute/storage. Price it to **protect margin** (like memory
  depth or frontier models). Never give it away.
- **[cheap]** — near-free to serve. Price it for **willingness-to-pay and ladder
  differentiation**, not cost recovery (like personas, lorebooks, revisions).
- **Tech status** — *have it* (a shipped feature or existing tooling we can formalize) vs
  *new build* (doesn't exist yet).

---

## Already locked in the plan (for context — don't re-add)

These are decided and live in [`pricing.md`](pricing.md); listed here only so this doc
reads as *additive*:

- Memory depth (short → long → cross-chat "perfect memory") + larger context per reply **[COGS]**
- Managed-model access by tier (starter → standard → best/frontier); **BYOK = any model, open** **[COGS]**
- Included token allowance (bounded, scales by tier) **[COGS]**
- Characters remembered · Personas (~2/5/∞) · Lorebooks (~2/10/∞) **[cheap]**
- Character edit history / "undo" depth (1 → few → long) **[cheap]**
- Privacy Pack add-on + Incognito mode (orthogonal privacy axis)

---

## A. Big new features (highest revenue potential)

| Lever | COGS | Tech | Notes |
|---|---|---|---|
| **⭐ AI image generation** | [COGS] | **SHIPPED** (pay-per-image via `/studio`, 2026-08; quota-per-tier still open) | Character portraits, "selfies," scene art. The **#1 companion-app money-maker** (Replika, Character.AI). We already have the infrastructure/experience in the `novita-image` + `image-director` scripts — it just isn't a *user* feature yet. Sell as a **per-tier monthly image quota + pay-per-image credits** past it. Plays directly to the uncensored positioning. |
| **Voice / TTS** | [COGS] | new build | Voice messages, later voice "calls." The other giant companion axis. Proven premium lever; not built. |
| **Group chats / multi-character scenes** | [cheap-ish] | new build | More than one character in a conversation — a genuinely different experience. Natural Premium/creator feature. |
| **Proactive messages** | [cheap] | new build | The companion messages *you* first ("been thinking about what you said"). Doubles as a **retention engine** and a paid perk. |

**The standout here is image generation** — it's the rare case where the highest-demand
paid feature is also the one we're already tooled for.

---

## B. Formalize tech we already ship into tier levers

These already exist in the settings schema — turning them into tier knobs is nearly free:

| Lever | COGS | Notes |
|---|---|---|
| **Semantic recall** | [COGS] | Gate the vector/semantic memory itself: Free = keyword recall only; paid = "finds the right moment even without exact words." Real memory-quality differentiator on the **core axis**. (Have `vectorMemoryEnabled`, top-K, thresholds.) |
| **Memory freshness** | [COGS] | How often memory updates (`memoryExtractionEveryNTurns`): paid tiers extract more frequently → fresher memory. |
| **Reply length** | [COGS] | `maxTokens`: shorter replies on Free, longer on paid. A very common, well-understood lever. |
| **Advanced generation controls** | [cheap] | temperature/penalties/stop-strings as a "power-user" paid feature. ⚠️ These are **enthusiast catnip** — gating them could annoy advocates; lean light or leave open. |
| **Bulk / URL import** | [cheap] | Free imports one card at a time; paid users bulk-import or import-by-URL from the big card sites. |

---

## C. New revenue axes (beyond the subscription)

| Lever | COGS | Tech | Notes |
|---|---|---|---|
| **Creator economy / marketplace** | [cheap] | new build | Let creators publish characters and earn (tips, paid characters, revenue share; platform takes a cut). A **whole second business** — the publish/Discover pipeline is already the foundation. |
| **Cosmetics** | [cheap] | new build | Chat themes, bubble styles, profile flair. Trivial to serve; cosmetic monetization is huge in consumer apps. |
| **Gift subscriptions / gift credits** | [cheap] | new build | Gifting drives **viral acquisition** *and* revenue. |
| **Priority / speed** | [COGS] | partial | A faster inference queue at peak. Already listed as "priority on everything" for Premium — formalize it. |
| **API / developer access** | [cheap] | new build | Power users reach their characters + memory programmatically. B2B-flavored upsell. |

---

## D. The loaded option — name it, with a caveat

- **NSFW / "After Dark" as a paid gate.** Some platforms make "spicy mode" premium.
  **Recommendation: don't.** Mature content is currently gated by **age, not tier**, and
  *"we actually allow uncensored RP"* is a core differentiator — paywalling it undercuts
  that message and pushes exactly that audience to competitors. **Monetize the NSFW
  crowd via *quality* (image gen, better models, memory) and *privacy* (the Privacy
  Pack), not by taxing the content itself.**

---

## Recommended first adds

Highest leverage, in order:

1. **⭐ AI image generation** — already tooled for it; the proven companion-app money-maker; on-brand with uncensored. **[COGS → quota + pay-per-image]**
2. **Reply length + semantic recall** — nearly free to formalize, sit on the core
   memory/quality axis, well-understood by users. **[COGS]**
3. **Creator marketplace** — a longer-horizon *second revenue axis*, not just a tier
   bullet. **[cheap → take a cut]**

Everything else is a solid "later" — voice and group chats are big but are real builds;
cosmetics, gifting, and API are easy wins to layer in once the core ladder is proven.

---

## Open questions before committing any of these

- **Quota sizing** — every [COGS] lever (images, longer replies, semantic recall) needs a
  real per-unit cost from actual usage before a quota/price is set. Same discipline as the
  token allowance: *included ≤ price − margin.*
- **Enthusiast friction** — gating generation controls or import risks annoying the
  advocate community; validate before gating anything they consider table stakes.
- **Build cost vs. lever value** — image gen and the marketplace pay back the build;
  voice and group chats are bigger bets to sequence deliberately.

_See [`pricing.md`](pricing.md) for the committed ladder and the cost-recovery-vs-value-
segmentation framing these candidates should inherit._
