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

## Wave 0 — Quick wins (clear the noise) · ~half a day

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

## Wave 1 — Backend foundations (isolated, unblocks testing) · ~3–4 days

Backend god-files are lower-risk than the frontend ones (pure functions, no render lifecycle) and splitting them **unblocks unit-testing the money paths**. Extract the shared helpers first, then split the files that use them.

### BE-1 · Extract `withTx` transaction helper
- **Severity:** Med · **Effort:** half a day · **Risk:** low
- **Where:** identical `db.transaction(async (tx) => …)` in `chats.ts` (3×) and `wallet.ts` (6+×).
- **Do:** Add `withTx<T>(fn: (tx) => Promise<T>): Promise<T>` to a db util module. Convert call sites. Pure mechanical.
- **Done when:** no raw `db.transaction(` remains in `chats.ts`/`wallet.ts`; behavior identical; tests green.

### BE-2 · Extract upstream-error handling
- **Severity:** High · **Effort:** half a day · **Risk:** low
- **Where:** `logUpstreamError` + `classifyUpstreamError` copy-pasted across the **5** proxy routes: `api/chat`, `connection/test`, `connection/key`, `connection/models`, `connection/oauth/openrouter`. _(Audit corrected the earlier "20+" claim to 5.)_
- **Do:** Add `handleUpstreamError(scope, status, detail)` to `lib/upstream-error.ts` (the classifier already lives there per the error-sanitization memory). Route handlers call the one helper. Preserve the `ERROR_MARKER` stream channel contract — don't leak raw provider/ST bodies.
- **Done when:** all 5 routes call the shared helper; sanitization behavior unchanged; new proxy routes have an obvious thing to call.

### BE-3 · Standardize row-mapping
- **Severity:** Med · **Effort:** half a day · **Risk:** low
- **Where:** hand-written row→object mapping in `usage-log.ts` (156–182), `admin-analytics.ts` (104–109), `chats.ts` (100–114), `lorebooks.ts` (76–97).
- **Do:** Lean on Drizzle `$inferSelect` and a small mapper per table so a schema column change touches one place. Where raw SQL returns loose JSON (`String(x.model)`, `Number(r.cost_usd)`), add a single boundary-validation mapper instead of scattered casts.
- **Done when:** column changes are single-site; no bare `String(x.…)`/`Number(r.…)` casts scattered across analytics.

### BE-4 · Split `chats.ts` (1104 → ~3 files) + collapse the 11 mutations
- **Severity:** High · **Effort:** 1–1.5 days · **Risk:** med · **Depends on:** BE-1
- **Where:** `src/lib/chats.ts`.
  - `withLock`/`writeChains` locking (~178–210) → **`chat-locks.ts`**
  - throttled stats refresh + timers (293–356) → **`chat-stats.ts`**
  - the **11 mutation functions** repeating read → validate → mutate → commit-under-lock (672–914) → collapse into one **`mutateChat(userId, chatId, fn)`**.
- **Do:** Move locking and stats out first (mechanical). Then introduce `mutateChat` and rewrite the 11 functions as thin wrappers passing a mutator `fn`. Each rewrite is individually verifiable against existing chat tests.
- **Done when:** `chats.ts` is core read/write only; the 11 functions share one lock-mutate path; `STATS_THROTTLE_MS` lives in `chat-stats.ts`; all chat tests green.

### BE-5 · Split `wallet.ts` (1029 → core + analytics)
- **Severity:** High · **Effort:** 1 day · **Risk:** med · **Depends on:** BE-1
- **Where:** `src/lib/billing/wallet.ts`.
  - Read-only analytics — `getNegativeWallets` (256–291), `getClawbackEvents` (311–352), `getPlatformStats`'s 5 window-function queries (519–616) → **`wallet-analytics.ts`**.
  - Mutations (`withWalletLock` + the 12+ writers, 76–96) stay in `wallet.ts`.
- **Do:** Move the read-only query builders to the new module; they become independently cacheable and the mutation file stays focused on the ledger.
- **Done when:** `wallet.ts` is mutations + reserve/settle only; analytics dashboards import from `wallet-analytics.ts`; billing tests green. (Pairs naturally with QW-4 pruning `ReserveOk`/`ReserveBlocked`.)

### BE-6 · Export ledger-kind constants
- **Severity:** Low · **Effort:** 30 min · **Risk:** low · **Do with:** BE-5
- **Where:** magic strings `"debit"`/`"credit"`/`"chargeback"`/`"inference"` in `wallet.ts` (10+ sites).
- **Do:** Export a `const LEDGER_KIND = { … } as const` + union type; replace string literals.
- **Done when:** no bare ledger-kind string literals in `wallet.ts`.

### BE-7 · Make `admin-analytics.ts` SQL-consistent
- **Severity:** Med · **Effort:** 1 day · **Risk:** med — correctness + perf
- **Where:** `src/lib/admin-analytics.ts` (733). Inconsistent: some metrics aggregate in SQL, others load all rows and `GROUP BY` in JS.
  - `modelPerCharacter` loads all rows then reduces in JS (146–176)
  - `chatRunStats` loops all users and loads full chat files per user (335–355) — the worst offender, scales with user count
  - `userModels` mixes query builder with raw SQL (363–387)
- **Do:** Push grouping into SQL (`GROUP BY`, window functions) in a dedicated `analytics-sql.ts`. `chatRunStats` is the priority — it's an N-query-per-user pattern. Validate each rewritten metric returns identical numbers against current output before swapping.
- **Done when:** no "load all rows, group in JS" remains; analytics page numbers match pre-refactor; query count is bounded, not per-user.

---

## Wave 2 — Slim `api/chat/route.ts` (the 6× outlier) · ~2 days

### BE-8 · Decompose `api/chat/route.ts` (857 → thin orchestrator)
- **Severity:** High · **Effort:** 2 days · **Risk:** med-high (the money + streaming path) · **Depends on:** BE-2, BE-5
- **Where:** `src/app/api/chat/route.ts` — entire pipeline inline in one POST.
  - Summarisation: token budgeting, cost calc, debit (312–406) → **`chat-summarisation.ts`**
  - Vector memory: embed, recall, RRF fusion (408–463) → **`chat-memory.ts`**
  - Pre-flight reserve + upstream failover loop + BYOK fallback (528–685) → **`chat-billing.ts`** (reserve/settle)
  - Stream pump + fire-and-forget settle (700–857) → keep in route or **`chat-stream.ts`**
- **Do:** Extract one concern per PR if you can (memory → billing → summarisation), re-running the gated HTTP chat→debit test after each. The route should end as a thin orchestrator that wires these together. This is what makes the money paths unit-testable in isolation (the whole point).
- **Risk note:** this path carries the fake-inference billing seam and provider-failover. Lean on `LOOB_FAKE_INFERENCE` deterministic tests; verify reserve→settle still debits correctly after each extraction.
- **Done when:** `route.ts` is well under 300 lines and reads as orchestration; billing/memory/summarisation are independently importable and tested; failover + BYOK fallback behavior unchanged.

### BE-9 · (Optional, same wave) flatten the `chat-sessions/[chatId]` PATCH cascade
- **Severity:** Med · **Effort:** half a day · **Risk:** med
- **Where:** `chat-sessions/[chatId]` PATCH (63–154), a 7-branch if/else that can't batch.
- **Do:** Convert to a dispatch map keyed by operation; allow batched ops. Also move the inline secret-write in `connection/test/route.ts` (49–64) out of validation into an explicit step.
- **Done when:** PATCH dispatches by operation; no side-effecting writes buried inside validation branches.

### BE-10 · (Optional) split `prompt-composer.ts` `compose()`
- **Severity:** Med · **Effort:** 1 day · **Risk:** med
- **Where:** `compose()` (151–470) does lorebook filtering + system-block assembly + budget calc + history trimming + depth injection in one pass.
- **Do:** Extract `compose-system.ts` / `compose-budget.ts` / `compose-memory.ts`. Defer if Wave 2 has drained your risk budget — this one is lower-urgency.

---

## Wave 3 — Frontend foundation (highest cross-cutting leverage) · ~3–4 days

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

## Wave 4 — Decompose the god-components · ~4–5 days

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

## Wave 5 — UI primitives, code-splitting, finish line · ~2–3 days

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

## Recommended sequencing & rationale

```
Wave 0  Quick wins ───────────────► trustworthy gate, momentum         (½ day)
Wave 1  Backend helpers + splits ─► isolated, unblocks money tests      (3–4 d)
Wave 2  Slim chat/route.ts ───────► depends on BE-2, BE-5               (2 d)
Wave 3  API client + hooks ───────► #1 leverage; prereq for Wave 4      (3–4 d)
Wave 4  Decompose components ─────► clears 36 lint warns as side effect (4–5 d)
Wave 5  Primitives, splitting ────► polish + bundle wins               (2–3 d)
```

**Why this order, not the audit's "#1 = API client first":** the audit ranks by *leverage*, which is correct — but the API client touches the most files and is most valuable when the god-components consume it. Doing Wave 1 (isolated backend) first lets you build the muscle on low-risk PRs and get the money paths testable, *then* tackle the high-surface frontend foundation, *then* the decomposition that depends on it. If you'd rather lead with the headline leverage item, FE-1 can run in parallel with Wave 1 — they don't touch the same files.

**Parallelizable:** Wave 0 ∥ Wave 1; FE-1 (Wave 3) ∥ Wave 1. Backend and frontend tracks barely overlap, so two people (or two sessions) can run them concurrently.

---

## Tracker

| ID | Task | Wave | Sev | Effort | Done |
| --- | --- | --- | --- | --- | --- |
| QW-1 | Dead eslint-disable + anon default export | 0 | Low | 15m | ☑ |
| QW-2 | Drop `forwardRef` in `button.tsx` | 0 | Low | 20m | ☑ (already done) |
| QW-3 | `knip.json` with real entry points | 0 | Low | 1h | ☑ |
| QW-4 | Prune unused exports | 0 | Low | 1–2h | ☑ |
| BE-1 | `withTx` helper | 1 | Med | ½d | ☐ |
| BE-2 | Extract upstream-error handling | 1 | High | ½d | ☐ |
| BE-3 | Standardize row-mapping | 1 | Med | ½d | ☐ |
| BE-4 | Split `chats.ts` + `mutateChat` | 1 | High | 1–1.5d | ☐ |
| BE-5 | Split `wallet.ts` (analytics out) | 1 | High | 1d | ☐ |
| BE-6 | Ledger-kind constants | 1 | Low | 30m | ☐ |
| BE-7 | `admin-analytics.ts` SQL-consistent | 1 | Med | 1d | ☐ |
| BE-8 | Slim `api/chat/route.ts` | 2 | High | 2d | ☐ |
| BE-9 | Flatten chat-sessions PATCH (opt) | 2 | Med | ½d | ☐ |
| BE-10 | Split `prompt-composer.compose()` (opt) | 2 | Med | 1d | ☐ |
| FE-1 | `api-client` + validators + SWR hook | 3 | High | 2d | ☐ |
| FE-2 | `useAsyncAction` | 3 | Med | ½d | ☐ |
| FE-3 | `useUrlSearchState` | 3 | Med | ½d | ☐ |
| FE-4 | `useInlineEdit` | 3 | Low | ½d | ☐ |
| FE-5 | Decompose `chat-panel.tsx` | 4 | High | 2d | ☐ |
| FE-6 | Decompose `connection-form.tsx` | 4 | High | 1.5d | ☐ |
| FE-7 | Decompose `discover-browser.tsx` | 4 | Med | 1d | ☐ |
| FE-8 | UI primitives (`IconButton` etc.) | 5 | Low | 1d | ☐ |
| FE-9 | `next/dynamic` code-splitting | 5 | Med | ½d | ☐ |
| FE-10 | `SortKey` unions + kill casts | 5 | Low | 2h | ☐ |
| FE-11 | Finish React 19 hooks sweep | 5 | Med | — | ☐ |
| FE-12 | Prefetch model lists server-side | 5 | Low-Med | ½d | ☐ |

**Target end-state signal metrics** (update the audit table as you go):

| Metric | Now | Target |
| --- | --- | --- |
| Largest source file | `chat-panel.tsx` 1210 | < 400 |
| God files (>1000 LOC) | 3 | 0 |
| `api/chat/route.ts` | 857 | < 300 |
| Raw `fetch()` in components | 69 / 27 files | routed through `api-client` |
| Max `useState` in one component | 22 (`connection-form`) | < 8 |
| `eslint .` warnings | ~~55~~ 50 (Wave 0 done) | 0 |
| knip unused exports | ~~58 + 28 types~~ 0 (Wave 0 done) | ~0 (intentional only) |
| `next/dynamic` boundaries | 0 | heavy/modal/below-fold |
