# Token-usage scenarios — the short map

> Scenario-level summary of every place the app spends LLM tokens, traced from
> code on 2026-08-25. The deep, per-task reference (models, caps, billing
> classes, flows) is `docs/architecture/llm-tasks-and-flows.md` — when the two
> disagree, that doc (and the code) wins.

## The two chokepoints

- **`runTask`** (`src/lib/prompts/task-executor.ts`) — the metered spine
  (reserve→claim→call→settle) for every managed task in the registry
  `src/lib/prompts/tasks.ts` (the one closed set of task names).
- **`traceGeneration`** (`src/lib/prompts/platform.ts`) — every AI call site
  mirrors through this seam; the files referencing it are the complete map of
  LLM callers.

## The scenarios

1. **Chat replies** — the biggest spender. `src/app/api/chats/[id]/messages/route.ts`
   → `src/lib/inference/chat-inference.ts`, billed via
   `src/lib/billing/chat-billing.ts`. Send, continue, regenerate, swipes,
   streaming. User-metered on managed models; wallet-bypassed on BYOK.

2. **Studio (image chat)** — `studio_turn` via `runTask` in
   `src/lib/studio/turns.ts` (user-metered, streamed), plus `studio_opener` in
   `src/lib/studio/opener.ts` (platform-paid, direct call, once per session).
   The composer's suggestion chips cost nothing extra: assistant-offered chips
   are a field of the same `studio_turn` output
   (`src/lib/studio/studio-schema.ts`), and the fallback chips are a hardcoded
   weighted list (`src/lib/studio/suggestion-chips.ts`) — zero tokens.

3. **Character creator v2** — three billing shapes:
   - `creator_suggestion` — dealt concepts, flat per-card price, platform-paid
     per token (`src/lib/characters/creator-deal.ts`).
   - The build: `creator_build_blueprint` + four parallel expansions
     (`profile` / `opening` / `greetings` / `dialogue`) + `lore_entries` —
     platform-paid inside the flat build price
     (`src/lib/characters/creator-build.ts`).
   - Section rerolls: the six chained `creator_build_identity` / `description` /
     `personality` / `story` / `lore` / `voice` tasks through `runTask`,
     user-metered per token.

4. **Character editor wand tasks** — `/api/tasks/generations` → `runTask`:
   `enhance_description`, `generate_personality`, `generate_scenario`,
   `generate_dialogue_examples`, `generate_first_message`,
   `generate_alternate_greeting`. User-metered, BYOK-eligible.

5. **Image generation (the LLM half)** — prompt-derivation tasks
   `image_prompt_from_character` / `_persona` / `_scene`
   (`src/lib/images/generate.ts`), plus the fail-closed `image_screen` verdict
   (`src/lib/images/screen.ts` — internal, platform-paid). The image render
   itself is priced per image, not per token.

6. **Publish screening** — `publish_screen`
   (`src/lib/community/publish-screen.ts`) — internal, platform-paid,
   fail-closed; runs on persona/character/chat publishing (characters: text +
   avatar judged together).

7. **Card import screen** — `src/lib/characters/card-moderation.ts` screens
   imported cards on the `card_screen` task row (internal, platform-paid,
   pinned to char-screen; chunked at 60k chars). Fail-open ONLY on provider
   infra failure — every other failure blocks the import (audit F1).

8. **Memory pipeline** —
   - Summarisation: `src/lib/memory/summariser.ts` +
     `src/lib/memory/chat-summarisation.ts`.
   - Entity/memory extraction: `src/lib/entity-extraction/index.ts`
     (dedicated cheap model, breaker + refund-on-refusal, input
     budgeting/chunking); scene-state snapshots ride the same call. Fired by
     `memory-jobs.ts` / `memory-job-runner.ts` / `memory-extract-on-demand.ts` /
     `memory-backfill.ts`. Metered together and co-gated with chat.
   - Embeddings: `src/lib/memory/embedder.ts` → `vector-memory.ts` /
     `vector-store.ts` (embedding tokens for vector recall).

9. **Admin prompt playground** — `src/lib/prompts/playground.ts`, the
   test-before-activate gate; spends real tokens via
   `CHAR_PROMPT_TEST_API_KEY` only, cost marked as test.

10. **Billing health probe** — `src/lib/billing/char-health.ts` fires a real
    1-token generate per managed backend (metered to the acting admin when a
    user context exists).

11. **Dev/ops scripts** (real spend when run against live keys):
    `scripts/studio-turn-probe.ts`, `finish-reason-probe.ts`,
    `presence-probe.ts`, `promptgen.mjs`, and `novita-image.mjs` /
    `image-director.mjs` (image credits). The `*-tests.ts` suites use the
    `CHAR_FAKE_*` seams — zero spend.

Adjacent but non-spending: `/api/tokens` + the per-model tokenizers (context
budgeting / `SAFETY_MARGIN`) and the prompt-composer clamps — they *measure*
tokens, never consume them.
