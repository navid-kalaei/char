# SillyTavern Front End vs. loob: Prompt-Composition Divergence

A comparison of how the SillyTavern front end (vendored under `st/`) composes prompts and
handles chat flow versus loob's server-side implementation, and how the differences affect
the chat experience.

**TL;DR:** loob reimplements ~70% of ST's prompt-composition behavior server-side, and the
parts it covers are genuinely ST-parity. The divergence is concentrated in **card-level
prompt fields, lorebook dynamics, and reply-control actions** — and a few of those gaps
directly change how chats feel.

---

## 1. How SillyTavern's front end does it

ST builds the prompt **entirely client-side** in the browser.

### Key components

| Component | File | Key functions |
|---|---|---|
| Main prompt assembly | `st/public/script.js` | `Generate()` (~4231), `formatMessageHistoryItem()` (~5774) |
| Chat completion (OpenAI path) | `st/public/scripts/openai.js` | `preparePromptsForChatCompletion()` (~1358), `populateChatCompletion()` (~1176) |
| Prompt ordering | `st/public/scripts/PromptManager.js` | `promptManagerDefaultPromptOrder` (~2087) |
| World info | `st/public/scripts/world-info.js` | `checkWorldInfo()` (~4597), `getWorldInfoPrompt()` (~892) |
| Macros | `st/public/scripts/macros.js`, `macros/engine/` | `substituteParams()` (script.js ~2922) |
| Instruct mode | `st/public/scripts/instruct-mode.js` | `formatInstructModeChat()`, `formatInstructModeStoryString()` |
| Author's note | `st/public/scripts/authors-note.js` | `setFloatingPrompt()` (module `2_floating_prompt`) |
| Personas | `st/public/scripts/personas.js` | `persona_description_positions` (~88) |
| Summary / vectors | `st/public/scripts/extensions/memory/`, `extensions/vectors/` | modules `1_memory`, `3_vectors` |

### ST's chat-completion prompt order (PromptManager default)

1. `main` (system prompt)
2. `worldInfoBefore`
3. `personaDescription` (if IN_PROMPT)
4. `charDescription`
5. `charPersonality`
6. `scenario`
7. `enhanceDefinitions` (optional)
8. `nsfw`
9. `worldInfoAfter`
10. `dialogueExamples` (parsed into structured example_user/example_assistant turns)
11. `chatHistory` (with depth injections interleaved: A/N, WI@depth, char depth_prompt, persona@depth)
12. `jailbreak` / post-history instructions (PHI)
13. Extension prompts positioned relative to main: `summary`, `authorsNote`, `vectorsMemory`
14. Control prompts (quiet, impersonate) last

### ST behaviors worth noting

- **Macros**: full engine — `{{char}}`, `{{user}}`, `{{random}}`, `{{roll}}`, `{{time}}`,
  `{{date}}`, `{{idle_duration}}`, `{{max_context}}`, custom variables, etc.
- **World info**: recursive scanning (activated entries can trigger other entries), timed
  effects (sticky/cooldown/delay), inclusion groups, min-activations, character/tag filters,
  budget as % of context, `@@activate`/`@@dont_activate` decorators.
- **First message**: `first_mes` + `alternate_greetings` seeded into chat; swipeable.
- **History budgeting**: depth-injected indices pre-allocated, messages added oldest-first
  until budget exhausted, dialogue examples pushed out by budget first
  (or pinned via `pin_examples`).
- **Instruct/context templates**: full Handlebars `story_string` + instruct sequences for
  text-completion backends (Kobold/TextGen/Novel).
- **Persona positions**: IN_PROMPT, TOP_AN, BOTTOM_AN, AT_DEPTH, NONE.
- **Actions**: swipes (kept alternatives), continue, impersonate, regenerate, edit, group chats.

---

## 2. How loob does it

loob composes the prompt **server-side** in `src/lib/prompt-composer.ts`
(`compose()`, lines ~114–475), with ST used only as a storage/inference backend.

### loob's prompt order

**System message (fixed order):**

1. Global system prompt (`settings.systemPrompt`)
2. NSFW content rules (if enabled)
3. Author's note — TOP position
4. World info — BEFORE_CHAR (priority-sorted)
5. Character description
6. Character personality
7. Scenario
8. World info — AFTER_CHAR
9. Persona description (IN_PROMPT / AFTER_CHAR)
10. Example dialogue (single labeled block)
11. Running summary ("Story so far…", replaces summarised history)
12. Author's note — IN_PROMPT / BOTTOM positions
13. Style guard (hard-coded naming/format rules)

**Message list:**

14. Character opener (`first_mes`) as assistant message on empty chat
15. Verbatim history window (token-budgeted, newest-first selection)
16. Depth injections (persona@depth, A/N@depth, WI@depth, role-configurable)
17. Recalled vector memories (system message, only for turns no longer verbatim)
18. Continuity reminder (hard-coded anti-reset nudge, always present)
19. Jailbreak (final user-role message, if enabled)

### Key modules

| Area | File |
|---|---|
| Prompt composer | `src/lib/prompt-composer.ts` |
| Lorebook engine | `src/lib/lorebooks.ts` (matching ~339–379, secondary logic ~288–312) |
| Macro templating | `src/lib/templating.ts` (`applyTemplating()`) |
| Vector memory | `src/lib/vector-memory.ts` (RRF dual-query recall) |
| Reply cleanup | `src/lib/response-cleaner.ts` (`buildStopStrings()`, `cleanResponse()`) |
| Chat route | `src/app/api/chat/route.ts` (summary trigger, vector indexing, streaming) |
| Personas | `src/lib/persona-types.ts` |

---

## 3. Parity scorecard

| Area | Verdict |
|---|---|
| Core prompt order | ✅ Matches ST's chat-completion default order closely |
| Lorebook matching | ✅ Secondary-key logic (AND_ANY/ALL, NOT_ANY/ALL), regex keys, probability, scan depth, priority + token budget, depth injection with role — ST-parity |
| Persona | ✅ IN_PROMPT / AFTER_CHAR / AT_DEPTH with role; persona-linked lorebooks |
| Author's note | ✅ TOP / IN_PROMPT / BOTTOM / at-depth — parity with ST's `2_floating_prompt` |
| Reply cleanup | ✅ ST's pipeline faithfully ported (stop strings, partial-stop shaving, user-turn cut, sentence trim) |
| Token budgeting | ✅➕ Arguably better: explicit reserves, 256-token safety margin, per-compose budget bookkeeping |
| Long-chat memory | ✅➕ Better: summary-replaces-history dedup + RRF dual-query vector recall + continuity reminder (ST needs extensions and still lacks the reminder) |
| Card prompt fields (PHI, depth_prompt, system override) | ❌ Read but never injected |
| Lorebook dynamics (recursion, timed effects, groups) | ❌ Absent |
| Swipes / continue / impersonate | ❌ Absent |
| Macros beyond `{{char}}`/`{{user}}` | ❌ Absent |
| Instruct/context templates | ❌ Absent (irrelevant on chat-completion APIs) |
| Group chats, CFG, prompt-manager reorder UI | ❌ Absent |

---

## 4. Divergences that affect the chat experience

### High impact — card fields silently ignored

Three character-card fields are read into loob's model (`Characters.ts:252–257`) but
**never injected** by `prompt-composer.ts`:

1. **`post_history_instructions` (PHI)** — In ST this lands *after* chat history, the
   strongest position. Many popular cards rely on PHI for voice, formatting rules, or
   "stay in character" enforcement. On loob those cards lose their teeth — characters
   drift from their authored style, especially in long chats. **The single biggest
   experiential gap.**
2. **`depth_prompt` (character note)** — Cards use this for persistent behavioral anchors
   injected near the bottom of context. Without it, traits the author pinned there fade
   as history grows.
3. **`system_prompt` override** — Cards designed to replace the main prompt instead get
   loob's global one; tone can mismatch the card's intent.

These are also the cheapest gaps to close: loob already has depth injection and an
end-of-conversation slot. PHI ≈ "append card field after history"; character note is one
more depth injection.

### Medium impact — lorebook dynamics

- **No recursion** — in ST, an activated entry's text can trigger other entries (lore
  chains: "the Order" fires → mentions "Grand Master" → that fires too). Complex
  worldbooks authored for ST will under-fire on loob.
- **No timed effects** (sticky/cooldown/delay) and **no inclusion groups** — entries can
  spam every turn or compete where the author intended one-of-N selection.

### Medium impact — missing actions

- **No response swipes** — ST users reflexively swipe bad replies and keep alternatives;
  loob only has regenerate (destructive replace) and opening-greeting cycling. Probably
  the most *felt* UI gap for anyone coming from ST.
- **No continue** ("extend this reply") and **no impersonate** (write my turn for me) —
  both core RP workflow tools.

### Low impact

- **Macros**: cards using `{{random:a,b,c}}`, `{{roll}}`, `{{time}}` in greetings/fields
  show the literal macro text — looks broken but rare.
- **Example dialogue**: ST parses `mes_example` into structured user/assistant turns and
  trims by budget before history; loob injects one labeled system block, always present.
  Slightly weaker few-shot signal, fixed token cost — minor.
- **Instruct/context templates**: only matters if raw text-completion backends are added.
- **Group chats, CFG, prompt-manager reordering**: out of scope for now.

---

## 5. Net effect & priority order

For a **single-character chat with a typical card**, loob feels very close to ST — and in
*long* chats arguably better, because summary + vector recall + the continuity reminder
solve the "character forgets the scene" failure that vanilla ST suffers without extensions.

Where it degrades: **cards that lean on PHI/depth_prompt for personality enforcement**
(very common among popular cards) feel flatter and drift more, and power users will miss
swipes/continue/impersonate. Sophisticated worldbooks with recursion/timing surface less
lore than authored.

**Recommended priority to close the gap:**

1. Inject `post_history_instructions` and `depth_prompt` (small compose changes, big
   card-compat win)
2. Swipes with kept alternatives
3. Continue action
4. Lorebook recursion

Everything else is tail.
