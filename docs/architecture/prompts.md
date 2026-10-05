# Prompt surface — where the large LLM prompts live

> Resolves fragility-audit **Item #5** ("Large LLM system prompts frozen in
> TypeScript"). Before this, the app's big prompts were scattered TS literals
> across five files, so tuning meant hunting across the tree, and the
> safety-critical card-moderation policy could only change via a TypeScript
> deploy. This is the map of where each prompt lives now.

## The one seam: `src/lib/prompts/`

Every large prompt is centralized under `src/lib/prompts/` — one exported const
(or a small builder, where the prompt interpolates runtime values) per prompt. The
**pure** modules (`composer.ts`, `defaults.ts`, `memory.ts`) are client-safe
leaves: they import nothing server-only, so `settings-schema.ts` (imported by
client code) can safely reference their defaults, and they can't create an import
cycle. `moderation-policy.ts` is the one **server-only** module (it reads the
filesystem).

| File | Exports | Consumed by |
|---|---|---|
| `prompts/composer.ts` | `PRECEDENCE_PREAMBLE`, `buildStyleGuard(char,user)`, `CONTINUITY_REMINDER` | `prompt-composer.ts` |
| `prompts/speaker-names.ts` | `resolveUserName`, `shortCharName`, `FALLBACK_USER_NAME` | `prompt-composer.ts`, `composer.ts`, `prepare-chat-turn.ts`, the memory pipeline, every `{{user}}` display surface |
| `prompts/templating.ts` | `applyTemplating`, `normalizePlaceholders`, `MANGLED_PLACEHOLDER` | the composer + every preview surface; `creator-build.ts` (repair), `evals/validators.ts` (report) |
| `prompts/memory.ts` | `SUMMARISER_PERSONA`, `buildExtractorSystemPrompt(shapeHint)`, `COMBINED_SYSTEM_PROMPT_SUFFIX` | `summariser.ts`, `settings-schema.ts`, `entity-extraction/schema.ts` |
| `prompts/defaults.ts` | `DEFAULT_SYSTEM_PROMPT`, `DEFAULT_SUMMARY_PROMPT` | `settings-schema.ts` `.default(…)` |
| `prompts/moderation-policy.ts` | `loadModerationPolicy()`, `moderationPolicyText()` (server-only, fs) | `card-moderation.ts`, `publish-screen.ts` (the `policy` variable of the `card_screen` / `publish_screen` tasks) |

There is **no barrel** — each consumer imports the specific module it needs
directly (e.g. `import { PRECEDENCE_PREAMBLE } from "./prompts/composer"`). The
server-only `moderation-policy.ts` is pulled in only by the two server screens
(`card-moderation.ts`, `community/publish-screen.ts`), so a client bundle can
never reach `fs` through the pure prompt modules.

> This file maps where the prompt *text* lives. How `prompt-composer.ts` assembles those
> pieces into a turn — the five-stage pipeline, the token budget, the "re-measure the
> assembled prompt" accounting loop, and the pre-flight overflow reject — is documented in
> [`memory-pipeline.md` §"Prompt composition order"](./memory-pipeline.md#part-4--prompt-composition-order).
> Since 2026-08-27 (audit C1/F6) the head is **two** system messages — a byte-stable
> cacheable prefix (card/persona/settings) and a volatile message (lore, memory book,
> summary, author's notes, style guard) — so provider prefix caching survives normal
> turns. `prompt-composer.cache-prefix.test.ts` pins the byte identity; per-turn cache
> reads are captured as `ProviderUsage.cachedTokens` → `usage_event.cached_tokens` →
> the /admin/analytics Tokens card, and BYOK `claude` turns additionally stamp an
> Anthropic `cache_control` breakpoint on the stable prefix (`resolveUpstream`).

### Who the two speakers are — one resolver (2026-09-11)

`{{char}}` and `{{user}}` are substituted by `applyTemplating` (`templating.ts`),
which is an exact, case-sensitive `replaceAll`. That part was never wrong. What
was wrong was the **name handed to it**.

`{{user}}` now resolves in exactly one place — `resolveUserName(personaName,
accountName)` in `prompts/speaker-names.ts`:

> **active persona name → first token of the account display name → `"you"`.**
> Never the literal `"User"`.

Why it matters more than a label: the resolved name is *stated to the model* by
`buildStyleGuard` ("The user's name is X … Never narrate X's actions or
speech"), and it becomes a stop string and the transcript speaker label for the
summariser and the entity extractor. The old code hand-copied
`?? "User"` into ~10 modules (with three spellings — `"User"`, `"You"`, `"you"`,
so the prompt and the UI disagreed about the same message), which meant a user
with no persona was told to the model as being named "User" — and the character
addressed them that way in every reply. A real trace shows the whole blast
radius: not just the style guard but the card's own `{{user}}` expansions
("She is User's stepsister", `User: Yvonne, what are you —`).

Rules that follow:

- **The caller resolves; the composer never defaults.** `ComposeArgs.userName`
  is **required** — that is the guard. A defaulted field is what let a call site
  silently invent a name. `prepareChatTurn` resolves once (persona +
  `accountDisplayName(userId)`, folded into the fetch it already runs) and puts
  `userName` on the turn context; the memory pipeline and the prompt inspector
  take the same resolved value rather than re-deriving one.
- **`{{char}}` stays the FULL card name** (SillyTavern card spec — imported
  cards depend on it). The style guard separately tells the model the short
  form via `shortCharName` ("Reply as Vossin Marek; in dialogue they are usually
  called Vossin"), which is where a first-name-in-dialogue need belongs.
- **When no name is known**, the style guard switches to second person instead
  of asserting one — so the `"you"` rung is never spoken as a name.
- Deliberate exceptions, each commented at the site: a moderation-scrubbed
  persona chip flattens to a neutral "User" (community §5), the public card page
  previews a greeting as "you" for anonymous visitors, and publisher bylines
  read "You" (chrome, never a prompt).
- Guards: `prompts/speaker-names.test.ts` — behaviour, plus a **drift guard**
  that fails if `?? "User"` reappears in any of the 14 modules that decide what
  the model is told.

**Not retroactive.** Summaries and extracted entities written before this fix
still contain "User"; only new writes carry the resolved name.

### The card's desire block — Into / Not into (2026-09-21)

A character's kinks, turn-ons and turn-offs are structured card data,
`data.extensions.desire = { kinks, turnOns, turnOffs }` (`CharacterDesire` in
`characters/character-card.ts`, the same "absent, not empty" extension rule as
`identity`). They used to exist only in the creator's build blueprint
(`creator_cast_member.blueprint.desire`), so no sheet could show them, an
imported or hand-made character never had them, and a rerolled personality
could quietly drop the one paragraph that carried them. Now:

- **Born from the blueprint** at the identity write in `creator-build.ts`
  (`kinks/turn_ons/turn_offs` → the card), editable in the character editor
  (`Into / not into`, `PhraseChips`), round-tripped by `characterToCardInput`,
  and validated by `CharacterCardInputSchema` at every card boundary (editor
  PUT, the cast sheet's card PATCH, birth) — ≤ 12 phrases of ≤ 120 chars each.
- **Shown** by ONE component, `components/characters/desire-chips.tsx`
  (`Into` = kinks ∪ turn-ons, `Not into` = turn-offs), on the chat room's
  character sheet and on the cast card (always visible, not behind "read more").
  Whitelisted deliberately: on an adult platform this is sheet content.
- **Stated to the model as data**: `prompt-composer.ts` emits a
  `"<name>'s desires"` block after the personality, in the STABLE head (same
  cache side as the other card blocks), `Into: …` / `Not into (limits, never
  crossed): …`, templated. Not shrinkable — short and fixed-size. Measured with
  `npm run prompt:ab -- --n 8` on a real turn (DeepSeek V4 Pro via BaseTen):
  0/8 empties, 0/8 leaks, all `finish=stop`.
- **Screened on publish**: `screenableCardText` adds `Into:` / `Not into:`
  lines, so the publish screen judges them with the rest of the card.

Not done here: the import sanitizer (`card-sanitizer.ts`) keeps only SCALAR
extensions, so a re-imported export drops `desire` exactly as it drops
`identity` today; and the public `/c/[id]` page does not render the block yet.
Guards: `character-card.test.ts` (schema + normaliser),
`prompt-composer.desire.test.ts`, `character-sheet.test.tsx`,
`creator-cast.test.tsx`, and `test:creator-build` ("the blueprint's desire
lists ride the desire extension").

### Placeholder repair on the card write path

Creator templates ask the model to emit `{{user}}` / `{{char}}` *literally*, and
`applyTemplating` matches only the exact lower-case form — so a mangled variant
(`{{User}}`, `{{ user }}`, `{user}`, `[user]`) is text that shows up in every
future chat. `placeholderProblems` had caught this offline in the evals for a
while; nothing repaired it at write time. `normalizePlaceholders`
(`templating.ts`) now runs beside `enforceDialogueQuotes` in `creator-build.ts`'s
`applyCardStage`, over `scenario` / `firstMessage` / `messageExample` /
`alternateGreetings`, on the fields a stage actually changed. `MANGLED_PLACEHOLDER`
is the ONE declaration, imported by the evals validator. A **bare** word "User"
with no brackets is left alone — ambiguous in prose, and a wrong rewrite
corrupts the card rather than repairing it.

### Coexistence with `memory-prompts.ts` (Item #6)

`src/lib/memory/memory-prompts.ts` is a separate leaf that owns the **shared render
fragments** used mid-prompt — `renderTranscript`, `previousSummaryBlock`,
`TASK_HEADER`. `prompts/memory.ts` owns the **top-level prose frames** (personas /
system prompts). They complement each other; neither duplicates the other. The
extractor's JSON shape stays **derived from the parser schema**
(`EXTRACTION_SHAPE_HINT` in `entity-extraction.ts`) and is passed into
`buildExtractorSystemPrompt(shapeHint)` — so Item #6's derive-from-parser
guarantee is untouched, and `prompts/memory.ts` holds only the static prose.

### Byte-identical guarantee

This was a pure refactor: every migrated prompt is **byte-identical** on the wire
to its old inline literal. Goldens pin each one:

- extractor `SYSTEM_PROMPT` / `COMBINED_SYSTEM_PROMPT` / `SUMMARISER_PERSONA` —
  `scripts/memory-tests.ts` (item#5 + item#6 blocks)
- composer preamble / style guard / continuity + settings defaults —
  `scripts/context-budget-tests.ts` (item#5 block)
- card-screen wire (fence + policy injection + the pinned/platform-paid flags)
  — `src/lib/characters/card-moderation.test.ts`
- summariser persona seam — `scripts/summariser-persona-tests.ts` (`test:billing`)

## The summariser persona seam

The summariser used to hardcode its system persona while only the *user* turn
(`settings.summaryPrompt`) was configurable. It now flows through the **same
seam**: `settings.summaryPersona` (an `AppSettings` field defaulting to
`SUMMARISER_PERSONA`) → `SummariseArgs.persona` → `resolveSummaryPersona()` in
`summariser.ts`. The default is byte-identical, so the wire **and metering** are
unchanged out of the box (token counts are computed over the same
`promptMessages`). It rides the existing `PUT /api/settings` route — already
`withUser`-guarded + zod-validated — so **no new endpoint** and no migration
(JSONB doc-store).

**The user turn is STYLE ONLY (audit S2).** `settings.summaryPrompt` no longer
carries a length or a preserve list — `DEFAULT_SUMMARY_PROMPT` is now
*"Write the updated summary as terse bullet points, third person, present tense,
no chit-chat."* Length and the preserve-priority order belong to the ONE
budget-driven rule `summariseSlice` prepends (`"Compress to at most ${sumCap}
tokens. Preserve, in priority order: …"`), derived from the live model's token cap
and unconditional since S2. Two "preserve" lists that half-disagreed, plus a fixed
4–8 bullet count fighting the cap, were the pre-S2 state. A user editing the
template can restyle the summary but can no longer contradict its budget.

**Scope limitation:** `summaryPersona` applies to the **two-call** memory path
(`summariser.ts`). The experimental **combined pass** (`memoryCombinedPass`, OFF by
default) produces its summary as a side output of the *extractor* call, so its
running summary is written in the extractor's voice, not the user's persona.
Threading a second persona into that single structured call is deferred to the
combined-pass work (`probe:combined-memory` A/B) — see the note at
`entity-extraction.ts` where `COMBINED_SYSTEM_PROMPT` is selected.

## The moderation policy: file-backed, fail-closed

The hard-block category list (CSAM etc.) is `config/moderation-policy.yaml`, a
file a T&S owner can edit without a TypeScript change. `prompts/moderation-policy.ts`
loads + validates it once (memoized), imitating `char-catalog.ts`'s loud
load-time validation:

- **Fails closed / loud.** A missing, malformed, or **empty** policy **throws** —
  it never yields an empty policy that would classify every card against nothing.
  `card-moderation.ts` loads the policy **before** any classifier call and
  outside its fail-open branch, so a broken safety policy **blocks imports** (the
  import 503s) rather than being swallowed into an ALLOW. Since the F1 fix
  (2026-08-27) that is no longer the only fail-CLOSED case: the card screen fails
  open **only** on a provider infrastructure failure (timeout / 5xx / rate limit /
  dead socket, `isInfraFailure`). A rejected credential, a pin missing from the
  catalog, a missing active prompt row or an unparseable verdict all throw.
- **Default is image-bundled** at `config/` (COPY'd into the container, not the
  mounted `data/` volume), so a fresh deploy always has a valid policy.
- **No-redeploy edits:** point `CHAR_MODERATION_POLICY` at a file on the `data/`
  volume and restart. See `docs/operations/deployment.md` §8.
- `npm run check:env` fails the deploy if the resolved policy is missing/broken.

Instance-global config — not per-user. It respects the strict per-user isolation
invariant (nothing here is keyed by user).

## The task registry (`llm_prompt` store) — runtime-tunable task prompts

The "any DB table for prompts" deferral below predates the prompt-management
program and no longer holds for **tasks**: the managed task family (the
magic-wand generations + the internal pipeline tasks) resolves its prompt text
at runtime from Postgres (`llm_prompt`, seeded from `TASK_DEFS` in
`src/lib/prompts/tasks.ts`, owner-tunable in `/admin/prompts`). Full contract:
`docs/archive/prompt-management/prompt-store.md`. Adding a task = one `LLM_TASKS`
entry + one `TASK_DEFS` def; route, executor, seeding, admin UI, billing, and
rate limiting all derive from the registry (no migration).

> ### Editing `TASK_DEFS` propagates at boot — via `syncPrompts` (2026-08-11)
> Every boot runs **`syncPrompts()`** (`prompt-store.ts`; also `npm run
> prompts:sync`, `--dry-run` to inspect): per task, one advisory-locked
> transaction that
> - **seeds** version 1 active when the task has no rows (the old
>   `seedPromptsIfAbsent` behavior — that function still exists, absent-only,
>   for the test harnesses);
> - **no-ops** when the ACTIVE version's content (template/model/fallbacks,
>   template compared trimmed; `description`/`notes` excluded) already equals
>   the code seed — regardless of who authored it;
> - otherwise **appends** a code-authored version (`created_by NULL`, notes
>   `"code-seed sync"`) and **activates it iff the current active version is
>   also code-authored** (audited as actor `system:prompt-sync`);
> - **HOLDS** when the active version is admin-authored: the code seed stays
>   as an inactive draft, the task is warned at boot ("draft vN already saved —
>   activate or ignore in /admin/prompts"), and the admin's version keeps
>   serving. **Admin edits are never auto-clobbered.**
>
> Every branch is idempotent (re-runs cause zero version churn), so the same
> code deploy converges local, staging, and prod without manual steps — the
> pre-2026-08-11 trap ("I fixed the prompt and nothing changed", which bit prod
> on 2026-07-27 via `IMAGE_PROMPT_FORMAT_RULES`) is closed. Two behavior notes:
> a task with rows but NO active version is *healed* (sync activates the code
> seed — a deliberately-deactivated task does not stay down across a boot), and
> an aborted test run's `created_by NULL` residue rows self-heal back to the
> code seed on the next dev boot.
>
> Prompts are **not** managed by Langfuse (deliberate — see
> `docs/archive/prompt-management/langfuse-integration-plan.md` §0): Postgres is the
> system of record, Langfuse only mirrors run traces, and this sync would work
> identically with Langfuse deleted.

### The call knobs are the registry's, never the user's chat (2026-08-27, audit F2–F5)

A task's model call is parameterised entirely by its `TaskDef` + the catalog model.
It used to inherit the caller's CHAT connection, which meant a strict-JSON contract
could be judged at whatever temperature someone had set for roleplay (0–2) whenever
its pinned model declared no `defaultSampling` — char-concept, char-screen and
char-extract all do, i.e. every JSON task. The four knobs, all in
`src/lib/prompts/task-call.ts` + `callModel`:

- **`TaskDef.temperature` (required).** ~0.8 creative prose, 0.4 image-prompt
  derivation, 0 screens, 0.7–0.9 for the JSON tasks. The managed request is built on
  `DEFAULT_CONNECTION` (`taskConnection`), so `top_p`/penalties are neutral too; a
  BYOK task run keeps the user's key and routing but takes the task's temperature.
  The six DIRECT platform callers (both screens, card screen, creator deal/build,
  studio opener) read the same field instead of a literal — one owner for the value, so a reroll
  through `runTask` samples a stage exactly as its build does.
- **`TaskDef.disableReasoning`.** Set on the schema-bound tasks (measured on glm-5.2:
  thinking off is faster, cheaper and more JSON-reliable). An endpoint may REFUSE it
  — aion-2.0 answers `400 "Reasoning is mandatory"` — so the executor retries that
  ONE case with reasoning back on. The retry is narrow by design (400/422 or a
  "reasoning" message, `rejectsReasoningKnob`): a timeout, 429 or 5xx belongs to the
  fallback chain, not to a second paid attempt. **The parse must stay INSIDE the
  attempt** — a non-ok response is a `Response` until `parseInferenceResponse` turns
  it into a throw, so a retry wrapped around the call alone never sees the 400 it
  exists for (it shipped that way for an hour; `npm run test:task-knobs-live` is what
  caught it and is the only test that can).
- **The reasoning cap stretch** (`reasoningOutputCap`, the twin of
  `providerTimeoutMsFor`). A thinking model bills its chain of thought against the
  same `max_tokens` the answer must fit in, so stretching only the timeout bought a
  reasoning pin more time to hit the identical truncation. The wallet reserve is
  quoted on the stretched cap for the same reason chat's is — and the studio
  free-first-turn grant now DERIVES its headroom from that quote
  (`studio-free-grant.ts`) instead of a hand-measured constant that silently stopped
  covering the turn.
- **Fence stripping.** A wrapping ```` ```json ```` fence is removed before the output
  contract runs (`stripCodeFence`), and the de-fenced text is what the run row, the
  trace and the caller see. Provider structured output never produces a fence, which
  is why only the free-text `runTask` spine ever hit this. `TaskDef.structured` (real
  provider structured output for runTask JSON tasks) remains open — it needs a
  different transport and would break studio reply streaming.

### Trace coverage — every AI path mirrors to the platform (2026-08-23)

Langfuse (when `CHAR_PROMPT_PLATFORM=langfuse`) receives a best-effort trace for
**every** AI generation, not just `runTask` successes. Coverage map:

| Path | Trace name | sessionId | How |
|---|---|---|---|
| `runTask` success **and post-claim failure** | the `LlmTask` | caller-supplied (`studio:<id>`, `build:<memberId>`) | executor mirrors; failures carry `level: ERROR` + `failureCode` |
| Wand outcome (Accept/Regen/Edit) | — | — | `recordTaskOutcome` writes a categorical Langfuse **score** `outcome` (`accepted\|regenerated\|edited\|rejected`) on the run's trace |
| Chat reply | `chat_reply` | `chat:<chatId>` | route's `settleBilling` (one trace per TURN; `servedModel` in metadata records failover). **Cost = usage-log COGS, not the branded charge.** |
| Chat summariser | `chat_summary` | `chat:<chatId>` | `chat-summarisation.ts` beside `recordUsage` |
| Entity extraction | `entity_extraction` | `chat:<chatId>` (groupId = window `refId`) | `meterCall` |
| Studio opener | `studio_opener` | `studio:<id>` | beside `recordInternalTaskUsage` |
| Image screen / publish screen | `image_screen` / `publish_screen` | passed through / — | beside `recordInternalTaskUsage` |
| Creator build stages + deal | `creator_build_*` / `creator_suggestion` | `build:<memberId>` / `deal:<dealId>` | `generateStageOnce` / `generateConcept` |
| Card-import screen | `card_screen` | — | `moderateCardText` (one trace per chunk) |
| Image generation | `image_render` | `studio:<id>` / `build:<memberId>` | `generateImage` — prompt in, image **hash** out (never bytes) |

Rules the map rests on:

- **Every trace carries `userId`** — per-user erasure (R15b) enumerates by it;
  `traceGeneration` (the helper for paths with no `llm_task_run` row, exported
  from `lib/prompts/platform.ts`) makes it required by type. Scores cascade with
  their trace's deletion (proven live in `test:langfuse:retention`).
- **Pre-claim `runTask` failures are NOT traced** (kill switch, invalid vars,
  entitlement, rate limit, reserve fail, duplicate claim): no provider call
  happened; Langfuse is a *generation* mirror — GlitchTip covers those.
- **Probes are metered, not traced**: `/api/connection/test` and the catalog
  health probe write `usage_event` rows (`connection_probe`,
  `catalog_health_probe`) but are not prompt surfaces.
- Trace input/output is clamped by the adapter (`CHAR_LANGFUSE_IO_CLAMP`,
  default 200k chars) so a context-window-sized chat prompt can't blow the
  ingestion limit and silently drop.
- **The static guard** (`test:langfuse` "trace coverage") fails when a file
  calls a raw provider function without tracing or an explicit allowlist entry —
  a future AI call site cannot ship untraced. Privacy posture is unchanged in
  kind (task traces already carried intimate content); volume is larger, and the
  existing retention prune + per-user cascade delete apply to every trace name.

**Multi-stage flows nest as ONE trace tree** (`flowId`/`flowName` on the trace
seam): every stage of a flow emits a child GENERATION OBSERVATION under one
shared flow trace, so the Langfuse trace view renders the whole flow as a
waterfall — click any node for that stage's exact input/output/cost. The flows:

| Flow trace | flowId | Members |
|---|---|---|
| `creator_build` | `creatorCastMember.id` | blueprint + parallel stages + first portrait (render + screen). Resumable across worker leases — later stages join the same tree. Stage metadata carries `ideaId` + `lineageId`. |
| `portrait_batch` | `creatorPortraitBatch.id` | N renders + screens (its OWN tree, not the long-finished build's) |
| `creator_deal` | `creator_deal.id` | N concept cards of one hand (metadata carries `ideaId`) |
| `studio_turn` | `studioTurn.id` | the assistant runTask + each image render + screen — spans the send request AND the per-image requests |
| `chat_turn` | minted uuid per POST | pre-compose summary + reply + post-reply extraction chunks (incl. the combined-pass fallback summary) |
| `memory_extraction` | minted uuid per pass | manual/backfill extraction chunks + refusal escalation |
| `image_generation` | minted uuid | standalone `/api/images`: render + screen |
| `publish_chat` | minted uuid | up to `MAX_SCREEN_CHUNKS` publish_screen calls of one chat publish |

Deliberately FLAT (single call — a flow would be a one-node tree): wand
generations (groupId already chains attempts; the outcome SCORE depends on
flat mode — trace id = run id), studio opener, build section rerolls (session
`build:<memberId>` keeps them beside the build), single-content publish
screens, card-import screens (one per chunk).
>
> **Visibility & deploy gate (2026-08-12):** the boot sync is per-task
> isolated (one failing task can't block the rest from seeding — failures land
> in `SyncResult.errors`) and version numbers are computed across ALL variants
> of a task (`UNIQUE(task, version)` spans variants). Sync errors, HELD tasks,
> and tasks left with no active version report to GlitchTip (scope
> `prompt-sync`) in addition to the boot log. `/api/health` exposes
> `prompts.missing` (task ids with no active row — never template text), and
> `scripts/smoke-release.mjs` FAILS the deploy when it is non-empty: an
> environment can no longer silently serve with an unseeded prompt store.

### Playground + activation gate (2026-08-24)

The `/admin/prompts/[task]` editor carries a **playground**: run the DRAFT
template + model against sample variables BEFORE saving, through the task's real
contracts — variables validated by the registry `variables` schema, the same
fence/clamp render as production, the output judged by the task's `output`
contract. Every task that runs provider **structured output** in production —
the two screens (with an image part), `studio_opener`, `creator_suggestion`,
and the six blueprint-flow `creator_build_*` tasks — runs structured output in
the playground too (`STRUCTURED_SCHEMAS` in `playground.ts`, incl. the creator
flows' reasoning-off-first retry), because a plain text call makes chat-mode
models wrap JSON in ``` fences that structured output never produces — failing
prompts that are fine in prod (seen live 2026-08-26, blueprint on glm-5.2).
**Two of those six are not JSON on the wire** (2026-10-04):
`creator_build_opening` and `creator_build_greetings` answer in plain text cut
by `=== NAME ===` marker lines (`TaskDef.textParse` →
`markedTextGenerateWithModel`), parsed into the same object the schema judges.
An opener is full of `"`, and JSON ends a string on it: the fallback model
closed the string before the first spoken line 2 times in 3, the quote gate
then rejected the stub, and ~1 build in 7 dead-ended on Retry. Replayed on that
day's failed inputs: pin 31/32 → 48/48, fallback 9/32 → 46/48 (Alibaba
excluded — it cuts explicit openers mid-sentence, `finish_reason: other`, in
either format). The task's canonical output is still that object's JSON, so
`output`, this playground and the evals did not change; the parsers also read
the old JSON reply, because a HELD admin-edited prompt row can still ask for it.
Measurement + rationale: `markedSections` in `characters/creator-schema.ts`.
Everything else (studio_turn, the reroll tasks, the wands) is plain text in
prod and tested as plain text. Each result card shows pass/fail with
the zod issues, cost, latency, provider + served backend model, and token
counts; selecting extra models fires one test per model for side-by-side
comparison. Server side: `src/lib/prompts/playground.ts`, route
`POST /api/admin/prompts/[task]/test` (withAdmin), rate-limited via the shared
`llm_task` bucket.

- **Money rule:** playground calls run ONLY on the dedicated
  **`CHAR_PROMPT_TEST_API_KEY`** env credential — never the catalog production
  key; unset ⇒ the run fails loud (`no_test_key`). Spend is platform-paid,
  recorded as `usage_event` `task='prompt_playground'` (kind `task`, no
  dedupKey, so `platform-cogs-watch` still counts it) and broken out as
  "prompt-test cost" on `/admin/analytics`.
- **Activation gate (server-enforced in `activateVersion`):** an
  admin-authored, never-live version activates only if an
  `llm_prompt_test_run` row with `passed = true` matches its exact
  `sha256(template)` + model. Exempt: any version with a prior
  activate/rollback audit entry (an incident rollback is never blocked) and
  the code-shipped seed (`created_by IS NULL`).
- **Sample data:** canned per-task fixtures
  (`src/lib/prompts/playground-samples.ts`, drift-guarded by
  `playground-samples.test.ts`), hand-editing, or replaying a real run —
  `llm_task_run.variables` (jsonb, written by `runTask` since 2026-08-24)
  rides the R15 audit-logged runs reveal. `image_screen` tests take an image:
  a recent `generated_image` (picker `GET /api/admin/prompts/images`, logged
  as a `view_runs` access) or an upload.

Suites: `test:playground` (gate + recording + refusals), `test:prompt-admin`
(gate wired into the activate flow).

**Flow playground (slice 2, 2026-08-24).** `/admin/prompts/flows` runs a whole
multi-stage pipeline end-to-end on SAVED prompt versions, twice with the same
inputs — a **baseline** arm on each task's ACTIVE version and an **edited** arm
on its LATEST version — so an edit to one stage's prompt shows its effect on
every stage after it (per-stage side-by-side cards + line diffs + cost/latency
deltas; a fixed stochasticity note reminds that generation is sampled). Three
flows: **creator build** (blueprint → the 5 parallel expansions, with
`blueprintDriftWarnings` as a cross-stage consistency judge), **image chain**
(prompt-derivation → optional REAL render → `image_screen` on the rendered
bytes), **studio conversation** (scripted `studio_turn` sequence threading its
own history/strikes). Server: `src/lib/prompts/flow-playground.ts` — every LLM
stage goes through `runPlaygroundTest` (test key, `prompt_playground` usage
marking, traces nested under one `flowId`, AND the `llm_prompt_test_run` gate
evidence — one passing flow run unlocks activation for every stage it
exercised). The run row (`llm_flow_run`) IS the job: the POST kicks a detached
executor, the client polls `GET /api/admin/prompts/flows/[id]`; a row
`running` past 15 min reads as failed-stale (no lease/retry — admin tool). One
run at a time per admin; one rate-limit charge per run. **Image renders are
the one call with no test-key seam**: they spend the real image-catalog
credential (`renderImage`, bytes only — never a `generated_image` row, the
test image rides the run row as a data-URL), are opt-in per run with the cost
shown, and are recorded under the same `prompt_playground` usage marker.
Production orchestrators are deliberately not reused (they entangle
wallet/lease/session state); the flow sequencing is re-implemented (~30 lines
per flow) and the fake seams (`CHAR_FAKE_INFERENCE` + canned per-task JSON
outputs in `playground.ts`, `CHAR_FAKE_IMAGE`) cover dev/CI. Suite:
`test:flow-playground`. Each flow's **stage sequence is declared ONCE** —
`flowStagePlan` in `lib/validators.ts` (with `flowInputsSchema`, client-safe) —
and both halves derive from it: the executor's task list/canonical ordering,
and the UI, which renders the full plan up front (a stage strip in the form,
and per-stage queued / running… / passed / failed / skipped states while a run
is polling, matched by task occurrence since the creator wave flushes stages in
completion order).

### Tuning workflow — local edits → staging/prod via CI/CD

**Code (`TASK_DEFS`) is the source of truth.** `/admin/prompts` edits are
per-environment: they live only in that env's DB, and `syncPrompts` HOLDs
rather than propagates them. To promote local tuning:

1. Iterate in local `/admin/prompts` (or edit `tasks.ts` directly).
2. `npm run prompts:export` — prints, per admin-tuned task, a unified diff of
   your active version vs. the code seed (plus model/fallback deltas).
3. Re-express the change in `TASK_DEFS` (`src/lib/prompts/tasks.ts`) — mind
   the shared fragments (`CANON_RULE`, `closing()`, `IMAGE_PROMPT_*_RULES`):
   edit the composed source, don't paste the rendered text over it.
4. `npm run prompts:sync -- --dry-run` — the tuned task should now report as
   a **no-op** (your local admin version matches the new code seed).
5. Push. Staging auto-deploys; boot sync appends + activates the new version
   in every env (or HOLDs where that env's admin diverged — reported to
   GlitchTip), and the release smoke verifies no task is left without an
   active prompt.

Two task classes:

- **User-invocable** (the default): metered to the caller through `runTask`
  (`/api/tasks/generations`), surfaced by `generate-wand.tsx`. Includes the
  character-field family and the slice-2b image prompt-derivation pair
  **`image_prompt_from_character`** / **`image_prompt_from_persona`** (card or
  persona → an image-generation prompt in the chosen image model's format —
  the format/hint variables come from the image catalog, trusted; the card/
  persona fields are fenced untrusted data).
- **`internal: true`** tasks are executed by a dedicated server flow and are
  REJECTED by `/api/tasks/generations` (400): their cost is platform-paid and
  their inputs are server-assembled. The screens are the archetype —
  **`image_screen`** (community §10.1): the multimodal screen-at-generation gate in
  `src/lib/images/screen.ts` — provider structured output against
  `imageScreenResultSchema`, model pinned by the active prompt row (seed:
  `char-screen`), FAIL-CLOSED on any failure. Its verdict + `explicit` flag land
  on `generated_image`; the screen call is never metered to the user.
  Two policy facts that are CODE, not template: the schema's **`minor`** boolean
  is the only thing that blocks (any other `refuse` is downgraded to `flag` and
  delivered — `generate.ts`), and the whole screen is gated on
  **`CHAR_IMAGE_SCREEN`, default off**. Keeping the block/deliver decision out
  of the template is the same rule as `userSelectable`/`byok`: the prompt is
  admin-editable, so it may describe judgement but never enforce it.
  The text screens follow the same shape: **`publish_screen`** (everything going
  public) and **`card_screen`** (every character-card import — audit F1,
  2026-08-27). Both are pinned to `char-screen` on the platform credential and
  inject the same `moderation-policy.yaml` categories as a trusted `policy`
  variable. `card_screen` is the one screen that is NOT wholly fail-closed: a
  provider outage lets the private import through (`isInfraFailure` —
  timeout/5xx/429/dead socket only), because taking imports offline during a
  provider blip is worse than a private card going unscreened. Every other
  failure — including a rejected credential, which is what the pre-F1 code
  silently allowed on — blocks the import.

### `IMAGE_SUBJECT_RULE` — every image prompt opens on its subject (2026-08-27)

One shared string in `tasks.ts`, used by the three `image_prompt_from_*` tasks
(inside `IMAGE_PROMPT_CONTENT_RULES`) **and** by `studio_turn`'s image-prompt
rules. It requires the prompt to START with the subject: for `booru`, a count
glued to the subject noun (`1girl` / `1boy` / `1woman` / `1man` / `1person` —
spelled out as a closed set, because a live model wrote `1 man` when the rule
only gave examples) followed by an adult-age tag; for `prose`, the same thing in
words. Gender comes from the card's stated gender/pronouns and is never omitted.

Why it is load-bearing: an image checkpoint weights the opening tokens far above
the rest, so a prompt that never names the subject lets the checkpoint's own bias
pick the gender AND the age — the "female character rendered male" symptom, and a
quiet 18+ risk. Audit finding I1
(`docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md` §2.5).

Three things enforce it beyond the prompt text:

- **`subjectTag()` in `characters/creator-build.ts`** derives the same opening
  DETERMINISTICALLY (no LLM) from the blueprint's pronouns for the creator's
  first portrait, and is **format-aware** — the count tag is booru vocabulary, and
  the standard tier (every new character's default) is a prose photoreal
  checkpoint. First pronoun token wins, so `she/they` is `1girl`; anything
  unmapped stays genderless but still says `adult`.
- **`booruSubjectTag()` in `scripts/evals/validators.ts`** — the pure Layer-1
  grader (`npm run test:evals`); `test:creator-build` asserts the real build's
  stored render prompt.
- **`npm run probe:image-subject`** — the gated live probe (real models, real
  render, small spend). `--no-render` runs the text half only, for when the one
  image backend is down.

Known gap: several catalog rows end their `qualityPrefix` with `mature female`,
which lands AHEAD of this subject tag in the provider request. The probe WARNs
when the resolved model has it.

The large **chat-composition** prompts below are unchanged — they stay
const-modules under `src/lib/prompts/`, not registry tasks.

## Task→model bindings + BYOK (task→model→route, 2026-08-16)

A task's model is resolved through ONE chain (`src/lib/prompts/task-binding.ts`):
**user binding → admin pin → the pin's fallbacks** — a stale binding DEGRADES to
the pin, never breaks a pipeline. Two CODE-ONLY `TaskDef` flags gate it (they
decide whether the executor may skip the wallet, so they are security policy,
never admin/DB-editable; the committed snapshot in `task-model-pins.test.ts`
makes any change a visible diff):

- **`userSelectable`** — the task reads `AppSettings.taskBindings[task]`
  (a `{source, model}` ref, same shape as chat's connection; written ONLY by
  `PUT /api/tasks/[task]/binding`, which validates task name + eligibility). Eligibility
  is DERIVED, never a parallel list: per-token tasks offer the public chat menu
  (enabled + showToUsers); `creator_suggestion` offers `SUGGESTION_MODEL_IDS`
  (the bound model id is frozen on the `creator_deal` row at enqueue). A dealt
  card is charged cost-plus (`managedChargeMicro`) since 2026-09-17 (cast-page
  audit B13); its hold and "est." come from `dealCardQuote`
  (`characters/creator-deal-price.ts`).
- **`byok`** — the binding may point at the user's OWN provider key: `runTask`
  then skips entitlement/reserve/settle entirely (zero wallet rows by
  construction) while the render, output cap, output contract, claim idempotency
  and failure classification all still run. The call goes through
  `callModelByok` (the summariser's proven shape — user's connection + stored
  secret, NO managed routing pin, no failover). Run rows carry the
  `byok:<source>/<model>` prefix and a NULL `costMicro`; usage rows carry the
  user's provider and no credential.

**Invariant: internal tasks never resolve through user bindings or BYOK** —
"generation may be BYOK; judgment never." The card-import screen was the one
violation (it ran on `settings.connection`, so a BYOK user's own model judged
their own import, and the managed cohort's screen 401'd into a fail-open ALLOW);
audit F1 closed it on 2026-08-27 by making it the internal `card_screen` task.
Enforced at three layers, all routed
through `task-binding.ts`: the binding API (400), the resolver (non-selectable
tasks never read the map), and the creator deal flow (which bypasses `runTask`
and does its own resolve at enqueue). Per-serve attribution lands on every
`usage_event` row (`task`, `served_model`, `served_credential` — which real
backend answered, through which credential); `/api/health` reports
`prompts.ineligible` when a screen pin lacks vision+structuredOutput, and
`check:catalog` validates the code-shipped seed pins against the deploy's YAML.

## Deliberately deferred (audit "Optional, larger")

- **Per-tenant / A-B prompt overrides** and any **DB table for prompts** —
  *for the chat-composition prompt surface*. (Tasks got their DB store above;
  the composer/memory/moderation prompts remain const modules by design.)
- ~~**`card-moderation.ts`'s `parseVerdict`** stays a hand-rolled parser.~~
  **Gone (2026-08-27, audit F1):** card moderation is the registry task
  `card_screen` and uses provider structured output against
  `cardScreenResultSchema`, like the other two screens — there is no hand-rolled
  parser left to defer.
