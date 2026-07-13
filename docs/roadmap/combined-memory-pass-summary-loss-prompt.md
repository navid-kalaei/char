# Fix: the combined memory pass skips the summariser but never writes the summary

> Hand this to the `/feature` skill (or an agent). It is a brief, not a plan — plan
> first, get sign-off, then build. Follow `docs/feature-playbook.md` and the CLAUDE.md
> definition of done.

---

## The bug in one sentence

With `memoryCombinedPass` ON, the chat route **skips the standalone summariser** but the
combined extraction pass **never persists the summary** — so the chat silently ends up
with **no summary at all**, and `summarisedThrough` never advances.

This is **latent, not live**: `memoryCombinedPass` defaults to `false`
(`src/lib/settings-schema.ts:146`) and is gated pending the `probe:combined-memory` A/B.
Nothing in production is losing summaries today. But the moment anyone flips the flag on
to halve memory cost, long-term memory quietly stops working — and the test that would
have caught it is **already red**, so it reads as pre-existing noise. That is the trap:
the *dangerous* half of the feature (skipping the billed summariser call) works, and the
*useful* half (writing the summary) doesn't.

## Reproduce

```bash
npm run test:memory:cogate
```

```
✓ COMBINED: the extractor kept billing (≥1 extraction usage row)
✓ COMBINED: the pre-compose summariser was SKIPPED — ZERO summary usage rows
✗ COMBINED: the combined pass persisted a summary   — summary=""
✗ COMBINED: summarisedThrough advanced (verbatim-tail boundary) — summarised_through=0

9 passed, 2 failed
```

It is **pre-existing**: it fails identically on a clean tree at `HEAD` (verified by
stashing all local work). It is not a regression from the chat-import work.

## What the feature is meant to do

"Concern 6", documented in `docs/architecture/memory.md`. Normally a memory-maintenance
turn makes **two** billed model calls: the summariser (rolling summary) and the extractor
(entity upserts). The combined pass makes **one** call that returns both, and the route
therefore skips the summariser. Roughly halves memory cost per maintenance turn.

## The seam — both halves, with exact refs

**Half 1 — the route decides to skip the summariser** (`src/app/api/chat/route.ts:159`):

```ts
const combinedOwnsSummary =
  settings.memoryCombinedPass && settings.memoryEnabled && settings.summaryEnabled;
if (maintenanceDue && !combinedOwnsSummary) {
  await maybeSummarise({ ... });   // ← skipped when the flag is on
}
```

**Half 2 — the extractor is supposed to write the summary instead**
(`src/lib/entity-extraction.ts:1538`):

```ts
if (
  combined &&
  summaryKeepFrom != null &&                      // ← computed at :1203
  summaryKeepFrom > chat.summarisedThrough &&
  typeof result.summary === "string" &&
  result.summary.trim().length > 0
) {
  await setSummary(userId, chat.id, result.summary, summaryKeepFrom).catch(...);
  chat.summary = result.summary;
  chat.summarisedThrough = summaryKeepFrom;
}
```

with (`src/lib/entity-extraction.ts:1203`):

```ts
const combined = settings.memoryCombinedPass === true && settings.summaryEnabled;
const summaryKeepFrom =
  combined && budget ? budgetKeepFrom(history, chat.summarisedThrough, budget, args.model) : null;
```

`budgetKeepFrom` is `src/lib/chat-summarisation.ts:61`.

**The two halves are gated on DIFFERENT conditions.** That asymmetry is the shape of the
bug, and it is the thing to fix — not just the symptom:

| | route (skip) | extractor (write) |
|---|---|---|
| `memoryCombinedPass` | ✓ | ✓ |
| `summaryEnabled` | ✓ | ✓ |
| `memoryEnabled` | ✓ | (implied) |
| **a non-null `budget`** | ✗ not required | ✓ **required** |
| **`summaryKeepFrom > summarisedThrough`** | ✗ not required | ✓ **required** |
| the extractor actually returning a non-empty `summary` | ✗ not required | ✓ required |

So **any** condition that is true for the skip but false for the write produces exactly
the observed failure: summariser skipped, summary never written, memory silently lost.

## What I already ruled out (don't re-do this)

- The canned fixture is fine. `scripts/memory-cogate-e2e.mjs:37` sends a well-formed
  combined object (`{summary, status, entities}`), and `parseCombined`
  (`entity-extraction.ts:600`) + `CombinedExtractionSchema` accept that shape.
- The route **does** pass a budget: `budget: contextBudget` at `route.ts:466`. So a plain
  "budget is null" story does not obviously hold on the `/api/chat` path — **verify it,
  don't assume it**.
- The test deliberately forces the summariser boundary: `contextWindowOverride: 1200`,
  `maxTokens: 256`, `memoryExtractionEveryNTurns: 1`, then 12 filler turns
  (`memory-cogate-e2e.mjs:135-136`).

## Ranked hypotheses (verify, don't trust)

1. **`summaryKeepFrom` comes back `<= chat.summarisedThrough`** (most likely `0`), so the
   write guard short-circuits. `budgetKeepFrom` returns
   `min(history.length - 2, max(summarisedThrough, history.length - kept))` — work out
   what `kept` actually is for the test's 12 filler turns at a 1200-token context, with
   the *fake* model id (`myco/private-llm-cogate`) driving `countTokens`. A model the
   tokenizer doesn't know falls back to a char/4 estimate — check that the estimate isn't
   making the whole history "fit", which would yield `kept == history.length` → `keepFrom = 0`.
2. **`result.summary` is empty at the call site** even though the parser can produce it —
   trace it through `finalize(...)` and the escalation/retry path.
3. **A history/pointer mismatch**: the post-reply extractor runs fire-and-forget; confirm
   the `history` and `chat.summarisedThrough` it sees are the ones you think.

**Instrument before you edit.** Log `summaryKeepFrom`, `chat.summarisedThrough`,
`history.length`, and `result.summary?.length` on one failing run. Do not guess.

## The fix must satisfy

1. **The skip and the write are gated on the SAME condition.** Either the route only skips
   the summariser when the combined pass will *definitely* write, or the extractor always
   writes when the route skipped. Today they can disagree, and when they disagree the user
   loses their memory. Whatever the root cause turns out to be, close that asymmetry —
   fail SAFE (run the summariser) rather than fail silent (skip both).
2. **Don't fix the test.** Do not weaken or delete the two assertions to get green. If you
   conclude an assertion is genuinely wrong, say so explicitly and justify it with the
   product behaviour, not the code's current behaviour.
3. **`memoryCombinedPass` stays OFF by default.** This is a correctness fix, not a rollout.
   Do not flip the flag.
4. **Billing invariant holds**: the combined pass must still bill exactly ONE call
   (`test:memory` scenario R covers "combined-bills-once"). A fix that reintroduces a
   second billed call defeats the entire feature.

## Definition of done

- `npm run test:memory:cogate` → **11 passed, 0 failed**, with the assertions intact.
- `npm run test:memory` (250) still green — especially scenario R (co-gate, combined pass,
  bills-once) and the summariser scenarios.
- `npx tsc --noEmit` + `npm run lint` clean.
- If the root cause is in `budgetKeepFrom` / the boundary maths, add a **unit** assertion
  pinning the behaviour so it can't silently regress (the existing e2e is slow and only
  runs on demand).
- `docs/architecture/memory.md` (Concern 6) updated to say what the invariant actually is —
  in particular, the rule that **the skip and the write share one gate**.
- Report honestly: what the root cause was, what you changed, what you could not verify,
  and whether you now consider `memoryCombinedPass` safe to A/B.

## Context worth reading first

- `docs/architecture/memory.md` — Concern 6 (combined pass), Concern 5 (output cap; note
  `MIN_EXTRACTION_OUTPUT_TOKENS` was recently raised 128 → 512 because the combined
  response needs room for prose *and* entities — a too-small cap truncating the summary is
  a plausible neighbour of this bug, and `combinedSummaryOutput` at
  `entity-extraction.ts:1211` is the code that reserves that room).
- `docs/architecture/memory-pipeline.md` — the three tiers and the prompt composition order.
- `scripts/memory-cogate-e2e.mjs` — read the header comment; it explains exactly what the
  test can and cannot see, and why it uses the fake seam.
