# Code Quality Improvement Plan

_Working playbook derived from [CODE-QUALITY-AUDIT.md](./CODE-QUALITY-AUDIT.md) (2026-06-24). The audit says **what** is wrong; this doc says **in what order, how, and how to know you're done**. Numbers re-verified against `refactor/drizzle-query-builder-crud` on 2026-06-24: file sizes exact, 69 `fetch()` across 27 components, ~55 lint warnings._

## How to use this document

- Work **wave by wave, top to bottom**. Waves are ordered by dependency and risk, not just by leverage — you can't cleanly decompose the god-components (Wave 4) until the shared hooks exist (Wave 3).
- Each task is a **single PR-sized unit** with its own acceptance criteria. Don't batch them; small atomic PRs keep the `/health` signal readable and make reverts cheap.
- **Every task ends at the same gate** (see below). A task isn't done until the gate is green.
- Check the box in the [Tracker](#tracker) when a task lands. Update the audit's signal-metrics table as files shrink.

### The verification gate (run after every task)

```bash
npx tsc --noEmit        # must stay 0 errors
npx eslint .            # 0 errors; warning count must not increase
npm run test:*          # the Postgres-backed suites the task touches
npx knip                # unused-export count must not increase
```

A refactor that is purely structural (moving code, no behavior change) should leave `tsc`/test counts **identical**. If a test breaks, the move wasn't behavior-preserving — stop and reconcile.

### Guiding principles

1. **Behavior-preserving first, redesign second.** Most of this is "move code into the right file." Resist the urge to also fix logic mid-move — separate PRs.
2. **Establish the pattern once, migrate incrementally.** The API-client and hook extractions are valuable the moment one caller uses them. Don't gate the PR on converting all 27 files.
3. **Leave a seam, not a framework.** Extract the abstraction the call sites actually share today — not a speculative one for callers that don't exist.
4. **Land the quick wins first** to clear the lint/dead-code noise so the gate is trustworthy for the structural work.

---

## Wave 0 — Quick wins (clear the noise) · ~half a day · ✅ COMPLETE

> **Status (2026-06-25):** Landed on `refactor/drizzle-query-builder-crud`. QW-1/3/4 done; QW-2 was already done (commit `e94d32fae`, the Next 16/React 19 upgrade). Gate green: lint warnings 55→50, knip unused exports → 0.

Do these first. They're near-zero risk, make the `/health` gate trustworthy, and build momentum. None depend on anything else.

### QW-1 · Delete the dead `eslint-disable` and fix the anonymous default export
- **Severity:** Low · **Effort:** 15 min · **Risk:** none
- **Where:** `src/lib/card-sanitizer.ts:63` (unused disable directive), plus the one `import/no-anonymous-default-export` site.
- **Do:** Remove the stale `// eslint-disable-next-line` at `card-sanitizer.ts:63`. Name the anonymous default export (`const x = …; export default x`).
- **Done when:** `eslint .` warning count drops by 2 and reports no unused-directive.

### QW-2 · Drop `forwardRef` in `button.tsx`
- **Severity:** Low · **Effort:** 20 min · **Risk:** low — `react19-no-forwardref`
- **Where:** `src/components/ui/button.tsx`.
- **Do:** React 19 passes `ref` as a normal prop. Remove the `forwardRef` wrapper; take `ref` as a prop. Grep callers for anything depending on `displayName`.
- **Done when:** `button.tsx` has no `forwardRef`; all button call sites still type-check.

### QW-3 · Add `knip.json` with real entry points
- **Severity:** Low · **Effort:** 1 hr · **Risk:** none — makes dead-code a real gate
- **Where:** repo root.
- **Do:** Create `knip.json` declaring Next.js entry points (`src/app/**/{page,layout,route,template,loading,error,not-found}.tsx`, `next.config.*`, `drizzle.config.*`, `src/instrumentation.ts`, the `scripts/*.mjs` CLIs). This silences the 2 false-positive "unused files" (`novita-mock.mjs`, `reset-password.mjs`) and the framework-entry noise.
- **Done when:** `knip` runs clean of framework false-positives; remaining unused exports are *real* candidates for QW-4.

### QW-4 · Prune the genuinely-unused exports
- **Severity:** Low · **Effort:** 1–2 hr · **Risk:** low · **Depends on:** QW-3
- **Where:** the ~58 exports + 28 types knip flags after QW-3 — e.g. `ReserveOk`/`ReserveBlocked` (`wallet.ts`), `ComposedMessage`/`Role` (`prompt-composer.ts`), `CardSummary`/`CharacterNote` (`characters.ts`).
- **Do:** For each, either delete it or downgrade `export` → module-private. Keep exports that are part of a deliberate public surface (note them in `knip.json`'s ignore).
- **Done when:** knip's unused-export count is at or near zero, and what remains is intentional.

> **Note:** the bulk of the ~55 lint warnings (`react-hooks/set-state-in-effect` ×36, `purity` ×6) are **not** quick wins — they clear as a by-product of Wave 3/4. Don't hand-patch them now; you'd redo the work.

---

## Wave 1 — Backend foundations (isolated, unblocks testing) · ~3–4 days · ✅ COMPLETE

> **Status (2026-06-25):** Landed on `refactor/drizzle-query-builder-crud`. BE-2/3/4/5/6 done, BE-1 skipped (verified no payoff), BE-7 core (the N+1) done with the 3 JS-grouping metrics deferred. Per-task detail + verified premise corrections in [WAVE-1-PLAN.md](./WAVE-1-PLAN.md). Gate green throughout: `tsc` 0 errors, `eslint` 0 errors / 50 warnings (baseline), `knip` clean, 12 PG suites green.

Backend god-files are lower-risk than the frontend ones (pure functions, no render lifecycle) and splitting them **unblocks unit-testing the money paths**. Extract the shared helpers first, then split the files that use them.

### BE-1 · Extract `withTx` transaction helper — ⏭️ SKIPPED
- **Severity:** Med · **Effort:** half a day · **Risk:** low
- **Where:** ~~identical `db.transaction(async (tx) => …)` in `chats.ts` (3×) and `wallet.ts` (6+×)~~. **Re-verified:** `chats.ts` has **2** (`persistChat`, `commitMessageChange`) and `wallet.ts` has **1** (already inside `withWalletLock`). Only 3 sites, not identical.
- **Decision:** Skipped. A generic `withTx(fn)` only wraps `db.transaction(fn)` with no dedup payoff; wallet's lone tx is already abstracted, and BE-4 absorbs the two `chats.ts` ones. Recorded per the "leave a seam, not a framework" principle.

### BE-2 · Extract upstream-error handling — ✅ DONE
- **Severity:** High · **Effort:** half a day · **Risk:** low
- **Where:** ~~`logUpstreamError` + `classifyUpstreamError` copy-pasted across the **5** proxy routes~~. **Re-verified:** only **2** routes (`api/chat`, `connection/test`) actually log→classify; `connection/key`, `connection/models`, `connection/oauth/openrouter` only `logUpstreamError` and return hardcoded text.
- **Done:** Added `handleUpstreamError(scope, status, body)` to `lib/upstream-error.ts` and converted the **4** sites that log+classify the same status+body (chat BYOK generate, chat mid-stream, connection/test status-listing, connection/test probe). Left as explicit log+classify: the chat failover loop (logs before the failover `continue`, classifies only on the terminal branch) and the connection/test JSON-error probe (logs the full envelope, classifies the inner message). `ERROR_MARKER` contract + sanitization unchanged. _(commit `f94daaaaa`)_

### BE-3 · Standardize row-mapping — ✅ DONE
- **Severity:** Med · **Effort:** half a day · **Risk:** low
- **Where:** hand-written row→object mapping in `usage-log.ts`, `admin-analytics.ts`, `chats.ts`, `lorebooks.ts`. (`chats.ts`/`lorebooks.ts` already mapped via `$inferSelect` — left as the model to follow.)
- **Done:** Added `src/db/coerce.ts` (`asStr`/`asStrOrNull`/`asNum`/`asNumOrNull`/`asNumOr0`/`asBool`/`asIso` + `reqNum`) for raw-`db.execute` rows. `usage-log.rowFrom` and `admin-analytics`'s `num` now use it; `reqNum` (BE-5's drift guard) lives here too. _(commit `38a8d8753`)_

### BE-4 · Split `chats.ts` + collapse the mutations — ✅ DONE
- **Severity:** High · **Effort:** 1–1.5 days · **Risk:** med · ~~**Depends on:** BE-1~~ (BE-1 skipped; no longer a dependency)
- **Where:** `src/lib/chats.ts` (1072 LOC, **17** mutators — not 11).
- **Done (two commits):**
  - **6a** `9947b8ce7` — `withLock`/`lockKey`/`POINTERS_KEY` → **`chat-locks.ts`**; throttled stats (`STATS_THROTTLE_MS`, scheduler, `computeUserChatStats`/`refreshUserChatStats`) → **`chat-stats.ts`**. chat-stats↔chats is a deliberate runtime-safe import cycle (cross-bindings used only inside function bodies). Dropped the now-unused `user` table import.
  - **6b** `7ff1d33e4` — `mutateChat(userId, chatId, fn)` captures the shared lock→read→throw-not-found prefix; the **11** message/metadata mutators became thin wrappers. Left hand-written by design: `setVectorIndexed` (no-ops on a missing chat) and the pointer/delete ops (`getOrCreateActiveChat`, `startNewChat`, `setActiveChat`, `deleteChat`, `deleteChatsForCharacter`).
  - Result: **1072 → 974 LOC**; chat-store / concurrency / chat-export / vectors suites green.

### BE-5 · Split `wallet.ts` (core + analytics) — ✅ DONE
- **Severity:** High · **Effort:** 1 day · **Risk:** med · ~~**Depends on:** BE-1~~ (BE-1 skipped)
- **Where:** `src/lib/billing/wallet.ts` (1030 LOC). _(Note: `getPlatformStats` uses plain `SUM(...) FILTER (...)` aggregates — no window functions, contrary to the earlier estimate.)_
- **Done:** Moved the read-only money dashboards — `getNegativeWallets`, `getClawbackEvents`, `getRiskCounts`, `getUserBreakdown`, `getPlatformStats` (+ their types) — into **`wallet-analytics.ts`** verbatim (raw `db.execute` only, so it needs just `{ db, sql, reqNum }`). `wallet.ts` keeps mutations, reserve/settle, per-user reads (`getBalance`/`getLedger`/`getLedgerStats`), and the `markClawbackReviewed` write. Importers (stats + risk routes) + test scripts re-pointed. **1030 → 679 LOC**; all billing + analytics suites green. _(commit `7afb73789`)_

### BE-6 · Ledger-kind constants — ✅ DONE
- **Severity:** Low · **Effort:** 30 min · **Risk:** low · **Do with:** BE-5
- **Where:** ledger-kind literals in `wallet.ts`.
- **Done:** Added `LEDGER_KIND` const with the `LedgerKind` union **derived from it** (single source of truth), used at the 4 JS-expression sites. The ~25 occurrences inside raw-SQL `FILTER (WHERE kind='debit')` predicates and type-position literals stay by design — a const can't substitute into query text, and writes are already type-checked through the union. Const is module-private (no external consumer). _(commit `ffb317617`)_

### BE-7 · Make `admin-analytics.ts` SQL-consistent — 🟡 CORE DONE (tail deferred)
- **Severity:** Med · **Effort:** 1 day · **Risk:** med — correctness + perf
- **Where:** `src/lib/admin-analytics.ts` (733).
- **Done (the priority — the N+1):** `chatRunStats` looped every user and loaded each one's full chat tree (N queries, scaling with user count). Replaced with **one bounded SQL query** over `chat_message` — per non-deleted chat (`chat_deleted` is a real junction table) with ≥2 messages, `(last message's at by seq) − (first by seq)`, positive only — the exact old rule. `userChatRuns` shares the same helper (now scoped in SQL). Dropped the dead `durationsOf` + `userIdsWithChats`. New `scripts/analytics-chatrun-tests.ts` (`npm run test:analytics-chatrun`) seeds known timestamps and asserts exact buckets/count/median/avg + exclusions + scoping + cap (17/17). _(commit `1319b0a2d`)_
- **Deferred (lower priority — single-query JS-grouping, NOT the N+1 class):** `modelPerCharacter`, `userChatModels`, `chatModelTimelines`. Each is one query then a JS `Map` reduce (memory/style, bounded query count), so they were left to keep this wave's correctness risk contained. See the follow-up note in [WAVE-1-PLAN.md](./WAVE-1-PLAN.md).

---

## Wave 2 — Slim `api/chat/route.ts` (the 6× outlier) · ~2 days · ✅ COMPLETE

> **Status (2026-06-25):** Landed on `refactor/drizzle-query-builder-crud`. BE-8 done in 5 atomic PRs; BE-9 skipped (verified indirection, no payoff) and BE-10 deferred (lowest-urgency, ST-parity prompt risk). Per-PR detail + verified premise corrections in [WAVE-2-PLAN.md](./WAVE-2-PLAN.md). Gate green throughout: `tsc` 0, `eslint` 0err/50warn, `knip` clean, in-process money suites + `test:e2e:full`/`test:e2e:smoke` 13/13 each.

### BE-8 · Decompose `api/chat/route.ts` (857 → thin orchestrator) — ✅ DONE
- **Severity:** High · **Effort:** 2 days · **Risk:** med-high (the money + streaming path) · **Depends on:** BE-2 ✅, BE-5 ✅
- **Premise correction:** the stream pump was **already** extracted (`pumpTurn` in `lib/inference/pump.ts`); only the POLICY closures + the upstream pipeline were inline. So BE-8 was orchestration-glue extraction, and reserve/failover/BYOK split into **two** modules, not one.
- **Done (5 PRs):**
  - **8a** `bd61d7fe0` — semantic recall → **`chat-memory.ts`** (`recallMemories`).
  - **8b** `41af538bf` — upstream resolution + failover + BYOK → **`chat-inference.ts`** (`resolveUpstream` + `isFailoverWorthy`). Also re-pointed `billing-catalog-routing-tests.ts` to import the real `isFailoverWorthy`, deleting the "kept in lockstep" copy; taught `ts-resolve-hook.mjs` to resolve barrel-directory imports.
  - **8c** `4cf345bac` — summarisation + summary debit → **`chat-summarisation.ts`** (`maybeSummarise`).
  - **8d** `2dd31f958` — reserve gate + settle math → **`chat-billing.ts`** (`reserveTurn` + `settleMeteredTurn`).
  - **8e** `7ccc94bdc` — parse/validate/auth/load preamble → **`prepare-chat-turn.ts`** (`prepareChatTurn`, discriminated-union result).
  - Result: **856 → 384 LOC**; money/memory/summarisation/inference independently importable. Did **not** reach a hard <300 — the residual ~85 LOC are the `pumpTurn` hook closures, kept in-route by design (extracting them = surgery on the FINAL_MARKER/ERROR_MARKER wiring for cosmetic gain). Validated end-to-end on the isolated fake-inference e2e (managed turn → ~$0.02 debit → ledger → 402 gate).

### BE-9 · flatten the `chat-sessions/[chatId]` PATCH cascade — ⏭️ SKIPPED
- **Severity:** Med · **Effort:** half a day · **Risk:** med
- **Where:** `chat-sessions/[chatId]` PATCH, an 8-branch if/else. **Re-verified:** the `connection/test` secret-write the parent plan cited is *already* a discrete commented step, not buried in validation — that half is moot.
- **Decision:** Skipped. As a pure single-op refactor the dispatch map is indirection with no functional gain (each branch has bespoke validation + purge semantics); the only real win — batched ops — is speculative and unused by the frontend. Recorded per "leave a seam, not a framework." Revisit only if batched PATCH ops become a real need.

### BE-10 · split `prompt-composer.ts` `compose()` — ⏭️ DEFERRED
- **Severity:** Med · **Effort:** 1 day · **Risk:** med
- **Where:** `compose()` (~151–632) does lorebook filtering + system-block assembly + budget calc + history trimming + depth injection in one pass.
- **Decision:** Deferred. Lowest-urgency item in the wave, touching the most load-bearing ST-parity prompt contract for cosmetic gain. Revisit with a golden-output (byte-identical `compose()`) assertion if/when `compose()` needs further change.

---

## Wave 3 — Frontend foundation (highest cross-cutting leverage) · ~3–4 days · ✅ COMPLETE

> **Status (2026-06-25):** Landed on `refactor/drizzle-query-builder-crud` in 4 PRs (FE-1a/1b/2/3). FE-4 deferred into FE-5. Per-PR detail + verified premise corrections (model-picker progressive-load, admin-user-actions control-flow, FE-3 decomposition) in [WAVE-3-PLAN.md](./WAVE-3-PLAN.md). Gate green throughout: `tsc` 0, `eslint` 0err/50→49warn, `knip` clean, new pure node-tests `test:validators` (13/13) + `test:url-search-state` (9/9). The 6 migrated callers still want a live `/browse` QA pass before the branch ships.
>
> **Execution plan:** [WAVE-3-PLAN.md](./WAVE-3-PLAN.md) (re-verified 2026-06-25). Decision locked: **SWR** backs the read hook. Key premise corrections there: proof migrations target non-god-component callers (`connection-form`/`chat-panel` fetches defer to Wave 4 to avoid double-touch); FE-3's "150 dup lines" is overstated (two tables use different load strategies — only ~60 LOC of param/debounce truly overlap); FE-4 is low-value (divergent save bodies) and recommended folded into FE-5; no React test harness exists, so verification = node-tests for pure pieces + `/browse` QA.

This is the audit's **#1 refactor** and the prerequisite for cleanly decomposing the god-components. Build the shared layer; migrate a few high-traffic callers to prove it; leave the rest as incremental follow-up.

### FE-1 · `lib/api-client.ts` + a fetch hook, backed by SWR-style dedup
- **Severity:** High · **Effort:** 2 days (foundation + first migrations) · **Risk:** low (additive)
- **Where:** 69 raw `fetch()` across 27 components, each re-hand-rolling headers + loading + error + `JSON.parse` + an unchecked cast (`as { ok?; models? }`).
- **Do:**
  1. `lib/api-client.ts` — typed wrapper: sets `Content-Type`, parses JSON, centralizes error shape, the one place to add auth headers/logging later.
  2. `lib/validators.ts` — zod schemas for response bodies; `api-client` validates at the boundary so callers stop casting.
  3. **Back the read hook with SWR (or a minimal dedup/cache hook), not a bare `useFetchState`.** Per the `client-swr-dedup` rule: today 14 components fetch in `useEffect` with no dedup/cache/revalidation, and only `usage-table.tsx` has a race guard (`reqId`). Centralizing plumbing without dedup leaves the perf problem on the table.
  4. Migrate 2–3 loud callers as proof (`model-picker-dialog`, `usage-table`, one admin table).
- **Done when:** `api-client` + validators + SWR-backed hook exist and are used by ≥3 components; those components no longer cast responses or hand-roll loading/error; a follow-up issue tracks converting the remaining ~24.
- **Decision needed:** SWR vs react-query vs a ~40-line in-house dedup/cache hook. Recommendation: **SWR** — smallest surface, matches the read-mostly pattern, no query-key ceremony. (Flag this to the user before committing a dependency.)

### FE-2 · `useAsyncAction(fn)` hook
- **Severity:** Med · **Effort:** half a day · **Risk:** low · **Depends on:** FE-1 (shares error shape)
- **Where:** busy/error/try-finally boilerplate repeated in `chat-panel`, `connection-form`, lorebook editor, admin forms.
- **Do:** `useAsyncAction` returns `{ run, busy, error }`, wrapping the mutation in try/finally with centralized error capture. This is the **write** counterpart to FE-1's read hook.
- **Done when:** the hook exists and replaces the boilerplate in ≥3 of those call sites.

### FE-3 · `useUrlSearchState` hook
- **Severity:** Med · **Effort:** half a day · **Risk:** low
- **Where:** URL-sync-with-debounce copy-pasted between `admin-users-table.tsx` (112–169) and `usage-table.tsx` (98–139) — ~150 dup lines.
- **Do:** Extract a hook that syncs filter/sort/page state to the URL query string with debounce. Fold in the `reqId` race-guard so both tables get race-safety.
- **Done when:** both tables use the hook; ~150 dup lines gone; URL round-trip behavior identical.

### FE-4 · `useInlineEdit` hook
- **Severity:** Low · **Effort:** half a day · **Risk:** low
- **Where:** `draft`/`open`/`busy`/`save`/`cancel` flow duplicated in `chat-panel.tsx` (520–544) and lorebook `editor.tsx` (210–260).
- **Do:** Extract `useInlineEdit({ initial, onSave })`. Useful immediately to both, and again inside Wave 4.
- **Done when:** both call sites use it.

---

## Wave 4 — Decompose the god-components · ~4–5 days · ✅ COMPLETE

> **Status (2026-06-25):** Landed on `refactor/drizzle-query-builder-crud`, merged to `main`. FE-5/6/7 all done in 12 atomic PRs. Per-PR detail + verified premise corrections in [WAVE-4-PLAN.md](./WAVE-4-PLAN.md). Results: `discover-browser` 767→369, `connection-form` 1039→533 (22→7 useState, 11→0 fetch), `chat-panel` 1210→461 (9→0 fetch). **God files (>1000 LOC): 2 → 0.** Gate green throughout: `tsc` 0, `eslint` 0err/49→47warn, `knip` clean. **Premise correction:** the "clears most of the 36 set-state-in-effect" claim was overstated — the three components held only 8 of 35; the rest is FE-11 (Wave 5) across ~24 files.

Now that the hooks exist, the three worst components break apart into hooks + presentational pieces. **This wave clears most of the 36 `react-hooks/set-state-in-effect` warnings as a by-product** — and with `reactCompiler: true`, fixing them lets the compiler actually memoize these components instead of bailing out.

### FE-5 · Decompose `chat-panel.tsx` (1210 → orchestrator + hooks)
- **Severity:** High · **Effort:** 2 days · **Risk:** med · **Depends on:** FE-1, FE-2, FE-4
- **Where:** `src/app/chat/[id]/chat-panel.tsx` (12 `useState`).
  - `streamReply()` ~100 lines (242–354) + protocol decoders called inline (289–334) → **`useMessageStreaming`**
  - four message-mutation handlers with inline fetch + rollback (391–479) → **`useChatMessages`** (built on FE-1/FE-2)
  - the inline-edit flow (520–544) → FE-4's `useInlineEdit`
  - per-message actions UI → **`<MessageActions>`** component
- **Do:** Extract streaming first (most self-contained), then message CRUD, then split the action UI. Preserve the `FINAL_MARKER`/`ERROR_MARKER` stream protocol exactly — these are wire contracts (see reply-cleanup + error-sanitization memories). Keep swipes/continue/hide semantics intact.
- **Done when:** `chat-panel.tsx` is well under ~400 lines and mostly composition; streaming + CRUD live in hooks; swipe/edit/delete/continue/hide all still work; `set-state-in-effect` warnings here are gone.

### FE-6 · Decompose `connection-form.tsx` (1040, 22 `useState`)
- **Severity:** High · **Effort:** 1.5 days · **Risk:** med · **Depends on:** FE-1, FE-2
- **Where:** `src/app/(app)/connection/connection-form.tsx`.
  - 3 overlapping model-loading effects (154–222) → **`useConnectionSettings`** (SWR-backed, kills the racey effects)
  - three near-identical save/switch/put functions (289–443) → consolidate via FE-2
  - inline OAuth PKCE flow (475–536) → **`useOpenRouterOAuth`**
  - test/probe flow → **`useConnectionTest`**
- **Do:** Pull the OAuth flow out first (most isolated), then collapse the three save functions, then move model-loading onto the SWR hook. 22 `useState` should fall dramatically.
- **Done when:** `connection-form.tsx` is presentational + hook wiring; BYOK/profile-switch/OAuth/test all work (see connection-byok + connection-profiles memories); model-loading no longer has 3 competing effects.

### FE-7 · Decompose `discover-browser.tsx` (767)
- **Severity:** Med · **Effort:** 1 day · **Risk:** med · **Depends on:** FE-1, FE-3
- **Where:** `src/components/discover/discover-browser.tsx` — filter state + URL history + NSFW cookie/localStorage gate + 3 render modes intermingled (131–369).
- **Do:** **`useDiscoverFilters`** (on FE-3's `useUrlSearchState`) + **`useNsfwGate`** (cookie/localStorage + server age-gate) + a separate **`<DiscoverFeed>`** sub-component for the render modes. Keep the gender-segment shelves and age-gating behavior intact (see discover-gender-segments + user-demographics memories).
- **Done when:** filters, NSFW gate, and feed rendering are separated; URL + age-gate behavior unchanged.

---

## Wave 5 — UI primitives, code-splitting, finish line · ~2–3 days · ✅ CORE DONE

> **Status (2026-06-25):** Verified execution plan in [WAVE-5-PLAN.md](./WAVE-5-PLAN.md) (line refs below are pre-Wave-4 and stale — use that doc). **Done & merged:** FE-10a (`AdminSortKey` union), FE-8a (`<StatusBadge>` + 12 sites), FE-8b (`<IconButton>` + glass-pair dedup + message-row), FE-9 (`ModelPickerDialog` → first `next/dynamic`), FE-12 connection-page half (Char catalog/balance → SWR `fallbackData`). **Remainder promoted to [Wave 6](#wave-6--test-harness--finish-line--34-days--next):** FE-10b (26 response casts), FE-11 (eslint 47→0), and the new T-1 test-harness recommendation. The chat-picker prefetch (FE-12 half) and FE-8c are **de-scoped** there (marginal).

### FE-8 · Extract UI primitives
- **Severity:** Low · **Effort:** 1 day · **Risk:** low
- **Where:** Tailwind class soup.
  - icon-button string (`chat-panel.tsx:993`, copied into `admin-users-table` +) → **`<IconButton>`**
  - status-badge classes (`connection-form:944`, `discover-browser:599`, `admin-users-table`) → **`<StatusBadge variant>`**
  - repeated responsive grid specs → **`<ResponsiveGrid>`**
  - also worth it from the audit: `<FormActions>`, `<ErrorAlert>`.
- **Done when:** the duplicated class strings live in one component each and are reused.

### FE-9 · Code-split the heavy client components with `next/dynamic`
- **Severity:** Med · **Effort:** half a day · **Risk:** low — `bundle-dynamic-imports` (audit's only CRITICAL-category gap)
- **Where:** **zero** `next/dynamic` in the app today. `chat-panel`, `connection-form`, `discover-browser` ship in their route's initial JS.
- **Do:** `next/dynamic` for the connection form, the model-picker modal, and below-the-fold discover modes. Best done **after** Wave 4 — each line removed from `chat-panel` was initial-bundle weight, so decompose first, then split what remains.
- **Done when:** the heavy/modal/below-fold components are lazy boundaries; verify with `/benchmark` (bundle size) before/after.

### FE-10 · Define `SortKey` unions + kill remaining response casts
- **Severity:** Low · **Effort:** 2 hr · **Risk:** low
- **Where:** stringly-typed sort keys compared inline (`admin-users-table.tsx:186`, `discover-browser.tsx:319`); unvalidated error casts (`chat-panel.tsx:272`, `connection-form.tsx:252` — should be gone after FE-1/FE-5/FE-6, verify).
- **Done when:** sort keys are typed unions; no unvalidated response casts remain.

### FE-11 · Close out the React 19 `react-hooks` sweep
- **Severity:** Med · **Effort:** depends on residue · **Risk:** low
- **Where:** whatever `set-state-in-effect`/`purity`/`static-components`/`refs` warnings survive Wave 3–4.
- **Do:** Most should be gone. Mop up the stragglers (likely `image-lightbox.tsx`, `model-select.tsx` if not already touched). This is what makes `reactCompiler: true` actually pay off.
- **Done when:** `eslint .` reports **0 warnings**; update the audit's signal table.

### FE-12 · Prefetch model lists server-side, pass as props
- **Severity:** Low-Med · **Effort:** half a day · **Risk:** low · **Depends on:** FE-6
- **Where:** `connection-form` and `model-picker-dialog` both fetch model lists **client-side on mount/open** (part of the 14 `useEffect` fetches). The audit's alternative to client-side dedup: fetch on the server and pass down as props.
- **Do:** Where the page already renders inside a server component, load the model list there (it's the same data loaders the route segments already use) and pass it as an initial prop. The client component then renders immediately with data and only re-fetches on user action. This removes a render-mount-fetch waterfall entirely rather than just caching it.
- **Relation to FE-1:** complementary, not redundant. FE-1's SWR hook makes *client* fetches deduped/cached/race-safe; FE-12 removes the initial client fetch altogether for the first paint. Use SWR's `fallbackData` to seed the hook from the server-provided prop so both layers cooperate.
- **Done when:** the connection form and model-picker render their initial model list without a client-side mount fetch; subsequent refreshes still work.

### Consider · `character-actions.tsx` boolean props
- **Severity:** Low — `architecture-avoid-boolean-props`
- The audit found boolean-prop proliferation is **mild** (`character-actions.tsx` has 5; nothing else ≥4) and concluded the real composition debt is the mixed-concern god-components, addressed by Wave 4. Only revisit `character-actions.tsx` specifically if those 5 booleans become awkward after the Wave 4 decomposition settles — otherwise leave it. Listed here so the plan is a strict superset of the audit, not because it warrants its own task.

### Note · `(public)/page.tsx` — intentionally no action
- The audit's draft flagged this as a `"use client"` component to convert, then **corrected itself**: it is already a server component (`async`, imports `next/headers` `cookies`, `getSession`, segment data loaders) with interactivity correctly isolated in `<DiscoverBrowser>`. **Nothing to do** — recorded here only so this finding isn't mistaken for an omission.

### Consider · unified `config.ts` for scattered limits
- Magic limits are well-named but scattered (`RESERVE_TTL`, `STATS_THROTTLE_MS`, `MAX_CARD_JSON_BYTES`). Low priority; only worth it if you find yourself hunting for them. After BE-4, `STATS_THROTTLE_MS` already has a natural home in `chat-stats.ts` — don't over-centralize.

---

## Wave 6 — Test harness + finish line · ~3–4 days · 🔜 NEXT

> **Premise (2026-06-25):** Waves 0–5 cleared the audit's structural debt — **god files 0, useState sprawl fixed, shared API/hook layer built, dead code 0, mixed-concern routes split.** What remains *worth doing* is the safety net the audit never called out, plus two finish-line items. The marginal leftovers are explicitly de-scoped at the bottom — don't keep polishing a codebase that's already structurally sound. Order: **W6-1 first** (it makes W6-2 safe); W6-3 is background.

### W6-1 · Test harness (Vitest + RTL + MSW + Playwright) — _was the T-1 recommendation_
- **Severity:** High · **Effort:** 1–2 d · **Risk:** low (additive). **The highest-leverage item left in the whole plan.**
- **Why:** five waves of behavior-preserving refactors on a **money-handling app**, verified only by `tsc`/`eslint` + manual review. No automated component/behavior coverage exists (only `tsx` node scripts for pure logic). This protects every prior wave and is a prerequisite for doing W6-2 safely.
- **Do:** add `vitest` + `@testing-library/react` + `jsdom`/`happy-dom` + `msw` (mock `fetch`) + `playwright`. First targets — the Wave 4 hooks carrying wire-contract/money logic: `use-message-streaming` (FINAL_MARKER/ERROR_MARKER decode + rollback), `use-chat-messages` (swipe invariants, optimistic + rollback), `use-discover-filters` (push/replace/pop), `use-connection-test`. Playwright covers the fake-inference chat→debit→402 path (replacing the hand-rolled `tsx` e2e scripts).
- **Done when:** `npm test` runs Vitest; ≥1 real test per Wave 4 hook; Playwright covers the money path.

### W6-2 · eslint 47 → 0 (the React 19 `react-hooks` sweep) — _was FE-11_
- **Severity:** Med · **Effort:** variable (~24 files) · **Depends on:** W6-1 (so the refactors are verifiable).
- **Why it's not just neatness:** with `reactCompiler: true`, the 33 `set-state-in-effect` warnings can make the compiler **bail out of memoizing** those components — a real (invisible) perf cost in exactly the components that re-render most.
- **Do:** per-rule triage. `set-state-in-effect`: refactor to derive-in-render / `key`-remount / event-handler, or keep with a precise annotated `eslint-disable` + a one-line why (several are legit post-SSR hydration / prop-sync). `purity`/`static-components`/`refs`: targeted fixes (memoize, hoist nested components, stop reading refs in render). One PR per file cluster; update the signal table as it drops.
- **Done when:** `eslint .` reports **0 warnings**; every remaining disable is annotated.

### W6-3 · Migrate the 26 remaining response casts → `apiSend` + validators — _was FE-10b_
- **Severity:** Low · **Effort:** 2–3 PRs · incremental hygiene, no urgency.
- **Do:** ~16 simple `as { error?: string }` write-actions → `apiSend` (the cast disappears; catch `ApiError`); ~10 complex bodies → tolerant zod schemas in `validators.ts`. Verified site list in [WAVE-5-PLAN.md](./WAVE-5-PLAN.md) (FE-10b). Best done while already touching each file.
- **Done when:** no client `await res.json() … as` casts remain (grep/knip clean).

### De-scoped (don't do unless a concrete trigger appears)
- **FE-12 chat-picker prefetch** — perf micro-opt, and the *hard* (progressive multi-source) half; the connection half already shipped. Revisit only if `/benchmark` flags picker-open latency.
- **FE-8c (`<ResponsiveGrid>`/`<FormActions>`)** — one real dup pair + otherwise-trivial CSS. Opportunistic only.
- **BE-7 tail (3 JS-grouping analytics metrics) / BE-10 (`prompt-composer.compose()` split)** — deliberately deferred (bounded query count; load-bearing ST-parity prompt contract). Revisit only if those files change for another reason.
- **`character-actions` boolean props / `config.ts`** — the audit itself concluded these aren't worth it. Leave them.

---

## Recommended sequencing & rationale

```
Wave 0  Quick wins ───────────────► trustworthy gate, momentum         (½ day)
Wave 1  Backend helpers + splits ─► isolated, unblocks money tests      (3–4 d)
Wave 2  Slim chat/route.ts ───────► depends on BE-2, BE-5               (2 d)
Wave 3  API client + hooks ───────► #1 leverage; prereq for Wave 4      (3–4 d)
Wave 4  Decompose components ─────► clears 36 lint warns as side effect (4–5 d)
Wave 5  Primitives, splitting ────► polish + bundle wins               (2–3 d)
Wave 6  Test harness + finish ────► safety net, compiler perf, 0 warns (3–4 d)
```

**Why this order, not the audit's "#1 = API client first":** the audit ranks by *leverage*, which is correct — but the API client touches the most files and is most valuable when the god-components consume it. Doing Wave 1 (isolated backend) first lets you build the muscle on low-risk PRs and get the money paths testable, *then* tackle the high-surface frontend foundation, *then* the decomposition that depends on it. If you'd rather lead with the headline leverage item, FE-1 can run in parallel with Wave 1 — they don't touch the same files.

**Parallelizable:** Wave 0 ∥ Wave 1; FE-1 (Wave 3) ∥ Wave 1. Backend and frontend tracks barely overlap, so two people (or two sessions) can run them concurrently.

---

## Tracker

| ID | Task | Wave | Sev | Effort | Done |
| --- | --- | --- | --- | --- | --- |
| QW-1 | Dead eslint-disable + anon default export | 0 | Low | 15m | ✅ |
| QW-2 | Drop `forwardRef` in `button.tsx` | 0 | Low | 20m | ✅ (already done) |
| QW-3 | `knip.json` with real entry points | 0 | Low | 1h | ✅ |
| QW-4 | Prune unused exports | 0 | Low | 1–2h | ✅ |
| BE-1 | `withTx` helper | 1 | Med | ½d | ⏭️ skipped — only 3 tx sites, none identical; wallet already wraps via `withWalletLock` (no dedup payoff) |
| BE-2 | Extract upstream-error handling | 1 | High | ½d | ✅ (`handleUpstreamError`, 4 real log→classify sites) |
| BE-3 | Standardize row-mapping | 1 | Med | ½d | ✅ (`src/db/coerce.ts`) |
| BE-4 | Split `chats.ts` + `mutateChat` | 1 | High | 1–1.5d | ✅ (→ `chat-locks.ts` + `chat-stats.ts`; 1072→974) |
| BE-5 | Split `wallet.ts` (analytics out) | 1 | High | 1d | ✅ (→ `wallet-analytics.ts`; 1030→679) |
| BE-6 | Ledger-kind constants | 1 | Low | 30m | ✅ (`LEDGER_KIND` + derived union) |
| BE-7 | `admin-analytics.ts` SQL-consistent | 1 | Med | 1d | 🟡 `chatRunStats`/`userChatRuns` → bounded SQL (N+1 killed) + seeded test; `modelPerCharacter`/`userChatModels`/`chatModelTimelines` deferred |
| BE-8 | Slim `api/chat/route.ts` | 2 | High | 2d | ✅ (→ `chat-memory`/`chat-inference`/`chat-summarisation`/`chat-billing`/`prepare-chat-turn`; 856→384) |
| BE-9 | Flatten chat-sessions PATCH (opt) | 2 | Med | ½d | ⏭️ skipped — pure indirection; batching speculative/unused |
| BE-10 | Split `prompt-composer.compose()` (opt) | 2 | Med | 1d | ⏭️ deferred — lowest-urgency, ST-parity prompt risk |
| FE-1 | `api-client` + validators + SWR hook | 3 | High | 2d | ✅ (`api-client`/`validators`/`useApiQuery`; 3 readers migrated) |
| FE-2 | `useAsyncAction` | 3 | Med | ½d | ✅ (5 write sites; admin-user-actions → `apiSend`/`apiBlob`) |
| FE-3 | `useUrlSearchState` | 3 | Med | ½d | ✅ (decomposed → `buildSearchParams` + `useDebouncedValue`; 2 tables) |
| FE-4 | `useInlineEdit` | 3 | Low | ½d | ⏭️ deferred to FE-5 (divergent save bodies; built then reworked = churn) |
| FE-5 | Decompose `chat-panel.tsx` | 4 | High | 2d | ✅ (1210→461; 9→0 fetch; → `use-message-streaming`/`use-chat-messages`/`use-inline-edit` + `message-row`/`chat-menu`) |
| FE-6 | Decompose `connection-form.tsx` | 4 | High | 1.5d | ✅ (1039→533; 22→7 useState; 11→0 fetch; 5 hooks + `connection-saved`/`connection-form-fields`) |
| FE-7 | Decompose `discover-browser.tsx` | 4 | Med | 1d | ✅ (767→369; → `use-nsfw-gate`/`use-discover-filters` + `discover-feed`) |
| FE-8 | UI primitives (`StatusBadge`/`IconButton`) | 5 | Low | 1d | ✅ FE-8a/8b (12 badge sites + glass-pair + message-row); FE-8c grid/form-actions optional ⬜ |
| FE-9 | `next/dynamic` code-splitting | 5 | Med | ½d | ✅ (`ModelPickerDialog`; /benchmark pending) |
| FE-10a | `AdminSortKey` union | 5 | Low | 15m | ✅ |
| FE-12 | Prefetch model lists server-side | 5 | Low-Med | ½d | 🟡 connection page done; chat half de-scoped → Wave 6 |
| W6-1 (T-1) | Test harness (Vitest + RTL + MSW + Playwright) | 6 | High | 1–2d | ⬜ **next — highest leverage** |
| W6-2 (FE-11) | React 19 hooks sweep, eslint 47→0 | 6 | Med | var. | ⬜ after W6-1 (reactCompiler perf) |
| W6-3 (FE-10b) | Migrate 26 response casts → `apiSend` | 6 | Low | 2–3 PRs | ⬜ incremental |
| — | _De-scoped: FE-12 chat-half, FE-8c, BE-7 tail, BE-10, char-actions booleans, config.ts_ | 6 | — | — | ⊘ not worth it (see Wave 6) |

**Target end-state signal metrics** (update the audit table as you go):

| Metric | Now (2026-06-25, post-Wave-4 + Wave-5-partial) | Target |
| --- | --- | --- |
| Largest source file | ~~`chat-panel.tsx` 1210~~ → `character-form.tsx` 542 / `connection-form.tsx` 533 (god components decomposed) | < 400 |
| God files (>1000 LOC) | ~~3–4~~ → **0** (`chats.ts` 974, `wallet.ts` 679, `chat-panel` 461, `connection-form` 533, `chat/route` 384) | 0 |
| `api/chat/route.ts` | ~~857~~ 384 (Wave 2) | < 300 (residual = in-route pump hooks, by design) |
| Raw `fetch()` in components | ~~69 / 27 files~~ → layer built (Wave 3) + god-component fetches migrated (Wave 4: `connection-form` 11→0, `chat-panel` 9→0); **~26 cast sites remain (FE-10b)** | routed through `api-client` |
| Max `useState` in one component | ~~22~~ → 7 (`connection-form`) / 8 (`chat-panel`) | < 8 |
| `eslint .` warnings | ~~55~~ ~~50~~ ~~49~~ **47** (Wave 0/3/4) | 0 (FE-11) |
| knip unused exports | ~~58 + 28 types~~ 0 (Wave 0) | ~0 (intentional only) |
| `next/dynamic` boundaries | ~~0~~ → 1 (`ModelPickerDialog`, FE-9) | heavy/modal/below-fold |
| Shared UI primitives | ~~none~~ → `StatusBadge`, `IconButton` (FE-8) | + optional grid/form-actions |
| Automated component/behavior tests | **none** (pure-logic node scripts only) | Vitest + RTL on Wave 4 hooks (T-1) |
