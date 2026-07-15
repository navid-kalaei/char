# Open-World AI Roleplay & Monetization — Research Dossier

> **Status:** Research/strategy input, not a build plan. Compiled 2026-07-10, extended
> 2026-07-12 (§7, company-scale pass), from five adversarially-verified deep-research
> passes (each: fan-out web search → source fetch → 3-vote claim verification →
> synthesis). **Confidence and sources are flagged inline.** Numbers marked _(modeled)_
> are the author's estimates from verified cost inputs, not sourced figures. Pricing is a
> mid-2026 snapshot and drifts quarterly.

## Contents

1. [Executive summary](#1-executive-summary)
2. [Open-world AI roleplay: landscape & feasibility](#2-open-world-ai-roleplay-landscape--feasibility)
3. [How these apps make money (unit economics)](#3-how-these-apps-make-money-unit-economics)
4. [Competitor pricing teardown](#4-competitor-pricing-teardown)
5. [Full tier ladders + profit model](#5-full-tier-ladders--profit-model)
6. [Strategic implications for Char](#6-strategic-implications-for-char)
7. [Company scale: funding, MAU & valuation](#7-company-scale-funding-mau--valuation)
8. [Open questions & caveats](#8-open-questions--caveats)
9. [Sources](#9-sources)

---

## 1. Executive summary

**Product opportunity.** The intersection of _deep character roleplay + navigable open
world + cross-character persistent memory with visibility rules_ is real and underserved.
Its hardest sub-problem — shared memory gated by who-was-present — is an **open research
frontier** (unsolved as a product), but concrete adoptable architectures now exist. Char
already owns ~60% of the hard primitives (self-writing entity memory, lineage, lorebooks,
personas); the open-world layer is **additive, not a rewrite**.

**The binding constraint is inference cost, not features.** Every "unlimited" claim in the
market is a marketing frame defended by cheap models, context caps, throttles, and metered
points. Even the category leader (Character.AI) loses money on it: ~$1.50/user/year revenue
against "punishing" inference costs, despite 20M+ MAU.

**The market's proven playbook** (which Char's metered-wallet + BYOK design already matches):
- Paywall **model quality, speed, memory, and context size** — almost never message _count_.
- Keep a cheap default model "unlimited"; gate flagship behind price/points/caps.
- Sell a **tier ladder** to up-sell power users and quarantine whale cost.
- The **median payer on a cheap model is an ~85–90% margin business** _(modeled)_; the whale
  on a flagship model is catastrophic. Caps exist to bound the whale.

---

## 2. Open-world AI roleplay: landscape & feasibility

### 2.1 The market gap

Pieces exist; the specific combination does not exist well as a consumer product:

| What you want | Who's closest | The gap |
|---|---|---|
| Open-ended text world, move between locations | AI Dungeon, Hidden Door | Weak persistent characters with own memory |
| Characters with memory who interact & move | AI Town, Generative Agents (Stanford) | Research demos, not polished multi-user products |
| Deep character roleplay / personas | Character.AI, SillyTavern | Almost always 1:1 or fixed group; no world/geography |
| NPC memory + goals + location | Inworld ($500M val), Convai | Game-dev **middleware**, not an end-user app |

**Underserved intersection:** a consumer roleplay app where user-defined characters persist
across a shared navigable world, carry cross-character memory formed from actual
interactions, and can follow the user. Char.AI-depth + AI-Town-simulation + AI-Dungeon-openness.

- **AI Dungeon** — unlimited open-ended narrative but **no persistent world state, no spatial
  world, memory degrades as context fills**. _(medium confidence — product claims mostly did
  not survive verification)_
- **Hidden Door** — closest to the vision: licensed worlds with a **proprietary "story engine"
  (not a raw LLM) as Game Master**, assembling tens of thousands of hand-written narrative
  components. Heavily authored/constrained — a signal that free-form is hard. _(medium)_
- **Character.AI** — cautionary tale (see §3). Users revolted after model quality was cut.

### 2.2 Technical state of the art _(high confidence — verified, primary sources)_

- **Reference architecture = Stanford Generative Agents (Park et al. 2023).** External
  **memory stream** of timestamped natural-language experiences + retrieval by a weighted sum
  of **recency + importance + relevance** + periodic **reflection** (triggered when
  accumulated importance crosses a threshold of 150). Memory is stored externally and
  retrieved per-context — **not** a fine-tuned LLM per character. **Char's Postgres +
  self-writing entity memory is already a version of this.**
- **Feasibility is empirically proven.** In "Smallville," 25 agents navigated
  cafe/bar/park/school "as in a simple video game," and information **propagated across the
  population** without scripting — knowledge of a party spread from 1 agent (4%) → 13 (52%)
  over two days; 5 of 12 invited agents autonomously attended. _(Caveat: locomotion was
  scripted game-engine pathfinding; memory "sharing" happened via per-agent streams through
  conversations, not a literal shared store.)_
- **LARP (Dec 2023)** — a cognitive architecture specifically for open-world game roleplay:
  long-term memory split into **semantic** (worldview/rules), **episodic** (vector DB,
  "memories related to other players/agents"), and **procedural** (skills).

### 2.3 The hard problems + architectures that address them

- **Cross-character shared memory with visibility rules is a confirmed open frontier**
  (G-Memory, NeurIPS 2025: existing multi-agent memory is "overly simplistic, completely
  disregarding inter-agent collaboration trajectories"). _(high)_
- **Adoptable architectures exist:**
  - **Accenture "Collaborative Memory" (ICML 2025)** — two-tier **private vs
    selectively-shared** fragments, access permissions as a **time-evolving bipartite graph**
    over users/agents/resources, enforced by read policies (project into filtered views) and
    write policies. **~Drop-in data model for presence-gated memory.** _(high)_
  - **"Staying In Character" (June 2026)** — **perspective-bounded memory**: a character can
    only access what it would plausibly know; "Knowledge Boundary Fidelity" metric (+34.6pp)
    targeting "Factual Overreach." _(high — but its multi-agent extension was **refuted 0-3**;
    treat multi-agent orchestration of this as unproven.)_
  - **Multi-agent orchestration/turn-taking** has a published design space
    (centralized/decentralized/hierarchical + dynamic-adaptivity), benchmarked across
    LangGraph/CrewAI/AutoGen/etc. _(high)_

### 2.4 Cost reality for open-world scenes _(high)_

Per-scene inference cost is the make-or-break variable. **N characters in a room = N
inference calls per beat.** Smallville's 25 agents × 2 game-days cost **thousands of dollars**
(April-2023 GPT-3.5 — ~10–50× cheaper now, but the shape holds). A cited production anecdote
runs **$12–15/user/day**. Model the multi-character scene cost against Char's meter **before**
building anything.

### 2.5 Feasibility verdict

**Highly feasible incrementally.** New pieces: (1) `location` as a first-class entity;
(2) a **world/presence** object (who is where, who accompanies) — Char already scoped this as
"scene-state/presence"; (3) movement as a state transition + prompt-composition swap;
(4) **cross-character shared memory** re-scoped from per-chat to (world, entity) with a
visibility filter — the genuinely hard piece, but with named architectures above;
(5) multi-character scene orchestration + its cost. Everything else is new tables +
prompt-composition + UI.

---

## 3. How these apps make money (unit economics)

### 3.1 Why "unlimited" isn't a lie but isn't real

Nobody eats uncapped per-token cost. "Unlimited" survives via hidden levers:

- **Owned, optimized in-house models.** Character.AI's own June-2024 blog claims **under 1¢
  per hour of conversation** via a **~33× serving-cost reduction** (int8 quantization,
  KV-cache, 95%-hit inter-turn caching). _(medium — self-reported, unaudited, fundraising-era;
  the adjacent "13.5× cheaper than APIs" claim was **refuted 0-3**.)_
- **"Unlimited" hides throttles.** At Character.AI both free and paid run the _same model_;
  the $9.99 upsell buys **priority/no-slow-mode + best models + memory + voice**, not more
  messages.
- **Universal cost levers** _(high)_: prompt caching (~90% off cache reads), batch (~50% off),
  **model routing** (cheap model for most turns, flagship reserved), result caching (~20% of
  requests), **aggressive context truncation/memory compression**, and usage caps.

### 3.2 The brutal numbers _(high)_

- Despite **20M+ MAU and 75 min/day**, Character.AI earns only **~$30–50M/year ≈
  ~$1.50/user/year**, against inference costs "in the millions per month" that stayed
  **"punishing"** even after cuts. **Massive "unlimited" engagement ≠ viable per-user revenue.**
- **Margins are structurally worse than SaaS:** AI apps **~50–60%** (Bessemer Feb 2026;
  ICONIQ 52% for 2026) vs **80–90% SaaS**. **Pure API-reselling app-layer companies sit at
  ~45%** — that is the managed-key model.
- **The whale problem:** a modeled flat $30/mo at $0.04/task bleeds **−233% margin** on a
  2,500-task/month power user, vs +48.7% under hybrid base+overage. AI breaks SaaS's near-zero
  marginal cost. _(illustrative model, not measured companion-app data)_

### 3.3 The Character.AI economics story _(high)_

- Abandoned training its own frontier models after the **~$2.5B August 2024 Google
  reverse-acquihire** (non-exclusive model license + investor buyout; founders returned to
  Google). Pivoted from a vertically integrated "closed-loop" to **post-training on
  open-source models** (Llama/Qwen/DeepSeek).
- **Key lesson:** switching to open-source cut **R&D**, **not inference cost** — inference
  stayed the dominant COGS.
- **The enshittification backlash:** in April–May 2026 they swapped liked models for the
  cheap in-house **"Pipsqueak 2"**; users called it **"lobotomized."** 404 Media framed it as
  sector-wide "AI enshittification" driven by "the unworkable economics of many AI apps."
  **The cheapest way to defend "unlimited" — downgrading the model — is what destroys the
  product.**

### 3.4 Monetization models

Freemium subscription (~$9.99 anchor) + **ads** (Character.AI added Yelp/Webtoon brand ads on
a social feed, to monetize the non-paying free base) + **IAP/gacha** (Talkie gems) +
pay-per-message credits + **BYOK**. RevenueCat's finding: free AI credits **"fund churn, not
activation"** — gate behind a paywall or bounded one-time allowance. _(high)_

---

## 4. Competitor pricing teardown

_Vendor-page numbers are high-confidence; enthusiast apps lean on review blogs and several
specifics were **refuted** — flagged below._

| App | Price (USD) | Free tier | What paid buys | Metering | BYOK? | Conf. |
|---|---|---|---|---|---|---|
| **Character.AI** c.ai+ | $9.99/mo · $94.99/yr | chat incl. (cap disputed) | No slow mode, best models, memory, ad-free, unlimited voice | — | No | High (vendor) |
| **Poe** | from **$4.99/mo**, 5 tiers | limited daily points | Bigger **compute-points** pool | Points, per-bot rate card, no rollover; +$30/1M | No | High (vendor) |
| **Kindroid** | $13.99/mo · $139.99/yr (web); +~15% in-app | unlimited **on "Lite"** distilled model | Flagship models, higher limits | — | No | High (vendor) |
| **Nomi.ai** | $15.99/mo · $99.99/yr | limited | Unlimited msgs, 10 companions, 40 img/day, voice | Credits buy extra slots | No | High |
| **Replika** Pro | ~$19.99/mo · $69.99/yr (lifetime **discontinued**) | limited | Romance, unblurred media, voice/AR | — | No | Med (in-app only) |
| **Chai** | **$159.99/yr** (~$13.33/mo) or $9.99/wk | limited | Pro access | — | No | High (vendor) |
| **Janitor AI** | **Free** + Janitor+ **$12.99/mo**¹ | unlimited on JanitorLLM, ~9k ctx | Janitor+: 5× ctx (~45k), priority, frontier swipes | JLLM ~9k→45k | **Yes** (proxy: DeepSeek/OpenRouter/Chutes/Gemini/Claude-via-OR) | High (vendor) |
| **Chub/Venus** | Mercury ~$5, Mars ~$20² | capped² | Higher limits | — | **Yes** (BYOK bypasses caps) | Med |
| **SpicyChat** | see §5 ladder | ~100 msg/day³, **180-tok replies, 4,096-tok memory**, ads | Lifts caps, bigger context | — | No | Token caps High |

¹ Janitor launched its first paid tier **Janitor+ ($12.99/mo, no annual)** on Jun 24 2026;
the earlier "~50/day cap" / "$9.99 Pro" claims were **refuted** — the free tier is genuinely
unlimited on JLLM (~9k ctx) + BYOK-proxy. See §5.5.
² Chub "4-month blocks" and "~59-msg free cap" **refuted**; tier names/prices directional only.
³ SpicyChat 100/day contradicted across sources (20/100/150/2000); **token caps confirmed vs official docs**.

### The three patterns that matter

1. **Almost nobody paywalls message _count_ — they paywall model quality, speed, memory.**
   Kindroid: unlimited only on cheap "Lite." Character.AI: the upsell is "no slow mode" + best
   models. Poe: a finite points budget.
2. **Poe is the closest architectural cousin to Char's wallet** — transparent metered points,
   per-model rate cards, no rollover, $30/1M top-ups. Quora ships metering at scale.
3. **BYOK is the enthusiast escape hatch and the only place "unlimited" is honest** (their
   key, their cost). Janitor and Chub make it first-class — what the SillyTavern diaspora
   expects.

---

## 5. Full tier ladders + profit model

### 5.1 The complete ladders _(mid-2026, web/base prices)_

Confidence: **[V]** = verified this round (3-0 / 2-1) or from a vendor page; **[R]** =
reported across review blogs but **refuted / conflicting** in verification — directional only.

| App | Tier | Price/mo | Annual | What the tier includes | Cost-control cap | Conf. |
|---|---|---|---|---|---|---|
| **Poe** | Tier 1 | $4.99 | ~$49.99 | 300k compute-pts/mo (10k/day) | **Point pool** meters all | V |
| | Tier 2 | $19.99 | ~$199.99 | 660k pts/mo | " | V |
| | Tier 3 | $49.99 | ~$499.99 | 1.65M pts/mo | " | V |
| | Tier 4 | $99.99 | ~$999.99 | 3.3M pts/mo | " | V |
| | Tier 5 | $249.99 | ~$2,499.99 | 8.25M pts/mo | " | V |
| **Kindroid** | Free | $0 | — | **2** kindroids, unlimited msgs **on "Lite" only**, 1 selfie/2h (max 2), 5k lifetime audio chars (~5 min), basic memory (no Cascaded) | model + selfie + audio | V |
| | Standard | $13.99 | $139.99 | **Flagship LLM unlimited**, 500K-char ctx, **Cascaded Memory**, 10 kindroids + 20 groups, **10× selfie cap**, 1M audio credits/mo, 3 long-term recalls, selfie regen 1/30 min | context + selfie + audio | V |
| | +Ultra (needs Std) | +$24.99 | — | 1.3M ctx, 2.5M audio/mo, selfie regen 2/30 min, 5 recalls | context | V |
| | +MAX (needs Std+Ultra) | +$59.99 | — | 2.8M ctx, 6M audio/mo, **priority selfies (to 10/burst) on dedicated compute**, 9 recalls. **Full stack = $98.97/mo** | compute | V |
| **Replika** | Pro | $19.99 | $69.99 (~$5.83/mo) | Romance/mentor status, voice/AR calls, unblurred media/selfies, premium voices, deeper RP, full avatar customization, advanced model | — | V |
| | Ultra | $29.99 | $119.99 (~$10/mo) | Smarter model, **save-to-memory**, self-reflections, richer journaling, **priority responses** | model | V |
| | Platinum | in-app only | annual-only, undisclosed | Real-time video recognition, **Training ~100/wk**, **"Read Mind" ~50 msg/wk**, **realistic selfie videos ~10/wk** | **weekly caps** on costly features | V |
| **SpicyChat** | Free | $0 | — | 4,096 ctx, **180-tok replies**, basic models, ads, ~100 msg/day (disputed), **text-only (no images)** | tokens | V (caps) |
| | Get A Taste | $5 | ~$49.50 | 4,096 ctx, 180-tok replies, no ads | tokens | V |
| | True Supporter | $14.95 | ~$139.50 | **8,192 ctx**, 300-tok replies | tokens | V |
| | I'm All In | $24.95 | ~$239.50 | **16,384 ctx**, 300-tok replies | tokens | V |
| **Nomi.ai** | Free | $0 | — | Limited daily msgs, small image allowance | — | V |
| | Paid (single tier) | $15.99 | $99.99 ($8.33/mo); $39.99/qtr | **No feature ladder** — every cycle identical: unlimited msgs, 10 companions, **unlimited voice (no per-min)**, group chat | **40 images/day** (only cap) | V |
| **Candy AI** | Free | $0 | — | ~10–20 msgs then paywall, blurred images, no voice/video, no NSFW | — | V |
| | Premium (single tier) | $12.99 | $71.88/yr ($5.99/mo) | **Unlimited text**, full NSFW, voice msgs/calls, image + **120s "Live Action" video**, 100+ characters, **100 tokens/mo included** | **token balance** for media | V |
| | +Token packs | — | — | $9.99→100 tokens … $299.99→3,750 tokens. Spend: **image 2–4 tok (~$0.20–0.40)**, video ~12 tok (~$1.20), **voice 3 tok/min (~$0.30/min)** | prepaid tokens | V |
| **Muah AI** | Free | $0 | — | Limited msg length + media credits; must reach Level 10 to fully customize | — | R |
| | VIP | $9.99 | — | **Unlimited chat + image gen**, uncensored | (unlimited image = exposed) | R |
| | UHD VIP | $49.99 | — | Longer memory, refined interactions, **advanced image quality** | image quality | R |
| | ULTRA VIP | $99.99–$139.99 | — | **Real-time phone calls**, longest responses, premium image gen | voice = priciest, gated high | R |
| **DreamGF** | Free | $0 | — | Limited | — | R |
| | Basic | $5.99 | — | ~100 images/mo, memory scales w/ tier | **hard image cap** (~$0.06/img) | R |
| | Standard | $12.99 | — | ~300 images/mo | image cap (~$0.04/img) | R |
| | Premium | $27.99 | — | **"Unlimited" images** (throttle-dependent), no video feature | ⚠ unlimited-image risk | R |
| **CrushOn AI** | Free | $0 | — | ~50 msg/day, ads, basic characters | msg cap | R (range V) |
| | paid tiers | $5.99 → $49.90 | ~30% off annual | All paid = char creation + NSFW, **16K context**; reported Standard $5.99 (2k msg/mo) / Premium $14.99 (6k msg/mo) / Deluxe $49.90 (unlimited) | msg caps per tier | R |
| **Talkie** | Free | $0 | — | Ads, limited msgs | — | V |
| | Talkie+ | ~$9.99–$12.99 (wk ~$4.99; yr ~$59.99–79.99) | ~$59.99–79.99 | Unlimited/extended msgs, priority speed, enhanced memory, advanced char creation, exclusive chars, ad-free | + gems | V (2-1) |
| | +Gems (IAP) | — | — | $1.99→180 … $99.99→9,060 gems (consumable), spent per premium action | prepaid gems | V |
| **Janitor AI** | Free | $0 | — | **Unlimited chats** with millions of bots on JanitorLLM (JLLM), standard models, **~9k-token context**, throttled/queued at peak | context + queue | V |
| | Janitor+ (launched Jun 24 2026) | **$12.99** | none | **5× context (~45k tok)**, unlimited **priority** messages at peak, monthly frontier-model swipes, golden name/check. Free tier unchanged | context + queue | V |
| | BYOK / proxy | $0 to Janitor | — | Bring external provider (DeepSeek/OpenRouter/Chutes/Gemini/Claude-via-OR) via Proxy URL + API Key + model; **pay provider direct** | none (provider-metered) | V |
| **Character.AI** | Free | $0 | — | Same model as paid, **slow mode / waiting room**, ads, 3 voice calls/day | queue | V |
| | c.ai+ (**only** paid tier) | $9.99 | $94.99 | No slow mode, best models, better memory, ad-free, unlimited voice | model + queue | V |
| **Chai** | Pro | ~$13.33 ($159.99/yr) | $159.99 (also $9.99/wk) | Pro access | — | V |
| **Figgs AI** | Free | $0 | — | **All features free** — no documented paid tier | — | V (2-1) |

_Still unresolved / refuted specifics: Poe's per-model point costs; **which LLM unlocks at
which tier** (SpicyChat/others — refuted); CrushOn / DreamGF exact per-tier caps (numbers
conflict across blogs); Muah's exact tier names/prices (extracted, not top-25 verified). Candy
AI's "three tiers" was **refuted** — it is one paid plan + tokens._

### 5.2 Verified unit-cost anchors _(this round, for the margin math)_

These are the real costs behind each tier — the numbers that set the per-subscriber cost ceiling:

- **Text, cheap model:** Mistral-Small-class ≈ **$0.00014/1K tokens** → effectively free per message.
- **Text, list rates (May 2026):** DeepSeek V4 Flash **$0.14/$0.28 per 1M** in/out … up to GPT-5.5
  **$5/$30 per 1M** — the ~35–200× cheap-vs-flagship gap that message caps are sized against.
- **Image gen:** FLUX.1 Kontext[dev] ≈ **$0.015/image** (cheapest); call it **$0.015–0.04** for good quality.
- **Voice (TTS):** ~$0.01–0.03/min to serve.
- **Video clip:** a 120s animated clip ≈ **$0.10–0.50** to serve _(estimate)_.

**The markup on metered media is enormous.** Candy sells an image for ~$0.20–0.40 in tokens that
costs it ~$0.015–0.04 → a **~10× markup**; voice at $0.30/min over a ~$0.02 cost → **~15×**. This
is *why* companion apps push tokens/gems: metered media is the **highest-margin, self-limiting**
(prepaid) revenue in the category.

### 5.3 Per-tier margin estimate _(modeled — assumptions stated)_

Assumes the **median payer uses a fraction of the cap** and text runs on a cheap model unless
noted. "Maxed" = user hits the tier's hard cap (worst case). Margins are author estimates on the
verified costs above; change the usage assumption and they move.

| Tier | Price | Median-user cost → margin | Maxed-out cost → margin | Read |
|---|---|---|---|---|
| **SpicyChat I'm All In** | $24.95 | text-only, ~$1 → **~96%** | 16k-ctx heavy user ~$5 → **~80%** | text-only = the safest, fattest margin |
| **Character.AI c.ai+** | $9.99 | cheap in-house model ~$0.50 → **~95%** | throttled by slow-mode → bounded | why it's viable despite $1.50/user/yr blended (free base drags it) |
| **Kindroid Standard** | $13.99 | flagship-but-capped + few selfies ~$2 → **~85%** | selfie/audio credits **cap** cost ~$6 → **~57%** | credits bound the whale |
| **Nomi paid** | $15.99 | ~10 img/day + text ~$3 → **~81%** | **40 img/day** = 1,200/mo ×$0.015 ≈ **$18 → negative** ⛔ | flat price + generous image cap = the **most exposed** flat tier |
| **Candy Premium** | $12.99 | text + included 100 tok ~$2 → **~85%** | included tokens only cost ~$1 | subscription is safe; **margin engine is token top-ups (~10×)** |
| **Candy token pack** | $299.99/3,750 | — | ~3,750 tok of images/video, cost ~$40–70 → **~80%** | prepaid + 10× markup = whale-proof, high margin |
| **DreamGF Standard** | $12.99 | ~50 img + text ~$2 → **~85%** | **300 img** ×$0.03 = $9 + text → **~15%** | hard image cap keeps it *just* positive |
| **DreamGF Premium** | $27.99 | fine at median | **"unlimited" images**: a 2,000-img whale ≈ $40–60 → **negative** ⛔ | ⚠ "unlimited image" is the one genuinely dangerous promise |
| **Muah ULTRA VIP** | $99.99–139.99 | — | **real-time phone** is the priciest modality; priced high to cover it | expensive modality → high price gate |
| **Replika Ultra** | $29.99 | text + light media ~$3 → **~90%** | weekly caps bound Platinum extras | weekly caps on video/mind-read = cost ceiling |
| **Poe (any tier)** | $4.99–$249.99 | points meter cost 1:1 + margin | **can't be exceeded** — pool is prepaid | structurally fixed margin regardless of model/whale |

**The five rules this reveals:**

1. **Text-only on a cheap model is the fattest, safest margin (~90–96%)** — SpicyChat and
   C.AI's free-model base. The median payer uses a fraction of the cap. **This is where the
   money is.**
2. **Flagship text can never be uncapped** — one median payer on GPT-5.5-class vaporizes a $15
   sub (~$90 cost). Hence every "unlimited" is unlimited-on-a-weak-model (Kindroid Lite, C.AI free).
3. **Images/voice/video are the real variable cost — and are ALWAYS bounded**, by one of three
   mechanisms: **hard caps** (Nomi 40/day, DreamGF 100–300/mo, Kindroid selfie credits, Replika
   ~10 videos/wk), **prepaid tokens/gems at ~10× markup** (Candy, Talkie, Muah), or **queue
   throttle**. The unbounded exception — **"unlimited images" (DreamGF Premium, Muah VIP) — is
   the one design that actually goes negative on a whale.**
4. **Token/gem systems are the highest-margin, whale-proof revenue in the category.** Prepaid +
   ~10× markup + self-limiting. This is the strongest single lesson for a metered-wallet operator.
5. **Poe is the cleanest architecture** — points *are* the cost meter (Claude-Opus ~2,000 pts vs
   ~1–200 pts for cheap models), so margin is fixed regardless of model or user weight. **Closest
   cousin to Char's µUSD wallet.** The high tiers ($25–$249) are **margin expansion** (extra
   points/context cost cents), converting whales into the highest-margin users — the real
   function of the ladder.

### 5.4 Consolidated hard-limits table _(the ceilings, per tier)_

The concrete usage ceiling each tier permits. **"undoc."** = not publicly documented.
Note the units differ: Kindroid counts context in **characters**, everyone else in **tokens**.

| App / Tier | Messages | Context (memory) | Reply cap | Images | Voice / video | Companions / bots | Rate limit / throttle | Conf. |
|---|---|---|---|---|---|---|---|---|
| **C.AI Free** | unlimited (disputed) | undoc. | undoc. | — | 3 voice calls/day | unlimited bots | **slow mode / waiting room at peak** | V |
| **C.AI c.ai+** | unlimited | "better memory" (undoc.) | undoc. | — | unlimited voice | unlimited | **no slow mode**, priority | V |
| **Janitor Free** | **unlimited** | **~9k tok** (drifts 5–9k) | undoc. | — (text) | — | millions of bots | throttled/queued at peak | V |
| **Janitor+ $12.99** | unlimited, **priority** | **~45k tok** (5×) | undoc. | — | — | " | priority at peak + monthly frontier swipes | V |
| **Janitor BYOK** | provider-limited | provider-limited | provider | — | — | " | e.g. OpenRouter 50/day free → 1,000/day w/ $10; Chutes $3=300/day, $10=2k, $20=5k | V |
| **Kindroid Free** | unlimited **on Lite only** | ~basic (no Cascaded) | undoc. | **1 selfie/2h (max 2)** | 5k lifetime audio chars (~5 min) | **2** kindroids | ~150 msgs then ~1/10min (Lite) | V |
| **Kindroid Standard $13.99** | unlimited flagship | **~500K chars** (~18K short-term; Cascaded ~480K) | undoc. | 10× cap, regen 1/30min | **1M audio credits/mo** | 10 + 20 groups | — | V |
| **Kindroid +Ultra +$24.99** | unlimited | **~1.3M chars** (50K short-term) | undoc. | regen 2/30min | 2.5M audio/mo (~2,500 min) | " | — | V |
| **Kindroid +MAX +$59.99** | unlimited | **~2.8M chars** (125K short-term) | undoc. | **priority selfies to 10/burst** | 6M audio/mo | " | dedicated compute | V |
| **SpicyChat Free / $5** | ~100/day (disputed) | **4,096 tok** | **180 tok** | — (text-only) | — | 3 personas (Free) | ads, peak queue | V |
| **SpicyChat $14.95** | higher/unlimited | **8,192 tok** | **300 tok** | — | — | more | priority | V |
| **SpicyChat $24.95** | unlimited | **16,384 tok** | **300 tok** | — | — | more | fastest | V |
| **Poe T1 $4.99 → T5 $249.99** | **no msg cap** — metered by points | model-dependent | — | fixed pts/image | — | all bots, shared pool | 10k pts/day (T1) → 8.25M pts/mo (T5); no rollover | V |
| **Nomi Paid $15.99** | unlimited | undoc. | undoc. | **40 images/day** | unlimited voice (no per-min) | **10** | — | V |
| **Candy Premium $12.99** | unlimited text | "strong cross-session" (undoc.) | undoc. | **token-metered** (2–4 tok/img) | 3 tok/min voice; ~12 tok/video | 100+ prebuilt | 100 tok/mo included, then packs | V |
| **CrushOn (paid)** | reported 2k–6k/mo → unlimited (Deluxe) | **~16K tok** | undoc. | undoc. | undoc. | unlimited create | tier-gated capacity/queue | R |
| **DreamGF** | undoc. | scales w/ tier | undoc. | **100 / 300 / "unlimited" per mo** | no video | undoc. | — | R |
| **Replika Pro/Ultra/Platinum** | unlimited | Ultra adds save-to-memory | undoc. | selfies; Platinum video ~10/wk | voice/AR calls; Platinum real-time video | 1 (your Replika) | Platinum: Training ~100/wk, "Read Mind" ~50 msg/wk | V |
| **Talkie+ ~$9.99** | unlimited/extended | enhanced memory (undoc.) | undoc. | gem-metered | gem-metered | undoc. | + gems for premium actions | V |

**What the ceilings reveal (design lessons):**

- **Context window is the most common paid axis** — Janitor (9k→45k), SpicyChat (4k→8k→16k),
  Kindroid (500K→1.3M→2.8M chars). It's honest (bigger context genuinely costs more per
  message) and easy to meter. **This is the single most-copied lever.**
- **"Unlimited messages" is real almost everywhere — because it's paired with a small context
  and/or a cheap model.** A 9k-token cap on a cheap model makes unlimited messages safe; the
  cap that matters isn't message *count*, it's context *size* × model *price*.
- **Reply-length caps (SpicyChat 180→300 tok) are a quiet output-cost lever** most apps don't
  advertise — worth noting since Char already meters output.
- **Peak-time throttle/queue is the universal hidden limit** behind "unlimited" (C.AI slow
  mode, Janitor priority, Kindroid Lite 1-reply/10-min). Priority-at-peak is a real, sellable
  upgrade that costs nothing at median load.
- **Media is always hard-capped or metered** — never truly unlimited (except the dangerous
  DreamGF/Muah "unlimited images"). Nomi's 40/day and Kindroid's selfie-regen windows are the
  cost ceiling.

### 5.5 Janitor AI as an economic case study

Janitor is the instructive outlier: **~164M monthly visits (#202 globally, May 2026) and it
stayed 100% free until June 2026.** How a massive free RP site survives:

- **The free model is deliberately cheap and small** — JLLM at ~9k context on standard models.
  Low context + cheap model = near-zero marginal cost, so "unlimited chats" is survivable.
- **It offloads the expensive path to BYOK** — power users who want Claude/DeepSeek/GPT bring
  their own key and **pay the provider directly** (OpenRouter 50/day free → 1,000/day for a
  one-time $10; Chutes $3–$20/mo for 300–5,000 req/day; DeepSeek $5 lasting thousands of
  messages; Gemini's $300/90-day credit). Janitor pays $0 for these users' inference.
- **Monetization arrived only at scale, and as a pure add-on** — Janitor+ ($12.99) sells
  context + priority + frontier swipes without touching the free tier. Classic "keep the base
  free, sell speed and headroom."

**Lesson for Char:** this is the exact **free-cheap-model + BYOK-for-power-users** split Char
already has. Janitor validates that (a) a small-context cheap default can carry "unlimited"
free chat at scale, and (b) the honest home for heavy/flagship use is BYOK — and that you can
wait to add a paid tier until scale justifies it, then sell **context + priority**, not messages.

---

## 6. Strategic implications for Char

Char already sits on the two architectures the market validates: **Poe-style metered wallet
(managed) + Janitor/Chub-style BYOK (unlimited-safe).** The disciplined playbook:

1. **Never offer literal unlimited on managed-key inference.** It's reselling per-token cost
   at a flat price — the −233% whale exposure, directly on the µUSD wallet.
2. **BYOK is the only honest home for "unlimited"** (user's key, user's cost). Market it there
   freely — it's what the SillyTavern-diaspora early adopters look for.
3. **Freemium = a small seeded wallet allowance, not free-unlimited.** Free AI credits fund
   churn, not activation.
4. **Sell a tier ladder, not one price** — up-sells power users _and_ quarantines whale cost.
   A single flat plan does neither.
5. **Make context/memory size a paid axis** (SpicyChat's model) — honest (bigger context
   genuinely costs more) and a clean lever Char already meters per-token.
6. **Gate flagship behind the metered wallet; keep a cheap default model "unlimited."** That's
   Kindroid Lite / C.AI free, made honest by µUSD accounting.
7. **Wrap µUSD in friendly "credits"** the way Poe hides cost behind points — lets you adjust
   margin without re-pricing.
8. **Price the base sub ($9.99–$12.99)** to be ~85% margin on the _typical_ user's cheap-model
   usage; bundle a wallet allowance; let everything above draw metered (hybrid base+overage).
9. **If/when Char adds image gen** (the `novita-image` / `image-director` tooling already
   exists), meter it through prepaid tokens at a **~10× markup** the way Candy/Talkie do — it's
   the highest-margin, whale-proof revenue in the category (prepaid + self-limiting). **Never
   promise "unlimited images"** — it's the one design in the whole market that goes negative on
   a whale (DreamGF Premium, Muah VIP). Cap it or meter it, always.

**Positioning note:** if Char is a _tool/platform_ (BYOK-friendly, model choice) rather than a
girlfriend app, anchor at **$9.99–$12.99** (Character.AI's gravity), not the ~$20 companion
band (Replika). Annual discount ~20% is standard. Web-first pricing avoids the ~15% app-store
tax.

**On the open-world direction:** the memory-stream pattern Char already ships is the field
standard; the open-world extension is additive. Sequence the **per-scene multi-character cost
model** first — it's the go/no-go number — then the data-model plan (locations → presence →
visibility-gated shared memory), mapping onto Collaborative Memory's bipartite-graph tiers +
perspective-bounded knowledge tagging.

---

## 7. Company scale: funding, MAU & valuation

> Companion to §4's pricing teardown — a separate deep-research pass (compiled
> 2026-07-12) targeting *company-level* scale (money raised, users, valuation) rather
> than product tiers. Same confidence discipline as elsewhere in this doc, spelled out
> per-figure: **[Hard]** = company disclosure or corroborated by 2+ financial-press
> outlets · **[Soft]** = single analyst estimate, directionally corroborated ·
> **[Refuted]** = circulates online but failed 3-vote adversarial verification (shown so
> it isn't silently missing, not to be cited as fact) · **[Gap]** = no sourceable figure
> found in this pass (opacity, not smallness).

### 7.1 The headline: coverage is almost entirely one company

Of the 13 platforms checked (the ones in §4/§5 above), **verified hard data exists
almost exclusively for Character.AI** — it is the only one with a marquee, press-covered
corporate event (the Aug 2024 Google reverse-acquihire, see §3.3), which pulled in
Bloomberg, Reuters, Axios, and The Information as sources. Replika, Chai, Janitor AI,
SpicyChat, CrushOn AI, Talkie, Nomi, Kindroid, DreamGF, Candy AI, Muah AI, and Chub.ai
are privately held with far thinner disclosure; the numbers that circulate for them
(SimilarWeb traffic, GetLatka revenue/valuation) did **not** survive verification — see
§7.3. **A "Gap" below means unverified in this pass, not small or unimportant.**

### 7.2 Comparison table

| Platform | MAU / traffic | Funding raised | Valuation | Revenue estimate |
|---|---|---|---|---|
| **Character.AI** | **>20M** _(Aug 2024)_ [Hard] | **$193M total** (seed + Series A) [Hard] | **$1B** _(Mar 2023 priced round)_ [Hard] | **~$30M ARR** _(Jul 2025, →~$50M proj.)_ [Soft] |
| Replika | Gap | Gap | Refuted (Latka: $41.9M) | Refuted (Latka: $14M '24 / $4.8M '26) |
| Chai | Gap | Gap | Gap | Gap |
| Janitor AI | Refuted (SimilarWeb: 126.8M/3mo, +14.9% MoM) | Gap | Gap | Gap |
| SpicyChat | Refuted (SimilarWeb: 74.1M/3mo) | Gap | Gap | Gap |
| CrushOn AI | Gap | Gap | Gap | Gap |
| Talkie | Gap | Gap | Gap | Gap |
| Nomi | Gap | Gap | Gap | Gap |
| Kindroid | Gap | Soft (CB Insights: Pear VC round, amount undisclosed) | Gap | Gap |
| DreamGF | Gap | Gap | Gap | Gap |
| Candy AI | Gap | Gap | Gap | Gap |
| Muah AI | Gap | Gap | Gap | Gap |
| Chub.ai | Gap | Gap | Gap | Gap |

### 7.3 Character.AI — the one fully documented case

- **Dec 2021** — $43M seed (Elad Gil, SV Angel).
- **Mar 2023** — $150M Series A led by Andreessen Horowitz (Sarah Wang joined the
  board), pricing the company at a **$1B** post-money valuation. Total raised: **$193M**
  — no priced equity round has closed since.
- **Sep–Nov 2023** — reports (Bloomberg, then Reuters) of Google in talks to invest at a
  valuation "over $5B" (as high as $10B floated). **That round never closed.**
- **Aug 2024** — instead, Google hired co-founders Noam Shazeer and Daniel De Freitas
  plus ~30 researchers, and took a non-exclusive tech license — a "reverse acquihire,"
  not a formal acquisition (see §3.3). Character.AI stayed independent under an interim
  CEO, self-reporting **>20M MAU** at the time (Sensor Tower's independent estimate:
  ~22M peak, directionally consistent). Reported deal value elsewhere (~$2.7B / $2.5B
  "buyout valuation") did **not** survive verification (0-3) — treat as unconfirmed.
- **Jul–Aug 2025** — Sacra (independently corroborated by The Information) put
  annualized revenue at **~$30M**, projected to reach **~$50M** by end of 2025. This is
  analyst estimation, not an audited disclosure, but multiple outlets converge on the
  same number.
- **No verified figure exists past mid-2025.** Reports that Character.AI was again in
  sale/fundraise talks (Aug 2025, The Information) have no confirmed resolution as of
  this pass (compiled Jul 2026).

### 7.4 What circulates but didn't survive verification

Shown so you can see what's out there — **do not cite these as fact**:

| Claim | Vote |
|---|---|
| SpicyChat — SimilarWeb: 74.1M monthly visits (trailing 3-mo) | 0–3 |
| Janitor AI — SimilarWeb: 126.8M visits/3mo, +14.9% MoM growth | 0–3 |
| Character.AI — SimilarWeb: 180.7M visits in Apr 2026; DemandSage repeats the figure | 0–3 |
| Character.AI — DemandSage: valuation "dropped from $2.5B peak (2024) to $1B (2025)" | 0–3 |
| Character.AI — GetLatka: 2024 ARR $32.2M (up from $15.2M in 2023) | 1–2 |
| Character.AI — Google's Aug 2024 deal "bought out investors at a $2.5B valuation" | 0–3 |
| Replika — GetLatka: $14M 2024 revenue; $4.8M by mid-2026 | 0–3 |
| Replika — GetLatka: valuation estimate $41.9M | 1–2 |

**Why SimilarWeb kept failing verification**, worth flagging for future research: these
are mobile-app-first or Discord-distributed products a web-traffic panel plausibly
under/over-counts inconsistently. Treat any SimilarWeb figure for this category with
skepticism generally, not just the ones flagged here.

### 7.5 Industry-wide (not per-platform)

The one verified data point covering the whole category, not a single company —
Appfigures mobile app-store spend data via TechCrunch (12 Aug 2025) [Soft]:

- **$82M** in H1 2025 consumer spend, **+64% YoY**
- On track for **>$120M** for full-year 2025
- **$221M** lifetime consumer spend across **220M** lifetime downloads
- Revenue-per-download rose **$0.52 (2024) → $1.18 (2025)**

Caveat: this is Apple App Store + Google Play **gross consumer spend** (pre-store-cut),
a third-party analytics estimate, not audited company revenue — and it **structurally
excludes web-only billing**, which likely understates Character.AI (large web presence)
and fully misses Chub.ai (web-only distribution).

### 7.6 Follow-up leads for the next research pass

- **Targeted per-platform searches** (company blog posts, app-store ranking proxies,
  investor press releases, alternative traffic estimators) for Replika, Chai, CrushOn
  AI, Talkie, Nomi, Kindroid, DreamGF, Candy AI, and Muah AI — none returned a single
  corroborated claim in this pass; a narrower, platform-by-platform pass (rather than a
  single 13-platform sweep) may surface something.
- **Did Character.AI's reported Aug 2025 sale/fundraise talks conclude**, and at what
  terms? Unresolved as of this compile date.
- **Is the $120M FY2025 industry projection confirmed** now that the year has closed,
  and does a version exist that includes web billing (would materially raise the total)?

---

## 8. Open questions & caveats

**Resolved in the latest round** (was previously unknown): Candy AI is a **single paid plan +
tokens** (not 3 tiers); Kindroid's full Free/Standard/Ultra/MAX feature caps; Nomi is confirmed
single-tier; Figgs is effectively free; Muah's 3-tier VIP/UHD/ULTRA shape (prices reported, not
top-25 verified); verified unit-cost anchors (image ~$0.015, text rates, Candy token per-action
costs).

**Still not resolved (treat as unknown, not false):**

- **CrushOn / DreamGF exact per-tier caps** — numbers conflict across blogs and were refuted;
  only the ranges ($5.99–$49.90 CrushOn; image-cap ladder DreamGF) and 16K context (CrushOn)
  are directional.
- **Chub's** true billing cadence and free cap; **SpicyChat's** real free daily-message cap
  (100 vs 150 vs 2000 across sources). _(Janitor now resolved — see §5.5.)_
- **Per-tier hard limits for C.AI, Nomi, Candy, Talkie, Replika** beyond what §5.4 documents —
  several message/voice/rate ceilings remain **undoc.** (undocumented by the vendors themselves).
- **Poe's per-model compute-point costs** (needed to convert point pools → message allowances).
- **Which specific models unlock at which tier** — the weakest verified dimension across the
  whole study (SpicyChat's map refuted 0-3). Biggest remaining lever on real inference cost.
- Credible **freemium free-to-paid conversion rates** and the whale/power-user tail share.
- Real **per-message $ cost** on a small operator's owned/quantized model vs. retail API.

**Global caveats:**

- **Time-sensitivity:** all pricing/model/cost figures are mid-2026 snapshots; companion-app
  pricing drifts quarterly, varies by region and app-store-vs-web, and runs frequent flash
  sales. Character.AI's "under 1¢/hour" and "33×" are June-2024 and predate the open-source
  pivot — a peak-optimization ceiling, not portable unit economics.
- **Source mix:** technical/feasibility claims rest on primary peer-reviewed papers (strong).
  Product-landscape and margin claims lean on VC/analyst research on private companies (no
  audited financials) and review blogs (some tracing to shared source families). The
  margin/whale figures are illustrative models, directionally sound but not measured
  companion-app data.
- **Author's models:** every margin % in §5.2 is derived from the stated cost-per-message and
  median-usage assumptions — change those and the table moves.
- **Refuted claims** (do not cite): Character.AI "13.5× cheaper than APIs"; the multi-agent
  extension of perspective-bounded memory; Janitor free cap + Pro tier; Chub 4-month
  blocks + 59-msg cap; SpicyChat model-per-tier map; several stale Kindroid/Replika/Nomi tier
  structures.

## 9. Sources

**Generative agents / technical (primary):**
- Park et al. 2023, "Generative Agents" — arXiv 2304.03442 (ar5iv.labs.arxiv.org/html/2304.03442)
- G-Memory (NeurIPS 2025) — arXiv 2506.07398
- Collaborative Memory (Accenture, ICML 2025) — arXiv 2505.18279
- "Staying In Character" (June 2026) — arXiv 2606.25632
- "Governed Collaborative Memory" (May 2026) — arXiv 2605.04264
- LARP (Dec 2023) — arXiv 2312.17653
- Multi-agent orchestration survey — MDPI Future Internet 18(6):326 (2026) — doi.org/10.3390/fi18060326
- Memory survey (Dec 2025 / Jan 2026) — arXiv 2512.13564

**Economics / product / pricing:**
- Character.AI inference blog — blog.character.ai/optimizing-ai-inference-at-character-ai
- Character.AI Pipsqueak 2 — blog.character.ai/pipsqueak2-and-more; 404 Media "lobotomized" — 404media.co
- Sacra Character.AI — sacra.com/c/character-ai
- Google–Character.AI deal — axios.com/2024/08/05/google-characterai-venture-capital
- PYMNTS / TechStartups (Character.AI costs & sale talks) — pymnts.com, techstartups.com
- AI unit economics framework — digitalapplied.com/blog/ai-unit-economics-pricing-margins-services-2026-framework
- RevenueCat AI margins — revenuecat.com/blog/growth/ai-feature-cost-subscription-app-margins
- Inworld funding — news.crunchbase.com; Naavik AI NPCs — naavik.co/digest/ai-npcs-the-future-of-game-characters
- Hidden Door — forbes.com (Aug 2025), skywork.ai guide

**Company scale / funding & valuation (§7):**
- Reuters via Calcalist (Nov 2023 talks) — calcalistech.com/ctechnews/article/sy06wllflg
- DeepLearning.AI The Batch (Aug 2024 deal) — deeplearning.ai/the-batch/google-acquires-character-ai-talent-and-tech-in-strategic-move
- Yahoo Finance (MAU, valuation history) — finance.yahoo.com/news/google-paid-2-7b-rehire-182946950.html
- CB Insights — cbinsights.com/company/kindroid
- **Refuted/unreliable in this pass — cited only to document what circulates, not as fact:**
  GetLatka (getlatka.com/companies/character.ai, getlatka.com/companies/replika.ai),
  SimilarWeb (similarweb.com/website/{character.ai,janitorai.com,spicychat.ai}),
  DemandSage (demandsage.com/character-ai-statistics)
- TechCrunch / Appfigures (industry-wide app-store spend) — techcrunch.com/2025/08/12/ai-companion-apps-on-track-to-pull-in-120m-in-2025

**Vendor pricing pages (primary):**
- Poe — poe.com/subscription_plans, help.poe.com
- Character.AI — character.ai/subscribe, support.character.ai
- Kindroid — kindroid.ai/docs/article/subscriptions
- SpicyChat — docs.spicychat.ai/advanced/tokens-and-context
- Chai — chai-ai.com/pricing
- Talkie (observed paywall) — adapty.io/paywall-library/talkie-ai-chat-with-character

**Secondary/review (directional):** eesel.ai, costbench.com, aicompanionpick.com, autogpt.net,
wiki.nomi.ai, pocketanimus.com, roborhythms.com, weavai.app, docs.chub.ai, help.janitorai.com.
