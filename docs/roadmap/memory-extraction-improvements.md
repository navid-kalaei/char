# Memory extraction — reliability & cost concerns (for review)

*Status: **Proposed / not yet decided** (2026-06-30). Raised by the owner after
walking the live extractor end-to-end. This is a decision doc — pick the options
you want; nothing here is built.*

*Context: how the dynamic "Memory" tier works today is documented in
[`../architecture/memory.md`](../architecture/memory.md) (the entity store,
extraction, injection) and [`memory-and-dynamic-characters.md`](memory-and-dynamic-characters.md)
§6 / §10. This doc only covers **how facts are extracted and what it costs** — not
injection/recall, which is solid.*

---

## TL;DR — three concerns

| # | Concern | Current state | Verdict |
|---|---|---|---|
| 1 | We ask the model for JSON in a prompt and hope it parses, instead of using tool-calling / structured output. | `SYSTEM_PROMPT` + tolerant `parseUpserts` (first balanced `{…}`); unparseable → treated as refusal, dropped. | **Real brittleness. Adopt structured output where supported, keep parse as fallback.** |
| 2 | Auto-extraction runs every turn (token burn). Should be a manual trigger / cheaper cadence too. | Cadence default **1 = per turn**; manual capture paths already exist but are separate. | **Partly solved (manual capture exists). Raise the default cadence + add an on-demand button.** |
| 3 | Extraction reuses the (expensive, creative) turn model instead of a dedicated extractor. | Resolves `memoryModel || summaryModel || connection.model` → falls back to the turn model. | **Hook already exists; the default is wrong. Use a cheap, permissive dedicated model.** |

All three compound: a long session does a **second premium model call every turn**
that **sometimes returns garbage**. Fixing them turns memory into a cheap,
schema-guaranteed call that runs when it's worth it.

---

## Concern 1 — Structured output instead of "prompt + hope for JSON"

**Current** (`src/lib/entity-extraction.ts`):
- The model is given a free-text instruction to "Output ONLY a JSON object …"
  (`SYSTEM_PROMPT`), then a non-stream generate call.
- The response is parsed by `parseUpserts()` — it slices from the first `{` to the
  last `}` and `JSON.parse`s that, tolerating stray prose/code fences.
- If the slice doesn't parse, the result is flagged `refused: true`, the **write is
  skipped**, and the extraction pointer still advances (so it isn't retried).

**Problem.** This is the brittle link. A model that wraps JSON in commentary,
emits trailing text, hits the output-token cap mid-object, or simply declines will
yield a dropped turn with **no memory written and no signal to the user**. We
observed empty extractions in testing where the pipeline was otherwise correct.

**Options.**
- **A. Provider structured output (recommended).** For OpenAI-style models, send
  `response_format: { type: "json_schema", strict: true }` (or a single forced
  tool/function call) carrying the entity schema. Malformed output becomes
  essentially impossible; the `parseUpserts` heuristic is no longer the safety net.
- **B. Keep prompt-only.** Status quo. Cheapest to maintain, least reliable.
- **C. Two-pass repair.** On parse failure, re-ask "return valid JSON only." Costs a
  second call on failures; weaker than A.

**Recommendation: A with B as fallback.** Feature-detect per model (we already have
a capabilities layer) and use structured output where the active model/provider
supports it; fall back to the current tolerant parser otherwise.

**Caveat that forces the fallback.** The app is BYOK + managed across many
models/providers via OpenRouter. Structured-output/tool support is uneven, and some
providers apply **stricter content filters in JSON/tool mode** — which would break
extraction on NSFW chats. That is the exact reason the current design reuses the
permissive turn model. So structured output must be opt-in by capability, never the
only path.

**Open decision:** schema as `response_format` vs. a forced tool call? (Tool calls
are more widely supported via OpenRouter but slightly heavier; `json_schema strict`
is cleaner where available.)

---

## Concern 2 — Manual trigger + cadence, to stop burning tokens

**Current.**
- Auto-extraction cadence is `memoryExtractionEveryNTurns`, **default `1` = after
  every reply** (`settings-schema.ts`). Each run is a second model call, billed as
  `kind: "extraction"`. The docs already flag per-turn as the dominant memory cost
  (~8–20× vs. higher cadences).
- **Manual capture already exists and is free** (no model call): the
  `(remember: …)` command, the per-message **"Remember this"** action, and
  select-text **"Remember this"** all write directly to the store
  (`createEntity`, `origin:"user"`).

**Problem.** The *automatic* pass is what burns tokens, and it runs on every turn
regardless of whether the turn introduced anything. Quiet turns still pay for a
round-trip that returns `{entities:[]}`.

**Options / recommendation.**
- **Raise the default cadence** off per-turn (e.g. `3`–`5`, or "on summary
  boundaries"). The instant manual paths cover the responsiveness gap. *(Biggest
  immediate cost cut; the setting already exists.)*
- **Add an explicit "Update memory now" button** in the Memory drawer that runs one
  batch extraction over the unprocessed window on demand — heavy users get full
  auto-memory when they ask; casual users pay almost nothing.
- **Optional heuristic gate:** skip the auto-pass on turns with no proper nouns /
  very short turns, so we don't pay to learn "the model said *hello*."

**Open decision:** keep auto-extraction on by default at a higher cadence, or flip
the default to **manual-first** (auto off, button + `(remember:)` only) and let
power users opt into per-turn?

---

## Concern 3 — A dedicated extraction model, not the turn model

**Current.** Extraction resolves its model as
`settings.memoryModel || settings.summaryModel || settings.connection.model`
(`entity-extraction.ts`). `memoryModel` defaults to `""`, so in practice it falls
back to the **turn model** — often a premium, creative roleplay model — for a task
that is pure structured extraction.

**Problem.** We pay roleplay-model rates to emit JSON. Extraction doesn't need
creativity; it needs instruction-following + a permissive content policy.

**Options / recommendation.**
- **Single dedicated cheap model (recommended).** Set a sensible `memoryModel`
  default in the **managed catalog** — a fast mini/8B-class model that's good at
  JSON. Cheap models benefit *most* from Concern 1's schema enforcement, so do these
  two together. The override hook already exists; only the default is missing.
- **Model router on failure:** cheap model by default, **escalate to the turn model
  on refusal/parse-failure** — this also preserves coverage (see caveat).
- **Avoid multi-model ensembles.** Running 2–3 models per turn inverts the cost goal.
  A router (cheap → escalate) is the right shape; parallel voting is not.

**The hard constraint.** The dedicated model **must be NSFW-tolerant.** The current
"reuse the turn model" choice exists precisely because the turn model is permissive
by construction. A cheap model that refuses adult content would silently break
extraction on those chats — hence the fallback-to-turn-model on refusal.

**Open decision:** for **BYOK** users (no managed catalog), do we (a) still default
to their turn model, (b) let them pick a `memoryModel`, or (c) offer a managed
extraction model even on BYOK chats (who pays?)?

---

## Suggested sequencing

1. **Concern 3 default** — biggest, cheapest win; the hook exists, it's a config
   default + a managed catalog entry. Immediate COGS drop.
2. **Concern 1 structured output** — the reliability fix; pairs with #3 (cheap models
   need schema enforcement most).
3. **Concern 2 cadence + button** — cost/UX control once #1/#3 make each call cheap
   and reliable.

---

## Appendix — unrelated bug found during this review

`isFakeInferenceEnabled()` gates on `Boolean(process.env.CHAR_FAKE_INFERENCE)`. Because
`Boolean("0") === true`, setting `CHAR_FAKE_INFERENCE=0` (intending "off") actually
**enables** fake inference. `.env.local` ships with `CHAR_FAKE_INFERENCE=0`, so local
dev silently runs synthetic replies (and extraction sees synthetic text → writes
nothing). Same shape likely applies to `CHAR_FAKE_EXTRACTION`. Fix: treat
`"0"`/`"false"`/`""` as off (e.g. a small `truthyEnv()` helper). Not part of the
three concerns above, but worth a one-liner.

**Resolved** — added `truthyEnv()` (`src/lib/env-flags.ts`), which treats
`undefined`/`""`/`"0"`/`"false"`/`"off"`/`"no"` as off. Both `isFakeInferenceEnabled()`
and `isFakeExtractionEnabled()` now route through it, so `CHAR_FAKE_INFERENCE=0` runs
REAL inference. Unit-tested in `src/lib/env-flags.test.ts`. The triple-containment model
(NODE_ENV guard + default-off + `check:env` denylist) is unchanged.
