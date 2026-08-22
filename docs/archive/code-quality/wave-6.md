# Code Quality — Wave 6 (test harness + finish line)

> **ARCHIVED 2026-08-22 — 2 of 3 items done, residue folded into the live backlog.**
> W6-1's vitest+RTL harness exists (77 `src/**/*.test.ts(x)` files, incl. all four
> named hook targets); W6-2 hit eslint 0/0; W6-3's `apiSend` migration (93 files) and
> zod boundary landed. Still open — and tracked in `docs/BACKLOG.md` /
> `../../roadmap/engineering/testing-strategy.md` — Playwright E2E, and one client
> `.json() as` straggler (`src/components/memory-backfill-panel.tsx`).

Waves 0–5 of the [code-quality improvement plan](./improvement-plan.md)
cleared the audit's structural debt — **god files 0, `useState` sprawl fixed, a shared
API-client/hook layer built, dead code 0, mixed-concern routes split**. What remains is the
safety net the audit never called out, plus two finish-line hygiene items. This is genuinely
open work that was never started; it lives here (rather than in the archive) so it stays
visible. Full per-task detail — verified site lists, acceptance gates, sequencing — is in the
archived plans:

- [improvement-plan.md `#wave-6`](./improvement-plan.md#wave-6--test-harness--finish-line--34-days--next)
  (the tasks + tracker)
- [wave-5.md](./wave-5.md) (the T-1 test-harness recommendation and the
  verified FE-10b cast inventory the items below carry forward)

Do **W6-1 first** — it makes W6-2 safe to attempt; W6-3 is incremental background work.

## W6-1 · Test harness (Vitest + RTL + MSW + Playwright)
The highest-leverage item left. Five waves of behavior-preserving refactors on a
**money-handling app** were verified only by `tsc`/`eslint` + manual review — there is no
automated component/behavior coverage (only `tsx` node scripts for pure logic). Add
`vitest` + `@testing-library/react` + `jsdom`/`happy-dom` + `msw` (mock `fetch`) +
`playwright`. First targets are the Wave 4 hooks carrying wire-contract/money logic —
`use-message-streaming` (FINAL_MARKER/ERROR_MARKER decode + rollback), `use-chat-messages`
(swipe invariants, optimistic + rollback), `use-connection-test`, `use-discover-filters`.
Playwright covers the fake-inference chat → debit → 402 path.

_(Note: some of this has since materialized — a Vitest React harness and per-hook tests now
exist; verify current state against `vitest.config.ts` + `src/**/*.test.ts` before scoping.
Playwright / k6 remain unbuilt — see [testing-strategy.md](../../roadmap/engineering/testing-strategy.md).)_

## W6-2 · eslint 47 → 0 (the React 19 `react-hooks` sweep) — _was FE-11_
Not just neatness: with `reactCompiler: true`, the 33 `set-state-in-effect` warnings can make
the compiler **bail out of memoizing** the components that re-render most. Per-rule triage —
refactor to derive-in-render / `key`-remount / event-handler, or keep a legitimate
external-sync effect with a precise annotated `eslint-disable`. Depends on W6-1 so the
refactors are verifiable. Done when `eslint .` reports **0 warnings** and every remaining
disable is annotated.

## W6-3 · Migrate the ~26 remaining response casts → `apiSend` + validators — _was FE-10b_
Low-urgency hygiene. ~16 simple `as { error?: string }` write-actions become `apiSend` (the
cast disappears; catch `ApiError`); ~10 complex bodies get tolerant zod schemas in
`validators.ts`. Verified site list in [wave-5.md](./wave-5.md) (FE-10b).
Best done while already touching each file. Done when no client `await res.json() … as` casts
remain.

## De-scoped (don't do unless a concrete trigger appears)
FE-12 chat-picker prefetch, FE-8c (`<ResponsiveGrid>`/`<FormActions>`), the BE-7 analytics tail,
BE-10 (`prompt-composer.compose()` split), `character-actions` boolean props, and a unified
`config.ts` were all consciously deferred as marginal. See the archived plan's "De-scoped"
section — the codebase is already structurally sound; don't keep polishing.
