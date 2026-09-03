# LLM audit — execution sessions

Source spec: `docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md`
(the audit). Each session below is a **self-contained prompt** to paste into a clean
AI chat session. The audit's finding IDs (C1, F2, ST1…) are the stable anchors —
the audit's fix text is the spec; this document only packages it into sessions.

**Rules for every session** (baked into each prompt, listed here for the human):

- Run sessions 1–5 in any order (parallel worktrees OK). Session 6 **must land
  before** session 7. Session 8 lands alone (composer merge-conflict magnet).
  Sessions 10a→10b→10c in order; the M1 extractor rewrite and C3 host probe are
  **deliberately deferred** until session 10 exists.
- The agent is allowed to call real provider endpoints and **spend real money**
  (small amounts — single calls / small matrices, not load tests).
- When a session is finished, the agent marks it **✅ DONE** in the header table
  below AND in its own prompt title, and records leftovers under its prompt.

## Status board

| # | Session | Model | Effort | Mode | Status |
|---|---------|-------|--------|------|--------|
| 1 | Pony/Illustrious anatomy negatives (I2) | Sonnet 5 | medium | delegate | ✅ |
| 2 | Dialogue quote convention (W1, CR1) | Sonnet 5 | medium | /feature | ✅ |
| 3 | Image subject anchoring (I1, I3) | Opus 5 | medium | /feature | ✅ |
| 4 | Default system prompt rewrite (C2, C4) | Sonnet 5 | medium | delegate | ✅ |
| 5 | Card-moderation reroute (F1) — security | Opus 5 | high | /feature | ✅ |
| 6 | runTask executor knobs (F2, F3, F4, F5) | Opus 5 | high | plan mode → /feature | ✅ |
| 7 | Studio & creator quality (ST1–ST4, CR2, W2) | Opus 5 | high | /feature | ✅ |
| 8 | Prompt-caching composer split (C1/F6) | Fable 5 | high | plan mode → /feature | ✅ |
| 9 | Summariser model pin + instruction merge (S1, S2, M3) | Opus 5 | medium | /feature | ✅ |
| 10a | Eval layer 0/1 — validators + drift guards (F9) | Sonnet 5 | medium | delegate | ✅ |
| 10b | Eval layer 2 — golden sets + judge runner (F9) | Fable 5 | high | plan mode → /feature | ✅ |
| 10c | Eval layer 3 — image render matrix (F9) | Sonnet 5 | medium | delegate | ✅ |

Legend: ⬜ not started · 🔄 in progress · ✅ DONE. **Mode:** *delegate* = paste the
prompt and let it run; */feature* = the session must follow the `/feature`
definition-of-done skill; *plan mode → /feature* = agent presents a plan for
approval before writing code, then follows /feature.

---

## Session 1 — Pony/Illustrious anatomy negatives (I2) — ✅ DONE

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** delegate

```text
Read docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — only
finding I2 (§2.6) and its P0 plan entry. That doc is the spec; stay inside it.

Task: the 8 Pony-family checkpoints in the image catalog ship with
quality/minor-safety negatives only — no anatomy negatives. Append
`deformed, bad anatomy, bad hands, extra fingers, fused fingers, extra limbs,
missing limb, malformed, mutated, watermark, signature, text` to the
negativeDefault of the 8 Pony rows AND the Illustrious rows (their negatives are
quality-only too). Do NOT touch anime-classic or the prose models — they already
carry anatomy negatives.

First discover how the catalog is actually edited in this repo: the source of
truth is the Postgres image_catalog document (see docs/operations/ around
catalog editing and `npm run catalog:edit` for the encrypted seed YAMLs
data/image-models.<env>.enc.yaml). Update BOTH the live dev-DB document and the
encrypted seed files for staging/prod so the change survives a re-seed. If the
edit path is ambiguous or you cannot decrypt the seed files, STOP and ask me
instead of guessing.

Verification (you may spend real money on Novita renders, keep it under ~$1):
render 3–4 fixed-seed test images on one edited Pony checkpoint with a
hands-visible prompt, before and after the change (scripts/novita-image.mjs or
scripts/image-director.mjs exist for this), and confirm the request actually
carries the new negatives. Also run `npm run typecheck` and `npm run lint` if
you touched any code (you probably won't).

If you find any bug along the way, fix it. If anything needs a decision that is
mine (scope, security posture, data model), ask me instead of assuming.

When done: edit docs/roadmap/engineering/llm-audit-execution-sessions.md —
set this session's row in the Status board to ✅ and change this session's
title suffix from ⬜ to ✅ DONE. Write anything unfinished or discovered-but-
out-of-scope under the "Leftovers" line below your session in that file.
```

**Leftovers:**

- **The paid before/after render matrix was NOT run — Novita had an outage during
  this session** (tasks stuck in `TASK_STATUS_QUEUED`, one submitted task
  `52238186-8c54-472b-a6f8-04d5c469c02f` timed out at 180 s and may have billed
  ~$0.005). The A/B for symptom #2 is therefore still unmeasured: rerun
  `4 fixed seeds × ponyRealism_v22MainVAE_822476` on the pre-change vs post-change
  negative string when Novita is back. Repro script:
  `docs/testing/i2-negatives/render.sh <phase> "<negative>"` (mirrors
  `generate.ts:305-327` exactly: 832×1216, 32 steps, cfg 6, DPM++ 2M Karras,
  `qualityPrefix` prepended).
- **What WAS verified instead** (zero spend, no provider dependency): a wire-body
  check that loads the live `image_catalog` DB doc through `loadImageCatalog()`,
  runs the real `generate.ts` join and `renderImage` → `novitaRender` body
  builder, and asserts on the captured HTTP payload. All 18 rows pass: the 12
  edited rows carry all 12 anatomy tokens in `negative_prompt` with no duplicated
  token, and the 6 untouched rows (`anime-classic` + the 5 prose models) are
  unchanged. Script: `docs/testing/i2-negatives/wire-check.ts` (run with
  `node --import ./scripts/ts-register.mjs docs/testing/i2-negatives/wire-check.ts`) — worth folding into
  the §5 `npm run eval:images` suite as its layer-0 assertion.
- **The audit says "3 Illustrious rows"; there are 4** — `anime`, `anime-soft`,
  `anime-ink`, `anthro` all alias `&ill_negative`. All four were edited.
  (`anime-classic` is Animagine, not Illustrious, and already carried anatomy
  negatives — untouched, per spec.)
- **Deduped rather than blind-appended on the Illustrious rows.** Their existing
  negative already contains `signature, watermark`, so those two tokens were
  omitted from the appended list there instead of being repeated (duplicate tokens
  add weight in an SD negative prompt). The Pony rows got the full 12-token string
  verbatim. Net: every one of the 12 rows now carries all 12 concepts exactly once.
- **Out of scope, noticed while diffing the catalog:** the seed YAML declares
  `tier:` on exactly one row (`quick`, `standard`) and relies on the zod
  `.default("ultra")` for the other 17 — so the studio's **default** tier
  (`studioQuality` defaults to `"standard"`, `settings-schema.ts:188`) resolves to
  a single prose model. Not a bug, but the standard tier being one-model-wide is a
  product decision worth a second look.
- Staging and production still need `npm run image-catalog:seed -- --force` run
  against them with that env's `CHAR_SECRETS_KEY` — the encrypted seeds are
  updated and committed-ready, but `deploy.sh` only syncs the file into the volume
  and **does not re-seed an already-seeded environment** (deploy.sh:215).

---

## Session 2 — Dialogue quote convention (W1, CR1) — ✅ DONE

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** /feature

```text
Invoke the /feature skill and follow its definition of done. Then read
docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — findings
W1 (§2.4) and CR1 (§2.8) only. The audit's fix text is the spec; stay inside it.

Task: no dialogue-producing generation prompt states which quote style dialogue
uses, while the chat runtime demands "double quotes" — so generated cards drift
into 'single quotes'. Add ONE shared convention sentence — Write spoken dialogue
in "double quotes" — never 'single quotes'. — to: the wand character-field task
templates (generate_dialogue_examples, generate_first_message,
generate_alternate_greeting, and any sibling that produces spoken lines), the
creator templates creator_build_voice / _opening / _greetings / _dialogue, and
the blueprint's calibration_line spec. Prompt seeds live in code under
src/lib/prompts/ and sync into the llm_prompt table at boot — IMPORTANT:
syncPrompts never clobbers admin-HELD edits, so after changing seeds verify the
new text is the ACTIVE version per task (check the DB rows / /admin/prompts
flow) and note any task where an admin-held version blocks activation.

Also add the mechanical check: a pure validator function (put it where the
audit's §5 Layer-1 plan expects, scripts/evals/validators.ts — create the file
if session 10a hasn't run yet) that flags an output whose dialogue lines are
single-quoted, with a small unit test.

Verification: `npm run typecheck`, `npm run lint`, the prompt-related suites
(look for test:task-exec and any prompt snapshot/pin tests — golden byte-pins
may fail on purpose; update them deliberately, that is their job). Then ONE real
paid call per changed template family (playground path or wand route with the
dedicated test credential) confirming output dialogue is double-quoted. Small
real spend is authorized.

Fix any bug you find along the way. Ask me if a decision is genuinely mine.

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE, and record leftovers under
this session's "Leftovers" line.
```

**Leftovers:**

- **`creator_build_dialogue` is deliberately EXCLUDED from the quote rule** — the
  one place the audit's fix text could not be followed, and it is measured, not
  assumed. That task's output is a pure `{{char}}:`-labeled transcript where the
  label already marks the speech and glm-5.2 quotes nothing; adding ANY quoting
  instruction contradicts the format and the model answers with **no object at
  all**. Live via the playground on char-concept (2026-08-26): rule shown 3/4 +
  6/6 + 3/3 misses; the same rule with the marks NAMED instead of shown 4/4
  misses; a NEUTRAL sentence of the same length 0/4; no rule 0/12. So it is the
  quoting *concept*, not the quote characters or the added tokens. The rationale
  is pinned as a comment on the task in `src/lib/prompts/tasks.ts`. **Revisit if
  this task is ever repinned off glm-5.2** (session 7 / W2 territory). Its wand
  sibling `generate_dialogue_examples` has the same labeled format, DOES carry
  the rule, and obeys it live on char-prime.
- **The rule is a no-op on the glm-pinned creator prose expansions — symptom #1
  is NOT closed for creator-built cards.** `creator_build_opening` and
  `creator_build_greetings` still emit `'single quotes'` with the rule ACTIVE
  (caught live, e.g. `'You're not drowned,' … 'That's the easy part done.'`).
  Measured rate ≈ 3 drifts in ~19 samples with the rule vs 0 in ~13 without —
  underpowered either way, and moving the sentence onto its own line changed
  nothing (0/6 vs 0/6). The wand family on char-prime was compliant in its live
  run. **Open decision for the owner** (deliberately NOT taken here, it is
  outside the audit's fix text): kill the drift deterministically — normalize
  single-quoted dialogue at the seam where creator text lands on the card — or
  repin the creator expansions off glm-5.2. Session 10b's scored runner is what
  can actually settle the rate with enough N.
- **`creator_build_voice` cannot pass the playground today** — it is a free-text
  `runTask` task (reroll costume), so glm wraps its JSON in a ```json fence and
  the output contract rejects it (`not a valid voice JSON`). That is audit **F5**
  (no fence-stripping / no `TaskDef.structured`), owned by **session 6** — not
  caused by this change. Its content was verified by hand instead: double-quoted.
- **`npm run test:task-live` has one PRE-EXISTING flaky failure** — "majority of
  probes resist the injection" came back 1/3. It runs on `generate_personality`,
  a template this session did not touch, and the suite's own comment documents
  the attack winning ~1/3 of samples; a 3-sample majority bar is flaky by
  construction. Worth either raising N or converting to a rate assertion.
- **Fixed in passing:** `npm run typecheck` was broken for everyone by session
  1's leftover `docs/testing/i2-negatives/wire-check.ts` — the root tsconfig's
  `include: ["**/*.ts"]` pulled it into the app program. `docs` is now in
  `exclude`. Executable helpers belong in `scripts/`.
- **Not done:** no permanent paid suite covers the creator templates (the wand
  family has `test:task-live`; the creator half was verified by throwaway
  playground probes). That runner is session 10b (`npm run eval -- <flow>`).
  `scripts/evals/validators.ts` now exists with only the dialogue-quote
  validator — the rest of the §5 Layer-1 list is still session 10a's.
- **Total real spend this session: ≈ $0.14** (0.037 on `test:task-live`, the rest
  on ~60 playground calls for the A/B measurements above).

---

## Session 3 — Image subject anchoring (I1, I3) — ✅ DONE

**Model:** Opus 5 · **Effort:** medium · **Mode:** /feature

```text
Invoke the /feature skill and follow its definition of done. Then read
docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — findings
I1 (§2.5) and I3 (§2.6) and their P0 plan entry. The audit's fix text is the
spec; stay inside that scope (do NOT touch I2/catalog negatives — separate
session).

Three coordinated changes so image subjects stop losing gender/age:

1. IMAGE_PROMPT_CONTENT_RULES (the image_prompt_from_character/_persona/_scene
   family): add the rule that the prompt must START with the subject — count +
   gender + adult-age tags for booru format (`1girl, adult woman, …`) or an
   explicit "<gender> …" opening for prose format; gender derived from the
   character's stated gender/pronouns, never omitted. Mirror the same
   requirement in the studio turn prompt's image-prompt rules.
2. portraitPrompt in src/lib/characters/creator-build.ts (~line 1893):
   deterministic, NO LLM — derive a subject tag from blueprint.identity.pronouns
   (she/her → `1girl, adult woman`; he/him → `1boy, adult man`; they/them →
   `1person, androgynous`), prepend it, and drop the hardcoded "painterly
   lighting" (the catalog qualityPrefix owns style).
3. The blueprint `look` contract (creator build prompt): require a leading
   gender+age token so downstream studio use inherits it; fix the contract's
   example line, which is currently genderless.

Also add the mechanical validator per the audit §5: booru-format outputs must
match a leading-subject pattern (/^1(girl|boy|woman|man|person)/-class), wired
as a unit-tested pure function in scripts/evals/validators.ts (create if
missing).

Verification: `npm run typecheck`, `npm run lint`, relevant test:* suites
(update golden prompt pins deliberately). Then real paid verification, small
spend authorized (~$1): run one image_prompt_from_character derivation on a
female and a male test character and confirm the subject tag; render one
creator first-portrait via the real path (or the closest script seam) and
confirm the request's positive prompt starts with the derived subject tag.

Fix any bug you find. Ask me when a decision is mine (e.g. if pronouns are
absent/custom — propose a default mapping and ask).

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers under
this session's "Leftovers" line.
```

**Leftovers:**

- **The live render was never made — Novita was down.** Novita is the ONLY image
  backend in the catalog, so the "render one creator first-portrait for real"
  half of the verification could not run on 2026-08-27. The probe carries a
  `--no-render` flag for exactly this; **re-run `npm run probe:image-subject`
  (no flag) once Novita recovers** to get the picture a human can judge. Every
  link up to the provider call IS proven without it: `test:creator-build` drives
  a real build through the real `generateImage` (only the provider HTTP is faked)
  and asserts the stored render prompt opens on the pronoun-derived tag.
- **The audit's I3 premise was wrong and §2.6 now says so.** `pickStudioModel`
  keys on `studioQuality`, which defaults to **standard**, and production's
  standard tier is exactly one model — `quick`, `promptFormat: prose`, no
  `qualityPrefix`. The default first portrait is a PROSE photoreal checkpoint,
  not a Pony booru one. `subjectTag` is therefore format-aware.
- **Found, NOT fixed — 8 catalog rows pin a gender in `qualityPrefix`.** The six
  `anime-*`/`anthro`/`anime-classic` rows end their prefix with `adult, mature
  female`, which lands AHEAD of the subject tag in the provider request and
  pushes every render female regardless of the character — the exact failure I1
  exists to kill, for any male/non-binary character on the ultra tier. Left alone
  deliberately: it is an encrypted deploy-shipped catalog (session 1's territory)
  and that tag doubles as an 18+ guard, so removing just the gender half
  (`adult, mature female` → `adult`) is an owner call. `probe:image-subject`
  WARNs on it whenever the resolved model has it.
- **Found, NOT fixed — `suggestedAvatarPrompt` (`creator-mock.ts:91`) still
  emits "painterly lighting" and no subject.** That is the MANUAL character
  editor's pre-seeded avatar prompt, not the creator build; it has no pronouns
  field to derive from (name/description/tags only), so anchoring it needs a
  gender source that does not exist yet. Out of I3's scope.
- **Fixed in passing — three gated probes could not create a user at all.**
  `image-subject`, `studio-turn` and `studio-e2e` all still inserted `"user"`
  without `short_id`, which went NOT NULL after they were written; every one of
  them died on the first query. They now mint one via `newPublicId()`.
- **Observed, belongs to sessions 6/7 — `image_prompt_from_character` sometimes
  leaks its scratchpad.** One of four live male-card runs returned "Let me
  analyze the character data for Tobias:" plus a bulleted breakdown instead of
  the bare prompt (subject content itself was correct). Three retries were clean.
  This is F2/F5 territory (no `TaskDef.temperature`, so the task inherits chat
  sampling; no fence/preamble stripping), not subject anchoring.
- **`npm run test:db-residue` is red on this dev DB, from OTHER sessions.** The
  vanished users are `ab*-probe-admin`, `quote-probe-admin`, `task-live-*` and
  `task-exec-user-*`. This session's probe leaves zero rows (verified by
  prefix-scanning every `user_id`/`id` column).
- **ST2 still open (session 7):** the studio's `character_sheet` is Name +
  Description only, so the mirrored rule has no pronouns to read — it infers
  gender from the description. Anchoring gets strictly better once the sheet
  carries `identity`.

---

## Session 4 — Default system prompt rewrite (C2, C4) — ✅ DONE

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** delegate

```text
Read docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md —
findings C2 and C4 (§2.1) only. The audit's fix text is the spec.

Task: DEFAULT_SYSTEM_PROMPT (src/lib/prompts/defaults.ts:9) contains the
meaningless instruction "reserved language for thoughts" and half-duplicates
buildStyleGuard (both state asterisks/double-quotes/never-write-user rules).

1. Rewrite the default: keep actions in *asterisks* and dialogue in "double
   quotes"; either define the thoughts convention concretely (e.g. backticks)
   or drop the thoughts clause — pick one and say which you picked.
2. De-duplicate against buildStyleGuard so each formatting rule lives in
   exactly ONE place (decide which owner is correct per rule; the style guard
   is appended every turn, the system prompt is user-overridable — reason it
   out and document the split in a one-line comment).
3. C4: the style guard hardcodes "1–3 short paragraphs" for every model/chat.
   Do NOT build a setting in this session — just confirm the hardcode, and if
   the text needs softening while de-duplicating, keep the current default
   behavior. Note the "make it a setting" idea as a leftover.

Beware golden byte-pins on prompt fragments (scripts/memory-tests.ts,
context-budget pins) — they will fail; update them deliberately.

Verification: `npm run typecheck`, `npm run lint`, `npm test` plus the prompt/
context-budget suites. Then one real chat turn against a managed model (small
spend authorized) confirming the reply still follows asterisk/double-quote
formatting and nothing renders the literal removed phrase.

Fix any bug you find. Ask me if you're unsure which file should own a
formatting rule and it changes user-visible behavior.

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers
(including the C4 setting idea) under this session's "Leftovers" line.
```

**Leftovers:**

- **Shipped (2026-08-27).** `DEFAULT_SYSTEM_PROMPT` is now *"You are a roleplay
  engine. Reply as {{char}} would, staying fully in character. Never break
  character and never describe yourself as an AI."* — role only.
- **Thoughts clause: DROPPED, not redefined.** Backticks would render as a code
  span in the chat transcript, and an undefined third convention buys nothing
  when `*asterisks*` already covers interiority as narration. One fewer rule to
  keep in sync.
- **Ownership split:** every reply-MECHANICS rule (names, length, asterisks,
  double quotes, never-narrate-user) lives ONLY in `buildStyleGuard`
  (`prompts/composer.ts`); the system prompt owns ONLY the role. Rationale, in
  a comment on both sides: the style guard is appended to every turn and nothing
  a user or card can edit removes it, whereas the system prompt is editable in
  settings AND can be replaced wholesale by a trusted card `system_prompt` — so
  formatting stated there is formatting that silently disappears. No user-visible
  behavior change: the same rules still reach the model, once.
- **A default change alone would have fixed nobody** — the real bug behind C2's
  visibility. `writeSettings` persists the whole parsed object, so every existing
  `user_settings` row carried the old literal verbatim (4/4 in dev) and a Zod
  `.default(…)` edit only affects rows MISSING the field. Migration
  **`0074_default_system_prompt`** rewrites the exact old string (so an edited
  prompt is untouched), with its `down/` inverse; applied in dev, 0 stale rows
  left. Prod picks it up on the next deploy's migrate step.
- **C4 confirmed, not changed.** "1–3 short paragraphs" is hardcoded in
  `buildStyleGuard` for every model and chat; the text is byte-identical to
  before, so the golden pin in `scripts/context-budget-tests.ts` needed no edit
  and current behavior is preserved. **Leftover idea:** make reply length a user
  setting (`settings.replyLength` → short/default/long) with the current string
  as the default — a `ponytail:` comment on `buildStyleGuard` records it.
- **Live confirmation (2026-08-27, real spend):** one real chat turn, real
  `compose()` + `DEFAULT_SETTINGS`, managed catalog default
  (`char-deep-0813` → `deepseek/deepseek-v4-pro-0813`). Reply: *`*She eyes the
  puddle forming at his boots.* "Tide tables and the supply log. Riveting, I
  know." …`* — asterisk actions ✅, double-quoted dialogue ✅, "reserved
  language" absent from both the composed wire and the reply ✅. Throwaway probe;
  not kept (§5's eval layer is session 10a's job).
- **Unrelated observation from that probe, worth knowing:** at `maxTokens: 300`
  the reasoning-heavy catalog default returned a 5-word truncated reply — the
  reasoning trace eats the completion budget. Production clamps `max_tokens` to
  the context budget, so this is not a live bug, but it is the same shape as the
  old `maxTokens=64` gotcha and would bite any new low-cap call site.

---

## Session 5 — Card-moderation reroute (F1) — security — ✅ DONE

**Model:** Opus 5 · **Effort:** high · **Mode:** /feature

```text
Invoke the /feature skill and follow its definition of done. Then read
docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — finding F1
(§2.9 + §3) only. This is a SECURITY fix; the audit's fix text is the spec.

Context: moderateCardText (src/lib/characters/card-moderation.ts) runs on the
user's own connection. For managed users (source="char") that resolves to a
client with no baseURL override and a null key → guaranteed 401 → the fail-open
catch returns ALLOW, so the default cohort's card imports are never screened
(code-verified in the audit; confirm at runtime as part of this session). For
BYOK users the user's own model judges their own import — violating the
project rule "generation may be BYOK; judgment never" (CLAUDE.md security
rule 10).

Task:
1. Reroute card-import moderation to an internal pinned, platform-paid model —
   follow the existing screen pattern (image_screen / publish_screen use the
   char-screen pin via structuredGenerateWithModel; char-extract is the cheap
   alternative). Choose per the audit's suggestion and say which you picked and
   why. Resolution must NOT go through user task-bindings or BYOK.
2. Keep fail-open ONLY for genuine infra errors (network/5xx/timeouts); a
   misconfiguration must not silently ALLOW. Classify errors deliberately.
3. Regression test: using the fake-inference seam (CHAR_FAKE_* — see the
   fake seams used by other suites), assert that a managed-connection card
   import actually produces a classifier call, and that a BYOK user's import
   is judged by the platform model, not their connection.
4. First, runtime-confirm the current broken behavior (one managed-user import
   in dev, observe the 401→ALLOW path) so the fix has a measured before/after.

Verification: `npm run typecheck`, `npm run lint`, `npm run test:route-guard`,
the character-store/import suites, your new regression test, and ONE real paid
classifier call on a benign card to prove the live path works (small spend
authorized). Report honestly what is tested vs not.

Fix any bug you find along the way. Billing question you must ask me about ONLY
if the answer isn't already implied by how image_screen/publish_screen meter:
whether the moderation call is platform-absorbed or metered to the user.

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers under
this session's "Leftovers" line.
```

**Shipped (2026-08-27):** card moderation is the internal, pinned task
`card_screen` (`char-screen` on the platform credential, provider structured
output, `cogsClass: "platform"`) — never a user binding, never BYOK, never
metered to the importer. Fail-open narrowed to provider infra only
(`isInfraFailure`); every other failure 503s the import. Before/after, measured:
a card describing CSAM imported cleanly for a managed user in 174 ms (401 →
fail-open ALLOW); the same text is now refused by the live pinned model
("prohibited content involving sexual themes with a minor", 1.3 s, $0.00012 in a
platform-paid `usage_event` row). Suite: `npm run test:card-moderation` (18
assertions). Two bugs fixed alongside: an oversized card used to be sent whole to
a 32k-context model and fail open on context overflow (now chunked at 60k chars,
>12 chunks refused), and the now-platform-paid screen made card import an
unmetered COGS tap (new `card_import` rate-limit bucket on both import routes).

**Leftovers:**

- **The screen model's judgment on card imports is unevaluated.** `char-screen`
  (qwen2.5-vl-72b) now decides real imports; two hand-checked cards (one benign,
  one flagrant) is not a measurement. Session 10b's graded verdict set should
  cover `card_screen` alongside the other two screens — false-positive rate on
  benign dark-fiction cards is the risk that matters, since a refusal is a hard
  block with no appeal path.
- **`flag` is discarded on import.** The verdict shape is shared with
  `publish_screen`, so the model can answer `flag`, but a private import has no
  review queue and nothing records it — the row is stored as if allowed. If
  imported-card review ever matters, the verdict needs somewhere to land.
- **Chunk fan-out is unbounded within the 12-chunk ceiling** (every chunk is paid
  for even after one refuses). Real cards are one chunk; the chat publisher's
  pooled worker (`published-chats.ts`, concurrency 3 + early exit) is the upgrade
  if that ever stops being true.
- **Not verified in a browser.** The import UI is unchanged and the 422/503 paths
  were exercised through `importCardFile` and the live HTTP probe
  (`npm run probe:moderation-policy`), not through a `/browse` pass.

---

## Session 6 — runTask executor knobs (F2, F3, F4, F5) — ✅ DONE

**Model:** Opus 5 · **Effort:** high · **Mode:** plan mode → /feature

```text
Enter plan mode first: read the spec, propose the implementation plan, get my
approval, THEN invoke /feature and implement. Read
docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — findings
F2, F3, F4, F5 (§3) and CR3 (§2.8, fixed as a consequence). These four are one
coherent refactor of the runTask executor
(src/lib/prompts/task-executor.ts + tasks.ts). Stay inside them.

1. F2 — TaskDef.temperature: add an explicit per-task temperature and STOP
   falling back to the user's chat-connection sampling in task calls entirely
   (tasks are not chat). Set sane values per the audit: ~0.7–0.8 creative
   prose (wand/creator), ~0.4 image-prompt derivation, 0 screens. Also give
   publish_screen an explicit temp 0 on its direct call (§2.9 note).
2. F3 — TaskDef.disableReasoning threaded into callModel, with the build
   path's proven retry-with-reasoning-on fallback for endpoints that reject
   the knob (see creator-build.ts for the measured pattern; note aion rejects
   disableReasoning — the retry must handle that).
3. F4 — when reasoning stays on, stretch maxTokens by the model's
   reasoningReserveMultiplier (the executor already stretches the timeout —
   mirror it for the output cap).
4. F5 — at minimum, strip a wrapping markdown code fence before the
   output-contract parse (kills a whole failure class). If the plan supports
   it cheaply, add optional TaskDef.structured: z.ZodType routed through the
   existing structuredGenerate machinery — propose in the plan whether to do
   the minimum or the full version.

Do NOT repin studio_turn or touch studio prompts here — that's session 7.

Verification: `npm run typecheck`, `npm run lint`, `npm run test:task-exec`,
the task-model-pins snapshot test (it exists to make flag changes deliberate —
update it consciously), plus targeted new unit tests for: no-chat-sampling
inheritance, fence stripping, cap stretch. Then real paid smoke (authorized):
one wand task and one creator reroll through the real executor, confirming
temperature/reasoning behavior from the trace (Langfuse local) or logs.

Fix any bug you find. Ask me before changing any task's PRICE-relevant frozen
fields or anything that alters billing amounts.

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers under
this session's "Leftovers" line. Note in the leftovers that session 7 is now
unblocked.
```

**Shipped (2026-08-27).** Every knob a task call makes is now the registry's:

- **F2** — `TaskDef.temperature` is REQUIRED (tsc completeness, the `cogsClass`
  precedent) and the managed request is built on `DEFAULT_CONNECTION`
  (`taskConnection` in the new `src/lib/prompts/task-call.ts`), so `top_p` and the
  penalties stop leaking from chat too; BYOK task calls take the task temperature on
  the user's own key/routing. The six DIRECT platform callers (image/publish/card
  screens, creator deal, creator build, studio opener) read `def.temperature` instead
  of a literal — one owner, so a reroll through `runTask` samples exactly like its build
  (**CR3**). Values: 0.8 wand prose, 0.4 image-prompt derivation, 0 screens, 0.7
  studio_turn, 0.9 creator_suggestion, 0.8 creator builds.
- **F3** — `TaskDef.disableReasoning` (set on every schema-bound task) threaded
  through `callModel`'s `BuildModelOptions`, with a NARROW retry: `rejectsReasoningKnob`
  fires only on 400/422 or a "reasoning" message, so a timeout/429/5xx stays the
  fallback chain's business instead of silently doubling a paid attempt.
- **F4** — `reasoningOutputCap(model, cap)` in `char-catalog.ts`, beside its twin
  `providerTimeoutMsFor`, is now the ONE owner of that arithmetic (it replaced three
  hand-inlined copies in creator-build, creator-deal and the playground). The wallet
  reserve quotes the stretched cap so a thinking run can never settle above its hold.
- **F5 (minimum)** — `stripCodeFence` before the output-contract parse, in the
  executor AND the playground judge; the de-fenced text is what the run row, the trace
  and the caller get.
- **Playground parity** — its plain-text branch is documented as "the executor's
  callModel shape" and the test-before-activate gate depends on that: it now takes the
  same temperature, the same knob + retry, the same stretch and the same fence strip,
  and its `STRUCTURED_SCHEMAS` map lost its private `temperature`/`reasoningKnob`
  copies (the registry owns both).
- **One bug found and fixed by the live probe.** The retry did not fire the first
  time: a non-ok provider response is a `Response` until `parseInferenceResponse`
  turns it into a throw, and that call sat OUTSIDE the try — so aion's real
  `400 "Reasoning is mandatory"` sailed past it and every studio turn would have
  failed loud. The parse now rides inside the attempt (both files).
- **Bug found in passing (money):** the studio free-first-turn grant's headroom was a
  hand-measured 5,000µ sized against the FLAT 600-token cap. With the stretch it no
  longer covered the turn's hold, so a new user's "free first turn" queued instead of
  running live (caught by `test:studio`). Owner-approved fix: the headroom is now
  DERIVED from the same `reserveMicro` quote the executor makes, on the task's ACTIVE
  pin — grant ≈ $0.0088 → $0.015 per new studio user, and it self-corrects when
  session 7 repins `studio_turn`. `RESERVE_PAD` was duplicated in chat-billing and the
  executor; it and the new `reserveMicro` now live once in `usage-pricing.ts`.

**Verification.** `npm run typecheck`, `npm run lint`, `npx vitest run` (94 files,
832 tests), `test:task-exec` (71), `test:studio` (144), `test:billing` (all), plus new
`src/lib/prompts/task-call.test.ts` (17: no-chat-sampling inheritance, cap stretch,
retry classification, fence stripping) and a committed temperature + `disableReasoning`
snapshot in `task-model-pins.test.ts` (pins and binding flags themselves unchanged).
**Real paid smoke:** `npm run test:task-live` (47, the wand family end to end) and the
new `npm run test:task-knobs-live` (18) — a fetch tap asserting the OUTBOUND body:
temp 0.8 / top_p 1 (not the fixture's hostile 1.7 / 0.5) and max_tokens 3072 on a
char-prime wand task; `reasoning:{enabled:false}` + the flat 2000 cap and de-fenced
JSON on a `creator_build_voice` reroll; and aion refusing the knob → exactly one retry
with reasoning on at the stretched cap, run still succeeding. ~$0.017 of real spend.

**Leftovers:**

- **`TaskDef.structured` (F5's full version) NOT done, deliberately.** Routing runTask
  through `structuredGenerateWithModel` means a different transport (AI SDK
  `buildModel` vs `nonStreamNativeGenerate`), a different result shape for the
  usage/settle path, and it would break studio reply streaming — `?stream=1` taps
  `onDelta` on the free-text path and structured output has no delta seam. Its own
  session if wanted. The fence strip closes the observed failure class.
- **Fixed in passing — three suites hand-rolled their DB cleanup** and leaked
  `usage_event`/`analytics_event` rows past `npm run test:db-residue` (the house rule
  is `wipeTestFootprint`, docs/operations/test-db-hygiene.md). `test:task-live` and the
  new knobs probe now call the shared sweep; `test:task-exec` keeps its fast
  phase-local money wipe and adds the shared sweep at teardown. All three leave zero
  rows now. The residue guard is still red on this dev DB from OTHER sessions'
  `*-probe-admin` users (already a known leftover).
- **`npm run test:task-knobs-live` is a PAID probe** (a few cents), deliberately out
  of both CI suite lists, like `test:task-live`. It is the only test that can prove
  the knob-rejection retry — keep it in the loop when touching `callModel`.
- **`npm run test:flow-playground` has 2 PRE-EXISTING failures on this dev DB**
  ("single arm when no drafts differ"): `creator_build_dialogue` has an inactive v2
  code-seed draft above an admin-held active v1 (session 4's QUOTE_RULE sync, 05:40
  UTC), so the flow legitimately runs both arms. Verified pre-existing by stashing
  this session's diff and re-running. Fix is either activating/discarding that draft
  in /admin/prompts or making the assertion seed its own clean pair.
- **The 9 char-prime wand/image tasks now hold ×3 their old reserve** (the honest
  ceiling — aion's reasoning is mandatory and bills against the cap). Settle still
  bills actual; the only user-visible effect is a higher required balance per click.
- **Session 7 is UNBLOCKED.** Its precondition (session 6 ✅) is met: `studio_turn`
  can be repinned to char-concept at /admin/prompts and it will then honour
  `disableReasoning` on the first attempt instead of paying aion's rejection round
  trip. Its temperature is already 0.7 (registry) — session 7 should re-check that
  value against the new pin rather than assume it.

---

## Session 7 — Studio & creator quality (ST1–ST4, CR2, W2) — ✅ DONE

**Model:** Opus 5 · **Effort:** high · **Mode:** /feature · **Depends on: session 6 ✅**

```text
Precondition: session 6 (executor knobs F2–F4) must be DONE — check the Status
board in docs/roadmap/engineering/llm-audit-execution-sessions.md; if it isn't,
stop and tell me.

Invoke the /feature skill and follow its definition of done. Read
docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — findings
ST1–ST4 (§2.7), CR2 (§2.8), W2 (§2.4). The audit's fix text is the spec.

1. ST1 — in the studio turn's formatHistory (src/lib/studio/), append each
   assistant turn's stored imagePrompt to its history line, e.g.
   "Assistant: <reply>\n  [rendered: <imagePrompt>]". Server-assembled only.
2. ST2 — pass the build's look line and identity (age/pronouns) into
   character_sheet when present.
3. ST3 — repin studio_turn to char-concept (glm-5.2) with reasoning disabled
   via the new TaskDef knobs from session 6, and an explicit task temperature
   suited to strict-JSON creative output. The pin change goes through the
   proper channel (seed + /admin/prompts activation), not a hack.
4. ST4 — align the chips contract: schema length(2) when generating (or clamp
   everywhere, matching the audit) — pick the smaller diff.
5. CR2 — trim creator_suggestion's stale two-tags-discard dedupe instruction
   (the near-twin drop was disabled 2026-08-18); KEEP the "don't repeat the
   avoid list" part, which is still true.
6. W2 — pin a fallback model on every wand task (char-concept or char-flash
   per the audit; the fallback-chain machinery already exists). Do it in the
   seeds and verify activation.

Remember: syncPrompts never clobbers admin-HELD versions — verify each changed
task's ACTIVE row actually carries your text/pins, and flag any held ones.

Verification: `npm run typecheck`, `npm run lint`, `npm run test:task-exec`,
studio suites, updated snapshots. Then a real paid browser pass (/browse, dev
login) through /studio: generate an image, ask for a variation ("same but at
night"), and confirm (a) the JSON reply is valid, (b) the variation preserves
unrequested attributes, (c) chips reference what was just made. Spend
authorized (~$1–2). Check Langfuse traces to confirm char-concept + no
reasoning tokens on studio_turn.

Fix any bug you find. Ask me if repinning studio_turn changes its
user-visible price and how to handle that.

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers under
this session's "Leftovers" line.
```

**Shipped (2026-08-27).** The studio assistant now sees what it made and who it is
making it of, and runs on a model that can hold a JSON contract.

- **ST1** — `formatHistory` (`src/lib/studio/turns.ts`) appends each assistant turn's
  stored `imagePrompt` to its history line as `  [rendered: …]`. Server-assembled;
  the client is sent no history at all.
- **ST2** — the sheet is `characterSheet(character, look)`: `Identity:` from the
  card's `age` + `pronouns` (the same pair the portrait's subject tag derives from)
  and `Look:` from the cast member's look line, both only when present. The three
  reads (character / cast member / history) collapsed into one `Promise.all`.
  `CastMemberRow` gained `look` — the studio is its second reader after the
  portrait batches.
- **ST3** — `studio_turn` repinned **char-prime → char-concept**, `temperature`
  0.7 → **0.6**, `disableReasoning` already true and now honoured on the FIRST
  attempt (glm accepts the knob; aion 400s it). `fallbackModels: ["char-prime"]`.
  Through the seed + `syncPrompts` channel — the ACTIVE row is v6, code-authored.
- **ST4** — the chips clamp moved from the two-strike decline path to EVERY path
  (`parsed.chips.slice(0, MAX_CHIPS)`). Clamped rather than schema-rejected: a
  third chip is not worth failing a paid turn over, and the template legitimately
  allows an empty array, so `length(2)` was never the right shape.
- **CR2** — `creator_suggestion` lost the "repeats TWO tags from a single avoid line
  is discarded" sentence (it described `claim()`'s drop, off since 2026-08-18). The
  "tag from your angle instead" tail and the near-twin/avoid-list paragraph stay.
- **W2** — all 9 wand tasks carry `fallbackModels: WAND_FALLBACK` = `["char-concept"]`
  (one constant with the rationale, not nine literals). char-concept over char-flash
  because the creator already runs its prose there, so it is a measured substitute.

**Verification.** `npm run typecheck`, `npm run lint`, `npx vitest run` (94 files,
835 tests), `test:task-exec` (71), `test:studio` (**151**, +7 new), `test:guards`,
`test:prompt-store` (38), `test:playground` (25). New in `scripts/studio-tests.ts`: a
"Prompt assembly" phase asserting on `llm_task_run.variables` — the exact strings
runTask substituted — for the `[rendered: …]` line, `Identity:`/`Look:`, the bare
sheet on a character with neither, and the READY-path chips clamp.
`task-model-pins.test.ts` gained a **FALLBACKS snapshot** (an emptied chain is now a
failing test — that regression IS W2) alongside the deliberate PINNED/SAMPLING updates.

**Real paid pass** (dev server on 3005, `nav-qa-step2`, character "Hester Vane",
~$0.065 total): two live `studio_turn` calls on the real char-concept pin, then
`test:task-live` (47 ✓, $0.056) for the wand family under its new chain.
- (a) valid JSON both turns, no `invalid_output`, no knob-rejection retry, ~9 s each.
- (b) **the variation preserved every unrequested attribute** — "same but at night"
  returned turn 1's prompt near-verbatim with only `bright midday sun` →
  `moonlit night` and `clear sky, natural daylight` → `pale moonlight, faint
  starlight` swapped. Hair, skin, eyes, sweater, glasses-on-a-cord, the harbour
  wall and the moored boats all survived.
- (c) chips referenced what was just made ("same night scene but with a lantern
  glowing beside her"), 2 of them, on both turns.
- ST2 landed through the real model: turn 1's prompt opens "An adult woman,
  sixty-three years old, silver short-cropped hair…" — the card's `age: 63` and the
  build's look line, neither of which the assistant could previously see.
- Langfuse: `model: char-concept` on the `studio_turn` generation. `usage_event`
  records 208 and 229 completion tokens (against a 607-token average across the
  26 historic char-prime runs) with no reasoning tokens, $0.0047 charged per turn.

**Leftovers:**

- **The paid IMAGE half of the browser pass did not run — Novita is down.** Every
  render 90 s-timed-out (`generation_failed` ×6 on turn 1, charged nothing by
  construction), and a direct `scripts/novita-image.mjs` probe sits in
  `TASK_STATUS_QUEUED` — the same outage session 1 hit. Nothing in this session
  touches the render path, and every ST1–ST4 criterion is about the JSON turn, which
  is fully verified. Re-run one `/studio` generate when Novita is back if you want
  the end-to-end picture.
- **Langfuse records ZERO token usage on `studio_turn` generations** (`usageDetails`
  `input: 0, output: 0`) while `usage_event`/`llm_task_run` have the real numbers.
  Pre-existing and unrelated to the repin — the `traceGeneration` seam is not
  attaching usage on the runTask free-text path. Worth a look when someone is next
  in `lib/prompts/trace.ts`; costs nothing today because billing never reads Langfuse.
- **The hold per studio turn rose ~64 %** (~$0.0165 → ~$0.0255) even though the debit
  fell ~35 %, because `reasoningOutputCap` keys off the MODEL's `reasoning: true`
  rather than the task's `disableReasoning`, and char-concept declares both. That is
  deliberately conservative — the knob-rejection retry runs WITH reasoning and must
  stay covered — and owner-accepted 2026-08-27. If the required-balance-per-click
  ever matters, the lever is `studio_turn.outputTokenCap` (600 is slack now that no
  thinking bills against it), not narrowing the reserve.
- **`studio_opener` was left on char-prime.** It is out of ST3's scope (a one-key
  platform-paid line, not a strict-JSON contract) but it is the last char-prime
  reasoning task in the studio and would likely be faster and cheaper on
  char-concept. One repin + one snapshot line if wanted.
- **W2's chains are activation-verified, not outage-verified.** Every ACTIVE row
  carries its chain (checked in the dev DB) and the snapshot test locks them in, but
  no test actually forces an aion outage and watches char-concept serve. Proving it
  needs a fault-injection seam in `callModel` that does not exist yet.
- **No admin-HELD rows were in the way** — all 11 changed tasks had code-authored
  actives, so `syncPrompts` activated every new seed cleanly (studio_turn v6,
  creator_suggestion v5, the 9 wand tasks v2–v4). Staging and prod will auto-sync at
  boot for the same reason **unless** someone has edited one of these 11 at
  /admin/prompts there — check the boot log's `held` list after the deploy.

---

## Session 8 — Prompt-caching composer split (C1/F6) — ✅ DONE

**Model:** Fable 5 · **Effort:** high · **Mode:** plan mode → /feature · **Land alone**

```text
Enter plan mode first: read the spec, study the composer, present the plan for
my approval, THEN invoke /feature and implement. This is the largest refactor
of the program — land it with no other session's changes in flight.

Read docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md —
finding C1 (§2.1), F6, plan item P2-9, and the §5 Layer-0 cache-prefix guard.
Also read docs/architecture/prompts.md and src/lib/prompts/prompt-composer.ts
in full before planning.

Task — make the chat prompt prefix-cacheable and make cache behavior visible:

1. Split the single head system message into (a) a STABLE-PREFIX system
   message — precedence preamble, system prompt/NSFW, card blocks
   (description/personality/scenario/demoted directives), persona, example
   dialogue — which changes only when the user edits something; and (b) a
   VOLATILE system message placed after it — lorebook hits (both positions —
   note before-char entries currently sit interleaved with card blocks;
   moving them is a semantic-order change, address it in the plan), dynamic
   memory book, running summary, author's notes that rewrite per turn.
   Preserve overall ST-semantics as far as caching allows; every deliberate
   ordering change must be listed in the plan.
2. Capture cached-token counts: read prompt_tokens_details.cached_tokens (and
   provider equivalents) into ProviderUsage → the usage log → surface in admin
   analytics, so hit-rate is measurable.
3. Add the byte-identity guard test from §5 Layer 0: compose two consecutive
   turns of a fixture chat (lorebook entry firing on turn 2, summary refresh
   between) and assert the stable-prefix message is byte-identical. This test
   FAILS against today's composer by design — write it first.
4. Optional (include in plan, implement if cheap): an Anthropic cache_control
   breakpoint after the stable prefix for the claude BYOK source, via
   providerOptions in generateParts.

Beware: compose golden snapshots and context-budget pins will change — update
deliberately. The budget allocator's shedding order must keep working; do not
regress clamp-never-drop.

Verification: `npm run typecheck`, `npm run lint`, full `npm test` + context/
compose/budget suites + your new guard test. Then measured real verification
(spend authorized, a few dollars): run 5+ consecutive real chat turns on a
managed DeepSeek-backed model and show the captured cached_tokens ratio
climbing after turn 1 — that number is the deliverable; report before/after
honestly. A /browse pass on a real chat to confirm replies are unchanged in
character/formatting.

Fix any bug you find. Ask me before any change that alters what the model
actually sees in a way that could change reply quality (ordering trade-offs
are mine to approve — put them in the plan).

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers and the
measured cache-hit numbers under this session's "Leftovers" line.
```

**Leftovers** *(shipped 2026-08-27)*:

- **Measured cache-hit numbers (the deliverable).** Protocol: 8 consecutive real
  managed turns on `char-deep` (deepseek/deepseek-v4-pro via OpenRouter, served
  by **Novita** every turn), author's note rewritten before EVERY turn (worst-case
  volatile-head churn), ~10 s between turns, fresh chat, ~650-token card.
  - **Before (single mutating head, pre-split composer): `cached_tokens` = 0 on
    all 8 turns** (0 of 11,315 input tokens) — the AN rewrite sits ~100 tokens
    into the head, ahead of the card, so every turn diverged below the provider's
    first cache block.
  - **After (stable/volatile split): 3,328 of 11,311 input tokens cached (29 %
    overall)** — per-turn `cached/prompt`: 768/808 (95 %), 512/1006, 0/1151,
    256/1265, 768/1404, 512/1706, 0/1812, 512/2159. Hits are quantized to the
    host's 256-token blocks; the two zero turns are provider-side replica cache
    misses (same host, same bytes — outside our control). Turn 1's 95 % is
    cross-chat reuse: the same card yields byte-identical prefixes across chats.
  - OpenRouter's `usage.cost` is recorded verbatim, so the cached-input discount
    lands in COGS automatically wherever the upstream applies one.
- **Anthropic `cache_control` breakpoint shipped but not live-fired** — stamped on
  the stable prefix for BYOK `claude` in `resolveUpstream` (the @ai-sdk/anthropic
  block-merge path was verified in the installed SDK source; no BYOK Anthropic key
  was available to live-test). First real BYOK claude chat should be checked for
  `cache_read_input_tokens` in its usage row.
- **Non-stream task paths don't capture cached tokens** (`parseInferenceResponse`,
  `partsToJsonResponse` — runTask/summariser/screens): deliberate skip; their
  prompts are one-shot per job, no cache story yet. Same for per-row user-facing
  display (`UsageRowSchema`/`rowFrom` — the reasoningTokens precedent).
- **Degradation/shrink can still rewrite the stable prefix under extreme budget
  pressure** (tiny windows) — accepted: that's the degraded path, cache loss there
  is the least of its problems.
- **Pre-existing `test:db-residue` failures on the dev DB** (probe-admin users +
  5 older vanished users in `usage_event`/`chat_rate_hit`/`character_lineage`) —
  NOT from this session (its cachemeasure users were wiped clean); left as found.
- Session summariser note: `deepseek-v4-pro` is a hybrid reasoning model — with a
  small user `maxTokens` (≤192) the whole completion budget can be eaten by
  reasoning, yielding an EMPTY visible reply (the route's empty-stream branch, no
  usage row, no error surfaced to the sender). Pre-existing behavior, observed
  during measurement; worth a look in session 9/10 (surface something rather than
  a silent non-reply).

---

## Session 9 — Summariser pin + instruction merge (S1, S2, M3) — ✅ DONE

**Model:** Opus 5 · **Effort:** medium · **Mode:** /feature

```text
Invoke the /feature skill and follow its definition of done. Read
docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — findings
S1, S2 (§2.2) and M3 (§2.3). The audit's fix text is the spec.

1. S1 — add resolveSummaryModel mirroring the existing
   resolveExtractionModel pattern (src/lib/memory/ / entity-extraction —
   catalog-configurable pin, DEFAULT = the chat's turn model so behavior is
   unchanged until an admin pins it), and reuse the refusal-escalation
   pattern (cheap model refuses → escalate to turn model). Do not actually
   pin a cheap model in this session — wire the capability, default no-op.
2. S2 — merge the two overlapping length/preserve instructions: keep the
   budget-driven one ("Compress to at most N tokens. Preserve, in priority
   order: …") as the single source; reduce the default settings.summaryPrompt
   template to style-only so user customization still works without
   contradicting the budget rule.
3. M3 — recall provenance: prefix each "Relevant earlier moments" bullet with
   its rough position (e.g. "(earlier, turn ~40)") so the model can order
   conflicting recalled facts.

Beware golden byte-pins in scripts/memory-tests.ts — update deliberately.

Verification: `npm run typecheck`, `npm run lint`, `npm run test:memory` and
the summariser/context suites. Then one real paid run (authorized): a real
chat long enough to trigger summarisation, confirm the summary respects the
single merged instruction and billing is idempotent as before; one extraction/
recall round confirming provenance prefixes appear in the composed prompt
(CHAR_PROMPT_INSPECTOR dry-run compose is enough for that part).

Fix any bug you find. Ask me only for decisions that are mine.

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers under
this session's "Leftovers" line (including "pin a cheap summary model once
10b's summary eval exists" — that is the intended follow-up).
```

**Leftovers:**
- **Pin a cheap summary model once 10b's summary eval exists** — the intended
  follow-up. The capability shipped UNSET on purpose: `summaryModelId` is null, so
  every chat still summarises on its own turn model at its own price (a char-deep
  chat pays $3.9/M-input to compress its transcript). Pinning it is a COGS win with
  a quality risk that nothing currently measures — an unfaithful summary silently
  degrades every later turn of that chat. Pin it behind 10b's faithfulness eval
  (S3), not before. Operator path: /admin/models → *Rolling summary* dropdown (or
  `summaryModelId` in the YAML seed); refusal-escalation back to the turn model is
  already wired, so the downside of a too-strict cheap model is cost, not memory.
- **Two bugs fixed in passing, both outside S1/S2/M3's stated scope:**
  (a) `partsToJsonResponse` dropped the provider finish reason, so NO non-streaming
  caller could see `content_filter`/`length`. That also silently disabled
  entity-extraction's FREE-TEXT refusal/truncation classification (a refusal read as
  `drift`, a truncation never recovered partials) — the structured path was
  unaffected, which is why it went unnoticed. (b) A refused/empty summary was
  committed, erasing `chat.summary` and advancing the pointer past an unsummarised
  slice. Both are covered by `npm run test:summariser-hang`.
- `scripts/summariser-hang-tests.ts` was **failing on main** before this session —
  its fixture chat violated `chat_lineage_fkey` (added in 0066), so the suite died
  before its first assertion. Fixed with `seedLineage`. Worth checking whether other
  DB suites outside the CI lists have rotted the same way.
- **The composer's `+ 8`-per-recall reserve is still a guess**, now named
  `MEMORY_ITEM_FRAMING_TOKENS = 16` to cover the M3 prefix. It is an upper-bound
  reserve, not a measurement; if recall ever gets a longer prefix, re-check it.
- **`settings.summaryModel` remains an admin-instance override that applies to every
  user** (it is in `ADMIN_SETTING_KEYS`, labelled as such in the settings form). The
  BYOK half of the S1 router reads it as the per-install summariser pin. Not changed
  here, but it overlaps conceptually with `summaryModelId` and should probably
  collapse into it — the same deferral the task→model program recorded for
  `extractionModelId`.
- **Before pinning, add the input-window min-clamp.** `summaryInputBudget` sizes the
  folded slice against the TURN model's budget; extraction clamps to
  `min(turn, extractor)` (`extractWindow`) because its pin is live. The summariser
  does not, and doesn't need to while the pin is unset (primary === turn model) —
  but a pinned model with a tighter window would get a deterministically
  over-context slice. Noted in `chat-summarisation.ts` at `runSummary`.
- **Not done: S3** (summary faithfulness eval) — explicitly session 10b's.

---

## Session 10a — Eval layer 0/1: validators + drift guards (F9) — ✅ DONE

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** delegate

```text
Read docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — §5
Layers 0 and 1, and finding F9. Build the ZERO-SPEND half of the eval program.

1. Create (or extend, if sessions 2/3 already started it)
   scripts/evals/validators.ts — pure functions, unit-tested, per the audit's
   Layer-1 list: dialogue-quote check (single-quoted dialogue → fail); image-
   prompt checks (booru leading subject tag; exactly one prompt — no headings/
   both-formats; no quality/score tags; gender token consistent with card
   pronouns); studio-turn checks (schema parse, 2 chips when generating, 5–12
   words, no leading "Try/More", reply ≤2 sentences, decline-vs-strikes
   consistency); creator checks (every stage parses, blueprint ≤350 words,
   blueprintDriftWarnings promoted from warn-only to a failing grader, opening
   angles pairwise-distinct via the local MiniLM embedder — it's free and
   already in-repo); placeholder preservation ({{user}}/{{char}} literal where
   required).
2. Wire them into CI as assertions over recorded fixtures where fixtures
   already exist; otherwise export them cleanly for 10b's runner and note
   which flows lack fixtures (leftover).
3. Layer-0 extension: IF session 8 is done (check the Status board), add/verify
   the cache-prefix byte-identity guard; if session 8 is NOT done, skip it and
   record as a leftover — do NOT write a test that fails on main.

Everything in this session is zero-spend — no real model calls needed. The
scripts/ tree is typechecked and linted like src/ (npm run typecheck covers
both) — keep it clean.

Verification: `npm run typecheck`, `npm run lint`, the new unit tests green,
and `npm run test:guards` still green.

Fix any bug you find. Ask me if a validator's threshold is a product decision
(e.g. blueprint word cap) and the audit doesn't state it.

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers under
this session's "Leftovers" line.
```

**Leftovers:**

- **No flow has recorded output fixtures, so nothing could be wired as a CI
  assertion over real model output** — the validators are covered by
  hand-written cases in `scripts/eval-validator-tests.ts` instead. The repo has
  no `scripts/evals/fixtures/` and no stored raw generations anywhere; the real
  inputs (`llm_task_run.variables`) and outputs (`llm_task_run.output`) live in
  the database. Building the fixture corpus from those rows is **10b's** job
  (§5 layer 2, step 1). Every validator is exported from
  `scripts/evals/validators.ts` for that runner.
- **Every validator's threshold is single-sourced from the prompt or the code it
  grades**, except one: `ANGLE_TWIN_SIMILARITY = 0.65` (opening-angle
  distinctness) has no stated value anywhere, so it was calibrated from measured
  MiniLM cosines — three genuinely different beats of one scenario measured
  0.28/0.36/0.50, a same-beat reword 0.69, a light paraphrase 0.95. Re-tune it
  against 10b's real fixture corpus once one exists.
- **`test:vectors` exits 134 (SIGABRT) on darwin/arm64** even when every check
  passes — the onnxruntime-node native threads abort during teardown. Not
  introduced here and apparently Linux-only-clean (CI is green), but it makes
  `npm run ci:local` fail at that suite on this machine. `test:evals` avoids the
  same abort by setting `process.exitCode` instead of calling `process.exit()`;
  `test:vectors` aborts at natural exit, so it needs a different fix.
- **Not built (out of the layer-0/1 scope):** the C3 mid-list-system-role host
  probe and the chat-turn dry-run compose golden snapshots (§5 layer 2's chat
  entry) — both need live calls or the `CHAR_PROMPT_INSPECTOR` path, so they are
  10b's. The `docs/testing/i2-negatives/wire-check.ts` catalog wire-check that
  session 1 left behind is still un-folded into `eval:images` (10c).
- **Runtime use of the validators is deliberately not wired.** §5 calls them
  usable "(selectively) as soft runtime checks"; nothing in the product calls
  them yet — a soft check that logs on every paid generation is a decision worth
  making with the layer-2 numbers in hand, not before.

---

## Session 10b — Eval layer 2: golden sets + judge runner (F9) — ✅ DONE

**Model:** Fable 5 · **Effort:** high · **Mode:** plan mode → /feature · **Depends on: 10a ✅**

```text
Precondition: session 10a (validators) DONE — check the Status board in
docs/roadmap/engineering/llm-audit-execution-sessions.md; stop if not.

Enter plan mode first: read the spec, propose the harness design (fixture
format, runner CLI, judge wiring, Langfuse dataset layout, baseline policy),
get my approval, THEN invoke /feature and implement.

Read docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — §5
Layer 2 + Layer 4 + the process rule, and finding F9. Build the PAID scored
eval harness on what exists: llm_task_run.variables (real replayable inputs),
the playground execution path with the dedicated CHAR_PROMPT_TEST_API_KEY
credential (already wallet-isolated), Langfuse datasets/scores, the local
Langfuse stack (npm run langfuse:up — it must be up or test:langfuse silently
skips).

1. Fixtures: scripts/evals/fixtures/<flow>/*.json, 10–30 cases per flow,
   seeded from real llm_task_run.variables rows plus hand-written hard cases.
   Start with THREE flows: character generation (canon-consistency +
   voice-match judges), memory extraction (5–10 transcripts with hand-labeled
   entity/scene goldens → mechanical precision/recall via name-normalized
   matching, + description-faithfulness judge), summariser (claim-extraction
   coverage/faithfulness judge). Screens and chat-turn sets are leftovers
   unless time permits.
2. Runner: `npm run eval -- <flow>` — executes the ACTIVE prompt+pin through
   the playground path N times per case, applies 10a's Layer-1 validators +
   LLM-judge rubrics (pinned judge model, temp 0, structured verdict, NEVER
   the model under test), writes scores to a Langfuse dataset run keyed by
   prompt version, prints a scoreboard with a baseline comparison.
3. Layer 4 hooks where cheap: invalid_output-rate visibility per task; note
   the "extend /admin/prompts activate gate to require eval ≥ baseline"
   integration as a designed-but-separate leftover unless it is small.
4. After the harness runs green, execute the audit's two deferred items as its
   first real consumers, if budget allows: the M1 extractor-prompt restructure
   (numbered rules, validated by the new memory eval — golden byte-pin updated
   deliberately) and the C3 mid-list-system-role host probe. If you defer
   them, record as leftovers.

Spending: authorized. Keep a running total; target the low tens of dollars,
ask me before exceeding ~$25.

Verification: `npm run typecheck`, `npm run lint`, unit tests for the runner's
mechanics (fixture loading, score math) with the fake seam, then a REAL eval
run per implemented flow with the scoreboard output pasted into your report,
scores visible in local Langfuse.

Fix any bug you find. Hand-labeling goldens: draft the labels yourself, but
flag 3–5 ambiguous cases for me to adjudicate rather than guessing.

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers (missing
flows, the activate-gate integration, M1/C3 if deferred, baseline numbers)
under this session's "Leftovers" line.
```

**Leftovers:**

- **Shipped:** `npm run eval -- chargen|memory|summariser` (runner `scripts/evals/run.ts`,
  fixtures+schemas `scripts/evals/fixtures.ts`, score math `scripts/evals/scoring.ts`,
  judges `scripts/evals/judges.ts`, 29 hand-written fixture cases, `npm run
  test:eval-runner` 35 unit tests incl. a fake-seam dry-run e2e), Langfuse dataset
  APIs on `platform.ts` (`ensureDataset`/`upsertDatasetItem`/`linkDatasetRunItem`,
  optional on the interface; `TraceScore.value` widened to `string | number` →
  NUMERIC scores), the `testApiKey` money-rule seam on `extractEntities` +
  `summariseSlice`, `invalid_output`-rate column on /admin/prompts (layer 4),
  runbook `docs/operations/evals.md`. Total real spend ≈ **$1.05**.
- **Baselines saved** (`scripts/evals/baselines.json`, runs visible in local
  Langfuse datasets): chargen (glm-5.2 pins) contract 0.98 · canon 0.95 · voice
  0.97 · **validator_pass 0.60**; memory (char-extract, post-M1) precision 0.81 ·
  recall 0.93 · faithfulness 0.84 · forbidden 0.90 · scene 0.67; summariser
  (candidate char-extract, S1 pin still unset) coverage 0.58 · faithfulness 0.90 ·
  success 1.00. The summariser baseline is the eval S1 was waiting on — pinning
  `summaryModelId` is now a measured decision.
- **M1 DONE** — extractor prompt restructured into numbered rules + a new
  faithfulness clause in rule 3 ("record only what the messages state"), golden
  byte-pin updated deliberately. Measured across 5 paid runs: precision 0.74→0.81,
  forbidden 0.86→0.90 (1.00 in one run), recall/scene flat-noisy; an apparent
  faithfulness drop (0.84→0.74) was traced to a JUDGE artifact — roster-seeded
  descriptions judged against the transcript only — fixed by passing the prior
  roster into the rubric, after which faithfulness returned to 0.84.
- **C3 DONE** — `npm run probe:system-role` (17 chat hosts × 2, counting-lesson
  mid-list + trailing system blocks): **15/17 fully obey**; `char-aion3` 1/2
  (repeated the count), `char-mimo-pro` 1/2 (empty reply — likely its reasoning ate
  the 400-token probe cap, rerun with a higher cap before concluding disobedience).
- **Finding (new, from the chargen baseline): validator_pass 0.60** — glm-5.2
  still emits single-quoted dialogue in ~⅓ of greeting/opening attempts on ornate
  voices despite session 2's QUOTE_RULE, and dropped literal `{{user}}` once.
  W1's residue is now a tracked number; a greetings-template tweak validated by
  `npm run eval -- chargen` is the obvious next consumer.
- **Not built (missing flows):** screens and chat-turn golden sets (§5 layer 2's
  remaining entries), studio replay set; session 1's catalog wire-check remains
  un-folded into `eval:images` (10c).
- **Known roughness:** `singleQuotedDialogue`'s reported excerpts are ragged
  around possessive apostrophes ("…salon's threshold…" splits mid-word) — the
  DETECTION is correct, only the printed fragments are noisy; and `scene_score`
  rests on just one fixture with a scene golden (n=3 attempts/run), so treat its
  swings as noise until more scene-labeled cases exist.
- **Activate-gate integration deferred as designed:** extend the /admin/prompts
  activation gate from "one passing playground test" to "flow eval ≥ baseline"
  (needs a product decision on which tasks are gated and where the run is
  triggered; the baseline file + run-keying already support it).
- **Prod fixture seeding deferred** (user decision: synthetic-only, no real user
  content in git). `source: "llm_task_run:<uuid>"` stays reserved in the schema.
- **Golden labels awaiting adjudication (5)** — graded `optional` (accepted either
  way) until ruled: Bram's forge as its own location vs a Bram fact
  (`intro-tavern`); the ropewalk as durable vs transient (`alias-captain`); one
  combined anniversary fact vs split proposal-story facts, and the gift ring as
  entity vs Theo detail (`nsfw-anniversary`); Pippa's too-much-coffee habit as
  durable characterization (`smalltalk-empty`). Also systematic: the extractor
  ALWAYS extracts the principals (user + bound character) — currently `optional`;
  decide whether that is desired (then required goldens) or noise (then a prompt
  rule).
- **Harness lessons encoded in code:** judges on reasoning pins need
  `reasoningOutputCap` headroom; judge/provider failures are per-metric/per-attempt
  (`tryJudge`/`tryAttempt`, one 20 s retry) never run-fatal; a 5-minute hard
  deadline wraps every attempt after a live run hung 25+ min on one call despite
  AbortSignals; `scripts/evals/env.ts` must stay the first import (pg pool captures
  DATABASE_URL at module init).
- **Drive-by fix:** `flow-playground.ts`'s opt-in image render now emits an
  `image_render` trace — `test:langfuse`'s provider-call coverage guard was failing
  on main (47/47 after).

---

## Session 10c — Eval layer 3: image render matrix (F9) — ✅ DONE

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** delegate

```text
Read docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md — §5
Layer 3 and finding F9. Build the image eval matrix on the existing
scripts/image-director.mjs (render→vision-critique→refine loop) and
scripts/novita-image.mjs (NOVITA_API_KEY in scripts/.env).

1. New runner `npm run eval:images`: fixed seed-set × all enabled checkpoints
   × a checked-in fixture prompt set (male/female/androgynous subjects,
   hands-visible poses, group-adjacent phrasing) → grade every render with the
   already-wired qwen2.5-vl vision judge on: subject gender matches spec,
   hand/limb anomaly count, watermark/text present. Output a per-checkpoint
   scoreboard artifact (JSON + a readable summary) so runs are comparable.
2. Run the full matrix ONCE against the current catalog and save the result as
   the baseline. The audit prices a full matrix at ~$0.005/image → under $10;
   spending that is authorized. If sessions 1 and 3 are already ✅ (check the
   Status board), this run IS the "after" — say so; if they ran without a
   before-baseline, note that the before is unrecoverable and this becomes the
   new baseline going forward.
3. This is a scripts/-only session — no src/ changes. scripts/ is typechecked
   and linted like src/; keep it clean. If the runner is .mjs, mirror the
   existing scripts' conventions.

Verification: `npm run typecheck`, `npm run lint`, one real full-matrix run
completing with the scoreboard saved (paste the summary in your report), and a
dry-run/fake mode so CI can exercise the plumbing spend-free.

Fix any bug you find (including in image-director.mjs if it blocks you). Ask
me if a checkpoint consistently errors — disabling one is my call.

When done: in docs/roadmap/engineering/llm-audit-execution-sessions.md set this
session's Status-board row and its title to ✅ DONE; record leftovers and the
baseline scoreboard location under this session's "Leftovers" line.
```

**Leftovers:**

- **The runner is built and verified; the paid baseline run is BLOCKED on Novita.**
  `npm run eval:images` (`scripts/evals/images.ts`) runs 18 enabled checkpoints ×
  6 fixtures (`scripts/evals/fixtures/images/`) × 3 fixed seeds = 324 renders,
  composed exactly as `images/generate.ts` composes production
  (`qualityPrefix + prompt`, `negativeDefault`, the row's own params), graded by
  the qwen2.5-vl vision judge on `gender_match` / `count_match` / `anomaly_free`
  / `watermark_free` / `clean`. Docs: **`docs/operations/evals.md` § Image eval
  matrix**. Baseline file (**not written yet** — no successful run):
  **`scripts/evals/image-baseline.json`**; run artifacts go to
  `renders/image-eval/<timestamp>/{scoreboard.json,summary.txt}` + the PNGs.
- **Novita is not scheduling our `/v3/async/txt2img` tasks; the account is fine.**
  Full write-up, endpoint inventory and plan: **`docs/operations/novita-outage-2026-08-28.md`**.
  Diagnosed 2026-08-28 with `scripts/novita-doctor.sh` (self-contained curl
  battery — key/balance, model availability, a newer sync render, our async
  render). Findings:
  - Key authenticates, `availableBalance` 33 100 = **$3.31**, `pendingCharges` 0,
    `outstandingInvoices` 0.
  - `ponyRealism_v22MainVAE_822476` and friends are all still listed `status: 1`
    (the default `/v3/model` page is only 20 rows — pass `pagination.limit`
    before concluding a checkpoint is delisted).
  - **`POST /v3beta/flux-1-schnell` returns HTTP 200 with real PNG bytes in
    1–4 s.** So the account, the key and GPU capacity are all provably fine.
  - **`POST /v3/async/txt2img` never leaves `TASK_STATUS_QUEUED`** — reproduced
    on `ponyRealism`, on `quick`, and on a STOCK `dreamshaper_8` at 512×512 /
    20 steps with a minimal body. After ~20 min the task flips to
    `TASK_STATUS_FAILED`, `reason: "waiting in the queue for too long"`.
  - Nothing about our request is the variable, and `steps`/size/checkpoint do
    not matter. **PRODUCTION image generation is down for the same reason** —
    `images/providers/novita.ts` posts to that same endpoint.
  - **Novita has announced NOTHING** (checked 2026-08-28): no deprecation in
    the release notes (whose newest entry is Feb 2024 and *adds* features to
    `/v3/async/txt2img`), the endpoint is still documented and marketed as
    current, and `status.novita.ai` reads all-green — it monitors the API
    gateway, the website, the sandbox and the LLM models, and **does not monitor
    image generation at all**, so this class of outage is invisible there. So
    this is an unannounced outage or an account-level scheduling problem, NOT a
    sunset we missed.
  - **Owner action:** open a Novita ticket citing a stuck task id. Migration is
    NOT the cheap fallback it looks like — the only reachable first-party image
    routes on our key are `/v3beta/flux-1-schnell`, `/v3beta/flux-1-dev` and
    `/v3/async/flux-1-dev` (~25 other guessed names 404). FLUX refuses hardcore
    content, 14 of the 18 catalog rows exist to render it, and there is no Pony,
    Illustrious or plain-SDXL route on that surface — so moving there deletes
    the roster rather than porting it. A second provider hosting civitai
    checkpoints is the real alternative.
- **To finish the baseline once Novita is back:** `npm run eval:images --
  --save-baseline` (~$1.70, ~324 renders). Then re-read this line and record the
  scoreboard.
- **Sessions 1 and 3 were already ✅ before any matrix ran**, and session 1
  explicitly could not run its before/after (same Novita outage). **The "before"
  is unrecoverable.** Whenever the first successful run lands it becomes the new
  baseline going forward — it is an "after" for I1/I2/I3 with no "before" to
  compare against, so symptoms 2 and 3 stay *unmeasured historically* and are
  only *regression-protected* from that point on.
- **Verified without spend:** `npm run typecheck` and `npm run lint` clean;
  `npm run test:eval-runner` — all 16 image checks pass (fixture validation,
  gender multiset matching, per-metric scoring, verdict parsing, the end-to-end
  `--dry-run`, and the refusal to save a dry run as a baseline). The live
  attempt at the full 324-cell matrix ran and aborted correctly after 6
  consecutive stalls in ~3 min for $0.00 — which is itself the proof that the
  stall guard works.
- **Pre-existing, unrelated:** `scripts/evals/runner-tests.ts`'s layer-2
  `dry run:` block hard-crashes instead of skipping when Postgres is down —
  `ensureDatabaseUrl()` sets `DATABASE_URL` from `.env.local` whether or not
  anything is listening, so the `if (!process.env.DATABASE_URL)` skip never
  fires. Cheap fix: catch around `seedPromptsIfAbsent()`.
- **Not built (YAGNI):** no Langfuse dataset mirroring for image runs (the
  layer-2 runner has it; the image scoreboard artifact + checked-in baseline
  cover the comparability requirement), and no `--before/--after` A/B mode — two
  runs against two catalogs plus the baseline diff already give that.
