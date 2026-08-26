# Code quality assessment — Char

**Date:** 2026-07-13
**Scope:** `src/` (59,797 LOC, ~415 files), git history, test suites.
**Method:** static measurement (LOC, hook density, branch density, churn, growth rate),
then deep reads of each hotspot cluster, then a **second verification pass** in which
every finding was independently re-checked against the source before a fix was designed.

**The second pass overturned four findings.** They are marked **OVERSTATED** or
**CORRECTED** below and the original claims are left visible, because knowing what the
first pass got wrong is part of knowing how much to trust the rest.

**A third pass (2026-07-13) re-verified the four highest-stakes items against source and
overturned a fifth.** §5.1 (margin formula), §4.1 (`compose()` overflow) and §8.1 (false
admin copy) are **CONFIRMED** — each is quoted from the file it names. But **§6.3's
"duplicate card zod schema" is REFUTED**: the `name` optional-on-write / required-on-read
asymmetry it flags as a latent gap is deliberate, documented at `characters.ts:125-127`, and
pinned by a test that seeds a nameless card on purpose (`characters-native-tests.ts:110-125`).
The remediation item it spawned (§11.10b) would have **broken that test and deleted a
graceful-degradation backstop.** It is now marked DON'T. The third pass also found two
strengtheners, folded into §11.1 and §11.2.

**The 13 findings the third pass did not re-check carry only the second pass's confidence,
not more.**

**Caveat:** this is derived from reading code, git history, and tests — not from running
the app. The one live defect (§4.1) is traced statically and has a reproduction recipe,
but was **not reproduced**. Reproduce it before treating it as confirmed.

---

## 0. Executive summary

The starting hypothesis was "giant files, god components, bloated logic." Measurement
only partly supports it.

- **Only 5 files exceed 800 LOC.** Exactly **one** API route exceeds 250 LOC.
- **Type safety is exceptional:** **0** real `any` (verified — every `\bany\b` hit in
  `src/` is the English word in a comment), 0 `@ts-ignore`, 0 `@ts-expect-error`,
  6 non-null assertions, 3 TODO markers across 59.8k LOC.
- **49 `test:*` suites**, 14,239 test LOC (~24% of src), concentrated on billing,
  cross-user isolation, and concurrency — including suites that fork a second OS process
  to simulate two replicas racing.
- **Four of eight suspected "god components" are correctly built** and need no work. The
  metric that flagged them (raw `useState` count) was misleading.

The bloat that *is* real is **localized to the two newest subsystems** — memory extraction
and the managed catalog — and it is **recent and fast-moving**, not old crust (§3).

**The single most valuable finding is not in a big file at all:** a **371-line** module
duplicates the platform's gross-margin formula four times — and the second pass found that
**one of the four copies has already diverged** (§5.1). That is a latent money bug, and it
is a two-hour fix.

**Total remediation for everything worth doing: ~6 engineer-days.** **Three** items are
explicitly recommended **against**: splitting `char-catalog.ts` (§5.5), rewriting the two
extraction orchestrators (§4.2), and consolidating the two card schemas (§6.3 — the third pass
refuted its premise). A recommendation against work is a finding too.

---

## 1. What the codebase does well

Stated with evidence, because a critique that omits this is misleading.

| Strength | Evidence |
|---|---|
| Type safety | 0 `any`, 0 `@ts-ignore`/`@ts-expect-error`, 6 `!` assertions across 59.8k LOC. `noUncheckedIndexedAccess` on. |
| Security testing | `test:route-guard` statically proves every admin route uses `withAdmin` and every API route is auth-guarded or explicitly allowlisted. |
| Concurrency rigor | `test:concurrency` and `test:catalog:replica` fork a real second OS process to prove advisory-lock/CAS behavior under a 2-replica race. Rare at this scale. |
| Wallet engineering | `wallet.ts` — row locks on every mutation, idempotency on `(source, refId)`, a stated balance invariant with five suites behind it. Genuinely better than most billing code. |
| Fragility guards | The `CLAUDE.md` guards (assertNever, `env-flags.ts`, single-source constants + drift-guard tests, zod at boundaries) are real, lint-enforced, and mostly followed. |
| Layering, where it exists | `characters.ts` (domain) / `character-store.ts` (persistence) is a clean split. `connection-form.tsx` delegates all complexity to four hooks — the reference pattern. |
| Refactoring already in motion | `chat-panel.tsx` shrank **1,134 → 673 LOC** last month via correct hook extraction. `wallet-analytics.ts` was already split out of `wallet.ts`. |
| Error taxonomy | `upstream-error.ts` already has a `context_overflow` classifier with real provider phrasing — which is why §4.1's bug fails loudly rather than silently on major providers. |

**Do not churn:** `wallet.ts`, `usage-log.ts`, `character-store.ts`, `settings-form.tsx`,
`connection-form.tsx`, `lorebooks/[id]/editor.tsx`, `char-models-editor.tsx`. All examined,
all right-sized.

---

## 2. Measurements

### 2.1 Size distribution

```
>800 LOC:   5 files
500-800:   15
300-500:   32
150-300:   69
<150:     294
```

| LOC | File | Branches | Exports |
|---|---|---|---|
| 1659 | `src/lib/entity-extraction.ts` | 182 | 14 |
| 1496 | `src/lib/chats.ts` | 113 | 34 |
| 1127 | `src/lib/billing/char-catalog.ts` | 172 | 28 |
| 879 | `src/lib/characters.ts` | 98 | 18 |
| 857 | `src/app/(app)/characters/character-form.tsx` | — | — |
| 800 | `src/lib/admin-analytics.ts` | — | 20 |
| 776 | `src/lib/lorebooks.ts` | 104 | 17 |
| 757 | `src/lib/prompt-composer.ts` | 94 | 1 |
| 673 | `src/app/chat/[id]/chat-panel.tsx` | 69 | — |
| 511 | `src/app/api/chat/route.ts` | — | — |

### 2.2 Churn (commits, last 6 months)

Complexity only costs where code changes. The biggest files are also the ones that change
most — the worst possible overlap:

```
41  src/app/chat/[id]/chat-panel.tsx
41  src/app/api/chat/route.ts
37  src/lib/chats.ts
28  src/lib/entity-extraction.ts
26  src/lib/characters.ts
```

### 2.3 Type-safety escape hatches

```
genuine type assertions:      218   (as const: 32;  as unknown as: 11)
: any / <any> / as any:         0
@ts-expect-error/@ts-ignore:    0
non-null assertions (!):        6
eslint-disable:                20   (7 with a rationale; 13 bare)
TODO/FIXME/HACK:                3
```

Worst assertion offenders: `char-catalog.ts` (18), `entity-extraction.ts` (13),
`card-sanitizer.ts` (9).

---

## 3. The systemic finding: accretion rate, not accumulated crust

| File | First commit | LOC today | Rate |
|---|---|---|---|
| `src/lib/entity-extraction.ts` | **2026-07-01** | 1,659 | **~140 LOC/day** |
| `src/lib/billing/char-catalog.ts` | 2026-06-16 | 1,127 | ~40 LOC/day |
| `src/lib/chats.ts` | 2026-05-30 | 1,496 | still growing (+211/−1 on 2026-07-13) |

`entity-extraction.ts` went from **zero to 1,659 lines in twelve days**. The bloat is not
legacy — it is being created now, one feature per commit, with no consolidation pass. That
is a normal, healthy way to build; it needs the pass now, before a ninth concern lands.

Meanwhile the *older* hot files are improving (`chat-panel.tsx` −461 LOC,
`api/chat/route.ts` 838 → 511). The team already knows how to do this.

---

## 4. The memory / inference pipeline

### 4.1 `compose()` context overflow — **CONFIRMED, severity moderate (downgraded)**

> **✅ SHIPPED (2026-07-15).** The whole §4.1 family is closed: §11.3 (depth clamp), §11.21 (newest turn),
> §11.22 (card / summariser / extractor clamps), and §11.16 (decompose + close the accounting loop). `compose()`
> now re-measures the assembled prompt and sheds to fit, decides `overflow` from the non-droppable must-send
> core only, and `route.ts` rejects a doomed turn before the summariser debit / reserve / network. The
> narrative below is the original finding, kept for the record.

`src/lib/prompt-composer.ts` — one export, but `compose()` spans **lines 184–738: a
555-line function**, the largest in the repo.

**The defect.** Graceful degradation (`:605-624`) drops, in order: example dialogue →
non-depth lorebook entries → recalled memories → summary. It **cannot drop
`depthInjections`** (persona@depth, author's-note@depth, lorebook `AT_DEPTH_*`,
character's-note@depth — built at `:451-494`), even though their cost **is** counted into
`fixedTokens` via `fixedNonSystem()` (`:593-598`). Depth lorebook entries carry the source
prefix `lorebook@depth:`, so the degradation filter's `startsWith("lorebook:")` at `:611`
never matches them.

If depth injections alone exceed `inputBudget`, degradation exhausts its list and
`fixedTokens` stays over. `historyBudget` floors at 0 (`:626`), but the history loop
force-includes the newest turn regardless (`:636` — on iteration 1 `includedRev.length` is
0, so the guard short-circuits). `route.ts:233` only `console.warn`s.

**No upstream cap saves it.** Verified: `persona.description` (`persona-types.ts:63`),
`settings.authorsNote` (`settings-schema.ts:112`), and lorebook entry `content`
(`lorebook-types.ts:125`) have **no `.max()`**. The native character create/edit route has
**no zod body schema at all** — `depthPrompt.prompt` passes through uncapped. The only
limiter anywhere is the import path's 100,000-**character** clamp
(`card-sanitizer.ts:47`), which is larger than most models' entire context window.

**Why the severity is only moderate.** Two mitigating facts the first pass missed:

1. **Reachability is tiered.** On a small-context BYOK/local model (`contextWindow` floors
   at 1024 in `settings.ts:388`), a single verbose character's-note plus a long persona
   at depth clears the budget — reachable by a normal power user, no adversarial input.
   On managed catalog models (32k–131k) it needs a heavy lorebook/depth load — atypical
   but not blocked.
2. **The failure is loud, not silent, on major providers.** OpenAI/Anthropic/OpenRouter
   reject over-context input with a pre-flight 400, and `upstream-error.ts:91-95` already
   classifies it as `context_overflow` with an actionable message. So the real-world
   outcome is a failed turn with a good error — **not** the silent prompt corruption the
   first pass feared. Silent truncation remains plausible **only** on self-hosted/local
   backends reached via a custom URL, which some inference servers context-shift instead
   of erroring. That path was not reproduced.

So this is "wasted round-trip + ugly failed turn on small-context setups," not "silently
corrupted output for everyone."

**`compose()` has zero direct unit tests.** The only caller in any test is
`scripts/context-budget-tests.ts`, whose one degradation test (`:326-333`) stresses
`messageExample` only and never asserts `estimatedTokens <= limit` as an invariant
anywhere. It would not catch this even by accident.

**The fix (recommended):** clamp each depth injection's content with the `clampToTokens()`
helper the file *already has* (`:743-754`, already used for the summary) rather than making
depth injections freely droppable — the code comment at `:604` is explicit that this
content is meant to survive, and users deliberately place it close to generation. Add a
pre-flight hard-reject backstop for the pathological case, reusing the existing
`context_overflow` UX, so a doomed turn fails **before** the wallet reserve and the network
call instead of after.

### 4.2 `entity-extraction.ts` — the safe split

1,659 LOC, 182 branch points, ~10 concerns accreted one per commit. The **eight pure
concerns** (schema, classification, parsing/recovery, budgeting, output-cap, roster) carry
no DB, no billing, no network and lift out cleanly — dropping the file to **~1,000 LOC**.

The verification pass found **a real breakage the first pass missed**: five scripts import
this file with an **explicit `.ts` extension**, and `scripts/context-budget-tests.ts`
`readFileSync`s its raw source text for four drift-guard assertions. Turning the file into
a directory breaks all of them **while `tsc` and `lint` stay green**. The prompt in §11.7
handles this.

**Do NOT rewrite the two orchestrators.** `extractEntities` (380 LOC) and
`maybeExtractEntities` (465 LOC) form a genuine combinatorial flag matrix —
`memoryCombinedPass × escalation × breaker × chunking × structured-output` ≈ **48
orchestration paths**, times ~24 inside `extractEntities` per chunk. `processChunk`
(`:1488-1626`) captures ~15 outer variables and mutates `chat.extractedThrough` /
`chat.summary` **in place** across iterations, while touching the wallet debit
(`:1416-1431`), the `commitExtraction` CAS, and the breaker counter.

The complexity is **essential**: every branch traces to a documented production bug
(`memory.md:363-373`, the 128-token output floor; `chat-memory-entities.ts:338-347`, the
greedy-forget bug; `memory.md:136-161`, the skip/write gate desync). A rewrite would not
reduce the state space, only rename it — on the one path that moves real money.

### 4.3 Untested flag combinations (why §4.2's rewrite must wait)

`scripts/memory-tests.ts` (2,115 LOC, scenarios A–T) is unusually rigorous. But against the
matrix in §4.2, these are **untested**:

- Combined-pass on the **free-text fallback** path (scenario R only drives the structured
  managed target, `:1829-1861`); combined + BYOK.
- Escalation combined with a **multi-chunk** window ("chunk 2 of 3 needs to escalate").
- `memoryCombinedPass` + chunking — even though `entity-extraction.ts:1335-1338` claims
  the rolling summary carries across chunk boundaries.
- Structured hard-error fallback combined with escalation or combined-pass.

Full coverage of a 5-boolean cross product needs 50+ scenarios. This is the practical
ceiling for hand-written tests — reasonable diligence, not negligence. But it means **a
refactor of the orchestrators cannot lean on "tests pass" as proof of behavior
preservation.** That is the load-bearing reason to defer.

---

## 5. Billing, catalog, analytics

### 5.1 The margin formula — **CONFIRMED, and worse than first reported**

`src/lib/billing/wallet-analytics.ts` is only **371 LOC** — invisible to a LOC-based radar.
The gross-margin definition is hand-written **four times**:

| # | Site | Shape |
|---|---|---|
| 1 | `getUserBreakdown` `:244-246` | SQL-side subtraction, alias `l.`, revenue leg **filtered** to rows carrying `baseCostMicro` |
| 2 | `totalsQ` (`getPlatformStats`) `:292-293` | two legs, subtracted later in JS (`:358`), revenue leg **filtered** |
| 3 | `dailyQ` `:309-310` | SQL-side subtraction, revenue leg **filtered** |
| 4 | `breakdown()` `:319-321` | **revenue leg has NO filter** — `COALESCE(-SUM(amount_micro), 0)` |

**Copy #4 has already diverged.** It feeds `topModels` / `topCharacters`, and computes
margin over an **inconsistent pair of subsets**: revenue over *all* debits, cost over only
those carrying `baseCostMicro`.

**Is it wrong today?** No — and the verification traced why: all three debit producers
(`chat-billing.ts:184`, `chat-summarisation.ts:180`, `entity-extraction.ts:1426`)
unconditionally set `meta.baseCostMicro`, and the field has existed since the wallet's
founding commit, so no legacy rows lack it. The bug is **dormant**. But any future debit
path that forgets to set `baseCostMicro` silently inflates per-model margin relative to
platform margin, with no test to catch it. This is precisely the trap `CLAUDE.md` guard #3
exists to prevent.

`getPlatformStats` (`:274-371`, **98 LOC**) is also the only >80-line function in billing.

### 5.2 `verifyBalanceInvariant` never runs in production — **CONFIRMED**

`wallet.ts:708` has **zero callers in `src/`** — only test/ops scripts. The wallet's central
correctness property is never checked at runtime.

The repo already has the right infrastructure pattern: `instrumentation-node.ts` runs
`startReconcileLoop()` (in-process, advisory-locked so one replica runs each tick),
**plus** a standalone twin `scripts/billing-reconcile.ts` wired as external cron in
`docker-compose.prod.yml:151-156`. Mirror that. Use a **set-based** query, not a per-user
loop, and a **daily** cadence — it's an O(ledger) scan and this is trust-but-verify, not
the primary defense (every debit already goes through a row-locked transaction).

### 5.3 Two cost figures — **OVERSTATED. This is a labeling gap, not a bug.**

> **First-pass claim:** `usage_event.cost_usd` and `wallet_ledger.amount_micro` are "two
> independent answers to what a turn cost," diverging with no reconciliation — a
> correctness problem.

**That was wrong, and the fix it implied would have been actively harmful.** The two
numbers correctly answer **two different questions**:

- `usage_event.cost_usd` covers **every inference including BYOK** (`route.ts:414-436`,
  with the inline comment *"BYOK logs the real source"*). For managed turns it's the real
  upstream **COGS**; for BYOK it's a market-rate **estimate** — char never sees BYOK's
  actual bill.
- `wallet_ledger` debits are **managed-only** (`settleMeteredTurn` is a documented no-op
  for BYOK, `chat-billing.ts:147-149`, gated at `:154`) and represent the **branded charge**
  — COGS + margin — i.e. char's **revenue**.

They were never meant to reconcile. The gap tracks BYOK adoption share, and even at 100%
managed they'd still differ (COGS vs revenue-with-margin). Refunded extractions are excluded
from **both** sides (`admin-analytics.ts:84-85`), so that's not a divergence source either.

**Adding reconciliation or an alert on the delta would be wrong.** The actual defect is
presentational: `/admin/analytics` labels this bare `"Cost"` (`page.tsx:113`) while
`/admin/billing` says `"Spent (revenue)"` (`platform-overview.tsx:327`), with nothing telling
an admin why they differ or that "Cost" includes money char never collected. **Fix: relabel
+ document. ~1 hour.**

### 5.4 `admin-analytics.ts` — duplication confirmed, but **not drifted**

800 LOC of hand-written SQL over `usage_event`. Verified character-by-character:

- **Age-bucket `CASE`** — `ageExpr` (`:287-298`) vs `AGE_CASE` (`:642-650`): **identical**
  (same 18/25/35/45 boundaries, same labels, same `'unknown'` fallback; only whitespace
  differs). **Not a live bug** — but nothing prevents future drift, and no test asserts the
  two agree.
- **`topUsers` query + mapper** — byte-identical between `characterDetail` (`:675-680`,
  mapper `:697`) and `modelDetail` (`:729-734`, mapper `:750`).
- **`daily` query + mapper** — byte-identical between the same two. The claimed "3rd copy"
  in `dailySeries` (`:329-338`) is **not a duplicate** — it aggregates a materially richer
  shape (tokens/cost/activeUsers). First pass overstated this.
- **`characterDetail` vs `modelDetail` are NOT clean clones.** They differ in a summary
  column (`sessions` vs `characters`), in the secondary breakdown's `LIMIT` and filter, and
  `characterDetail` has an **audience/demographics query that `modelDetail` lacks entirely**.

**Therefore: dedup the three provably-identical fragments, but do NOT merge the two detail
functions.** A forced `entityDetail()` would need per-call-site conditionals — the exact
"generalization worse than duplication" trap.

### 5.5 `char-catalog.ts` — **RECOMMENDATION: DO NOT SPLIT**

This reverses the first pass, which listed a 3-way split as P2 work.

The verification mapped the internal dependency graph and found it **already clean and
one-directional**: schema → store → admin, no back-references, and the admin CRUD **never
reaches into the store's private cache state** (every `adminXxx` goes through
`mutateCatalog` → `reloadCharConfig()`). There is no tangle to fix.

Against that: **27 real importers**, and this is the price + backend-routing source of truth
the **wallet bills against**. A split touches ~20 files for **zero behavior change** on the
highest money-risk file in the codebase, with a full verification tax (4 dedicated suites +
`test:billing` + `test:route-guard` + a browser pass).

**No forcing function exists** — no bug, no velocity complaint, no merge-conflict pattern.
This is speculative hygiene on the worst possible file to be speculative about. Leave it.

If it ever *must* happen, the only acceptable version is **barrel-preserving** (split
internally; keep `char-catalog.ts` as a pure re-export barrel so none of the 27 import paths
change). Prompt in §11.15, clearly gated.

Also: leave `catalogTokenizerId` where it is. Moving it to `tokenizer.ts` would turn that
leaf module into a participant in the catalog's dependency graph (it would need `CharModel`
back) — a type-only cycle. Not free, as the first pass assumed.

---

## 6. The data layer

**Mostly long-but-cohesive, not god modules.** `chats.ts` (1,496 LOC, 34 exports) operates
entirely on one aggregate through two concurrency primitives; splitting adds import churn
without reducing coupling. `characters.ts` is already correctly layered over
`character-store.ts`.

### 6.1 `lorebooks.ts` mixes a pure matching engine into a CRUD file

`selectEntries` + helpers (`:645-776`) is a **pure, zero-DB keyword matcher** — the injection
algorithm that runs on **every chat turn**. Its importers: `prompt-composer.ts:8` and
`scripts/memory-tests.ts:147`. The hot inference path pulls in the entire Drizzle CRUD module
to get one pure function.

**And it has zero direct tests.** `scripts/lorebook-store-tests.ts` carries a comment claiming
"the matching engine is covered by `lorebook-tests.ts`" — that comment is **stale**;
`lorebook-tests.ts` only tests `mergePersonaLorebook`. Regex keys, whole-word matching,
secondary-key AND/NOT logic, the probability gate, and budget truncation are asserted
**nowhere**. The extraction is the natural moment to add the first real coverage.

(Correction: `clampProbability` at `:27-31` is **also used by the CRUD path**
(`defaultEntry`, `:55`), so it must move *and* be imported back.)

### 6.2 `meterTurn` conflates billing with memory scheduling

`src/app/api/chat/route.ts:400-501` — billing settlement (`:400-452` + `:484-499`) and
post-reply memory scheduling (`:458-483`) share a function only because both run after the
stream ends. No data dependency between them.

**But there IS a load-bearing ordering constraint** the first pass missed: the memory IIFE is
only reached if `await settleMeteredTurn(...)` resolves. If settlement throws today, extraction
never gets scheduled. A "helpful" parallelization would silently change behavior. The prompt in
§11.9 makes this explicit.

### 6.3 Smaller items

- **Duplicate card zod schema — OVERSTATED. The mismatch is deliberate and tested.**

  > **First/second-pass claim:** `StCharacterEntrySchema` (`characters.ts:134-190`, `name`
  > **required**) and `CardSchema` (`character-store.ts:35-47`, `name` **optional**) describe the
  > same external shape with a real read/write mismatch — a nameless card is *persistable* but
  > *unreadable*. Already noted in `CODE-FRAGILITY-AUDIT.md:1002`.

  The third pass traced it and the asymmetry is **the design, not a gap**:

  - `characters.ts:125-127` says so explicitly: *"Only `name` is required: it is the one field
    `toCharacter` reads UNGUARDED (→ `Character.name`), so a card without a usable name has no
    identity and must not render."*
  - `scripts/characters-native-tests.ts:110-125` **deliberately seeds a nameless card**
    (`putCard({ description: "no name here" })`) and asserts it degrades cleanly — filtered from
    `listCharacters`, `null` from `getCharacter`, and a chat pinned to it 404s. The loose write
    schema is a **lossless-passthrough backstop** for legacy/corrupt rows; the strict read schema
    is what refuses to render an identity-less character. Both halves are load-bearing.
  - **No production path can create a nameless card anyway.** All three write paths already gate
    it: import throws `CardSanitizeError` (`card-sanitizer.ts:262-266`), the create route 400s
    (`api/characters/create/route.ts:46`), the edit route 400s (`api/characters/[id]/route.ts:57`).

  And they are not really one shape: the read schema models the **ST entry envelope** (with its
  nested `data` object, `avatar`, `fav`), the write schema models the **flat card doc**. There is
  no clean shared base to extract.

  **Therefore: do NOT consolidate** (§11.10b, now gated DON'T). Tightening `CardSchema` to require
  `name` would break the pinning test and delete the degradation backstop. The only work worth
  doing is a comment so the next auditor doesn't re-file this — and note that
  `CODE-FRAGILITY-AUDIT.md:1002` is the **origin of the stale belief**, not corroboration of it.
- **Duplicate row mapper:** the 8-column `chat_message` shape is hand-mapped in
  `chats.ts:332-351` and again in `createImportedChat` (`:764-773`) — deliberate, for a
  documented bulk-insert perf reason, but a new column now has two call sites.
- **`prepareChatTurn()`** (`prepare-chat-turn.ts:109-378`, 270 LOC) — a sequential gate
  pipeline whose ordering is correct but *implicit*. Extract named gates.
- **`settings.ts` has 37 importers** — the widest blast radius in the repo. Any refactor there
  needs the broadest regression sweep.

---

## 7. UI

**The premise was largely wrong here.** Four of eight suspects are correctly built:
`settings-form.tsx` (**2** `useState` for a 500-line form — one bundled object),
`connection-form.tsx` (all complexity in four hooks — the reference file),
`char-models-editor.tsx` (the "35 `useState`" is **five separate small form components**),
`lorebooks/[id]/editor.tsx` (15 fields bundled into one `draft`).

Because react-hook-form is banned, many controlled `useState` in a large form is the
**expected** pattern. **None of these need `useReducer`.**

### 7.1 `memory-drawer.tsx` bypasses the zod boundary — confirmed

All 5 network calls are raw `fetch` + `as T` (`:109-111`, `:137-144`, `:145-148`, `:149-155`,
`:160-179`) — a `CLAUDE.md` rule-4 violation. A 6th lives in `chat-panel.tsx`'s
`forgetByName()` (`:226-251`).

Correction: **no server-side zod schema exists to share** — the memory routes return
`NextResponse.json(...)` validated only by TS return type. The right single-source move is
`src/lib/validators.ts`, whose own header says exactly this ("add a schema when a caller adopts
api-client").

What `api-client` gives that's currently missing: `patch`/`forget`/`promote` today **silently
swallow the server's error text** — on failure the UI just goes stale with no message.

### 7.2 `char-models-view.tsx` — confirmed, but the union framing was wrong

The 220-line inline `.map()` (`:231-453`) and the raw `<select>` (`:211`) are real.

**But the six flags are three independent scopes, not one closed set** — model row
(`editingId` + `confirmDeleteId`), backend row (`editingBackend`), credential row
(`editingCred` + `confirmDeleteCred`). Collapsing all six into one union would be **wrong**:
editing a model's fields while also editing one of its backend rows is legitimate and has no
reason to be forbidden.

**A latent bug surfaced during verification:** within the model scope, `editingId` and
`confirmDeleteId` are independent booleans that nothing resets — click "Edit" then "Delete" on
the same row today and **both** render at once. Same structure, same bug, in the credential
scope. Folding each *pair* into a single-slot union fixes it. That is a small deliberate
behavior change and must be clicked through, not just typechecked.

### 7.3 `chat-panel.tsx` — confirmed

- **25-prop bag.** The 7 connection props (`:66-72`) are `ConnectionSwitcher`'s **exact prop
  list**, passed flat and re-spread unchanged at `:397-405`. The 4 version props (`:49-55`) are
  two `{version, label}` pairs that `chat-room.tsx` *already has as objects* and flattens at the
  call site. Regrouping: **25 → 17 props**, and it makes `chat-room.tsx` shorter too.
- **Lore fetch swallows errors** (`:187-204`): raw `useEffect`+`fetch`, `if (!res.ok) return`,
  `catch {}` → `loreCount = 0` (`:205`). A failed load is visually identical to "no lore" — rule
  7. Fix by reusing the repo's own `Loaded<T>` / "Couldn't load…/Retry" convention from the
  fragility-item-26 work, not a bespoke banner.

### 7.4 Smaller UI items

- **`admin-users-table.tsx`** — architecturally sound (URL is the source of truth; `SortHeader`
  correctly hoisted). But it renders **two independent markup trees** (mobile cards `:266-343`,
  desktop table `:345-476`) that each re-derive token totals (`:269` vs `:417`) and the
  banned/online badge (4 separate inline implementations). Keep the two trees — that split is a
  deliberate mobile convention — but single-source the derived values.
- **`character-form.tsx`** — the form is fine (state correctly bundled, `update()` helper at
  `:118-121`; create/edit split via injected `onSubmit` + slots is composition done right).
  `CharacterHistory` (`:633-857`) is a **separate feature** — own fetch, own CRUD, own state —
  verified to share **nothing** with the parent beyond two props. Clean lift-and-shift.

---

## 8. Correctness-of-belief and boundaries

### 8.1 The admin UI states something false — **CONFIRMED**

`admin-user-actions.tsx:152` tells admins the ban action *"disables their SillyTavern account."*
Verified: **ST is fully decoupled** — no `st` service in either compose file, no `st-provision.ts`,
zero ST HTTP calls in `src/`. The ban handler (`api/admin/users/route.ts:44-84`) does exactly two
things: `auth.api.banUser` and `auth.api.revokeUserSessions`.

An admin could believe they cut off an account that does not exist. Cheapest fix in the audit;
the only one with a correctness-of-belief consequence.

(Nuance the fix must respect: chat import/export being *SillyTavern-format-compatible* is a **file
format**, unrelated to ST being a live service. Don't "clean up" that copy too.)

Three matching stale comments: `auth/auth.ts:27-28`, `api/characters/create/route.ts:18-19`
(claims PNG-embedding via ST; `characters.ts:657-658` says the opposite), `api/admin/users/route.ts:22-25`.

### 8.2 `card-sanitizer.ts` casts — **OVERSTATED. Ugly, but safe.**

> **First-pass claim:** untrusted character-card fields are cast rather than zod-parsed — a
> rule-4 violation on an actual untrusted-input path, security-relevant.

**The input is genuinely untrusted** (user-uploaded PNG/JSON and SSRF-guarded URL import — both
confirmed). **But the casts are not applied to it.** They're applied to the *output* of
`sanitizeCardObject()` (`:256-305`), which never trusts the raw shape: it goes through `asRecord()`
and rebuilds **every field one-by-one** via `cleanString`/`cleanNumber`/`cleanBool`/`cleanStringArray`,
each type-checking with a safe fallback. The returned object is a **literal built in this file** —
its runtime shape is guaranteed by construction, just not *typed* that way. Hence the `as`.

Belt-and-suspenders: the same object then passes through `parseOrThrow(CardSchema, ...)` in `putCard`
(`character-store.ts:114-129`) — real zod — before it is ever persisted.

**No exploit or crash path exists.** `.forEach`/`for...of` on `alternate_greetings`/`book.entries`
can't crash because those are always real arrays by construction. This is a **type-safety cleanup**,
not a security patch. Giving `sanitizeCardObject` a real return type deletes 5 of the 6 casts with
**zero behavior change**.

**Important:** a strict zod gate here would **break real-world messy card imports** (V1 flat cards,
hybrid V2/V3, vendor extension keys). The tolerant hand-rolled cleaners are the *correct* design.
Any schema added here must be `.loose()`/passthrough and must **fall back** to the cleaners on parse
failure, never reject.

Separately: `card-sanitizer.ts` has **no dedicated unit test file at all** —
`scripts/import-native-tests.ts` covers one happy-path import. That's the real gap.

### 8.3 `as unknown as` double-casts

11 across `src/` (e.g. `embedder.ts:30`). Worth a sweep; none traced to a defect.

### 8.4 eslint-disable rationale compliance

20 repo-wide, but only **7 carry the mandated rationale**. The 9 bare
`@next/next/no-img-element` are self-explanatory; the 4 bare `react-hooks/*` (e.g.
`character-form.tsx:723,726`) are exactly the kind that should carry a reason.

---

## 9. Priority, effort, and how to dispatch each item

**Delivery mode** tells you how to hand the work to an agent:

- **DIRECT** — paste the prompt from §11 straight to the agent. Zero-behavior-change or
  copy-only, fully specified, test-gated.
- **`/feature`** — adds or changes a user-facing surface. Runs the full definition of done
  (skills, tests, `test:route-guard`, a browser pass including an error path, docs).
- ~~**PLAN MODE**~~ — *no item needs this any more.* Two did; both are resolved. `11.3`'s embedded
  product decision was made (truncate — see §11.3), and `11.10b`'s was made moot by the third pass
  refuting its premise (§6.3). Kept in the legend only so the change is visible.

| Pri | Item | § | Prompt | Effort | Mode |
|---|---|---|---|---|---|
| **P0** | Margin formula ×4 + fix the diverged copy | 5.1 | §11.1 | 2h | **DIRECT** |
| **P0** | False "disables SillyTavern account" admin copy | 8.1 | §11.2 | 20m | **DIRECT** |
| **P0** | `compose()` depth-injection overflow | 4.1 | §11.3 | 6–9h | **DIRECT** ¹ |
| **P0** | Run `verifyBalanceInvariant` in prod | 5.2 | §11.4 | 3h | **`/feature`** |
| **P1** | Relabel the two cost dashboards + document | 5.3 | §11.5 | 1h | **DIRECT** |
| **P1** | `admin-analytics.ts` dedup (3 fragments only) | 5.4 | §11.6 | 4h | **DIRECT** |
| **P1** | `entity-extraction.ts` → 5 pure modules | 4.2 | §11.7 | 4h | **DIRECT** |
| **P1** | Extract `lorebook-matching.ts` + first tests | 6.1 | §11.8 | 2h | **DIRECT** |
| **P1** | Split `meterTurn` (billing ≠ memory) | 6.2 | §11.9 | 1h | **DIRECT** |
| **P1** | `card-sanitizer` typed returns + first unit tests | 8.2 | §11.10 | 3h | **DIRECT** |
| **P2** | `memory-drawer` → `apiGet`/`apiSend` + zod | 7.1 | §11.11 | 2h | **DIRECT** |
| **P2** | `chat-panel` prop grouping + lore error state | 7.3 | §11.12 | 3h | **`/feature`** |
| **P2** | `char-models-view` ModelCard + 3 unions | 7.2 | §11.13 | 5h | **`/feature`** |
| **P2** | `admin-users-table` shared cells | 7.4 | §11.14 | 2.5h | **DIRECT** |
| **P2** | Move `CharacterHistory` to its own file | 7.4 | §11.15 | 1h | **DIRECT** |
| ✅ **P0** | Newest history turn escapes the clamp + the overflow gate ⁴ | 4.1 | §11.21 | 3–4h | **DIRECT** |
| ✅ **P0** | The other three unbounded non-droppable sources ⁵ | 4.1 | §11.22 | 6h | **DIRECT** |
| **P1** | Validate catalog `contextWindow` vs the backend's real limit | — | §11.18 | 4h | **DIRECT** |
| **P1** | Surface the three trims (re-rated from P2 ⁶) | — | §11.19 | 4h | **`/feature`** |
| **P1** | Combined pass claims summary coverage it lacks | — | §11.23 | 4h | **DIRECT** |
| **P2** | Cap the depth sources + give the create route a zod schema ⁷ | — | §11.20 | 4h | **DIRECT** |
| ✅ **P2** | `compose()` decomposition + **close the accounting loop** ⁸ | 4.1 | §11.16 | 7–9h | **DIRECT** |
| **DON'T** | Consolidate the two card schemas ² | 6.3 | §11.10b | 20m ³ | gated |
| **DON'T** | Split `char-catalog.ts` | 5.5 | §11.17 | — | gated |
| **DON'T** | Rewrite `maybeExtractEntities`/`extractEntities` | 4.2 | — | — | — |

¹ Was PLAN MODE. The embedded product decision — truncate over-budget at-depth content rather than
dropping it or refusing the turn — **was made on 2026-07-13**, so the prompt now prescribes it. Its
STEP 0 (reproduce before fixing) remains a **hard stop**.

² Was P1 · PLAN MODE · 3h. The third pass **refuted the premise** (§6.3): the `name` asymmetry is
deliberate and pinned by a test that seeds a nameless card on purpose. Consolidating would break it.

³ The only surviving work is a comment so this isn't re-filed a third time — see §11.10b.

⁴ **Not an audit finding — found on 2026-07-14 while scoping §11.16, and reproduced.** §11.3 clamped the
depth injections; the newest history turn is the *other* unbounded non-droppable source, it is
force-included whatever it costs, and `overflow` is computed before history selection so it cannot see it.
A pasted message composes to 12,351 tokens against a 4,096-token window with `overflow: false`. Same money
+ wrong-error-message shape as the P0 it re-opens, and easier to reach.

⁵ Found by attacking §11.21's own fix: the card body (a 2,000-token description on a 4k model → **every turn
400s forever**), the memory extractor's lone chunk (15,004 tokens vs a 2,328-token budget → circuit breaker),
and the summariser's un-chunked input (a 300-message chat on 8k → 19,661 tokens vs 7,424, **retried
identically every turn — the summary dead permanently**). All three measured before being touched. One shared
`src/lib/token-clamp.ts` now serves all five clamp sites — writing this fix a *sixth* time in a sixth file is
how the class stays alive.

⁶ **Re-rated P2 → P1 by §11.21/§11.22.** They added two more silent trims, firing on **580 of 3,000** fuzz
configs. We converted loud failures into quiet degradations; that trade is only correct if the degradation is
visible, and it currently isn't.

⁷ Filed as a length-cap item, but the real finding is that the native character create/edit route has **no
zod body schema at all** — a live CLAUDE.md rule-6 boundary violation.

⁸ **SHIPPED 2026-07-15** (commit `db53f64b2` + the domain-folder refactor). The decomposition is cosmetic;
its **follow-on commit** (re-measure the assembled prompt rather than trusting three separate predictive
accounting formulas) is the structural fix for the bug class that had bitten five times. `assembleMessages`
now re-measures the assembled prompt and sheds oldest history to fit `inputBudget`; `overflow` is decided by
`computeOverflow(MustSendBlock)` (a compile-time guard keeps the must-send block from naming the summary /
memories). Re-auditing the shipped code (the same "verify the fix" pass that produced §11.21/§11.22) found a
sixth, narrower instance and closed it: the pre-flight probe's `overflow` was **not** invariant to the
recalled-memory reserve — a surviving *droppable* (example dialogue / non-depth lorebook) let the memory-less
probe over-report and spuriously 400 a sendable turn. Fixed by measuring `overflow` over only the genuinely
non-droppable core (`isDroppableSystemPart`); pinned by `prompt-composer-degradation-tests.ts` §13 and the
route ordering guard in `context-budget-tests.ts` (STEP 3: reject precedes summariser debit → reserve →
network).

**P0 ≈ 1.5 days · P1 ≈ 2 days · P2 ≈ 1.5 days.** **~6 engineer-days total** (was ~6–7; §11.10b's 3h
came out). The audit's own estimate held — but the work it *spawned* did not fit in it: §11.21 + §11.22
added ~1.5 days that no amount of reading would have found, because they came out of **verifying** the
fixes rather than reviewing them.

**REMAINING (2026-07-15): none — the remediation program is COMPLETE.** Batch 5 (`11.18`, `11.19`,
`11.20`, `11.23`) shipped and was verified against source 2026-07-15; Batch 6 (`11.16` + its follow-on)
**shipped 2026-07-15** and was re-verified (see footnote ⁸). Nothing is left to dispatch except the explicit
DON'Ts (`11.10b`, `11.17`, the `4.2` rewrite). See §13.11's **CURRENT STATE** block for the batch record.

**Ordering constraints:** all resolved — every batch has shipped, so no live ordering constraint remains.

---

## 10. Recommendation

1. **Do the P0 block first** (~1.5 days). It is entirely correctness-of-money and
   correctness-of-belief. The margin formula alone is two hours and is the only place the code
   can be quietly wrong while every test passes.
2. **Take the consolidation pass on `entity-extraction.ts` now — but only the safe half.** Four
   hours, no behavior risk, stops the file growing at 140 LOC/day. Explicitly **do not** touch the
   two orchestrators (§4.2, §4.3).
3. **The highest-leverage change is not a refactor: add direct tests to the untested seams.**
   `compose()` (555 LOC, zero direct tests) and `selectEntries()` (runs every single turn, zero
   direct tests) are where size actually hides defects. §4.1 is what that costs you.

The rest — the wallet, the isolation layer, the auth chokepoints, the fragility guards — is better
than most codebases at this stage. Resist churning it. **Three items in this document are
recommendations against work** (§5.5, §4.2, §6.3); they are as load-bearing as the rest. The third
of them, §6.3, was itself filed as work by two earlier passes before verification killed it — which
is the strongest argument in this document for verifying a finding before dispatching an agent at it.

---

## 11. Ready-to-paste remediation prompts

Each prompt is self-contained. **DIRECT** = paste as-is. **`/feature`** = prefix the prompt with
`/feature` so the project's definition-of-done runs. **No prompt needs plan mode** — the two that
once did are resolved (§9).

**Two prompts carry a hard STOP, and it is not decoration.** §11.3 must **reproduce** the overflow
before fixing it (the finding is static-only and may be wrong), and §11.10b must **not** consolidate
the schemas (the finding was wrong). An agent that reports "could not reproduce" or "the premise is
incorrect" has succeeded, not failed.

---

### 11.1 — Margin formula (P0 · DIRECT)

```
In /Users/navid/typescript/loob, create src/lib/billing/margin-sql.ts — a pure module (no db
import; mirror src/lib/billing/timing.ts's style) exporting:
  pricedDebitPredicateSql(alias: "" | "l." = "")
  revenueMicroSql(alias: "" | "l." = "")
  costMicroSql(alias: "" | "l." = "")
  marginMicroSql(alias: "" | "l." = "")
returning the literal SQL text for the "revenue / cost / margin over priced debit rows"
expression currently hand-duplicated in src/lib/billing/wallet-analytics.ts at:
  - getUserBreakdown ~L244-246 (alias "l.")
  - totalsQ (getPlatformStats) ~L292-293 (alias "")
  - dailyQ ~L309-310 (alias "")
  - breakdown() ~L319-321 (alias "")

FIX A REAL BUG WHILE UNIFYING: breakdown()'s `revenue` column (~L320) is
`COALESCE(-SUM(amount_micro), 0)` with NO `FILTER (WHERE meta ? 'baseCostMicro')`, unlike the
other three sites. That makes topModels/topCharacters margin a subtraction over an inconsistent
pair of subsets (revenue over ALL debits, cost over only priced ones). It is currently dormant —
every debit producer always sets meta.baseCostMicro — but it is a live drift trap. Use
revenueMicroSql("") for breakdown's revenue leg so all four sites share the identical
"kind='debit' AND meta ? 'baseCostMicro'" subset for both revenue and cost.

THE DEBIT PRODUCERS ARE FOUR, NOT THREE. There is exactly ONE wallet_ledger INSERT in the repo
(applyLedger, wallet.ts:129), reached by two debit fns — settleTurn (wallet.ts:413) and debit()
(wallet.ts:576). Their callers:
  1. chat-billing.ts:200  -> settleTurn; sets baseCostMicro at L184
  2. chat-summarisation.ts:170 -> debit();  sets baseCostMicro at L180
  3. entity-extraction.ts:1416 -> debit();  sets baseCostMicro at L1426
  4. wallet.ts:516 (reconcileUnsettledReserves) -> settleTurn, REPLAYING the persisted
     `settle_meta` that chat-billing.ts:194 wrote. It inherits baseCostMicro from (1) rather than
     setting it itself — which is why it is easy to miss when auditing "every debit producer."
     Do not overlook it.

WHY THIS IS A LIVE HAZARD AND NOT A CURIOSITY (this is the real justification for the work):
`meta.baseCostMicro` is a CONVENTION, enforced NOWHERE. settleTurn's meta defaults to null
(wallet.ts:382), debit()'s does too (wallet.ts:568), reconcile's settle_meta is typed
Record<string, unknown> | null (wallet.ts:498), and the DB check constraint
(src/db/schema/billing.ts:67) only requires the meta be a JSON object:
    check("wallet_ledger_meta_obj", sql`(meta IS NULL) OR (jsonb_typeof(meta) = 'object')`)
So a future debit producer that omits baseCostMicro type-checks, inserts cleanly, and silently makes
per-model margin disagree with platform margin. Unifying the SQL closes the divergence; it does not
close the hole that lets it come back.

OPTIONAL FOLLOW-ON (do it if it stays small; report and skip if it grows a tail): make baseCostMicro
structurally required at the debit seam rather than by convention — e.g. give settleTurn/debit a typed
`meta` parameter that REQUIRES baseCostMicro (a named InferenceDebitMeta type) instead of accepting a
bare Record<string, unknown> | null. That makes an unpriced debit a compile error. If this turns out to
ripple into the reconcile path's persisted-JSON round-trip, STOP and report it as a separate item —
do not force it.

Splice the fragments via sql.raw(...) into the existing sql`` templates. This is safe: the text is
100% internal literal, never user input. Keep metaKey as a bound param exactly as today.

Add src/lib/billing/margin-sql.test.ts (vitest, beside margin-sql.ts — picked up by npm test):
  1. Unit-test each exported function's literal output at alias "" and "l.".
  2. Regex-extract the FILTER clause from revenueMicroSql() and costMicroSql() and assert they are
     IDENTICAL — the regression test for the bug you just fixed.
  3. Static scan: read wallet-analytics.ts and assert ZERO occurrences of the literal
     `meta->>'baseCostMicro')::bigint` remain outside margin-sql.ts.

Run: npx tsc --noEmit, npm run lint, npm test, npm run test:billing.
Acceptance: all 4 call sites import from margin-sql.ts; no hand-written baseCostMicro arithmetic
remains in wallet-analytics.ts; new tests pass; /admin/billing numbers unchanged for existing data.
```

---

### 11.2 — False SillyTavern claim in the admin UI (P0 · DIRECT)

```
In /Users/navid/typescript/loob, fix four stale SillyTavern-provisioning comments/copy left over
from the ST decoupling. ST is fully removed: no `st` service in docker-compose.yml or
docker-compose.prod.yml, no src/lib/auth/st-provision.ts, zero ST HTTP calls in src/ (see
docs/archive/sillytavern-decoupling/decoupling-complete.md). Do NOT change any logic — these are
comment/copy-only edits.

IMPORTANT — do not over-clean: chat import/export is still SillyTavern-JSONL-FORMAT-compatible.
That is a file format, not a live service. Leave all copy about ST-compatible import/export,
and the "mirrors ST's request shape/macros" comments in connection.ts / templating.ts /
providers.ts, exactly as they are.

1. src/app/(app)/admin/users/[userId]/admin-user-actions.tsx:152 — the ban ConfirmDialog's
   `description` currently claims the action "disables their SillyTavern account." The handler
   (src/app/api/admin/users/route.ts:44-84) only calls auth.api.banUser + auth.api.revokeUserSessions.
   Change the copy to:
     "Logs them out immediately and blocks future logins. Their data is retained."
2. src/lib/auth/auth.ts:27-28 — delete the two bullet lines claiming a matching SillyTavern account
   is provisioned on user create. No such hook exists.
3. src/app/api/characters/create/route.ts:18-19 — replace the comment claiming the card is
   "forwarded to SillyTavern, which embeds it in a PNG" with one matching what createCharacterCard
   actually does (src/lib/characters.ts:656-659): the card is stored directly as a char-native
   content-addressed record + avatar blob; there is no PNG-embedding step.
4. src/app/api/admin/users/route.ts:21-25 — replace the module doc comment describing ST-account
   mirroring on disable ("disabling a user is mirrored to their SillyTavern account too… ST mirroring
   is best-effort") with: Better Auth is the sole authority for identity/role/ban; banning sets the ban
   flag/reason/expiry and revokes live sessions; data is retained. Its own body (L69-72) contradicts the
   current comment.
5. scripts/char-health.ts:15 — still documents ST_BASE_URL / ST_ADMIN_* / ST_USER_SECRET as REQUIRED
   env. Nothing in src/ reads any of them (verified: zero hits). Remove them from the required-env list.
6. .env.local:6 still sets ST_BASE_URL=http://127.0.0.1:8000, now dead. Do NOT edit .env.local yourself
   (it is the user's local file, likely gitignored) — just REPORT it so they can remove it. Also check
   whether .env.production.example or docs/operations/deployment.md still list any ST_* var; if so,
   remove them there too (those ARE tracked).

Then run: npx tsc --noEmit, npm run lint, and grep -ri "sillytavern" src/ scripts/ to confirm every
remaining hit is FILE-FORMAT copy (card spec, .jsonl import/export, macro/world-book conventions) and
not a claim about a live ST service.
```

---

### 11.3 — `compose()` depth-injection overflow (P0 · DIRECT, with a hard reproduce-gate)

> **The product decision is made: TRUNCATE.** When a user's at-depth content can't fit, each depth
> injection is clamped via the existing `clampToTokens()` — not dropped, and not turned into a refused
> turn. A truncated author's note beats a vanished one, and the comment at `prompt-composer.ts:604` is
> explicit that this content is meant to survive. A pre-flight hard-reject remains as a backstop for
> the pathological case only. That was decided on 2026-07-13; the prompt below now prescribes it, so
> this item no longer needs plan mode.
>
> **STEP 0 is still a hard stop.** The defect is traced statically and was never reproduced. If the
> agent cannot reproduce it, it must stop and report that — "could not reproduce" is a valid and
> valuable outcome, not a failure to paper over.

```
Investigate and fix a context-overflow defect in src/lib/prompt-composer.ts's compose().

THE DEFECT (statically traced; reproduce it first): compose() builds `depthInjections` (persona@depth,
settings.authorsNote@depth, lorebook AT_DEPTH_* entries, character.characterNote@depth — built
~L451-494) whose token cost IS counted into fixedTokens via fixedNonSystem() (~L593-598), but the
graceful-degradation block (~L605-624) can NEVER drop them. It only drops example dialogue, NON-depth
lorebook entries (the filter at ~L611 matches the source prefix "lorebook:", while depth entries carry
"lorebook@depth:"), recalled memories, and the summary.

No upstream cap prevents this: persona.description (persona-types.ts:63), settings.authorsNote
(settings-schema.ts:112), and lorebook entry content (lorebook-types.ts:125) all lack `.max()`, and the
native character create/edit route has no zod body schema at all, so depthPrompt.prompt is uncapped.
So depth injections alone can exceed inputBudget; historyBudget floors at 0 (~L626) but fixedTokens
itself is never re-checked, the history loop force-includes the newest turn regardless (~L636 — on
iteration 1 `includedRev.length` is 0 so the guard short-circuits), and route.ts:233 only console.warn()s.

STEP 0 — REPRODUCE before fixing. Recipe: a BYOK/local connection with contextWindow ~4096-8192 (the
floor is 1024, settings.ts:388), a character's-note (depth_prompt) of ~3000-4000 tokens set via the
native editor, plus a long author's note at depth. Confirm the assembled prompt exceeds the budget.
If you CANNOT reproduce it, stop and report that — the finding is static-only and may be wrong.

STEP 1 — CHARACTERIZATION TESTS FIRST, before touching compose(). compose() currently has ZERO direct
unit tests; the only caller in any test is scripts/context-budget-tests.ts, whose degradation test
(~L326-333) stresses messageExample only and never asserts estimatedTokens <= limit anywhere. Create
scripts/prompt-composer-degradation-tests.ts (wire as "test:composer-degradation" in package.json,
following the existing scripts/*-tests.ts node --import ./scripts/ts-register.mjs pattern):
  1. Pin CURRENT (buggy) behavior: large persona@depth + tiny budget -> today's actual output.
  2. Each of the 4 depth sources individually oversized vs a small budget -> assert (post-fix)
     estimatedTokens <= limit ALWAYS holds. This invariant is asserted nowhere today.
  3. All 4 stacked, overflowing only in combination.
  4. Degradation priority is stable and depth content is the LAST thing to shrink.
  5. Regression: the latest history turn and the continuity reminder are still NEVER dropped
     (mirror the existing assertion at scripts/context-budget-tests.ts:331).

STEP 2 — THE FIX. The approach below is DECIDED — implement it, do not re-litigate it. (Truncate, do
not drop and do not refuse; the owner chose this on 2026-07-13.)
  - Reuse the clampToTokens() helper the file ALREADY has (~L743-754, already used for the summary)
    to bound each depth injection's content to a per-source ceiling, computed BEFORE fixedTokens is
    finalized at ~L600. Do NOT make depth injections freely droppable: the comment at ~L604 is explicit
    that this content is meant to survive, and users deliberately place it close to generation. A
    truncated author's note beats a vanished one.
  - Size the ceiling relative to inputBudget using the existing CLAMPS/MIN_TOKEN_BLOCK pattern in
    src/lib/context-budget.ts. Do NOT invent a new magic number; if you need a shared constant, add it
    next to MIN_TOKEN_BLOCK (CLAUDE.md hygiene rule 3).
  - Backstop: after clamping, if fixedTokens can STILL exceed inputBudget (pathological — e.g. an
    admin-misconfigured catalog contextWindow; validators.ts:39 only enforces positive()), have
    compose() signal it distinctly so src/app/api/chat/route.ts can reject the turn BEFORE the wallet
    reserve (~L271) and the provider call, reusing the existing upstream-error.ts "context_overflow"
    message rather than inventing new copy. This converts a wasted reserve + provider 400 into a cheap,
    honest pre-flight rejection.

DO NOT decompose compose() in this PR. The 5 marked sections (// === 1..5 === at ~L195, 223, 441, 536,
643) are a separate, later, mechanical refactor — bundling them here would hide a behavior fix inside a
move diff.

VERIFY: npm run test:composer-degradation (new), npm run test:context-budget (existing — must still pass
unmodified), npx tsc --noEmit, npm run lint. Do not change the priority order of the EXISTING degradation
steps (example dialogue -> lorebook -> memories -> summary).
```

---

### 11.4 — Run the wallet balance invariant in production (P0 · **`/feature`**)

> `/feature` because it adds a new admin route + panel + a scheduled job — a new surface, so it
> needs `withAdmin`, `test:route-guard`, deployment docs, and a browser pass.

```
/feature

src/lib/billing/wallet.ts's verifyBalanceInvariant (L708-719) checks one user's
balance == SUM(ledger) invariant but has ZERO callers outside test scripts — the wallet's core
correctness property never runs in production.

1. Add verifyAllBalanceInvariants(): Promise<{ checked: number; drifted: Array<{ userId: string;
   cached: number; summed: number }> }> to wallet.ts. Use ONE set-based query, NOT a per-user loop:
     SELECT w.user_id, w.balance_micro, COALESCE(SUM(l.amount_micro),0) AS summed
     FROM wallet w LEFT JOIN wallet_ledger l ON l.user_id = w.user_id
     GROUP BY w.user_id, w.balance_micro
     HAVING w.balance_micro <> COALESCE(SUM(l.amount_micro),0)
   plus a `SELECT count(*) FROM wallet` for `checked`. Comment that this is an O(ledger rows) scan —
   daily cadence, NOT the every-5-min reconcile loop.

2. Add src/app/api/admin/billing/integrity/route.ts, withAdmin-wrapped (per CLAUDE.md — never a
   hand-rolled role check), calling verifyAllBalanceInvariants(). Add a "Ledger integrity" panel to
   src/app/(app)/admin/billing/admin-billing.tsx, mirroring risk-review.tsx's fetch/render pattern.

3. Wire a periodic backstop mirroring the EXISTING pattern: src/instrumentation-node.ts's
   startReconcileLoop() has a standalone twin, scripts/billing-reconcile.ts (npm run billing:reconcile),
   documented as external cron in docker-compose.prod.yml ~L151-156 and docs/operations/deployment.md
   ~L223-233. Extend that script (or add a sibling) to call verifyAllBalanceInvariants() and, per
   drifted user, call alertPaymentAnomaly('wallet-balance-drift', { userId, cached, summed }) from
   src/lib/report-error.ts — the same function wallet.ts already uses for 'wallet-went-negative'. Exit 1
   on any drift so cron monitoring catches it. Do NOT add this to the 5-minute in-process loop.
   Document it in deployment.md's wallet reconciliation section.

4. Extend scripts/billing-invariants-tests.ts: seed a deliberately drifted wallet row
   (UPDATE wallet SET balance_micro = balance_micro + 1) and assert verifyAllBalanceInvariants()
   catches it; assert a clean set returns drifted: [].

Verify: npx tsc --noEmit, npm run lint, npm run test:route-guard, npm run test:billing, and a browser
pass on /admin/billing including the error path (what the panel shows when the query fails).
```

---

### 11.5 — Relabel the two cost dashboards (P1 · DIRECT)

```
In /Users/navid/typescript/loob: admin-analytics.ts's getOverview().costUsd (L74, sums
usage_event.cost_usd) and wallet-analytics.ts's getPlatformStats().spentMicro (sums wallet_ledger
debits) are NOT conflicting answers to the same question. Verified — they measure different things
BY DESIGN:
  - usage_event.cost_usd: EVERY inference including BYOK (route.ts:414-436, "BYOK logs the real
    source"); managed rows carry real provider COGS, BYOK rows are always a market-rate estimate
    (usage-pricing.ts:130). Best-effort writes (usage-log.ts, errors swallowed ~L143-145).
  - wallet_ledger debits: managed-only (settleMeteredTurn is a documented no-op for BYOK,
    chat-billing.ts:147-149, gated at L154) — the branded all-in charge (COGS + margin) = char's revenue.
These will structurally never match; the gap tracks BYOK adoption, not a defect.

DO NOT add reconciliation logic and DO NOT add an alert on their delta. Forcing them to agree would be
wrong. This is a relabeling + documentation fix only:

1. src/app/(app)/admin/analytics/page.tsx ~L113: the bare label="Cost" StatCard reads to an admin as
   "what we spent/earned." Relabel explicitly, e.g. label="Inference cost (all traffic, est.)" with a
   sub/hint like "managed COGS + BYOK estimate — not char revenue, see Billing".
2. src/app/(app)/admin/billing/platform-overview.tsx ~L327: label="Spent (revenue)" is fine; strengthen
   its hint to "managed inference only — BYOK isn't billed here".
3. Add a short paragraph to docs/architecture/payments-billing.md stating this scope difference
   explicitly, matching the codebase's existing convention of documenting "deliberately different, not a
   bug" metric splits.

No query, schema, or logic changes. Verify with npm run lint and a browser pass on both admin pages.
```

---

### 11.6 — `admin-analytics.ts` dedup (P1 · DIRECT)

```
In /Users/navid/typescript/loob/src/lib/admin-analytics.ts, dedup three provably-identical SQL
fragments. Verified character-by-character before you start — do not assume, re-verify:

1. Delete the local `ageExpr` (~L287-298) and use the existing module-level AGE_CASE constant
   (~L642-650) in demographicsPerCharacter instead. They are IDENTICAL today (same 18/25/35/45
   boundaries, same labels, same 'unknown' fallback for malformed/NULL birthdates) — only whitespace
   differs. Both call sites already alias the joined table `u`, so no parameterization is needed.
2. Extract topUsersByWhere(where: SQL): Promise<UserSlice[]> from the byte-identical query+mapper
   duplicated in characterDetail (~L675-680, mapper ~L697) and modelDetail (~L729-734, mapper ~L750).
   Call it from both.
3. Extract dailyRequestsByWhere(where: SQL): Promise<{day: string; requests: number}[]> from the
   byte-identical query+mapper in the same two functions (~L681-684/698 and ~L735-738/751). Call it
   from both.

DO NOT touch dailySeries (~L329-338) — it is NOT a duplicate. It aggregates a materially richer shape
(tokensIn/tokensOut/costUsd/requests/activeUsers) and only shares the date-trunc fragment.

DO NOT merge characterDetail and modelDetail into one generic entityDetail(). They differ in real ways:
the summary column (`count(DISTINCT chat_id) AS sessions` vs `count(DISTINCT character_id) AS characters`),
the secondary breakdown's LIMIT and filter, and characterDetail has an audience/demographics query that
modelDetail lacks entirely. A shared function would need per-call-site conditionals — worse than the
duplication.

Add the guard that does not exist today: scripts/analytics-demographics-parity-tests.ts (npm script
"test:analytics-demographics", patterned off scripts/analytics-chatrun-tests.ts). Seed one user with a
known birthdate + one usage_event row, then assert demographicsPerCharacter() and
characterDetail().audience report the IDENTICAL ageBucket for that user. Silent drift between the two
copies is the actual risk here, and nothing currently catches it.

Verify: npx tsc --noEmit, npm run lint, npm run test:analytics, npm run test:analytics-chatrun, the new
test, and a browser pass over /admin/analytics + a character detail page + a model detail page comparing
the rendered numbers before and after. Do not trust that the extraction was "obviously correct" — compare
actual output.
```

---

### 11.7 — Split `entity-extraction.ts` (P1 · DIRECT)

```
Split src/lib/entity-extraction.ts (1659 lines) into src/lib/entity-extraction/ — a ZERO-BEHAVIOR-CHANGE
structural refactor. Move code and fix imports only. extractEntities and maybeExtractEntities (the two
orchestrators) move into index.ts with their function bodies BYTE-IDENTICAL — only their surrounding
import statements may change. If you find yourself editing inside either function, stop; you are out of
scope.

Create (verified line ranges from the current flat file):
- entity-extraction/schema.ts — L93-242 verbatim: UpsertSchema, ExtractionSchema, unwrapSchema,
  describeJsonShape, EXTRACTION_SHAPE_HINT, SYSTEM_PROMPT, StructuredEntitySchema,
  StructuredExtractionSchema, STRUCTURED_SCHEMA_NAME/DESCRIPTION, COMBINED_SYSTEM_PROMPT,
  StructuredCombinedSchema, STRUCTURED_COMBINED_SCHEMA_NAME/DESCRIPTION, toUpserts. Also export
  UpsertSchema/ExtractionSchema/StructuredEntitySchema for sibling use (not through the barrel).
  NOTE: SYSTEM_PROMPT and COMBINED_SYSTEM_PROMPT are DERIVED constants (prose frame from
  src/lib/prompts/memory.ts + a schema-derived shape hint), not raw prompt literals — they correctly
  stay here with the schema derivation, NOT in src/lib/prompts/. Do not "fix" that.
- entity-extraction/classification.ts — the GenerateResponse interface (currently L69-82),
  ExtractionOutcome/ExtractionFailure (L278-292), ParsedExtraction (L314-320), readFinishReason
  (L322-331), classifyExtraction (L333-359), and classifyStructured (L678-692 — currently defined AFTER
  the parsing functions; move it here, it is the structured counterpart of classifyExtraction).
- entity-extraction/parsing.ts — parseUpserts (L574-593), CombinedExtractionSchema + parseCombined
  (L595-620), recoverPartialUpserts (L622-676), fakeStructuredObject (L694-727 — a test-seam pure
  parser, structurally a sibling). Import `type ParsedExtraction` from "./classification" (type-only —
  no runtime cycle).
- entity-extraction/budgeting.ts — MAX_EXTRACTION_CHUNKS_PER_TURN, MIN_EXTRACTION_SLICE_TOKENS,
  EXTRACTION_PROMPT_OVERHEAD_TOKENS (L361-376); MIN_EXTRACTION_OUTPUT_TOKENS, OUTPUT_CAP_SLICE_RATIO
  (private), DEFAULT_EXTRACTION_OUTPUT_CAP, FALLBACK_EXTRACTION_OUTPUT_TOKENS, EXTRACTION_TEMPERATURE
  (L377-417 — EXCLUDING MIN_ROSTER_TOKENS/DEFAULT_ROSTER_TOKENS at L418-424, which go to roster.ts
  despite being textually adjacent); extractionOutputCap (L426-437); planChunkRanges (L439-476).
- entity-extraction/roster.ts — MIN_ROSTER_TOKENS, DEFAULT_ROSTER_TOKENS (L418-424); rosterLine
  (private, L479-483); renderRoster (L485-501); normalizeForMatch/isMentionedInSlice (private,
  L503-529); selectRoster (L531-572).
- entity-extraction/index.ts — everything else: the header comment, isFakeExtractionEnabled, ExtractArgs,
  ExtractResult, hasCustomEndpoint + reportStructuredFallback (L729-757 — these two are single-use
  orchestration glue, one of them side-effecting; they stay here, they are NOT "pure functions to
  extract"), extractEntities (L763-1142, body UNCHANGED), MaybeExtractArgs, maybeExtractEntities
  (L1194-1659, body UNCHANGED).

Delete the flat src/lib/entity-extraction.ts. Do NOT keep both — fix the importers instead (below).

Re-export from index.ts exactly these so every external importer keeps working: SYSTEM_PROMPT,
EXTRACTION_SHAPE_HINT, COMBINED_SYSTEM_PROMPT, StructuredExtractionSchema, STRUCTURED_SCHEMA_NAME,
STRUCTURED_SCHEMA_DESCRIPTION, extractEntities, maybeExtractEntities, extractionOutputCap, selectRoster,
renderRoster.

CRITICAL — fix these 5 script files or the test/probe suite breaks WHILE tsc and lint stay green.
scripts/ts-resolve-hook.mjs only rewrites EXTENSIONLESS specifiers, so an explicit ".ts" bypasses the
barrel-directory fallback entirely:
1. scripts/memory-tests.ts — 3 occurrences of "../src/lib/entity-extraction.ts" -> drop the .ts suffix.
2. scripts/roster-relevance-probe.ts, scripts/combined-memory-probe.ts, scripts/structured-nsfw-probe.ts
   — same fix, drop the .ts suffix.
3. scripts/context-budget-tests.ts — this one is NOT an import. It does
   readFileSync(new URL("../src/lib/entity-extraction.ts", import.meta.url)) for 4 source-text
   drift-guard assertions, and will silently throw ENOENT if left alone (a plain fs read is invisible to
   any resolver). Replace the single `extractionSrc` read with THREE reads:
     extractionIndexSrc     <- entity-extraction/index.ts      (checks ": SUMMARY_MAX_TOKENS)")
     extractionBudgetingSrc <- entity-extraction/budgeting.ts  (checks
                               "MIN_EXTRACTION_SLICE_TOKENS = MIN_TOKEN_BLOCK",
                               "FALLBACK_EXTRACTION_OUTPUT_TOKENS = 400",
                               "DEFAULT_EXTRACTION_OUTPUT_CAP = 800")
     extractionRosterSrc    <- entity-extraction/roster.ts     (checks
                               "MIN_ROSTER_TOKENS = MIN_TOKEN_BLOCK")
   Do NOT weaken these checks to make them pass.

Acceptance:
- npx tsc --noEmit and npm run lint clean.
- npm run test:context-budget passes (proves the 3-way source-guard split still trips on a re-inlined
  literal).
- npm run test:memory passes with DATABASE_URL set (proves SYSTEM_PROMPT / EXTRACTION_SHAPE_HINT /
  COMBINED_SYSTEM_PROMPT are still byte-identical and the full pipeline still works end to end).
- git diff on extractEntities's and maybeExtractEntities's function BODIES is empty.
- No new import cycles: index.ts may import from any sibling; siblings must not import from index.ts;
  parsing.ts's only cross-sibling import is a type-only ParsedExtraction from classification.ts.
```

---

### 11.8 — Extract `lorebook-matching.ts` + its first tests (P1 · DIRECT)

```
Extract the pure lorebook keyword-matching engine out of src/lib/lorebooks.ts into a new
src/lib/lorebook-matching.ts. ZERO-BEHAVIOR-CHANGE — move code only, no logic edits.

Move to src/lib/lorebook-matching.ts:
- clampProbability (currently lorebooks.ts L27-31). NOTE: this is ALSO used by the CRUD path
  (defaultEntry, ~L55, outside the range being moved), so export it and have lorebooks.ts import it back
  for that one use site.
- escapeRegex, parseRegexKey, matchesKey, secondaryPass, probabilityPass (L645-713) — keep private.
- SelectOptions + selectEntries (L715-776).

New file imports: SELECTIVE_LOGIC, type Lorebook, type LorebookEntry from "./lorebook-types";
estimateTokens from "./tokens"; type TokenizerId from "./tokenizer".

In lorebooks.ts: delete L27-31 and L645-776. Add
  import { clampProbability, selectEntries, type SelectOptions } from "./lorebook-matching";
and re-export for back-compat:
  export { selectEntries, type SelectOptions } from "./lorebook-matching";
Drop the now-unused estimateTokens / TokenizerId imports from lorebooks.ts (both were used exclusively
inside the moved code — confirm with tsc). KEEP SELECTIVE_LOGIC imported in lorebooks.ts — it is still
used at ~L53 and ~L606-607, outside the extracted range.

Update the two real callers (these are the ONLY two importers of selectEntries in the repo):
- src/lib/prompt-composer.ts:8 — point at "./lorebook-matching" directly (this is the hot production
  path; it should reflect its real dependency).
- scripts/memory-tests.ts:147 — point the dynamic import at "../src/lib/lorebook-matching.ts".

ADD THE FIRST DIRECT TESTS. selectEntries runs on EVERY chat turn and has ZERO direct coverage today.
(A comment in scripts/lorebook-store-tests.ts claims "the matching engine is covered by
scripts/lorebook-tests.ts" — that comment is STALE; lorebook-tests.ts only tests mergePersonaLorebook.
Delete or correct that comment too.) Create scripts/lorebook-matching-tests.ts (DB-free — these are pure
functions, no ensureDatabaseUrl needed), wired as "test:lorebook-matching" in package.json, covering:
primary-key match within the scanDepth window; whole-word vs substring; case-insensitivity; regex-style
keys (/pattern/flags) INCLUDING a malformed regex falling back to literal .includes(); secondary-key
logic (AND_ANY / AND_ALL / NOT_ANY / NOT_ALL); constant entries bypassing the primary-key requirement;
the probability gate at 0/100/mid (inject a deterministic roll); and priority-ordered token-budget
truncation (opts.budgetTokens).

Acceptance: npx tsc --noEmit and npm run lint clean; npm run test:lorebooks, npm run test:lorebook-store,
npm run test:memory all still pass unmodified (memory-tests.ts's two selectEntries assertions at ~L387/390
are the existing regression coverage); npm run test:lorebook-matching passes and genuinely exercises the
branches above, not just a smoke call; git diff shows selectEntries's body unchanged except its location.
```

---

### 11.9 — Split `meterTurn` (P1 · DIRECT)

```
Split the inline `meterTurn` method (src/app/api/chat/route.ts ~L400-501, a property of the object literal
passed to pumpTurn() at ~L337) into two named local functions: settleBilling and
scheduleMemoryMaintenance. ZERO-BEHAVIOR-CHANGE extract-function, not a rewrite.

Both stay as nested function declarations INSIDE the existing withUser handler, declared immediately before
`const stream = pumpTurn(upstream, {`. Do NOT move them to src/lib/ — they close over ~19 outer locals
(composed, model, turnTokenizerId, userId, charModel, settings, chatIdForPersist, characterId, character,
isManaged, reserveId, servedBackend, contextBudget, persona, body, swipe, swipeIndex, continueTurn,
continueIndex). Turning those into explicit parameters would be a much larger, riskier diff for no benefit.
Leave them as closure reads exactly as they are today.

1. async function settleBilling(args: Pick<PumpResult, "assembled" | "cleaned" | "providerUsage" |
   "messageId" | "swipeId" | "ttftMs" | "durationMs">): Promise<void>
   Body = today's `if (cleaned) { ...L401-452... } else { ...L484-499... }` verbatim, reading args.* instead
   of the destructured callback params. Add `type PumpResult` to the existing
   `import { pumpTurn } from "@/lib/inference/pump";` — note the inner ProviderUsage type is NOT exported,
   which is why Pick<PumpResult, ...> is used rather than naming it.

2. function scheduleMemoryMaintenance(): void
   Body = today's L458-483 (the `void (async () => {...})();` IIFE) verbatim. It takes ZERO parameters —
   confirm none of meterTurn's 7 callback args appear inside it; everything it reads is an outer local.

3. meterTurn becomes:
     async meterTurn({ assembled, cleaned, providerUsage, messageId, swipeId, ttftMs, durationMs }) {
       await settleBilling({ assembled, cleaned, providerUsage, messageId, swipeId, ttftMs, durationMs });
       if (cleaned) scheduleMemoryMaintenance();
     },

LOAD-BEARING ORDERING CONSTRAINT — do not "improve" this. scheduleMemoryMaintenance must run ONLY after
`await settleBilling(...)` resolves, and ONLY when `cleaned` is truthy. That exactly reproduces today's
control flow, where the memory IIFE is nested inside the `if (cleaned)` branch AFTER
`await settleMeteredTurn(...)` — so if settlement throws today, the memory work never starts. Do NOT fire
them in parallel, do NOT move it before the await, and do NOT swallow settleBilling's rejection to force
the memory work to always run. Any of those is a real behavior change disguised as a refactor.

Acceptance: npx tsc --noEmit and npm run lint clean; npm run test:route-guard, npm run test:billing,
npm run test:pump pass unmodified; npm run test:memory:cogate passes (it hits POST /api/chat over HTTP with
fake inference — the actual behavioral check for this file); git diff shows the extracted bodies are
textually identical to their source.
```

---

### 11.10 — `card-sanitizer.ts` typed returns + first unit tests (P1 · DIRECT)

```
In /Users/navid/typescript/loob, src/lib/card-sanitizer.ts has `Record<string, unknown>` casts at L105,
300, 500, 516, 532, 550.

FIRST, understand what this is NOT: I verified these are not a security bug. They operate on
sanitizeCardObject's OWN self-constructed output (built field-by-field via cleanString/cleanNumber/
cleanBool/cleanStringArray, L65-306), which is then zod-validated by CardSchema
(src/lib/character-store.ts:35-47) at the storage boundary in putCard immediately after. The object's
runtime shape is guaranteed by construction; it just isn't TYPED that way, which is why the casts exist.
This is a type-safety cleanup, not a security patch.

DO NOT make the sanitizer strict. A strict zod gate here would break real-world messy card imports (V1
flat cards, hybrid V2/V3, unknown vendor extension keys). The tolerant hand-rolled cleaners are the
CORRECT design — keep them as the fallback path.

1. Give sanitizeCardObject (and sanitizeBookEntry / sanitizeCharacterBook / sanitizeCardExtensions) proper
   return-type interfaces matching the literal shape each already builds, instead of
   Record<string, unknown>. This alone should let you delete the casts at L300, 500, 516, 532, 550 with
   zero behavior change. Confirm with npx tsc --noEmit.

2. Add the unit tests that do not exist. There is NO dedicated test file for card-sanitizer.ts today —
   scripts/import-native-tests.ts only covers one happy-path JSON import, never the hardening logic.
   Create scripts/card-sanitizer-tests.ts (pure, no DB — wire as "test:card-sanitizer" in package.json),
   covering: malformed top-level shapes (array / string / null raw); missing or empty name ->
   CardSanitizeError; oversized fields clamping to caps; {{original}} macro stripping from system_prompt
   and post_history_instructions; unknown `extensions` keys dropped; a character_book with non-array
   `entries` returning undefined rather than crashing; and — specifically regression-covering this finding
   — moderationTextFromCard() called against EVERY one of those malformed shapes to prove it never throws.

Do NOT touch CardSchema or StCharacterEntrySchema, and do NOT try to consolidate them. Their `name`
optional-vs-required difference LOOKS like a bug and is not — it is deliberate and pinned by a test
(see §6.3 / §11.10b). Tightening either one breaks scripts/characters-native-tests.ts:110-125.

Verify: npx tsc --noEmit, npm run lint, npm run test:import-native, and the new npm run test:card-sanitizer.
```

---

### 11.10b — Consolidate the two card schemas (**DO NOT DO THIS** — gated · was P1)

> **The recommendation is to NOT do this.** The third pass refuted the premise (§6.3): the `name`
> optional-on-write / required-on-read asymmetry is **deliberate, documented
> (`characters.ts:125-127`), and pinned by a test that seeds a nameless card on purpose
> (`scripts/characters-native-tests.ts:110-125`)**. The loose write schema is a lossless-passthrough
> backstop for legacy/corrupt rows; the strict read schema is what makes such a row degrade to `null`
> instead of rendering a nameless character. Tightening `CardSchema` — the obvious "consolidation" —
> **breaks that test and deletes the backstop.** No production path can persist a nameless card
> anyway; all three already gate `name` (`card-sanitizer.ts:262`, `create/route.ts:46`,
> `[id]/route.ts:57`).
>
> The two schemas also model **different shapes** (read = the ST entry envelope with its nested
> `data` object; write = the flat card doc), so there is no clean shared base to extract.
>
> `docs/archive/code-quality/code-fragility-audit.md:1002` is the **origin of this stale belief**, not evidence for it.

**The only work worth doing here is a 20-minute comment (DIRECT), so this doesn't get re-filed a
third time:**

```
In /Users/navid/typescript/loob, add a comment to CardSchema (src/lib/character-store.ts:35) — the
write-boundary card schema whose `name` is z.string().optional().

This is a COMMENT-ONLY change. Do NOT tighten the schema. Do NOT consolidate it with
StCharacterEntrySchema (src/lib/characters.ts:134-190). Do NOT touch any logic.

Two audits have now filed the optional-vs-required `name` difference between these two schemas as a
latent read/write bug. It is not one — it is the design, and it is load-bearing:
  - The strict READ side (StCharacterEntrySchema, name: z.string().min(1)) exists precisely so a
    legacy/corrupt nameless row degrades to null rather than rendering an identity-less Character.
    characters.ts:125-127 already explains this.
  - The loose WRITE side is the lossless-passthrough backstop that lets such a row exist and be
    round-tripped at all.
  - scripts/characters-native-tests.ts:110-125 PINS this contract — it putCard()s a nameless card on
    purpose and asserts listCharacters filters it and getCharacter returns null. Requiring `name` on
    CardSchema would break that test.
  - No production path can create one regardless: card-sanitizer.ts:262-266 throws CardSanitizeError,
    and both api/characters/create/route.ts:46 and api/characters/[id]/route.ts:57 return 400.

Write a short comment on CardSchema stating that the optional `name` is DELIBERATE, pointing at the
read-side schema and at the test that pins the behavior. Keep it to the file's existing comment
density — a few lines, not an essay.

Verify: npx tsc --noEmit, npm run lint. No test should change.
```

---

### 11.11 — `memory-drawer.tsx` → `apiGet`/`apiSend` + zod (P2 · DIRECT)

> Do this **before** §11.12 — that prompt reuses the `AuthoredLoreViewSchema` you add here.

```
In src/lib/validators.ts, add an "in-chat memory drawer" section with MemoryEntitySchema, MemoryViewSchema,
MemoryEntityResponseSchema, and AuthoredLoreViewSchema (+ nested AuthoredLoreBookSchema /
AuthoredLoreEntrySchema), matching the field shapes currently hand-declared as MemoryEntityDTO /
MemoryViewDTO / AuthoredLoreViewDTO / AuthoredLoreBookDTO / AuthoredLoreEntryDTO in
src/components/memory-drawer.tsx (~L37-80). Export z.infer types under the same DTO names so existing
imports keep working.

(Note: there is no server-side zod schema to share — the memory routes return NextResponse.json(...)
validated only by TS return type. validators.ts is the right single-source home; its own header says
"add a schema when a caller adopts api-client".)

Then in src/components/memory-drawer.tsx:
- Delete the local interface declarations (~L37-80); import the types from @/lib/validators. Do not leave
  two competing definitions — either re-export from memory-drawer.tsx (chat-panel.tsx currently imports
  AuthoredLoreViewDTO from there) or update chat-panel.tsx's import.
- Import apiGet, apiSend, ApiError from @/lib/api-client.
- Replace all 5 raw fetches:
  - load() ~L109-111       -> apiGet(base, MemoryViewSchema). Keep the existing try/catch and
                              loading/error state; delete the now-redundant `if (!res.ok) throw` line
                              (apiGet throws ApiError on non-2xx, so the catch still sets the message).
  - patch() ~L137-144      -> apiSend("PATCH", url, body, MemoryEntityResponseSchema); then await load().
  - forget() ~L145-148     -> apiSend("DELETE", url); then await load().
  - promote() ~L149-155    -> apiSend("POST", url, undefined, MemoryEntityResponseSchema); then await
                              load() and router.refresh().
  - updateNow() ~L160-179  -> apiSend("POST", `${base}/extract`, undefined, MemoryViewSchema). Move the
                              409-specific message from `res.status === 409` to
                              `err instanceof ApiError && err.status === 409`.
- Also fix the 6th raw fetch of the same shape: src/app/chat/[id]/chat-panel.tsx's forgetByName()
  (~L226-251) — replace fetch(memoryBase) + its inline hand-typed cast with
  apiGet(memoryBase, MemoryViewSchema).

This is a real bug fix, not just hygiene: patch/forget/promote currently SWALLOW the server's error text
on failure — the UI just goes stale with no message. apiSend throws ApiError with the real message.

Do NOT touch useMessageStreaming, useChatMessages, or the send()/streamReply path.

Verify: npx tsc --noEmit, npm run lint, npm run test:memory, npm run test:validators. In the browser: open
a chat with memory entities, exercise pin/edit/forget/promote, then force a network failure during patch()
and confirm a real error message now surfaces instead of silent staleness.
```

---

### 11.12 — `chat-panel.tsx` prop grouping + lore error state (P2 · **`/feature`**)

> `/feature` because it changes a user-facing surface (a new error state on the Memory button and
> drawer) on the live chat page, so it needs the full bar — including a browser pass on the **error**
> path, not just the happy path. Requires §11.11 first.

```
/feature

In src/app/chat/[id]/chat-panel.tsx (673 loc), a client component fed by the server component
src/app/chat/chat-room.tsx, make two SCOPED changes. Do NOT touch useMessageStreaming, useChatMessages,
useInlineEdit, useChatScroll, send(), or streamReply — those own the live streaming path and must not
appear in the diff. Grep the final diff to confirm.

(a) PROP GROUPING (25 props -> 17), staying RSC-serializable (plain objects only, no functions/classes):
1. In src/components/connection-switcher.tsx, extract and export its props type:
     export type ConnectionSwitcherProps = { profiles: SwitcherProfile[]; activeProfileId: string;
       activeSource: string; activeSourceLabel: string; activeModel: string; favorites: ModelRef[];
       recents: ModelRef[] };
   and have the component accept it by name.
2. In chat-panel.tsx, replace the 7 flat connection props (~L66-72) with `connection: ConnectionSwitcherProps`
   (import the type). They are ALREADY passed straight through unchanged to <ConnectionSwitcher> at
   ~L397-405 — this just makes that structural. Call site becomes <ConnectionSwitcher {...connection} />.
3. Replace pinnedVersion / pinnedVersionLabel / currentVersion / currentVersionLabel (~L49-55) with:
     interface VersionRef { version: number; label: string | null }
     pinnedVersion: VersionRef | null; currentVersion: VersionRef | null;
   Update the two versionText() call sites (~L388, ~L457) and the two `!= null` guards (~L382, ~L446) to
   read .version / .label off the object.
4. In chat-room.tsx (~L233-277): pass pinnedVersion / currentVersion directly — getVersionInfo() ALREADY
   returns { version, label } objects (~L105-108) and the call site currently flattens them (~L237-240).
   This REMOVES code there. Group the 7 connection props into connection={{ ... }} (~L261-275).

(b) LORE FETCH ERROR STATE (rule 7 — never swallow a load error into an empty product state).
Today ~L187-204 is a raw useEffect + fetch with `if (!res.ok) return` and `catch {}`, so a failed load
becomes lore=null -> loreCount=0 (~L205) — visually IDENTICAL to "this character has no lore."
Replace with useApiQuery + the AuthoredLoreViewSchema added in the memory-drawer zod fix:
    const { data: lore, error: loreErrorObj, mutate: retryLore } = useApiQuery(
      `/api/chat-sessions/${encodeURIComponent(chatId)}/lore`, AuthoredLoreViewSchema);
    const loreError = !!loreErrorObj;
    const loreCount = lore?.entryCount ?? 0;
This also drops the manual `cancelled` flag — SWR's key-based dedup handles the chat-switch race.
Then:
- Header Memory/Brain button (~L427-432): add a THIRD visual state — an amber dot (bg-amber-500, matching
  the existing autoExtractionPaused amber in memory-drawer.tsx) when loreError, distinct from the muted dot
  (loreCount > 0) and no dot (genuinely empty). Update aria-label/title to "Memory — couldn't load lore".
- Pass loreError + retryLore to <MemoryDrawer> as new props. In memory-drawer.tsx's AuthoredLoreSection,
  render a role="alert" banner ("Couldn't load authored lore." + a Retry button) when loreError — mirror
  the established "Couldn't load…/Retry" pattern from CharModelPicker (the fragility item #26 work), do
  not invent new copy or a new color.

Verify: npx tsc --noEmit, npm run lint, npm run test:connection-picker, npm run test:validators. Browser
pass: (happy) open a chat with authored lore, confirm rendering is unchanged; (ERROR PATH — required) force
the /lore route to fail and confirm the Memory button shows the amber "couldn't load" state and the drawer
shows a Retry banner, NOT a silent "0 lore". Also confirm the version chip and connection switcher render
identically after the prop regrouping (a visual no-op is expected).
```

---

### 11.13 — `char-models-view.tsx` ModelCard + three unions (P2 · **`/feature`**)

> `/feature` because it carries a deliberate behavior change (closing a latent double-panel bug) on an
> admin surface — it needs a real click-through, not just a typecheck.

```
/feature

Refactor src/app/(app)/admin/char-models/char-models-view.tsx (461 loc).

1. Replace the 6 useState flags (~L34-38) with THREE discriminated unions. DO NOT merge them into one —
   I verified they are three independent scopes:
   - modelPanel: { modelId: string; mode: "edit" | "confirmDelete" } | null   (replaces editingId +
     confirmDeleteId)
   - backendPanel: { modelId: string; index: number } | null   (replaces editingBackend's
     "${modelId}:${index}" string). KEEP THIS SEPARATE from modelPanel — a model's field-edit form and one
     of its backend-edit forms can legitimately be open at the same time (different fields, different save
     actions). Folding it in would be wrong.
   - credPanel: { name: string; mode: "edit" | "confirmDelete" } | { mode: "add" } | null   (replaces
     editingCred + confirmDeleteCred; the "" sentinel for add becomes { mode: "add" }).

   THIS IS A DELIBERATE BEHAVIOR CHANGE, and it fixes a latent bug: today editingId and confirmDeleteId
   are independent flags that nothing resets, so clicking "Edit" then "Delete" on the SAME model row leaves
   BOTH the edit form and the delete-confirm buttons rendered at once. Same bug in the credential scope.
   A single-slot union makes opening one close the other. Call this out in the PR description and click it
   through in the browser.

2. Extract the ~220-line inline .map() body (~L231-453) into a ModelCard component in a new file
   src/app/(app)/admin/char-models/char-models-card.tsx. Props: model (reuse
   `type Model = AdminCatalogView["catalog"][number]` from char-models-editor.tsx), index, isFirst, isLast,
   isDefault (parent computes view.defaultModelId === model.id), health (parent does the healthByModel.get
   lookup and passes just this model's entry), credByName, credentials, panel (pre-filtered to this model:
   modelPanel?.modelId === model.id ? modelPanel : null), backendPanel (same pre-filter), the existing
   `edit` AsyncAction instance, and onOpenPanel / onOpenBackend callbacks. ModelCard renders the header
   badges, the button row, the backends <ol>, and delegates to the ALREADY-EXTRACTED ModelFieldsForm /
   BackendsEditor / BackendForm from char-models-editor.tsx unchanged.

3. Replace the raw <select> at ~L211-225 (extraction-model picker) with the shared Select from
   @/components/ui/select — same value/onChange/children contract; keep className="h-8 text-sm w-auto" for
   the compact sizing.

Leave submitEdit / the `edit` useAsyncAction wrapper, the credentials section's CredentialForm usage, and
AddModelForm untouched.

Verify: npx tsc --noEmit, npm run lint, npm run test:settings-admin, npm run test:catalog:replica. Browser
pass on /admin/char-models: open a model's Edit form then click Delete on the SAME model — confirm the edit
form now closes (the fix); separately, open a backend-row edit while the model's field form stays open —
confirm those two DO still coexist (proving backendPanel wasn't wrongly folded in); run the credentials
add/edit/remove flow. ERROR PATH: trigger a validation failure (e.g. a non-numeric price) and confirm the
inline "✗ {error}" banner (~L117) still renders — the union refactor must not touch the error-surfacing path.
```

---

### 11.14 — `admin-users-table.tsx` shared cells (P2 · DIRECT)

```
In src/app/(app)/admin/admin-users-table.tsx (521 loc), the mobile card list (~L266-343) and the desktop
table (~L345-476) each independently derive the token total (u.tokensSent + u.tokensReceived, at ~L269 AND
~L417), the banned/active badge (~L314-318 AND ~L428-440), and the online-presence dot (~L277-284 AND
~L376-384) — four separate inline implementations of the same two rules.

KEEP the two DOM trees separate — that split is intentional (see the comment at ~L264: a table forces
horizontal scroll on phones). The fix is to single-source the derived values and small presentational
pieces, NOT to merge the trees.

Create src/app/(app)/admin/admin-user-cells.tsx with:
- tokensTotal(u): number — the sum, single-sourced.
- TokensCell({ sent, received, withArrows? }) — renders "1.2k/900" by default (mobile) or, with
  withArrows, "↑1.2k ↓900" plus the exact-count title tooltip (desktop). Handles the total === 0 -> "—"
  case both trees already have.
- OnlineDot({ online }) — the pulsing/transparent dot; identical in both trees today, unify outright.
- BannedStatus({ banned }) — the destructive/emerald dot + label. Use it in BOTH the desktop status column
  and the mobile card's status row. (Mobile currently lacks the colored dot; this gives it one — a small,
  intentional consistency win, not a functional change.)

Use them at all 6 call sites. Leave fmtDate / fmtRelative / fmtTokens / describeAgent (~L80-119) alone —
they're already correctly shared and are not part of the duplication.

Also replace the raw <select> at ~L481-491 (per-page-size picker) with the shared Select from
@/components/ui/select (same value/onChange/children API).

Verify: npx tsc --noEmit, npm run lint, npm run test:route-guard. Browser pass on /admin at phone width and
desktop width: confirm token counts and banned/online badges MATCH between the two views for the same user;
confirm the zero-results empty state ("No users match.") still renders in both trees.
```

---

### 11.15 — Move `CharacterHistory` to its own file (P2 · DIRECT)

```
In src/app/(app)/characters/character-form.tsx (857 loc), the CharacterHistory component (~L650-856) plus
its co-located HistoryEntry interface (~L633-641) is a fully self-contained feature — its own fetch, its own
CRUD (make-current / chat-from / rename), its own local state — sharing the file only because it is rendered
once from EditCharacterForm via belowForm={<CharacterHistory lineageId={lineageId} reloadSignal={savedAt} />}
(~L589). I verified it references NOTHING from CharacterFormShell, CharacterCardInput, or any other local
helper. Pure lift-and-shift.

1. Create src/app/(app)/characters/character-history.tsx starting with "use client"; and these imports (all
   already used identically in character-form.tsx): useRouter from "next/navigation"; useEffect, useState
   from "react"; Pencil from "lucide-react"; apiGet, apiSend from "@/lib/api-client"; useAsyncAction from
   "@/lib/hooks/use-async-action"; Button from "@/components/ui/button"; Input from "@/components/ui/input".
2. Cut lines 633-857 of character-form.tsx (the HistoryEntry interface through the closing brace of
   CharacterHistory) into the new file verbatim. No logic changes.
3. In character-form.tsx add `import { CharacterHistory } from "./character-history";` and leave the
   belowForm call site (~L589) exactly as-is — it already passes only the two props.
4. Check whether the Pencil import (~L6 of character-form.tsx) is now unused there — it was referenced only
   inside the moved block (the rename icon, ~L808). Remove it if so; tsc will confirm.

Verify: npx tsc --noEmit (catches any missed/unused import), npm run lint, npm run test:character-edit,
npm run test:character-store. Browser pass on /characters/[id]/edit: expand "History & versions", confirm
entries load, rename a version, click "Use" on a non-current version, click "Chat →". ERROR PATH: force one
of the history API calls to fail and confirm the red error line (~L851,
`load.error ?? makeCurrent.error ?? chatFrom.error ?? rename.error`) still renders after the move.
```

---

### 11.16 — Decompose `compose()` (✅ SHIPPED 2026-07-15)

> **Shipped.** The decomposition (five exported stages threaded via a progressive state object) landed with
> the `src/lib` domain-folder refactor, and the follow-on commit `db53f64b2` closed the accounting loop
> (re-measure the assembled prompt + shed to fit; structural `MustSendBlock`/`computeOverflow` overflow). A
> re-audit of the shipped code closed a sixth clamp/overflow instance — the pre-flight probe's `overflow` was
> not invariant to the recalled-memory reserve, so a surviving *droppable* (example dialogue / non-depth
> lorebook) could make the memory-less probe spuriously 400 a sendable turn; fixed by measuring `overflow`
> over the non-droppable core only (`isDroppableSystemPart`), regression-pinned in
> `prompt-composer-degradation-tests.ts` §13 and the route ordering guard in `context-budget-tests.ts`. The
> original prompt is kept below for the record.

> **Amended 2026-07-14.** Two things the original prompt did not say. (a) It is a *pure move*, so on its
> own it buys readability and **no reliability** — the reliability comes from the follow-on commit
> described at the bottom, which the split is what makes cheap. (b) `scripts/context-budget-tests.ts`
> **greps the composer's source text**, so a move that relocates code will break guards that have nothing
> to do with behaviour. An agent that isn't warned will either "fix" them by weakening them or be blocked
> by a stop condition that was never aimed at them.

```
ONLY START THIS AFTER §11.3 (depth-injection clamp) and §11.21 (newest-turn clamp) have landed and
npm run test:composer-degradation is green. Do not combine a behavior fix with this — bundling one into a
move diff hides it from review.

Decompose src/lib/prompt-composer.ts's compose() into the five sections the file ALREADY marks with
`// === 1..5 ===` comments (at ~L206, 234, 452, 547, 677):
  1. selectLoreEntries    2. buildSystemParts    3. computeFixedTokens (incl. depth injections)
  4. selectHistoryWindow  5. assembleMessages
Extract each as a named function, threading a small explicit state object between them rather than relying
on shared closure scope. Today renderSystem() / dropPart() / fixedNonSystem() MUTATE systemContent,
fixedTokens and memoryCandidates in place, so correctness depends on statement order (clamp before
fixedTokens is finalised; degrade before overflow is computed). The state object is what turns an ordering
mistake into a compile error instead of a silently wrong prompt — that is the point of the exercise, not
the line count.

KEEP IT ONE FILE. Do not create a prompt-composer/ directory module. Export the five stages so they can be
unit-tested directly, but keep them in prompt-composer.ts — see the source-guard trap below, which a
directory module multiplies by five.

⚠ THE SOURCE-GUARD TRAP. scripts/context-budget-tests.ts readFileSync()s prompt-composer.ts and asserts on
its SOURCE TEXT, in three places:
  :136-138  — routes history through `toWireRole(m.role)`; has no ad-hoc `=== "character" ? "assistant"`
  :186-189  — does not re-inline the preamble/continuity literals; imports `from "./prompts/composer"`
  :243-246  — references SAFETY_MARGIN_EXACT / SAFETY_MARGIN_HEURISTIC; no re-hardcoded `? 64 : 256`
If a guarded line moves to another file, that guard silently stops guarding anything (it greps a file the
code has left). Re-point each one at the file that NOW owns the line, and keep it exactly as strict. That
is a MANDATORY test edit and it is NOT the forbidden kind. The forbidden kind is weakening a BEHAVIOURAL
assertion to make a refactor pass. Precedent: the entity-extraction directory split (§11.7) hit this
exact problem — see the comment at scripts/context-budget-tests.ts:257.

This is a ZERO-BEHAVIOR-CHANGE mechanical refactor. Verify against the golden suites — npm run
test:composer-degradation must produce ZERO output diff (every §11.3 and §11.21 assertion still passing,
UNCHANGED) — plus npm run test:context-budget, npm run test:realchat, npx tsc --noEmit, npm run lint.
If any behavioural test output changes, you have changed behavior; stop and investigate rather than
updating the test.
```

**Then, as a SEPARATE commit with its own tests** (this half is a behaviour change, so it must not ride
inside the move diff — but it is only cheap once the stages exist, which is the real argument for doing
§11.16 at all):

```
1. MAKE `overflow`'s INVARIANCE STRUCTURAL. src/app/api/chat/route.ts:175's pre-flight probe is correct
   ONLY because `overflow` is computed after the droppable tiers are dropped, so it cannot depend on the
   summary or the recalled memories — which that probe does not pass. Today that contract is a comment
   plus one test (degradation suite §7). Give the fixed-token/overflow stage a parameter list that CANNOT
   SEE the droppables, and the contract becomes a type-level fact instead of a convention.

2. CLOSE THE ACCOUNTING LOOP — the single biggest reliability win available in this file. Three different
   token formulas are in flight: fixedNonSystem() charges +8/memory and a +16 base, the history loop
   charges +4/message, and the final estimatedTokens re-charges +4 across everything assembled. Assembly
   happens AFTER every budget decision, so NOTHING ever checks the assembled prompt against inputBudget —
   the budget is predictive, never verified. Make assembleMessages RE-MEASURE the assembled result and shed
   history until it fits (only then setting overflow). That makes every FUTURE injection site bounded by
   construction, instead of each one needing its own bespoke clamp discovered after it ships — which is the
   bug class this document has now hit twice (§11.3 depth injections, §11.21 the newest turn).
```

---

### 11.17 — Split `char-catalog.ts` (**DO NOT DO THIS** — gated)

> **The recommendation is to NOT do this.** §5.5 explains why: the internal dependency graph is already
> clean and one-directional, there is no coupling pain to fix, there are 27 importers, and it is the price
> and backend-routing source of truth the wallet bills against. It is speculative hygiene on the highest
> money-risk file in the codebase, with no forcing function.
>
> Use this prompt **only** if a concrete trigger appears (someone actually can't navigate the file, or a
> merge-conflict pattern emerges). If you do, it must be the **barrel-preserving** version below — never a
> rename-and-update-27-importers version.

```
Split src/lib/billing/char-catalog.ts internally, PRESERVING THE BARREL:
- src/lib/billing/catalog-schema.ts — types + validateConfig + TOKENIZER_IDS (~L1-303)
- src/lib/billing/catalog-store.ts  — loader/cache/probeDbVersion/readDbConfig/file-source/
  fromStoredDoc/toStoredDoc/seeding + the read accessors (~L509-570) + getPublicCatalog (~L305-747)
- src/lib/billing/catalog-admin.ts  — getAdminCatalogView + view types (~L571-693) + mutateCatalog +
  all 14 adminXxx functions (~L749-1127)
Then make char-catalog.ts a THIN RE-EXPORT BARREL so that NOT ONE of the 27 importing files changes its
import path. Verify with `grep -rl "char-catalog" src scripts` before and after — the same files must
resolve.

Do NOT move catalogTokenizerId out in this pass: tokenizer.ts is currently a leaf module, and moving it
there would require tokenizer.ts to import the CharModel type back from the catalog — a type-only cycle.
Do NOT move findUnreservedReasoningModels either; keep the pass purely internal.

Verify: npx tsc --noEmit, npm run lint, npm run test:billing (chains 10 suites), npm run test:billing:catalog,
npm run test:billing:routing, npm run test:catalog:replica, npm run test:settings-admin, npm run
test:route-guard, plus a browser pass through /admin/char-models (view, edit a model's price, toggle enabled,
add/remove a backend). If any suite requires touching validateConfig's error messages or throw shape, STOP
and flag it — those are asserted on by name in billing-catalog-tests.ts.
```

---

### 11.18 — Validate catalog `contextWindow` against the backend's REAL limit (P1 · DIRECT)

> **This item was written by §11.3's end-to-end verification, not by the original audit.** It is the one
> gap the fix cannot close by itself, and it was demonstrated live, against a real provider — see the
> evidence below. §11.3 makes the composer honour the window the catalog *declares*. Nothing checks that
> the declared window is one the backend can actually accept.

**The evidence (observed 2026-07-14, real OpenRouter turns, ~$0.001).** Same over-stuffed payload, same
real model — `gryphe/mythomax-l2-13b`, whose context limit really is 4096 — with the catalog declaring
that window truthfully:

| | pre-§11.3 | post-§11.3 |
|---|---|---|
| composed prompt | **9155 tokens** (2.2× the model's limit) | **2067** (`depthTrimmed=7088`) |
| result | **HTTP 502**, upstream `Failed after 3 attempts` | **HTTP 200**, real reply |
| what the user saw | *"The AI provider is having trouble right now."* | the character's reply |
| wallet | **$0.012058 held** on a doomed turn, then released | settled $0.001515 |

So the fix works — **but it works by trusting `charModel.contextWindow`.** `resolveContextWindow()`
(`context-budget.ts:46`) prefers `detected` (= the catalog's declared window) over everything else, and
nothing validates it: `char-catalog.ts:256` only enforces `> 0`, and the admin validator
(`validators.ts:58`) is a bare `z.number().optional()`. **Set a catalog `contextWindow` HIGHER than the
backend's true limit and every symptom in the "pre-§11.3" column comes straight back** — an over-window
prompt, a provider 502, and the app blaming the provider for its own mistake. That is a one-typo
regression of a P0, and it is invisible until a user hits it.

```
Add a deploy-time check that no Char-catalog model declares a `contextWindow` larger than its backends
can actually accept, and make the admin editor warn about it.

WHY (verified live, not theorised): src/lib/context-budget.ts:46 resolveContextWindow() trusts the
catalog's declared contextWindow above all other sources, so the entire §11.3 budget/clamp/overflow
chain is only as correct as that number. Nothing validates it today:
  - src/lib/billing/char-catalog.ts:256 accepts any contextWindow > 0
  - src/lib/validators.ts:58 is `contextWindow: z.number().optional()`
A declared window ABOVE the backend's real limit reproduces the exact pre-§11.3 failure: we compose to
the declared size, the provider rejects the prompt, and the user is shown "The AI provider is having
trouble right now" (upstream-error.ts `provider_down`) for what is really our own misconfiguration.
This was reproduced end-to-end on gryphe/mythomax-l2-13b (real limit 4096): a 9155-token prompt →
HTTP 502 + a $0.012 wallet hold on a turn that could never have succeeded.

1. EXTEND scripts/check-catalog.mjs (do NOT write a new script — it already fetches
   https://openrouter.ai/api/v1/models and already has the ERROR/WARN + exit-1 semantics you need, and
   it is already wired as `npm run check:catalog`). The models payload carries `context_length` per
   model, alongside the `supported_parameters` the script reads today.
   For every catalog entry with a declared `contextWindow`, and for EVERY backend it lists (not just the
   primary — failover means any of them can serve the turn):
     - declared > backend.context_length          → ERROR (exit 1). This is the money/UX bug.
     - backend not found in the OpenRouter payload → WARN (unknown/private backend; do not fail the build)
     - declared absent                             → WARN (we fall back to maxContextTokens; say so)
   The effective ceiling for a multi-backend model is the MINIMUM context_length across its backends —
   a turn that fails over to the smallest one must still fit. Print the offending model, the declared
   window, each backend and its real limit.
   Follow the file's existing conventions exactly: the same fetch/caching shape, the same ERROR/WARN
   vocabulary, the same "authoritative for openrouter-provider backends" caveat it already documents for
   the reasoning check.

2. WARN IN THE ADMIN EDITOR (/admin/char-models). When an admin sets a contextWindow for a model whose
   backend limit is known, show a non-blocking warning next to the field — same treatment the reasoning/
   multiplier mismatch gets. Do NOT hard-block the save: a private or self-hosted backend legitimately
   has no OpenRouter entry, and the operator may know better than we do. This is an advisory, and the
   deploy-time ERROR in step 1 is the enforcement.

3. DOCUMENT the invariant where it will be read: the contextWindow field in docs/architecture (catalog /
   deployment §8) and a one-line comment at char-catalog.ts:256 stating that the value is TRUSTED by
   resolveContextWindow() and cross-checked by check:catalog — so the next person to relax it knows what
   it is load-bearing for.

DO NOT try to auto-clamp the declared window to the detected one at runtime. That would silently
override an operator's deliberate choice for a private backend, and it hides the misconfiguration
instead of surfacing it. Fail loud at deploy; warn in the UI; leave runtime alone.

VERIFY: npm run check:catalog against the current catalog (must pass — the four live models are all
correctly declared), then deliberately set one model's contextWindow above its backend's limit and
confirm it EXITS 1 with a message naming the model, the declared window, and the real limit. Restore it.
Also: npm run test:billing:catalog, npx tsc --noEmit, npm run lint, and a browser pass on
/admin/char-models that includes the warning state (the error path, not just the happy one).
```

---

### 11.19 — Tell the user their content was truncated (**P1** · **`/feature`**)

> **RE-RATED P2 → P1 on 2026-07-14, by the work that shipped that day.** This item was filed when
> `depthTrimmed` was the only silent trim. §11.21 and §11.22 added **two more** — `historyTrimmed` (the
> user's own message) and `fixedTrimmed` (the character card) — and they fire *often*: on the same
> 3,000-config fuzz, **580 of 3,000 turns now clamp** where they previously threw a hard 400. That trade
> (a working, degraded turn instead of a dead one) is only correct **if the degradation is visible**, and
> today it exists nowhere but a server log line. We converted loud failures into quiet ones and have not
> yet paid the other half of the bill. A user on a small-context model currently watches the character
> answer half their question, or ignore a description they wrote, with no way to know why — which is
> precisely what CLAUDE.md fragility rule 7 exists to prevent. **Surface all three counters, not just the
> two named below.**

> §11.3 chose **truncate over drop**, and that is the right call — but today the truncation is *silent*.
> `budget.depthTrimmed` is already computed and already returned; nothing renders it. A user whose 3500-token
> character's-note was cut to ~1000 tokens has no way to know why the character stopped following it. Silent
> degradation reading as "it just doesn't work" is precisely the failure mode CLAUDE.md hygiene rule 7 is
> about.
>
> `/feature` because it adds a user-visible state to the chat surface.

```
Surface the depth-injection truncation that §11.3 introduced. Today it is invisible to the user.

BACKGROUND: compose() clamps each depth injection (persona@depth, settings.authorsNote@depth, lorebook
AT_DEPTH_* entries, the card's characterNote) to a per-source ceiling and reports the total tokens cut as
`budget.depthTrimmed` (src/lib/prompt-composer.ts, ComposeResult.budget). The chat route already has this
value on every turn. No surface consumes it, so a user whose author's note is being silently cut in half
just sees a character that ignores their instructions.

1. Decide the smallest honest surface — do NOT build a new panel. A quiet, dismissible chip/notice in the
   chat composer area ("Your author's note and character's note were shortened to fit this model's context
   window") shown only when depthTrimmed > 0, with the model's name and a link to Connection settings, is
   enough. Copy must name WHICH sources were trimmed if that is cheap to thread through; a generic message
   is acceptable if it is not.
2. It must be per-turn state, not sticky: switching to a larger model makes the condition disappear, and the
   notice must disappear with it (the budget is recomputed every turn — see the in-chat model switcher).
3. Do not fire it for the ordinary case. On a normal setup depthTrimmed is 0 (verified: a sane persona +
   note on a 32k window trims nothing). A notice that cries wolf on every turn is worse than no notice.

WHERE THE DATA IS: the chat route composes and already returns/streams budget metadata; check how the
existing degradation signals (budget.degraded, droppedForBudget) reach the client — if they do not, the
smallest change is to thread depthTrimmed through the SAME channel rather than inventing a second one.
Reuse; do not add a parallel path.

AMENDED 2026-07-14 — THERE ARE NOW **THREE** SILENT TRIMS, NOT ONE. Surface all of them, through the SAME
channel and the same per-turn rule. They differ only in copy, and in how badly they need saying:

  budget.historyTrimmed  — the user's OWN message was truncated (§11.21). The LOUDEST of the three: they
                           will watch the character answer half their question. The stored message is
                           whole; only the prompt copy was cut. Copy: "Your message was too long for this
                           model's context window and was shortened — the full text is saved in the chat."
  budget.fixedTrimmed    — the CHARACTER CARD was shrunk to fit (§11.22), i.e. the description/personality/
                           scenario/persona the roleplay is built on. Also announced as "card-shrunk" in
                           budget.degraded. Copy should name the model and point at a larger-window one:
                           this is the signal that the user has outgrown their model, not that they did
                           anything wrong.
  budget.depthTrimmed    — the at-depth notes (the original item, below).

DO NOT build three separate notices. One dismissible chip that names what was shortened, driven by whichever
counters are non-zero this turn. And do not fire it for the ordinary case: on a sane setup all three are 0.

VERIFY: npx tsc --noEmit, npm run lint, npm run test:composer-degradation (must still pass unchanged —
this item changes no composer behaviour). Browser pass: an oversized author's note on a small-window model
shows the notice; the same chat on a large-window model does not. Include the error path, not just success.
```

---

### 11.20 — Cap the four depth sources at the edit boundary (P2 · DIRECT)

> §11.3's clamp is the safety net at *compose* time. This is the feedback at *edit* time. Today all four
> sources are unbounded — which is what made the overflow reachable in the first place — so a user can still
> paste a 50,000-character note, save it successfully, and only discover it was 94% discarded when the
> character ignores it. (Observed: a 49,861-char note went out as 2,938 chars.)

```
Add length caps to the four at-depth prompt sources. §11.3 clamps them at compose time; nothing stops a
user from authoring them oversized in the first place, and they get no feedback when they do.

THE FOUR UNCAPPED SOURCES (all confirmed missing a `.max()`):
  - persona.description        — src/lib/persona-types.ts (PersonaInputSchema)
  - settings.authorsNote        — src/lib/settings-schema.ts
  - lorebook entry.content      — src/lib/lorebook-types.ts (LorebookEntryInputSchema)
  - the card's depthPrompt.prompt — the native character create/edit route has NO zod body schema at all
    (src/app/api/characters/create/route.ts parses `payload` with JSON.parse into
    Partial<CharacterCardInput>); this is also a CLAUDE.md rule-6 (zod at every external boundary) gap,
    not only a length one.

1. Pick ONE shared constant for the ceiling and derive the schemas from it — do not sprinkle four magic
   numbers (CLAUDE.md hygiene rule 3). Size it generously: this is a guard-rail against pathological input,
   NOT a product limit, and it must sit comfortably above what the largest catalog window can absorb, so a
   legitimate power user on a 131k model is never blocked by it. Put it next to the existing token
   constants and pin it with a drift-guard test.
2. Give the character create/edit route a real zod body schema (rule 6). That is the actual boundary bug
   here; the length cap is one field on it.
3. The UI must SHOW the cap, not just enforce it: a character counter on the author's note / character's
   note / persona description fields, and a clear validation message on save — not a silent 400.

DO NOT make the cap so tight that it substitutes for §11.3's clamp. The clamp stays: a note that fits the
cap can still exceed a small model's window, and truncate-not-drop remains the behaviour there. These two
mechanisms answer different questions ("is this input insane?" vs "does this input fit THIS model?").

VERIFY: npm run test:validators, npm run test:character-store, npm run test:character-edit,
npm run test:route-guard (the create route gains a schema), npx tsc --noEmit, npm run lint. Add a test for
the OVER-cap path on each of the four sources (the failure path, not just the happy one). Browser pass on
the character editor and the persona editor, including the over-cap validation message.
```

---

### 11.21 — The newest history turn escapes both the clamp and the overflow gate (P0 · DIRECT)

> **Reproduced 2026-07-14, at the `compose()` level, on the shipped code.** §11.3 bounded the depth
> injections and taught the route to reject a turn that cannot fit. It left a second unbounded,
> non-droppable source: **the newest history turn.** The composer force-includes it whatever it costs, and
> `overflow` is computed before history selection — so it cannot see it. Same failure shape as the P0
> (over-window prompt → wallet reserve on a doomed turn → provider 400/502 → the user is told *"The AI
> provider is having trouble right now"* for our own input handling), reached through a different door, and
> reached by **a user pasting a long message** rather than by an exotic depth configuration.

**The reproduction.** Six ordinary turns plus one pasted ~8,000-token message, against the same
4,096-token window §11.3 was reproduced on:

```
contextWindow  : 4096      estimatedTokens : 12351   (3.0× the window)
inputBudget    : 3328      overflow        : false   ← the pre-flight gate PASSES it
degraded       : []        depthTrimmed    : 0
includedHistory: 1         droppedForBudget: 5
```

**The two lines.** `src/lib/prompt-composer.ts:670` — `if (includedRev.length > 0 && spent + cost >
historyBudget) break;` — the guard short-circuits on iteration 1, so the newest turn is admitted
**regardless of cost**, and nothing clamps it. `:658` — `overflow = inputBudget !== Infinity && fixedTokens
> inputBudget` — `fixedTokens` is the *fixed* block, computed **before** the history loop runs. So the turn
that overflows the budget is structurally invisible to the flag that exists to catch an overflow.

**Nothing caps it upstream.** `src/lib/prepare-chat-turn.ts:63` is `message: z.string().optional()` — no
`.max()`. The only ceiling is the platform body limit (`middlewareClientMaxBodySize`). Note the *import*
path does this correctly (`src/lib/chat-import/limits.ts` caps a message body at 100k chars); the live chat
path simply never got the same treatment.

**Honesty about the evidence.** The over-window prompt is reproduced and deterministic (pure `compose()`,
no server). The wallet-hold and 502 *consequences* are inferred from §11.18's live evidence of the
identical shape (a 9,155-token prompt → HTTP 502 + a $0.012 hold), not re-observed end-to-end here.

```
Bound the newest history turn in src/lib/prompt-composer.ts. It is the second unbounded non-droppable
source, and it escapes BOTH mechanisms §11.3 added.

STEP 0 — REPRODUCE IT FIRST (as §11.3 did; do not skip). Compose six short turns plus one ~8000-token
newest user turn against a 4096-token budget (computeContextBudget: contextWindow 4096, maxOutput 4096,
targetReply 512, multiplier 1, exactTokenizer false). You must observe estimatedTokens ≫ inputBudget with
budget.overflow === false. If you cannot, STOP and report that — that is a successful outcome.

THE FIX, in the shape §11.3 already established (clamp, don't drop — the newest turn is what the user is
replying to, so it can never be dropped, only bounded):
1. Clamp the force-included newest turn to what the history budget can actually hold, reusing the existing
   clampToTokens() (prompt-composer.ts:779 — same binary-search truncator, same " […]" marker).
2. Report it: add `historyTrimmed` to ComposeResult.budget, next to `depthTrimmed`. A trim is NEVER silent
   (CLAUDE.md fragility rule 7 — "couldn't fit" must not read as "the user said nothing").
3. Only if even the CLAMPED newest turn cannot fit does `overflow` go true. Preserve §11.3's contract:
   `overflow` must stay INVARIANT to the summary and the recalled memories — scripts/
   prompt-composer-degradation-tests.ts section 7 explains why (src/app/api/chat/route.ts:175's pre-flight
   probe passes neither, and a false positive there is a wrongly-400'd turn). Do not move the flag's
   computation to a point where it can see them.
4. Cap `message` at the request edge too: src/lib/prepare-chat-turn.ts:63 (ChatRequestSchema). Size it
   generously and take it from ONE shared constant (CLAUDE.md hygiene rule 3) — do NOT type a third copy
   of the literal: the same ceiling already exists TWICE as hand-kept twins, card-sanitizer.ts's
   MAX_LONG_TEXT and chat-import/limits.ts's MAX_CONTENT_CHARS ("matching the card sanitizer's
   MAX_LONG_TEXT" — a comment is not a guard). Promote it to a leaf module and derive all three.
   This is §11.20's sibling and the same rule applies: the edge cap answers "is this input insane?", the
   clamp answers "does it fit THIS model?". Neither substitutes for the other, and an agent that deletes
   the clamp because it added a cap has failed the item.

TESTS — extend scripts/prompt-composer-degradation-tests.ts (a new section 8; do not weaken sections 1-7):
  - The STEP 0 reproduction, pinned: the same inputs now fit, the newest turn SURVIVES (clamped, carrying
    the "[…]" marker), and historyTrimmed > 0.
  - Tighten the shared invariant: assertFits() currently asserts `estimatedTokens <= budget.limit`, and
    `limit` is the full contextWindow (prompt-composer.ts:762) — which leaves the whole reply reserve as
    slack. Assert against `inputBudget` as well. That is the number the provider actually holds us to.
  - The turn is clamped, not dropped: includedHistory >= 1 and the newest content is still on the wire.
  - No budget → no clamp (the unbudgeted caller keeps sending everything).

Also add a REAL-HTTP suite (playbook §3 — the edge cap is a route boundary, and a boundary is proven by
driving it, not by reading the schema). Zero money: an isolated `next dev` + CHAR_FAKE_INFERENCE, BYOK
with a dummy key, an undetectable model name + contextWindowOverride to get a 4k window. Assert: the
over-cap message 400s AND is not persisted; the under-cap paste is clamped (dry-run budget shows
historyTrimmed > 0, est ≤ window, overflow false); the same paste sent FOR REAL returns 200 with a reply
(truncated, not refused); the message is STORED whole; and the trim shows up in the [chat:budget] trace.

VERIFY: npm run test:composer-degradation, npm run test:context-budget, npm run test:card-sanitizer,
npm run test:chat-import, npm run test:validators, npm test, npm run test:route-guard, npx tsc --noEmit,
npm run lint.
```

**SHIPPED 2026-07-14.** `MAX_MESSAGE_CHARS` (`src/lib/text-limits.ts`) is the one ceiling — `card-sanitizer`
and `chat-import/limits` now derive from it instead of keeping twin literals, and `ChatRequestSchema.message`
finally has a `.max()`. `compose()` clamps the newest turn to the history budget and reports
`budget.historyTrimmed`; `MESSAGE_FRAMING_TOKENS` replaces the bare `+ 4` the history loop and the final
estimate each carried separately. `scripts/prompt-composer-degradation-tests.ts` gains sections 8–9 (99
assertions, and `assertFits` now asserts against **C − R** rather than the whole window — the old slack is
where the 12,351-token prompt hid), plus `npm run test:message-cap:e2e` (14 assertions over real HTTP:
observed `historyTrimmed: 8748`, est 3,593 of a 4,096 window, HTTP 200 with a reply, message stored whole).

---

### 11.22 — The other three unbounded non-droppable sources (P0/P1 · SHIPPED 2026-07-14)

> **Found by attacking §11.21's own fix, and all three MEASURED before being touched.** §11.3 clamped the
> depth injections. §11.21 clamped the newest history turn. The pattern was now obvious enough to go
> looking for the rest of the family — *what else does this codebase force-feed a model after deciding it
> is too big?* — and there were three more. This is the item that closes the class rather than another
> instance of it.

**The three, with the numbers that were observed:**

| # | Where | The measurement | What the user saw |
|---|---|---|---|
| **a** | **The card body** — `description` / `personality` / `scenario` / persona / notes / opener / post-history. Degradation can only shed the *expendable* tiers; these survive it, and nothing clamped them. | A **2,000-token description on a 4k model** → `overflow: true`. 1,000 fitted; 2,000 did not. The cliff is that sharp. | **Every turn 400s, forever.** The character is permanently unusable on that model — and the copy said *"This conversation is too long"* on a brand-new **empty** chat. |
| **b** | **The memory extractor.** `planChunkRanges` must emit a chunk for a message that busts the slice budget alone (an empty chunk would stall the pointer) — and that chunk went out unclamped. | A 60k-char paste on a 4k model → a **15,004-token call against a 2,328-token slice budget**. | Extraction hard-errors; three of those trip the per-chat circuit breaker and **memory silently pauses**. |
| **c** | **The summariser.** Its OUTPUT was budgeted (`summaryBudgetTokens`); its INPUT never was — the transcript was rendered whole. Invisible turn-to-turn, because the pointer advances… until it **RESETS to 0**, which `chats.ts` `invalidateDerivedFrom` does whenever a message inside the summarised range is edited or truncated. | A **300-message chat on an 8k model → a 19,661-token call against a 7,424-token budget.** | The call fails, the failure is swallowed (best-effort), and **the identical doomed slice is retried every single turn.** The chat's summary is dead permanently. |

**What shipped.** One shared module, `src/lib/token-clamp.ts`, because writing this fix a fourth time in a
fourth file is how the bug class stays alive:

- `clampToTokens` moved here out of `prompt-composer.ts` — and **it was overshooting its own cap**: it
  clamped the body to `cap` and *then* appended the `[…]` marker, so `cap: 100` returned 101 tokens. Every
  caller treats it as "at most cap" while sizing against a hard provider limit. Now it budgets for the
  marker and verifies the result (a real tokenizer can merge tokens across the join).
- `clampMessagesToBudget` — bound each message, **preserving message COUNT** (a dropped turn is a lost turn,
  and the callers' pointer arithmetic is indexed on it). Used by the extractor (b).
- `takeSliceWithinBudget` — the longest prefix that fits, with a **guaranteed-progress** contract: the
  pointer always advances, even for a message wider than the whole budget (which gets clamped). Used by the
  summariser (c), which now **drains a backlog across turns** — one call per turn, same billing shape —
  instead of stalling on a call that can never succeed. Its debit `refId` moved from `keepFrom` to the point
  actually folded, or the second and later drain turns would have looked like duplicate debits and gone
  **unbilled**.
- `compose()` gains **shrink-to-fit** for (a): when the fixed block still won't fit after degradation, the
  card's prose is shrunk **proportionally** (biggest hog gives up the most), reported as `budget.fixedTrimmed`
  and announced in `degraded[]` as `card-shrunk`. `isShrinkable()` is an explicit **allowlist**, and what it
  leaves out is the point: the precedence preamble (the prompt-injection guard), the style guard and the
  continuity reminder are never cut — trading a context overflow for a safety regression is a bad trade at
  any window size. A `MIN_TOKEN_BLOCK` floor is reserved for the newest turn so the shrink can't starve the
  message the model has to answer.

**Effect, measured on the same 3,000-config fuzz:** turns rejected as unsendable fell from **1,134 → 555**.
~580 turns that used to be a hard 400 now compose and send. Zero prompts exceeded `C − R` before or after.

**Tests:** `npm run test:token-clamp` (36, new — pins both memory-pipeline reproductions and the
guaranteed-progress contract) and `test:composer-degradation` §10 (119 total).

**Still open, deliberately (filed, not fixed):** the **combined memory pass** (`entity-extraction/index.ts:1075`)
advances `summarisedThrough` to the full `keepFrom` while the model only ever saw the bounded extraction
chunk — it claims summary coverage it does not have. It is **OFF by default** (`memoryCombinedPass`), and
correcting it needs its own analysis against the co-gate tests, so it is a separate item rather than a
drive-by edit.

---

### 11.23 — The combined memory pass claims summary coverage it does not have (P1 · DIRECT)

> **Filed by §11.22, not fixed by it** — deliberately, because it is OFF by default and correcting it needs
> its own analysis against the co-gate tests rather than a drive-by edit inside a five-file change.

**The defect.** `src/lib/entity-extraction/index.ts:1075` — the combined pass (extractor + summariser in one
call) writes the summary and then sets:

```ts
chat.summarisedThrough = summaryKeepFrom;   // the FULL keep-from boundary
```

But the model only ever saw the **bounded extraction chunk** (`planChunkRanges` + the slice budget +
`MAX_EXTRACTION_CHUNKS_PER_TURN`). So on any turn where the chunk is narrower than `summaryKeepFrom` — which
is exactly what happens on a backlog, the case chunking exists FOR — the pointer jumps past messages the
summariser never read. Those messages are now marked "covered by the summary" forever: `compose()` drops them
from the verbatim window (`droppedAsSummarised`) because the summary is supposed to stand in for them, and the
summary does not mention them. **The events are gone from the model's world.** Silent — no error, no log, and
the summary looks fine.

This is the same family as §11.22 (a pointer advancing past what was actually processed), which is why it was
found there. §11.22 fixed the STANDALONE summariser: it now folds what fits and advances only to what it
folded (`foldTo`), draining a backlog across turns. The combined pass never got the same treatment.

```
Make the combined memory pass advance `summarisedThrough` only over what the model ACTUALLY summarised.

STEP 0 — REPRODUCE (do not skip; this is a static finding).
Turn the combined pass ON (settings.memoryCombinedPass — it is an admin setting, see the catalog editor).
Build a chat whose extraction backlog needs MORE than one chunk (planChunkRanges returns >1 range, or the
MAX_EXTRACTION_CHUNKS_PER_TURN deferral fires). Assert that after the pass, chat.summarisedThrough >
the last message the summariser's slice actually contained. That gap is the bug. If you cannot produce it,
STOP and report that — a false alarm is a successful outcome.

THE FIX. The standalone summariser already models this correctly — read
src/lib/chat-summarisation.ts (the §11.22 block: takeSliceWithinBudget → fold → advance to `foldTo`) and
mirror its CONTRACT, do not invent a second one:
  - The combined pass may only advance `summarisedThrough` to the end of the message range whose text was
    actually in the call it made.
  - If that is short of `summaryKeepFrom`, the remaining messages stay unsummarised and are folded on a
    later turn. Log the deferral — a backlog draining is normal; a backlog silently skipped is the bug.
  - Preserve the verbatim-tail invariant that budgetKeepFrom exists to protect: the summary must never
    swallow the most-recent turns.
  - The debit refId is keyed on the point actually folded (§11.22 changed the standalone one from
    `keepFrom` to `foldTo` for exactly this reason — two turns folding different ranges under the SAME
    refId look like a duplicate debit and the second silently goes unbilled). Check the combined pass has
    not inherited the same collision.

TESTS: extend scripts/memory-tests.ts (the combined-pass scenario) and npm run test:memory:cogate — the
existing assertion "COMBINED: summarisedThrough advanced (verbatim-tail boundary)" is TRUE TODAY and stays
true; add the one it is missing: summarisedThrough never advances past the text the model was given. Also
assert the no-double-bill property on a two-turn drain.

VERIFY: npm run test:memory, npm run test:memory:cogate, npm run test:token-clamp,
npm run test:composer-degradation (must stay green unchanged — this item does not touch the composer),
npx tsc --noEmit, npm run lint.
```

---

## 12. Dependency graph — what can run in parallel

Two different things can force two items apart, and they are worth separating:

- **Hard dependency (→)** — item B is *semantically* wrong or impossible until A lands. Only **two**
  of these exist.
- **File contention (⇄)** — A and B don't depend on each other at all, but they edit the **same file**,
  so two agents running concurrently would collide. Resolve by sequencing them (or by running both in
  one agent). These are cheap to work around but invisible if you don't look for them.

Almost everything in §11 is **independent**. The parallelism ceiling here is set by review capacity, not
by the graph.

### 12.1 Hard dependencies (only two)

```
11.11 (memory-drawer zod)  ──→  11.12 (chat-panel lore state)
        reason: 11.12 consumes the AuthoredLoreViewSchema that 11.11 adds to validators.ts

11.3  (compose overflow fix) ──→  11.16 (compose decomposition)
        reason: 11.16 is verified against the golden suite 11.3 writes. Doing them together
                would hide a behavior fix inside a move diff.
```

(The third — `11.10 → 11.10b` — is **gone**: §11.10b is now a DON'T, so nothing depends on
`11.10` any more. `11.10` is a plain independent item.)

### 12.2 File contention (no dependency, but do not run concurrently)

| Pair | Shared file | Why | How to resolve |
|---|---|---|---|
| **11.3 ⇄ 11.9** | `src/app/api/chat/route.ts` | 11.3 adds a pre-flight rejection (~L271); 11.9 restructures `meterTurn` (~L400-501). Different regions, same file. | **Run 11.9 first — it's 1h.** Then 11.3 has the file to itself. |
| **11.3 ⇄ 11.8** | `src/lib/prompt-composer.ts` | 11.8 only rewrites the import on line 8; 11.3 rewrites the body. | **Run 11.8 first — it's 2h.** |
| **11.7 ⇄ 11.8** | `scripts/memory-tests.ts` | 11.7 fixes 3 `entity-extraction` imports; 11.8 fixes the `lorebooks` import at L147. Different lines. | Sequence either way, or give both to one agent. |
| **11.11 ⇄ 11.12** | `chat-panel.tsx`, `memory-drawer.tsx`, `validators.ts` | Already a hard dependency. | Covered by 12.1. |
| **11.3, 11.6, 11.8, 11.10** | `package.json` | Each adds one `test:*` script. | Trivial merge conflicts — expect them, don't design around them. |

Everything else touches disjoint files. In particular **11.1 (`wallet-analytics.ts`) and 11.4
(`wallet.ts`) do not collide** despite both being billing work, and **11.5 (dashboard labels) and 11.6
(`admin-analytics.ts` SQL) do not collide** despite both being analytics work.

### 12.3 The graph

```
  ┌───────────────── BATCH 1 — all 11 start at once, no deps, no contention ─────────────────┐
  │                                                                                          │
  │  P0  11.1  margin formula ............ wallet-analytics.ts ....................... 2h    │
  │  P0  11.2  stale ST copy ............. 5 comment/copy files + 1 report .......... 20m    │
  │  P0  11.4  balance invariant ......... wallet.ts + new admin route .............. 3h     │
  │  P1  11.5  relabel dashboards ........ 2 tsx + 1 doc ............................ 1h     │
  │  P1  11.6  admin-analytics dedup ..... admin-analytics.ts ....................... 4h     │
  │  P1  11.7  entity-extraction split ... entity-extraction/ + 5 scripts ........... 4h     │
  │  P1  11.10 card-sanitizer types ...... card-sanitizer.ts ........................ 3h     │
  │  P2  11.11 memory-drawer zod ......... validators.ts + memory-drawer.tsx ........ 2h  ──┐│
  │  P2  11.13 char-models-view .......... char-models-view.tsx + new card .......... 5h    ││
  │  P2  11.14 admin-users-table ......... admin-users-table.tsx + new cells ........ 2.5h  ││
  │  P2  11.15 CharacterHistory move ..... character-form.tsx + new file ............ 1h    ││
  │                                                                                         ││
  └─────────────────────────────────────────────────────────────────────────────────────────┼┘
     (11.11 belongs in BATCH 1 — it has no prerequisite of its own. It IS a prerequisite    │
      for 11.12, which is not the same thing. 11.10 is now fully independent: the item      │
      that used to depend on it, 11.10b, was refuted and is a DON'T.)                       │
                                                                                            │
  ── BATCH 0 — run FIRST, clears file contention with 11.3 (2 agents, ~2h) ────────────────┐│
     P1  11.9  meterTurn split (1h) ....... frees src/app/api/chat/route.ts                ││
     P1  11.8  lorebook-matching (2h) ..... frees src/lib/prompt-composer.ts               ││
     (Neither is a prerequisite of 11.3. They just stop two agents colliding on one file.) ││
  ─────────────────────────────────────────────────────────────────────────────────────────┘│
                                    │                                                        │
                                    ▼                                                        │
  ── BATCH 2 ─────────────────────────────────────────────────────────────────────────────┐ │
     P0  11.3  compose() overflow fix (6-9h, DIRECT) .......... needs Batch 0; STEP 0 =   │ │
                                                                reproduce, or STOP        │ │
     P2  11.12 chat-panel props + lore (3h, /feature) ......... needs 11.11 ◄─────────────┼─┘
  ────────────────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼  (11.3 only)
  ── BATCH 3 ─────────────────────────────────────────────────────────────────────────────┐
     P3  11.16 compose() decomposition (4-6h) ................. needs 11.3                │
  ────────────────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼  (all three need 11.3's shipped behaviour)
  ── BATCH 4 — written by 11.3's e2e verification; the gaps the fix does NOT close ───────┐
     P1  11.18 catalog contextWindow cross-check (2-3h) ....... a declared window ABOVE   │
                                                                the backend's real limit  │
                                                                re-opens the P0           │
     P2  11.19 surface depthTrimmed to the user (2-3h) ........ truncation is silent today│
     P2  11.20 cap the 4 depth sources at the edit boundary (3h) + zod on the create route│
  ────────────────────────────────────────────────────────────────────────────────────────┘
     (Mutually independent — 3 agents at once. None blocks 11.16.)

  ── NEVER ────────────────────────────────────────────────────────────────────────────────
      11.10b consolidate the card schemas  (§6.3 — REFUTED; the `name` asymmetry is deliberate
                                            and pinned by a test. A 20m comment is all that's left.)
      11.17  split char-catalog.ts          (§5.5 — no forcing function, highest money-risk file)
             rewrite the two orchestrators  (§4.2/§4.3 — untestable flag matrix, moves real money)
```

**Batch membership, as a flat list you can dispatch from:**

| Batch | Items | Agents | Gate |
|---|---|---|---|
| **0** | `11.9`, `11.8` | 2 | none — run first |
| **1** | `11.1`, `11.2`, `11.4`, `11.5`, `11.6`, `11.7`, `11.10`, `11.11`, `11.13`, `11.14`, `11.15` | up to 11 | none (but hold `11.7` until `11.8` lands — they share `scripts/memory-tests.ts`) |
| **2** | `11.3`, `11.12` | 2 | `11.3` needs Batch 0 landed (frees `route.ts` + `prompt-composer.ts`); `11.12` needs `11.11` |
| **3** | `11.16` | 1 | needs `11.3` |
| **4** | `11.18`, `11.19`, `11.20` | 3 | needs `11.3` **shipped** — these close the gaps its verification found, they do not gate it |

### 12.4 Recommended schedule

**`11.3` is the critical path** (`11.3 → 11.16` ≈ 10–15h). It no longer waits on a decision from you —
the truncate approach is decided (§11.3) — but it still waits on **Batch 0**, which frees the two files
it edits. So run Batch 0 first and start `11.3` the moment it lands, in parallel with Batch 1.

| Batch | Items | Parallelism | Wall-clock |
|---|---|---|---|
| **0 — clear contention** | `11.9`, `11.8` | 2 agents | ~2h |
| **1 — the big fan-out** | `11.1`, `11.2`, `11.4`, `11.5`, `11.6`, `11.7`, `11.10`, `11.11`, `11.13`, `11.14`, `11.15` | up to 11 agents | ~5h (bounded by 11.13) |
| **2 — the gated work** | `11.3` (`route.ts` now free — can run alongside Batch 1), `11.12` (after 11.11) | 2 agents | ~9h (bounded by 11.3) |
| **3 — the follow-on** | `11.16` (after 11.3) | 1 agent | ~6h |
| **4 — what 11.3 left open** | `11.18`, `11.19`, `11.20` (after 11.3 ships) | 3 agents | ~3h |

One sequencing detail inside Batch 1: **`11.7` and `11.8` both edit `scripts/memory-tests.ts`** (different
lines — 11.7 fixes three `entity-extraction` imports, 11.8 fixes the `lorebooks` import at L147). Since
`11.8` is in Batch 0, just let it land before starting `11.7`. Everything else in Batch 1 is genuinely
disjoint.

**Critical path ≈ 2 working days** (`11.3` → `11.16`) if you parallelize aggressively. The ~6
engineer-day total from §9 is the *sum* of the work, not its *duration* — the graph is unusually wide
because 12 of 16 live items have no edges at all.

**If you only have one agent and one afternoon:** `11.2` (20m) → `11.1` (2h). That is the entire
correctness-of-money and correctness-of-belief risk in the audit, cleared in under three hours.

### 12.5 Practical notes for running these in parallel

- **Worktree isolation.** Items in Step 1 touch disjoint files, so a shared checkout is fine — but if you
  fan out with agents that each run `npx tsc --noEmit` and `npm run lint`, give them separate git
  worktrees. Otherwise they will trip over each other's half-written files and report phantom failures.
- **`package.json` conflicts are expected.** Four items each append one `test:*` script. Let them
  conflict and resolve at merge — designing around it costs more than fixing it.
- **Test-suite contention is real.** `11.1`, `11.4` both run `npm run test:billing`, and several items run
  `test:memory` — these need a Postgres instance. Running many DB-backed suites concurrently against one
  local database can produce flaky cross-talk. Either serialize the DB-backed verifications or give each
  agent its own database.
- **Review is the actual bottleneck.** Five of these carry a deliberate behavior change (`11.1` fixes a
  diverged formula, `11.3` changes degradation, `11.12` and `11.13` add or alter UI states, `11.14` adds
  a dot to mobile). Those want a human read, not just a green suite.

---

## 13. Dispatch runbook

How to actually launch each batch: the mode per item, the guardrails every agent gets, a test schedule
that cannot conflict, and the completeness bar each agent must clear before it reports done.

### 13.0 Pre-flight (once, before any batch)

```bash
# 1. Postgres must be up. Container runtime here is Colima, not Docker Desktop.
docker context show                     # expect: colima
colima start                            # if not running
docker compose up -d postgres
psql "$DATABASE_URL" -c 'select 1'      # prove it answers

# 2. Integration branch. Agents branch off THIS, not main.
git switch -c chore/quality-remediation
git push -u origin chore/quality-remediation

# 3. Leave any running `next dev` alone. Do not pkill it. Any agent needing a
#    build must use an isolated NEXT_DIST_DIR — never `next build` against the live .next.
```

### 13.1 The agent preamble — prepend this to EVERY §11 prompt

This is the reusable half. The §11 prompt says *what* to change; this says *how to work*. Without it,
agents commit to `main`, skip the conventions, or report success they didn't verify.

```
You are working in /Users/navid/typescript/loob (Next.js App Router + Drizzle/Postgres + Better Auth).

BEFORE YOU WRITE ANY CODE:
1. Read /Users/navid/typescript/loob/CLAUDE.md in full. Its security invariants (identity only from the
   verified session; withUser/withAdmin on every route; zod at every boundary) and its nine fragility
   guards (assertNever, env-flags, single-source constants, discriminated unions, userId-scoped queries,
   Loaded<T> over silent empty states, no raw pgPool, no non-null assertions) are binding. A lint hit on
   one of them is a real defect — fix the code, never disable the rule.
2. Branch off chore/quality-remediation with the branch name given in your task. Never work on main.

WHILE YOU WORK:
- Match the surrounding code's conventions, naming, and comment density. react-hook-form is BANNED —
  controlled inputs only.
- Do NOT commit. Leave the work in the working tree. Committing is done separately via the git-committer
  agent, per CLAUDE.md.
- Do NOT touch a running `next dev` server, and do NOT run `next build` against the live .next.
- Stay inside your stated scope. If the fix seems to require editing a file outside it, STOP and report
  that instead of expanding.

VERIFY BEFORE YOU REPORT (this is the bar, not a suggestion):
- `npx tsc --noEmit` — clean.
- `npm run lint` — clean.
- Every test named in your task — written AND passing. A task that names a new test file is not done
  until that file exists, actually exercises the behavior (not a smoke call), and passes.
- Run ONLY the DB-free checks yourself (tsc, lint, static suites like test:route-guard, and any pure
  vitest/DB-free script). Do NOT run DB-backed suites — they are run serially at an integration gate
  after your batch. List the exact DB-backed suites your change requires so the gate can run them.

REPORT HONESTLY:
- State what you verified and what you did NOT. If a test fails, say so and paste the output — do not
  characterize a partial result as done.
- If you concluded the premise of the task was wrong, say that plainly and stop. A well-argued "this
  finding is incorrect, here's why" is a successful outcome, not a failure.
```

### 13.2 Why the tests cannot be allowed to run concurrently

The 49 suites split into two classes, and mixing them is how you get a phantom failure in a billing
refactor:

| Class | Examples | Safe to run in parallel? |
|---|---|---|
| **DB-free** — pure functions, static scans, vitest | `npx tsc --noEmit`, `npm run lint`, `test:route-guard` (static text scan), `npm test` (vitest: `margin-sql.test.ts`, `timing.test.ts`, `memory-maintenance.test.ts`), and the new pure suites `test:card-sanitizer`, `test:lorebook-matching`, `test:composer-degradation` | **Yes** — no shared state. Every agent runs these in its own worktree. |
| **DB-backed** — seed/truncate a shared Postgres | `test:memory`, `test:billing*`, `test:analytics*`, `test:character-*`, `test:chat-store`, `test:settings-admin`, `test:catalog:replica`, `test:concurrency`, `test:memory:cogate`, `test:import-native` | **No.** They seed and truncate the same tables. Concurrent runs cross-talk and produce failures that are artifacts of the harness, not the code. |

**The rule: agents never run DB-backed suites. They run serially at an integration gate (§13.6).**

If you want the DB suites parallelized anyway, the only correct way is one database per agent —
`DATABASE_URL=postgres://…/char_wt_11_1`, `…_11_2`, etc., each migrated at boot. That is more setup than
this batch is worth; serializing the gate is simpler and strictly safer.

### 13.3 Batch 0 — clears file contention (2 agents, ~2h)

Both are **DIRECT** — paste the §11 prompt after the §13.1 preamble.

| Item | Branch | Mode | Agent runs | Gate runs (DB) |
|---|---|---|---|---|
| `11.9` meterTurn split | `refactor/meter-turn-split` | **DIRECT** | tsc, lint, `test:route-guard` | `test:billing`, `test:pump`, `test:memory:cogate` |
| `11.8` lorebook-matching | `refactor/lorebook-matching` | **DIRECT** | tsc, lint, **`test:lorebook-matching` (new, DB-free — must pass)** | `test:lorebooks`, `test:lorebook-store`, `test:memory` |

`11.8` must produce `scripts/lorebook-matching-tests.ts` — the **first direct coverage** of the matcher
that runs on every chat turn. It is DB-free, so the agent runs it itself. If that file doesn't exist and
pass, the item is not done.

### 13.4 Batch 1 — the big fan-out (up to 11 agents, ~5h)

Hold `11.7` until `11.8` has landed (they share `scripts/memory-tests.ts`). Everything else starts at once.

| Item | Branch | Mode | New test required | Gate runs (DB) |
|---|---|---|---|---|
| `11.1` margin formula | `fix/margin-sql-single-source` | **DIRECT** | **`src/lib/billing/margin-sql.test.ts`** (vitest, DB-free — agent runs it) | `test:billing` |
| `11.2` stale ST copy | `docs/remove-stale-st-claims` | **DIRECT** | none — copy/comment only (see §13.7) | none |
| `11.4` balance invariant | `feat/wallet-integrity-check` | **`/feature`** | extend `scripts/billing-invariants-tests.ts` with a seeded-drift case | `test:billing`, `test:route-guard` |
| `11.5` relabel dashboards | `docs/clarify-cost-vs-revenue` | **DIRECT** | none — copy/doc only (see §13.7) | none |
| `11.6` admin-analytics dedup | `refactor/admin-analytics-dedup` | **DIRECT** | **`scripts/analytics-demographics-parity-tests.ts`** | `test:analytics`, `test:analytics-chatrun`, new parity suite |
| `11.7` entity-extraction split | `refactor/entity-extraction-split` | **DIRECT** | none new — but `test:context-budget` must still trip on a re-inlined literal | `test:memory`, `test:context-budget` |
| `11.10` card-sanitizer types | `refactor/card-sanitizer-types` | **DIRECT** | **`scripts/card-sanitizer-tests.ts`** (pure, DB-free — agent runs it) | `test:import-native` |
| `11.11` memory-drawer zod | `refactor/memory-drawer-zod` | **DIRECT** | none new — schemas land in `validators.ts` | `test:memory`, `test:validators` |
| `11.13` char-models-view | `refactor/char-models-view` | **`/feature`** | none new | `test:settings-admin`, `test:catalog:replica` |
| `11.14` admin-users-table | `refactor/admin-user-cells` | **DIRECT** | none new | `test:route-guard` (static — agent can run) |
| `11.15` CharacterHistory move | `refactor/character-history-file` | **DIRECT** | none new | `test:character-edit`, `test:character-store` |

**`/feature` items** (`11.4`, `11.13`): prefix the prompt with `/feature` so the project's definition-of-done
runs — it forces the skill reads, the test bar, `test:route-guard`, and a browser pass **including an error
path**, which is exactly what these two need (`11.4` adds an admin route; `11.13` ships a deliberate
behavior change).

### 13.5 Batch 2 and 3 — the gated work

| Item | Branch | Mode | Gate |
|---|---|---|---|
| `11.3` compose() overflow | `fix/compose-depth-overflow` | **DIRECT** | Needs Batch 0 landed (frees `route.ts` + `prompt-composer.ts`). **No approval gate any more** — the truncate decision is made. |
| `11.12` chat-panel lore state | `feat/chat-panel-lore-error` | **`/feature`** | Needs `11.11` merged (consumes its `AuthoredLoreViewSchema`). |
| `11.16` compose() decomposition | `refactor/compose-decompose` | **DIRECT** | Needs `11.3` merged **and** `test:composer-degradation` green. |

**There are no PLAN MODE items left.** Both are resolved:
- `11.3`'s decision — whether over-budget at-depth content is truncated, dropped, or refused — was made
  on 2026-07-13: **truncate**, via the existing `clampToTokens()`. The prompt prescribes it.
- `11.10b`'s decision — whether a nameless card becomes un-persistable — is **moot**: the third pass
  refuted the premise (§6.3). It's a DON'T.

`11.3` keeps a **STEP 0: reproduce before fixing** — a *reproduce* gate, not a *decision* gate. If the
agent cannot reproduce the overflow, it must stop and report that: the finding is static-only (§4.1) and
may be wrong. A "could not reproduce" is a valid, valuable outcome and must not be papered over.

### 13.6 The integration gate — run after each batch, serially

Agents never run these. You (or one agent, alone) do, on the merged integration branch:

```bash
git switch chore/quality-remediation
# merge the batch's branches, then:

npx tsc --noEmit                 # must be clean
npm run lint                     # must be clean
npm test                         # vitest — includes the new margin-sql.test.ts
npm run test:route-guard         # static: every route still auth-guarded

# --- DB-backed, ONE AT A TIME. Do not background these, do not && them into one line
#     if you want a readable failure. Run only the suites the batch's items listed.
npm run test:billing
npm run test:memory
npm run test:analytics
npm run test:analytics-chatrun
npm run test:context-budget
npm run test:lorebooks
npm run test:lorebook-store
npm run test:character-edit
npm run test:character-store
npm run test:settings-admin
npm run test:catalog:replica
npm run test:import-native
npm run test:validators
npm run test:memory:cogate
npm run test:pump
```

A failure here is real — the agents' worktrees were isolated and their DB-free checks were clean, so a
DB-backed failure at the gate is either a genuine regression or a cross-item interaction. **Do not retry
it until it passes.** Read it.

**Then, and only then, commit** — via the `git-committer` agent (per `CLAUDE.md`), which groups the work
into atomic Conventional Commits. Do not `git commit` directly.

### 13.7 Test completeness — the ledger

"Complete tests" means each item lands the coverage it owes. Four items owe a **new test file**; two owe
**nothing**, deliberately; the rest must keep existing suites green.

| Item | Owes | Why |
|---|---|---|
| `11.1` | `src/lib/billing/margin-sql.test.ts` | Must assert the four SQL fragments AND that `revenueMicroSql`/`costMicroSql` FILTER clauses are identical — the regression test for the diverged copy. Plus a static scan proving the bare literal is gone from `wallet-analytics.ts`. |
| `11.3` | `scripts/prompt-composer-degradation-tests.ts` | `compose()` has **zero** direct tests today. Must assert `estimatedTokens <= limit` as an invariant — asserted nowhere in the repo right now. |
| `11.4` | extend `scripts/billing-invariants-tests.ts` | Seed a deliberately drifted wallet row; assert it's caught. Assert a clean set returns `drifted: []`. |
| `11.6` | `scripts/analytics-demographics-parity-tests.ts` | The two age-bucket copies are identical *today*; nothing stops them drifting. This is the guard that doesn't exist. |
| `11.8` | `scripts/lorebook-matching-tests.ts` | `selectEntries` runs on **every chat turn** with zero direct coverage. Must cover regex keys (incl. malformed → literal fallback), whole-word, secondary AND/NOT logic, the probability gate, and budget truncation. |
| `11.10` | `scripts/card-sanitizer-tests.ts` | No dedicated test file exists. Must prove `moderationTextFromCard()` never throws on any malformed shape. |
| `11.2`, `11.5`, `11.10b` | **nothing — deliberately** | Comment/copy/docs only, zero logic change. Recorded here so "no tests" is a *decision*, not an omission a reviewer has to wonder about. For `11.10b` specifically: the test that would "prove" the consolidation is the one that **forbids** it — `characters-native-tests.ts:110-125` must keep passing **unchanged**. |
| all others | keep the named suites green | No new behavior, so no new tests — but a zero-behavior-change claim is only credible if the existing suites prove it. |

### 13.8 Definition of done for a dispatched agent

An agent may report done only when **all** of these hold. Anything less is reported as partial, with the
gap named.

1. `npx tsc --noEmit` clean.
2. `npm run lint` clean — with **no new `eslint-disable`** unless it carries a one-line rationale
   (`CLAUDE.md` requires it; only 7 of the existing 20 comply — do not add to that debt).
3. Every test file the item owes (§13.7) **exists, exercises real branches, and passes**.
4. DB-free checks run and green; DB-backed suites **named, not run** (§13.2).
5. For a zero-behavior-change refactor: `git diff` shows the moved code is textually identical apart from
   its location and imports. For `11.7` and `11.9` this is explicit — the orchestrator/callback bodies must
   be byte-identical.
6. For a deliberate behavior change (`11.1`, `11.3`, `11.12`, `11.13`, `11.14`): the change is
   **stated in the report**, not buried in the diff.
7. Nothing committed. Nothing pushed. `next dev` untouched.

### 13.9 How to launch

> **"Batch 0/1/2/3" is labelling in this document, not tooling.** There is no `/batch` slash command in
> Claude Code — don't try to type one. The only real slash command in this plan is **`/feature`** (a
> project skill, assigned to `11.4` and `11.13`). Everything else is a plain-English instruction to an
> agent. **Nothing needs plan mode any more** — both former plan-mode items are resolved (§13.5).

**Option A — have Claude fan them out (recommended).** Paste **§13.10, the dispatch prompt**, with the
batch number filled in. Each item is spawned as a subagent with its own git worktree (so eleven concurrent
`tsc` runs can't trip over each other), the §13.1 preamble, and its §11 prompt. DB-backed suites are held
for the serial gate in §13.6, and the report distinguishes what actually passed from what was only checked
statically.

**Option B — run them yourself.** For each item: create the branch from §13.3/§13.4, open a session, paste
the §13.1 preamble followed by the item's §11 prompt. Use `/feature` as the prefix for `11.4` and `11.13`.
Every other item is DIRECT — paste and go. Then run the §13.6 gate once at the end.

**Option C — a Workflow.** Deterministic multi-agent fan-out with an automated verify stage. Requires
explicit opt-in and costs substantially more tokens. For eleven independent items ending in a serial DB
gate, it buys little over Option A. Skip unless you want the batch driven end-to-end with you fully out of
the loop.

Whichever you pick, `11.3` should start **as soon as Batch 0 lands**, in parallel with the rest — it is
the critical path (§12.4). It no longer waits on a decision from you, only on the two files Batch 0 frees.

**The one-afternoon path**, if you want the risk gone without orchestrating anything: `11.2` (20 min) then
`11.1` (2h). That is the entire correctness-of-money and correctness-of-belief exposure in the audit.

---

### 13.10 The dispatch prompt — paste this, once per batch

Fill in the batch number and paste into a fresh session. It is the *orchestrator's* prompt: it does not
implement anything itself, it drives §13.1 + §11 + §13.6 to a green batch.

**How the work gets back to you.** Subagents run in **throwaway git worktrees** and, per §13.1, **do not
commit**. So there is nothing to `git merge` — §13.6's "merge the batch's branches" means: **collect each
worktree's diff as a patch and apply it to the integration branch.** The dispatch prompt below does that.
Nothing is committed until the whole batch is green, and then only via the `git-committer` agent.

```
Dispatch BATCH <N> of docs/archive/reviews/quality-assessment-2026-07-13.md in /Users/navid/typescript/loob.

You are the DISPATCHER, not an implementer. You do not write feature code. You fan the batch's items
out to subagents, integrate their work, run the serial test gate, and drive failures to green.

STEP 1 — READ, DON'T GUESS.
Read docs/archive/reviews/quality-assessment-2026-07-13.md: §13.11's card for BATCH <N> (items, branches, sequencing, gate
suites, stop conditions), §13.1 (the preamble), §13.7 (which items owe a new test file), §13.8 (the
definition of done), and the §11 prompt for each item in the batch. Do not paraphrase a §11 prompt —
they are precise, and they encode decisions already made. They get pasted VERBATIM.

STEP 2 — PRE-FLIGHT (§13.0).
Postgres up via Colima (`docker context show` → colima; `colima start`; `docker compose up -d postgres`;
prove it with `psql "$DATABASE_URL" -c 'select 1'`). Be on the integration branch
`chore/quality-remediation` (create it off main if it doesn't exist). Confirm the working tree is clean
before you fan out — a dirty tree makes the patch-collection step ambiguous. Leave any running
`next dev` alone; never pkill it, never `next build` against the live .next.

STEP 3 — FAN OUT.
Spawn ONE subagent per item, ALL IN A SINGLE MESSAGE so they run concurrently, each with
isolation: "worktree" (they each run `npx tsc --noEmit` and `npm run lint`; a shared checkout makes
them report each other's half-written files as phantom failures). Honor the card's in-batch
sequencing — if it says an item is held until another lands, hold it and launch it after.

Each subagent's prompt is exactly, in this order:
  a. the §13.1 preamble, verbatim;
  b. "Your branch name is <branch from the card>. Your item is §11.<x>.";
  c. the item's §11 prompt, verbatim (prefixed with `/feature` if the card marks it /feature);
  d. this closing instruction:
     "Do NOT commit and do NOT push. When you are done, report: (1) the ABSOLUTE PATH of your
      worktree, (2) `git status --porcelain` from it, (3) every file you added or changed, (4) the
      exact DB-free checks you ran and their result — tsc, lint, and any new DB-free test file you
      own per §13.7, (5) the DB-backed suites your change requires, named but NOT run, (6) any
      deliberate behavior change, stated plainly, and (7) anything you did not verify. If you
      concluded the task's premise was wrong, say so and stop — that is a success, not a failure."

STEP 4 — TRIAGE THE REPORTS BEFORE INTEGRATING.
For each item, check it against §13.8. Reject and re-dispatch (with the gap named) any item that:
skipped a test file it owes per §13.7; added an `eslint-disable` without a one-line rationale;
claims a zero-behavior-change refactor whose diff isn't a pure move (§13.8 rule 5, explicitly binding
on 11.7 and 11.9); or reports "done" while naming an unverified check. An item that reports a STOP
(e.g. 11.3's "could not reproduce") is NOT re-dispatched — surface it to the user and drop it from
the batch.

STEP 5 — INTEGRATE.
On the integration branch, for each accepted item, in the card's listed order:
    git -C <worktree> add -A
    git -C <worktree> diff --cached > <scratchpad>/<item>.patch
    git apply --3way --index <scratchpad>/<item>.patch     # in the main checkout
Files are disjoint by design (§12.2) — EXCEPT package.json, where several items each append one
`test:*` script. Expect that conflict, resolve it by keeping ALL of the new scripts, and move on.
If any other file conflicts, STOP: that is an unplanned collision and it means two agents overlapped.
Report it rather than force-resolving it.

STEP 6 — THE SERIAL GATE (§13.6). This is where "fully tested, no errors" is actually earned.
Run in the main checkout, in this order, and NEVER concurrently — the DB-backed suites seed and
truncate the same tables (§13.2):
    npx tsc --noEmit
    npm run lint
    npm test
    npm run test:route-guard
  then the batch's DB-backed suites from the §13.11 card, ONE AT A TIME. Do not background them.
  Do not chain them with && into one line — you want a readable failure.

STEP 7 — DRIVE TO GREEN. A failure here is real (§13.6): the worktrees were isolated and the
agents' DB-free checks were clean, so a failure at the gate is a genuine regression or a cross-item
interaction. Do NOT re-run it hoping it passes. Read it, attribute it to the item that caused it,
and fix it — either by re-dispatching that item's agent with the failure output and its original
prompt, or, for something trivial and obvious, directly. Then re-run the FULL gate from STEP 6, not
just the suite that failed. Repeat until tsc, lint, `npm test`, `test:route-guard`, and every named
DB-backed suite are green.

STEP 8 — REPORT, THEN STOP.
Report per item: shipped / stopped-on-premise / rejected. Then the gate: each command and its actual
result. Then, called out separately for a human read (§12.5): every DELIBERATE BEHAVIOR CHANGE in the
batch, and every check you did NOT run. Do not claim a suite passed unless you saw it pass.

Do NOT commit. When the batch is green, ask the user whether to commit — and if they say yes, use the
git-committer agent (CLAUDE.md), never `git commit` directly.

HARD RULES, all binding:
- Subagents never run DB-backed suites (§13.2). Only you do, only at the gate, only serially.
- Never work on main. Never commit or push without being asked.
- Never touch a running `next dev`; never `next build` against the live .next.
- "Partially done" is reported as partially done. Green is a fact you observed, not a plan.
```

### 13.11 Batch cards — the batch-specific half of the dispatch prompt

The dispatch prompt is generic; these are the facts it needs per batch. Items, branches, and modes are
**not repeated here** — they are the tables in §13.3/§13.4/§13.5, which stay the single source. A card adds
only what a dispatcher needs and those tables don't say: in-batch sequencing, the gate's suite list, and the
batch's stop conditions.

Every card's gate also runs the four always-on checks first: `npx tsc --noEmit`, `npm run lint`, `npm test`,
`npm run test:route-guard`.

---

> ## ✅ CURRENT STATE (2026-07-15) — THE REMEDIATION PROGRAM IS COMPLETE
>
> **Every batch has SHIPPED**, including Batch 6 (`11.16`). `11.21`/`11.22` were written *after* the audit,
> by verifying its fixes. The cards below are kept as a record of how the work was run — **do not
> re-dispatch them.** Check `git log` before starting anything: an item already in history is done.
>
> | | Items | State |
> |---|---|---|
> | Batch 0 | `11.9`, `11.8` | ✅ shipped |
> | Batch 1 | `11.1` `11.2` `11.4` `11.5` `11.6` `11.7` `11.10` `11.11` `11.13` `11.14` `11.15` | ✅ shipped |
> | Batch 2 | `11.3`, `11.12` | ✅ shipped |
> | — | `11.21`, `11.22` | ✅ shipped (found by verifying `11.3`; five clamp-not-drop defects, all measured) |
> | Batch 5 | `11.18`, `11.19`, `11.20`, `11.23` | ✅ shipped (commits `131e891a8`, `6ab6d0a2e`, `c75f74561`, `438096815`; verified against source 2026-07-15, tsc + composer-degradation/token-clamp/validators/context-budget green) |
> | **Batch 6** | **`11.16`** (+ its follow-on commit) | ✅ **shipped 2026-07-15** (`db53f64b2` + the domain-folder refactor). Decomposition into five exported stages + the accounting-loop re-measure. A re-audit found and closed a sixth clamp/overflow instance — the pre-flight probe's `overflow` was not invariant to the memory reserve (a surviving droppable let it false-reject); fixed by measuring `overflow` over the non-droppable core only (`isDroppableSystemPart`), pinned by `prompt-composer-degradation-tests.ts` §13 + the route ordering guard in `context-budget-tests.ts`. |
> | Batch 3 / Batch 4 | — | **DISSOLVED.** Batch 3 was `11.16` alone → became Batch 6. Batch 4's `11.21` shipped; its other three moved into Batch 5, joined by `11.23`. The old cards are struck through below. |
>
> **Nothing is left to dispatch** except the explicit DON'Ts (`11.10b`, `11.17`, the `4.2` rewrite).
>
> **One §11.19 nuance, recorded so it isn't re-filed as a gap:** its prompt asked to thread the trim
> counters through "the SAME channel" as `budget.degraded`/`droppedForBudget`. Those signals turned out to
> be server-log-only — no user-facing streaming channel existed to reuse — so the fix adds a `NOTICE_MARKER`
> SSE sentinel on the existing marker protocol instead. Functionally complete (all three counters —
> `depthTrimmed`/`historyTrimmed`/`fixedTrimmed` — surface in one per-turn chip); the deviation is
> intentional, not an omission.

---

**BATCH 0** — ✅ *SHIPPED. Kept for the record; do not dispatch.*

| | |
|---|---|
| **Items** | §13.3 table: `11.9`, `11.8` (2 subagents) |
| **Sequencing** | None. Both start at once; they touch disjoint files. |
| **Agent-run (DB-free)** | `11.8` **must** produce `scripts/lorebook-matching-tests.ts` and run it green — it is DB-free and it is the first direct coverage of a matcher that runs on every chat turn. No file, no pass → the item is not done. |
| **Gate (DB-backed, serial)** | `test:billing`, `test:pump`, `test:memory:cogate`, `test:lorebooks`, `test:lorebook-store`, `test:memory` |
| **Stop conditions** | `11.9` is a pure split — if its diff is not byte-identical code moved (§13.8 rule 5), reject it. |
| **Unblocks** | `11.3` (frees `route.ts` + `prompt-composer.ts`) and `11.7` (frees `scripts/memory-tests.ts`). |

---

**BATCH 1** — ✅ *SHIPPED. Kept for the record; do not dispatch.*

| | |
|---|---|
| **Items** | §13.4 table: `11.1`, `11.2`, `11.4`, `11.5`, `11.6`, `11.7`, `11.10`, `11.11`, `11.13`, `11.14`, `11.15` |
| **Sequencing** | Hold `11.7` until Batch 0's `11.8` has landed on the integration branch — they share `scripts/memory-tests.ts` (different lines). Everything else launches at once. |
| **`/feature` items** | `11.4`, `11.13` — prefix their §11 prompt with `/feature`. Their definition of done includes a **browser pass with an error path**, not just a green suite. |
| **Agent-run (DB-free)** | `11.1` → `src/lib/billing/margin-sql.test.ts` (vitest). `11.10` → `scripts/card-sanitizer-tests.ts` (pure). Both must exist and pass in the agent's own worktree. |
| **Gate (DB-backed, serial)** | `test:billing`, `test:memory`, `test:analytics`, `test:analytics-chatrun`, the new `analytics-demographics-parity` suite from `11.6`, `test:context-budget`, `test:import-native`, `test:validators`, `test:settings-admin`, `test:catalog:replica`, `test:character-edit`, `test:character-store` |
| **Stop conditions** | `11.2` and `11.5` owe **no tests, deliberately** (§13.7) — do not let an agent invent one. `11.6` is a dedup of **3 fragments only**; an agent that dedups more has left its scope. |
| **Expected conflict** | `package.json` — `11.1`, `11.6`, `11.10` each append a `test:*` script. Keep all of them. |

---

**BATCH 2** — ✅ *SHIPPED. Kept for the record; do not dispatch.*

| | |
|---|---|
| **Items** | §13.5 table: `11.3` (critical path), `11.12` |
| **Prerequisites** | `11.3` needs **Batch 0** merged. `11.12` needs **`11.11`** (Batch 1) merged — it consumes its `AuthoredLoreViewSchema`. Verify both on the integration branch before launching; do not take an agent's word for it. |
| **`/feature` items** | `11.12`. |
| **Agent-run (DB-free)** | `11.3` → `scripts/prompt-composer-degradation-tests.ts`, which must assert `estimatedTokens <= limit` as an invariant (asserted nowhere in the repo today). |
| **Gate (DB-backed, serial)** | *(derived from the files `11.3` and `11.12` touch — §13.5 names no suites.)* `test:context-budget`, `test:context-budget:e2e`, `test:memory`, `test:realchat`, `test:pipeline`, `test:validators` |
| **⚠ STOP condition on `11.3`** | Its **STEP 0 is a reproduce gate and it is not decoration.** The overflow finding is static-only (§4.1) and may be wrong. If the agent cannot reproduce it, it must stop and say so — **that is a successful outcome.** Do not re-dispatch it, do not let it "fix" an unreproduced bug, and do not proceed to Batch 3. Surface it to the user. |
| **Decisions already made** | `11.3` truncates over-budget at-depth content via the existing `clampToTokens()` (decided 2026-07-13). The agent does not get to relitigate this. |

---

**BATCH 3** — ~~dissolved~~ *→ its only item (`11.16`) is now **Batch 6**, and it now waits on `11.19`, not just on `11.3`.*

| | |
|---|---|
| **Items** | §13.5 table: `11.16` |
| **Prerequisites** | `11.3` **and `11.21`** merged, with `test:composer-degradation` green. It is verified *against* that suite — running it before either behaviour fix lands would hide a behavior fix inside a move diff, and `11.21` rewrites the very history loop `11.16` moves. If Batch 2 stopped on the reproduce gate, **Batch 3 does not run.** |
| **Amended (2026-07-14)** | Read §11.16's amended prompt, not the original: it now carries the **source-guard trap** (`scripts/context-budget-tests.ts` greps the composer's source text at `:136-138`, `:186-189`, `:243-246` — re-point each guard at the file that now owns the line, keep it as strict; that mandatory test edit is NOT the forbidden kind), a **keep-it-one-file** instruction, and a **follow-on commit** carrying the reliability half (structural `overflow` invariance + closing the accounting loop). |
| **Gate (DB-backed, serial)** | Same as Batch 2, plus the golden suite `11.3` wrote. |
| **Stop conditions** | Pure decomposition — zero behavior change. Every one of `11.3`'s degradation tests must still pass **unchanged**. An agent that edits that suite to make its refactor pass has failed the item. |

---

---

**BATCH 4** — ~~dissolved~~ *→ `11.21` SHIPPED; `11.18`/`11.19`/`11.20` moved into **Batch 5**. Its notes below still apply to those three — read them.*

| | |
|---|---|
| **Items** | §11.21 (**P0 — do this one first**), §11.18 (P1), §11.19 (P2 · `/feature`), §11.20 (P2) |
| **Prerequisites** | `11.3` **shipped** (its behaviour is what these four build on). They do **not** gate `11.3` — run them whenever. `11.16` (Batch 3) now waits on `11.21`: it must not move code that is about to change. Mutually independent otherwise: four agents at once, disjoint files. |
| **Provenance** | These are not audit findings. `11.18`/`11.19`/`11.20` came out of proving `11.3` end-to-end through real HTTP, a real Postgres, and a real provider (2026-07-14). **`11.21` came out of scoping `11.16`** — reading the composer to decompose it surfaced the second unbounded non-droppable source, reproduced the same day. Each one names the observation that produced it. |
| **Why `11.21` is the P0** | `11.3` closed one door and left the next one open: the newest history turn is force-included at any cost and `overflow` is computed before history selection, so a **pasted message** composes to 12,351 tokens against a 4,096-token window with `overflow: false` — through the pre-flight gate, into the wallet reserve, out to the provider, and back as *"The AI provider is having trouble right now."* Its STEP 0 is a reproduce gate, like `11.3`'s. |
| **`/feature` items** | `11.19` — it adds a user-visible chat state, so its definition of done includes a browser pass with the error path. |
| **Why `11.18` is the P1** | `11.3`'s correctness is downstream of a number **nothing validates**. A catalog `contextWindow` set above the backend's real limit reproduces the whole P0 — over-window prompt, provider 502, a wallet hold on a doomed turn, and the user told *"The AI provider is having trouble right now"* for our own misconfiguration. Reproduced live on `gryphe/mythomax-l2-13b` (real limit 4096): a 9155-token prompt → HTTP 502 + a $0.012 hold. One typo in the admin editor re-opens it. |
| **Gate (DB-backed, serial)** | `check:catalog` (`11.18` — must pass on the live catalog, then fail-1 on a deliberately bad window), `test:billing:catalog`, `test:validators`, `test:character-store`, `test:character-edit`, `test:route-guard` (`11.20` gives the create route its first zod schema), `test:context-budget`, `test:context-budget:e2e`, `test:realchat`, `test:composer-degradation` (**`11.21` EXTENDS this suite with a section 8 and tightens `assertFits`; sections 1–7 must still pass unchanged.** For `11.18`/`11.19`/`11.20` it must stay green **unchanged** — none of those three changes composer behaviour) |
| **Stop conditions** | `11.21`'s **STEP 0 is a reproduce gate**, like `11.3`'s: observe `estimatedTokens ≫ inputBudget` with `overflow === false` before fixing anything. Cannot reproduce → stop and say so. `11.18` must **not** auto-clamp the declared window at runtime — that hides the misconfiguration it exists to surface; fail loud at deploy, advise in the UI, leave runtime alone. `11.20`'s and `11.21`'s edge caps must **not** be tight enough to substitute for the compose-time clamps — they answer different questions ("is this input insane?" vs "does this fit THIS model?"). An agent that removes a clamp because it added a cap has failed the item. |
| **Deliberately NOT in this batch** | Sampling more models / more real-provider turns. The composer is model-agnostic and the tokenizer path is already covered; more sampling buys cost, not confidence. |

---

**BATCH 5** — *everything still open except the composer decomposition. 4 subagents, disjoint files.*

| | |
|---|---|
| **Items** | `11.18` (P1 · DIRECT), `11.19` (**P1** · **`/feature`**), `11.20` (P2 · DIRECT), `11.23` (P1 · DIRECT) |
| **Prerequisites** | None. `11.3`, `11.21` and `11.22` are all shipped — these four build on that behaviour and are mutually independent. Launch all four at once. |
| **Files, so you can see they're disjoint** | `11.18` → `scripts/check-catalog.mjs`, `char-catalog.ts`, `validators.ts`, the admin model editor. `11.19` → `api/chat/route.ts` + the chat UI. `11.20` → `persona-types.ts`, `settings-schema.ts`, `lorebook-types.ts`, `api/characters/create/route.ts`, `text-limits.ts`, the character/persona editors. `11.23` → `entity-extraction/index.ts`, `chat-summarisation.ts`. |
| **`/feature` items** | `11.19` — it adds a user-visible chat state, so its definition of done includes a **browser pass with the error path**. |
| **Why `11.19` is now a P1** | Read its re-rating note. `11.21`/`11.22` added two more silent trims (`historyTrimmed`, `fixedTrimmed`) on top of `depthTrimmed`, and they fire on **580 of 3,000** fuzz configs. We traded loud failures for quiet degradations; this is the unpaid half of that trade. It must surface **all three** counters, not the one the original prompt names. |
| **Why `11.23` is a P1** | It is a **silent data-loss** bug: the combined pass advances `summarisedThrough` past messages the summariser never read, so `compose()` drops them as "already covered" and the events leave the model's world with no error anywhere. Mitigated only by being OFF by default — which is a config away from not mitigating anything. |
| **Hidden scope in `11.20` — do not miss it** | It is filed as a "length cap" item, but the real finding inside it is that **`src/app/api/characters/create/route.ts` has NO zod body schema at all** — it `JSON.parse`s `payload` into a `Partial<CharacterCardInput>`. That is a live CLAUDE.md **rule-6 boundary violation**, not a cosmetic cap. The route gains a real schema; the cap is one field on it. (The sibling half — `ChatRequestSchema.message` — was closed by `11.21`; take its shared `MAX_MESSAGE_CHARS` from `src/lib/text-limits.ts`, do not type a new literal.) |
| **Agent-run (DB-free)** | `11.18` must run `npm run check:catalog` green on the live catalog **and** demonstrate it exits 1 on a deliberately bad window. `11.20` extends `scripts/validators-tests.ts` with the OVER-cap path on each source. |
| **Gate (DB-backed, serial)** | `check:catalog`, `test:billing:catalog`, `test:validators`, `test:character-store`, `test:character-edit`, `test:settings-admin`, `test:memory`, `test:memory:cogate`, `test:token-clamp`, `test:composer-degradation`, `test:context-budget`, `test:message-cap:e2e` |
| **Stop conditions** | `11.18` must **not** auto-clamp the declared window at runtime — that hides the misconfiguration it exists to surface; fail loud at deploy, advise in the UI, leave runtime alone. `11.20`'s caps must **not** be tight enough to substitute for the compose-time clamps ("is this input insane?" vs "does this fit THIS model?"); an agent that removes a clamp because it added a cap has failed the item. `11.23` must not touch the composer. **No item in this batch may edit `scripts/prompt-composer-degradation-tests.ts` or `scripts/token-clamp-tests.ts`** — they are the golden suites for `11.21`/`11.22` and must pass **unchanged**. |
| **Expected conflict** | `11.18` and `11.19` may both touch `src/lib/validators.ts` (different schemas). Trivial merge; keep both. |

---

**BATCH 6** — *the structural one. 1 subagent, 2 commits.*

| | |
|---|---|
| **Items** | `11.16` — decompose `compose()`, **then** its follow-on commit (close the accounting loop) |
| **Prerequisites** | **Batch 5's `11.19` merged.** Not a semantic dependency — a file-contention one (⇄): `11.19` threads the trim counters out through `api/chat/route.ts` and may touch `prompt-composer.ts` to name *which* sources were cut, and `11.16` is a whole-file move of that same file. Landing them concurrently is a guaranteed conflict in the worst possible diff (a move diff hides a behaviour change). |
| **Read the AMENDED prompt, not the original** | §11.16 now carries three things the first version lacked: the **source-guard trap** (`scripts/context-budget-tests.ts` greps the composer's source TEXT at `:136-138`, `:186-189`, `:243-246` — re-point each guard at the file that now owns the line and keep it as strict; that mandatory test edit is **not** the forbidden kind), a **keep-it-one-file** instruction, and the **follow-on commit** below. |
| **Why this is no longer a P3** | The audit rated `11.16` a readability refactor. Its follow-on — **re-measure the assembled prompt instead of trusting three separate predictive accounting formulas** — is the structural fix for a bug class that has now bitten **five times in five places** (§11.3, §11.21, §11.22 a/b/c). Everything shipped this week was a per-source patch. This is the one that makes a sixth instance impossible rather than merely findable. |
| **Two commits, never one** | Commit 1 = the pure move (ZERO behaviour change; `test:composer-degradation` and `test:token-clamp` must produce **zero output diff**). Commit 2 = closing the loop (a behaviour change, with its own tests). Bundling them hides the behaviour change inside a move diff — the exact review failure the item exists to avoid. |
| **Gate (DB-backed, serial)** | `test:composer-degradation`, `test:token-clamp`, `test:context-budget`, `test:context-budget:e2e`, `test:realchat`, `test:memory`, `test:message-cap:e2e` |
| **Stop conditions** | Commit 1 is pure decomposition. **Every `11.3`/`11.21`/`11.22` assertion must still pass UNCHANGED.** An agent that edits a behavioural assertion to make its refactor pass has failed the item — re-pointing a source-text drift guard at a moved file is the ONE permitted test edit, and it must stay equally strict. |

---

**Never dispatch:** `11.10b` (card-schema consolidation — premise refuted, §6.3), `11.17` (split
`char-catalog.ts` — §5.5), and the `maybeExtractEntities`/`extractEntities` rewrite (§4.2/§4.3). These are
recommendations *against* work, and they are as load-bearing as the rest of the document.
