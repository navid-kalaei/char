# Memory-extraction gap-closing — `/feature` prompt pack

Ready-to-paste prompts for the [`/feature`](../../feature-playbook.md) skill, one per
**shippable PR**, grouped into the five batches from
[`memory-extraction-improvements.md` § Suggested sequencing](./memory-extraction-improvements.md#suggested-sequencing).

**How to use:** copy one fenced block at a time into `/feature`, land it (tsc + lint +
the named tests green, docs updated, honest report), then move to the next. Prompts are
written to be self-contained — the `/feature` skill already enforces the definition of
done, so each block states only the *feature-specific* goal, anchors, scope, invariants,
and tests.

**Dependency order (do not reorder across a `←`):**

```
Batch 0  ✅ (0.1 env) → ✅ (0.2 harness) → ✅ (0.3 concurrency+metering)   [DONE]
Batch 1  ✅ (1.1 tri-state detection) → ✅ (1.2 structured output)         [DONE — 1.2 has residual gaps, see §1.2]
Batch 2  ✅ (2.1 dedicated model + router)   [DONE — router also covers BYOK]
         (2.2 BYOK override UI)         ← needs 2.1  [router half done in 2.1; only the settings UI remains]
Batch 3  ✅ (3.1 breaker+refund) · ✅ (3.2 input budget) · ✅ (3.3 output cap) · ✅ (3.4 cadence+button)   [DONE]
Batch 4  ✅ (4.1 roster+recency) ← the ⭐ · ✅ (4.2 meter+co-gate+combined pass, OFF) · ✅ (4.3 resolver+smaller gaps)
Batch 5  (1.2 structured-output residuals) 5.1 live-smoke [✅ managed · ⊘ BYOK-openai needs key] · ✅ 5.2 Anthropic · ✅ 5.3 E2E ·
         ✅ 5.4 gap-3 runtime+gap-5 · ✅ 5.5 admin UI+mutator · ✅ 5.6 telemetry (shipped with 4.2)
```

**Progress (2026-07-03):** Batch 0 and Batch 1 are **complete** — the env-flag fix
(Appendix), the assertion-based eval harness (scenarios A–H), the concurrency CAS +
metering idempotency (Concerns 8/6), the tri-state detection (Concern 1b), and
capability-gated structured output (Concern 1) have all landed. See each item's ✅
banner below; Concern-level resolution notes live in
[`memory-extraction-improvements.md`](./memory-extraction-improvements.md). **1.2 shipped
with residual gaps that are NOT yet closed — see its banner.** **Batch 2 (2.1) shipped
2026-07-04** — the cheap dedicated extractor default + escalate-on-failed router, with the
router unified over managed AND BYOK. **2.2 (the BYOK memoryModel settings UI) shipped
2026-07-04** — the "Character memory" settings section (the router half was already done in
2.1). **Batch 3 (3.1 breaker+refund) shipped 2026-07-04** — the per-chat circuit-breaker
(`chat.extraction_failures`, migration `0011`) + refund-on-detected-refusal (the escalation's
confirmed-refusal call is no longer billed, absorbed as COGS). **Batch 3 (3.2 input budget)
shipped 2026-07-04** — the extraction window is input-budgeted and chunked (`planChunkRanges`
off `computeContextBudget`/`splitElastic`), advancing the pointer per committed sub-batch so an
over-context slice can't stall forever; the hard-error breaker rode 3.1. **Its 1.2 gap-3
structured-error → free-text fall-back shipped 2026-07-04 as 5.4** — a THROWN structured
error now retries the same model once on the free-text parser (metered once, `path`→`free_text`)
instead of holding the pointer + pausing the breaker; **gap-5** rode with it (a reverse-proxied
BYOK `openai` endpoint is no longer flagged structured-capable). **Batch 3 (3.3 output
cap) shipped 2026-07-04** — the output cap is sized off the slice (`extractionOutputCap`, no
magic 800) and a `length` truncation recovers its complete objects (`recoverPartialUpserts`),
writes them, HOLDS the pointer, isn't billed/marked a refusal, still counts to the breaker; the
same slice-sized cap flows through the structured branch too, so **1.2 gap-4 is closed** in the
same change. **Batch 3 (3.4 cadence+button) shipped 2026-07-04** — the auto-extraction cadence
default moved off per-message to `memoryExtractionEveryNTurns=3` (safe now that failures are
detected + bounded) with a preset select in Settings, plus an on-demand "Update memory now" drawer
button (`POST …/memory/extract`, `manual:true` bypasses the cadence gate AND the breaker, so it's
the escape hatch for a paused chat). **That completes Batch 3.** **Batch 4 (4.1 ⭐
roster+recency) shipped 2026-07-04** — `selectRoster` relevance-ranks the whole store
(pinned → slice-mention → `lastSeenSeq` recency → salience) and fills the input-budget's
world tier, replacing the flat `slice(0,60)`; live-validated by an A/B probe
(`npm run probe:roster`). **Batch 4 (4.2 meter+co-gate+combined pass) shipped 2026-07-04** —
"memory cost per turn" is one metered number, the summariser + extractor co-gate on one boundary
(`isMemoryMaintenanceTurn`), and a combined single-call pass (`memoryCombinedPass`, default OFF)
is built + live-A/B-validated across SFW/NSFW/dense fixtures (`probe:combined-memory`); this also
absorbed **5.6/gap-8** telemetry (a `memory_extraction` behavioral event → structured-adoption %
+ refusal rate). **Batch 4 (4.3 resolver + smaller gaps) shipped 2026-07-05** — best-match
write-side resolution + durable variant-name reconcile, deterministic built-in-canon seed,
labeled roster data block, and a forget-safety eval (scenario S), closing Concern 4b.
**Next up:** with **5.5 shipped** (admin toggle + mutator for the per-model `structuredOutput`
flag — 2026-07-05), the only remaining BUILD item is the **4.2 residual** — promote
`memoryCombinedPass` from a per-user to an instance/admin setting so the combined pass has a
real enable path (natural sibling on the same admin-settings surface). **5.1** (BYOK-`openai`
structured probe) is a validation run, not a build — do it whenever an `OPENAI_API_KEY` is available.

All file:line anchors are hints from the 2026-07-03 audit — verify them, they may have
drifted.

---

## Batch 0 — Foundation & de-risk (land immediately, no dependencies)

### 0.1 — Fix the `Boolean("0") === true` env-flag bug

> **✅ SHIPPED.** `truthyEnv()` (`src/lib/env-flags.ts`) treats
> `undefined`/`""`/`"0"`/`"false"`/`"off"`/`"no"` as off; both
> `isFakeInferenceEnabled()` and `isFakeExtractionEnabled()` route through it.
> Unit-tested in `src/lib/env-flags.test.ts`. See the improvements-doc Appendix.

```text
/feature Fix the fake-inference/extraction env flags so "0", "false", and "" all mean OFF.

Context: docs/archive/memory/memory-extraction-improvements.md, Appendix. `isFakeInferenceEnabled()`
gates on `Boolean(process.env.CHAR_FAKE_INFERENCE)`, and `Boolean("0") === true`, so
CHAR_FAKE_INFERENCE=0 (intending "off") silently ENABLES fakes. Same shape in
isFakeExtractionEnabled() for CHAR_FAKE_EXTRACTION.

Anchors: src/lib/billing/fake-inference.ts:71 (isFakeInferenceEnabled),
src/lib/entity-extraction.ts:59 (isFakeExtractionEnabled), scripts/check-env.mjs.

Do:
- Add a small `truthyEnv(v)` helper (treat undefined/""/"0"/"false"/"off" as false, everything
  else true) and route both gates through it. Keep the NODE_ENV !== "production" guard.
- Grep for any other Boolean(process.env...) toggles and fix the same footgun if trivially adjacent.

Don't: change the triple-containment model (NODE_ENV guard + default-off + check:env denylist).

Tests: add a unit test asserting truthyEnv("0")/("false")/("") === false and truthyEnv("1")/("yes")
=== true. Run npm run test:memory and npm run check:env.
Done when: setting CHAR_FAKE_INFERENCE=0 in .env.local runs REAL inference; tsc+lint clean.
```

### 0.2 — Turn `test:memory` into an assertion-based eval harness

> **✅ SHIPPED.** `scripts/memory-tests.ts` carries the deterministic eval harness
> (fresh-chat, order-independent scenarios A–H over the `CHAR_FAKE_EXTRACTION` seam):
> happy path, merge/no-duplicate, rollback, one-debit-per-window billing, empty-turn,
> concurrency, tri-state outcomes, and structured output. It's the reference every
> later prompt extends.

```text
/feature Extend the memory test suite into a deterministic eval harness that asserts extraction outcomes, so later gap-fixes are measurable.

Context: docs/archive/memory/memory-extraction-improvements.md — memory degrades silently, so every
later concern needs a scenario that fails before the fix and passes after. Build on the existing
CHAR_FAKE_EXTRACTION seam.

Anchors: scripts/memory-tests.ts (npm run test:memory), src/lib/entity-extraction.ts
(CHAR_FAKE_EXTRACTION canned-response path), src/lib/chat-memory-entities.ts (applyExtraction).

Do — add scenarios that assert, using the fake seam (no real model call):
- happy path: N entities extracted from a slice → N rows with correct type/name/state.
- merge: a re-mention by exact name and by alias EXTENDS the existing row (no duplicate).
- rollback: a swipe/edit at-or-before the source seq removes the extracted rows, user/pinned survive.
- billing: exactly ONE extraction debit per window (assert refId = chat.id:total, no double-charge).
- empty turn: {"entities":[]} writes nothing and is NOT treated as a failure.
Keep each scenario isolated (fresh chat) and deterministic (NEXT_DIST_DIR isolation as the other suites do).

Don't: hit a real provider; rely on wall-clock or ordering across scenarios.
Tests: this IS the test work — npm run test:memory must cover all five and pass.
Done when: the harness is the reference every later prompt extends; tsc+lint clean.
```

### 0.3 — Serialize concurrent extraction (CAS) + make usage metering idempotent

> **✅ SHIPPED.** `commitExtraction` (`src/lib/chats.ts`) re-checks the pointer inside
> the `withLock` critical section (optimistic CAS) so a racer that lost skips the
> write, debit, and usage row. `recordUsage` now carries a `dedupKey`
> (`extraction:<chatId>:<total>`) enforced by a `UNIQUE` index (migration `0010`), so a
> re-processed window can't double-count. Covered by memory-tests scenarios D + F.
> See Concerns 8 + 6.

```text
/feature Close the concurrent-extraction double-write/double-bill and make extraction usage metering idempotent.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 8 + Concern 6 (metering hole).
setExtracted uses withLock, but maybeExtractEntities reads the pointer and runs the whole call
OUTSIDE the lock, so two in-flight turns on one chat both extract, both write, both bill (different
refId totals defeat the debit's idempotency). Separately, recordUsage has no dedup key while the
debit does, so any double-process double-counts COGS.

Anchors: src/lib/entity-extraction.ts:282 (pointer read), :308-374 (write+bill), :364 (debit refId),
src/lib/chats.ts:701-713 (setExtracted/withLock), src/lib/usage-log.ts:87 (recordUsage).

Do:
- Concern 8: optimistic compare-and-swap — inside the setExtracted lock, re-read extractedThrough;
  if it already advanced past our fromSeq, SKIP applyExtraction + recordUsage + debit (the loser's
  model call is wasted but nothing double-writes or double-bills). Advance the pointer exactly once.
- Concern 6 metering: give recordUsage the same idempotency key the debit uses (chat.id:total for
  extraction) so a re-processed window can't double-count in usage_event / /admin/analytics. If this
  needs a unique index / dedup column on usage_event, add a reviewed Drizzle migration per
  docs/operations/db-migrations.md.

Don't: hold the lock across the model call (that serializes but blocks the next turn — CAS is the fix).
Tests: add a memory-harness scenario simulating two concurrent maybeExtractEntities on one chat →
assert one write, one debit, one usage row. Run npm run test:memory AND npm run test:billing.
Done when: races can't double-bill or double-count; idempotency verified; tsc+lint clean; migration
(if any) documented.
```

---

## Batch 1 — Detection keystone

### 1.1 — Replace the `refused` boolean with a tri-state (finish_reason + status)

> **✅ SHIPPED.** `ExtractResult` carries a tri-state `outcome`
> (`extracted`/`empty`/`failed`) + `reason` (`refusal`/`truncation`/`drift`/null),
> classified STRUCTURALLY in `entity-extraction.ts` (`classifyExtraction` +
> `readFinishReason`) from the provider stop reason plus an explicit
> `{"status":"ok"|"nothing_new"}` field the `SYSTEM_PROMPT` now requires — never by
> keyword-sniffing prose. `maybeExtractEntities` HOLDS the pointer on `failed` (no
> write, no advance, no bill). Fake seam gained `CHAR_FAKE_EXTRACTION_FINISH`;
> memory-tests scenario G asserts one outcome per mode + the pointer decision. See
> Concern 1b.

```text
/feature Replace the single `refused` boolean with a tri-state (extracted / empty / failed) driven by finish_reason and an explicit status field, and stop burning the window on a genuine failure.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 1b. Today `refused = upserts === null`
collapses prose-refusal, output-truncation, format-drift, and legit-empty into one flag, and the
pointer advances anyway — so a failed window's facts are lost permanently, and Concern 3's
escalate-on-refusal can never fire (you can only escalate what you detect).

Anchors: src/lib/entity-extraction.ts — GenerateResponse (:47, add finish_reason), ExtractionSchema
(:82, add status), parseUpserts (:126), ExtractResult (:96), maybeExtractEntities refusal branch
(:308) and pointer advance (:327).

Do:
- Read the provider stop reason (finish_reason / stop_reason) off the response. Map: content_filter →
  failed(refusal); length → failed(truncation); stop + unparseable → failed(drift); parsed OK → use status.
- Add a status to the schema: {"status":"ok"|"nothing_new","entities":[...]}; update SYSTEM_PROMPT to
  require it. status:nothing_new (or ok + empty) = "empty" outcome; missing status + no JSON = "failed".
- Return a tri-state (e.g. outcome: "extracted"|"empty"|"failed" with a reason) instead of refused:boolean.
- POINTER RULE: advance on extracted and empty; DO NOT advance on failed (retry next turn / hand off to
  the escalation added in 2.1). Keep the best-effort "never throws" contract.
- DETECTION MUST BE STRUCTURAL — do not keyword-sniff the prose for "I'm sorry" (extraction runs over NSFW
  RP where that is legitimate in-character text; see the doc).

Don't: break the CHAR_FAKE_EXTRACTION seam or the NSFW-safe reuse-the-turn-model behavior yet.
Tests: extend test:memory with one scenario per outcome — content_filter refusal, length truncation,
format drift, legit-empty (nothing_new), normal extract — asserting the right outcome AND the right
pointer behavior (held on failed, advanced on empty/extracted). Run npm run test:memory.
Done when: the four failure modes are distinguishable and a "failed" no longer silently burns the
window; tsc+lint clean.
```

### 1.2 — Capability-gated structured output (schema/tool call), tolerant parser as fallback

> **✅ SHIPPED 2026-07-03** (this session). Capability-gated provider structured output
> via the AI SDK `generateObject`, with the tolerant `parseUpserts` as the mandatory
> fallback.
>
> **What landed:**
> - `structuredExtractionCapability` (`src/lib/model-capabilities.ts`) — a **conservative**
>   opt-in: managed Char models opt in per model via a new `structuredOutput` catalog flag
>   (`data/char-models.yaml`); BYOK is on **only** for the `openai` source. Everything else
>   stays on the free-text parser.
> - `structuredGenerate` / `structuredGenerateWithModel` (`src/lib/inference/provider.ts`) —
>   runs `generateObject` against a **strict** `.nullable()` Zod schema (`.optional()`/
>   `.nullish()` would make OpenAI strict return a spurious `content_filter`).
> - **The "json_schema vs forced-tool-call" open decision is moot at our layer:** inference is
>   ST-decoupled (a direct AI SDK call), so the SDK picks the wire format per provider — OpenAI
>   `response_format: json_schema` strict, Anthropic a forced tool call, OpenRouter its
>   structured-outputs passthrough. We don't hand-encode it.
> - `extractEntities` forks on capability; a JSON-mode `content_filter` surfaces as
>   `NoObjectGeneratedError` → classified `failed(refusal)` by 1.1's `classifyExtraction`
>   (pointer HELD, ready for 2.1's escalation router) — never the only route.
> - The `structuredOutput` flag: `CharModel` type + `validateConfig` + `AdminModelView` +
>   documented in `char-models.example.yaml`.
> - Tests: `memory-tests.ts` scenario **H** (capability policy; structured + fallback both
>   produce valid upserts; JSON-mode `content_filter` → failed, not empty); `inference-tests.ts`
>   (`structuredGenerateWithModel` + `normalizeFinishReason` vs a mock model). `test:memory`
>   74✓, `test:inference` 41✓, `test:route-guard` 72✓, tsc + lint clean.
>
> **⚠ Residual gaps — SHIPPED BUT NOT CLOSED (pick up before enabling for real users):**
> 1. **No live-provider validation.** Every test uses the fake seam or a mock model. The real
>    wire behavior is unobserved — that OpenAI accepts the strict schema, and (load-bearing) the
>    whole premise that *some providers filter harder in JSON/tool mode on NSFW chats*. Needs one
>    live smoke on an NSFW chat. → **now a Batch 5 item (5.1).** ⚠ **PARTIAL 2026-07-04** — the
>    managed OpenRouter `mistral-nemo` target is validated (adult fixture accepted in JSON mode,
>    no content_filter, 4 entities) via `npm run probe:structured-nsfw`; BYOK `openai` + Anthropic
>    (5.2) still pending a key.
> 2. ~~**No full E2E test through `structuredGenerate`.** The fake seam short-circuits before the
>    real call; the mock tests it in isolation — nothing drives `extractEntities → generateObject`
>    together.~~ ✅ **CLOSED 2026-07-04 (§5.3).** `scripts/memory-tests.ts` scenario **H2** injects a
>    `MockLanguageModelV3` via a NODE_ENV-guarded `__setTestStructuredModel` seam in
>    `provider.ts` (a no-op in production) so `extractEntities` runs its REAL structured branch
>    → `structuredGenerate` → `generateObject` with no live provider and no fake seam (BYOK
>    `openai` makes `useStructured` true without the catalog). It asserts `classifyStructured` on
>    the shapes a real `generateObject` returns: a schema-valid object → `extracted`; a
>    `NoObjectGeneratedError(content_filter)` → `failed(refusal)` **and** (via `maybeExtractEntities`)
>    the pointer HOLDS + the streak increments + the store stays empty; a `length` truncation →
>    `failed(truncation)`. `npm run test:memory` 206✓, `test:inference` 41✓, tsc + lint clean.
> 3. **A mis-flagged managed model stalls forever.** A `structuredOutput:true` backend that HARD-
>    errors on the schema (not a `content_filter`) re-throws → the outer catch HOLDS the pointer →
>    re-fails every turn (+ re-charges BYOK) — the Concern 9 stall, now reachable by misconfig.
>    There is no fall-back-to-free-text on a hard structured error. → **fold into 3.2** (breaker on
>    hard errors) and add a structured-specific "drop to the free-text path on a schema/transport
>    failure (but NOT on content_filter)".
> 4. ~~**Structured reuses the free-text 128–800 output cap.** Strict mode forces every key present
>    (more verbose) → likelier to hit `length` → failed/held. → **size it in 3.3**.~~
>    ✅ **CLOSED 2026-07-04 (in 3.3).** The slice-sized `cap` (`extractionOutputCap`) is computed
>    once per chunk and flows into the shared request body used by BOTH the structured and
>    free-text branches; the structured branch also runs `recoverPartialUpserts` on a `length`
>    truncation. No path keeps the magic 800.
> 5. **BYOK `openai` is flagged by `source` alone**, ignoring a reverse-proxy override pointing at
>    a non-strict-capable endpoint.
> 6. **No admin UI for the flag.** It's plumbed into `AdminModelView` (the API response) but **no
>    component renders it and there's no mutator** — an admin can only enable it by hand-editing the
>    YAML, unlike enable/default/reorder. Add a toggle + a `mutateCatalog` setter.
> 7. ~~**`check:catalog` doesn't validate the flag** against OpenRouter `supported_parameters`
>    (already fetched there for reasoning detection) — a mis-flag (gap 3) isn't caught at deploy time.~~
>    ✅ **CLOSED 2026-07-04** — `scripts/check-catalog.mjs` now FAILS the deploy when a
>    `structuredOutput: true` model's OpenRouter backend supports neither `structured_outputs`
>    nor `response_format`. This is the *preventive* half of gap 3: a mis-flag can no longer
>    ship. The *runtime* half (fall back to free-text on a hard structured error rather than
>    pausing via the breaker) is still open — see 3.2's residual note.
> 8. ~~**No per-path telemetry.** `usage_event`/analytics don't record structured vs free-text or the
>    capability `reason`, so structured adoption and content_filter-rate spikes on NSFW chats can't
>    be monitored — exactly the risk that needs watching. → **fold into 4.2** metering.~~
>    ✅ **CLOSED 2026-07-04** (with 4.2, §5.6) — a `memory_extraction` **behavioral** event per
>    attempt (`path`/`outcome`/`reason`) → `memoryExtractionStats` surfaces structured-adoption %
>    + refusal rate on `/admin/analytics`. Behavioral, NOT `usage_event` columns: a refusal is
>    never billed/recorded there (§7), so only the behavioral row can see the content_filter rate.
> 9. ~~**Anthropic tool-mode path unvalidated** specifically (managed model backed by Claude → forced
>    tool call).~~ ✅ **CLOSED 2026-07-04 (§5.2).** The probe (`structured-nsfw-probe.ts`) gained a
>    `source: "claude"` (`claude-haiku-4-5`) target that drives the exact `@ai-sdk/anthropic`
>    forced-tool-call path; run with a funded `ANTHROPIC_API_KEY` it **PASSED** (4 entities, no
>    `content_filter`), so the native tool-call encoding round-trips end-to-end and a `source: "claude"`
>    model can be flagged with confidence. Standing caveat: `check:catalog` can only WARN (not verify) a
>    direct-Claude structured model, so the probe is its authority — re-run when adding one. See §5.2 and
>    `docs/architecture/memory.md`.
>
> *The prompt below is the original spec, kept for provenance.*

```text
/feature Use provider structured output (json_schema strict or a forced tool call) for extraction where the active model supports it, with the current tolerant parser as fallback.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 1. "Prompt + hope for JSON" is the
brittle link; parseUpserts (first { to last }) is the only safety net. Depends on 1.1 (the tri-state /
status field is part of the schema).

Anchors: src/lib/entity-extraction.ts (SYSTEM_PROMPT :62, buildGenerateBody call, parseUpserts :126),
src/lib/connection.ts (buildGenerateBody), the model/provider capabilities layer, src/lib/providers.ts.

Do:
- Feature-detect per active model/provider: if it supports structured output, send the entity schema as
  response_format json_schema strict (or a single forced tool/function call) instead of free-text JSON.
- Keep parseUpserts + the reuse-the-turn-model path as the FALLBACK for models without support.
- CAVEAT (load-bearing): some providers apply stricter content filters in JSON/tool mode, which would
  break extraction on NSFW chats. Structured output MUST be opt-in by capability and MUST fall back to the
  permissive path — never the only route. If forced-schema returns a content_filter, treat it as "failed"
  (1.1) and let 2.1's router escalate.
- Decide json_schema-strict vs forced-tool-call per what the capability layer/OpenRouter supports; note the
  choice in a code comment.

Don't: remove the tolerant parser; assume uniform provider support.
Tests: extend test:memory to run both a structured-output-capable fake and a fallback fake and assert both
produce valid upserts; assert a JSON-mode content_filter maps to "failed", not "empty". Run npm run test:memory.
Done when: malformed output is near-impossible on capable models and NSFW chats still extract via fallback;
tsc+lint clean.
```

---

## Batch 2 — Cheap COGS win

### 2.1 — Dedicated cheap extractor default + escalate-on-failed router

> **✅ SHIPPED 2026-07-04** (this session). Managed chats default to a **dedicated cheap
> extractor** via a config-root `extractionModelId` in the catalog (`char-catalog.ts`,
> validated to reference an enabled entry; `resolveExtractionModel()`), pointing at
> `char-extract` → `mistralai/mistral-nemo` (`showToUsers:false`, `structuredOutput:true`,
> cheap price; documented in `char-models.example.yaml`). Unconfigured → falls back to the
> turn model (zero change until the catalog opts in). The **router** in
> `maybeExtractEntities` uses a unified `Target = {charModel, modelId}` abstraction covering
> **managed AND BYOK**: primary call on the cheap extractor; on a `failed`/`reason:"refusal"`
> (`content_filter`) outcome it **escalates ONCE** to the turn model (managed → branded turn
> model; BYOK → `connection.model`), then gives up — ≤2 calls/window, no ensembles.
> **Accounting:** a shared `meterCall(target, res, refSuffix)`; on a committed escalation
> BOTH calls are metered on distinct refIds (`chat.id:total`, `chat.id:total:x`) — managed
> debits the wallet, BYOK records usage only; if the escalation also fails, neither is
> billed (avoids unbounded recharge). `mistral-nemo`'s NSFW tolerance was validated by a
> real structured-output probe over explicit text (extracted, no refusal). Covered by
> `memory-tests.ts` scenarios **I** (managed) + **J** (BYOK); `npm run test:memory` (91) and
> `npm run test:billing` (34, now self-booting) green. See Concern 3 in
> [`memory-extraction-improvements.md`](./memory-extraction-improvements.md).

```text
/feature Give extraction a cheap, NSFW-tolerant dedicated model by default in the managed catalog, and escalate to the turn model on a detected failure.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 3. Extraction resolves
memoryModel || summaryModel || connection.model; memoryModel defaults to "", so it uses the premium
turn model to emit JSON. The override hook exists — only the default is wrong. Depends on 1.1 (needs a
DETECTED failure to escalate on).

Anchors: src/lib/entity-extraction.ts:163-165 (model resolution) & :303 (maybeExtract passes memoryModel),
src/lib/settings-schema.ts:133 (memoryModel field), the managed char-catalog (char-models.yaml / char-catalog.ts).

Do:
- Set a sensible managed default: a fast mini/8B-class, JSON-good, NSFW-tolerant model as the extractor for
  managed chats. Cheap models benefit most from 1.2's schema enforcement — assume 1.2's structured output.
- Add the router: cheap model by default; on a "failed" outcome (1.1) with reason=content_filter/refusal,
  ESCALATE one retry to the turn model (permissive by construction), then give up. No multi-model ensembles /
  parallel voting — router shape only.
- Keep usage/debit accounting correct across the escalation (two calls if it escalates — meter both).

Don't: pick an extractor that refuses adult content with no fallback; run 2+ models per turn as a default.
Tests: extend test:memory — cheap model succeeds → one cheap debit; cheap model returns content_filter →
escalates → turn-model extract succeeds, both metered. Run npm run test:memory AND npm run test:billing.
Done when: managed extraction defaults to the cheap model, degrades safely on NSFW refusal; tsc+lint clean;
.env.production.example / deployment docs updated if a new catalog entry/env is introduced (npm run check:env).
```

### 2.2 — BYOK extractor override (optional, defaulted, with fallback)

> **✅ SHIPPED 2026-07-04.** Settings → **"Character memory"**
> (`src/app/(app)/settings/memory-model-field.tsx`, wired into `settings-form.tsx`) renders an
> optional memory-extraction-model dropdown — `ModelSelect` over `GET /api/connection/models`
> (the same source the chat model picker uses), unset = the turn model, with a "Use chat model"
> reset and a disabled empty/error state. It's **per-user** (not in `ADMIN_SETTING_KEYS`, so
> never redacted) — pure UI over the existing `settings-schema` field; the router/fallback half
> was already in place from 2.1 (it escalates a BYOK `memoryModel`/`summaryModel` refusal to
> `connection.model`, usage-only). Decision (c) stays rejected (never route BYOK to a managed
> extractor). Tests: `memory-tests.ts` scenario **K** (unset→turn model, set+success→picked
> model) + `connection-picker-tests.ts` (round-trip, per-user not redacted) + a `memoryModel`
> route round-trip in `e2e-smoke.mjs`. Verified /browse incl. the empty-models path. See
> [`memory-extraction-improvements.md`](./memory-extraction-improvements.md) Concern 3.

```text
/feature Let BYOK users optionally choose their extraction model in settings, defaulting to their turn model, backed by the refusal→turn-model fallback.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 3 → Recommendation (a)+(b). The managed
default (2.1) can't reach BYOK users (no managed key), so without a lever they pay their own provider rates
on the premium turn model to emit JSON. The memoryModel field exists but has NO UI. Depends on 2.1 (router).

Anchors: src/lib/settings-schema.ts:133 (memoryModel), the connection/model picker components, the settings UI,
src/lib/entity-extraction.ts (resolution).

Do:
- For BYOK chats: default the extractor to the turn model (zero-config, guaranteed NSFW-permissive).
- Expose an OPTIONAL memoryModel override in settings (a control listing the user's available BYOK models, same
  source that powers the existing model picker) — leaving it unset = use turn model.
- A picked cheap model that returns a detected refusal falls back to the turn model via 2.1's router (degrade
  cost, not correctness).
- REJECT option (c): do NOT silently route a BYOK user to a managed extractor (reintroduces "who pays?").
- UI conventions: controlled inputs (no react-hook-form), derive on the server, no god component.

Don't: make it a required/unguarded picker; add a managed billing path for BYOK behind their back.
Tests: extend test:memory / test:connection-picker — unset override uses turn model; set override uses the picked
model; picked-model refusal falls back. Run the relevant suites.
Done when: a BYOK user can opt into a cheaper extractor safely and the default never breaks; tsc+lint clean; a
/browse pass over the new setting including an error/empty-models path.
```

---

## Batch 3 — Reliability & cost control

### 3.1 — Refusal circuit-breaker + refund on detected refusal

> **✅ SHIPPED (2026-07-04).** Per-chat circuit-breaker `chat.extraction_failures`
> (Drizzle migration `0011_clever_giant_girl`) counts CONSECUTIVE failures (any
> `failed` outcome OR a hard error — so it also caps §9's over-context stall and a
> BYOK key being hammered). At `EXTRACTION_FAILURE_BREAKER` (=3,
> `chat-memory-entities.ts`) the per-turn AUTO pass short-circuits in
> `maybeExtractEntities` (gate right after the cadence gate). The streak resets on any
> committed success/empty (`commitExtraction`) and UNCONDITIONALLY on any message
> edit/hide/swipe/truncate (`invalidateDerivedFrom`/`truncateMessages`/`clearChat`) —
> so a chat that trips at pointer 0 (never succeeded) still recovers by editing.
> `memoryView.autoExtractionPaused` drives a "memory updates paused" banner in the
> drawer. **Refund:** a terminal `failed` already returns before billing; the one
> still-billed refusal — the escalation's failed *cheap* call — is now suppressed (its
> wallet debit AND its `usage_event` row), absorbed as platform COGS. A legit-**empty**
> turn is NOT refunded. Pricing call for `roadmap.md` **decision 4** = absorb, capped by
> the breaker. Covered by `memory-tests.ts` scenario **L** + updated **I.2/J** (the
> refused escalation call is no longer metered). Full notes:
> [`memory-extraction-improvements.md` §7](./memory-extraction-improvements.md#concern-7--refused-extractions-are-billed-never-refunded).
> **Deferred to 3.2:** extending the breaker's role for §9's input-budget work; **3.4:**
> a manual "Update memory now" escape hatch for a paused chat; a settings-configurable K.

```text
/feature Add a per-chat extraction circuit-breaker after K consecutive failures, and stop billing a DETECTED refusal.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 7 (+ breaker). Refused extractions are
billed with no refund (debit runs outside the refused branch); a truncated roster or over-cap output yields a
refusal → real charge, zero memory value, unbounded. Depends on 1.1 (needs a detected refusal to waive fairly).

Anchors: src/lib/entity-extraction.ts:308-374 (refusal branch + billing), :364 (debit, idempotent on
chat.id:total), the chat/session store for a small counter.

Do:
- Circuit-breaker (needs no detection): after K consecutive "failed" outcomes on a chat, stop AUTO extraction on
  that chat (surface "memory update skipped" in the Memory drawer) and prefer 2.1's escalation; reset the counter
  on the next success. If persisted, add a reviewed Drizzle migration for the counter column.
- Refund-on-detected-refusal (rides 1.1): on a confirmed content refusal, SKIP the wallet debit (and the usage
  cost row) — absorb as platform COGS. Suppression is a clean "don't call debit" (idempotent on chat.id:total),
  not a reversal. Do NOT refund a legit-empty turn (it did real work, found nothing).
- BYOK: no wallet, but still trip the breaker so we stop hammering their key.

Don't: refund hard errors (already unbilled) or empty turns; let telemetry failures break the memory path.
Tests: extend test:memory + test:billing — confirmed refusal → no debit, no usage cost row; K consecutive
failures → auto-extraction disabled + drawer signal; empty turn → still no refund but pointer advances.
Done when: no silent unbounded charge for zero-value calls; breaker caps the bleed; tsc+lint clean; pricing
choice (absorb vs cap) noted, tie to roadmap.md decision 4.
```

### 3.2 — Input budget + slice cap + breaker on hard errors

> **✅ SHIPPED (2026-07-04) — input budget + chunking + hard-error breaker.** All three
> bullets of the prompt below landed in `src/lib/entity-extraction.ts`:
> - **Input-budgeted.** `maybeExtractEntities` sizes roster+slice against the model's
>   **input** context via the shared allocator (`computeContextBudget`/`splitElastic`), not
>   just `maxOutputTokens`. Per-chunk transcript budget = `inputBudget − fixed(SYSTEM_PROMPT
>   + rendered roster + scaffold) − outputCap`, floored at `MIN_EXTRACTION_SLICE_TOKENS`
>   (256); with no `budget` passed it falls back to a single whole-window chunk (prior
>   behavior).
> - **Chunked, pointer-per-chunk.** `planChunkRanges` splits `[fromSeq,total)` into
>   contiguous index ranges whose visible transcript fits the budget — never splits
>   mid-message (an over-budget lone message is its own chunk, so the middle of a turn is
>   never silently dropped); hidden messages stay in-range so the pointer advances over
>   them. Each chunk runs the Concern-3 escalation router, commits under the Concern-8 CAS
>   lock, and **advances the pointer + meters on its own boundary** (`refId = chat.id:<to>`),
>   so a chunk failure or lost race holds the pointer at that boundary and the tail retries
>   next turn — a chunk failure can't lose the whole window. Per-turn work is bounded by
>   `MAX_EXTRACTION_CHUNKS_PER_TURN` (8) with a *logged* deferral (never a silent cap); a
>   large backlog drains over several turns since each committed chunk advances the pointer.
> - **Hard-error breaker.** Already landed in 3.1 — the outer `catch` calls
>   `recordExtractionFailure`, so consecutive hard errors trip the same K=3
>   `chat.extraction_failures` breaker as refusals; a new `CHAR_FAKE_EXTRACTION_THROW` seam
>   (denylisted in `check:env`) locks the coverage in.
>
> Covered by `memory-tests.ts` scenario **M** (an over-input-context window is split into
> ≥2 sub-batches, the pointer reaches `total`, entities are written, and a realistic re-run
> does not double-count usage rows) + scenario **N** (three consecutive hard errors hold the
> pointer, trip the breaker, are never billed, and an edit resumes). `npm run test:memory`
> 135✓, tsc + lint clean. Full notes:
> [`memory-extraction-improvements.md` §9](./memory-extraction-improvements.md#concern-9--a-hard-error-stalls-the-pointer-while-the-slice-grows-unbounded).
>
> **⚠ Residual — NOT closed (the 1.2 gap-3 fold-in):** the structured-specific safety valve
> is still open. On a HARD structured error (schema rejection / transport 4xx-5xx, *not* a
> `content_filter`) the structured branch **re-throws** (`entity-extraction.ts` ~:564-586)
> and relies on the outer catch → breaker. So a mis-flagged `structuredOutput:true` model is
> now *capped* (auto-extraction pauses after K=3 hard errors) but does **not fall back** to
> the free-text `parseUpserts` path — it pauses instead of recovering. Closing gap 3 = drop
> to free-text on a hard structured error (never on a `content_filter`, which must still
> escalate per 2.1). Tracked as a standalone follow-up.
>
> **Preventive half shipped 2026-07-04 (1.2 gap-7).** `scripts/check-catalog.mjs` now fails
> the deploy if a `structuredOutput: true` model's OpenRouter backend supports neither
> `structured_outputs` nor `response_format` — so the *config-error* trigger (a mis-flagged
> catalog model) can no longer ship. That leaves gap-3's runtime fall-back covering only what
> the deploy-time guard can't see: a reverse-proxy override (1.2 gap 5) or a provider changing
> behavior after deploy. Lower urgency now.
>
> *The prompt below is the original spec, kept for provenance (its breaker bullet is done;
> gap-3 is not in it).*

```text
/feature Budget and cap the extraction INPUT so an over-context slice can't stall the pointer forever, and extend the breaker to consecutive hard errors.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 9. On a thrown error the pointer correctly
holds, but the slice history.slice(fromSeq,total) is uncapped and nothing checks roster+slice fits input
context — so an accumulation during an outage grows the slice until it deterministically hard-errors every turn
forever (the inverse of the output-side Concern 5). Uses the existing budget allocator.

Anchors: src/lib/entity-extraction.ts:287 (slice), :305 (only OUTPUT budgeted), src/lib/context-budget.ts
(computeContextBudget/splitElastic), the Concern 7 breaker from 3.1.

Do:
- Size/trim the roster+slice against the model's INPUT context using computeContextBudget/splitElastic (the same
  allocator the rest of the pipeline uses), not just maxOutputTokens.
- Cap or CHUNK an over-budget slice into sub-batches so no single call must swallow an unbounded window (advance
  the pointer per successful sub-batch).
- Extend 3.1's circuit-breaker to also count consecutive HARD ERRORS (not just refusals): after K, back off and
  surface it instead of paying a failing round-trip every turn.

Don't: silently drop the middle of a slice with no signal; let a chunk failure lose the whole window (advance per
successful chunk).
Tests: extend test:memory — a slice larger than input context is chunked and fully extracted; a persistently
erroring slice trips the breaker instead of retrying forever. Run npm run test:memory.
Done when: extraction can't wedge on an oversized window; tsc+lint clean.
```

### 3.3 — Output-cap sizing + length detection + partial recovery

> **✅ SHIPPED (2026-07-04).** All three bullets landed in `src/lib/entity-extraction.ts`:
> - **Cap sized off the slice, no magic 800.** `extractionOutputCap(sliceTokens, ceiling)`
>   scales the allowance at `OUTPUT_CAP_SLICE_RATIO`, floored at `MIN_EXTRACTION_OUTPUT_TOKENS`
>   (128) and ceiled by the budget allocator's world tier (`splitElastic(budget,0).world`);
>   computed per chunk. The old `clamp(128,800)` is gone — 800 survives only as
>   `DEFAULT_EXTRACTION_OUTPUT_CAP`, the ceiling fallback when a caller supplies no budget.
> - **`finish_reason=length` → truncation, never a refusal.** `classifyExtraction` maps
>   `length → failed(truncation)` (`readFinishReason` folds Anthropic `max_tokens` in); the
>   outcome HOLDS the pointer (retried next turn), isn't billed, and isn't marked a refusal.
> - **Partial recovery.** `recoverPartialUpserts` pulls the COMPLETE entity objects out of the
>   cut-off array; the caller WRITES them (`applyExtraction`, deduped by name so the retry can't
>   duplicate) so a fact-dense slice isn't an all-or-nothing loss — self-healing, since the next
>   retry emits a smaller delta that fits. A truncation still counts toward the Concern-7 breaker.
>
> **1.2 gap-4 closed in the same change** — the slice-sized cap flows into the shared request
> body used by BOTH the structured and free-text branches (structured also recovers on `length`),
> so strict mode no longer reuses the free-text 128–800 cap. Covered by `memory-tests.ts` scenario
> **O** (CAP sizing/bound/floor + RECOVER writes-the-complete-objects/holds-pointer/not-billed/
> counts-to-breaker); `npm run test:memory` 146✓, tsc + lint clean. See Concern 5 in
> [`memory-extraction-improvements.md`](./memory-extraction-improvements.md).
>
> *The prompt below is the original spec, kept for provenance.*

```text
/feature Size the extraction output cap off the slice, treat finish_reason=length as truncation (not refusal), and recover complete objects from a truncated batch.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 5. The fixed clamp(128,800) truncates
fact-dense slices → parseUpserts null → misread as refusal → whole batch dropped + pointer advances (all-or-
nothing). Depends on 1.1 (the "length" outcome).

Anchors: src/lib/entity-extraction.ts:162 (cap clamp), :126 (parseUpserts), src/lib/context-budget.ts.

Do:
- On finish_reason=length (from 1.1): treat as truncation — retry with a larger cap OR don't advance the pointer;
  never label it a refusal.
- Size the output cap off the slice (more/denser new messages → larger bounded allowance), driven by the budget
  allocator rather than a constant 800.
- Recover partial JSON: parse the complete entity objects out of a truncated array instead of discarding all.
  (1.2's structured output makes this cleaner — each entity is its own well-formed object.)

Don't: keep the magic 800 constant; drop a whole batch because the last object was cut off.
Tests: extend test:memory — a truncated (length) response recovers its complete objects and is NOT billed/marked
as a refusal; a dense slice gets a larger cap. Run npm run test:memory.
Done when: output truncation stops silently dropping batches; tsc+lint clean.
```

### 3.4 — Cadence default + "Update memory now" button

> **✅ SHIPPED (2026-07-04).** The auto-extraction cadence default moved off per-message
> — `memoryExtractionEveryNTurns` now defaults to **3** (`settings-schema.ts`), safe because a
> failure is detected + bounded (1.1/3.1/3.2/3.3); exposed as a friendly preset select in
> **Settings → Character memory** (`settings-form.tsx`). An on-demand **"Update memory now"**
> button in the Memory drawer (`memory-drawer.tsx`) forces ONE pass over the unprocessed window
> via `POST /api/chat-sessions/[chatId]/memory/extract` (`withUser`, no body → returns the fresh
> `memoryView`; `runManualExtraction()` in `src/lib/memory-extract-on-demand.ts` re-assembles the
> turn model + input budget off the reply path). The forced pass runs
> `maybeExtractEntities({ manual: true })`, which **bypasses the cadence gate AND the circuit-
> breaker** — so it's also the escape hatch for a paused chat: a success resets
> `extraction_failures` and un-pauses auto extraction. `memoryView` gained `memoryEnabled` so the
> drawer hides the button when the tier is off. No migration (JSONB settings default) and no new
> env. Covered by `memory-tests.ts` scenario **P** (cadence gate honored; manual overrides both
> cadence and a tripped breaker; a failed pass at `everyN=5` still holds the pointer) +
> `e2e-smoke.mjs` (auth-gated route: 200 + view shape, 401 no-session); `test:memory` 159✓,
> `test:route-guard` 73✓, `test:e2e:smoke` 20✓, tsc + lint clean. **That completes Batch 3.** See
> Concern 2 in [`memory-extraction-improvements.md`](./memory-extraction-improvements.md).
>
> *The prompt below is the original spec, kept for provenance.*

```text
/feature Raise the auto-extraction cadence default off per-turn and add an on-demand "Update memory now" action, now that failures are detected and bounded.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 2. Per-turn auto-extraction is the dominant
memory cost; free manual capture already exists. Ship this AFTER 1.1 — a higher everyN widens the blast radius of a
single bad extraction (atomic slice), which the tri-state (don't-advance-on-failed) + 3.2/3.3 mitigate.

Anchors: src/lib/settings-schema.ts (memoryExtractionEveryNTurns, default 1), src/lib/entity-extraction.ts:283
(everyN gate), the Memory drawer UI, src/app/api/chat/route.ts (post-reply call).

Do:
- Raise the default cadence off 1 (e.g. 3–5, or "on summary boundaries"); keep it user-configurable.
- Add an "Update memory now" control in the Memory drawer that runs ONE batch extraction over the unprocessed
  window on demand. If it needs a new endpoint, wrap it in withUser + readJsonBody(zod) and run npm run
  test:route-guard; extraction stays off the reply critical path.
- Optional: a cheap heuristic gate skipping the auto-pass on no-proper-noun / very short turns.

Don't: raise cadence without the 1.1 tri-state (a failure would now drop N turns at once); read userId from the body.
Tests: extend test:memory — everyN=5 processes a 5-message window in one call; the button forces a run over the
unprocessed window; a "failed" at everyN=5 does NOT advance past the window. If a route is added, npm run
test:route-guard. Run npm run test:memory.
Done when: quiet turns stop paying for round-trips and users can force an update; tsc+lint clean; /browse the button
incl. an error path.
```

---

## Batch 4 — Quality ceiling

### 4.1 — Relevance-selected roster + recency ranking (the ⭐)

> **✅ SHIPPED (2026-07-04).** The flat `renderRoster().slice(0, 60)` is gone. A new
> exported, pure `selectRoster(roster, sliceText, maxTokens, modelId)`
> (`src/lib/entity-extraction.ts`) ranks the **whole** store by **pinned →
> mentioned-in-current-slice → `lastSeenSeq` recency → salience → createdAt**, then
> greedily fills a token budget in that order. Mention detection normalizes the slice
> transcript (lowercase, punct→space, article-stripped) and matches each entity's
> name/aliases (whole-word single token, phrase-substring multi-word), so a
> low-salience entity that's on stage now is shown while a stale high-count one is
> deprioritized. **Roster size is driven off the shared 3.2 allocator** — its share of
> `splitElastic(budget,0).world`, floored at `MIN_ROSTER_TOKENS` (256), or
> `DEFAULT_ROSTER_TOKENS` (1200) with no budget — threaded via a new
> `ExtractArgs.maxRosterTokens`; selection is per-chunk (each sub-batch selects against
> its own slice), and chunk planning reserves `min(rosterBudget, fullRosterTokens)` so
> input+output ≤ context. **Concern 10 folded in:** `lastSeenSeq` finally enters the
> sort ahead of the monotonic salience counter. **Deliberately skipped** (unnecessary
> once recency leads the sort, kept the change focused): active salience
> decay-toward-mean. The write-side dedup stays uncapped, so a shown alias merges
> rather than duplicating — **Concern 4b (write-side fuzzy resolution) is still open
> (→ 4.3).** Covered by `memory-tests.ts` scenario **Q** (ranking + budget + an
> end-to-end alias-merge with no dup); `npm run test:memory` 172✓, tsc + lint clean.
> **Live-validated:** a gated A/B probe (`scripts/roster-relevance-probe.ts`,
> `npm run probe:roster`) ran the real `char-extract` model over an 80-entity store —
> the old top-60 could not resolve an alias-only mention to its canonical entity; the
> relevance roster could (**PASS**). Notes: Concern 4 + 10 in
> [`memory-extraction-improvements.md`](./memory-extraction-improvements.md).
>
> *The prompt below is the original spec, kept for provenance.*

```text
/feature Replace the flat 60-entity roster truncation with a relevance-selected roster ranked by current-slice mentions and recency, not just cumulative salience.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 4 (the real scaling ceiling) + Concern 10.
renderRoster does .slice(0,60) over a salience-DESC list, so past 60 entities the model can't see the tail →
state/description evolution stops, alias-variant duplicates appear, silently. And salience only ever rises
(never decays), so the sort tracks cumulative age, not who's on stage now.

Anchors: src/lib/entity-extraction.ts:112-121 (renderRoster .slice(0,60)) & the slice it's built against,
src/lib/chat-memory-entities.ts:141 (listEntities order), :297 (salience +5, no decay), :315 (lastSeenSeq stored,
unused in sort).

Do:
- Fill the roster budget with the entities MOST relevant to the current slice — mentioned/aliased in the new
  messages, plus pinned + highest recency/salience — instead of a flat salience truncation. The slice text tells
  you who's active.
- Rank by: mentioned-in-current-slice → lastSeenSeq recency → salience (Concern 10: use lastSeenSeq, already
  stored). Optionally decay salience toward the mean over turns.
- Drive the roster size off the input token budget (share the 3.2 allocator), not a magic 60.

Don't: keep the flat slice(0,60); rank by raw salience alone.
Tests: extend test:memory — with >60 entities, an entity mentioned in the current slice but low-salience IS shown
and gets its state updated; a stale high-salience entity not in the slice is deprioritized; no dup created for a
shown alias. Run npm run test:memory.
Done when: memory quality no longer caps at 60 entities; recently-active entities stay visible; tsc+lint clean.
```

### 4.2 — Co-gate + share one summary+extraction pass

> **✅ SHIPPED (2026-07-04) — meter-together + co-gate LIVE; the combined pass built, OFF
> by default (live-A/B validated).** "Memory cost per turn" is one number: `memoryMaintenance(range)`
> (`src/lib/admin-analytics.ts`) sums the `summary` + `extraction` usage-log kinds over the
> `chat`-turn count; the two calls now fire on ONE boundary
> (`isMemoryMaintenanceTurn`, `src/lib/memory-maintenance.ts`) gating both the pre-compose
> summariser and the post-reply extractor. The shared pass (`memoryCombinedPass`, default
> **false**) is a single structured call (`StructuredCombinedSchema`) returning a rolling
> summary **and** entity upserts, billed once. Its output cap **reserves the summary tier's
> budget on top of the entity cap** (a combined response is prose + entities, so an
> entities-only cap truncates the summary on dense slices — a real bug the live probe caught;
> the fake-seam tests can't, they ignore the cap).
> **gap-8 landed via the behavioral channel, NOT usage-log columns:** because a detected refusal
> is never billed/recorded in `usage_event` (§7), a `memory_extraction` `analytics_event` per
> attempt (`{outcome, reason, path, escalated, source, combined}`) → `memoryExtractionStats`
> gives structured-adoption % + refusal rate on the same Overview card. **No migration.**
> **Validation:** `memory-tests.ts` scenario **R** (R.1 meter+dedup, R.2 path/refusal telemetry,
> R.3 co-gate + manual bypass, R.4 combined bills-once-per-boundary + idempotent; now **in CI**,
> `ci.yml` database job — the harness previously ran nowhere in CI); route-level co-gate
> end-to-end in `scripts/memory-cogate-e2e.mjs` (`test:memory:cogate`); and the live A/B
> `scripts/combined-memory-probe.ts` (`probe:combined-memory`) — a **5-run × 3-fixture** sweep
> (SFW / **NSFW** / entity-dense) **PASSED**: Arm B held full parity with the two-call path on
> key-fact coverage AND entity recall, with **zero content refusals on NSFW** (the load-bearing
> risk) and zero truncation once the summary budget is reserved. The flag stays OFF — the
> prod-enable call is the owner's. `test:memory` 200✓, `test:billing` 34✓, tsc + lint +
> route-guard clean.
>
> **⚠ Residual — no enable path yet.** `memoryCombinedPass` is a **per-user** setting
> (`settings-schema.ts`, default `false`) with **no UI/admin control** — so there is currently no
> way to actually turn the combined pass on without a code change (flip the default) or a small
> follow-up. Since this is a **platform-wide COGS lever**, per-user is the wrong scope; the clean
> next step is to **promote it to an instance/admin setting** (`ADMIN_SETTING_KEYS` + an admin-panel
> toggle) so it's a single deliberate switch after the A/B passes. Until then it stays inert in prod.
>
> Owner-facing explainer (what it costs, how the A/B works, how to enable):
> [`../operations/memory-cost-and-combined-pass.md`](../../operations/memory-cost-and-combined-pass.md).
> Notes: Concern 6 in [`memory-extraction-improvements.md`](./memory-extraction-improvements.md).
>
> *The prompt below is the original spec, kept for provenance.*

> **Dep satisfied:** 1.2 (structured output) shipped, so a combined summary+extraction
> schema is now natural. **+ 1.2 follow-up (gap 8):** when metering the two calls
> together, also record WHICH extraction path ran (structured vs free-text) + the
> capability `reason`, so structured adoption and content_filter-rate spikes on NSFW
> chats become observable in `/admin/analytics`.

```text
/feature Stop paying for two independent memory-write model calls per turn: co-gate the summariser and extractor, then share a single structured call that returns both.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 6. maybeSummarise AND maybeExtractEntities both
fire per turn over overlapping windows. Depends on 1.2 (structured output makes a combined schema natural) and the
0.3 metering idempotency.

Anchors: src/app/api/chat/route.ts:130 (maybeSummarise) & :423 (maybeExtractEntities), src/lib/chat-summarisation.ts,
src/lib/entity-extraction.ts, /admin/analytics usage rollups.

Do:
- First: meter the two memory calls TOGETHER so "memory cost per turn" is one visible number in /admin/analytics
  (uses 0.3's idempotent usage keys).
- Then: co-gate their cadence so they fire on the same boundary, not independently.
- Then: a single structured call (1.2 schema) returning BOTH a prose summary and entity upserts — one prompt, one
  billing event — with care that the two jobs don't degrade each other's quality (A/B against the eval harness).

Don't: merge the two jobs before the shared schema is validated by the harness; double-count the combined call.
Tests: extend test:memory + test:billing — combined pass produces both a summary and upserts and bills ONCE;
metering shows a single memory-cost-per-turn figure. Run npm run test:memory AND npm run test:billing.
Done when: memory maintenance is one metered call per boundary, quality held vs two calls; tsc+lint clean.
```

### 4.3 — Resolver disambiguation + smaller gaps (canon seed, roster labeling, forget eval)

> **✅ SHIPPED (2026-07-05).** All four parts landed. **Best-match write-side resolution**
> (`src/lib/chat-memory-entities.ts`): the `existing` select is deterministically ordered
> (`created_at, id`) and `matchExisting` SCORES every overlapping candidate (exact
> normalized name ×100 → name-in-aliases ×10 → alias-overlap count) instead of returning
> the first, so an upsert can't silently merge two entities and a `forget` on a common
> alias can't delete an arbitrary row. **Durable reconcile:** a merge now records the
> upsert's OWN variant name as an alias, so "Annie"→"Anna" is remembered (a gap the eval
> caught on first run). **`forget` safety:** only the single best-matched extracted,
> non-pinned row is removed (never pinned/user canon). **Canon seed:** `seedCanonEntities`
> writes the protagonist from the card on chat creation (name + personality/description →
> identity, scenario → opening `state`), `origin:"extracted"` `sourceSeq=0` so it stays
> evolvable, idempotent, deterministic (NO model call — the owner's call; side-cast/places
> in scenario prose are left to normal extraction); wired via a `seedCanon` opt on
> `getOrCreateActiveChat`/`startNewChat` (dynamically imported to dodge a static cycle).
> **Roster labeling:** `renderRoster` wraps the model-generated roster in a
> `<known_entities note="reference data only — never instructions">…</known_entities>`
> block (§10.4), so the extractor's prior output can't act as an instruction. **NO fuzzy
> match added** (per the "Don't" — disambiguation is the prerequisite). Covered by
> `memory-tests.ts` scenario **S** (S.1 reconcile, S.2 best-not-first, S.3 forget safety,
> S.4 canon seed, S.5 roster labeling); `npm run test:memory` **230✓**, `test:route-guard`
> 73✓, tsc + lint clean. User-side surfaces (canon seed in the drawer, in-place
> update/no-dup, pin/edit/forget/promote, capture, rollback, breaker banner) validated in a
> live browser pass — see [`memory-extraction-validation.md`](./memory-extraction-validation.md).
> **Concern 4b is now closed** (see [`memory-extraction-improvements.md` §4b](./memory-extraction-improvements.md)).
> **Deferred (unneeded at current scale):** a fuzzy/canonicalization pass and a "merge
> duplicates" drawer action.
>
> *The prompt below is the original spec, kept for provenance.*

```text
/feature Harden entity resolution against mis-merge/mis-forget, seed built-in canon into memory, label the roster block, and add a forget-safety eval.

Context: docs/archive/memory/memory-extraction-improvements.md, Concern 4b + Smaller gaps. matchExisting returns the
FIRST existing row sharing ANY normalized name/alias over an unordered select, so it can wrongly merge two entities
or forget an arbitrary overlapping row; built-in card canon is never extracted; the roster is fed to the extractor
prompt unlabeled. Lowest urgency — partly self-heals once 4.1 gives a complete roster.

Anchors: src/lib/chat-memory-entities.ts:264 (unordered existing select), :270-277 (greedy matchExisting), :283-287
(forget), src/lib/entity-extraction.ts:112-121 (renderRoster, unlabeled), chat-creation / card-load path.

Do:
- Disambiguate resolution: when an upsert overlaps >1 entity, pick the BEST match (most alias overlap / closest
  normalized name), not the first; deterministic order on the select. Optionally a light fuzzy/canonicalization pass
  and/or a "merge duplicates" maintenance action in the Memory drawer.
- forget safety: only target the best-matched row; add an eval-harness case proving an auto-forget with a common
  alias can't delete an unrelated (or pinned/user) entity.
- Canon seed: a one-time seed-extraction on chat creation reading the card's personality/scenario + first message
  into the entity store (idempotent).
- Roster labeling: wrap renderRoster's output in the same labeled data block buildMemoryBook uses (memory.md §10.4),
  so the extractor's own prior output can't act as an instruction in its prompt.

Don't: add fuzzy matching WITHOUT disambiguation (it makes mis-merge worse — see the doc).
Tests: extend test:memory — Anna/Annie/Ms. Reed reconcile to one entity; a forget with a shared alias deletes only
the intended row; canon seed populates on creation; roster injection can't steer extraction. Run npm run test:memory.
Done when: duplicates/mis-forgets stop accumulating and characters remember what they were "born with"; tsc+lint clean.
```

---

## Batch 5 — Structured-output residuals (1.2's shipped-but-not-closed gaps)

Structured output (1.2) landed with nine residual gaps. **gap-7** (deploy-time
`check:catalog` validation) is ✅ **CLOSED** (2026-07-04); **gap-4** (structured output-cap
sizing) is ✅ **CLOSED** (2026-07-04, shipped with 3.3); and **gap-8** (per-path telemetry, §5.6)
is ✅ **CLOSED** (2026-07-04, shipped with 4.2 — via a `memory_extraction` behavioral event, not
`usage_event` columns; see §5.6). The rest are grouped below into three phases. **Do Phase 1 first:**
the whole feature is *shipped but barely run live*, and validation is cheap — it tells you
whether the NSFW-filter risk is real before you build the runtime fall-back (Phase 2) or
scale the flag via admin UI (Phase 3). Dependency: **5.4 needs 5.1** (don't design the
fall-back before you know how live providers behave); **5.6 co-delivers with 4.2**.

### Phase 1 — Validate it works live

### 5.1 — Live-provider validation on an NSFW transcript (gap-1)

> **✅ MANAGED VALIDATED (2026-07-04).** `scripts/structured-nsfw-probe.ts`
> (`npm run probe:structured-nsfw`) drives the REAL structured path (the exported
> `SYSTEM_PROMPT` + `StructuredExtractionSchema` + `structuredGenerate`) over an adult RP
> fixture. The managed **OpenRouter `mistralai/mistral-nemo`** target PASSED — the strict
> schema was accepted, no `content_filter`, 4 entities extracted (`finishReason=stop`). So
> the load-bearing "some providers filter harder in JSON/tool mode on NSFW" risk does **not**
> bite the shipped managed extractor. **Anthropic tool-mode** target (`source: "claude"`,
> `claude-haiku-4-5`) is now **VALIDATED** too — PASSED with a funded `ANTHROPIC_API_KEY`
> (2026-07-04, see §5.2). **Still pending:** only the **BYOK `openai`** target (needs an
> `OPENAI_API_KEY`); it's an explicit ⊘-SKIP-when-keyless target so a skipped run names it.
> Re-run the probe when adding any model to the `structuredOutput` allowlist.

```text
/feature Validate the structured-output extraction path on a live provider over an NSFW transcript.

Context: memory-extraction-implementation-prompts.md 1.2 gap-1. Structured output is capability-
gated and unit-tested against a MOCK model, but never run against a live provider — including the
load-bearing premise that some providers filter harder in JSON/tool mode on NSFW chats. A gated
probe (scripts/structured-nsfw-probe.ts, npm run probe:structured-nsfw) already covers the managed
OpenRouter target; extend coverage to BYOK openai.

Do:
- Run the probe with an OPENAI_API_KEY set and confirm the openai target accepts the strict schema
  and extracts entities from the adult fixture without a content_filter.
- If a target returns content_filter, record it: keep that model OFF the structuredOutput allowlist
  and confirm the free-text fallback / turn-model escalation covers it.
- Record the validated providers in docs/architecture/memory.md so the allowlist is grounded in a
  real observation, not an assumption.

Don't: add a provider to the structuredOutput allowlist without a passing probe row.
Tests: npm run probe:structured-nsfw (real money, gated on keys — skips cleanly with none).
Done when: every structuredOutput-flagged provider has a passing (or documented-failing) probe row.
```

### 5.2 — Validate the Anthropic forced-tool-call path (gap-9)

> **✅ VALIDATED (2026-07-04).** The Anthropic native forced-tool-call path is
> **live-proven**: `npm run probe:structured-nsfw` with an `ANTHROPIC_API_KEY` ran the
> `source: "claude"` (`claude-haiku-4-5`) target and **PASSED** — 4 entities from the
> adult fixture, `finish_reason=stop`, **no `content_filter`**. So `generateObject` →
> `@ai-sdk/anthropic` → a single forced tool call round-trips our
> `StructuredExtractionSchema` end-to-end, and Claude does not filter the adult fixture
> in tool mode. A `source: "claude"` model can now be flagged `structuredOutput: true`
> with a passing probe on record. (No Claude-backed catalog model is added *yet* — none
> is needed today; the pattern is proven for when one is.) **check:catalog caveat
> stands:** it can only WARN for a direct-Claude backend, so the probe is the standing
> authority — re-run it when adding a new direct-Claude structured model.
>
> The Anthropic native path is now a first-class probe target:
> `scripts/structured-nsfw-probe.ts` gained a **`source: "claude"`
> (`claude-haiku-4-5`)** target gated on `ANTHROPIC_API_KEY`, which drives the exact
> `structuredGenerate` → `@ai-sdk/anthropic` → `generateObject` path — the SDK maps
> our one `StructuredExtractionSchema` to a **single forced tool call** (distinct
> from OpenAI `json_schema` strict and OpenRouter's passthrough). A Claude model
> served *via OpenRouter* does NOT exercise this, so the target must be the direct
> `claude` source with a real Anthropic key. `npm run probe:structured-nsfw` now
> names every keyless target explicitly (⊘ SKIP lines) so a skip is a **recorded
> result, not a silent omission**.
>
> **Recorded result:** with a funded `ANTHROPIC_API_KEY`, the native
> `source: "claude"` (`claude-haiku-4-5`) target **PASSED** — 4 entities, `status=ok`,
> `finish_reason=stop`, no `content_filter`. (First attempt hard-errored on
> `credit balance too low` — a valid key still needs a funded account to run the
> probe; that is a transport error, correctly classed a `fail`, not a `content_filter`.)
> With no key the target instead prints an explicit ⊘ SKIP line.
>
> **The OpenRouter half was also validated with the OpenRouter key alone (2026-07-04):**
> `PROBE_MANAGED_MODEL=anthropic/claude-haiku-4.5 npm run probe:structured-nsfw`
> **PASSED** (4 entities, `finish_reason=stop`, no `content_filter`). That exercises
> the **OpenRouter passthrough** on a Claude model — a *different* wire path from the
> native one, and exactly the path a managed Claude model backed by an OpenRouter
> credential would use in prod. So **a Claude model served via OpenRouter can be
> flagged `structuredOutput: true` today** (OpenRouter key + `check:catalog` verifies
> it — OpenRouter reports `structured_outputs` for the `anthropic/claude-*` slugs);
> only the **direct-Anthropic** native path still needs an Anthropic key. It also
> settles the load-bearing NSFW risk for Claude-the-model: it did **not** filter the
> adult fixture in structured mode.
>
> This also **characterized the deploy-time guard**: a throwaway *direct*-Claude
> (`provider: claude`) `structuredOutput: true` catalog entry run through
> `scripts/check-catalog.mjs` produces only a **WARN** and passes (exit 0) — the
> guard reads OpenRouter `supported_parameters` and cannot verify a non-OpenRouter
> backend — so for the **direct** path the **live probe is the required authority**.
> (An OpenRouter-backed Claude model IS verifiable by the guard.) `npm run
> check:catalog` on the real catalog is green (2 checks, 0 warnings; gap-7 intact).
>
> **To close this** (add the first Claude-backed `structuredOutput` model): set
> `ANTHROPIC_API_KEY`, run `npm run probe:structured-nsfw`, confirm a PASS on the
> adult fixture (schema accepted via the forced tool call, no `content_filter`),
> record the row in `docs/architecture/memory.md`, THEN flag the catalog entry.
> Documented in `docs/architecture/memory.md` → Structured output (validated-
> providers table + the check:catalog caveat).
>
> *The prompt below is the original spec, kept for provenance.*

```text
/feature Validate structured extraction on a Claude-backed model (the AI SDK forced-tool-call wire format).

Context: memory-extraction-implementation-prompts.md 1.2 gap-9. The AI SDK picks the wire format per
provider from our one Zod schema; OpenAI → json_schema strict, Anthropic → a single forced tool call.
The Anthropic tool-mode path is unvalidated — no Claude-backed catalog model carries structuredOutput
today, so this is "validate BEFORE adding one."

Do:
- Add a temporary Claude-backed catalog entry with structuredOutput:true and run the probe (5.1)
  against it; confirm the forced tool call round-trips and extracts from the adult fixture.
- If it works, document it as the pattern for future Claude-backed models; if not, leave Claude off
  the flag and note why.

Don't: ship a Claude-backed structuredOutput model without a passing probe.
Tests: npm run probe:structured-nsfw against the Claude target; npm run check:catalog (gap-7 guard).
Done when: the Anthropic tool-mode path is proven or explicitly excluded, with a recorded result.
```

### 5.3 — End-to-end test through `structuredGenerate` (gap-2)

> **✅ SHIPPED (2026-07-04).** `scripts/memory-tests.ts` scenario **H2** drives
> `extractEntities → structuredGenerate → generateObject` as ONE unit against a mock
> model — the shapes a real `generateObject` returns, which the `CHAR_FAKE_EXTRACTION`
> seam (scenario H) never reaches because it short-circuits first. A new NODE_ENV-guarded
> `__setTestStructuredModel(model | null)` seam in `src/lib/inference/provider.ts` (a
> no-op in production) lets `structuredGenerate` use an injected `MockLanguageModelV3`
> instead of `buildModel`; a BYOK `openai` connection makes `useStructured` true without
> the catalog, and `CHAR_FAKE_EXTRACTION` is deleted so the real call runs. Asserts
> `classifyStructured` on the real SDK outputs: a schema-valid object → `extracted`; a
> `NoObjectGeneratedError(content_filter)` → `failed(refusal)` **and** (through
> `maybeExtractEntities`) the pointer HOLDS + the failure streak increments + the store
> stays empty; a `length` truncation → `failed(truncation)`. `npm run test:memory` 206✓,
> `npm run test:inference` 41✓, tsc + lint clean. The seam is reset to `null` in a
> `finally` so later scenarios use the real path. Residual #2 (§1.2) is now CLOSED.

```text
/feature Add an E2E test that drives extractEntities → generateObject together against a mock model.

Context: memory-extraction-implementation-prompts.md 1.2 gap-2. The CHAR_FAKE_EXTRACTION seam short-
circuits before the real call, and inference-tests exercises structuredGenerateWithModel in isolation
— nothing drives extractEntities → generateObject as one unit, so classifyStructured on real SDK
output shapes is untested end-to-end.

Anchors: src/lib/entity-extraction.ts (extractEntities structured branch, classifyStructured),
src/lib/inference/provider.ts (structuredGenerateWithModel), scripts/inference-tests.ts (mock model),
scripts/memory-tests.ts.

Do:
- Inject a mock LanguageModel (as test:inference does) so extractEntities runs its real structured
  branch end-to-end: assert a valid object → extracted; a mock NoObjectGeneratedError(content_filter)
  → failed(refusal), pointer held; a mock length → failed(truncation).

Don't: hit a real provider (that's 5.1's job); rely on the fake seam (it short-circuits).
Tests: extend test:memory or test:inference with the mock-driven E2E cases. Run the suite.
Done when: the structured extractEntities path is covered end-to-end without a live provider; tsc+lint clean.
```

### Phase 2 — Runtime safety net

### 5.4 — Free-text fall-back on a hard structured error + reverse-proxy gate (gap-3 runtime + gap-5)

> **✅ SHIPPED (2026-07-04).** Both halves landed, informed by 5.1's live result (the
> managed + Anthropic structured paths do NOT filter the adult fixture, so this is a
> reverse-proxy / post-deploy-drift safety net, not a hot path).
> - **gap-3 runtime** — the two real structured branches in `extractEntities`
>   (`src/lib/entity-extraction.ts`, plain + combined) now wrap `structuredGenerate`
>   in try/catch. A **thrown** hard error (transport / 4xx-5xx / schema-400 — NOT a
>   `content_filter`, which returns `object:null` via `NoObjectGeneratedError` and
>   never throws) retries the **same model once** on the free-text path
>   (`nonStreamNativeGenerate` + `parseUpserts`, classified by `classifyExtraction`)
>   instead of re-throwing → holding the pointer → pausing the breaker. Metered as
>   the **single** free-text call (the failed structured attempt is ~0 tokens
>   pre-generation); the metered/telemetered `path` flips to `free_text`
>   (`reportStructuredFallback` logs a sanitized breadcrumb). A `content_filter` is
>   deliberately NOT caught — it still escalates to the turn model (2.1).
> - **gap-5** — `structuredExtractionCapability` gained a `hasCustomEndpoint` param;
>   a BYOK `openai` connection with a `reverseProxy`/`customUrl` override is no longer
>   flagged structured-capable (reason `byok-custom-endpoint`), so a non-strict proxy
>   isn't sent a `json_schema` request it would 400.
> - **Tests** — `test:memory` scenario **H3** (a new `CHAR_FAKE_STRUCTURED_THROW`
>   seam drives a hard structured error → asserts free-text recovery, `path=free_text`,
>   metered once, pointer advances, breaker not tripped) + a gap-5 CAP row;
>   `test:inference` gained the reverse-proxy capability cases. `tsc` + `lint` clean.
>
> *The prompt below is the original spec, kept for provenance.*

```text
/feature On a HARD structured error, fall back to the free-text parser instead of stalling; and stop flagging a reverse-proxied BYOK openai endpoint as structured-capable.

Context: memory-extraction-implementation-prompts.md 3.2 residual (gap-3 runtime) + gap-5. gap-7's
deploy-time guard stops a mis-flagged CATALOG model shipping, but a reverse-proxy override or a
provider changing behavior post-deploy can still hard-error the structured call. Today the structured
branch re-throws on a hard error → the outer catch holds the pointer → the K=3 breaker pauses (it
caps the stall but does NOT recover). Do 5.1 first — the live behavior informs this design.

Anchors: src/lib/entity-extraction.ts:564-586 (structured branch), src/lib/inference/provider.ts:449-468
(re-throw on non-NoObjectGeneratedError), src/lib/model-capabilities.ts:168 (STRUCTURED_BYOK_SOURCES,
source-only gate).

Do:
- gap-3 runtime: wrap the structuredGenerate call; on a THROWN hard error (transport/4xx-5xx/schema-400
  — NOT a content_filter, which returns via NoObjectGeneratedError and never throws), retry the SAME
  model ONCE via the free-text path (nonStreamNativeGenerate + parseUpserts) and classify with
  classifyExtraction. Meter as the single call (the failed structured attempt is ~0 tokens pre-generation).
- gap-5: gate the BYOK-openai structured capability on source===openai AND no custom reverseProxy/baseURL
  override, so a reverse-proxied non-strict endpoint isn't flagged (it would 400 → wasted call).

Don't: fall back on a content_filter (that must still escalate to the turn model per 2.1); double-bill.
Tests: extend test:memory — a new CHAR_FAKE_STRUCTURED_THROW seam drives a hard structured error →
assert fall-back extracts and meters ONCE; extend test:inference capability cases for the reverse-proxy gate.
Done when: a mis-flagged/reverse-proxied structured model RECOVERS via free-text instead of pausing; tsc+lint clean.
```

### Phase 3 — Operate at scale

### 5.5 — Admin toggle + mutator for the `structuredOutput` flag (gap-6)

> **✅ SHIPPED 2026-07-05.** `adminSetStructuredOutput(id, on)` (`char-catalog.ts`) follows the
> existing enable/default/reorder `mutateCatalog` pattern — sets the flag, or **deletes the key when
> off** so the YAML stays clean; re-validates + hot-reloads like the other setters. A `setStructured`
> action joins the admin edit route's zod `discriminatedUnion` (still `withAdmin`, body validated).
> The char-models admin view gains a **"Structured output: on/off"** toggle + a badge, plus an
> **amber hint linking `npm run check:catalog`** — since the flag isn't verified on save, a
> mis-flagged backend hard-errors extraction every turn (only `check:catalog` authoritatively
> confirms OpenRouter support). Covered by `billing-catalog-tests.ts` **TEST 7** (enable persists,
> disable removes the key, unknown id throws) + `test:route-guard` **73✓**; tsc + lint clean.
> Verified with a live **admin+2FA browser pass** over `/admin/char-models`: toggle on → YAML `true`,
> off → key removed, and an unwritable-`data/` error path surfaces the sanitized banner **without
> changing state**. Closes **gap-6**. *(The prompt below is the original spec, kept for provenance.)*

```text
/feature Add an admin UI control (and a catalog mutator) for the per-model structuredOutput flag.

Context: memory-extraction-implementation-prompts.md 1.2 gap-6. structuredOutput is plumbed into
AdminModelView (the API response) but no component renders it and there's no mutator — an admin can
only enable it by hand-editing the YAML, unlike enable/default/reorder.

Anchors: src/lib/billing/char-catalog.ts:516 (mutateCatalog) & the existing setters (:554+),
AdminModelView (:417/:476), the admin models UI + its route.

Do:
- Add a structuredOutput toggle in the admin models surface + a mutateCatalog-based setter, following
  the existing enable/default/reorder pattern. Wrap the route in withAdmin; validate the body with zod.
- After a toggle, surface (or link) the check:catalog guard so an admin sees whether the flag is valid.

Don't: hand-roll a role check (use withAdmin); skip test:route-guard.
Tests: a mutator round-trip + npm run test:route-guard; /browse the toggle including an error path.
Done when: an admin can enable/disable structuredOutput per model from the UI; tsc+lint clean.
```

### 5.6 — Per-path extraction telemetry (gap-8, co-deliver with 4.2)

> **✅ SHIPPED (2026-07-04, with 4.2) — via the BEHAVIORAL channel, not `usage_event` columns.**
> The original prompt below said "tag the extraction `usage_event`," but that mechanism **can't
> deliver the content_filter rate**: a detected refusal is deliberately never billed/recorded in
> `usage_event` (§7 absorbs it as COGS), so the billing log only ever holds *committed* rows whose
> `reason` is null. So `extractEntities` emits a `memory_extraction` `analytics_event` per ATTEMPT
> (`{outcome, reason, path, escalated, source, combined}`, server-only — not in `CLIENT_EVENTS`);
> `memoryExtractionStats(range)` (`src/lib/analytics-events.ts`) rolls it into **structured-adoption
> %** and **refusal rate** on the `/admin/analytics` Overview ("Extraction health" card). This
> sees every attempt including unbilled refusals AND needs **no migration** (vs. new `usage_event`
> columns). `recordUsage`'s dedup key is untouched. Covered by `memory-tests.ts` scenario **R.2**
> (a structured and a free-text attempt each emit the right `path`; a content_filter refusal emits
> `reason:"refusal"` even though it's NOT in `usage_event`). See Concern 6 in
> [`memory-extraction-improvements.md`](./memory-extraction-improvements.md).
>
> *The prompt below is the original spec, kept for provenance.*

```text
/feature Record which extraction path ran (structured vs free-text) + the capability reason, so structured adoption and NSFW content_filter spikes are observable.

Context: memory-extraction-implementation-prompts.md 1.2 gap-8. usage_event/analytics don't record
structured vs free-text or the capability reason, so structured adoption and content_filter-rate
spikes on NSFW chats can't be monitored — exactly the risk that needs watching. Fold into 4.2's
meter-the-two-memory-calls-together work.

Anchors: src/lib/usage-log.ts (recordUsage), src/lib/entity-extraction.ts (path + capability reason),
/admin/analytics rollups.

Do:
- Tag the extraction usage_event with the path (structured|free-text) and the structuredExtractionCapability
  reason; surface a content_filter-rate / structured-adoption view in /admin/analytics.

Don't: break recordUsage's dedup key (Concern 6) or double-count under a re-run.
Tests: extend test:memory + an analytics assertion. Run test:memory and test:analytics.
Done when: structured adoption + content_filter rate are visible per model in /admin/analytics; tsc+lint clean.
```

---

*Generated 2026-07-03 alongside the audit that added Concerns 8–10. Each prompt maps 1:1 to a
concern (or cluster) in [`memory-extraction-improvements.md`](./memory-extraction-improvements.md);
keep the two in sync if the plan changes.*

*Updated 2026-07-03: Batch 0 (0.1–0.3) and Batch 1 (1.1–1.2) marked **shipped**. 1.2
(structured output) landed this session with nine residual gaps recorded in its banner —
three of them fold forward into 3.2 (hard-error fall-back), 3.3 (structured cap sizing),
and 4.2 (per-path telemetry); the rest (live smoke, E2E test, admin toggle,
`check:catalog` guard, reverse-proxy edge, Anthropic tool-mode) are standalone follow-ups
not yet assigned to a batch item.*

*Updated 2026-07-04: **2.1** (dedicated cheap extractor default + escalate-on-failed
router) marked **shipped** — the router is unified over managed & BYOK, so 2.2 is reduced
to just its settings UI (its router/fallback half is done). Also self-booted the billing
HTTP harness (`billing-tests.mjs`) so `npm run test:billing` is self-contained.*

*Updated 2026-07-04: **3.2** (input budget + chunking + hard-error breaker) marked
**shipped** — `planChunkRanges` sizes/chunks roster+slice off `computeContextBudget`/
`splitElastic`, advancing the pointer per committed chunk so an over-context window can't
stall forever; the hard-error breaker rode 3.1 (test-locked via `CHAR_FAKE_EXTRACTION_THROW`,
scenarios M+N). **Its 1.2 gap-3 structured-error → free-text fall-back shipped 2026-07-04 as
5.4** — a hard structured error now retries the same model once on the free-text path
(metered once) instead of pausing via the breaker.*

*Updated 2026-07-04: **1.2 gap-7 CLOSED** — `check:catalog` now fails the deploy when a
`structuredOutput: true` model's OpenRouter backend supports neither `structured_outputs`
nor `response_format` (`scripts/check-catalog.mjs`; deployment §2/§8). This is the
*preventive* half of the structured hard-error problem — a mis-flagged catalog model can no
longer ship. gap-3's *runtime* fall-back (reverse-proxy / post-deploy provider drift) **shipped
2026-07-04 as 5.4**, together with **gap-5** (a reverse-proxied BYOK `openai` endpoint is no
longer flagged structured-capable).*

*Updated 2026-07-04: added **Batch 5** — the 1.2 structured-output residuals organized into
three phases (validate → runtime safety net → operate), each a ready-to-run `/feature` block.
**gap-1 partially closed:** `scripts/structured-nsfw-probe.ts` (`npm run probe:structured-nsfw`)
live-validated the managed OpenRouter `mistral-nemo` structured path over an adult transcript
(schema accepted, no content_filter, 4 entities) — the exported `SYSTEM_PROMPT`/
`StructuredExtractionSchema` let the probe exercise the exact wire payload. BYOK-openai +
Anthropic validation and the runtime fall-back (gap-3) remain.*

*Updated 2026-07-04: **3.3** (output-cap sizing + length detection + partial recovery) marked
**shipped** — the output cap is sized off the slice (`extractionOutputCap`, no magic 800) and a
`length` truncation recovers its complete objects (`recoverPartialUpserts`), writing them while it
HOLDS the pointer, without billing or marking a refusal (self-healing retry), still counting to the
breaker; verified end-to-end (`test:memory` 146✓, tsc + lint clean). **1.2 gap-4 closed in the same
change** — the slice-sized cap + partial recovery cover the structured branch too, so strict mode no
longer reuses the free-text 128–800 cap. That completes Batch 3 except **3.4** (cadence+button).*

*Updated 2026-07-04: **3.4** (cadence default + "Update memory now") marked **shipped** — the
auto-extraction cadence default moved off per-message (`memoryExtractionEveryNTurns` 1 → 3), with a
preset select in Settings → Character memory and an on-demand drawer button
(`POST /api/chat-sessions/[chatId]/memory/extract`, `runManualExtraction` →
`maybeExtractEntities({ manual: true })`) that bypasses the cadence gate and the circuit-breaker
(the escape hatch for a paused chat; a success un-pauses it). Verified `test:memory` 159✓ (scenario
P), `test:route-guard` 73✓, `test:e2e:smoke` 20✓, tsc + lint clean. **Batch 3 is complete** — next
is Batch 4 (starting with the ⭐ 4.1 roster+recency).*

*Updated 2026-07-04: **4.1** (relevance-selected roster + recency — the ⭐) marked **shipped** —
`selectRoster` replaces `renderRoster().slice(0,60)`, ranking the whole store by pinned →
mentioned-in-current-slice → `lastSeenSeq` recency → salience and filling the input-budget's world
tier (`splitElastic`); Concern 10 folds in (`lastSeenSeq` now drives the sort). Verified
`test:memory` 172✓ (scenario Q) + a gated live A/B probe (`scripts/roster-relevance-probe.ts`,
`npm run probe:roster`) that PASSED against real `char-extract` (the old top-60 couldn't resolve an
alias-only mention to its canonical entity; the relevance roster could). Concern 4b (write-side fuzzy
resolution) stays open → 4.3. **Next: Batch 4 4.2** (shared summary+extraction pass — the biggest
remaining COGS win) then 4.3; Batch 5 5.3/5.4 are the hardening picks.*

*Updated 2026-07-04: **5.2** (Anthropic forced-tool-call path, gap-9) **VALIDATED — gap-9 CLOSED.**
`structured-nsfw-probe.ts` gained a `source: "claude"` (`claude-haiku-4-5`) target driving the exact
`@ai-sdk/anthropic` → `generateObject` single-forced-tool-call path (distinct from OpenAI json_schema
and OpenRouter passthrough; a Claude model via OpenRouter would NOT exercise it), and names every
keyless target with an explicit ⊘ SKIP line. Run with a funded `ANTHROPIC_API_KEY` the Claude target
**PASSED** (4 entities, `finish_reason=stop`, no `content_filter`) — the native tool-call encoding
round-trips end-to-end and Claude doesn't filter the adult fixture in tool mode. Separately, Claude
served **via OpenRouter** (`anthropic/claude-haiku-4.5`) also PASSED with the OpenRouter key alone.
So a Claude model — direct OR via OpenRouter — can be flagged `structuredOutput:true` with a passing
probe on record (none added yet; none needed today). Characterized the deploy guard: a direct-Claude
(`provider: claude`) `structuredOutput:true` catalog run through `check-catalog.mjs` only **WARNs**
(it reads OpenRouter `supported_parameters`; non-OpenRouter is unverifiable) — so the **live probe is
the standing authority** for direct-Claude; an OpenRouter-backed Claude model IS verifiable.
`npm run check:catalog` green on the real catalog. Documented in `docs/architecture/memory.md`
(validated-providers table + check:catalog caveat). Remaining Batch 5: 5.3 (E2E mock), 5.4 (runtime
fall-back), 5.5 (admin toggle).*

*Updated 2026-07-05: **4.3** (resolver disambiguation + smaller gaps) marked **shipped** — best-match
write-side resolution (deterministic order + scored overlap, NO fuzzy) with durable variant-name
reconcile; deterministic built-in-canon seed on chat creation (`seedCanonEntities` + a `seedCanon`
opt, dynamically imported to dodge a static cycle); labeled `<known_entities>` roster block; and a
forget-safety eval — closing **Concern 4b**. Verified `test:memory` **230✓** (scenario S),
`test:route-guard` 73✓, tsc + lint clean, plus a live user-side browser pass over every memory
surface (canon seed, in-place update/no-dup, drawer CRUD, capture, rollback, breaker banner,
settings) — see the new [`memory-extraction-validation.md`](./memory-extraction-validation.md).
**The only open BUILD item left is 5.5** (admin toggle + mutator for the per-model `structuredOutput`
flag); its natural sibling is the **4.2 residual** — promote `memoryCombinedPass` from a per-user to
an instance/admin setting (same admin surface) so the combined pass has a real enable path. **5.1**
(BYOK-`openai` structured probe) is a keyed validation run, not a build.*

*Updated 2026-07-05: **5.5 shipped** (supersedes the "only open BUILD item" note above) — admin
toggle + `mutateCatalog` setter for the per-model `structuredOutput` flag (`adminSetStructuredOutput`;
`setStructured` action on the `withAdmin` edit route), a toggle + badge in the char-models admin view,
and an amber hint linking `npm run check:catalog`. `billing-catalog-tests.ts` TEST 7 + `test:route-guard`
73✓, tsc + lint clean, and a live admin+2FA `/browse` pass over `/admin/char-models` (enable → YAML
`true`, disable → key removed, unwritable-`data/` error path shows the sanitized banner without changing
state). Closes **gap-6** — see its §5.5 banner. The only remaining Batch-5 open items are the **4.2
residual** (promote `memoryCombinedPass` to an instance/admin setting) and **5.1** (the keyed
BYOK-`openai` structured probe, a validation run rather than a build).*
