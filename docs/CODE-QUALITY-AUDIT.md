# Code Quality Audit — Structure & Clean Code

_Generated 2026-06-24. Scope: `src/lib/**`, `src/app/api/**` (backend) and `src/components/**` + `src/app/**/*.tsx` (frontend). Read-only analysis — no code was changed._

## Verdict

This is **not a sloppy codebase**. Hygiene is genuinely strong:

- `0` uses of `any`, `0` `as any`, `0` `@ts-ignore`/`@ts-expect-error`
- `0` `TODO`/`FIXME`/`HACK`/`XXX` markers
- No committed build artifacts or zips
- Drizzle-inferred types (`$inferSelect`) throughout
- Route auth + body parsing already factored into shared `withUser`/`withAdmin` + `readJsonBody` helpers (40 and 28 routes respectively)
- Only 17 `eslint-disable` lines, almost all `react-hooks/exhaustive-deps` and `no-img-element`

The "bloat" is **concentrated structural debt** in a handful of god-files, plus **missing client-side abstractions** that get re-hand-rolled across the UI. Fixing ~5 things removes most of the pain.

### Signal metrics

| Metric | Value |
| --- | --- |
| Largest source file | `chat-panel.tsx` — 1210 lines |
| God files (>1000 LOC) | 3 (`chats.ts`, `wallet.ts`, `chat-panel.tsx`) |
| `api/chat/route.ts` vs next-largest route | 857 vs 165 lines (6× outlier) |
| Raw `fetch()` call sites in components | 69 across 27 files, **no shared API client** |
| `useState` in `connection-form.tsx` | 22 in one component |
| `"use client"` components | 65 of 131 `.tsx` files |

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
- **Upstream error handling** (`logUpstreamError` + `classifyUpstreamError`) copy-pasted across 20+ routes. Extract `handleUpstreamError(scope, status, detail)`.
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

- `(public)/page.tsx` (575) is `"use client"` but mostly renders server-fetched data; interactivity is already isolated in `<DiscoverBrowser>`. The page wrapper could be a server component.
- `connection-form` and `model-picker-dialog` fetch model lists client-side on mount/open — could be prefetched server-side and passed as props.

### 6. Weak typing in components

- Error responses cast without validation: `chat-panel.tsx` (272), `connection-form.tsx` (252).
- Stringly-typed sort keys compared inline: `admin-users-table.tsx` (186), `discover-browser.tsx` (319) — define `type SortKey` unions.

---

## Prioritized refactors

Do these five and the codebase stops feeling bloated:

1. **Introduce `lib/api-client.ts` + `useAsyncAction`/`useFetchState` hooks.** Kills ~500 lines of fetch/loading/error duplication across the whole UI and adds response validation. _Highest leverage, touches the most files, lowest risk._
2. **Slim `api/chat/route.ts`.** Extract billing + memory + summarisation into lib modules; make the route a thin orchestrator. Unblocks testing the money paths in isolation.
3. **Split `chats.ts`** into core + `chat-locks.ts` + `chat-stats.ts`, and collapse the 11 repeated lock-mutation functions into one `mutateChat` helper.
4. **Decompose `chat-panel.tsx` and `connection-form.tsx`** into hooks (`useChatMessages`/`useMessageStreaming`; `useConnectionTest`/`useOpenRouterOAuth`) — the two worst god-components.
5. **Split `wallet.ts`** (analytics out) and **make `admin-analytics.ts` SQL-consistent** — correctness/perf and clarity wins.

### Secondary

- Extract `useUrlSearchState` (admin-users-table + usage-table)
- Extract UI primitives: `<IconButton>`, `<StatusBadge>`, `<ResponsiveGrid>`, `<FormActions>`, `<ErrorAlert>`
- Standardize row-mapping and a `withTx` transaction helper on the backend
- Export ledger-kind constants; consider a unified `config.ts` for limits
- Make `(public)/page.tsx` a server component

---

## Summary table

| Issue | Severity | Where |
| --- | --- | --- |
| God files (>1000 LOC) | High | `chats.ts`, `wallet.ts`, `chat-panel.tsx`, `chat/route.ts` |
| No shared API client (69 raw fetches) | High | 27 components |
| Mixed concerns in API routes | High | `chat/route.ts`, `connection/test` |
| useState sprawl | Medium | `connection-form.tsx` (22), `chat-panel.tsx` (12) |
| Duplicated URL-sync / async-action / row-mapping | Medium | tables, forms, lib stores |
| JS-side grouping in analytics | Medium | `admin-analytics.ts` |
| Tailwind class soup | Low | multiple components |
| Magic strings (ledger kinds) | Low | `wallet.ts` |
