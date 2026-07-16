# Dependency Upgrade Plan

_Last updated: 2026-06-24_

The project's dependencies are significantly outdated, and several updates carry
architectural changes and deprecated-method removals. This document is the
practical, sequenced plan for getting current **without** conflating breakages.

## Footprint (why the order is what it is)

A scan of `src/` shows how much surface area each major upgrade actually touches:

| Concern | Surface area | Notes |
|---|---|---|
| **AI SDK** (`ai`, `@ai-sdk/*`, `@openrouter/ai-sdk-provider`) | **1 file** | Isolated to `src/lib/inference/provider.ts` |
| **React / Next** | **69 files** | Broadest blast radius |
| **zod** | **30 files** | API route validators |
| **Stripe** | **11 files** | Billing path |
| **Tailwind** | config-based | `tailwind.config.ts` + `postcss.config.mjs` |
| **ESLint** | via `next lint` | Coupled to the Next major (`eslint-config-next`) |
| **transformers** (embedder) | **1 file** | `src/lib/embedder.ts` |

**No CI is configured.** The safety net is the ~30 manual `test:*` scripts +
`tsc --noEmit` + `next lint`. That means the gate below must be run by hand after
every step.

## Core principle

**One dependency (or one coupled cluster) per branch, per PR.** Never batch two
majors — when something breaks you won't know which one did it. Each step must end
**green on the same gate** before the next step begins.

### The gate (run after every step)

```bash
npx tsc --noEmit && npx next lint && \
  npm run test:inference && npm run test:billing && npm run test:validation
# Before merging anything in the AI / billing / validation path, run the full test:* set.
```

---

## Phase 0 — Establish the baseline (once, first)

Confirm the gate is **green today** on `main` before changing anything. If tests
already fail, fix that first — otherwise breakage can't be attributed.

```bash
git tag pre-upgrade-baseline
```

- [x] Gate is green on a clean tree _(2026-06-24: tsc + lint clean; test:inference / test:validation pass; in-process billing suites 20/20. Billing HTTP e2e leg @ :3100 not run — needs live server.)_
- [x] Baseline tagged _(`pre-upgrade-baseline`)_

---

## Phase 1 — Safe in-range batch (1 PR, ~30 min)

Everything already within the declared semver range; near-zero risk.

```bash
npm update
# picks up: @sentry/nextjs, autoprefixer, better-auth, pg, posthog-js,
#           resend, js-yaml(4.x), @types/node(22.x), @types/react(18.x)
```

- [x] `npm update` _(2026-06-24, branch `chore/deps-phase1-safe-batch`, commit `f512a1934` — lockfile only, no source changes)_
- [x] Gate green → commit _(tsc + lint clean; inference/validation/all in-process billing suites pass)_ → PR _(pending)_

---

## Phase 2 — Isolated leaf majors (one PR each, cheap)

**Detailed, research-backed execution plan: [dependency-upgrades-phase-2.md](../../roadmap/engineering/dependency-upgrades-phase-2.md)**
(each bump researched against the actual call sites — concrete edits, verification, rollback).

Small blast radius. Recommended order is easiest-verifiable first, **typescript last**:

| # | Package | Current → Latest | Code changes | Verified finding |
|---|---|---|---|---|
| 1 | `@huggingface/transformers` | 3.8.1 → 4.2.0 | **none** | no embedding drift / no reindex (fp32 in Node both versions) |
| 2 | `sharp` | 0.33.5 → 0.35.2 | **none** | all our options unchanged; only check Docker glibc ≥2.26 |
| 3 | `lucide-react` | 0.460.0 → 1.21.0 | **2 files** | 3 icons renamed: AlertCircle→CircleAlert, CheckCircle2→CircleCheck, MoreVertical→EllipsisVertical |
| 4 | `js-yaml` | 4.2.0 → 5.1.0 | **1 import + del .d.ts** | v5 dropped ESM default export → namespace import; delete `src/types/js-yaml.d.ts` |
| 5 | `typescript` | 5.9.3 → 6.0.3 | **tsconfig** | required `types:["node"]`; remove deprecated `baseUrl`; budget a few new errors |

- [ ] 2.1 transformers
- [ ] 2.2 sharp
- [ ] 2.3 lucide-react
- [ ] 2.4 js-yaml
- [ ] 2.5 typescript

---

## Phase 3 — AI SDK cluster (1 PR — architectural, but contained)

All four move together (core + providers must share majors), but the only file
that changes is `src/lib/inference/provider.ts`.

```bash
npm i ai@6 @ai-sdk/openai@3 @ai-sdk/anthropic@3 @openrouter/ai-sdk-provider@2
```

Known v4 → v5/v6 breaking changes to expect in `provider.ts`:

- `LanguageModelV1` → `LanguageModelV2` (imported type)
- `CoreMessage` → `ModelMessage` (renamed)
- `streamText` result shape + stream-part protocol changed — **this is the
  sensitive part** because a custom **stream pump** is built on top of it.

> **Read the official AI SDK v5/v6 migration guide before editing** — don't work
> from memory on exact signatures.

Verification (this path is fully end-to-end testable):

- [ ] `npm run test:inference`
- [ ] `npm run test:pump`
- [ ] `npm run test:realchat`

Highest **value** upgrade — inference is the product core.

---

## Phase 4 — zod 4 (1 PR, 30 files)

Spread across all API route validators. zod 4 changed:

- `.email()` / `.url()` → top-level `z.email()` / `z.url()`
- error-customization API
- some inference internals

Mechanical but wide — consider doing it file-group by file-group within the branch.

- [ ] `npm i zod@4`
- [ ] `npm run test:validation` + `tsc` (hard pass)

---

## Phase 5 — Stripe 22 (1 PR, 11 files) ✅ DONE (2026-06-24)

Stripe SDK majors pin a new API version.

- [x] Bump SDK 18 → 22.2.3; update the `apiVersion` string (`2025-08-27.basil` → `2026-05-27.dahlia`) in `src/lib/billing/stripe.ts` + `scripts/billing-tests.mjs`
- [x] Read the changelog for the pinned-version param delta — v19–v22 breaking changes (ES6 class, decimal_string→Decimal, V2 parse rename) don't touch our surface (Checkout.Session/Charge/Dispute/Event, `constructEvent`); `amount_total`/`amount_refunded`/`dispute.amount` are plain `number`, not decimal_string
- [x] `npm run test:billing:*` (pricing 22, wallet 34, reconcile 20 — all pass) + webhook signature/verify/credit/idempotency verified end-to-end against the v22 SDK; `tsc --noEmit` + lint clean
- No client-side `@stripe/stripe-js` to bump (hosted Checkout redirect)

---

## Phase 6 — Tailwind 4 (1 PR)

Config-format rewrite (`tailwind.config.ts` + `postcss.config.mjs` →
CSS-first `@theme`). Pair with `tailwind-merge` 3 (must match major).

```bash
npx @tailwindcss/upgrade
```

- [ ] Run upgrade tool
- [ ] Bump `tailwind-merge` to 3.x
- [ ] **Visual verification** — `tsc` won't catch styling regressions (`/design-review` or `/browse`)

---

## Phase 7 — React 19 + Next 16 (last — biggest, highest-surface)

The whole cluster moves together: `react`, `react-dom`, `@types/react`(19),
`@types/react-dom`(19), `next`@16, `eslint-config-next`@16, and `eslint`@10
(flat config) rides along here.

```bash
npx codemod@latest react/19/migration-recipe
npx @next/codemod@canary upgrade latest
```

69 component files, but most changes are codemod-able (ref-as-prop, `use()` hook,
removed APIs). Goes **last** so every other migration is verified on the stable
React 18 base first and can't confound this one.

- [ ] React 19 codemod
- [ ] Next 16 codemod
- [ ] ESLint 10 flat config
- [ ] Full `test:*` suite + visual pass

---

## Sequencing rationale

1. **Safe-first** clears noise and builds confidence.
2. **Leaf libs** are quick, isolated wins.
3. **AI SDK** is high-value but contained to one well-tested file.
4. **zod / Stripe** are wide but mechanical and test-backed.
5. **Tailwind** needs a visual gate, so it stands alone.
6. **React / Next** is high-risk + high-surface, so it goes last when everything
   else is already settled.
