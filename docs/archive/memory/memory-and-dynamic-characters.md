# Memory, Scene Continuity & Dynamic Characters — Design Notes

> Working notes from a design session (2026-06-21) on why long roleplay chats lose
> the character, the scene, and established facts — and how to fix it. Grounded in the
> current char pipeline. Nothing here is implemented yet; this is the agreed direction.

---

## 1. The problem

In long roleplay sessions the platform "forgets":

- the **character** (voice/persona drifts),
- the **scene** (location, who's present, time, what's underway resets),
- **dialogue references** and **specific facts** established mid-chat,

and separately, three structural pain points surfaced:

1. **Scene changes don't stick** — when the user deliberately moves somewhere the
   character can't see or hear, the character keeps replying as if present.
2. **Most characters/scenes are introduced dynamically mid-chat**, not predefined,
   and need to be remembered (ideally promotable to saved characters).
3. **The lorebook is too hard to use** — "you have to be a nerd." Effectively unused.

This document covers all of the above.

---

## 2. What we already have (and it's good)

char already implements most memory best practices. The breakage is **configuration +
two architectural gaps**, not a missing system.

| Capability | Where | Status |
|---|---|---|
| Main prompt assembly / `compose()` | `src/lib/prompt-composer.ts:151–632` | ✅ explicit, ordered, defensive |
| Token budgeting + history truncation (newest→oldest) | `prompt-composer.ts:523–539` | ✅ but window too small (see §3) |
| Rolling summarization (rewrite-and-extend) | `src/app/api/chat/route.ts:383–410`, `src/lib/summariser.ts:73–97` | ✅ effectively recursive |
| Summary storage + coverage pointer | `src/lib/chats.ts:531–544` (`setSummary`, `summarisedThrough`) | ✅ |
| Vector RAG recall (dual-query + RRF) | `route.ts:506–533`, `src/lib/vector-memory.ts` | ✅ |
| Lorebook / world-info engine (keys, secondary logic, probability, depth, budget) | `src/lib/lorebooks.ts:343–383` | ✅ engine; ❌ UX |
| Continuity reminder | `prompt-composer.ts:634–642` | ✅ but unconditional (see §4) |

### Prompt assembly order (current)

1. Operating-rules preamble → 2. Card system prompt → 3. NSFW rules → 4. Author's note (top)
→ 5. World info (before char) → 6–8. Character description / personality / scenario
→ 9. Demoted card directives → 10. World info (after char) → 11. Persona → 12. Example dialogue
→ 13. Running summary → 14–15. Author's note (inline/bottom) → 16. Style guard
→ 17. First message → 18. Verbatim history → 19. Depth injections → 20. Recalled vector memories
→ 21. Continuity reminder → 22. Post-history / jailbreak.

---

## 3. Root cause #1 — a fixed context budget that ignores the model

`src/lib/settings.ts:238` defaults `maxContextTokens = 8192` (SillyTavern / small-local-model
heritage). With `summaryKeepRecent = 10`, only ~10 raw messages stay verbatim; everything else
relies on a single lossy prose summary surviving at 8k. In RP (long, scene-heavy messages),
a fact from ~12 turns ago is already gone from verbatim history.

Industry norm in 2026: **32k–128k** working context on capable models. Your managed catalog
and most BYOK models support far more than 8k.

**But "just set it to 32k" is wrong too.** A flat number **overflows** a small model (an 8k
model can't take a 32k prompt → hard error or silent truncation by the provider) and **wastes**
a large one (a 200k model left at 8k forgets needlessly). It gets worse because char supports
**in-chat model switching** (connection profiles) — the *same* chat can move between an 8k and a
200k model mid-session, so any fixed budget is wrong for at least one of them.

**Action:** replace the single `maxContextTokens` constant with a **per-request budget allocator
derived from the current model's real capabilities** (see §3.1). Compute the budget — and the
summary/keep-recent targets — from the model that is about to be called, every turn.

### Failure example (why facts evaporate today)

```
Msg 1 : "Your codeword is 'Phoenix'"
Msg 20: summarization fires → keepFrom = max(0, 20-10) = 10 → msgs 0–10 summarized
Msg 40: budget exceeded → oldest raw msgs trimmed
        Msg 1 is already folded into the summary (before keepFrom),
        NOT in the vector store (was inside the protect window when recent),
        so if the summary is vague → "Phoenix" is permanently lost.
```

### 3.1 Model-capability-aware budget allocation

The context window, the reply reserve, the summary length, and how many raw turns to keep are
**not independent knobs to hand-set** — they must all be **derived from the current model's
limits** so the prompt always fits and always uses the available room well.

**Inputs (per model, from the catalog / provider):**

| Symbol | Meaning | Source |
|---|---|---|
| `C` | model context length (input+output, total) | `char-models.yaml` per-model; provider metadata for BYOK |
| `O_max` | max output tokens the model allows (may be < C) | same |
| `M` | reasoning-reserve multiplier (1 for non-thinking models) | `char-models.yaml` per-model `reasoningReserveMultiplier`; BYOK metadata |
| `S` | tokenizer safety margin | already in code: 64 (real tokenizer) / 256 (char/4 heuristic) |

**Step 1 — reserve the reply (account for reasoning).** Pick the generation budget and never let
input eat it. **Thinking/reasoning models bill reasoning tokens as completion beyond the visible
reply** (observed ~2× on complex prompts → `char-prime` carries `reasoningReserveMultiplier: 3`), so
reserve `R` for reasoning + reply, not reply alone:

```
R = min(O_max, targetReplyTokens * M)    # targetReplyTokens e.g. 512–1024 for RP; M=1 for non-thinking
inputBudget = C - R - S
```

Read `M` from the **same** per-model `reasoningReserveMultiplier` the billing reserve already uses
(`char-models.yaml`, see `docs/architecture/billing-reserve-and-reasoning.md` §4) so memory budgeting and the
wallet hold agree. Effect is automatic: on a 128k thinking model the larger `R` is negligible; on a
small thinking model it tightens history — which is correct. Everything downstream is unchanged.

**Step 2 — fit the fixed (must-send) block first.** Measure, don't guess:

```
F = tokens(system + card + scenePresenceState + pinnedFacts + continuityReminder + jailbreak)
```

`F` is non-negotiable content. If `F > inputBudget` the model is too small for this character/
scene as-is → trigger **graceful degradation** (§3.2), do not silently overflow.

**Step 3 — split the remainder across the elastic tiers** (proportional, then clamped):

```
elastic       = inputBudget - F
worldBudget   = clamp(elastic * wWorld,   minWorld,   maxWorld)    # lorebook + dynamic entities
memBudget     = clamp(elastic * wMem,     minMem,     maxMem)      # vector recall
summaryBudget = clamp(elastic * wSummary, minSummary, maxSummary)  # running summary length
historyBudget = elastic - worldBudget - memBudget - summaryBudget  # raw verbatim turns get the rest
```

Example weights (tune empirically): `wWorld 0.15`, `wMem 0.15`, `wSummary 0.15`, history takes the
balance (~0.55). The point is **ratios scale with the window**: an 8k model gets a terse summary
and few raw turns; a 200k model gets a rich summary and a long verbatim tail — automatically.

**Step 4 — make the summary a *budget*, not a fixed cadence.** Today summarization is triggered
by a fixed count (`summaryThreshold = 20`, `summaryKeepRecent = 10`, `settings.ts:269–271`).
Replace with budget-driven values:

```
keepRecent  = max turns whose verbatim tokens fit historyBudget   # how much stays raw
summariseUpTo = everything older than keepRecent
```

and pass `summaryBudget` into the summariser as a hard ceiling: *"Compress to ≤ summaryBudget
tokens, preserving scene, cast, and pinned facts first."* On a small model the summary is forced
terser; on a large model it can be fuller. When `summaryBudget` shrinks (e.g. user switches to a
smaller model), the summary is **re-compressed to fit**, not left oversized.

**Step 5 — recompute every request against the *current* model.** Because of in-chat model
switching, the allocator runs per turn using the model about to be called. Switching 200k → 8k
mid-chat must immediately tighten history + re-compress the summary; 8k → 200k should relax both.

This replaces the budget math currently hard-anchored to `maxContextTokens = 8192`
(`prompt-composer.ts:523–527`, `settings.ts:238`).

**Shipped resolution order for C / O_max** (`route.ts`): branded catalog →
live OpenRouter caps (cached, keyless, `CHAR_MODEL_CAPS_TTL_SECONDS`) → bundled
snapshot + family aliasing (`tokenizer.ts`) → **per-connection `contextWindowOverride`**
(manual, for undetectable providers; 0 = auto, detected always wins;
`resolveContextWindow`) → operator `maxContextTokens`. A model that rejects an
oversized prompt classifies as `context_overflow` (`upstream-error.ts`): clear
"lower the override / pick a bigger model" message to the user, raw logged for
admins via `report-error`.

### 3.2 Graceful degradation when even the fixed block won't fit

If `F > inputBudget` (small model, heavy card/lorebook/scene), drop/compress in a **defined
priority order** rather than letting the provider truncate blindly. Always protect the bottom of
this list:

1. Example dialogue (drop first)
2. Low-salience dynamic entities / lorebook entries (by salience, lowest first)
3. Compress the character card (summarize description/personality to a budget)
4. Trim recalled vector memories
5. Shorten the summary further
6. **Never drop:** scene/presence state, pinned facts, continuity reminder, the most recent turn

Log what was dropped (don't silently truncate — silent truncation reads as "remembered
everything" when it didn't).

---

## 4. Root cause #2 — no scene-state / presence model (the big architectural gap)

Everything mid-chat is **prose**. The single biggest missing best-practice tier is a small,
**structured, always-injected, frequently-updated state object**:

```
[Scene State]
Location: the abandoned lighthouse, upper gallery
Present: Mara, {{user}}
Time/atmosphere: just past midnight, storm outside
In progress: Mara is teaching {{user}} the 3rd of 5 ward-signs (done: 1,2)
Established facts: codeword is "Phoenix"; Mara distrusts the harbormaster
```

Why it fixes the symptoms:

- **Prose drifts; structured state doesn't.** Placed at low depth (right before the reply,
  where the continuity reminder already sits), it stops scene resets, "who's in the room"
  errors, and restarted counts/lessons.
- It's cheap (~100–200 tokens), so it **survives every truncation**.
- Update it incrementally per turn (or every N turns) with a small extraction call —
  separate from the big summary. `summarisedThrough` plumbing is the place to hang it.

This is the difference between "a continuity editor writes a paragraph" (what we have) and
"the model always sees the current world state as facts" (what we want).

### 4.1 Returning to a known scene or character — rehydration

The scene-state object above is only the **currently active** scene. The real requirement is
**persistence + recall on re-entry**: if the user *leaves* the tavern and *comes back* an hour of
chat later, the character's description, the tavern's details, and the state they were left in
(who was there, what was unfinished) must all come back — not be re-invented.

This means scenes and characters are **not ephemeral** — each is a persisted entity with its own
saved snapshot, and the active scene-state is just a *pointer* into that set:

```
Scenes (persisted, keyed by name/aliases)
  the lighthouse  → { description, last state: "storm, Mara present, ward-sign lesson at 3/5",
                      lastVisited: msg 28 }
  the tavern      → { description, last state: "noisy, barkeep Joren, you owe a tab",
                      lastVisited: msg 12 }

Characters (persisted)
  Mara   → { description, voice, relationship, last seen: lighthouse }
  Joren  → { description, voice, relationship, last seen: tavern }
```

**On re-entry** (user returns to "the tavern" / re-engages "Joren"), the allocator re-injects
that entity's **full description + last saved state** into context, so the model resumes with the
established appearance, voice, and situation instead of generating a fresh, inconsistent version.
On **exit**, the leaving scene's snapshot is written back (its state is checkpointed) before the
active scene-state switches to the new location.

This is exactly the **dynamic entity store of §6** — scenes are just entities of
`type: location`, characters are `type: character`, each carrying a `description` and a `state`.
So re-entry recall is **not a separate system**: it is the entity store (§6) + the budget
allocator (§3.1) deciding to inject the returned-to entity's card. The presence list (§5) and the
active scene-state (§4) point at these persisted entities by id. **One store powers all of it:
current scene, presence, dynamic characters, and rehydration-on-return.**

---

## 5. Scene changes the user *wants* (the off-screen problem)

**Symptom:** user moves somewhere the character can't perceive and starts a dialogue with
someone else, but the bound character keeps generating replies.

**Two structural causes collide:**

1. **The chat is single-character-bound and omniscient.** Every turn loads *this* character's
   card and prompts the model to reply *as that character*, with the full transcript visible.
   There is no concept of "is this character present?" or "can this character perceive this?"

2. **The continuity reminder forbids exactly this** (`prompt-composer.ts:634`):
   > "Continue the scene seamlessly… **Never reset, re-introduce, or re-open the scene**…"

   It exists to fix the *opposite* complaint (unwanted resets). So when the user *intentionally*
   changes scene, the model obeys and barrels on. **The same mechanism that prevents unwanted
   resets blocks wanted scene changes.** A static reminder can't tell the two apart — only a
   scene-state model can.

### Where to fix it — by layer

- **Layer 1 — Prompt/instruction (quick, partial).** Make the continuity reminder
  *perception-aware* and add a presence rule: *"{{char}} perceives only what they can see or
  hear. If the latest narration places {{user}} somewhere {{char}} cannot perceive, {{char}}
  does not react — they continue their own activity, or the scene yields to a narrator."*
  Helps immediately; unreliable alone (model still has full transcript + a card saying "be X").

- **Layer 2 — Scene-state + presence gate (the real fix).** Track `location` + `present`.
  Before composing, check co-presence:
  - present → normal flow + continuity reminder;
  - absent → drop/replace the reminder and inject a hard directive: *"{{char}} is NOT in the
    current scene and cannot perceive it. Do not write dialogue, thoughts, or reactions for
    {{char}}."* — and generate narrator output (or nothing).
  Scene change can be **explicit** (UI control / `/scene` command — most reliable) or
  **inferred** (cheap classifier on the user message).

- **Layer 3 — Multi-character / narrator architecture (what "go talk to someone else" actually
  needs).** A single-character chat *cannot* voice another person. Proper support needs **group
  chat** (multiple cards + speaker selection) or a **narrator/GM mode** that voices arbitrary
  NPCs. The engine then picks *who speaks this turn*: bound char (if present), another cast
  member, narrator, or nobody.

- **Layer 4 — Perception/knowledge filtering (advanced, optional).** Build each character's
  prompt from *what they've perceived*, not the omniscient transcript. Theory-of-mind ceiling;
  almost no platform does it. Not needed yet.

**Bottom line:** the bug lives at the **scene-state/presence layer**, masked by the
continuity-prompt layer. Once presence-aware state exists, the continuity reminder becomes
conditional and **both** failure modes (unwanted reset *and* unwanted persistence) resolve.

---

## 6. Dynamic characters & scenes (extract, persist, reuse)

> **✅ Resolved (2026-06-29) — the self-writing entity store (P3) + "Memory" panel (P4).**
> Shipped: a per-chat `chat_memory_entity` store, a cloned-summariser extraction pass
> (`entity-extraction.ts`, per-turn by default, a setting), injection through the existing
> `selectEntries()` engine via an in-memory "memory book" (`buildMemoryBook`), the in-chat Memory
> drawer + three capture paths, promotion (entity → character card), and the §10 Tier-A safety
> items (rollback on edit/swipe/truncate, untrusted-data treatment, NSFW-safe refusal handling, an
> eval harness). Built **without** the §4/§5 scene-state/presence layer (the store doesn't need it;
> minimum rehydration comes from keyword re-firing). Full "how it works": **`docs/architecture/memory.md`**.
> What's **still open:** the active-scene pointer + presence gate (§4/§5, P8), §10.9 vector/entity
> precedence dedup, §11 embedding cost, §12/P6 subscription gating.

Most characters/locations are **introduced mid-chat, not predefined**, and must be remembered —
ideally promotable to saved characters.

### Why they're lost today

Anything introduced mid-chat lives only in:
- **Prose summary** — lossy, unstructured, no keys; "Marra the innkeeper" erodes each rewrite.
- **Vector store** — returns scattered *raw past messages*, not a consolidated view of who
  Marra *is now*.

Neither keeps a **canonical, updatable, re-injectable record**. Authored lorebooks *are* that
kind of record — just hand-written ahead of time. The fix: **let the system write them during
the chat.**

### Architecture — a dynamic, self-writing lorebook

**1. Session-scoped entity store (new, small).** Per-chat registry stored beside `summary`
in the chat JSON (or a sibling file). Each entry:

```
id / name / aliases        ← become the trigger keys
type: character | location | item | faction | fact
description                ← evolving
state                      ← current: where they are, relationship to {{user}}, status
firstSeen / lastSeen index
pinned / salience
```

(A lorebook-entry shape + a `state` field — deliberately, so the injection engine is reusable.)

**2. Extraction pass (the writer) — clone the summariser.** On the summarization cadence (or
per-turn on the recent slice), run: *"Here is the current roster: […]. From these new messages,
identify newly-introduced entities or state changes. Output structured upserts."* Two rules:
- **Upsert, don't duplicate** — pass the existing roster so the model *extends* Marra rather
  than inventing a second one.
- **Coreference resolution** — "the innkeeper" / "she" / "Marra" must collapse to one entity.
  Use name normalization + the **existing vector embeddings** for similarity + let the LLM
  resolve against the roster you hand it. (Hardest part.)

**3. Injection (the reader) — reuse `lorebooks.ts:343` `selectEntries()` unchanged.** Point it
at the dynamic store too: entity names/aliases are keys, current cards get matched, budgeted,
and depth-injected by the machinery already built. Dynamic-entity re-injection comes for free.

**4. Presence integration.** The scene-state `Present:` list references entity IDs from this
store, so the presence gate (§5) works for *dynamically created* characters too.

### Promotion — "save it as a real character"

When a dynamic character matures (enough description, or user taps "save"), **promote the entity
record into a full character card** via the existing from-scratch character-create pipeline
(`character-create-feature`). The entity store is the lightweight *live* representation;
promotion *materializes* a first-class, reusable character. Most platforms can't do this because
they never structured the entity in the first place.

### Reuse map

| Need | Reuse |
|---|---|
| Extract entities incrementally | Clone the summariser (`src/lib/summariser.ts`) |
| Dedup / coreference | Existing vector embeddings (`vector-memory.ts`) |
| Persist on session | Same as `setSummary` / `summarisedThrough` (`chats.ts:531`) |
| Match + inject at depth, budgeted | `selectEntries()` (`lorebooks.ts:343`), unchanged |
| Presence gating | Scene-state object (§4) |
| Recall scene/character on re-entry | Persisted entity snapshot + allocator injection (§3.1, §4.1) |
| Save emergent char as real | Character-create pipeline |

**One new store + one new extraction call, wired into three engines already shipped.**

> Open decision — **extraction cadence:** per-turn (most responsive, +1 call/msg) vs every-N
> (cheaper, new char briefly forgotten). Recommended start: per-turn on a **cheap/fast model**
> over just the recent slice — responsiveness matters most for the exact bug being hit.

---

## 7. Lorebook UX — make it invisible

The lorebook *engine* is good; the lorebook *as a user-facing concept* is the problem (keys,
depth, secondary logic, probability, scan depth → "you have to be a nerd"). The fix is **not a
better editor** — it's to **stop exposing the engine** and expose *the story's memory* instead.
Flip the mental model from *"a database of trigger entries"* to *"the story remembers things."*
Same backend, new surface. The dynamic entity store (§6) **is** this UI's data model.

### 7.0 The deeper problem — the lorebook is *disconnected*, not just nerdy

> **✅ Resolved (2026-06-29) — the authored/manual surface.** Shipped: (1) **bind from the
> character** — a "Lore — what this character remembers" section on the character editor
> (`characters/[id]/edit/CharacterLoreSection.tsx`) attaches/creates/removes books via
> `POST/PUT/GET /api/characters/[id]/lorebooks` (new lib fns `lorebookIdsForCharacter` /
> `setLorebookLinksForCharacter` / `characterLoreView`); the dead `world` field is relabeled
> import-only metadata and offers a one-click "create & attach from this name". (2) **Show the
> relationship** — `/lorebooks` now leads with *what each book is attached to and when it fires*
> (global / this character / this persona) and is reframed as the advanced manager. (3) **3-paths
> explainer** — a shared `LorebookBindingPaths` component on the character section, the manager,
> and the editor. (4) **Progressive disclosure** — the entry editor defaults to plain
> name/content/keys + an "Always include" toggle, with the remaining ~11 ST fields behind an
> "Advanced" disclosure and per-field help. The persona-injection bug (#2 below) was verified at
> runtime and closed.
>
> **✅ Resolved (2026-06-30) — the in-chat *read* surface.** The Tier-1 self-writing "Memory" panel
> shipped (entity store + extraction, roadmap P3/P4; [`memory.md`](../../architecture/memory.md)), and
> the drawer now **also** surfaces a character's **authored lore read-only** — a 📖 "Authored lore"
> section above Cast/Places/Facts listing the books/entries that inject for this character (title ·
> keys · injected text on expand), clearly distinguished from auto-memory and with a "Manage in
> editor →" link. A **"Lore (N)"** badge on the brain button makes it discoverable without opening
> the drawer. This directly closes failure **#1** for the reading question (*"a lorebook for
> what?"*): the answer now lives where the user is — mid-chat, attached to the character — fed by
> `authoredLoreView()` → `lorebooksForCharacter()` (the same query the inference path runs; no
> second path into the lorebook tables) via `GET /api/chat-sessions/[chatId]/lore`. **Still open
> (next step):** editing authored lore from the drawer (edits stay in the editor) and unifying the
> authored + dynamic tiers into one store.

The framing above ("too many knobs → you have to be a nerd") is real but **incomplete**. Three
more concrete failures — raised by the owner — explain *why nobody understands what it does, how
to set it up, or how it relates to a character*. None is a "too-advanced-controls" problem; they
are **structural and relational**, and the auto-extraction cure (Tier 1) only *sidesteps* them.

**1. It's a standalone destination with no relationship cue.** "Lorebooks" is a flat top-level
nav item (`src/components/app-nav.tsx:35`, also `app-footer.tsx:52`) opening `/lorebooks`
(`src/app/(app)/lorebooks/page.tsx`) — a bare list with a one-line "world info" blurb. You arrive
with **no character in context**, so the obvious question — *"a lorebook for what?"* — has no
answer on screen. The feature presents as a free-floating database, which is exactly how it's
perceived: unused.

**2. There are THREE incompatible ways a book attaches — and the UI explains none of them.** A
lorebook reaches a chat's prompt by any of:
- **Global** — `lorebook.globallyEnabled` (`src/db/schema/lorebook.ts:21`) injects it into *every*
  chat. Surfaced only as a small "global" badge on the list.
- **Character-linked** — the `lorebook_character` junction (`schema/lorebook.ts:68–85`), resolved
  by `lorebooksForCharacter()` (`src/lib/lorebooks.ts:353`).
- **Persona-linked** — `persona.lorebook`, a name/id text ref (`src/db/schema/persona.ts:24`),
  resolved by `lorebookByRef()` and merged in `mergePersonaLorebook()`
  (`src/lib/prepare-chat-turn.ts:221–222`).

Three mental models for one feature — now explained in-app via the shared `LorebookBindingPaths`
component. *(Reconciliation: the historical "persona-linked lorebooks stored but never composed"
bug is **closed (2026-06-29)** — the merge at `prepare-chat-turn.ts:221–222` flows into
`ctx.lorebooks` and the composer feeds it through `selectEntries()` (`prompt-composer.ts:192`);
verified at runtime with a persona-only book whose entry was selected by the injection engine. The
old `roadmap.md:38` line-reference was itself stale — current `roadmap.md` no longer lists it.)*

**3. Binding is one-directional and backwards.** You can only attach a book **from the lorebook
side** — a checkbox list of your characters inside the lorebook editor
(`src/app/(app)/lorebooks/[id]/editor.tsx`, character list ~99–118; persisted via
`setCharacterLinks()`, `lorebooks.ts:150–158`). From the **character** — where the user's mental
model actually lives (*"I want **this character** to know **this lore**"*) — there is **no path**.
The character form's `world` field (`character-form.tsx:441–448`) is **read-only ST-import
metadata that does not drive injection at all** (the injection path never reads `character.world`).
So a character owner who wants lore must: leave the character, find the Lorebooks nav item, create
an empty book, fill in ~13 entry fields, and remember to tick the character's box. The
relationship the user expects to express *on the character* simply isn't expressible there.

**4. No onboarding, anywhere.** The entire in-app explanation is the list blurb ("entries that get
injected … when their keywords appear"), the empty-state line, and a one-line hint above entries
(`editor.tsx`). The entry editor exposes ~13 fields (keys, secondary keys, secondary logic,
position, depth, scan depth, priority, probability, constant, case-insensitive, whole-word,
enabled, content) with **no per-field help, no example, no workflow**. A first-timer cannot learn
what any of it means in-product.

**Why this matters for the plan.** Tier 1 (auto-extraction) makes all four vanish for the ~95% who
never author a book. But the **authored/imported** path — power users, and every imported
character card that ships an embedded book — still lands on this disconnected standalone tool. So
the invisible-lorebook work must be paired with **two fixes to the manual surface that the rest of
§7 never named**:

- **Bind from the character.** Add lorebook attach/create *on the character editor itself*, and
  make the dead `world` field either live (actually drive injection) or clearly labeled
  import-only. The character is where the relationship belongs.
- **Show the relationship, not the database.** On `/lorebooks`, lead with *what each book is
  attached to and when it fires* (this character / this persona / always), not entry counts. Better
  still: surface "Lore" inline on the character and demote the standalone page to an advanced
  manager.

### Tier 1 — Automatic (no editor at all)

The dynamic extraction (§6) writes entries itself; 95% of users get perfect "lorebook" behavior
having never seen a key field. This also kills the worst part **technically** — keyword
authoring — by replacing it with **auto-extracted aliases** + **semantic matching** via existing
embeddings (an entity surfaces when the chat is *about* it, not on exact-string match). Nothing
to configure.

### Tier 2 — A "Memory" panel, not a lorebook editor

A plain-language surface (call it **Memory** / "Cast & World" / "What I remember"):

```
Cast
🧍 Marra — gruff innkeeper, owes you a favor. Last seen: the docks.   📌 ✏️ 🗑️

Places
📍 The lighthouse — abandoned, upper gallery, storm outside.

Facts
🔑 codeword is "Phoenix"   📌
```

Three actions max per card: **pin** (never forget), **edit description**, **forget**. No keys,
depth, or probability — all inferred. Reframes the feature emotionally as *the AI remembering
your story*.

### Tier 3 — Capture & edit inside the chat (lowest friction)

- **Select text → "Remember this" / "Make this a character"** (also the §6 promotion path).
- **Conversational commands:** *"(remember: the codeword is Phoenix)"*, *"forget the
  harbormaster,"* *"Marra now lives in the city."* → entity-store upserts. No mode switch.

### Keep nerd mode — just hide it

Tuck explicit keys/depth/secondary-logic behind an **"Advanced"** disclosure per entity card.
95% never see it; power users and authored/predefined lorebooks keep full control. Progressive
disclosure, not amputation.

**Net: the better way to bring lorebooks to the user is to stop bringing lorebooks to the user.**

### 7.8 Competitor & market reference — how other platforms manage lorebooks/memory

> **Provenance.** Deep web research, 2026-06-28 (6 search angles, 18 sources fetched, 76 claims
> extracted, 25 adversarially verified → 23 confirmed / 2 killed). Confidence labels and caveats
> below are from that pass. The state of the art is moving fast (Character.AI's Lorebook + Memory
> shipped Apr–May 2026, weeks before this research, with staged rollouts) — re-verify before betting
> heavily. Source list at the end of this subsection.

**Bottom line.** Lorebooks are **table-stakes-or-better at the serious end of the market**, but the
**manual keyword model is treated everywhere as power-user territory**, and every major platform is
now **pairing manual lorebooks with automatic "the AI remembers" memory** rather than betting on
manual authoring alone. The clearest signal: in **April 2026 Character.AI** — the largest mainstream
platform, which previously had *no* world-info — shipped a Lorebook and called it *"the number one
most requested feature from the community,"* **alongside** an automatic Memory system, not instead
of one. This is direct external validation of §6 (self-writing memory) and §7/§7.0 (hide the engine,
bind to the character).

**What problem they solve, and how essential.** [**high**] The problem is long-form context loss —
characters forgetting established world/lore, users repeating setting rules. A lorebook is a
keyword-gated dictionary: an entry's authored *content* enters the prompt only when its keyword
appears in recent chat, so reusable lore costs tokens only when relevant instead of sitting
permanently in-context. "Essential" is **conditional, not universal** [**medium**, community
source]: framed as essential for *establishing a persistent world and for shared-universe/group
chats*; optional for casual/short chats.

**The authoring model is fundamentally MANUAL across every platform that implements it.** [**high**]
The user defines activation keywords (plaintext or regex), writes the Content text that gets
injected, and tunes config (logic, token budget, scan depth, position). Only the Content field is
injected — not keys or titles. There is **no native AI auto-extraction** in the base systems; even
constant/always-on and vector modes still require hand-authored content. *(This is exactly what
Char's editor does today — see §7.0.)*

**The deeper feature set is positioned as advanced/power-user.** [**high**] SillyTavern carries 40+
per-entry options: recursion, four activation modes (AND_ANY/AND_ALL/NOT_ANY/NOT_ALL), sticky/
cooldown/delay timers, token-budget caps. Chub files its lorebook docs under `/advanced-setups/`;
the community encyclopedia gates its advanced section behind *"these concepts are… advanced."*
Community guides call it *"overwhelming initially… like learning a new magic system."* The recurring
2026 trend phrase: *"lorebooks are becoming smarter — not bigger."*

**Platform inventory** (confidence varies by row — primary-sourced rows noted):

| Platform | Lorebook/world-info? | Name | Model | Source strength |
|---|---|---|---|---|
| **SillyTavern** | ✅ originator | World Info / Lorebooks | Manual keyword; deepest engine (recursion, AND/NOT logic, sticky/cooldown/delay, 40+ opts) | primary |
| **Character.AI** | ✅ new (Apr 2026) | Lorebook | Manual entries **attached to characters**, **no creator-facing keyword field** — surfacing is platform-decided/contextual; paired with automatic Memory | primary (vendor blog) |
| **Chub / Venus** | ✅ | Lorebook | Manual keyword (ST-compatible); docs under `advanced-setups` | primary |
| **NovelAI** | ✅ | Lorebook | Keyword + semantic modes | secondary |
| **Moescape (ex-Yodayo)** | ✅ | "Knowledge Base" (rebranded) | Manual | secondary |
| **SpicyChat** | ✅ | Lorebook | Manual; group-chat + lorebook noted ~Apr 2026 | blog |
| **Backyard / Faraday** | ✅ | Lorebook | Manual keyword | secondary |
| **Kindroid** | ⚠️ memory-first | "Cascaded Memory" (5-layer) + manual Backstory | Leans **automatic/AI-managed**; not a classic keyword lorebook | blog |
| **Replika** | ⚠️ | Memory | "The AI remembers" positioning; no manual lorebook surfaced | blog |
| **Janitor AI, Crushon, Risu AI, Agnai, Talkie** | ❓ unconfirmed | — | **Coverage gap** — no primary source found this pass | — |

**Industry direction: pair, don't replace.** [**high**] The dominant pattern is manual lorebook +
automatic AI-managed memory **coexisting as distinct systems**:
- **Character.AI** runs auto fact-extraction (persona/character/side-characters, ~every 40 msgs),
  background compression, manual "pin / Remember this," and a memory-capacity meter — and stated
  *"Memory will soon work alongside Lorebook."*
- **On SillyTavern**, third-party extensions deliver the automatic layer two ways: **MemoryBooks**
  AI-generates JSON summaries from marked scenes and stores them *back into the lorebook as entries*
  (lorebook = storage substrate for automatic memory — **this is precisely the §6 plan**);
  **CharMemory** LLM-extracts every ~20 msgs into a vector **Data Bank** for semantic retrieval.
  They "can coexist — different storage mechanisms."

**Refuted in verification (kept for honesty):**
- *"Auto-memory replaces manual lorebooks"* — **refuted**; the real pattern is coexistence.
- *"MemoryBooks auto-generates the activation keywords so users don't have to"* — **refuted (1-2)**;
  it auto-generates *content*, not keys.

**Caveats & gaps.** Mechanics for SillyTavern/Chub/Character.AI rest on strong primary sources;
weaker: the "essential" framing is a community wiki, the "power-user" label is partly inferred from
doc information-architecture, and **Character.AI's retrieval mechanism is not published** —
"AI-managed/contextual" surfacing is inferred from marketing copy (verified only 2-1), so it's
unknown whether it's semantic/embedding RAG or a hidden keyword match. No hard adoption data found
(what % of users ever author an entry). Several named platforms (Janitor AI, Crushon, Risu, Agnai,
Backyard, Talkie) lack primary confirmation.

**Implications for Char** (cross-ref §6, §7.0, §9):
1. **A *simple* lorebook is the bar — not the deep ST engine.** Char already has the deep engine
   (`src/lib/lorebooks.ts`, ST-parity); the market says depth isn't the differentiator, the *easy
   on-ramp* is.
2. **Copy Character.AI's relationship model.** No creator-facing keyword field; entries **attach to
   a character**. That is the external validation for §7.0 ("bind from the character; hide the
   keyword machinery").
3. **The differentiating bet is automatic memory on top** (§6). The MemoryBooks pattern — auto-memory
   written *into* the lorebook substrate, injected via the existing `selectEntries()` — is the
   architecture Char's §6 already proposes. Don't over-invest in exposing the manual keyword engine.

**Sources** (this subsection):
- SillyTavern World Info docs — `https://docs.sillytavern.app/usage/core-concepts/worldinfo/`;
  `https://github.com/SillyTavern/SillyTavern-Docs/blob/main/Usage/worldinfo.md`
- SillyTavern World Info system (DeepWiki) — `https://deepwiki.com/SillyTavern/SillyTavern/6.1-world-info-system`
- World Info encyclopedia (community) — `https://rentry.co/world-info-encyclopedia`
- Chub lorebook docs — `https://docs.chub.ai/docs/advanced-setups/lorebooks`
- Character.AI — Lorebook + Memory (PipSqueak 2 update) — `https://blog.character.ai/pipsqueak2-and-more/`
- Character.AI — Smarter Memory — `https://blog.character.ai/memory/`
- SillyTavern-MemoryBooks — `https://github.com/aikohanasaki/SillyTavern-MemoryBooks`
- CharMemory (sillytavern-character-memory) — `https://github.com/bal-spec/sillytavern-character-memory`
- SillyTavern Data Bank — `https://docs.sillytavern.app/usage/core-concepts/data-bank`
- Keyword vs semantic lorebook modes — `https://blog.meganova.ai/keyword-mode-vs-semantic-mode-in-lorebooks-which-should-you-use/`
- AI companion lorebooks (2026) — `https://aiinsightsnews.net/ai-companion-lorebooks/`
- Kindroid memory review — `https://weavai.app/blog/en/2026/04/08/kindroid-ai-review-2026-full-analysis-of-five-tier-memory-system-voice-calls-and-personalized-ai-companions/`
- State of AI agent memory 2026 (mem0) — `https://mem0.ai/blog/state-of-ai-agent-memory-2026`

---

## 8. Best-practice scorecard (industry → char)

| Best practice | char status | Action |
|---|---|---|
| Tiered memory (immutable / state / episodic / retrieval) | Partial — missing **state** tier | Add scene-state object (§4) |
| Large working context; summary as backstop not primary | ❌ 8k forces summary-as-primary | Capability-derived budget (§3) |
| Budget derived from model limits; fits any model + survives model switching | ❌ fixed 8192 constant | Per-request allocator (§3.1) + graceful degradation (§3.2) |
| Summary/keep-recent sized to fit the model, re-compressed on switch | ❌ fixed threshold 20 / keep 10 | Budget-driven summary ceiling (§3.1 Step 4) |
| Rolling/recursive summarization | ✅ | Strengthen prompt to force scene/fact preservation |
| Capture-before-drop (no fact lost to truncation) | ⚠️ summary must catch it | Pinned facts / entity store (§6) |
| Vector RAG, good injection point + threshold | ✅ | Raise `vectorScoreThreshold`; verify protected-recent msgs get embedded *later*, not never |
| Pinned canonical facts ("memory book") | ❌ | Entity store + pin (§6, §7) |
| Authored world lore at depth | ✅ lorebook engine | Keep as hidden power mode |
| Lorebook discoverable + clearly *related to a character* | ✅ **manual surface shipped** (2026-06-29) — bind/create lore from the character editor's "Lore" section; `/lorebooks` leads with the relationship (global/character/persona) + an in-app 3-paths explainer; raw keyword fields tucked behind an "Advanced" disclosure | §7.0 done (manual). Auto "Memory" panel still pending §6/P3 |
| Continuity reinforcement near reply | ✅ | Make **conditional** on presence (§5) |
| Presence / who-is-on-stage | ❌ | Scene-state presence gate (§5) |
| Dynamic entity extraction & persistence | ❌ | §6 |
| Persist + rehydrate scenes/characters on re-entry (description + last state) | ❌ | §4.1 (entity snapshots, write-back on exit) |
| Multi-character / narrator | ❌ single-char bound | §5 Layer 3 (own feature) |

---

## 9. Recommended sequencing

1. **Per-request budget allocator** keyed off the current model's `C` / `O_max` (replaces the
   fixed `maxContextTokens = 8192`), with budget-driven summary/keep-recent + graceful
   degradation. Biggest impact; do first and re-test. *(§3.1, §3.2)*
2. **Harden the summariser prompt** to always restate location, who's present, and any in-progress
   count/lesson/list, within its token ceiling. *(§4, quick win)*
3. **Presence-conditional continuity reminder** + perception rule. *(§5 Layer 1, quick win)*
4. **Scene-state object with presence field.** Core architectural fix — kills unwanted resets
   *and* unwanted off-screen persistence. *(§4 + §5 Layer 2)*
5. **Dynamic entity store + extraction pass**, wired into `selectEntries()` injection — including
   **scene/character snapshots + rehydration on re-entry**. *(§6 + §4.1)*
6. **"Memory" panel + inline capture UX**; demote raw lorebook to hidden Advanced mode. *(§7)*
7. **Promotion**: emergent entity → full character card. *(§6)*
8. **Group / narrator mode** for "talk to someone else." Own feature. *(§5 Layer 3)*

Item 1 is the foundation (every other tier asks "how many tokens do I get?"). 2–3 are same-day
quick wins. 4–7 are the durable upgrade and are **one project** — the entity store is
simultaneously the memory backend, the presence cast list, the rehydration source, and the
"Memory" UI's data model. 8 is the larger follow-on.

---

## 10. Second-order concerns (gaps beyond the core plan)

The sections above fix the memory *plumbing*. These are the gaps that arise from **char's own
features interacting with memory**, from **multi-user scale**, and from **not being able to
verify any of it works**. Several make the planned system *wrong or unverifiable on day one*, so
they belong in the core project, not a backlog.

### Tier A — must design in from the start

**10.1 RP-edit features silently corrupt derived memory.**
char has edit, delete-from-here (truncate), regenerate, and **swipes** (`chat-rp-actions`,
`response-swipes`). Today `invalidateDerivedFrom` (`chats.ts:565–571`) resets summary + vector on
edits before `summarisedThrough`. The **new tiers — entity store, scene-state, pinned facts —
derive from the same history and will go stale on the same operations.** Worse, **swipes are
divergent realities**: if the entity store absorbed "Mara confessed" from a swipe the user then
swiped away, that fact is now canon in memory but never happened in the chosen timeline.
*Required:* extend invalidation to every memory tier, and define **which swipe is canonical for
memory** (only the selected branch may write to the store; regenerate/truncate must roll memory
back to the surviving prefix).

**10.2 NSFW content will silently break the memory pipeline.**
The summariser and entity-extractor are LLM calls. If they route to a managed/aligned model, that
model may **refuse or sanitize explicit content** — so on exactly the "After Dark" chats
(`user-demographics`) the summary returns empty/bowdlerized and memory quietly degrades for the
core use case. *Required:* the memory pipeline must use a model guaranteed not to refuse the
content it is summarizing; fail loudly (log) if a memory call returns a refusal, never silently.

**10.3 No way to measure whether memory works.**
The context-test harness was deleted (`context-tests-harness`); `thread-shape-telemetry` measures
thread *shape*, not *continuity quality*. Every fix in this doc is otherwise unfalsifiable.
*Required:* (a) an eval — scripted chats with planted facts and an automated "did the model
contradict the entity store / drop a pinned fact" check; (b) production telemetry on **drop
events** — log every truncation, summary regeneration, and `F > inputBudget` degradation
(§3.2). Without this, debugging is blind.

*Include a **state-mutation test case**,* not just static-fact recall. "Codeword is Phoenix" only
tests *retention*; mutable attributes test *overwrite*. Example: user shaves their beard / changes
shirt white→red, then chats 40+ turns. Does the character still describe them clean-shaven in a
red shirt — or does the beard "grow back" / the shirt revert? This is harder than a static fact
because the system must **overwrite** the prior attribute value, and time-unaware vector recall
can actively resurface the *stale* state (old "stroked his beard" line) unless the consolidated
entity card outranks it (§10.9). A mutation test cleanly separates "remembers facts" from
"tracks current state."

**10.4 Auto-written memory is a prompt-injection laundering path.**
The entity store is extracted from **untrusted** content (user messages, imported cards) and then
re-injected into the **system/instruction region** of the prompt. A malicious card or message can
plant an "entity description" that is actually an instruction — bypassing the careful demotion of
untrusted card directives in `security-model`. *Required:* treat extracted/auto-written memory as
**untrusted data, not instructions** (same demotion + delimiting as imported card content).

### Tier B — design in soon; expensive to retrofit

**10.5 No contradiction reconciliation.**
The entity store and recursive summary *accumulate* but nothing detects conflict ("tall, red
hair" → "short, blonde" coexist). Recursive summarization is a **telephone game** — errors
compound with no re-grounding. *Needed:* a conflict policy (user-pinned wins > latest-stated >
older) and periodic full re-summarization from source.

**10.6 No relationship/emotional-state tier.**
For a companion/RP product this is arguably the state users care about most (trust, affection, the
arc) and it should never drift. Today it is unstructured. *Needed:* make it a first-class field on
the character entity (affinity + recent emotional beats), not an afterthought.

**10.7 Memory writes must not block the reply.**
Per-turn summary + extraction + embedding adds latency **before** the user sees a response. Run
them **async/post-reply**, off the critical path.

**10.8 Memory has a real cost at multi-user scale.**
Each turn may fire several extra LLM/embedding calls — real money against the wallet/metering
(`payments-billing`, hosted/multi-user per `auth-multiuser`). *Decision needed:* who pays for
memory calls — the user's wallet or instance overhead — and a cost ceiling. See **§11**
(embedding strategy & cost) for how embeddings are produced and why they should stay
local/self-hosted, and **§12** (monetization) for the answer to "who pays" — memory as a
platform subscription rather than a metered line item.

**10.9 Two retrieval systems overlap.**
Vector recall returns **raw old messages**; the entity store returns **consolidated cards**. They
will surface overlapping/conflicting content for the same entity and double-spend the budget.
*Needed:* defined precedence/dedup — entity card is canonical; vector fills in specifics not yet
consolidated.

### Tier C — scope / opportunity

**10.10 Cross-chat memory of the user.** Companion users expect the AI to remember *them* across
chats/characters; char memory is per-chat. Learned user facts should persist on the **persona**
(`persona-system`), not the chat. Gap *and* a differentiating feature.

**10.11 Chronology / time.** "Three days later," elapsed time, ages, schedules — vector recall has
no temporal order; the model loses *when* things happened. Add a lightweight timeline.

**10.12 Unbounded growth / no decay.** The entity store accrues every minor NPC over long chats.
Salience is mentioned but there is no eviction/decay model — and forgetting a one-off NPC is
sometimes *correct*.

**10.13 Visual continuity.** Generated images (`promptgen`, `image-director`) should derive a
character's appearance from the same entity description, or pictures won't match the prose.

> **Priority:** 10.1–10.4 (Tier A) make the planned system wrong or unverifiable on day one —
> fold into the core project. 10.5–10.9 (Tier B) are cheap to design in now, costly to retrofit.
> 10.10–10.13 (Tier C) are follow-on scope and product opportunities.

---

## 11. Embedding strategy & cost

### 11.1 What the embedder does

An embedder turns text into a fixed-length vector (char's default model → 768 numbers) that
captures meaning; similar meanings land close together. Memory recall is just similarity search
over those vectors: embed each message on write (`/api/vector/insert`), embed the query each turn
(recent context + latest user message), return the nearest stored vectors as "relevant earlier
moments." The embedder is only the text→vector step; the "memory" is the nearest-neighbour search.

### 11.2 Local vs external — and what "it costs on the server" means

Two ways to produce the vector:

- **Local (`transformers`, the current default):** a small model (`all-mpnet-base-v2`, ~400 MB)
  runs inside the ST Node process on the server CPU. **No external call, no per-token fee.**
- **External API (`openai`, `mistral`, `cohere`, …):** an HTTP call billed per token.

| | Local (`transformers`) | External API |
|---|---|---|
| Per-call fee | none | per token |
| Quality | decent, smaller | usually higher |
| Speed | slower (CPU) | fast (their GPUs) |
| Privacy | text never leaves the box | chat text sent to a 3rd party |
| NSFW | fine | **may be refused/flagged** (§10.2) |
| Scaling | bound by your CPU | scales, but cost scales too |

**"Local = free" means no vendor invoice, not zero cost.** Producing a vector burns CPU cycles,
holds ~400 MB in RAM, and adds latency. On a dev box that's invisible; at multi-user scale it is
not — every turn is **2+ embedding ops per user** (insert + query), competing for the *same* CPU
that serves the app, Postgres, and ST proxying. You pay in **server sizing, latency, and
contention** instead of per-call fees. The §6 dynamic-entity plan increases embedding volume, so
this only grows.

### 11.3 BYOK embedding gap (traced in code)

A BYOK user **cannot** run the embedder on their own key at their own cost today — blocked at
three independent layers:

1. **Source is admin-only / instance-wide.** `vectorMemorySource` / `vectorMemoryModel` are in
   `ADMIN_SETTING_KEYS` (`settings.ts:321`); the field renders only for admins and is stripped
   from non-admin POSTs (`api/settings/route.ts:57`). A user can't even *choose* a paid embedder.
2. **Key doesn't come from the user's BYOK connection.** The call (`vector-memory.ts:62–73`)
   passes only `source` / `model` / optional `reverse_proxy` / `proxy_password`; the API key is
   pulled from **ST's per-source secrets store** (instance-level), not the user's per-connection
   BYOK secrets (the way chat inference resolves them via `stForCredential()`).
3. **Embeddings are never metered.** No `recordUsage()` / wallet debit in the vector path; cost
   lands on shared admin credentials (or is free, if local), attributed to no user.

To support per-user paid embeddings would require all three: make the source per-user, resolve
the user's BYOK key for embeddings, and meter (or route directly to their key). But see §11.4 —
this is mostly the wrong direction.

### 11.4 Provider note & recommendation

- **AIonLabs has no embeddings API.** Its docs expose only `POST /v1/chat/completions` and
  `GET /v1/models` (OpenAI-compatible, base `https://api.aionlabs.ai/v1`). It's a viable
  **NSFW-friendly chat / summariser-extractor** provider (relevant to §10.2), but it cannot be
  the embedder.
- **External embeddings are a poor fit for adult RP content** — mainstream embedders (OpenAI,
  Cohere) may refuse/flag explicit text, and BYOK external would ship users' private/NSFW chats
  to a third party. This is *why* BYOK embeddings was never wired and shouldn't be a priority.
- **Recommendation:** keep embeddings **local/self-hosted** (own open model) for privacy + NSFW +
  no per-token fee. As you scale, **move them off the main app process** into a dedicated,
  independently-scalable embedding service (separate CPU/GPU worker) so embedding compute can't
  starve live request serving. Build embeddings **continuously for everyone** (they're cheap) so
  there is little to backfill on upgrade (§12.7).

---

## 12. Monetization

> Separate axis from the memory architecture above, but tightly coupled to it: the §3.1 budget
> allocator is the mechanism that makes tiers a single number, and the §6 entity store is the
> feature being sold.

### 12.1 Principle — memory is the retention engine, so it anchors a *subscription*

"She remembers me" is the emotional hook that drives attachment and recurring payment in
companion/RP. So memory should anchor a **subscription tier**, not be a metered add-on.

**Avoid** metering memory per-operation against the µUSD wallet (charge per summary/embedding/
extraction): users don't value "embeddings," background charges feel punitive and break
immersion ("why did my balance drop when I wasn't typing?"), and it nickel-and-dimes the exact
feature meant to make people *want* to stay. Memory compute is **COGS to bundle**, not a line
item to expose.

### 12.2 Tiered plans — memory depth is the headline benefit

The §3.1 allocator makes a tier essentially one number (the context window) plus a few feature
flags:

| | **Free** | **Plus** | **Premium** |
|---|---|---|---|
| Headline | "Short memory" | "Long-term memory" | "Perfect memory" |
| Context window (§3.1) | 8k | 32k | 128k+ |
| Vector recall + entity store | ❌ | ✅ | ✅ |
| Pinned facts / "Memory Book" | — | limited | unlimited |
| Persistent characters remembered | a few | many | unlimited |
| Promote dynamic char → saved card (§6) | ❌ | ✅ | ✅ |
| **Cross-chat memory** ("remembers you everywhere", §10.10) | ❌ | ❌ | ✅ |

Free keeps *some* memory (short window + summary) so the product isn't broken — the paywall is
**depth & persistence**, not memory-at-all. Each upgrade is felt immediately: the character stops
forgetting.

### 12.3 BYOK platform fee + two-rail billing

BYOK users currently **bypass the wallet entirely** (own inference key → you get $0) yet still
consume your memory compute. Fix: reframe memory as a **platform fee everyone pays, including
BYOK.** This captures revenue from otherwise-$0 users and is honest — memory is *your* compute and
*your* feature, distinct from inference. The result is a clean two-rail model using both existing
billing systems:

- **Subscription rail** = the platform/memory layer (covers fixed memory compute; applies to
  managed *and* BYOK users).
- **µUSD wallet rail** = pay-as-you-go *inference* (managed users top up; BYOK uses their own key).

They don't fight: memory on the subscription rail, inference on the wallet rail.

### 12.4 COGS

The subscription nets out only if per-active-user memory compute stays below price. Lever: keep
embeddings **local/self-hosted** (§11.4) so marginal cost is mostly the summary/extraction LLM
calls, not per-token embedding fees. Higher tiers (128k window, cross-chat) cost more compute —
which is exactly why they cost the user more, making the tiers self-justifying.

### 12.5 Positioning

Sell the **outcome**, never the mechanism: not "vector recall + 32k context" but *"Your companion
remembers everything — your name, your story, what you told her last week."* Same framing as the
§7 "the story remembers you" Memory UX; the feature and the pitch are one thing.

### 12.6 Subscription lifecycle (cancel / downgrade / upgrade)

**Principle: the tier gates *usage* of memory, not its *existence*.** Memory has two layers — the
**stored data** (transcript, summaries, embeddings, entity store, pinned facts) and the **usage at
inference** (the §3.1 window size + which features are active). The subscription gates the second,
never destroys the first.

**Cancel / downgrade → retain, degrade gracefully (never delete).**
- Data stays; the allocator recomputes at the lower tier → the character "remembers less"
  (smaller window, recall off, no cross-chat) but **nothing is destroyed**. Free still has the
  short window + summary, so it's a graceful fade, not amnesia.
- Re-subscribe restores everything **instantly** (data was never gone) → retained memory is a
  strong **win-back lever**: *"Your memories are saved — resubscribe and she remembers everything
  again."* Deleting a companion's memory on cancel would torch trust; don't.
- No migration needed: the allocator already recomputes per request and re-compresses the summary
  to fit (§3.1 Step 4). Deletion belongs **only** to the long-inactivity eviction policy
  (§10.12), with warning — not to cancellation.

**Upgrade → backfill from the always-retained raw transcript.**
- **Invariant: raw message transcripts are never deleted — only derived memory + injection budget
  are tier-gated.** Because the source always exists, upgrade can rebuild richer memory from it.
- On upgrade, kick off an async backfill (§12.7): embed historical messages (if recall was off),
  extract entities over history (if the store was paid-only), optionally re-summarize at the
  richer budget. Premium additionally aggregates user-level facts across chats into the persona
  (§10.10).
- A downgrade→re-upgrade round-trip needs **no** backfill — layers built during the earlier paid
  period are retained. Only first-time upgrades / never-indexed chats pay the backfill cost.

### 12.7 Backfill & re-indexing (load handling)

Backfilling a long history on upgrade is **normal** — it's standard re-indexing (search engines,
RAG systems all do it); 1000 messages is *small*. Two moves make it a non-event: minimize how much
backfill is needed, then run the rest as a throttled background job.

**Cost is not uniform — design the big part away.**
- **Embeddings:** cheap & fast (1000 short msgs batch in seconds, ~cents). **Build these
  continuously for everyone, even free** → *zero* embedding backfill on upgrade; recall lights up
  instantly.
- **Entity extraction (LLM calls):** the real load (~50 calls for 1000 msgs at ~20/chunk). This is
  what you defer to upgrade — and do lazily.
- **Re-summarization:** modest.

So upgrade backfill shrinks from "everything" to "just the LLM extraction."

**Technical best practices for the remainder:**
1. Background job, never inline — upgrade returns instantly; user keeps chatting on the recent
   window while it runs.
2. Real queue with **global concurrency caps** + LLM rate limiting (a wave of upgrades must not
   melt the server).
3. **Chunk + checkpoint (resumable)** via a `backfilledThrough` cursor — same pattern as
   `summarisedThrough`; idempotent, survives restarts.
4. **Recency-first + lazy** — backfill newest first, and ideally only when the user next *opens*
   the chat; never-reopened chats stay un-indexed.
5. **Progressive depth** — embeddings (already done if continuous) → recall immediately; extraction
   thickens in the background over minutes.
6. **Dedicated worker / separate embedding service** (§11.4) — backfill must not compete with live
   request serving.
7. **Cost cap for pathological histories** — don't fully extract a 50k-message chat; cap at recent
   N in full + rely on the rolling summary for older, with a per-user spend ceiling.

**UX best practices:**
1. Upgrade is **instant**; memory **enriches progressively** — never gate the product behind a
   progress bar.
2. Frame the warm-up as a feature: *"Unlocking your full history…"* — the "she remembers more and
   more" arc is delightful, not an apology.
3. **Graceful partial** — recall returns whatever's indexed so far; never errors. Un-backfilled
   references simply aren't recalled *yet* (no worse than pre-upgrade).
4. **Notify-when-ready** for very long histories — async, no waiting.
5. **Never visibly regress** — keeping the existing summary/window as baseline means quality only
   goes up during backfill.

### 12.8 Pricing — recommended numbers (and how they were derived)

> ⚠️ **Confidence warning.** The COGS figures below are an order-of-magnitude back-of-envelope
> built on *assumptions*, not measured usage; the competitor prices are recalled from training
> data (~Jan 2026), **not verified live**; the recommended prices are market-anchored judgment,
> **not** cost-derived. Replace with real data before committing — see "Make it real" at the end.

**The framing that drives pricing:** in the two-rail model (§12.3) the subscription sells
*memory*, while inference is on the wallet. So the subscription does **not** carry inference cost
— it carries memory COGS (low) + margin + the *value* of memory. Pricing is therefore mostly
**value/market-based, not cost-plus.**

**Memory COGS — the arithmetic (and which inputs are guesses).**
Only one input is grounded in the system: `summaryThreshold = 20` (`settings.ts:269`) → ~1 summary
per 20 messages. The rest is assumed. For a *heavy* user at an **assumed 1,500 msgs/month**:

| Component | Calc | Tokens/mo |
|---|---|---|
| Summaries | 1,500÷20 = 75 calls × ~3.5k tok | ~260k |
| Entity extraction (per-turn) | 1,500 calls × ~700 tok | ~1.05M ← dominates |
| Embeddings (local) | — | ~$0 |
| **Total** | | **~1.3M tok/mo** |

At ~$0.30/M (cheap small model) → **~$0.40/mo**; at $1/M → **~$1.30/mo**. So memory COGS is
plausibly **under ~$1–2/mo per heavy active user** → high gross margin.

**Load-bearing assumptions (attack these first):**
- **Messages/month (1,500)** — a guess; no usage data. Real figure is in `stats:threads`
  (`thread-shape-telemetry`).
- **Extraction cadence (per-turn)** — the single biggest swing. Every-N (e.g. 20) instead of
  per-turn drops extraction ~20× → memory COGS in **cents**. (This is the open §6 decision.)
- **Model token price** — from general knowledge, not from `char-models.yaml`.

**Competitor anchors (~2026, recalled — verify live):** Character.AI+ ≈ $9.99/mo; Replika Pro ≈
$19.99/mo (~$70/yr); SpicyChat / Chub / Crushon-class ≈ $5–25/mo. Mass-market companion subs
cluster at **~$9.99**, power tiers up to **~$20**.

**Recommended pricing sheet (committed numbers — the authoritative table):**

| Plan | Monthly | Annual (eff./mo) | What it sells |
|---|---|---|---|
| **Free** | **$0** | — | Short memory (8k), baseline privacy, a few characters — the funnel |
| **Plus** | **$9.99** | **$69.99/yr** ($5.83) | Long-term memory: 32k, recall + entity store, pinned facts, promote-to-card, many characters |
| **Premium** | **$19.99** | **$149.99/yr** ($12.50) | Perfect memory: 128k, cross-chat ("remembers you everywhere"), unlimited — **+ Privacy Pack included** |
| **Privacy Pack** (add-on) | **$5.99** | **$49.99/yr** ($4.17) | Zero-retention/ephemeral, hide/PIN-lock, anon + crypto pay, priority hard-delete. On Free/Plus; included in Premium. See §12.10 |

Why these: **$9.99 Plus** = the proven companion anchor (don't underprice the core hook — promo
down later, never up). **$19.99 Premium** = anchored to Replika Pro, justified by deepest memory +
cross-chat **+ bundled privacy** (a $5.99 value → the jump feels like a deal). **$5.99 Privacy
Pack** ≈ 60% of Plus, available to **free users** so it monetizes the privacy-motivated free base
memory can't reach. Annual ~30–42% off pulls cash forward (matters for the prepaid wallet).

**Intentional value ladder:** Plus + Privacy = $15.98, just $4 under Premium's $19.99 → nudges
"wants both" buyers up to the highest-margin plan; Free + Privacy ($5.99) converts otherwise-$0
users.

**Two levers to decide:**
1. **Plus $9.99 vs $7.99** — recommend $9.99 (anchor; don't signal low value), but **A/B at
   launch** (demand is price-elastic; $7.99 may win on volume given high margins).
2. **Keep Privacy on Free** — gating it behind Plus forfeits the ~$1.5M/yr free-base privacy
   revenue (§12.10).

**Launch tactics:** intro promo (first month $1 / 50% off 3 mo) to seed conversion data fast;
grandfather early subscribers at launch pricing; add regional pricing within months (high
geographic elasticity).

**Inference-bundling decision:** keep rails **mostly separate** (subscription = memory, so it
stands alone and BYOK users still pay full price), but **sweeten paid tiers with a modest monthly
inference credit** to soften the "charged twice" feel for managed users. Set the per-user memory
**cost ceiling** (§10.8) so a pathological power user can't invert the margin.

**Make it real (replaces the guesses):**
1. Compute COGS from actual `char-models.yaml` prices × measured token volumes from `stats:threads`.
2. Lock the extraction cadence (per-turn vs every-N) — it dominates cost.
3. Verify competitor pricing live (web) rather than from memory.
4. Launch with a willingness-to-pay A/B ($7.99 vs $9.99 Plus) + regional pricing (companion demand
   is highly price-elastic by geography).

### 12.9 Unit economics — what the margin looks like

> ⚠️ **Stacked estimates.** This adds a **conversion-rate guess** on top of the §12.8 COGS
> estimates. Conversion is the *dominant* lever (it swings the result ~3×) and you don't have it
> until you launch tiers — your PostHog/`/admin/analytics` data replaces it. Treat as shape, not
> forecast.

**Per-payer model:** blended gross ARPU ≈ **$11.87/mo** (75% Plus $9.99 + 25% Premium ~$17.49);
COGS/payer ≈ **$2.14** (memory ~$1.50 from §12.8 + Stripe ~$0.64); **contribution ≈ $9.73/payer
(~82%)**. Conversion assumed 3% (conservative) / 5% (mid) / 10% (optimistic) — freemium consumer
is ~2–5%, companion/RP with a strong hook can reach 5–10%+.

**At 1,000 MAU** — profitable but hobby-scale; fixed costs can eat the low end:

| Conv | Payers | Gross/mo | Contribution/mo |
|---|---|---|---|
| 3% | 30 | ~$356 | ~$292 |
| 5% | 50 | ~$593 | ~$486 |
| 10% | 100 | ~$1,186 | ~$973 |

Minus ~$100–300/mo fixed infra → net ~$0–190 (3%) / ~$190–390 (5%) / ~$670–870 (10%).
**Takeaway: the per-payer margin is great, but absolute numbers are small — the case is the
slope, not the value at 1,000.**

**At 1,000,000 MAU** — venture-scale; the per-payer math just ×1,000:

| Conv | Payers | Gross/mo | Gross/yr | Contribution/mo | Contribution/yr |
|---|---|---|---|---|---|
| 3% | 30,000 | ~$356k | ~$4.27M | ~$292k | ~$3.50M |
| 5% | 50,000 | ~$593k | ~$7.12M | ~$486k | ~$5.84M |
| 10% | 100,000 | ~$1.19M | ~$14.24M | ~$973k | ~$11.67M |

**Costs at scale depend heavily on operating model** (the "free ≈ $0" assumption breaks here).
Two unavoidable compute lines plus an operating-model-dependent line:
1. **Free-tier compute** — at 5% conv, ~950k free users run summaries + continuous embeddings ≈
   **~$20–40k/mo** (~5–7% of revenue). Controlled via cheap summary model + usage caps + lean free
   tier (§10.8, §12.4). *Unavoidable.*
2. **Infra fleet** (app servers, large Postgres holding 1M users' memory, embedding-worker fleet,
   bandwidth, monitoring) ≈ **~$30–100k/mo**. *Unavoidable — serving 1M users is never free.*
3. **Org costs** — team + **NSFW trust-&-safety / moderation / legal**. **$0 for a solo operator**;
   **~$50–200k+/mo** for a full company. *Operating-model-dependent.*

| Operating model | Monthly OpEx (1–3) | Net/yr @ 3% | @ 5% | @ 10% |
|---|---|---|---|---|
| **Solo / lean** (no team) | ~$50–150k | **~$1.7–2.9M** | ~$4.0–5.2M | ~$9.9–11M |
| **Full org** (team + moderation) | ~$150–400k | ~break-even | ~$1–4M | ~$7M+ |

So **a solo operator is profitable even at 3%** (the team line, not the compute, was what pushed
the full-org case to break-even). The two compute lines (free-tier + infra) are real and can't be
zeroed — profit is high but it is *not* "revenue = profit."

**The real solo risk is capacity/exposure, not payroll.** One person cannot safely handle support,
incidents, abuse, chargebacks, and especially **NSFW T&S / Stripe adult-content compliance /
legal** at 1M MAU. That's a *tail risk* (a processor ban or legal action is existential), not a
monthly line — and in practice reaching this scale would force hiring, funded by the profit above.

**Upside not counted:** inference commission on managed users (separate wallet rail — could rival
the subscription line at scale); annual plans (trade ARPU for retention/LTV/cash-forward); **the
Privacy Pack add-on (§12.10) — a further ~$2.5–3.8M/yr axis** that monetizes even the free base.

**Bottom line:** ~82% per-payer contribution margin holds at any scale. At 1M MAU: ~$4–14M
gross/yr; **solo net ~$1.7–11M/yr depending on conversion** (profitable even at 3%); full-org net
break-even-to-~$7M+/yr. **Conversion rate is the dominant lever; the compute lines are
unavoidable; the team/moderation line is optional but the operational/legal *risk* it covers is
not.** Replace the conversion guess with real funnel data (`analytics-tracking`,
`/admin/analytics`) the moment tiers launch.

### 12.10 Monetizing privacy (the second revenue axis)

Privacy is an **orthogonal value axis** to memory — and for an NSFW audience whose core fear is
exposure, potentially a stronger one. Monetize it as an **add-on, not a price hike**, because
users weight privacy and memory differently.

**Split baseline from premium (critical — avoid the backlash):**
- **Baseline privacy — always free, never paywalled, said loudly:** no training on / no selling of
  your data, encryption in transit + at rest, delete anytime, BYOK (data goes to your provider).
  This is trust/brand equity; paywalling it broadcasts "we exploit free users' data" and is toxic
  for an adult platform.
- **Premium privacy — sellable** (extra *control*, low marginal cost): zero-retention/ephemeral
  chats, hide/PIN-lock/disguise, anonymous accounts + crypto pay, priority/guaranteed hard-delete,
  access logs. This is the **Privacy Pack** ($5.99, §12.8).

**Two-axis structure** (don't fold into memory tiers; don't blanket-raise prices):

| | Privacy: baseline (free) | + Privacy Pack |
|---|---|---|
| Free | ✅ | + $5.99 |
| Plus | ✅ | + $5.99 |
| Premium | ✅ | included |

**The hard architectural tension — E2E vs server-side memory.** Everything in §1–12 (embeddings,
summarization, entity extraction) needs the **server to read plaintext**. True **end-to-end
encryption / local-only memory** means the server can't read the chat → it can't build the memory
features being sold. **The two flagship products fight.** So:
- **Sell only memory-compatible privacy** in the main offering (encryption at rest with
  server-held keys, no-train, retention controls, hide/lock, anon accounts).
- Treat **E2E / on-device-only** as a separate "maximum privacy mode" with a *stated trade-off*
  ("private, but memory is limited / on-device") — never promise E2E casually; it silently breaks
  the thing users pay for. Ties to `security-model`.

**Economics (estimates — adds a 3rd guess layer: privacy attach rates).** Assume Privacy Pack
$5.99 at **~92% contribution** (near-zero compute vs memory's ~82%), **40% attach among Plus
payers**, **3% of the free base buy privacy-only**. Key effect: privacy monetizes a **different
population** — the huge free base memory can't touch (~28k new payers at 1M MAU / 5%).

1M MAU, **solo net/yr — memory only vs + privacy:**

| Memory conversion | Memory only | + Privacy | Uplift |
|---|---|---|---|
| 3% | ~$1.7–2.9M | **~$4.2–5.4M** | +~$2.5M |
| 5% | ~$4.0–5.2M | **~$6.9–8.1M** | +~$2.9M |
| 10% | ~$9.9–11M | **~$13.7–14.9M** | +~$3.8M |

Privacy adds **~$2.5–3.8M/yr** (+50–70% to net at low/mid conversion), nearly all dropping to
profit (negligible added OpEx), with ~$1.5M/yr of it from free-tier privacy-only buyers. Most
sensitive to attach rate (the softest guess). **E2E mode is *not* in these numbers** — it would
trade away memory revenue.

---

## 13. Key file references

| Component | File:line |
|---|---|
| Main composer | `src/lib/prompt-composer.ts:151–632` |
| Continuity reminder constant | `src/lib/prompt-composer.ts:634–642` |
| History truncation (newest→oldest) | `src/lib/prompt-composer.ts:528–539` |
| Budget math | `src/lib/prompt-composer.ts:523–527` |
| Vector injection block | `src/lib/prompt-composer.ts:572–592` |
| Summarization trigger | `src/app/api/chat/route.ts:383–410` |
| Vector recall (dual query + RRF) | `src/app/api/chat/route.ts:506–533` |
| Summary generation | `src/lib/summariser.ts:73–97` |
| Summary storage / coverage pointer | `src/lib/chats.ts:531–544` |
| Vector embed / recall | `src/lib/vector-memory.ts:86–112` |
| Lorebook selection | `src/lib/lorebooks.ts:343–383` |
| Lorebook nav entry (standalone) | `src/components/app-nav.tsx:35`, `app-footer.tsx:52` |
| Lorebook list / editor UI | `src/app/(app)/lorebooks/page.tsx`, `(app)/lorebooks/[id]/editor.tsx` |
| Character↔lorebook junction + resolver | `src/db/schema/lorebook.ts:68–85`; `lorebooksForCharacter()` `src/lib/lorebooks.ts:353` |
| Persona→lorebook ref + merge into prompt | `src/db/schema/persona.ts:24`; `mergePersonaLorebook()` `src/lib/prepare-chat-turn.ts:221–222` |
| Character `world` field (read-only metadata, NOT injected) | `src/app/.../character-form.tsx:441–448` |
| Character-side link write | `setCharacterLinks()` `src/lib/lorebooks.ts:150–158` |
| `maxContextTokens` default (8192) | `src/lib/settings.ts:238` |
| Summary settings (threshold 20, keepRecent 10) | `src/lib/settings.ts:269–271` |
| Per-model metadata source (context length `C`) for allocator | `char-models.yaml` (+ provider metadata for BYOK) |
| In-chat model switching (why budget must recompute per request) | connection profiles — see `connection-profiles` memory |
| Real per-model token counting (for the allocator's `tokens(...)`) | `src/lib/tokens.ts` (see `real-tokenizers` memory) |
| Embedding source/key fields (no user BYOK key passed) | `src/lib/vector-memory.ts:62–73` |
| `vectorMemorySource` is admin-only / instance-wide | `src/lib/settings.ts:321` (`ADMIN_SETTING_KEYS`); stripped at `src/app/api/settings/route.ts:57` |
| Wallet metering seam (memory calls NOT metered today) | see `payments-billing` memory; chat metering at `src/app/api/chat/route.ts:968` |
