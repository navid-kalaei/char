# Chat scene images — chunk 3: the image must show the scene (and the character)

**Model:** Opus 5 · **Effort:** high · **Mode:** plan mode → `/feature`. Present
the findings of Part A and the proposed seam for Part B for approval BEFORE
writing code; then follow the `/feature` definition of done.

Paste everything in the block below into a clean session opened in
`/Users/navid/typescript/loob`.

```text
Repo: /Users/navid/typescript/loob (Next.js App Router, "Char"). CLAUDE.md and
the project memory load automatically — follow them, especially the CLAUDE.md
section "What reaches the model is measured, not reasoned about". Do NOT commit.
Leave the running `next dev` alone (memory: dont-kill-dev-server). Uncommitted
changes already exist in src/app/chats/[id]/ — intended; leave them.

## The problem

On the chat page, the composer's ✨ flips the send bar into image mode: the
client derives a prompt from the last 6 visible turns (`sceneFrom` in
src/app/chats/[id]/chat-image-mode.tsx) through the metered task
`image_prompt_from_scene` (src/lib/prompts/tasks.ts, ~line 906; runs on the
`char-flash` pin, temperature 0.4, output cap 384), shows it in the field with a
"✨ From this scene" tag, and Generate POSTs it to /api/images
(src/app/api/images/route.ts → src/lib/images/generate.ts). The owner reports
the generated images did NOT reflect the scene at all.

Two facts you should know before looking:
1. The chat path sends the derived prompt to the image model RAW — generate.ts
   joins only `[model.qualityPrefix, input.prompt]`. No character identity is
   prepended and no img2img reference is attached.
2. The studio (src/lib/studio/turns.ts, ~line 370) does it differently and is
   the reference implementation: it composes the character's PINNED visual
   identity first and the scene prompt second —
   `composeImagePrompt(renderVisualIdentity(visual, pronouns, model.promptFormat,
   { outfit: false }), scenePrompt, model.promptFormat)` from
   src/lib/images/visual-identity.ts. The pinned visual lives on the cast-member
   row (`member.visual`; resolvers in src/lib/characters/creator-store.ts —
   `resolveCastMember` / `resolveMemberRef`, userId-scoped). Not every character
   has one (imported cards don't).

The owner has decided: scene images SHOULD carry the character's pinned look
the way the studio does — identity first, scene second, the scene owning
setting / time / lighting / pose / expression / outfit.

## Part A — measure: was the derived prompt the scene?

Do this before proposing anything. The task run log is the truth (memory:
"Verify prompt inputs via the run row"): the `llm_task_run` table stores each
run's variables and output (docs/architecture/prompts.md describes it). Query
the recent `image_prompt_from_scene` runs in the dev database and read, for
each: the `scene` variable actually sent, `description`, `prompt_format`,
`hint_tag`, the model, and the output prompt. Also check the corresponding
image_generation rows/traces for the prompt the image model received and which
image model ran (the roster's first model is the default in chat —
`ImageRosterResponseSchema`, src/app/api/images/models).

Answer explicitly:
- Did the output describe the END of the excerpt (setting, lighting, pose,
  outfit), or a generic portrait / the card's description?
- Was the scene text itself the right slice (6 turns, 6 000-char tail cap)?
- Did the prompt_format match the image model that actually rendered?
- Was anything lost between the field and the API (edits, trimming)?
If there are no rows, reproduce once: sign in with the dev browse account
(memory: dev-browser-pass-account), open a chat that has a clear scene, tap ✨,
copy the pre-filled prompt, generate, then read the rows. Spending a little real
LLM + image credit is allowed.

Present the finding with the actual prompt text quoted. This decides whether
the template needs work in addition to Part B.

## Part B — prepend the pinned identity, in ONE seam

Design constraints (propose the seam, get approval, then build):
- Composition happens SERVER-SIDE, exactly like the studio — never in the
  client, never visible in the user's field (the identity is the card's pinned
  look, not the user's prompt). Reuse `renderVisualIdentity` +
  `composeImagePrompt`; do not write a second composer.
- One seam that both doors could share: the studio already composes before it
  calls generate, so whatever you add must not double-compose a studio render.
  A likely shape is an opt-in on the /api/images body (e.g. a `compose`/`source`
  field validated by zod) that generate.ts honours for character subjects; make
  the case and let the owner pick.
- Identity in the PICKED image model's prompt family (booru vs prose), outfit
  OFF (`{ outfit: false }`) because the scene owns the outfit — same as studio.
  The prompt must still OPEN on the bare subject tag ("adult woman, …" /
  "1girl, …"): audit I3's contract, asserted by creator-build-tests and
  `npm run probe:image-subject`.
- The `image_prompt_from_scene` template must stop re-describing the
  character's fixed traits (hair/eyes/build) when an identity will be prepended,
  and describe only setting / lighting / pose / expression / outfit — the studio
  assistant's contract. Check `CANON_RULE`, `IMAGE_PROMPT_FORMAT_RULES`,
  `IMAGE_PROMPT_CONTENT_RULES` in tasks.ts for what they already say. Any edit
  to a task template is a prompt change: the seed sync (memory: prompt-seed-sync)
  and the pins test (src/lib/prompts/task-model-pins.test.ts) must stay
  consistent, and eval flows under `npm run eval -- <flow>` that cover this task
  must still pass or be extended.
- Fallback: a character with NO pinned visual keeps today's behaviour (raw
  derived prompt that describes the character from the card). No error.
- Do NOT add a default img2img reference from the avatar for scene images —
  the seed's composition would fight the scene (memory:
  creator-flow-flaws-2026-09, "angles drift the seed"). Say so as a deliberate
  skip.
- Isolation: the visual lookup must be scoped by the verified userId through
  the existing resolvers; add a cross-user test (a userId that does not own the
  character must get `subject_not_found`, never another user's identity).

## Verify

- Unit: the composition for booru and prose, with and without a pinned visual,
  outfit off, subject tag first. Extend scripts/image-tests.ts and/or
  scripts/studio-tests.ts (see `test:images`, `test:studio` in package.json) —
  hand-rolled cleanup is banned; use `wipeTestFootprint()`.
- `npm run typecheck`, `npm run lint`, `npm run test:guards`,
  `npm run test:route-guard` if the API body changed, `npm run probe:image-subject`.
- Langfuse tracing on the generation must keep its fields (memory:
  langfuse-full-coverage-tracing).
- MEASURE on the real model, per CLAUDE.md: pick 3 chats with distinct clear
  scenes (indoor night, outdoor day, a specific action/outfit), generate 2
  images each on the default chat image model with the new composition, and
  view them. For each, record the composed prompt (from the run/generation
  rows) and whether the render shows the setting, the pose/outfit, AND the
  character's pinned look. Compare with one before-fix render per scene if the
  rows from Part A give you one. Real credit spend is allowed (a few images,
  not a matrix).
- A /browse pass of the chat page confirming the field still shows only the
  scene prompt (no identity text leaks into the composer) and an error path
  (Esc restores the chat draft; a refused image shows the calm copy).

## Docs

Update docs/architecture/studio.md or docs/architecture/prompts.md (whichever
holds the "identity first, scene second" contract) with the second door, and
docs/DESIGN_IMPLEMENTATION.md's chat image-mode entry if it states the prompt
goes raw.

## Report

Part A finding with quoted prompts; the seam chosen and why; the diff; the
render table (scene → composed prompt → what the image showed); what was tested
vs. not; the deliberate skips (img2img reference). Never claim it's perfect.
```
