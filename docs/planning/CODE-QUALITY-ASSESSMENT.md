# Code Quality Assessment & Action Plan

**Date:** 2026-06-24
**Scope:** ~40k lines across 278 TS/TSX files in `src/`, plus ~6.9k lines of test/ops scripts.
**Method:** Direct tooling survey + three parallel deep-dive reviews (architecture, testing, error-handling/security). Findings are sampled from representative files, not an exhaustive audit — treat file-specific claims as strong indicators.

---

## Overall verdict: ~7.5 / 10

The code itself is better than the process around it. Disciplined, security-conscious engineering with strong taste — held back mainly by missing CI/test-gate infrastructure and patterns that are built but only half-adopted. Close those gaps and this is comfortably an 8.5.

| Dimension | Rating | One-line |
|---|---|---|
| Architecture & consistency | 7 / 10 | Clean layering & schema; abstractions built but half-adopted |
| Testing | 6.5 / 10 | Excellent test *content*; no CI, no aggregate runner, coverage holes |
| Error handling / security / robustness | 8 / 10 | Defense-in-depth; two bounded, known risks |

---

## Strengths (preserve these)

- **Type discipline is exceptional.** `strict: true`; across ~40k lines: **zero `: any`, zero `@ts-ignore`, zero TODO/FIXME, zero empty catch blocks**.
- **The hard parts are correct.** Billing wallet (`src/lib/billing/wallet.ts`): every mutation under `SELECT … FOR UPDATE`, append-only ledger, idempotency on `(source, ref_id)`, verifiable balance invariant, pre-flight reserve gate → double-spend and unbounded-negative-balance are structurally impossible. Tests exercise *real concurrency races*.
- **Defense-in-depth security (8/10).** Airtight upstream-error sanitization (`src/lib/upstream-error.ts`; secrets redacted in logs; mid-stream provider errors travel as typed `ERROR_MARKER`, never as character dialogue), AES-256-GCM at rest for BYOK keys, write-only `proxyPassword`, path-traversal guards on avatars, markdown via `rehype-sanitize` with a custom schema.
- **Clean layering.** Thin routes → `src/lib`; `userId` flows from one source (`requireUserIdApi`) threaded explicitly. Drizzle schema is one-file-per-domain with correct CASCADE chains and partial indexes.
- **Test content is high-quality** where it exists: behavioral assertions, concurrency races, semantic-recall ranking, `ctid` checks proving O(1) appends. Good mock-LLM seam (`CHAR_FAKE_INFERENCE`) bills for real with zero spend.

---

## Action items (prioritized)

Suggested order: **#1 → #2 → #4 (zod) → #3 → #4 (reconciliation, before scale)**.
#1 is the net that makes the rest safe to do.

### Priority 1 — Add CI + aggregate test runner  `[highest leverage]`
**Effort:** ~1 day · **Risk:** low

The problem: ~25 good `test:*` suites only run when manually invoked. No `.github/` workflow, no `npm test`, no `tsc --noEmit` script — typechecking only happens via `next build`. The existing quality is guarded only by the author's care; nothing catches a regression on `main`.

- [ ] Add `npm run typecheck` → `tsc --noEmit`.
- [ ] Add `npm test` (or `test:all`) chaining the existing `test:*` suites.
- [ ] Add a GitHub Action (`.github/workflows/ci.yml`) running `typecheck`, `next lint`, and the test suites on push/PR.
- [ ] Wire a Postgres service container into CI (suites already support `ensureDatabaseUrl()` + loud `⊘ SKIP` when DB absent).

### Priority 2 — Finish adopting `withUser` + `readJsonBody`
**Effort:** ~0.5 day (mechanical) · **Risk:** low (do after #1)

The problem: the right abstractions exist but are half-used.
- `withUser` HOF (centralizes the `requireUserIdApi()` + 401 block) is used by **1 of 47 routes**; 46 hand-roll it.
- `readJsonBody(req, Schema)` is used by 15 routes; 13 hand-roll `await req.json()` + bespoke try/catch.

Inconsistency is a safety risk: a copy eventually drifts (forgets the 401, skips validation, leaks a parse error). A single chokepoint makes auth/validation provably uniform.

- [ ] Migrate all `src/app/api/*/route.ts` handlers to `withUser`.
- [ ] Migrate hand-rolled body parsing to `readJsonBody` + a zod schema.
- [ ] Confirm green via the suites from #1.

### Priority 3 — Extract the chat stream pump out of `chat/route.ts`
**Effort:** ~2–3 days · **Risk:** medium (hot path — needs #1 in place first)

The problem: `src/app/api/chat/route.ts` (1026 lines) does auth, rate-limit, NSFW gate, summarization, vector recall, reserve gate, failover loop, and a ~250-line inline `ReadableStream.start` that parses SSE + persists messages + settles billing in one `finally`. The client (`src/app/chat/[id]/chat-panel.tsx`, 1234 lines) **reimplements** the same `FINAL_MARKER`/`ERROR_MARKER` decoding — protocol defined in two places.

This is the riskiest, least-isolated code in the app, and where the settle bug (#4) lives.

- [ ] Move the stream pump + usage capture + settle into a focused `src/lib/inference` module.
- [ ] Define the SSE marker protocol once; import on both server and `chat-panel`.
- [ ] Add isolated tests for the extracted pump.

### Priority 4 — Wallet-settle reconciliation + zod on remaining mutating routes
**Effort:** zod ~0.5 day; reconciliation ~1 day · **Risk:** low

Two distinct hardening items:

- [ ] **zod on admin/connection routes** — `settings` PUT, `admin/billing`, `admin/users`, `connection/key` validate by hand; bounds like `amountUsd` / `expiresInDays` aren't schema-enforced. Admin-gated so low severity; mostly closed by #2.
- [ ] **Settle reconciliation (before scale)** — settle runs fire-and-forget with a swallowed `.catch` (`route.ts:993`). A DB hiccup *after* the stream closes = an unbilled turn (idempotent & re-settleable, but nothing retries it → lost revenue). Add a sweep job that finds never-settled holds and retries. Same pattern for the summary `debitWallet` (`route.ts:446`).

---

## Known risks (documented, bounded — not blockers)

1. **Fire-and-forget settle** (`route.ts:993`) — revenue leak under post-stream DB failure, not user harm. Addressed by P4 reconciliation.
2. **Redirect-following SSRF gap** — `ssrf.ts` blocks RFC1918/loopback *literals* on URL import, but `fetch(..., { redirect: "follow" })` (`import.ts:188`) doesn't re-check redirect targets (public host 302→`169.254.169.254` passes). Narrow cloud-metadata-exfil surface, distinct from the *intentional* local-model SSRF exemption.
3. **Stale DDL** — `src/lib/chats.ts:73–133` still carries `CREATE TABLE IF NOT EXISTS` / `ensureChatSchema()` though Drizzle migrations now own the schema (two sources of truth). Safe to delete.

## Coverage gaps (no dedicated tests)

`prompt-composer.ts`, `response-cleaner.ts`, `card-sanitizer.ts`, `card-moderation.ts`, `providers.ts`, and the discover-ranking modules — all central, all touched only incidentally via e2e. No fast pure-function unit tests exist (everything needs a live DB). Consider after #1.

## Test reliability notes

- `scripts/e2e-full.mjs` uses `setTimeout(700)` to wait for async `settleTurn` → flaky under load.
- Fixed test user IDs (e.g. `audit-wallet-test-user`) → two concurrent runs collide.
- 22 test files reinvent the same `check()`/pass-fail counter despite `scripts/test-support.ts` existing — consolidate.
