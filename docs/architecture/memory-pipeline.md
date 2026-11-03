# The memory pipeline — extraction, summarisation, recall & prompt composition

*A complete walkthrough of how Char remembers a conversation: how facts are
**detected** (entity extraction), how old history is **compressed** (summarisation),
how memories are **recalled** back into context (entity + vector recall), and the
exact **order** everything is assembled into the prompt. Includes the cost model
and worked examples.*

*Companion docs: [`memory.md`](memory.md) is the canonical "current truth" for the
dynamic entity store; [`lorebooks.md`](lorebooks.md) covers authored lore;
[`../roadmap/memory-extraction-improvements.md`](../archive/memory/memory-extraction-improvements.md)
is the decision doc for the extraction reliability/cost work (Part 1.5 below);
[`./billing-reserve-and-reasoning.md`](./billing-reserve-and-reasoning.md) is the
billing model (Part 1.6).*

---

## 0. The three memory tiers at a glance

Char has **three** independent mechanisms that put "memory" into the prompt. They
have **separate triggers, separate pointers, and separate prompt positions** — none
of them triggers another.

| Tier | Holds | Trigger | When in turn | Prompt position |
|---|---|---|---|---|
| **Entity store** ("Memory") | distilled entities (cast/places/facts) | message-count **cadence** | **after** the reply (writes); **before** (injects) | system block, `World info · …` before character |
| **Rolling summary** | prose digest of older history | context-budget **overflow** | **before** the reply | system block, "Story so far" |
| **Vector memory** | raw past messages, embedded | **every turn** | **before** the reply | end of message array, "Relevant earlier moments" |

Plus authored **lorebooks** (canon bound to the character) which share the same
injection engine as the entity store — see [`lorebooks.md`](lorebooks.md).

Key source files:

| Concern | File |
|---|---|
| Entity extraction (writer) | `src/lib/entity-extraction/index.ts` |
| Entity store + memory-book builder | `src/lib/memory/chat-memory-entities.ts` |
| Entity table | `src/db/schema/chat-memory.ts` |
| Summarisation policy | `src/lib/memory/chat-summarisation.ts` (LLM call in `src/lib/memory/summariser.ts`) |
| Vector recall | `src/lib/memory/chat-memory.ts` (primitives in `src/lib/memory/vector-memory.ts`) |
| Injection/selection engine | `selectEntries()` in `src/lib/lorebooks/lorebooks.ts` |
| Prompt assembly | `compose()` in `src/lib/prompts/prompt-composer.ts` |
| Per-turn orchestration | `src/app/api/chats/[id]/messages/route.ts` |
| Settings + defaults | `src/lib/settings/settings-schema.ts` |

---

# Part 1 — Entity extraction (the "writer")

## 1.1 What it is

Per-chat, self-writing store of **entities** — `character` (Cast), `location`
(Places), `fact` (Facts) — in the `chat_memory_entity` table. An LLM reads new
messages and emits upserts; the rows are later injected back via the lorebook
engine (Part 3.2). This is the **writer half** of the dynamic Memory tier; full
schema + isolation model is in [`memory.md`](memory.md).

## 1.2 How many messages get sent to the extractor?

**Not a fixed number — it's the unprocessed tail since the last extraction.**
(`entity-extraction.ts:281-287`)

```ts
slice = history.slice(chat.extractedThrough, total).filter(m => !m.hidden)
```

- `chat.extractedThrough` is a **high-water-mark pointer**. Each pass reads
  everything added since the last pass, then advances the pointer to the end. So
  it's a **non-overlapping rolling window** — every message is read exactly **once**.
- At the default cadence (`memoryExtractionEveryNTurns = 3`), the gate fires every
  other turn (see 1.3), so the slice is typically ~2 turns (the last two user
  messages + their replies).
- The extractor does **not** re-send old message text. Beyond the new slice it only
  receives a compact **roster** (names + descriptions of known entities, via
  `renderRoster`) so it extends/dedupes rather than re-reading history.
- Hidden messages are dropped from the slice, but the pointer still advances past
  them (`:289-292`).

## 1.3 The cadence — what triggers extraction

The gate (`entity-extraction.ts:283-285`):

```ts
everyN = max(1, floor(settings.memoryExtractionEveryNTurns || 1))
if (total - fromSeq < everyN) return;   // total = history.length, fromSeq = extractedThrough
```

> ### ⚠️ The "turns" wart: the gate counts **messages**, not turns
> `total` is `history.length` (messages), and a normal turn = **2 messages**
> (1 user + 1 assistant reply). So `memoryExtractionEveryNTurns = N` actually means
> "run once every **N messages**." Effective cadence in turns is `ceil(N/2)`:
>
> | `everyN` | Name implies | Actually fires |
> |---|---|---|
> | 1 | every turn | every turn |
> | 2 | every 2 turns | **still every turn** (2 ≥ 2) |
> | 3 | every 3 turns | every **other** turn |
> | 4 | every 4 turns | every other turn (same as 3) |
> | 5 | every 5 turns | every **3rd** turn |
> | 6 | every 5 turns | every 3rd turn (same as 5) |
>
> `2` buys nothing; `3` is the smallest value that actually reduces frequency —
> and is the **default** (`memoryExtractionEveryNTurns` defaults to `3`, per
> [`memory.md`](memory.md) and `settings-schema.ts`). Odd/even pairs collapse.
> Fixing this (count assistant turns, or rename the setting) is tracked in the
> roadmap.

### Worked example — a real dialogue at `everyN = 3`

Character **Bram** (tavern keeper); user plays **Kael**. The extractor check runs
**after each reply**; at that moment the counter includes the user message *and*
the reply just produced.

**Turn 1**
- 🧑 Kael (msg 0): *pushes open the tavern door* "Got a room for the night?"
- 🍺 Bram (msg 1): *looks up from a mug* "Aye. Two silver. Name's Bram."
- → check: `total=2, ptr=0, 2−0=2`. `2 ≥ 3`? **No → SKIP.** ptr stays 0.

**Turn 2**
- 🧑 Kael (msg 2): "I'm Kael. I'll take it. I'm hunting a woman named **Marra** — she come through?"
- 🍺 Bram (msg 3): *darkens* "Marra? Left for the capital three days back. Owed me coin."
- → check: `total=4, ptr=0, 4−0=4`. `4 ≥ 3`? **Yes → RUN.** Reads msgs 0–3, writes:
  ```
  Kael  (character) — a traveler, arrived seeking someone
  Bram  (character) — tavern keeper
  Marra (character) — left for the capital 3 days ago, owes Bram money
  ```
  ptr → 4.

**Turn 3**
- 🧑 Kael (msg 4): "Did she say *why* the capital?"
- 🍺 Bram (msg 5): "Somethin' about her brother in the royal guard."
- → check: `total=6, ptr=4, 6−4=2`. `2 ≥ 3`? **No → SKIP.** ptr stays 4.
  ⚠️ "brother in the royal guard" is said but **not yet stored** — it sits in the
  unprocessed window.

**Turn 4**
- 🧑 Kael (msg 6): "I'll ride out at dawn. Anything else about her?"
- 🍺 Bram (msg 7): "Scar over her left eye. Hard to miss."
- → check: `total=8, ptr=4, 8−4=4`. `4 ≥ 3`? **Yes → RUN.** Reads msgs 4–7, sees the
  roster, and **updates Marra**: brother in the royal guard; scar over left eye.
  ptr → 8.

**Result:** fired on turns 2 & 4, skipped 1 & 3 — every other turn, batching 2
turns of dialogue per run. Nothing is lost; the turn-3 detail is just deferred to
the turn-4 run. The same dialogue at `everyN = 1` would fire after every turn and
capture the brother detail one turn sooner — at the cost of 4 extractor calls
instead of 2.

## 1.4 Detection latency — is there a delay?

Two structural delays; **no** "needs N sightings" rule (a single pass can create an
entity from one mention — it's the model's salience call, not a repetition gate).

1. **Inherent 1-turn latency, always present (even at cadence 1).** Extraction runs
   **post-reply, off the critical path** (`entity-extraction.ts:274-275`). Order per
   turn: (a) compose prompt — injects entities **already in the store**; (b) generate
   reply; (c) *then* extract new entities. So an entity first appearing in turn T is
   written at the **end** of turn T and only **injectable from turn T+1**.
2. **Cadence delay, only if `everyN > 1`.** Detection lags up to `everyN−1` extra
   messages until the gate fires (see the turn-3 → turn-4 deferral above).

**Failure caveat (updated 2026-07-04):** if a pass **fails** (a `content_filter`
refusal, `length` truncation, or format drift — the tri-state `failed` outcome,
Concern 1b), the pointer is **HELD**, not advanced — so the slice is **retried next
turn** (or handed to the escalation router, Concern 3), and the window is **not
billed**. (Pre-1b the pointer advanced on any refusal, permanently losing that
slice's facts — the old "silent miss.") To stop a *persistently*-failing chat from
retrying every turn forever, a per-chat **circuit-breaker** (`chat.extraction_failures`,
Concern 7) pauses the AUTO pass after `EXTRACTION_FAILURE_BREAKER` (=3) consecutive
failures; the Memory drawer shows "memory updates paused," and editing a message (or a
later success) resumes it. Manual capture (`(remember: …)` / "Remember this") still
works while paused.

## 1.5 Requirements & priorities — the three open concerns

From [`../roadmap/memory-extraction-improvements.md`](../archive/memory/memory-extraction-improvements.md)
(status: **proposed, not yet built**). All three compound: a long session does a
**second premium-model call every turn that sometimes returns garbage**.

### Concern 1 — Structured output instead of "prompt + hope for JSON"
- **Today:** the model is told "Output ONLY a JSON object…"; `parseUpserts()` slices
  first-`{` to last-`}` and `JSON.parse`s it; failure → `refused`, write skipped,
  pointer still advances.
- **Recommendation: Option A + B fallback** — use provider structured output
  (`response_format: json_schema strict` or a forced tool call) **where the model
  supports it**; keep the tolerant parser as fallback.
- **Hard caveat:** BYOK + managed across many OpenRouter providers means
  structured-output support is uneven, and some providers apply **stricter content
  filters in JSON/tool mode** — which would break NSFW chats. So structured output
  must be **capability-gated, never the only path.**

### Concern 2 — Manual trigger + cheaper cadence
- **Today:** cadence defaults to `3` (every other turn — 1.3); each run is a billed
  extraction call. Free manual capture already exists (`(remember: …)`, "Remember this").
- **Recommendation:** keep the cadence off per-turn (already done — the default
  moved from `1` to `3`); add an explicit **"Update memory now" button** in the
  Memory drawer; optionally a heuristic gate
  (skip turns with no proper nouns / very short turns).
- **Open:** keep auto-on at a higher cadence, or flip to **manual-first**?

### Concern 3 — A dedicated extraction model, not the turn model
- **Today:** model resolves as `memoryModel || summaryModel || connection.model`;
  `memoryModel` defaults to `""`, so it falls back to the expensive creative **turn
  model** for a pure JSON task.
- **Recommendation:** set a cheap dedicated `memoryModel` default in the managed
  catalog (fast mini/8B-class, good at JSON); add a **router that escalates to the
  turn model on refusal/parse-failure**. Avoid multi-model ensembles.
- **Hard constraint:** the dedicated model **must be NSFW-tolerant** — a refusing
  cheap model silently breaks extraction on adult chats.

**Should the extraction model support tool calling?** **Not required, but preferred.**
The prompt-only path always remains as fallback (Concern 1 Option B), so a cheap
model without tool calling still works. But cheap models benefit *most* from schema
enforcement, so a model that *does* support structured output is the better pick —
**provided** its structured-output mode stays NSFW-permissive (some providers
filter harder in tool/JSON mode). Selection priority: (1) NSFW-tolerant *including
in structured mode*, (2) cheap + good instruction-following, (3) supports structured
output. Never make tool calling a hard requirement — it would knock out permissive
models and conflict with (1).

**Concern 1 and 3 are coupled.** Concern 3 alone makes extraction cheaper but *less*
reliable (cheap models emit messier JSON); Concern 1 is what makes the cheap model
trustworthy. Do them together — but the doc sequences **Concern 3 first** (a config
default + a catalog entry = immediate COGS drop), then Concern 1, then Concern 2.

**Should a BYOK user pick their extraction model?** **Yes (decided this session):**
- **Managed users:** *no picker* — they silently get the cheap catalog default.
- **BYOK users:** an **optional** "Extraction model" picker, defaulting to "Same as
  chat model" (`memoryModel = ""`), living in the **Memory settings block** (next to
  the existing summariser-model override), using the existing **model-picker dialog**
  (not a free-text box). Helper text must surface the NSFW caveat + the
  fallback-to-chat-model behaviour, and ideally a structured-output capability hint.
- This is the decision: option (a) default-to-turn-model **plus** (b) BYOK opt-in;
  option (c) (managed model on BYOK chats) is rejected.

> **✅ Shipped (2026-07-04).** Built as an optional dropdown (`ModelSelect` over
> `GET /api/connection/models` — the same source the chat picker uses, not a free-text box and
> not the full picker *dialog*) in a dedicated **"Character memory"** settings section
> (`src/app/(app)/settings/memory-model-field.tsx`). Unset = chat model; a picked model that
> refuses falls back via 2.1's router; helper text surfaces the fallback behaviour. Managed
> users are unaffected (they silently get the cheap catalog default). See
> [`memory.md`](./memory.md) and the improvements-doc Concern 3.

## 1.6 Cost & billing

Extraction is **already metered and debited** today (`entity-extraction.ts`):
`recordUsage({ kind: "extraction" })` for telemetry, and `debitWallet({ source:
"extraction" })` **only for managed (`charModel`) chats** — **BYOK extraction does
not debit** (it runs on the user's own key, so the cost lands on their provider
account). Charged at the **branded catalog price** (margin baked in), with
`commissionPercent: 0` (no second markup — the branded price *is* the all-in price;
billing doc §3).

**A refused call is NOT billed (Concern 7, 2026-07-04).** A `failed` outcome holds the
pointer and returns before billing, so a plain refusal costs the user nothing. The one
call that *did* burn tokens for zero value — the escalation router's failed *cheap*
call (Concern 3 metered both the cheap and the recovered turn-model call) — is now
**suppressed**: neither its wallet debit **nor** its `usage_event` row is written; the
platform **absorbs it as COGS**. Only the committed (recovered) call is billed. A
legit-**empty** turn (`status: nothing_new`) is still billed — it did real work and
found nothing. The circuit-breaker (above) caps how many failing round-trips a stuck
chat can rack up before the AUTO pass stops.

### The formula

Variables (the two implicit token counts named explicitly):

| Symbol | Meaning |
|---|---|
| `TM` | prompt tokens into the **roleplay** model |
| `GR` | completion tokens the **roleplay** model generates |
| `XI` | prompt tokens into the **extractor** (slice + system prompt + roster) |
| `XO` | completion tokens the extractor emits (the JSON) |
| `MRP_IN`, `MRP_OUT` | your **provider cost** per in/out token for the roleplay model |
| `ME_IN`, `ME_OUT` | your **provider cost** per in/out token for the extractor |
| `COM` | commission **multiplier** (e.g. `1.25` = 25% markup) |
| `N` | extraction cadence (run once every `N` messages) |

Base cost (what *you* pay the provider):

```
B_RP = TM·MRP_IN + GR·MRP_OUT
B_ME = XI·ME_IN + XO·ME_OUT
```

Per-turn charge and profit (extraction amortised over `N`):

```
CHARGE = COM · (B_RP + B_ME / N)
PROFIT = CHARGE − cost = (COM − 1) · (B_RP + B_ME / N)
```

> Assumption: `MRP_*` / `ME_*` are your **cost**; `COM` is the markup. In code the
> branded catalog price already equals `cost × COM` and `commissionPercent = 0`, so
> `quoteFromTokensPriceMicro(charModel.price, …)` ≡ `COM · B` and `baseCostMicro` ≡ `B`.
> **BYOK = charge 0, pay 0.**

### Worked numeric example

`TM=4000, GR=400, XI=700, XO=120, COM=1.25, N=3` (the default cadence). Prices per
**million** tokens:

| Model | IN ($/M) | OUT ($/M) |
|---|---|---|
| MRP (premium RP) | 3.00 | 15.00 |
| ME (cheap 8B) | 0.05 | 0.10 |

```
B_RP = 4000·(3/1e6) + 400·(15/1e6)     = 0.012    + 0.006    = $0.01800
B_ME = 700·(0.05/1e6) + 120·(0.10/1e6) = 0.000035 + 0.000012 = $0.0000470
CHARGE = 1.25 · (0.01800 + 0.0000470/3) = $0.022520
PROFIT = 0.25 · (0.01800 + 0.0000470/3) = $0.004504
```

A single extraction call is **$0.000047 — ~0.26% of the turn**, and amortised over
the default cadence `N=3` it adds only ~$0.0000157 (~0.09%) per turn. That's the
payoff of Concerns 2+3.

**Contrast — reusing the roleplay model for extraction (today's `memoryModel=""`):**
price `B_ME` at MRP rates → `700·(3/1e6) + 120·(15/1e6) = $0.00390` — **~83× more**,
adding **~22% on top of every turn** instead of 0.26%. Same formula, only the per-token
prices swapped. That delta is the money Concern 3 saves.

**Reserve caveat:** extraction is **debited but not reserved** (the reserve/settle gate
covers only the turn — billing doc §1–2), so the `B_ME/N` term can push a near-zero
wallet slightly negative. Fold `B_ME/N` into `reserveTurn`'s hold if that matters.

---

# Part 2 — Summarisation (the "compressor")

## 2.1 What it is / vs. extraction

A single **rolling prose summary** that *replaces* older messages in the prompt so
the conversation fits the context window. Unlike extraction (entities, post-reply),
it runs **before** the reply (`route.ts:130`, ahead of `compose()` at `:164`), so the
freshly-updated summary feeds *this* turn's reply.

## 2.2 What triggers a summary refresh

**Not a cadence — context pressure.** It fires when the verbatim recent history
outgrows its allotted space (`chat-summarisation.ts:82-99`). Two modes:

**Budget mode (modern default, when a `contextBudget` is passed):**
1. Walk newest→oldest, keeping messages verbatim until kept tokens would exceed
   `historyBudget` (the history slice of the model's context budget); always keep ≥2
   turns (`budgetKeepFrom`).
2. That boundary is `keepFrom`; everything older (and not yet summarised) is folded in.
3. **Guard:** `if (keepFrom <= summarisedThrough) return` — only fires when new old
   messages have actually spilled out of the budget.

Effectively: *"recent verbatim history no longer fits → fold the overflow into the
summary."* Early in a chat it never fires; once the tail fills the budget it fires
roughly **every turn**, trimming a turn off the front each time.

**Legacy fixed-count mode (no budget — fallback):**
- **Trigger:** `total − summarisedThrough > summaryThreshold` (default **20**).
- Keep the last `summaryKeepRecent` (default **10**) verbatim; summarise the rest.

## 2.2b Which model writes the summary (audit S1)

Mirrors extraction's Concern-3 router, one pointer over:

- **Managed:** the catalog root's `summaryModelId` when an admin has pinned one
  (admin "Char models" → *Rolling summary*), else the chat's own turn model. It
  **ships UNSET**, so out of the box nothing changed: a char-deep chat still
  summarises on char-deep at char-deep's price.
- **BYOK:** `settings.summaryModel || connection.model`.
- **Refusal → escalate once** to the turn model (`connection.model` on BYOK).
  Detection is STRUCTURAL — `finish_reason: content_filter`, or an empty
  completion — never prose keyword-sniffing, because a faithful summary of NSFW RP
  legitimately contains "she refused" (`summaryAttemptFailed`, `summariser.ts`).
- **When even the escalation fails, nothing commits.** No write, no pointer
  advance, no bill; the slice is retried next turn. (An empty completion used to be
  written straight into `chat.summary`, ERASING the running summary and advancing
  the pointer past a slice that was never summarised.)
- Only the **committed** call is billed, on the unchanged `<chatId>:<foldTo>`
  refId. A refused primary is a confirmed zero-value call the platform absorbs as
  COGS (extraction's Concern-7 rule).

## 2.3 It's incremental ("rolling")

Each refresh folds only the **new slice** `[summarisedThrough, keepFrom)` into the
**previous** summary (`previousSummary: chat.summary`), then advances
`summarisedThrough`. It never re-summarises the whole history. Hidden messages are
excluded. Billed `kind: "summary"` (managed only), same branded-price seam,
idempotent on `(chat, summarisedThrough)`.

## 2.4 Worked example (legacy counts: threshold 20, keepRecent 10)

| Point | `total` | `summarisedThrough` | `>20`? | Action |
|---|---|---|---|---|
| Turns 1–10 | 20 | 0 | No | nothing — all verbatim |
| **Turn 11** | 22 | 0 | Yes | summarise msgs 0–11; keep 12–21; ptr → 12 |
| Turns 12–16 | 24–32 | 12 | No | nothing yet |
| **Turn 17** | 34 | 12 | Yes | summarise msgs 12–23; keep 24–33; ptr → 24 |

Legacy mode summarises in **chunks every ~10 turns**, the verbatim window breathing
between 10 and 20 messages. **Budget mode is smoother** — once full it trims a turn
nearly every turn.

## 2.5 Trigger contrast

| | Summarisation | Extraction |
|---|---|---|
| Trigger | verbatim history exceeds **context budget** (or 20-msg threshold) | **N messages** accrued (cadence) |
| When in turn | **before** the reply (feeds it) | **after** the reply |
| Unit | size / tokens | message count |

Summarisation is **demand-driven by how full the context is**; extraction is
**clock-driven by message count**. That's why summarisation has no "every N" dial.

---

# Part 3 — Recall (the "reader")

"Recall" is **two independent systems** that put memory back into the prompt.

## 3.1 Entity recall — keyword-triggered injection

Stored entities are turned into a throwaway in-memory **lorebook** and run through
the *same* `selectEntries()` engine the authored lorebooks use.

**Step A — entities → memory book** (`buildMemoryBook`, `chat-memory-entities.ts:369`):
- `name + aliases` → **trigger keys**
- `description + state` → injected **content** (labeled `Character: Marra / … /
  Currently: …`, rendered as a `# World info` data block — never as instructions)
- `pinned` → **`constant: true`** (always include, no keyword needed)
- `salience` → **priority** (pinned gets +1000)
- `position: BEFORE_CHAR`, `scanDepth: 6`

**Step B — selection each turn** (`selectEntries`, `lorebooks.ts:731`), fed the
**last 12 non-hidden messages** as `recentTexts` (`selectLoreEntries` in `prompt-composer.ts`):
1. `constant`/pinned entries → **always included**.
2. Everything else is **keyword-gated**: take the last `scanDepth` (6) recent texts,
   join them, check if any key matches (case-insensitive, whole-word). No hit → not
   recalled this turn.
3. Matched entries **sorted by priority**, **kept until the world-info token budget**
   fills (lowest priority drops first).

So: **an entity is recalled when its name/alias is mentioned again in ~the last 6
messages — or every turn if pinned.**

### Example (continuing the Marra dialogue)

Forty turns later, Marra's opening messages have long scrolled out:
- You type *"Has anyone heard from **Marra**?"* → key `Marra` hits → her entry fires →
  `Marra — left for the capital, owes Bram, brother in the royal guard, scar over
  left eye` is injected → Bram answers in character.
- **Pinned** Marra → injected **every turn** regardless of mention.
- Oblique reference *"the woman who owed you coin"* → **keyword path misses** (no
  "Marra" token). That gap is what vector recall covers ↓.

## 3.2 Vector / semantic recall

`recallMemories` (`chat-memory.ts:45`) runs **every turn** (gated only on
`vectorMemoryEnabled`), **independently of summarisation** — separate pointer
(`vectorIndexedThrough`), separate window (`vectorProtectRecent`). Each turn it does
two things:

1. **Index** (`:56-70`): turns that have aged past the protect window —
   `[vectorIndexedThrough, total − vectorProtectRecent)`, non-hidden — get embedded
   (with a speaker label) and stored; pointer advances. A message is embedded **once
   it's older than `vectorProtectRecent` (default 6) recent messages**, *not* when
   summarisation runs.
2. **Recall** (`:72-99`): **hybrid dual-query RRF** — query A = the recent window
   (`vectorQueryMessageCount`, default 3), query B = the last user message alone —
   each searched (`vectorRetrieveTopK·2`, threshold `vectorScoreThreshold` default
   0.3), fused by Reciprocal Rank Fusion, filtered to messages older than the protect
   window, capped at `vectorRetrieveTopK` (default 4).

Because it's **similarity-based, not keyword-based**, it catches *"the woman who owed
you coin"* → surfaces the original *"Marra owed me coin"* message even with no shared
words. It uses a **local embedding model** (no API key, no external service).

> **Common misconception:** vector recall is **not** tied to summarisation. It runs
> every turn and would behave identically with summarisation disabled. The two share
> only the loose notion of "old messages handled specially" — their boundaries move
> on different clocks (`summarisedThrough` ≠ `vectorIndexedThrough`).

## 3.3 Recall contrast

| | Entity injection | Vector recall |
|---|---|---|
| Recalls | distilled **entities** (name → desc + state) | **raw past messages** |
| Triggered by | **keyword match** on name/alias (or pinned) | **semantic similarity** |
| Catches an oblique/synonym reference? | ❌ (needs the literal name) | ✅ |
| Always-on option | ✅ pinned every turn | ❌ top-K by relevance |
| Budget | world-info token budget, priority-ordered | top-K count |

Deliberately layered: the entity store gives **structured, canonical, always-
consistent** facts on a name hit; vector recall is the **fuzzy net** for relevant
earlier moments the keyword path misses; the summary carries the **gist** of
everything older.

---

# Part 4 — Prompt composition order

`compose()` (`prompt-composer.ts`) assembles **two head system messages** (the
stable/volatile split, audit C1 — 2026-08-27), then the **conversation message
array**. The STABLE PREFIX changes only when the user edits card/persona/
settings, so provider-side automatic prefix caching (DeepSeek-style) survives
turn-to-turn; everything that rewrites per turn — lorebook hits, the entity
memory book, the summary, author's notes — rides the VOLATILE message after it.
The partition is `isStablePrefixPart()` and the byte-identity is pinned by
`prompt-composer.cache-prefix.test.ts`. Top to bottom:

```
┌─ SYSTEM MESSAGE 1 — STABLE PREFIX (cacheable) ───────────────────┐
│  1. Operating rules (precedence preamble)                        │
│  2. System prompt (card or operator)                             │
│  3. Content rules (NSFW)                                         │
│  4. Character description / personality / scenario               │
│  5. Demoted card directives (untrusted imported cards)          │
│  6. Persona description                                          │
│  7. Example dialogue                                            │
└──────────────────────────────────────────────────────────────────┘
┌─ SYSTEM MESSAGE 2 — VOLATILE (rewrites per turn) ────────────────┐
│  8. Author's note (if positioned "top")                          │
│  9. ▶ World info · BEFORE char   ← ENTITY MEMORY (+ authored lore)│
│ 10. ▶ World info · AFTER char    ← (entity/lore w/ AFTER_CHAR)    │
│ 11. ▶ "Story so far (summary of earlier events)"  ← SUMMARY      │
│ 12. Author's note (in-prompt / bottom)                          │
│ 13. Style guard (always present → the head is always 2 messages) │
└──────────────────────────────────────────────────────────────────┘
   … verbatim conversation history (with depth injections inline) …
   ▶ "Relevant earlier moments (recalled from this conversation)"
                                   ← VECTOR RECALL (system role, bullets)
   [Continuity] reminder           ← strongest position, right before reply
   Post-history (card PHI / jailbreak) — final user message
```

**Where each memory channel lands & why:**

- **Entity memory** → the VOLATILE head message, `World info · <name>`
  (`buildMemoryBook` stamps `position: BEFORE_CHAR`; since the C1 split
  before/after-char order only orders entries *within* the volatile message —
  both land after the card blocks, because the memory book rewrites every
  extraction pass and would otherwise invalidate the cacheable prefix). (The
  `depth: 4` on memory entries is effectively unused — depth only applies to
  `AT_DEPTH_*` positions.)
- **Summary** → system block, "Story so far," after example dialogue (`:374-378`),
  trimmed to the summary budget for the active model.
- **Vector recall** → **end of the message array**, system-role "Relevant earlier
  moments" bullet list, **right before the continuity reminder** (`:667-679`) — the
  **strongest recency slot**, since a recalled moment matters most when freshest in
  the model's attention.

**Each bullet carries its rough position** — `- (earlier, turn ~40) …`
(`recallTurnOf(index)`, audit M3). The bullets are bare text otherwise, and the
model has no way to order two recalled facts that conflict ("she is in the tavern"
vs "she left"). The number is approximate by construction (a message index halved
into turns), hence the `~`.

**Two safety/dedup rules on the vector block:**
1. Only memories **older than the first verbatim message** are injected
   (`m.index < includedStartIndex`, `:662-666`) — never duplicate what's shown raw.
2. Under budget pressure the recalled-memory block is **dropped first** (before the
   summary is shortened) in graceful degradation (`:604-608`) — recall is the most
   expendable tier.

A single turn can carry **all three** channels at once: entity facts near the top,
the summary mid-system, vector-recalled moments at the bottom.

**Depth injections are clamped, never dropped.** The four things injected *inline in
the history* — persona@depth, author's note@depth, lorebook `AT_DEPTH_*` entries, and
the card's character note (`depth_prompt`) — sit next to the generation point precisely
because the user wants them to survive, so graceful degradation may not shed them. That
makes them the one part of the fixed block that must be **bounded** instead: each source
is clamped to a per-source ceiling (`depthInjectionCap` in `context-budget.ts`, a share
of `inputBudget` floored at `MIN_TOKEN_BLOCK`) *before* `fixedTokens` is finalised, and
the trimmed amount is reported as `budget.depthTrimmed`. None of the sources is
length-capped upstream — `persona.description`, `settings.authorsNote`, lorebook
`entry.content` and `depth_prompt` all accept arbitrary text — so without the clamp a
single long author's note could push the prompt past the model's whole context window
with nothing left to degrade (a 3.5k-token character note on a 4k model composed to
9.2k). Truncated beats vanished.

**The newest history turn is clamped too — same reason, different source.** The history
loop force-includes the most recent turn whatever it costs (the model must have something
to answer), which made it the *other* unbounded non-droppable source: `budget.overflow` is
computed from the **fixed** block, and history is not in it, so an oversized newest turn was
invisible to the very flag meant to catch an overflow. A pasted message therefore composed
to **12,351 tokens against a 4,096-token window with `overflow: false`** — through the
pre-flight gate, into the wallet reserve, out to the provider, and back to the user as
*"The AI provider is having trouble right now."* It is now clamped to what the history
budget can hold (same `clampToTokens`, same `[…]` marker), reported as
`budget.historyTrimmed`, and the `[chat:budget]` trace warns whenever it fires — we
truncated the user's own words, which must never be silent. **The message is still
STORED whole**; only the prompt copy is bounded.

Two mechanisms, two different questions, and neither substitutes for the other:
`MAX_MESSAGE_CHARS` (`text-limits.ts`, enforced by zod on `ChatRequestSchema.message` and
shared with the card sanitizer and the chat importer) asks *"is this input insane?"*; the
compose-time clamp asks *"does it fit **this** model's window?"* A message four orders of
magnitude under the cap still overflows a 4k model.

**The card itself is shrunk to fit — it is not a reason to refuse the chat.** Graceful
degradation can only shed the *expendable* tiers. What survives it — the card's
`description` / `personality` / `scenario`, the persona, the notes, the opener, the
post-history slot — is non-droppable (deleting a character's description erases the
character) and was unclamped, so a big card on a small model overflowed with nothing left
to shed: a **2,000-token description on a 4k model made every turn 400 forever**. Now the
fixed block is shrunk **proportionally** (the biggest source gives up the most), reported
as `budget.fixedTrimmed` and announced as `card-shrunk` in `degraded[]`, with a
`MIN_TOKEN_BLOCK` floor held back for the newest turn. `isShrinkable()` is an explicit
allowlist: the **precedence preamble** (the prompt-injection guard), the style guard and
the continuity reminder are NEVER cut — trading a context overflow for a safety or
behaviour regression is a bad trade at any window size.

**The same rule binds the memory pipeline** (`src/lib/prompts/token-clamp.ts` — one shared
implementation, because this fix had already been written three times in three files):

- **The extractor.** `planChunkRanges` must still emit a chunk for a message that exceeds
  the slice budget all by itself (an empty chunk would stall the pointer forever), so that
  chunk is over-budget *by construction* and is clamped before the call
  (`clampMessagesToBudget`, message count preserved). Unclamped it was a 15,004-token call
  against a 2,328-token budget → a hard error → three of those trip the chat's extraction
  circuit breaker and memory quietly pauses.

  **The slice budget is clamped to the window of the model actually CALLED, not just the
  turn model's.** The `budget` handed to `maybeExtractEntities` is derived from the turn
  model, but the chunks go to the *dedicated cheap extractor* (Concern 3), whose window is
  usually much smaller — char-extract is 32k under a 131k turn model. Planning off the turn
  budget alone sent an imported 43k-token history to the 32k extractor as **one** chunk: a
  deterministic over-context 400, retried identically until the backfill job parked
  `failed` (2026-08-08). The fix takes `min(turn-side slice budget, extractorWindow −
  safety margin − fixed prompt − output cap)` — the min also keeps a refusal-escalated
  chunk valid for the (≥ window) turn model, and the cheap extractor is **never silently
  swapped out** to dodge the limit. Managed windows come off the catalog; a BYOK
  `memoryModel` override uses `getModelCapabilities`; unknown → no extra clamp. Regression:
  `WINDOW-CLAMP` in `scripts/memory-tests.ts`.
- **The summariser.** Only its OUTPUT was ever budgeted; the transcript it folds in was
  rendered whole. Harmless turn-to-turn — but `invalidateDerivedFrom` **resets
  `summarisedThrough` to 0** whenever a message inside the summarised range is edited or
  truncated, and a 300-message chat on an 8k model then produced a 19,661-token call
  against a 7,424-token budget, failed, swallowed the failure, and **retried the identical
  doomed slice every turn — the summary was dead for good**. It now takes the longest slice
  that fits (`takeSliceWithinBudget`), folds it, and advances the pointer to **what it
  actually folded**, so a backlog *drains* across turns (one call per turn, same billing
  shape). The guarantee that makes it safe: the pointer always advances, even for a message
  wider than the whole budget — which is clamped rather than skipped.

If even the clamped fixed block still won't fit (a pathological config — e.g. a catalog
`contextWindow` smaller than the prompt scaffolding), `compose()` sets `budget.overflow`
and `/api/chats/[id]/messages` rejects the turn **before** the wallet reserve and the provider call,
with the standard `context_overflow` message from `upstream-error.ts`. Covered by
`npm run test:composer-degradation` (pure), `npm run test:token-clamp` (pure — the two
memory-pipeline reproductions above), and `npm run test:message-cap:e2e` (real HTTP: the
400 at the edge cap, the clamp on a 4k window, and a truncated-not-refused 200).

### How the accounting is kept honest (§11.16)

`compose()` is **five explicit stages** rather than one 555-line function, threaded via a
progressive state object so calling a stage before the one that produces its inputs is a
*compile* error, not a silently wrong prompt: `selectLoreEntries` → `buildSystemParts` →
`computeFixedTokens` (depth clamp + graceful degradation + shrink-to-fit) →
`selectHistoryWindow` → `assembleMessages`. Each is exported and unit-tested directly by
`prompt-composer-degradation-tests.ts`.

Every clamp above was found *after it shipped*, one unbounded source at a time, because the
budget was **predictive**: three separate token formulas (`fixedNonSystem` charges +8/memory
and a +16 base, the history loop charges +4/message, and the assembled estimate re-charges +4
across *every* message) were never reconciled against the real assembled prompt. **The
accounting loop closes that**: `assembleMessages` **re-measures the fully-assembled message
list** and sheds the oldest history turns until it fits `inputBudget` (the newest turn is
never shed). So the assembled prompt is bounded **by construction** — a future injection site
is caught by the re-measure instead of needing its own bespoke clamp discovered in production.

`overflow` is a **structural** decision, not an ordering convention. It is computed by
`computeOverflow(MustSendBlock)`, whose input can only carry the genuinely **non-droppable**
must-send core: `MustSendBlock` cannot even *name* the summary or the recalled memories (a
compile-time guard, `OverflowBlindToDroppables`, fails `tsc` if either field is added), and
the core it measures excludes **every** part graceful degradation can shed —
`isDroppableSystemPart`: example dialogue, non-depth lorebook, and the summary. This is what
makes `/api/chats/[id]/messages`'s **pre-flight** gate correct: it composes *before* memories are recalled
(with `retrievedMemories: []`), so `overflow` must be identical with and without them.

> **Why the droppable-exclusion matters (a re-audit fix, 2026-07-15).** Recalled memories
> inflate `fixedTokens`, which drives graceful degradation *deeper*. An earlier version measured
> `overflow` over a core that still contained a *surviving* droppable (an example dialogue that
> degradation simply hadn't needed to drop yet). So the memory-less pre-flight probe degraded
> *less*, kept a fat droppable in its must-send block, and could report `overflow = true` — a
> **spurious `context_overflow` 400 on a turn the real compose() would have sent**. Measuring
> `overflow` over the non-droppable core only makes it invariant to the memory reserve. Pinned by
> `prompt-composer-degradation-tests.ts` §13; the reject-before-money ordering is pinned by a
> source-structure guard in `context-budget-tests.ts` (overflow 400 precedes `maybeSummarise` →
> `reserveTurn` → `resolveUpstream`).

**Two acknowledged residuals** (documented, not bugs):
- The invariant the shed loop enforces is *`estimatedTokens ≤ inputBudget + safetyMargin`* (i.e.
  `≤ C − R`), not raw `inputBudget`. When shedding bottoms out at the single newest turn, the
  per-message framing the predictive path under-counts can leave the prompt a few tokens over
  `inputBudget` — absorbed by the safety margin (the reply reserve stays intact). The margin is
  `inputMargin` (`context-budget.ts`): the tokenizer margin (64 exact / 256 heuristic) PLUS 6 % of
  `C − R` (`PROVIDER_ESTIMATE_HEADROOM`), because OpenRouter rejects against its OWN token
  estimate, measured 4.5–5 % above the exact Llama-3 count (2026-11-02, the `char-rp`
  `context_overflow`). A flat margin can't absorb a proportional drift.
- `CONTINUE_NUDGE` (continue mode) is pushed onto the message list in `route.ts` *after*
  `compose()` returns, so it is outside `estimatedTokens`/`overflow`. It is a bounded ~40-token
  constant (not an unbounded source), and it *is* seen by the wallet reserve and the provider —
  only the budget bookkeeping omits it.

---

## Appendix A — Settings & defaults (`settings-schema.ts`)

| Setting | Default | Controls |
|---|---|---|
| `memoryEnabled` | `true` | entity extraction on/off |
| `memoryExtractionEveryNTurns` | `3` | extraction **cadence** (counts messages — see 1.3) |
| `memoryModel` | `""` | extraction model override (`""` → falls back to summary/turn model) |
| `summaryEnabled` | `true` | summarisation on/off |
| `summaryThreshold` | `20` | legacy: un-summarised messages before a refresh |
| `summaryKeepRecent` | `10` | legacy: messages kept verbatim |
| `summaryModel` | `""` | summary model override (admin-only UI today) |
| `vectorMemoryEnabled` | `true` | vector recall on/off |
| `vectorQueryMessageCount` | `3` | recent-window query size (query A) |
| `vectorRetrieveTopK` | `4` | recalled memories per reply |
| `vectorScoreThreshold` | `0.3` | min similarity to recall |
| `vectorProtectRecent` | `6` | recent messages kept out of the vector store |
| `worldInfoBudgetTokens` | `0` | world-info budget (0 → derived from context budget) |

## Appendix B — Open decisions & known issues

- **Extraction reliability/cost (Part 1.5):** the concern list has grown to 1–10 and
  several are now **built** — Concern 1/1b (structured output + tri-state detection),
  3 (dedicated cheap extractor + refusal→turn-model router), 6/8 (metering idempotency +
  concurrency CAS), and **7 (circuit-breaker + refund-on-detected-refusal, 2026-07-04)**.
  Live status per concern lives in
  [`../roadmap/memory-extraction-improvements.md`](../archive/memory/memory-extraction-improvements.md);
  execution order + progress in
  [`../roadmap/memory-extraction-implementation-prompts.md`](../archive/memory/memory-extraction-implementation-prompts.md).
  Still open: Concern 4 (roster cap — the ⭐ ceiling-lifter), 5 (output-cap sizing), 9
  (input budget), 2 (cadence + manual button).
- **BYOK extraction-model picker:** ✅ **shipped** — BYOK-only optional `memoryModel`
  override in Settings → "Character memory", backed by the server-side router (escalate
  to the turn model on a refusal) so a picked cheap model can't footgun NSFW chats.
- **The "turns" wart (Part 1.3):** `memoryExtractionEveryNTurns` counts messages, not
  turns; `2` is a no-op. Worth renaming or counting assistant turns.
- **Extraction not reserved (Part 1.6):** debited post-hoc; can push a near-zero
  wallet slightly negative.
- **`Boolean("0") === true` env bug:** ✅ **fixed** — `truthyEnv()`
  (`src/lib/env-flags.ts`) treats `undefined`/`""`/`"0"`/`"false"`/`"off"`/`"no"` as
  off; both `isFakeInferenceEnabled()` and `isFakeExtractionEnabled()` route through it,
  so `CHAR_FAKE_INFERENCE=0` now runs REAL inference. Unit-tested in `env-flags.test.ts`.
