# Code Quality Audit — Structure & Clean Code

_Generated 2026-06-24. Scope: `src/lib/**`, `src/app/api/**` (backend) and `src/components/**` + `src/app/**/*.tsx` (frontend). Read-only analysis — no code was changed._

_Extended 2026-06-24 with a tool-verified pass: the `/health` gate (`tsc`, `eslint`, `knip`) plus an audit against Vercel's React/Next.js performance guidelines and composition patterns. Every original signal metric was re-checked against the working tree — see [Verified health signals](#verified-health-signals-2026-06-24) and [React & Next.js architecture](#react--nextjs-architecture-vercel-guidelines-2026-06-24). Two findings were corrected (upstream-error route count; `(public)/page.tsx` already a server component)._

> **STATUS UPDATE (2026-06-25) — this is the original 2026-06-24 diagnosis; most of it is now FIXED.** The findings below describe what *was* wrong; the [CODE-QUALITY-IMPROVEMENT-PLAN](./CODE-QUALITY-IMPROVEMENT-PLAN.md) executed against them (Waves 0–4 complete, Wave 5 in progress) — all landed on `main`. Snapshot of the original signal metrics now:
> - **God files (>1000 LOC): 3–4 → 0** (`chats.ts` 974, `wallet.ts` 679, `chat/route.ts` 384, `chat-panel.tsx` 461, `connection-form.tsx` 533).
> - **Largest source file: 1210 → 542** (`character-form.tsx`; the decomposed god components are 461/533).
> - **`useState` in `connection-form`: 22 → 7.**
> - **Raw `fetch()` in components:** shared `api-client` + `useApiQuery` (SWR) layer built; god-component fetches migrated (~26 cast sites remain → FE-10b).
> - **Lint warnings: 53 → 47** (the React 19 sweep, FE-11, is the remaining tail). **knip: 88 unused → 0.**
> - **New:** `next/dynamic` 0→1 (FE-9); shared `StatusBadge`/`IconButton` primitives (FE-8).
> - **Still open — now tracked as [Wave 6](./CODE-QUALITY-IMPROVEMENT-PLAN.md#wave-6--test-harness--finish-line--34-days--next):** a test harness (W6-1, the genuine gap this audit didn't call out — **no automated component/behavior coverage**), eslint 47→0 (W6-2), and the 26 cast migrations (W6-3). The "Now" columns in the tables below carry these numbers.

## Verdict

This is **not a sloppy codebase**. Hygiene is genuinely strong:

- `0` uses of `any`, `0` `as any`, `0` `@ts-ignore`/`@ts-expect-error`
- `0` `TODO`/`FIXME`/`HACK`/`XXX` markers
- No committed build artifacts or zips
- Drizzle-inferred types (`$inferSelect`) throughout
- Route auth + body parsing already factored into shared `withUser`/`withAdmin` + `readJsonBody` helpers (40 and 28 routes respectively)
- Only 17 `eslint-disable` lines, almost all `react-hooks/exhaustive-deps` and `no-img-element`
- `tsc --noEmit` and `eslint` both exit `0` — no type errors, no lint errors

Two automated caveats temper that hygiene, both surfaced by the tool pass in [Verified health signals](#verified-health-signals-2026-06-24) below: **53 lint warnings** (the deferred React 19 `react-hooks` sweep) and **knip dead-code** (88 unused exports/types + 2 unused script files). Neither blocks a build; both are tracked, not new debt.

The "bloat" is **concentrated structural debt** in a handful of god-files, plus **missing client-side abstractions** that get re-hand-rolled across the UI. Fixing ~5 things removes most of the pain.

### Signal metrics

| Metric | Value (2026-06-24) | Now (2026-06-25) |
| --- | --- | --- |
| Largest source file | `chat-panel.tsx` — 1210 lines | `character-form.tsx` 542 (god components decomposed) |
| God files (>1000 LOC) | 3 (`chats.ts`, `wallet.ts`, `chat-panel.tsx`) | **0** |
| `api/chat/route.ts` vs next-largest route | 857 vs 165 lines (6× outlier) | 384 (Wave 2) |
| Raw `fetch()` call sites in components | 69 across 27 files, **no shared API client** | `api-client`/`useApiQuery` layer + god-component fetches migrated; ~26 cast sites remain (FE-10b) |
| `useState` in `connection-form.tsx` | 22 in one component | **7** |
| `"use client"` components | 64 of 131 `.tsx` files | ~same (structural, not a target) |

---

## Verified health signals (2026-06-24)

Ran the project's own quality tools (the `/health` gate) and re-verified every signal metric above against the working tree on `refactor/drizzle-query-builder-crud`. All file-size, raw-`fetch`, and `useState` counts above reproduced exactly. Tool results:

| Category | Tool | Result | Score |
| --- | --- | --- | --- |
| Type check | `tsc --noEmit` | 0 errors (exit 0) | 10/10 |
| Lint (errors) | `eslint .` | 0 errors (exit 0) | 10/10 |
| Lint (warnings) | `eslint .` | **53 warnings** (now **47** — FE-11 tail) | low — see below |
| Dead code | `knip` | 2 files, 58 exports, 28 types (now **0** — Wave 0) | low — caveated |
| Tests | `test:*` scripts | not run here (Postgres-backed; covered by CI database job) | n/a |
| Shell lint | shellcheck | no `.sh` files | n/a |

**The 53 lint warnings are one thing: the React 19 `react-hooks` sweep.** They are not scattered debt — the rule family was switched on by the Next 16 / React 19 upgrade and the cleanup was explicitly deferred. Breakdown:

| Rule | Count |
| --- | --- |
| `react-hooks/set-state-in-effect` | 36 |
| `react-hooks/purity` | 6 |
| `react-hooks/static-components` | 5 |
| `react-hooks/refs` | 3 |
| `import/no-anonymous-default-export` | 1 |
| unused `eslint-disable` directive (`card-sanitizer.ts:63`) | 1 |

`set-state-in-effect` dominates and clusters in the same components this audit already flags for hook extraction (`usage-table.tsx`, `model-select.tsx`, `image-lightbox.tsx`). Fixing the god-component decomposition (refactor #4) and the URL-sync hook (`useUrlSearchState`) clears most of these as a side effect. The one quick win that stands alone: delete the dead `eslint-disable` on `card-sanitizer.ts:63` and fix `import/no-anonymous-default-export`.

**Dead code (knip).** knip has no config in this repo, so treat the counts as an upper bound — it doesn't know every Next.js entry point. The 2 "unused files" (`scripts/novita-mock.mjs`, `scripts/reset-password.mjs`) are standalone CLI/dev tools, not imports, so they're expected false positives. The unused-export signal is more real: ~58 exports + 28 exported types with no importer, including types like `ReserveOk`/`ReserveBlocked` (`wallet.ts`), `ComposedMessage`/`Role` (`prompt-composer.ts`), and `CardSummary`/`CharacterNote` (`characters.ts`). Worth a `knip.json` with proper entry points so this becomes a trustworthy gate rather than noise.

---

## Backend findings

### 1. God files — three carry most of the weight

**`src/lib/chats.ts` (1104 lines)** — mixes reads/writes with an in-process locking subsystem, throttled stats refresh, and archive/trash/pointer logic.
- `withLock` / `writeChains` locking machinery (~178-210)
- Throttled stats refresh with timers (293-356)
- **11 mutation functions repeat the identical read → validate → mutate → commit-under-lock pattern** (672-914)
- **Fix:** extract `chat-locks.ts` and `chat-stats.ts`; collapse the 11 functions into one `mutateChat(userId, chatId, fn)` helper.

**`src/lib/billing/wallet.ts` (1029 lines)** — write paths tangled with read-only risk/analytics dashboards built from raw SQL.
- `withWalletLock` used by 12+ functions (76-96)
- `getNegativeWallets` (256-291), `getClawbackEvents` (311-352), `getPlatformStats` builds 5 queries with window functions (519-616)
- **Fix:** split read-only analytics into `wallet-analytics.ts` so mutations stay focused and reads become cacheable.

**`src/app/api/chat/route.ts` (857 lines)** — a 6× outlier among 47 route handlers. Entire pipeline inline in one POST handler.
- Summarisation: token budgeting, cost calc, debit (312-406)
- Vector memory: embed, recall, RRF fusion (408-463)
- Pre-flight reserve + upstream failover loop + BYOK fallback (528-685)
- Stream pump + settle fire-and-forget (700-857)
- **Fix:** move billing (reserve/settle) into `chat-billing.ts` and memory into `chat-memory.ts`; leave the route a thin orchestrator.

### 2. `admin-analytics.ts` (733 lines) is inconsistent with itself

Some metrics use raw SQL; others load all rows and `GROUP BY` in JS.
- `modelPerCharacter` loads all rows then reduces in JS (146-176)
- `chatRunStats` loops all users and loads full chat files per user (335-355)
- `userModels` mixes query builder with raw SQL (363-387)
- **Fix:** standardize on SQL aggregation in a dedicated `analytics-sql.ts`.

### 3. Cross-file duplication

- **Row-mapping boilerplate** hand-written in `usage-log.ts` (156-182), `admin-analytics.ts` (104-109), `chats.ts` (100-114), `lorebooks.ts` (76-97). Schema column changes mean editing 4+ places.
- **Upstream error handling** (`logUpstreamError` + `classifyUpstreamError`) copy-pasted across the 5 proxy routes that talk to providers/ST (`chat`, `connection/test`, `connection/key`, `connection/models`, `connection/oauth/openrouter`). _(Corrected 2026-06-24: an earlier draft said "20+ routes" — the helpers only appear in these 5.)_ Extract `handleUpstreamError(scope, status, detail)`.
- **Transaction wrapping** — identical `db.transaction(async (tx) => …)` structure in `chats.ts` (3 places) and `wallet.ts` (6+ places). Extract `withTx`.

### 4. Mixed concerns / large handlers

- `chat-sessions/[chatId]` PATCH (63-154) is a 7-branch if/else cascade that can't batch operations.
- `connection/test/route.ts` writes secrets inline (49-64) — a side effect mixed into validation logic.
- `prompt-composer.ts` `compose()` (151-470) does lorebook filtering, system-block assembly, budget calc, history trimming, and depth injection in one pass. Extract `compose-system.ts` / `compose-budget.ts` / `compose-memory.ts`.

### 5. Weak typing / magic strings (low severity)

- Ledger kinds (`"debit"`, `"credit"`, `"chargeback"`, `"inference"`) are magic strings in `wallet.ts` (10+ places). Export constants.
- Loose JSON extraction in `usage-log.ts` / `admin-analytics.ts` (`String(x.model)`, `Number(r.cost_usd)`) without boundary validation.
- Magic limits are well-named but scattered (`RESERVE_TTL`, `STATS_THROTTLE_MS`, `MAX_CARD_JSON_BYTES`). Consider a single `config.ts`.

---

## Frontend findings

### 1. God components + useState sprawl

**`src/app/chat/[id]/chat-panel.tsx` (1210 lines)** — streaming protocol decode, message CRUD, swipe/edit/delete/continue handlers, and rendering in one component (12 `useState`).
- `streamReply()` ~100 lines (242-354); four message-mutation handlers each with inline fetch + rollback (391-479); protocol decoders called inline (289-334)
- **Fix:** `useChatMessages` + `useMessageStreaming` hooks; separate `MessageActions` component.

**`src/app/(app)/connection/connection-form.tsx` (1040 lines)** — 22 `useState`, 3 overlapping model-loading effects (154-222), inline OAuth PKCE flow (475-536), three near-identical save/switch/put functions (289-443).
- **Fix:** `useConnectionSettings` / `useConnectionTest` / `useOpenRouterOAuth`.

**`src/components/discover/discover-browser.tsx` (767 lines)** — filter state + URL history + NSFW cookie/localStorage gate + 3 render modes intermingled (131-369).
- **Fix:** `useDiscoverFilters` + `useNsfwGate` hooks; separate `DiscoverFeed` sub-component.

### 2. No shared client-side API layer (biggest cross-cutting issue)

**69 raw `fetch()` calls across 27 components**, each re-hand-rolling `Content-Type` header + loading + error + `JSON.parse` + an unchecked response cast (e.g. `as { ok?: boolean; models?: ModelInfo[] }`).
- `chat-panel.tsx` 6+ calls; `connection-form.tsx` 8+ calls; plus `model-picker-dialog`, `usage-table`, `admin-users-table`
- ~500 lines of duplicate plumbing; no place to add auth headers, logging, or response validation
- **Fix:** typed `lib/api-client.ts` + a `useFetchState(url)` / `useAsyncAction(fn)` hook, and `lib/validators.ts` for response schemas.

### 3. Duplicated UI/state patterns

- **URL-sync-with-debounce** copy-pasted between `admin-users-table.tsx` (112-169) and `usage-table.tsx` (98-139) — ~150 dup lines. Extract `useUrlSearchState`.
- **Async action (busy/error/try-finally)** boilerplate repeated in `chat-panel`, `connection-form`, lorebook editor, admin forms. Extract `useAsyncAction`.
- **Inline-edit** flow (`draft`/`open`/`busy`/`save`/`cancel`) duplicated in `chat-panel.tsx` (520-544) and lorebook `editor.tsx` (210-260). Extract `useInlineEdit`.

### 4. Tailwind class soup

- Icon-button class string (`chat-panel.tsx` 993) copied into `admin-users-table.tsx` and others — extract `<IconButton>`.
- Status-badge classes repeated across `connection-form` (944), `discover-browser` (599), `admin-users-table` — extract `<StatusBadge variant>`.
- Responsive grid specs repeated — extract `<ResponsiveGrid>`.

### 5. Server/client boundary

- ~~`(public)/page.tsx` (575) is `"use client"`~~ **Corrected 2026-06-24: it is already a server component** (`async`, imports `next/headers` `cookies`, `getSession`, and the segment data loaders). Interactivity is correctly isolated in `<DiscoverBrowser>`. No change needed — this finding was wrong.
- `connection-form` and `model-picker-dialog` fetch model lists client-side on mount/open — could be prefetched server-side and passed as props. (Confirmed: 14 components fetch in `useEffect`; see the Vercel-guidelines section for the systemic version of this.)

### 6. Weak typing in components

- Error responses cast without validation: `chat-panel.tsx` (272), `connection-form.tsx` (252).
- Stringly-typed sort keys compared inline: `admin-users-table.tsx` (186), `discover-browser.tsx` (319) — define `type SortKey` unions.

---

## React & Next.js architecture (Vercel guidelines, 2026-06-24)

Audited against Vercel's React performance rules (`async-`/`bundle-`/`server-`/`client-`/`rerender-` families) and the composition patterns. **The architecture is sound — better than the god-files suggest.** The gaps are a short, concrete list, not a rewrite.

### What's already right (don't touch)

- **Server-first rendering.** 38 of 40 route segments are `async` **server** components; only `forgot-password` and `reset-password` (pure auth forms) are `"use client"`. Client interactivity is pushed to leaf components (`<DiscoverBrowser>`, the chat panel), which is exactly the recommended boundary.
- **Parallel data fetching is understood.** 16 files in `src/app` use `Promise.all`. `admin/page.tsx` is the model: independent queries run parallel (`:191`), and the one genuinely dependent fetch (`fetchSessionInfo(rows.map(u.id))`) is correctly sequenced after (`:204`). The high per-page `await` counts are mostly legit dependent chains, **not** naive waterfalls (`server-parallel-fetching` largely satisfied).
- **`reactCompiler: true`** (`next.config`). The compiler auto-memoizes, which is why there's little manual `useMemo`/`useCallback` — that absence is intentional, not a gap.
- **`serverExternalPackages`** correctly externalizes the native embedder binaries so they don't get bundled/traced.

### Gaps against the rules

1. **[bundle-dynamic-imports — CRITICAL category] Zero `next/dynamic` in the entire app.** The heavy client components — `chat-panel.tsx` (1210), `connection-form.tsx` (1040), `discover-browser.tsx` (767) — ship in their route's initial JS with no lazy boundary. Beyond Next's automatic per-route splitting there is no intentional code-splitting. Lazy-load the connection form, the model-picker modal, and any below-the-fold discover modes. _This compounds the god-component problem: every line added to `chat-panel` is initial-bundle weight._
2. **[client-swr-dedup — MEDIUM-HIGH] No SWR / react-query anywhere.** 14 components fetch inside `useEffect` (part of the 69 raw `fetch` calls). No request dedup, no caching, no revalidation, and only `usage-table.tsx` has a request-race guard (`reqId`) — the rest can render a stale response if inputs change mid-flight. **This reframes refactor #1:** the planned `lib/api-client.ts` should sit behind SWR (or a minimal dedup/cache hook), not just centralize `fetch` plumbing. Centralizing without dedup leaves the perf problem on the table.
3. **[React Compiler interaction — raises the lint stakes] The 53 `react-hooks` warnings are load-bearing, not cosmetic.** With `reactCompiler: true`, `set-state-in-effect` (36×) and `purity` (6×) violations can make the compiler bail out of memoizing those components, or surface as cascading re-renders — silently undoing the optimization the config is paying a slower build for. The deferred React 19 sweep (see Verified health signals) is the thing that makes the compiler actually deliver.
4. **[react19-no-forwardref — LOW] `button.tsx` still uses `forwardRef`.** React 19 takes `ref` as a normal prop; drop the wrapper. One file.
5. **[architecture-avoid-boolean-props — LOW] Composition is mostly fine.** Boolean-prop proliferation is mild (`character-actions.tsx` has 5; nothing else ≥4). The real composition debt is the mixed-concern god-components already covered above — decomposing them into hooks (refactor #4) is the right composition move, not a compound-component rework.

---

## Prioritized refactors

Do these five and the codebase stops feeling bloated:

1. **Introduce `lib/api-client.ts` + a fetch hook, backed by SWR-style dedup.** Kills ~500 lines of fetch/loading/error duplication across the whole UI, adds response validation, and (per the Vercel `client-swr-dedup` rule) gives request dedup + caching + race-safety the hand-rolled `useEffect` fetches lack today. Build the hook on SWR rather than a bare `useFetchState`, or the perf half of the problem stays unsolved. _Highest leverage, touches the most files, lowest risk._
2. **Slim `api/chat/route.ts`.** Extract billing + memory + summarisation into lib modules; make the route a thin orchestrator. Unblocks testing the money paths in isolation.
3. **Split `chats.ts`** into core + `chat-locks.ts` + `chat-stats.ts`, and collapse the 11 repeated lock-mutation functions into one `mutateChat` helper.
4. **Decompose `chat-panel.tsx` and `connection-form.tsx`** into hooks (`useChatMessages`/`useMessageStreaming`; `useConnectionTest`/`useOpenRouterOAuth`) — the two worst god-components.
5. **Split `wallet.ts`** (analytics out) and **make `admin-analytics.ts` SQL-consistent** — correctness/perf and clarity wins.

### Secondary

- Extract `useUrlSearchState` (admin-users-table + usage-table)
- Extract UI primitives: `<IconButton>`, `<StatusBadge>`, `<ResponsiveGrid>`, `<FormActions>`, `<ErrorAlert>`
- Standardize row-mapping and a `withTx` transaction helper on the backend
- Export ledger-kind constants; consider a unified `config.ts` for limits
- ~~Make `(public)/page.tsx` a server component~~ — already is one (see corrected finding above)
- Lazy-load the heavy client components with `next/dynamic` (connection form, model-picker modal, below-the-fold discover modes) — `bundle-dynamic-imports`
- Drop `forwardRef` in `button.tsx` (React 19 ref-as-prop) — `react19-no-forwardref`
- Land the deferred React 19 `react-hooks` sweep (53 warnings) — most clear as a by-product of refactor #4 (hook extraction); two stand alone: delete the dead `eslint-disable` at `card-sanitizer.ts:63` and fix `import/no-anonymous-default-export`
- Add a `knip.json` with real entry points so dead-code detection becomes a trustworthy gate instead of noise

---

## Summary table

| Issue | Severity | Where | Status (2026-06-25) |
| --- | --- | --- | --- |
| God files (>1000 LOC) | High | `chats.ts`, `wallet.ts`, `chat-panel.tsx`, `chat/route.ts` | ✅ all 0 (Waves 1/2/4) |
| No shared API client (69 raw fetches) | High | 27 components | 🟡 layer built (Wave 3) + god-component fetches migrated (Wave 4); ~26 cast sites left (FE-10b) |
| Mixed concerns in API routes | High | `chat/route.ts`, `connection/test` | ✅ Wave 2 (BE-8); `connection/test` migrated in Wave 4 |
| useState sprawl | Medium | `connection-form.tsx` (22), `chat-panel.tsx` (12) | ✅ 22→7 / 12→8 (Wave 4) |
| Duplicated URL-sync / async-action / row-mapping | Medium | tables, forms, lib stores | ✅ Wave 1 (`coerce`) + Wave 3 (`useAsyncAction`/`buildSearchParams`) |
| JS-side grouping in analytics | Medium | `admin-analytics.ts` | 🟡 N+1 killed (BE-7); 3 JS-grouping metrics deferred |
| Lint warnings (React 19 `react-hooks` sweep) | Medium | 53 warnings | 🟡 53→47; FE-11 (→0) pending, do after test harness |
| No code-splitting (`next/dynamic`) | Medium | heavy client components ship in initial bundle | 🟡 first boundary (`ModelPickerDialog`, FE-9); more candidates open |
| Client fetch without dedup/cache (no SWR) | Medium | 14 `useEffect` fetches, only `usage-table` is race-safe | ✅ SWR via `useApiQuery` (Wave 3) |
| Dead code (knip, unconfigured) | Low | ~58 unused exports + 28 types | ✅ `knip.json` + pruned → 0 (Wave 0) |
| Tailwind class soup | Low | multiple components | 🟡 `StatusBadge`/`IconButton` (FE-8); grid/form-actions optional |
| Magic strings (ledger kinds) | Low | `wallet.ts` | ✅ `LEDGER_KIND` const (BE-6) |
| **No automated component/behavior tests** (gap not in original audit) | Med | whole app | ⬜ recommended Wave 5 T-1 (Vitest + RTL + MSW + Playwright) |

_Tooling note: verified with `tsc --noEmit` (0 errors), `eslint .` (0 errors / 53 warnings), and `knip` (no config) on 2026-06-24. **Re-verified 2026-06-25: `tsc` 0, `eslint` 0 errors / 47 warnings, `knip` clean.** Tests are Postgres-backed and run in CI's database job, not in this read-only pass._
