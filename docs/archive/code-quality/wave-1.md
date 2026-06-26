# Wave 1 — Backend Foundations: Execution Plan

_Derived from [CODE-QUALITY-IMPROVEMENT-PLAN.md](./CODE-QUALITY-IMPROVEMENT-PLAN.md) Wave 1. Re-verified against `refactor/drizzle-query-builder-crud` on 2026-06-25 by reading the actual files. **Several of the audit's premises were stale — this plan corrects them and re-scopes the tasks accordingly.** Where this plan and the audit disagree, this plan is the verified one._

## Premise corrections (read first)

The audit estimated some of these from old line numbers. Verified facts:

| Audit claim | Verified reality | Impact |
| --- | --- | --- |
| `db.transaction(` in `chats.ts` ×3, `wallet.ts` ×6+ | `chats.ts` ×2 (`persistChat:459`, `commitMessageChange:479`); `wallet.ts` ×1 (`:86`, already inside `withWalletLock`) | **BE-1 is nearly moot** — re-scoped below |
| `log → classify` copy-pasted across 5 proxy routes | Only `api/chat` + `connection/test` do log→classify. `connection/key`, `connection/models`, `oauth/openrouter` **only log** + return hardcoded text | **BE-2 shrinks** to 2 real dedup sites + an optional sweep |
| `chats.ts` 1104 LOC, 11 mutations | **1072 LOC, 17 mutation fns**; lock `withLock`/`writeChains` at 178–210; stats `STATS_THROTTLE_MS=4000` at 326–356 | **BE-4 collapse target is 17, not 11** |
| `wallet.ts` `getPlatformStats` has 5 window-function queries | 1030 LOC; **no window functions** anywhere — plain `SUM(...) FILTER (...)` aggregates | BE-5 split is still valid (read vs. write), framing corrected |
| `chatRunStats` loops users, loads chat files | Confirmed: `userIdsWithChats()` → `listAllChatsForExport(id)` per user. Chat data now lives in Postgres (`chat`/`chat_message`), so it **can** move to SQL | BE-7 priority confirmed |

Existing infra confirmed present:
- DB module: `src/db/index.ts` exports `db` (Drizzle) + schema. **No transaction helper yet.**
- Schema: `src/db/schema/{chat,usage,lorebook}.ts`; `$inferSelect` already used in `chats.ts` + `lorebooks.ts`.
- Gate tools all installed: `tsc`, `eslint` (`eslint.config.mjs`), `knip` (`knip.json`).
- Postgres for tests: `docker compose up -d` → `127.0.0.1:55432`; `DATABASE_URL` from `.env.local` via `scripts/test-support.ts`.

## The gate (run after every PR)

```bash
npx tsc --noEmit                 # 0 errors
npx eslint .                     # 0 errors; warning count must not increase
npx knip                         # unused-export count must not increase
npm run test:<relevant>          # see per-task "Tests" line; needs docker compose up -d
```

Purely structural moves must leave `tsc`/test counts identical. A broken test means the move wasn't behavior-preserving — stop and reconcile.

---

## Recommended PR order

Ordered by risk (low → high) and dependency. Each is one atomic PR.

```
PR1  BE-3  Row-mapping boundary helpers      isolated, unblocks BE-7        ½d
PR2  BE-6  Ledger-kind constants             trivial, precedes BE-5         ½h
PR3  BE-2  Upstream-error helper (2 sites)   isolated                       ½d
PR4  BE-1  withTx (reduced / decide-to-skip) trivial or dropped             ¼d
PR5  BE-5  Split wallet.ts (analytics out)   med risk (money)               1d
PR6  BE-4  Split chats.ts + mutateChat       med risk                       1–1.5d
PR7  BE-7  admin-analytics SQL-consistent    med risk (correctness+perf)    1d
```

Rationale for reordering vs. the audit: BE-1 was a prerequisite for BE-4/BE-5, but it's now near-moot, so it no longer gates them. Doing BE-3 first gives BE-7 its boundary mapper. BE-6 before BE-5 means the wallet split lands already using constants. The two big splits (BE-5, BE-4) sit in the middle once the cheap helpers exist; BE-7 last because it's the highest-correctness-risk.

---

## PR1 · BE-3 — Row-mapping boundary helpers

- **Severity:** Med · **Risk:** low · **Effort:** ½d
- **Goal:** one place per table converts a raw/loose row → typed object, so a column change touches one site and scattered `String(x)/Number(r)` casts disappear.

**Current state:**
- `chats.ts:100–114` (`rowToChat`) and `lorebooks.ts:74–95` (`rowToEntry`) already map from `$inferSelect` types — **leave them**, they're the model to follow.
- `usage-log.ts:156–182` (`rowFrom`) maps a loose `Record<string,unknown>` with `String(r.id)`, `Number(r.cost_usd)`, `Boolean(r.price_known)`, manual date handling — this is from raw `db.execute()`, so `$inferSelect` doesn't directly apply.
- `admin-analytics.ts` uses a `num()` helper (`:17`) + raw-SQL rows throughout.

**Do:**
1. Add a tiny boundary-validation module (e.g. `src/lib/db/row-mappers.ts` or co-locate): typed coercers `asStr`, `asNum`, `asBool`, `asDate` used by the raw-SQL mappers, replacing ad-hoc inline casts.
2. Refactor `usage-log.ts:rowFrom` to use them (one mapper for the `usageEvent` shape).
3. Leave `chats.ts`/`lorebooks.ts` as-is (already correct). Do **not** convert their already-typed mappers.
4. Defer the analytics raw-SQL mappers if they're cleaner to handle inside BE-7 — but at minimum the shared coercers exist for BE-7 to lean on.

**Done when:** no bare `String(x.…)`/`Number(r.…)` scattered in `usage-log.ts`; a single mapper per raw-SQL shape; coercer module exists for BE-7.
**Tests:** `npm run test:analytics`, `npm run test:validation`, `npm run test:schema-drift`.

---

## PR2 · BE-6 — Ledger-kind constants

- **Severity:** Low · **Risk:** low · **Effort:** ½h · **Do before BE-5**
- **Where:** `wallet.ts` — `"debit"` ×10, `"credit"` ×6, `"chargeback"` ×9, `"inference"` ×3 (also `"refund"`, `"adjustment"`).
- **Do:** Export `const LEDGER_KIND = { DEBIT:"debit", CREDIT:"credit", CHARGEBACK:"chargeback", REFUND:"refund", ADJUSTMENT:"adjustment", INFERENCE:"inference" } as const` + a union type. Replace the literals. **Caution:** some literals appear inside raw SQL `FILTER (WHERE kind = 'debit')` strings — those must stay valid SQL; interpolate the constant only where it's a JS value, not where it's SQL text (or use `sql` template params). Verify `test:schema-drift` still passes.
- **Done when:** no bare ledger-kind literals in TS expression position in `wallet.ts`.
- **Tests:** `npm run test:billing`.

---

## PR3 · BE-2 — Upstream-error helper

- **Severity:** High · **Risk:** low · **Effort:** ½d
- **Reality:** the real duplication is **2 sites**, not 5.
  - `api/chat/route.ts` — log→classify at `623–636`, `665–666`; transport fallback `678`; mid-stream `749–750` (status=`null` for SSE → `encodeError` via `ERROR_MARKER`).
  - `connection/test/route.ts` — log→classify at `76–77`, `107–110`, `119–120`; transport `133`.
  - `connection/key`, `connection/models`, `oauth/openrouter` **only call `logUpstreamError`** then return hardcoded text — they do **not** classify.
- **Do:**
  1. Add `handleUpstreamError(scope, status, detail)` to `lib/upstream-error.ts` returning `{ code, message }` (it logs via `logUpstreamError` then `classifyUpstreamError`). The classifier already lives there.
  2. Convert the **chat** and **connection/test** sites to the one helper. Preserve: the streaming path still routes through `encodeError(code, message)` / `ERROR_MARKER` (don't collapse the wire contract); `safeProviderDetail` usage in `connection/test`; the `null`-status mid-stream call.
  3. Leave the 3 log-only routes as-is (they already share `logUpstreamError`). Optionally note in the helper's doc that new classifying routes call `handleUpstreamError`.
- **Done when:** chat + connection/test call the shared helper; sanitization unchanged (no raw provider/ST body leaks); `ERROR_MARKER` contract intact.
- **Tests:** `npm run test:pump`, `npm run test:inference`; spot-check `connection/test` manually or via existing route tests.

---

## PR4 · BE-1 — `withTx` (reduced — decide to skip)

- **Severity:** Low (downgraded from Med) · **Risk:** low · **Effort:** ¼d
- **Reality:** there are only 3 `db.transaction(` sites total, and they are **not identical**: `wallet.ts:86` is already abstracted inside `withWalletLock` (do not touch); `chats.ts:459`/`479` are distinct write primitives. A generic `withTx(fn)` that just wraps `db.transaction(fn)` adds an indirection with little payoff.
- **Recommendation:** **Skip the generic helper.** Instead, if anything, keep `withWalletLock` as the wallet seam (already exists) and leave the two chats transactions inline — BE-4 will move them into `persistChat`/`commitMessageChange` in the split anyway.
- **If you still want it:** add `withTx<T>(fn:(tx)=>Promise<T>)` to `src/db/index.ts`, convert only the two `chats.ts` sites. Do not rewrite `withWalletLock`.
- **Done when:** decision recorded; if implemented, the 2 chats sites use it and behavior is identical.
- **Tests:** `npm run test:chat-store`, `npm run test:billing`.

---

## PR5 · BE-5 — Split `wallet.ts` (analytics out)

- **Severity:** High · **Risk:** med (money path) · **Effort:** 1d · **After:** BE-6
- **Where:** `src/lib/billing/wallet.ts` (1030 LOC).
- **Move to new `wallet-analytics.ts` (read-only):** `getNegativeWallets` (256–291), `getClawbackEvents` (311–352), `getRiskCounts` (366–394), `getUserBreakdown` (475–513), `getPlatformStats` (519–616) + its `breakdown()` helper, and the `Breakdown` type. (No window functions — straight reads.)
- **Stays in `wallet.ts` (mutations + reserve/settle + user-facing reads):** `withWalletLock` (81–96), `applyLedger`, `reserveForTurn`, `settleTurn`, `recordSettleInputs`, `debit`, `releaseReserve`, `credit`, `adjust`, `clawbackForCharge`, `reconcileUnsettledReserves`, `markClawbackReviewed`, `verifyBalanceInvariant`, plus `getBalance`/`getLedger`/`getLedgerStats` (per-user reads tied to the wallet primitives).
- **Update importers:** `api/admin/billing/stats/route.ts` (`getPlatformStats`, `getUserBreakdown`, `Breakdown`) and the risk route (`getNegativeWallets`, `getClawbackEvents`, `getRiskCounts`) re-point to `wallet-analytics.ts`. `api/admin/billing` (`getBalance`/`getLedger`/`getLedgerStats`/`adjust`), `billing/ledger`, `billing/balance`, `stripe.ts` (`credit`,`clawbackForCharge`), `notify.ts` (`getBalance`) keep importing `wallet.ts`.
- **Done when:** `wallet.ts` is mutations + reserve/settle + per-user reads; admin dashboards import analytics from `wallet-analytics.ts`; all billing tests green.
- **Tests:** `npm run test:billing` (all 6 sub-suites), `npm run test:analytics`.

---

## PR6 · BE-4 — Split `chats.ts` + collapse mutations

- **Severity:** High · **Risk:** med · **Effort:** 1–1.5d
- **Where:** `src/lib/chats.ts` (1072 LOC). Do in two sub-steps, each independently gated:

**6a — Mechanical extraction (no behavior change):**
- `withLock`/`writeChains`/`lockKey`/`POINTERS_KEY` (178–210) → **`chat-locks.ts`** (export `withLock`, the pointers key).
- `STATS_THROTTLE_MS` + `statsState` + `runStatsRefresh` + `scheduleStatsRefresh` (326–356) → **`chat-stats.ts`**.
- `chats.ts` re-imports both. Gate: `tsc`/tests identical.

**6b — Collapse the 17 mutations via `mutateChat`:**
- The 17 exported writers (`getOrCreateActiveChat`, `startNewChat`, `setActiveChat`, `appendMessage`, `setSummary`, `setVectorIndexed`, `editMessage`, `setMessageHidden`, `addSwipe`, `selectSwipe`, `setSwipes`, `truncateMessages`, `renameChat`, `setAuthorsNote`, `deleteChat`, `clearChat`, `deleteChatsForCharacter`) repeat read → validate → mutate → commit-under-lock.
- Introduce `mutateChat(userId, chatId, fn)` encapsulating: acquire `withLock`, read chat, run mutator `fn(chat)`, persist under transaction, schedule stats refresh. Rewrite the message/metadata mutators (`appendMessage`, `setSummary`, `setVectorIndexed`, `editMessage`, `setMessageHidden`, `addSwipe`, `selectSwipe`, `setSwipes`, `truncateMessages`, `renameChat`, `setAuthorsNote`, `clearChat`) as thin wrappers.
- **Caution:** the pointer-oriented ones (`getOrCreateActiveChat`, `startNewChat`, `setActiveChat`, `deleteChat`, `deleteChatsForCharacter`) use `POINTERS_KEY` and operate across chats — they may **not** fit a single-chat `mutateChat(chatId, fn)` shape. Keep those on the lock directly rather than forcing the abstraction. Convert one wrapper at a time, running `test:chat-store` after each.
- **Done when:** `chats.ts` is core read/write + the 17 thin wrappers; locking in `chat-locks.ts`; `STATS_THROTTLE_MS` in `chat-stats.ts`; all 17 importers still resolve; chat tests green.
- **Tests:** `npm run test:chat-store`, `npm run test:chat-export`, `npm run test:concurrency` (locking still correct).

---

## PR7 · BE-7 — `admin-analytics.ts` SQL-consistent

- **Severity:** Med · **Risk:** med (correctness + perf) · **Effort:** 1d · **After:** BE-3
- **Where:** `src/lib/admin-analytics.ts` (733 LOC). Most metrics already aggregate in SQL; **4** load-all-then-group-in-JS offenders:
  - `chatRunStats` (335–346) — **priority**: N-query-per-user (`userIdsWithChats()` → `listAllChatsForExport(id)`). Now that chats are in Postgres, replace with bounded SQL over `chat`/`chat_message` (durations via `min/max(created_at)` grouped per chat).
  - `modelPerCharacter` (146–176) — push the top-model-per-character into SQL (`DISTINCT ON` or a ranked subquery).
  - `userChatModels` (425–464) and `chatModelTimelines` (694–716) — group/timeline in SQL.
  - `userModels` (363–387) — already single-user-scoped (not N+1); just unify the query-builder/raw-SQL mix, low priority.
- **Do:** put the new grouped queries in a dedicated `analytics-sql.ts` (or alongside, using BE-3's coercers). **Before swapping each metric, capture current output and assert the rewritten version returns identical numbers** (the analytics smoke test is the harness for this).
- **Done when:** no "load all rows, group in JS" remains; `chatRunStats` query count is bounded (not per-user); analytics page numbers match pre-refactor.
- **Tests:** `npm run test:analytics`, `npm run test:schema-drift` (raw-SQL drift guard).

---

## Tracker

| ID | Task | Risk | Effort | Status |
| --- | --- | --- | --- | --- |
| BE-3 | Row-mapping boundary helpers (`src/db/coerce.ts`) | low | ½d | ☑ |
| BE-6 | Ledger-kind constants (`LEDGER_KIND`, derived union) | low | ½h | ☑ |
| BE-2 | Upstream-error helper (`handleUpstreamError`, 4 sites) | low | ½d | ☑ |
| BE-1 | `withTx` | low | ¼d | ⊘ skipped — only 3 transaction sites, none identical, wallet already wraps via `withWalletLock`; no dedup payoff |
| BE-5 | Split `wallet.ts` → `wallet-analytics.ts` (1030 → 679) | med | 1d | ☑ |
| BE-4 | Split `chats.ts` (→ `chat-locks` + `chat-stats`) + `mutateChat` (1072 → 974) | med | 1–1.5d | ☑ |
| BE-7 | `chatRunStats`/`userChatRuns` → bounded SQL (N+1 killed) + seeded numeric test | med | 1d | ◑ core done; deferred `modelPerCharacter`/`userChatModels`/`chatModelTimelines` (single-query JS-grouping, not N+1) |

**Landed commits** (branch `refactor/drizzle-query-builder-crud`):
`38a8d8753` BE-3 · `ffb317617` BE-6 · `f94daaaaa` BE-2 · `7afb73789` BE-5 · `9947b8ce7` BE-4(6a) · `7ff1d33e4` BE-4(6b) · `1319b0a2d` BE-7.

**New files:** `src/db/coerce.ts`, `src/lib/billing/wallet-analytics.ts`, `src/lib/chat-locks.ts`, `src/lib/chat-stats.ts`, `scripts/analytics-chatrun-tests.ts`.

**Follow-up (a small Wave-1 tail):** push `modelPerCharacter` (top-model-per-character), `userChatModels`, and `chatModelTimelines` grouping into SQL. These are single-query-then-group-in-JS (memory/style, not the N+1 perf class), so they were deferred to keep this wave's correctness risk bounded.

**Prereq for the suite:** `docker compose up -d` (Postgres on `127.0.0.1:55432`), `DATABASE_URL` in `.env.local`. Don't run `next build` while `next dev` is live (shared `.next`).
