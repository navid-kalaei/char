# Char — project state & what to do next

**Written:** 2026-07-15 · **Method:** every claim below verified against source in this
repo (not just the docs). Where a doc and the code disagreed, the code wins and the
disagreement is noted.

This is a decision aid. It has three parts: (1) what's shipped, (2) what's open, (3) a
recommended sequence with the one real fork called out.

---

## TL;DR

- The **core product is built**: the memory engine's foundation (budget allocator →
  entity store → Memory panel) is shipped and verified in code.
- **The quality-remediation program is complete** — the last batch (`§11.16`) shipped
  2026-07-15. The remaining unambiguous ~1-day win is making the continuity reminder
  presence-aware (P1).
- **The real decision is a fork**, and it's a business call, not a technical one:
  **P2 scene-state** (deepen retention) vs **P6 subscription tiers** (start charging).
  Both are greenfield from a solid base — neither exists in code yet.
- Codebase health is genuinely high (type-safe, heavily tested). The project is past
  "build the engine" and into "monetize it or deepen it."

---

## 1. Verified shipped — do **not** re-propose

Each row was confirmed by locating the actual file/table in source.

| Feature | Verification (in code) |
|---|---|
| **P0 — model-aware context budget allocator** | `src/lib/prompts/context-budget.ts` exists; recomputed per turn. |
| **P3 — self-writing entity store** | `chat_memory_entity` table (`src/db/schema/chat-memory.ts`) + `src/lib/entity-extraction/` (now 6 pure modules — see note below). |
| **P4 — Memory panel** | `src/components/memory-drawer.tsx`. |
| **Billing (wallet)** | Prepaid µUSD wallet + Stripe **one-time top-ups**. `src/lib/billing/stripe.ts:2` states explicitly: *"NOT subscription-shaped; our model is one-time."* |
| **Also shipped** (per roadmap, not re-verified here) | 2FA, analytics Phase 0, connection profiles, Discover, mobile chat UX, onboarding/age gate, backup/restore, error tracking. |

**Note — the `entity-extraction` split already happened.** The quality audit's §11.7
recommended splitting the 1,659-line `entity-extraction.ts` into pure modules. That is
**done**: it's now `schema / classification / parsing / budgeting / roster / index` under
`src/lib/entity-extraction/`.

---

## 2. Verified open — the frontier

Each row was confirmed **absent** in source (grep returned nothing, or the code shows the
un-upgraded form).

| Item | Verification | Character |
|---|---|---|
| **P1 — presence-aware continuity reminder** | `prompt-composer.ts:673` → `const continuityReminder = tmpl(CONTINUITY_REMINDER)` — still a **static template**, not conditional on who's present. | Same-day quick win. High felt-impact. De-risks P2. |
| **P2 — scene-state / presence object** | grep for scene-state / presence-gate → **zero hits**. Not built. | The roadmap's *"real architectural fix."* Kills both failure modes (unwanted reset **and** off-screen characters still replying). Unblocks P8 group mode. |
| **P6 — subscription tiers** | No subscription rail anywhere; billing is wallet-only **by design**. | Monetization. Now unblocked by P0 (a tier == one number: the context window). Two-rail model: subscription = memory, wallet = inference. |
| **P5 — entity → saved character promotion** | Depends on P3 (done); not built. | Smaller follow-on to the memory chain. |
| **P7 — Privacy Pack / Incognito** | Depends on P6. | Second revenue axis; sequences after tiers. |
| **P8 — group / narrator mode** | Depends on P2. | Large follow-on; deserves its own design doc. |
| **GEN track** (in-app image gen, AI character creator) | Still CLI-only in `scripts/` (`promptgen` → `novita-image` → `image-director`). | **GEN-0 CSAM moderation is a hard launch blocker** before any generated image reaches a user. Otherwise runs parallel to the memory chain. |

**Smaller independent wins** (no dependencies, slot in anytime): character **library
search** (chat search exists; library has none), **PNG card export** for owners.

---

## 3. Quality remediation — nearly closed

Source of truth: `docs/archive/reviews/quality-assessment-2026-07-13.md` (dated today). I spot-verified the shipped
items exist and the remaining item is genuinely still open.

**Verified shipped:**
- `src/lib/billing/margin-sql.ts` — §11.1, the dormant margin-formula money-bug fix.
- `src/lib/prompts/token-clamp.ts` — §11.22, the shared clamp module serving all five sites.
- The `entity-extraction` module split — §11.7.
- **Batch 6 (§11.16) — `src/lib/prompts/prompt-composer.ts`.** Decomposed into five exported
  stages (`selectLoreEntries` → `buildSystemParts` → `computeFixedTokens` →
  `selectHistoryWindow` → `assembleMessages`) threaded via a progressive state object, and the
  **accounting loop is closed** (commit `db53f64b2`): `assembleMessages` re-measures the assembled
  prompt and sheds oldest history to fit `inputBudget`, and `overflow` is decided by
  `computeOverflow(MustSendBlock)` — no longer three separate predictive formulas. A re-audit
  (2026-07-15) closed a sixth instance of the clamp/overflow bug class: the pre-flight probe's
  `overflow` was not invariant to the recalled-memory reserve, so a surviving droppable could make
  the memory-less probe spuriously 400 a sendable turn; fixed by measuring `overflow` over the
  non-droppable core only (`isDroppableSystemPart`). Pinned by `prompt-composer-degradation-tests.ts`
  §13 and the route ordering guard in `context-budget-tests.ts` (reject precedes summariser debit →
  reserve → network).

**Verified remaining — none.** The quality-remediation program is complete; every batch has shipped.

> **Caveat for reading the audit:** the audit's file paths are **stale** by design (it's a
> 2026-07-13 point-in-time doc). Everything moved in last week's `src/lib` domain-folder refactor
> (e.g. `src/lib/prompt-composer.ts` → `src/lib/prompts/prompt-composer.ts`, `entity-extraction.ts`
> → `entity-extraction/`). The *findings* are the record; the line numbers are not.

---

## 4. Recommended sequence

**Tier 1 — just do these (near-certain value):**

1. ~~**Close quality Batch 6 (§11.16)**~~ — ✅ **done 2026-07-15** (decompose `compose()` +
   close the accounting loop; a re-audit closed a sixth clamp/overflow instance). The quality
   program is now complete.
2. **P1 — presence-aware continuity reminder.** Same-day. Proves the P2 symptom before the
   big fix.

**Tier 2 — the real fork (a business call, not technical):**

The memory chain's foundation is complete, so the next big bet is one of:

- **P2 — scene-state / presence object** → deepen the core product. Last architectural
  piece of the memory chain; unblocks group mode. Choose this if **retention /
  word-of-mouth** is the bottleneck.
- **P6 — subscription tiers** → start charging. Unblocked because P0 made a tier "one
  number." Choose this if the goal is **revenue now**.

Both are greenfield from a solid, tested base — neither exists in code today. That's the
decision genuinely worth deliberating.

**Deferred until their prerequisites land:** P5 (needs P3 ✅ — could slot in), P7 (needs
P6), P8 (needs P2), GEN-1/2 (need GEN-0 moderation).

---

## 5. Overall health read

The project is in unusually good shape: 0 real `any`, `noUncheckedIndexedAccess` on, 49
`test:*` suites including cross-replica concurrency tests, lint-enforced fragility guards,
a row-locked idempotent wallet. It's past "build the engine" and into "monetize it or
deepen it." Resist churning the parts that are already right (wallet, isolation layer, auth
chokepoints) — the audit itself flags three items as *recommendations against work*.

**The one decision to make:** P2 (depth) vs P6 (revenue). Everything else is either
already-do-it (Tier 1) or gated behind a prerequisite.
