# SillyTavern parity — feature-gap wishlist

> **Status / framing:** This is a **behavioral wishlist** of SillyTavern features char could
> match, ranked by experiential-impact-per-effort — **not dependency work.** SillyTavern is
> **no longer vendored** in this repo (the `st/` tree has been removed), so the phases below
> specify the *desired behavior* to match against upstream ST; they are not tied to reading a
> local ST source tree. The old `st/public/...` file+line pointers have been dropped for that
> reason.
>
> **Already shipped (not pending):**
> - **Phase 1 — card prompt fields (PHI / depth prompt / system_prompt override):** ✅ done —
>   `src/lib/prompts/prompt-composer.ts` composes `postHistoryInstructions`, `depthPrompt`, and the
>   `systemPrompt` override (with `{{original}}` interpolation and untrusted-card demotion).
> - **Phase 2 — response swipes:** ✅ shipped (swipes / active-index storage + arrow UI; greeting
>   carousel unified).
> - **Phase 3 — Continue:** ✅ shipped (extend the last reply in place). *Impersonate* is still open.
>
> Companion inventory: [st-feature-gaps.md](./st-feature-gaps.md). Phases below that remain open:
> lorebook recursion / timed effects / groups (P4–P5), macro-engine expansion (P6), structured
> example dialogue (P7), and Impersonate (P3 second half).

Each remaining phase ships independently and ends with a ready-to-paste prompt for Claude
Code's `/goal` command.

## How the `/goal` prompts are written

`/goal <condition>` sets a completion condition; Claude works across turns until an
independent evaluator (Haiku) confirms the condition holds, based only on what appears
in the transcript. So every prompt below has:

1. **One measurable end state** — the feature works and named checks pass.
2. **A stated check** — commands Claude must run and *show the output of* (the evaluator
   can't run anything itself).
3. **Constraints** — what must not change, plus repo-specific rules.
4. **A turn bound** — so a stuck goal can't loop forever.

> ⚠️ **The `test:context` harness no longer exists (verified 2026-08-26).**
> `scripts/context-tests.mjs` and the `npm run test:context` script were removed in
> `55c25bd16` ("remove dev/migration scripts"). Every phase below still writes its
> acceptance criteria against them, so **a phase cannot be executed as written** —
> whoever picks one up must first retarget its checks onto the suites that replaced
> it (see the standard verification below). `CHAR_PROMPT_INSPECTOR` itself is still
> live (`src/lib/chat/prepare-chat-turn.ts`), so the dry-run seam those tests used
> is intact; only the harness is gone.

Standard verification used in every phase:

- `npm run typecheck` clean — **not** `npx tsc --noEmit`, which silently skips the
  ~90 files in `tsconfig.scripts.json`. Never `next build`: it clobbers the running
  dev server's `.next`.
- `npm run lint` clean
- The prompt-composition checks. The old `npm run test:context` server-backed suite is
  **gone**; today `compose()` is covered by three pure (no server, no DB) suites —
  `npm run test:context-budget` (`scripts/context-budget-tests.ts` — budget allocation
  and the degradation order), `npm run test:composer-degradation`
  (`scripts/prompt-composer-degradation-tests.ts` — depth-injection overflow and the
  degradation invariants), and `npm run test:context-budget:e2e`. A phase that needs a
  composition assertion should add it to one of those rather than resurrect the old
  server harness. Never touch or kill the user's running `next dev`.

Usage: paste the block after `/goal ` in a session, or run
`claude -p "/goal <block>"` non-interactively.

---

## Phase 1 — Inject the ignored card prompt fields (PHI, depth prompt, system override) — ✅ SHIPPED

> **Shipped.** `src/lib/prompts/prompt-composer.ts` now injects all three fields
> (`postHistoryInstructions`, `depthPrompt`, `systemPrompt` override) with `{{original}}`
> interpolation and untrusted-card demotion. The design and `/goal` prompt below are kept as
> the as-built record.

**Impact: high. Effort: small.** Three V2-card fields are read by
`src/lib/characters/characters.ts` but never used in `src/lib/prompts/prompt-composer.ts`:

- `post_history_instructions` → must land **after chat history** (ST puts it last among
  system content, just before/with the jailbreak slot). Honor `{{original}}`: if the
  global jailbreak contains `{{original}}`, the card PHI replaces it inside the global
  text; otherwise card PHI takes precedence when present.
- `data.extensions.depth_prompt` (character note) → depth-inject at the card's
  `depth_prompt.depth` (default 4) with `depth_prompt.role` (default system), reusing the
  existing depth-injection mechanism.
- `system_prompt` → when non-empty, override the global system prompt, supporting
  `{{original}}` interpolation (card text wraps/embeds the global prompt).

Add per-chat or global settings toggles ("prefer card prompts", default on) mirroring
ST's `prefer_character_prompt`/`prefer_character_jailbreak`. Extend
`scripts/context-tests.mjs` with fixtures exercising all three fields.

### `/goal` prompt

```
Char injects the three character-card prompt fields that are currently read but ignored — post_history_instructions, data.extensions.depth_prompt (character note), and system_prompt override — into prompt composition in src/lib/prompts/prompt-composer.ts, with SillyTavern-compatible semantics, and the change is proven by tests.

Done means ALL of the following are demonstrated in your output:
1. New context-tests in scripts/context-tests.mjs cover: (a) card PHI appearing after the chat history (and after depth injections) in the composed message list, (b) {{original}} in the global jailbreak being replaced by card PHI, (c) character note injected at its configured depth and role, (d) card system_prompt overriding the global system prompt with {{original}} interpolation, and (e) a card with none of these fields composing byte-identical to before (regression guard).
2. npm run test:context passes — run it against a separate server you start on port 3100 with CHAR_PROMPT_INSPECTOR=1 and TURNSTILE_SECRET_KEY set to blank, and paste the passing output. Never touch, restart, or kill the user's running next dev server, and never run next build.
3. npx tsc --noEmit and npm run lint both exit clean — paste the output.
4. Settings include a "prefer card prompts" toggle (default on) that disables the card system_prompt/PHI override when off, mirroring ST's prefer_character_prompt behavior, and one test proves the off state.

Constraints: do not change the existing composition order for cards without these fields; do not modify src/lib/response-cleaner.ts, vector memory, or summariser logic; keep ComposeResult.budget bookkeeping accurate (PHI and character note tokens must count in the budget reserve). Match SillyTavern's documented Generate / chat-completion behavior for these fields when in doubt.

Stop after 25 turns if not complete.
```

---

## Phase 2 — Response swipes with kept alternatives — ✅ SHIPPED

> **Shipped.** Swipes (array + active index) persist on assistant messages, the last message
> renders arrow controls with an "n / N" counter, and the alternate-greeting carousel is
> unified into the same mechanism. Kept as the as-built record.

**Impact: high (most-felt UI gap). Effort: medium.** Today regenerate destructively
replaces the last reply. ST keeps every alternative on the message (`swipes[]`,
`swipe_id`) and lets you arrow through them.

- Data model: store `swipes: string[]` + `swipeId: number` on assistant messages in the
  chat file (ST-compatible field names where practical so chats remain portable).
- Regenerate becomes "add a swipe": keep the old reply, append the new one, point
  `swipeId` at it.
- UI in `chat-panel.tsx`: left/right swipe arrows + "n / N" counter on the **last**
  assistant message; swiping right past the end triggers a fresh generation; switching
  swipes persists via the existing PATCH route.
- Continuing the conversation from a swiped message commits that swipe as the canonical
  text (drop or keep others — ST keeps them).
- The greeting carousel (alternate greetings) should be unified into the same swipe UI.

### `/goal` prompt

```
Char supports ST-style response swipes: regenerating the last assistant reply keeps the previous version as an alternative instead of destroying it, the user can cycle alternatives with arrows in the chat UI, and swiping past the last alternative generates a fresh one. The feature is proven working end-to-end.

Done means ALL of the following are demonstrated in your output:
1. Assistant messages persist swipes as an array plus an active index in the chat session file (ST-compatible naming: swipes / swipe_id where practical), and the PATCH /api/chat-sessions/{chatId} route supports switching the active swipe and appending new ones. Show the relevant route and storage code.
2. In src/components (chat-panel.tsx and friends), the last assistant message renders left/right swipe controls with an "n / N" counter; the existing alternate-greeting carousel is unified into this same swipe mechanism rather than a parallel code path.
3. Prompt composition and summarisation only ever see the ACTIVE swipe text; a new context-test in scripts/context-tests.mjs proves the composed prompt contains the active swipe and not the inactive ones. Run npm run test:context against a separate server you start on port 3100 with CHAR_PROMPT_INSPECTOR=1 and TURNSTILE_SECRET_KEY blank, and paste the passing output. Never touch or kill the user's running next dev server; never run next build.
4. npx tsc --noEmit and npm run lint exit clean — paste the output.
5. Verify the UI flow in a real browser against the port-3100 server (use the /browse skill): send a message, regenerate, confirm the counter shows 2/2, swipe back to 1/2, swipe forward, and confirm switching persists across a page reload. Paste or describe the evidence (screenshots/DOM assertions).

Constraints: existing chats without swipe fields must load and behave exactly as before (treat them as single-swipe messages); do not break edit, delete-from-here, clear, archive, or rename actions; vector memory must index only active swipe text.

Stop after 35 turns if not complete.
```

---

## Phase 3 — Continue and Impersonate actions — 🟡 Continue SHIPPED, Impersonate open

> **Continue is shipped** — extend the last assistant reply in place (FINAL_MARKER carries the
> joined whole; cleanup doesn't re-trim the seam). **Impersonate is still open** — generate the
> *user's* next turn into the input box. The description below covers both; only the Impersonate
> half remains.

**Impact: medium. Effort: medium.** Two core RP workflow tools:

- **Continue**: extend the last assistant reply in place. Compose the normal prompt but
  end the message list with the partial assistant reply and instruct the model to continue
  seamlessly (ST: `continue` generation type + continue nudge); append the delta to the
  existing message rather than creating a new one. Cleanup must not re-trim the joined text
  into a duplicate sentence.
- **Impersonate**: generate the *user's* next turn. Compose with an impersonation
  instruction (ST's `impersonate` quiet prompt: "write {{user}}'s next reply"), stream the
  result into the chat input box for the user to edit/send — it is **not** auto-committed
  to history.

Both need a `generationType` on the chat API, ST-style trigger filtering in the lorebook
engine (entries can target normal/continue/impersonate), and stop-string adjustments for
impersonate (stop on `\n{{char}}:` instead of `\n{{user}}:`).

### `/goal` prompt

```
Char has working Continue and Impersonate actions with ST-equivalent semantics, proven end-to-end.

Continue: a button on the last assistant message extends that reply in place — the composed request ends with the existing partial assistant text plus a continue nudge, the streamed delta is appended to the same message (no new message created), and the response cleaner does not duplicate or re-trim the seam.
Impersonate: a control near the chat input generates the USER's next turn (ST-style "write {{user}}'s next reply" instruction), streams it into the input box for editing, and never auto-commits to history; stop strings flip to cut at the character's name instead of the user's.

Done means ALL of the following are demonstrated in your output:
1. The chat API accepts a generationType (normal | continue | impersonate) and src/lib/prompts/prompt-composer.ts composes correctly for each; new context-tests in scripts/context-tests.mjs assert (a) continue requests end with the partial assistant message and a continue nudge, (b) impersonate requests contain the impersonation instruction and use flipped stop strings, (c) normal requests are byte-identical to before (regression guard).
2. Lorebook entries support ST-style generation-trigger filtering (an entry can opt out of continue/impersonate scans) in src/lib/lorebooks.ts, with one test proving an entry excluded for impersonate does not fire there but fires normally.
3. npm run test:context passes against a separate server you start on port 3100 with CHAR_PROMPT_INSPECTOR=1 and TURNSTILE_SECRET_KEY blank — paste the passing output. Never touch or kill the user's running next dev server; never run next build.
4. npx tsc --noEmit and npm run lint exit clean — paste the output.
5. Browser verification on the port-3100 server via the /browse skill: trigger Continue and show the last message grew in place with no new bubble; trigger Impersonate and show generated text landing in the input box, editable, with history unchanged until the user sends.

Constraints: do not regress swipes/regenerate/edit/delete-from-here; continue on a swiped message extends the ACTIVE swipe; summarisation and vector indexing treat the continued message as one message.

Stop after 35 turns if not complete.
```

---

## Phase 4 — Lorebook recursion

**Impact: medium (worldbook fidelity). Effort: small-medium.** ST scans recursively:
text of activated entries is itself scanned, so entries can chain. Implement in
`src/lib/lorebooks/lorebooks.ts`:

- Multi-pass loop: after each pass, append newly activated entries' content to the scan
  text; repeat until no new activations or a max-pass cap (ST default: unbounded with
  budget as backstop; use a sane cap like 10 + budget).
- Per-entry flags from ST: `excludeRecursion` (entry can't be triggered by other entries),
  `preventRecursion` (entry's content doesn't trigger others), `delayUntilRecursion`
  (entry only activates on recursive passes / at a given recursion level).
- Budget still enforced across all passes; settings toggle for recursive scanning
  (default on, matching ST).

### `/goal` prompt

```
Char's lorebook engine in src/lib/lorebooks.ts supports SillyTavern-style recursive scanning with ST parity semantics, proven by tests.

Behavior: after the initial scan over the recent-message window, the content of newly activated entries is itself scanned for further key matches, repeating until no new entries activate, a max recursion depth (cap 10) is hit, or the world-info token budget is exhausted. Per-entry flags match ST: excludeRecursion (this entry cannot be activated by another entry's content, only by chat text), preventRecursion (this entry's content is not used to activate others), and delayUntilRecursion (this entry can only activate during recursive passes, honoring ST's numeric recursion-level form where level N entries activate only at recursion step N or later). A global setting toggles recursive scanning, default on. Match SillyTavern's `checkWorldInfo` recursion semantics when in doubt.

Done means ALL of the following are demonstrated in your output:
1. New context-tests in scripts/context-tests.mjs prove: (a) a two-link chain — entry A matched from chat text mentions a keyword that activates entry B which was NOT in chat text; (b) excludeRecursion blocks that chain; (c) preventRecursion on A blocks B; (d) a delayUntilRecursion entry does not fire on the first pass but fires when chained; (e) the budget cap still drops lowest-priority entries when a chain overflows it; (f) with the recursion setting off, only first-pass entries fire (regression guard).
2. npm run test:context passes against a separate server you start on port 3100 with CHAR_PROMPT_INSPECTOR=1 and TURNSTILE_SECRET_KEY blank — paste the passing output. Never touch or kill the user's running next dev server; never run next build.
3. npx tsc --noEmit and npm run lint exit clean — paste the output.
4. The lorebook editor UI exposes the three new per-entry flags, and the ST world-info import path in src/lib (import.ts / lorebooks.ts) maps ST's exclude_recursion, prevent_recursion, and delay_until_recursion fields onto them — show the mapping code.

Constraints: probability gates roll once per entry per turn (a recursive pass must not re-roll an entry that already failed); constant entries behave exactly as before; existing non-recursive matching tests keep passing.

Stop after 25 turns if not complete.
```

---

## Phase 5 — Lorebook timed effects & inclusion groups

**Impact: medium. Effort: medium.** The remaining worldbook dynamics:

- **Sticky**: once activated, entry stays active for N messages regardless of keys.
- **Cooldown**: after activating, entry can't re-activate for N messages.
- **Delay**: entry can't activate until the chat has at least N messages.
- **Inclusion groups**: entries sharing a `group` label compete — only one fires per turn
  (weighted random by `groupWeight`, or highest-priority with `groupOverride`; ST also has
  `useGroupScoring` to prefer the entry with most key matches).
- Timed state is **per-chat** (ST stores it in chat metadata) — persist sticky/cooldown
  counters on the chat session so they survive reloads, and rewind them on
  delete-from-here/edit truncation.

### `/goal` prompt

```
Char's lorebook engine supports SillyTavern's timed effects (sticky, cooldown, delay) and inclusion groups with per-chat persistent state, proven by tests.

Semantics (match SillyTavern's world-info timed-effects behavior): sticky N keeps an activated entry active for the next N messages without key matches; cooldown N blocks re-activation for N messages after an activation (cooldown starts when sticky ends, if both set); delay N blocks activation until the chat has at least N messages. Inclusion groups: entries sharing a non-empty group label compete each turn — exactly one activates, selected by weighted random over groupWeight, unless an entry has groupOverride (highest priority wins) or useGroupScoring is on (most primary-key matches wins). Sticky entries win their group while sticky. Timed state (which entry is sticky/cooling and for how long) persists per chat on the chat session file and is rewound correctly when the user deletes-from-here or truncates.

Done means ALL of the following are demonstrated in your output:
1. New context-tests in scripts/context-tests.mjs prove: (a) a sticky entry stays in the composed prompt for N subsequent turns with no key match, then drops; (b) a cooldown entry that fired cannot fire again within its window even when keys match, then can; (c) a delay entry never fires before message N; (d) two same-group entries never both appear in one composed prompt across repeated turns; (e) groupOverride forces the winner; (f) truncating the chat below the activation point clears the timed state (entry behaves as never-fired). 
2. npm run test:context passes against a separate server you start on port 3100 with CHAR_PROMPT_INSPECTOR=1 and TURNSTILE_SECRET_KEY blank — paste the passing output. Never touch or kill the user's running next dev server; never run next build.
3. npx tsc --noEmit and npm run lint exit clean — paste the output.
4. The lorebook editor UI exposes sticky, cooldown, delay, group, groupWeight, and groupOverride per entry, and ST world-info import maps ST's field names (sticky, cooldown, delay, group, groupWeight, groupOverride, useGroupScoring) onto them — show the mapping.

Constraints: chats with no timed-effect entries compose byte-identical to before (regression guard test required); state persistence must not break chat archive/restore or the trash registry; recursion from Phase 4 (if present) must respect cooldowns — a recursive pass cannot re-fire a cooling entry.

Stop after 30 turns if not complete.
```

---

## Phase 6 — Macro engine expansion

**Impact: low-medium (card compatibility). Effort: small.** `src/lib/prompts/templating.ts` only
handles `{{char}}`/`{{user}}`. Cards using other ST macros show literal `{{...}}` text.
Implement the common set, ST-compatible:

- Identity/context: `{{char}}`, `{{user}}` (existing), `{{description}}`, `{{personality}}`,
  `{{scenario}}`, `{{persona}}`, `{{mesExamples}}` — at least the cheap ones.
- Dynamic: `{{random:a,b,c}}` (and `{{random::a::b}}` form), `{{pick:...}}` (stable per
  chat+position), `{{roll:dN}}` / `{{roll:N}}`, `{{time}}`, `{{date}}`, `{{weekday}}`,
  `{{isotime}}`, `{{isodate}}`, `{{idle_duration}}`.
- Cleanup: `{{//comment}}` → removed, `{{newline}}`, `{{trim}}`.
- Unknown macros: leave untouched (ST behavior) — don't strip what we don't know.
- Apply at the same points templating is applied today; `{{pick}}` needs a stable seed
  (chat id + raw string), `{{random}}`/`{{roll}}` re-roll each composition.

### `/goal` prompt

```
Char's macro templating in src/lib/templating.ts supports the common SillyTavern macro set with ST-compatible semantics, applied everywhere {{char}}/{{user}} are applied today, proven by tests.

Required macros (semantics matching SillyTavern's macro engine): {{char}}, {{user}} (existing); {{random:a,b,c}} including the {{random::a::b}} double-colon form, re-rolled on every composition; {{pick:a,b,c}} like random but stable for the lifetime of a chat (seed on chat id + the macro's raw text so the same pick recurs); {{roll:dN}} and {{roll:N}} returning 1..N; {{time}}, {{date}}, {{weekday}}, {{isotime}}, {{isodate}} using the server locale; {{idle_duration}} as a humanized duration since the last user message; {{newline}}; {{trim}} (swallows surrounding whitespace/newlines at its position); and {{// comment}} which is removed entirely from output. Unknown macros must be left untouched in the text, never stripped. Macro expansion must run before lorebook key scanning uses the text, matching ST.

Done means ALL of the following are demonstrated in your output:
1. New context-tests in scripts/context-tests.mjs prove: (a) a character greeting containing {{random:x,y,z}} composes to exactly one of x/y/z and never the literal macro; (b) {{pick}} yields the same value across two compositions in the same chat; (c) {{roll:d20}} lands in 1..20; (d) {{//note}} disappears; (e) an unknown macro like {{foobar}} survives verbatim; (f) a card using only {{char}}/{{user}} composes byte-identical to before (regression guard).
2. npm run test:context passes against a separate server you start on port 3100 with CHAR_PROMPT_INSPECTOR=1 and TURNSTILE_SECRET_KEY blank — paste the passing output. Never touch or kill the user's running next dev server; never run next build.
3. npx tsc --noEmit and npm run lint exit clean — paste the output.

Constraints: keep applyTemplating's signature backward compatible or update every call site (grep and show there are no remaining two-arg stragglers if you change it); do not introduce Date.now()-style nondeterminism into the prompt-inspector tests — tests for time macros should assert format, not exact values; expansion order: comments removed first, then macros, then {{trim}} cleanup, matching ST.

Stop after 20 turns if not complete.
```

---

## Phase 7 — Structured example dialogue (parse + budget trimming)

**Impact: low. Effort: small.** ST parses `mes_example` on `<START>` blocks into
structured example turns (`example_user` / `example_assistant`) and drops example blocks
*first* when the token budget tightens (unless pinned). Char injects one always-present
labeled system block.

- Parse `messageExample` on `<START>` into blocks; render each block as ST does for chat
  completion (system messages named `example_user`/`example_assistant`, or grouped
  "[Example Chat]" blocks).
- Budget: when over budget, drop example blocks (oldest first) before touching real
  history; setting to pin examples (ST `pin_examples`).
- Lorebook entries positioned as examples (if/when imported) merge before/after.

### `/goal` prompt

```
Char parses character example dialogue (mes_example / messageExample) into structured per-block example turns the way SillyTavern does, and trims example blocks by token budget before real chat history is touched, proven by tests.

Behavior (matching SillyTavern's example-dialogue parsing — its `parseExampleIntoIndividual` / `parseMesExamples`): split messageExample on <START> markers into blocks; within a block, split on {{user}}: and {{char}}: name prefixes into alternating example turns; in the composed chat-completion request, render examples as system messages with name example_user / example_assistant (ST's new_example_chat grouping), inserted at the same position the current single example block occupies. Budgeting: when the composed prompt exceeds the context budget, whole example blocks are dropped (earliest block first) BEFORE any verbatim history turn is dropped; a new "pin examples" setting (default off) exempts examples from budget trimming, matching ST's pin_examples.

Done means ALL of the following are demonstrated in your output:
1. New context-tests in scripts/context-tests.mjs prove: (a) a card with two <START> blocks composes into structured example messages with the right names and order; (b) with a tight maxContextTokens, example blocks drop before any history message does, and ComposeResult.budget reports what was dropped; (c) with pin examples on, history drops instead; (d) a card whose messageExample has no <START> marker still works (treated as one block); (e) a card with empty messageExample composes byte-identical to before (regression guard).
2. npm run test:context passes against a separate server you start on port 3100 with CHAR_PROMPT_INSPECTOR=1 and TURNSTILE_SECRET_KEY blank — paste the passing output. Never touch or kill the user's running next dev server; never run next build.
3. npx tsc --noEmit and npm run lint exit clean — paste the output.

Constraints: macro substitution ({{char}}/{{user}} and Phase-6 macros if present) still applies inside example text; summary and vector-memory behavior unchanged; keep the budget bookkeeping fields accurate.

Stop after 20 turns if not complete.
```

---

## Stretch (not planned, revisit on demand)

- **Group chats / multi-character scenes** — large; touches data model, UI, turn
  scheduling, and composition. Only worth it if multi-char RP becomes a goal.
- **Prompt-manager-style reorder UI** — char's hard-coded order matches ST's default;
  exposing ordering is a power-user feature with real foot-gun potential.
- **Instruct/context templates** — only needed if raw text-completion backends are added.
- **CFG / negative prompts, ST scripting (STscript), regex extension** — out of scope.

## Sequencing & dependencies

```
Phase 1 (card fields)          — independent, do first
Phase 2 (swipes)               — independent
Phase 3 (continue/impersonate) — after Phase 2 (continue must extend the active swipe)
Phase 4 (recursion)            — independent
Phase 5 (timed effects/groups) — after Phase 4 (recursion must respect cooldowns)
Phase 6 (macros)               — independent; do before Phase 7 if both planned
Phase 7 (structured examples)  — after Phase 6 ideally
```

Each phase: branch off `main`, ship via `/ship`, verify with the context-tests harness
before merging.
