# Wave 3 — Frontend Foundation: Execution Plan

_Derived from [CODE-QUALITY-IMPROVEMENT-PLAN.md](./CODE-QUALITY-IMPROVEMENT-PLAN.md) Wave 3 (FE-1/2/3/4). Re-verified against `refactor/drizzle-query-builder-crud` on 2026-06-25 by reading the actual files. **Several of the audit's premises were stale or overstated — this plan corrects them and re-scopes accordingly.** Where this plan and the audit/parent plan disagree, this plan is the verified one. Same convention as [WAVE-1-PLAN.md](./WAVE-1-PLAN.md) / [WAVE-2-PLAN.md](./WAVE-2-PLAN.md)._

This is the audit's **#1 leverage item**: the shared read/write/url/edit layer that Wave 4 consumes to decompose the god-components. The mandate (parent plan, principle 2) is **build the seam + migrate a few loud callers to prove it; leave the rest as tracked follow-up.** Do not gate any PR on converting all 27 files.

## Decision locked: **SWR** backs the read hook

The parent plan flagged "SWR vs react-query vs in-house" as a user decision. **Confirmed SWR (2026-06-25).** Rationale held up against the verified data: read-mostly app, ~45% of fetches are mount-time GETs with zero dedup/cache today, and SWR's `fallbackData` is the exact seam FE-12 needs to hand server-prefetched lists to the client hook. Smallest surface; no `QueryClientProvider` ceremony (a bare `useSWR` works without a provider). Add `swr` as a dependency in PR1.

## Premise corrections (read first)

| Parent-plan / audit claim | Verified reality | Impact |
| --- | --- | --- |
| "69 `fetch()` across 27 components" | **Confirmed: 69 / 27.** Largest callers: `connection-form.tsx` **11**, `chat-panel.tsx` **9**, `model-picker-dialog.tsx` **4**, `personas/persona-form.tsx` **4**, `lorebooks/[id]/editor.tsx` **4**, `admin/char-models/char-models-view.tsx` **4**. | scope confirmed |
| Migrate "2–3 loud callers as proof (`model-picker-dialog`, `usage-table`, one admin table)" | The two **loudest** callers (`connection-form` 11, `chat-panel` 9 — 20 of 69 fetches) are also the **Wave 4 god-components**. Migrating their fetches in FE-1 means touching those files twice (FE-1 then FE-5/FE-6). | **Proof migrations target NON-god-component callers:** `model-picker-dialog` (4), `usage-table` (race-guarded read), `char-models-view` (admin, 4). `connection-form`/`chat-panel` fetches migrate **as part of their Wave 4 decomposition**, not here. |
| "each [fetch] re-hand-rolling … an unchecked cast (`as { ok?; models? }`)" | Confirmed: **30+ inline `as Type` casts**, no runtime validation. Zod is used **server-side only** (22+ route imports); **zero** client-side response validation. No shared `api-client`/`http`/`validators` exists (`analytics-client.ts` is event-tracking, not a fetch wrapper). | FE-1 validators are greenfield; the server zod schemas are a reference, not directly importable (request ≠ response shapes). |
| "centralize … the one place to add auth headers later" | Auth is **implicit same-origin cookies** — zero `credentials:`/`Authorization` headers anywhere (cookie rides along automatically). | `api-client` needs **no** auth-header injection today. Keep that as the documented future seam (principle 3), don't build it. |
| Only `usage-table.tsx` has a race guard (`reqId`) | Confirmed. `reqId` pattern at `usage-table.tsx:141` (3 guard checks). No other caller dedupes or guards. | The race guard becomes a **property of FE-1's `useApiQuery`** (SWR provides it), so callers that adopt the hook inherit it. Don't re-implement per-caller. |
| FE-3: "URL-sync-with-debounce **copy-pasted** between `admin-users-table` and `usage-table` … ~150 dup lines" | **Overstated.** The two tables use **different data-loading strategies**: `admin-users-table` is **URL-driven** (`go()` builds params → `router.push` → server component re-renders; **no** race guard) at **112–169**; `usage-table` is **client-fetch-driven** (debounce → `useApiQuery`-style `fetch`; **has** `reqId`; **never** calls `router.push`) at **95–176**. The genuine overlap is the **`URLSearchParams`-build + omit-on-default + debounce** logic (~30–50 lines), **not** the sync mechanism. | FE-3 re-scoped: extract the **debounced param-state primitive**, not a one-size "sync" hook. Each table keeps its distinct strategy. The reqId half belongs to FE-1, not FE-3. ~60 LOC saved, not 150. |
| FE-4: `useInlineEdit` duplicated in `chat-panel` (520–544) and lorebook `editor.tsx` (210–260) | **High divergence.** `chat-panel.saveEdit` (525–544) is an **optimistic single-string** edit with **no busy state**; lorebook `save` (244–281) is a **multi-field draft** with validation/transform + a **busy union** (`"save" \| "delete" \| null`) + error state. Shared surface is thin (`draft` + `begin` + `cancel`). | FE-4 is **genuinely Low value now** (~20–30 LOC). Either ship a **minimal** `{ draft, begin, cancel }` seam or **fold it into FE-5** (chat-panel decomposition uses it anyway). Marked optional. |
| (not in parent plan) | **There is no React test harness** — no vitest/jest/`@testing-library`. All `test:*` scripts are `tsx` **node** scripts testing **pure logic** (e.g. `connection-picker-tests.ts`, `validation-tests.ts`). | Hooks can't be unit-tested without introducing a harness (out of scope). **Verification model below** leans on tsc + eslint + node-tests for the *pure* pieces + manual `/browse` QA on migrated callers. |

Existing infra confirmed present:
- `src/lib/hooks/` exists (one hook: `use-coarse-pointer.ts`) — the home for the new hooks.
- `zod@^4.4.3` already a dependency (server-side). Reusable for client validators.
- A debounced-fetch pattern already exists in `token-count.tsx` (mount POST → `/api/tokens`, ~33–48) — a model for the read hook, not a target.
- `lib/analytics-client.ts` — event tracking only; **not** a fetch wrapper. Don't extend it.

## The gate (run after every PR)

```bash
npx tsc --noEmit          # 0 errors
npx eslint .              # 0 errors; warnings MUST NOT increase (baseline: 50 — 36 set-state-in-effect, 6 purity, 5 static-components, 3 refs)
npx knip                  # unused-export count must not increase
npm run test:validation   # + any pure-logic node test the PR adds (validators / param-builder)
```

**Verification model (no React test harness):**
1. **Pure pieces get node tests.** The zod response validators (FE-1) and the URL param-string builder (FE-3) are pure functions — test them as `tsx` node scripts in the existing pattern (`scripts/*-tests.ts` + a `test:*` npm script), mirroring `connection-picker-tests.ts`. This is where the real regression safety lives.
2. **Hooks + migrated callers get manual `/browse` QA.** After each migration PR, drive the affected UI: model picker opens + lists + switches model; usage table filters/paginates/race-survives rapid typing; admin tables filter via URL. Confirm no behavior change (the whole point — these are behavior-preserving refactors).
3. **eslint warning count is a hard gate.** Wave 3 should not *increase* warnings; some `set-state-in-effect` may clear as effects move into the SWR hook, but the bulk clear in Wave 4. Don't hand-patch them here.

A purely structural migration must leave `tsc`/test counts identical. A behavior change in QA means the migration wasn't behavior-preserving — stop and reconcile.

---

## Recommended PR order

Ordered by dependency and risk (low → high). FE-1 is the spine; FE-2 depends on it (shared error shape); FE-3/FE-4 are independent and re-scoped smaller.

```
PR1  FE-1a  lib/api-client.ts + lib/validators.ts (+ node test)   foundation, no callers     ¾d
PR2  FE-1b  lib/hooks/use-api-query.ts (SWR) + migrate 3 callers   model-picker/usage/char-models  1d
PR3  FE-2   lib/hooks/use-async-action.ts + migrate ≥3 write sites lorebook/char-models/admin  ½d
PR4  FE-3   lib/hooks/use-url-search-state.ts + migrate 2 tables   usage-table + admin-users   ½d
--- optional / foldable ---
PR5  FE-4   lib/hooks/use-inline-edit.ts (minimal) OR fold into FE-5                            ½d
```

Rationale: split FE-1 into **foundation (PR1)** and **hook + migrations (PR2)** so the typed client + validators land and get a node test *before* any caller churns — keeps the proof migrations small and reviewable. FE-2 next because it's the write counterpart and reuses FE-1's `ApiError` shape. FE-3 and FE-4 are independent; FE-4 is last and optional.

**Do NOT touch `connection-form.tsx` or `chat-panel.tsx` in this wave.** Their 20 fetches migrate during Wave 4 decomposition (FE-5/FE-6), where the files are being rewritten anyway. Touching them now = double work + double review risk on the two largest files.

---

## PR1 · FE-1a — `lib/api-client.ts` + `lib/validators.ts`

- **Risk:** low (additive; no caller changes) · **Effort:** ¾d
- **Where:** new `src/lib/api-client.ts`, new `src/lib/validators.ts`. No existing files change.
- **Do:**
  1. `api-client.ts` — a typed wrapper over `fetch` that centralizes what all 69 sites hand-roll:
     - sets `Content-Type: application/json` on bodied requests; serializes the body.
     - parses JSON with the defensive `.catch(() => ({}))` once, internally.
     - normalizes errors to a single `ApiError { status: number; message: string }` (today callers do `j.error ?? fallback` ad hoc — centralize it: read `{ error }` off the body, fall back to status text).
     - **validates the response** against an optional zod schema arg (the boundary cast dies here).
     - handles the **blob** path (`admin/chats/export` does `res.blob()` + `Content-Disposition`) — expose `apiBlob()` or a `raw` escape hatch so that caller isn't forced through JSON.
     - relies on **implicit cookies** (same-origin) — no auth header. Leave a one-line comment marking that as the future seam.
     - Shape: `apiGet<T>(url, schema?)`, `apiSend<T>(method, url, body?, schema?)` (or one `api()` with options). Keep it ~60–90 LOC.
  2. `validators.ts` — zod schemas for the response bodies the **proof-migration** callers need: `ModelsResponse` (`{ models?: ModelInfo[] }`), `ConnectionKeys` (`{ keys?: Record<…> }`), `UsageResult`, `AdminCatalogView` / `{ report: HealthReport }`. **Only** the schemas PR2 consumes — don't speculatively schema all 27 endpoints (principle 3).
- **Caution:** the `as Type` casts today are *permissive* — responses sometimes omit fields. Make schemas tolerant (`.optional()`, `.passthrough()` where the server sends extra) so validation doesn't reject currently-working responses. The goal is "stop casting blindly," not "tighten the contract" — that's a separate, behavior-changing PR.
- **Done when:** both modules exist, exported, `tsc`/`eslint`/`knip` green (knip will flag them unused until PR2 — acceptable within the same wave; note in `knip.json` ignore or land PR1+PR2 close together).
- **Tests:** new `scripts/validators-tests.ts` (`npm run test:validation` or a new `test:validators`) — feed each schema a representative real response payload + a malformed one; assert parse/throw. Pure, fits the existing node-test pattern.

## PR2 · FE-1b — `use-api-query.ts` (SWR) + migrate 3 proof callers

- **Risk:** low–med (changes 3 real callers; behavior must be identical) · **Effort:** 1d · **Depends on:** PR1
- **Where:** new `src/lib/hooks/use-api-query.ts`; migrate `model-picker-dialog.tsx`, `usage/usage-table.tsx`, `admin/char-models/char-models-view.tsx`.
- **Do:**
  1. `useApiQuery<T>(key, schema?, opts?)` — thin `useSWR` wrapper: `key` is the URL (or `null` to skip, for the open-gated model picker); fetcher = `apiGet(url, schema)`. Returns `{ data, error, isLoading, mutate }`. Accept `fallbackData` in `opts` (the FE-12 seam). SWR gives dedup + cache + revalidation + the race-safety `usage-table` hand-rolled.
  2. **`model-picker-dialog.tsx`** (112–151): replace the `loadModels` mount-callback + `loadedOnce` flag with `useApiQuery` per source (key `null` until `open`, so it loads on open exactly as today). The `apply()`/`toggleFavorite()` POSTs (307, 344) are **mutations** → leave for PR3's `useAsyncAction` (or convert in this PR via `apiSend` directly, no hook). Kill the `as { models?: ModelInfo[] }` casts.
  3. **`usage-table.tsx`** (141–180): replace the `reqId` + manual `load`/`useEffect` with `useApiQuery(endpoint?params, UsageResult)`. SWR's keyed dedup replaces the hand-rolled `reqId` guard — verify rapid-filter typing doesn't show stale data. Keep the debounced `q` (that moves to FE-3, but for now leave the debounce in place; FE-3 folds it).
  4. **`char-models-view.tsx`** (35–46): replace the mount `.then().catch()` health fetch (note the existing `live = true` cleanup **typo** — should be `false`; fix it in passing since SWR removes the flag entirely) with `useApiQuery`. The reload/health/edit POSTs (51, 61, 80) are mutations → PR3.
- **Caution:** the model picker's load-on-open semantics (`open && !loadedOnce`) must be preserved — use SWR's conditional key (`open ? url : null`) so it doesn't fetch while closed. Don't introduce focus-revalidation where the old code fetched once (set `revalidateOnFocus: false` if a caller's data was previously load-once and refetch would surprise the user — decide per caller).
- **Done when:** the 3 callers use `useApiQuery`, no longer cast responses, no hand-rolled loading/`reqId`; `api-client`+validators now have ≥3 consumers (knip clean); a follow-up issue tracks the remaining ~22 callers (explicitly excluding `connection-form`/`chat-panel`, owned by Wave 4).
- **Tests:** `/browse` QA — model picker opens/lists/switches; usage table filters + rapid-type race; char-models health renders. Full gate.

## PR3 · FE-2 — `use-async-action.ts` (write counterpart) + migrate ≥3 sites

- **Risk:** low · **Effort:** ½d · **Depends on:** FE-1 (shares `ApiError`)
- **Where:** new `src/lib/hooks/use-async-action.ts`; migrate `lorebooks/[id]/editor.tsx` (save 244–281, remove 284–298), `char-models-view.tsx` (reload/health/edit), `admin/admin-user-actions.tsx` (35, 59).
- **Do:** `useAsyncAction(fn)` → `{ run, busy, error, reset }`, wrapping `fn` in `try/catch/finally`: `setBusy(true)` → `await fn(...)` → capture `ApiError` into `error` → `finally setBusy(false)`. The ~26 hand-rolled `setBusy(true)…finally` blocks collapse to this.
- **Caution — the busy-union wrinkle:** lorebook `editor.tsx` uses `busy: "save" | "delete" | null`, not a boolean, to disable the right control. Don't force everything to boolean. Provide for it one of two ways (pick the simpler at implementation): **(a)** two `useAsyncAction` instances (one per action) — cleanest when actions are independent; or **(b)** a keyed overload `run(key, fn)` exposing `busyKey: string | null`. Recommend **(a)** unless a site has many actions sharing one control. Also preserve each site's **error surface**: some `setError(string)`, lorebook uses inline error, `admin-user-actions` returns `false` + sets error, char-models is mostly silent — `useAsyncAction` exposes `error`; the caller decides how to render it (don't centralize rendering).
- **Done when:** the hook exists and replaces the boilerplate at ≥3 sites; `tsc`/eslint green; QA confirms save/delete/reload still disable their buttons + surface errors identically.
- **Tests:** `/browse` QA on lorebook entry save/delete + char-models reload. Full gate.

## PR4 · FE-3 — `use-url-search-state.ts` (re-scoped) + migrate 2 tables

- **Risk:** low–med (two tables; URL round-trip must be identical) · **Effort:** ½d
- **Where:** new `src/lib/hooks/use-url-search-state.ts`; migrate `usage/usage-table.tsx` (95–176) + `admin/admin-users-table.tsx` (112–169).
- **Do:** Extract the **genuine** shared surface (per the premise correction — NOT a unified sync mechanism): a hook owning a typed filter-state object + a **declarative param serializer** with omit-on-default + a debounce on the free-text field.
  - `useUrlSearchState(spec)` where `spec` declares each param `{ key, default }` so the "only `params.set` when ≠ default" logic (duplicated verbatim in both tables) lives once. Returns `{ state, set, queryString, debouncedQueryString }`.
  - **admin-users-table** keeps its **URL-driven** strategy: feed `queryString` into `router.push` (its `go()` shrinks to `set(...)` + push). It relies on server re-render; **no** race guard needed.
  - **usage-table** keeps its **client-fetch** strategy: feed `debouncedQueryString` as the `useApiQuery` key (PR2 already moved it onto the hook, which provides race-safety). The debounce that currently lives inline moves into this hook.
  - Reconcile the debounce timing (admin 350ms vs usage 300ms) — pick one default (300ms), allow override via spec; note the 50ms change is immaterial.
- **Caution:** the **URL round-trip must be byte-identical** for admin-users-table (it's a shareable/bookmarkable admin URL): same param names (`q`, `chats`, `online`, `sort`, `dir`, `page`, `size`), same omit-on-default rules (`sort !== DEFAULT_SORT`, `page > 1`, etc.), same `/admin?…` vs `/admin` bare path. Capture the current query strings for a few filter combos and assert the serializer reproduces them (node test).
- **Done when:** both tables use the hook; the duplicated `URLSearchParams`-build + debounce (~60 LOC) is gone; URL behavior identical (verified); usage-table's data-load still race-safe via FE-1.
- **Tests:** new `scripts/url-search-state-tests.ts` — pure serializer assertions (state → query string for the admin spec, omit-on-default cases). `/browse` QA: both tables filter/sort/paginate; admin URL is bookmarkable.

## PR5 · FE-4 — `use-inline-edit.ts` (optional / foldable)

- **Risk:** low · **Effort:** ½d · **Status:** optional — recommend **folding into FE-5**
- **Where:** would be new `src/lib/hooks/use-inline-edit.ts`; sites `chat-panel.tsx` (520–544) + lorebook `editor.tsx` (212–281).
- **Reality check:** per the premise correction, the two sites diverge hard — `chat-panel` is an optimistic single-string edit with no busy state; lorebook is a multi-field draft with validation transform + busy union. The honest shared surface is `{ draft, begin(initial), cancel }` (~20–30 LOC saved). The `save` bodies don't generalize.
- **Decision:** **Defer into FE-5.** `chat-panel`'s decomposition (Wave 4) is already extracting its edit flow; building `useInlineEdit` now then immediately reworking it in FE-5 is churn. If a standalone PR is preferred, ship only the **minimal** `{ draft, begin, cancel }` seam (save stays per-caller, composed with FE-2's `useAsyncAction` for the persist) and migrate both sites — but do not over-build it to absorb the divergent save logic.
- **Done when (if shipped standalone):** both sites use the minimal hook for draft/begin/cancel; save flows unchanged.

---

## Tracker

| ID | Task | New file | Risk | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| FE-1a | `api-client` + `validators` (+ node test) | `lib/api-client.ts`, `lib/validators.ts` | low | ¾d | ⬜ |
| FE-1b | `useApiQuery` (SWR) + migrate 3 callers | `lib/hooks/use-api-query.ts` | low-med | 1d | ⬜ |
| FE-2 | `useAsyncAction` + migrate ≥3 write sites | `lib/hooks/use-async-action.ts` | low | ½d | ⬜ |
| FE-3 | `useUrlSearchState` (re-scoped) + 2 tables | `lib/hooks/use-url-search-state.ts` | low-med | ½d | ⬜ |
| FE-4 | `useInlineEdit` (minimal) | `lib/hooks/use-inline-edit.ts` | low | ½d | ⊘ optional — recommend folding into FE-5 (divergent save bodies; ~20–30 LOC) |

**Proof-migration callers (this wave):** `model-picker-dialog`, `usage-table`, `char-models-view`, lorebook `editor`, `admin-users-table`, `admin-user-actions`. **Explicitly deferred to Wave 4:** all `connection-form.tsx` (11) + `chat-panel.tsx` (9) fetches — they migrate during FE-5/FE-6 decomposition. **Follow-up issue:** convert the remaining ~22 non-god-component fetch sites to `api-client`/`useApiQuery` incrementally.

**Signal-metric targets (update the audit table as PRs land):**

| Metric | Now | After Wave 3 |
| --- | --- | --- |
| Shared fetch layer | none | `api-client` + `useApiQuery` + validators, ≥3 consumers each |
| Client response casts (`as Type`) | 30+ | gone in migrated callers; rest tracked |
| Client-side fetch dedup/cache/race-safety | only `usage-table` (`reqId`) | every `useApiQuery` consumer (SWR) |
| URL/debounce dup (admin-users ↔ usage) | ~60 LOC duplicated | one hook |
| New dependency | — | `swr` |
| `eslint .` warnings | 50 | ≤ 50 (no increase; bulk clears in Wave 4) |

**Carries into Wave 4:** `useApiQuery`/`useAsyncAction`/`useInlineEdit` are exactly what FE-5/FE-6/FE-7 consume to break apart `chat-panel` (1210), `connection-form` (1039), `discover-browser`. Building them on non-god-component callers here keeps the Wave 4 decomposition from also having to invent the plumbing.
