# Char — project state & what to do next

**Written:** 2026-07-18 · **Status:** dated point-in-time snapshot (not standing truth) ·
**Method:** working tree + `git log` + roadmap/engineering docs cross-checked against the
memory index and spot-verified against source. Supersedes
[`project-state-2026-07-15.md`](project-state-2026-07-15.md) — only the delta since then
is re-verified in detail.

This is a decision aid: (1) what shipped since the last snapshot, (2) what is sitting
uncommitted right now, (3) the open frontier in order, (4) the decisions that gate it.

---

## TL;DR

- **Every long-running program is now closed**: the quality-remediation program
  (07-15), the code-fragility audit, ST decoupling, the memory chain **P0–P5 including
  P1+P2 scene-state (07-16)**, and the **prompt-management project v1, all 6 iterations
  including self-hosted Langfuse (07-17/18)**.
- The working tree holds one **complete, uncommitted resource-leak hardening pass**
  (14 files, tests included). Landing it is the literal next action.
- The 07-15 snapshot's fork (P2 depth vs P6 revenue) is **half-resolved**: P2 shipped.
  The remaining fork is **P6 subscription tiers (revenue)** vs **finishing GEN-2, the
  AI-assisted character creator** — and GEN-2's text half is quietly ~60 % built,
  because the generate-wand work (07-17/18) delivered exactly the metered server-side
  text-generation spine GEN-2 was waiting on.
- Two cheap queued owner actions exist: the `memoryCombinedPass` A/B probe and
  retiring the transitional `PUBLIC_LIBRARY_USER_ID` env var.

---

## 1. Shipped since the 07-15 snapshot — do **not** re-propose

| Feature | Shipped | Evidence |
|---|---|---|
| **P1 + P2 — scene-state / presence** (the 07-15 fork's "depth" arm) | 2026-07-16 | `chat_scene_state` (migration 0016), scene ride-along in `src/lib/entity-extraction/`, `composer.scene` + `ABSENCE_DIRECTIVE`; `test:memory` scenario T |
| **Hard 18+-only platform** | 2026-07-16 | birthdate floor at every write path, minor lockout → `/eighteen-plus`, per-visit ConsentGate; NSFW gating deleted |
| **Prompt-management iterations 2–6** (metered `runTask` spine, generate-wand UI, `/admin/prompts`, retention + funnel analytics, Langfuse platform) | 2026-07-17/18 | `src/lib/prompts/` (tasks, platform, admin-prompts), migrations 0017/0018, `test:task-exec` / `test:prompt-admin` / `test:langfuse` |
| **Six character-form generate-wands** + live reliability suite | 2026-07-17/18 | `generate-wand.tsx`, task registry entries; commits `e84892bf8`…`46a486fd6` |
| **Discover catalog decouple** | 2026-07-17 | `published_character` catalog (migration 0019) replaces the `PUBLIC_LIBRARY_USER_ID` pseudo-user; `test:public-library-native` |

Everything in the 07-15 snapshot's shipped table still stands.

---

## 2. In the working tree right now (uncommitted, verified complete)

One coherent **resource-leak hardening pass** — no TODOs, every new test references
real exported symbols:

- **`sweepMap()`** helper in `src/lib/utils.ts` (+ new `src/lib/utils.test.ts`)
  bounding module-level per-user `Map`s in `src/lib/auth/presence.ts`,
  `src/lib/billing/notify.ts`, `src/lib/chat/chat-stats.ts`, and
  `src/app/api/billing/topup/create/route.ts`.
- **undici body-drain fixes** (socket release on abandoned responses):
  `src/lib/ssrf.ts` (+ test) and `src/lib/connection/model-capabilities.ts`.
- **25 MB streaming cap on URL card imports**: shared `MAX_IMPORT_BYTES` +
  `readBodyCapped()` in `src/lib/characters/import.ts`, reused by
  `src/app/api/import/upload/route.ts`; three stubbed-fetch checks in
  `scripts/import-native-tests.ts` (closes an unbounded-memory hole on
  user-supplied import URLs).
- **HMR guard** in `src/instrumentation.ts` (no stacked background loops on dev
  reload) and **balance-poll cleanup on unmount** in
  `src/app/(app)/settings/billing/billing-form.tsx`.

**Next action:** `npx tsc --noEmit` + `npm run lint` + `npm test` + the
import-native suite, then commit (git-committer). ~Half a day including verification.

---

## 3. Cheap queued owner actions (do before the next big build)

1. **`memoryCombinedPass` A/B** — the flag ships OFF pending the operator running
   `npm run probe:combined-memory` and confirming no summary-quality loss
   ([`memory-cost-and-combined-pass.md`](../../operations/memory-cost-and-combined-pass.md)).
   Roughly halves memory-maintenance COGS if it passes. Small and self-contained.
2. **Retire `PUBLIC_LIBRARY_USER_ID`** — documented as transitional since the
   Discover catalog decouple; removal is the implied follow-up of that commit stream.

---

## 4. The open frontier, in recommended order

### 4.1 Finish GEN-2 — AI-assisted character creator (the track already in motion)

The key finding of this snapshot: [`roadmap.md`](../../roadmap/roadmap.md) GEN-2 says it
"needs a small server-side text-generation helper — none exists today." **That is no
longer true.** The prompt-task spine (`runTask`: entitlement → reserve → claim →
call-with-fallback → settle) plus the six per-field wands *are* that helper, live and
metered. What remains for GEN-2's text portion:

- The whole-character **"describe it → I'll build it"** flow (vs today's per-field wands)
- Generated **lorebook entries** and first message as part of that flow
- Open decision #8 (classic keyword entries vs "Memory" entity shape)
- The **avatar step stays blocked on GEN-0** — ship text-only first, exactly as the
  roadmap prescribes

Rationale for doing this next: momentum, all infrastructure freshly shipped, and it is
the smallest distance to a user-visible feature.

### 4.2 Playwright / Wave-6 test harness — before touching billing

[`testing-strategy.md`](../../roadmap/engineering/testing-strategy.md) calls Playwright
E2E "highest priority"; [`code-quality-wave-6.md`](../code-quality/wave-6.md)
also carries eslint 47→0 and the ~26 remaining response casts → validators. Doing the
E2E harness **before P6** means the subscription work lands with browser-level
coverage of the money paths.

### 4.3 P6 subscription tiers → P7 privacy pack (the monetization chain)

- **P6**: Stripe subscription rail alongside the µUSD wallet, tier data model,
  subscription gates (P0 made a tier ≈ one number: the context window). Design:
  [`pricing.md`](../../roadmap/monetization/pricing.md) +
  [`tier-subscription-planning.md`](../../roadmap/monetization/tier-subscription-planning.md).
  **Gated on decisions #2 and #4** (below) — validate COGS from `char-models.yaml` ×
  `stats:threads` and conversion from `/admin/analytics` first.
- **P7**: depends on P6 (add-on plumbing). The `current-user.ts` FUTURE-privacy hook
  and the planned 2FA-required cohort are already in place. Decision #3 pending.

### 4.4 Generative image track (parallel; internal order fixed)

- **GEN-0 — image storage + moderation**: CSAM hash-match + classifier is a **hard
  launch blocker** for any generated image reaching a user. The design exists
  ([`image-storage-and-moderation.md`](../../roadmap/image-storage-and-moderation.md)) —
  execute it, don't redesign. Needs decision #7.
- **GEN-1 — in-app image generation**: productize the `scripts/` pipeline
  (promptgen → novita-image → image-director); order portraits → scene → per-message.
  Decision #6 can be made at build time. Then GEN-2's avatar step unblocks.

### 4.5 Remaining engineering backlog (interleave)

| Item | Doc | Note |
|---|---|---|
| SSRF `request-filtering-agent` migration | [`ssrf-request-filtering-agent-migration.md`](../../roadmap/engineering/ssrf-request-filtering-agent-migration.md) | Closes fragility residual #27 (rebinding TOCTOU); natural companion to §2's ssrf work |
| Zod on remaining mutating routes | [`wallet-reconciliation-and-zod.md`](../code-quality/priority-4-wallet-reconciliation-and-zod.md) Part B | Part A appears **superseded** by fragility #22/#23 (settle anchor + sweep) — verify, then mark the doc |
| Dependency upgrades phase 2 | [`dependency-upgrades-phase-2.md`](../../roadmap/engineering/dependency-upgrades-phase-2.md) | Isolated leaf majors (sharp, transformers, lucide, js-yaml, TS 6) |

### 4.6 Anytime fillers & later

- **Anytime, no dependencies:** character **library search** (chat search exists;
  the library has none); **PNG v3 card export** for owners.
- **Later:** **P8 group / narrator mode** — needs its own design doc first (P2
  dependency now satisfied). ST-parity gaps
  ([`st-feature-gaps.md`](../../roadmap/sillytavern-parity/st-feature-gaps.md)) remain a
  wishlist, not a dependency.

---

## 5. Consciously deferred — leave alone unless triggered

- Fragility residuals **#6** (hand-rolled `parseVerdict`), **#7** (single
  `MAX_STOP_STRINGS`), **#13** (BYOK family-regex caps), **#27** (until §4.5's SSRF
  migration). Residual **#5** (DB-backed prompt overrides) was **subsequently built**
  by the prompt-management project — effectively closed.
- Scene-state §4.1 active-scene pointer + write-back-on-exit (out of P2's scope).
- Prompt-management expansions **E1–E8** (each trigger-gated; none triggered) and
  **R17** boot-time incompatible-active-prompt detection.
- Character revisions **Phase 2** named revisions — "only if users ask"
  ([`character-editing-and-revisions.md`](../../roadmap/character-editing-and-revisions.md)).

---

## 6. Open manager decisions (they gate the plan, not the code)

From [`roadmap.md`](../../roadmap/roadmap.md) — status as of this snapshot:

1. **Extraction cadence** — *settled*: per-turn by default, exposed as a setting.
2. **Tier numbers & launch A/B** (P6) — open. **Gates P6.**
3. **Incognito's home** (P7) — open.
4. **Memory cost ownership** (P3/P6) — open; refusal-as-COGS sub-decision settled. **Gates P6.**
5. **Generation cost ownership** (GEN-1/2) — open. **Gates the GEN track.**
6. **Image consistency mechanism** (GEN-1) — open; decidable at build time.
7. **Production image provider + CSAM vendor** (GEN-0/1) — open. **Gates GEN-0.**
8. **Generated-lorebook shape** (GEN-2) — open. **Gates GEN-2's lorebook step** (text
   flow can start without it by scoping lorebook output last).

---

## 7. Recommended sequence (one list)

1. **Land the leak-hardening pass** (§2) — verify + commit. Half a day.
2. **Run the `memoryCombinedPass` A/B; retire `PUBLIC_LIBRARY_USER_ID`** (§3). Small.
3. **Finish GEN-2's text creator** (§4.1) — momentum + freshest infra; decide #8 or
   scope lorebook output last.
4. **Playwright harness** (§4.2) — before billing work.
5. **P6 tiers → P7 privacy** (§4.3) — once decisions #2/#4 are made from analytics data.
6. **GEN-0 moderation → GEN-1 images → GEN-2 avatar** (§4.4) — once #5/#7 are made.
7. Interleave §4.5 backlog; slot in §4.6 fillers anytime; P8 gets a design doc when
   its prerequisites' turn comes.

**The one decision genuinely worth deliberating now:** the order of 3 vs 5 — finish
the creator (engagement/creation) or start charging (P6). Everything else is either
"just do it" or gated behind a named decision.
