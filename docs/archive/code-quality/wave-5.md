# Wave 5 — UI Primitives, Code-Splitting, Finish Line: Execution Plan

_Derived from [CODE-QUALITY-IMPROVEMENT-PLAN.md](./CODE-QUALITY-IMPROVEMENT-PLAN.md) Wave 5 (FE-8…FE-12). Re-verified against `main` on 2026-06-25 (post-Wave-4 merge) by reading the actual files + two structural sweeps. **The parent plan's Wave 5 line references all predate the Wave 4 refactor and are stale** — every `file:line` below is freshly verified. Same convention as [WAVE-1](./WAVE-1-PLAN.md)/[2](./WAVE-2-PLAN.md)/[3](./WAVE-3-PLAN.md)/[4](./WAVE-4-PLAN.md)-PLAN.md._

Wave 5 is the polish wave: extract the duplicated Tailwind class strings into primitives (FE-8), lazy-load the heavy interaction-triggered components (FE-9), finish typing + boundary validation (FE-10), drive eslint to 0 warnings (FE-11), and remove the first-paint client fetches (FE-12). Lower-risk than Wave 4 — but two of the tasks (FE-10b, FE-11) are *broader* than the parent plan implies.

## Current baseline (verified 2026-06-25, on `main`)

- **eslint:** 0 errors / **47 warnings** — `33 set-state-in-effect` + `6 purity` + `5 static-components` + `3 refs`, across ~31 files (none concentrated; max is `model-picker-dialog` 5 and `admin-users-table` 6).
- **`next/dynamic`:** **0** usages in `src/`. Every `"use client"` component ships in its route's initial JS.
- **Response casts:** **26** client-side `) as { … }` casts on `fetch`/JSON bodies survive outside `api-client` (the Wave 3 "remaining ~21 sites" follow-up — slightly more than estimated).
- God files: **0**. Largest source file: `character-form.tsx` 542, `connection-form.tsx` 533, `admin-users-table.tsx` 490.

## Premise corrections (read first)

| Parent-plan claim | Verified reality | Impact |
| --- | --- | --- |
| FE-8 line refs (`chat-panel.tsx:993`, `connection-form:944`, `discover-browser:599`) | **All stale** (Wave 4 moved everything). Current: icon-button = `ACTION_BTN` at `message-row.tsx:32`; status pill = `StatusPill` at `connection-form-fields.tsx:15`/`21`; After-Dark button moved into `discover-browser.tsx`. | Use the verified inventory in FE-8 below. |
| FE-8 "extract `<ErrorAlert>`" | **Only ONE real banner** exists (`chat-panel.tsx:385`); the other "errors" are inline `text-destructive` spans, not banners. | **Skip `<ErrorAlert>`** — a component for a single instance is speculative (principle 3). Revisit if a 2nd banner appears. |
| FE-8 `<IconButton>`/`<StatusBadge>`/`<ResponsiveGrid>`/`<FormActions>` all equally worth it | **Tiered.** `<StatusBadge>` (15+ sites, clean variant axes) and `<IconButton>` (6 + 5 hand-rolled) are real wins. `<ResponsiveGrid>` has **one** byte-identical dup pair (discover feed + skeleton); the admin metric grids diverge (gap-3, 4/5/6 cols) — marginal. `<FormActions>` is 10 trivial `flex justify-end gap-2\|3` rows — borderline (the CSS is one line; a component buys consistency, not LOC). | Scope FE-8 to StatusBadge + IconButton first; ResponsiveGrid/FormActions are low-priority follow-ons. |
| FE-9 "code-split `chat-panel`, `connection-form`, `discover-browser`" | Those are **route-page** components — Next.js **already route-splits them** per segment; an explicit `dynamic()` is redundant (and `chat-panel` is above-the-fold-critical — lazy-loading it would *hurt*). The real wins are **interaction-triggered modals rendered inside an already-loaded route**. | FE-9 targets **modals/dialogs** (`model-picker-dialog` is the headline — 536 LOC, opened from the chat header), not route pages. |
| FE-10 "define `SortKey` unions" | **Mostly already done.** `discover-browser.tsx:35` and `platform-overview.tsx:107` are already unions; `discover`'s `e.target.value as SortKey` is the benign DOM cast (leave). **Only `admin-users-table.tsx` has a bare `string` sort prop** — a ~3-line `AdminSortKey` union. | FE-10a is tiny. |
| FE-10 "kill remaining response casts" (framed as 2 hr) | **26 unvalidated casts across ~16 files** (chat/character/persona/lorebook actions, settings/billing forms, import, token-count). This is the Wave 3 deferred follow-up, **not** a 2-hour job. | Split into **FE-10b** — a real 2–3 PR migration to `apiSend` + validators. |
| Wave 5 "clears … " / "0 warnings" easy | The **33 `set-state-in-effect`** span ~24 files and need *per-site judgment* (several are legitimate post-SSR hydration/prop-sync patterns — incl. ones Wave 4 moved verbatim into `use-nsfw-gate`/`use-connection-test`/`use-openrouter-oauth`/`discover-feed`). Not a mechanical sweep. | FE-11 is incremental, file-by-file; budget accordingly. |
| (not in parent plan) | **There is still no React/component test harness** (only `tsx` node scripts for pure logic). Waves 1–4 — including the streaming/money path — have **no automated behavior coverage.** | See the **Recommended addition** below — it's higher-leverage than any single Wave 5 task. |

## The gate (run after every PR)

```bash
npx tsc --noEmit          # 0 errors
npx eslint .              # 0 errors; warnings MUST NOT increase (baseline 47) — and FE-11 drives it DOWN
npx knip                  # unused-export count must not increase
npm run test:validators && npm run test:url-search-state   # + any pure node test a PR adds
```

FE-9 additionally verifies with **`/benchmark`** (bundle size before/after). FE-8/FE-10/FE-12 are behavior-preserving → `/browse` QA on touched surfaces. There's no React test harness, so rendered behavior is verified manually (the standing caveat from Waves 3–4).

---

## Recommended addition (flag to the user) · T-1 — test harness

**Not in the parent plan, but the single highest-leverage quality move available**, and a prerequisite for trusting every refactor we've shipped. Recommend slotting it **before/alongside** Wave 5.

- **Add:** `vitest` + `@testing-library/react` + `@testing-library/dom` + `jsdom`/`happy-dom` + `msw` (mock `fetch`). `playwright` to replace the hand-rolled `tsx` "e2e" scripts.
- **First targets (where the risk is):** the Wave 4 hooks that moved wire-contract/money logic — `use-message-streaming` (FINAL_MARKER/ERROR_MARKER decode + rollback), `use-chat-messages` (swipe invariants, optimistic+rollback), `use-connection-test`, `use-discover-filters` (push/replace/pop). MSW lets these run without a server.
- **Done when:** `npm test` runs Vitest; ≥1 real test per Wave 4 hook; Playwright covers the fake-inference chat→debit→402 path.
- **Decision needed:** is this in-scope for this pass, or tracked separately? (Recommend in-scope — it de-risks FE-8…FE-12 too.)

---

## Recommended PR order

Dependency/risk-ordered. FE-10a and FE-8 are safe warm-ups; FE-11 is the long tail; FE-12 depends on FE-6 (done).

```
FE-10a  AdminSortKey union (~3 lines)                          15 min   ▁ trivial
FE-8a   <StatusBadge variant size>  (15+ sites)                ¾d       ▂ highest-dup win
FE-8b   <IconButton variant size>   (ACTION_BTN + 5 sites)     ½d       ▂
FE-9    next/dynamic the modals (model-picker first)           ½d       ▂ + /benchmark
FE-12   server-prefetch model lists → fallbackData (×2)        1d       ▃
FE-10b  migrate 26 response casts → apiSend + validators       2–3 PRs  ▃ Wave-3 debt
FE-11   eslint 47 → 0 (per-file, ~24 files)                    var.     ▃ long tail
--- low priority / optional ---
FE-8c   <ResponsiveGrid> (1 real dup) + <FormActions> (10 trivial rows)  ½d
```

---

## FE-8 · Extract UI primitives

- **Risk:** low (presentational) · **Where:** new `src/components/ui/*`. Behavior-preserving — same rendered classes, one source.

### FE-8a — `<StatusBadge variant size>` (do first; biggest dedup)
The rounded-full colored pill is hand-rolled in **15+ places** with drifting spacing. Verified sites:
- `connection-form-fields.tsx:15` (emerald "Connected") + `:21` (destructive "error") — the `StatusPill` to promote.
- admin "active" dot-pill: `admin/page.tsx:244`, `admin-users-table.tsx:269` & `:371`, `users/[userId]/page.tsx:278` (emerald, `px-2.5 py-0.5`, animated pulse dot).
- amber warnings: `admin-chat-viewer.tsx:75`, `user-activity.tsx:188`.
- primary tag-chips: `admin-users-table.tsx:269`, `users/[userId]/page.tsx:264`, `character-peek.tsx:136`, `edit-tags-dialog.tsx:132`, `model-picker-dialog.tsx:522`.
- destructive small: `admin-chat-viewer.tsx:118`.
- **Do:** `<StatusBadge variant="active" | "warning" | "error" | "info" size="sm" | "md" | "lg">` (variant = color triplet border/bg/text; size = the `px/py/text` triplet `px-3 py-1` / `px-2.5 py-0.5` / `px-1.5 py-px`). Optional `dot` prop for the animated active dot. Migrate the sites above.
- **Done when:** the badge class strings live in one component; ≥10 sites migrated; pixel-identical under QA.

### FE-8b — `<IconButton variant size>`
`ACTION_BTN` (`message-row.tsx:32`) is the canonical square icon button (6 uses in-file). Hand-rolled near-twins:
- **byte-identical glass-overlay pair** (clear dedup): `character-actions.tsx:241` + `character-peek.tsx:86`.
- divergent: `app-footer.tsx:128` (h-10, outline), `auth/auth-ui.tsx:113` (absolute password toggle), `chat-panel.tsx:436` (responsive send — a real one-off, leave).
- **Do:** `<IconButton variant="muted" | "glass" | "outline" size="sm" | "md">` (muted = `ACTION_BTN`; glass = the overlay style). Migrate `message-row` (its 6 uses + the destructive `cn(ACTION_BTN, …)` variant), the glass pair, footer, auth toggle. Leave the responsive send button (genuinely bespoke).
- **Done when:** `ACTION_BTN` is gone in favor of `<IconButton>`; the glass pair dedup'd.

### FE-8c — `<ResponsiveGrid>` + `<FormActions>` (low priority)
- **ResponsiveGrid:** only **one** byte-identical dup — `discover-feed.tsx:182` (CardGrid) and `loading-skeletons.tsx:16` (`grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5`). Extract that single spec into one shared const/component so the skeleton can't drift from the real grid. The admin metric grids (`user-activity:78`, `risk-review:176`, `analytics/page:94`&`143`, `platform-overview:329`) use `gap-3` + 4/5/6 cols — divergent one-offs; pass `cols` as a prop or leave them.
- **FormActions:** `flex … justify-end gap-2|3` button rows at 10 sites (`message-row:259`, `chat-menu:142`, `settings-form:371`, `persona-form:303`, `confirm-dialog:75`, `discord-invite-modal:106`, lorebook `editor:124`&`403`, `admin-user-actions:93`, +the styled-container ones in `connection-form:507`/`character-form:482` which keep their wrappers). A thin `<FormActions>` standardizes gap-3 + items-center + optional `wrap`. Borderline (trivial CSS) — only do it if you want the consistency guarantee.
- **Done when:** the discover grid spec is single-sourced; (optionally) the plain Cancel/Save rows use `<FormActions>`.

---

## FE-9 · Code-split heavy interaction-triggered components with `next/dynamic`

- **Severity:** Med (audit's only CRITICAL-category gap) · **Risk:** low · **Where:** the call sites that render modals conditionally. **Verify before/after with `/benchmark`.**
- **Premise correction (important):** route-page components (`chat-panel`, `connection-form`, `character-form`, `admin-users-table`) are **already split by Next per route** — don't `dynamic()` them (and never `chat-panel`, it's the critical above-fold UI). The win is **modals/dialogs that mount inside an already-loaded route but only render on interaction**, so their JS shouldn't be in the route's first load.
- **Do (priority order):**
  1. **`model-picker-dialog.tsx` (536 LOC — heaviest file, the headline).** Opened from the chat header (`connection-switcher.tsx`). `const ModelPickerDialog = dynamic(() => import("@/components/model-picker-dialog").then(m => m.ModelPickerDialog), { ssr: false })`. Biggest single bundle win — the command-palette stops shipping in the chat route's initial JS.
  2. Other interaction-only modals: `ui/confirm-dialog`, `discover/age-gate-modal`, `discord-invite-modal`, `ui/image-lightbox`, `discover/character-peek`, `edit-tags-dialog`. Each trims the initial JS of routes that mount it. Do the ones that show up in `/benchmark` as initial-bundle weight.
- **Caution:** keep a sensible `loading`/fallback (most are `ssr:false` modals → `null` fallback is fine). Don't lazy-load anything rendered on first paint.
- **Done when:** `model-picker-dialog` (+ the modal cluster) are `next/dynamic` boundaries; `/benchmark` shows the chat route's initial JS dropping; opening each modal still works (QA).

---

## FE-10 · Typed sort keys + kill unvalidated response casts

### FE-10a — `AdminSortKey` union (trivial)
- **Where:** `admin-users-table.tsx` — `sort` is typed `string` (props) and compared as bare strings; values are `"joined" | "name" | "chats" | "messages" | "tokens" | "active"` (from the column defs).
- **Do:** define `type AdminSortKey = …`, type the prop + `go()`/`onSort`. No cast needed. (Discover + platform-overview are already unions; the `as SortKey` DOM cast stays — it's type-safe at source.)
- **Done when:** admin sort keys are a union; no stringly-typed comparison.

### FE-10b — migrate the 26 surviving response casts (the real Wave-3 debt)
- **Where (verified, ~16 files):** `chat-actions.tsx:61,80`, `character-actions.tsx:98,119,144`, `edit-tags-dialog.tsx:86`, `token-count.tsx:48,154`, `settings-form.tsx:45,48`, `settings/billing/billing-form.tsx:75,81,126`, `admin/billing/admin-billing.tsx:242,264`, `platform-overview.tsx:290`, `personas/persona-form.tsx:103` + `persona-list-actions.tsx:27,62`, `lorebooks/list-actions.tsx:18` + `new/form.tsx:34,37`, `characters/character-form.tsx:110`, `import/import-panel.tsx:35,71`, `chat/chat-history-rail-actions.tsx:23`, `chat/character-details.tsx:280`.
- **Do:** two shapes —
  - **~16 simple `as { error?: string }` write actions:** swap the raw `fetch` for `apiSend(...)`. `api-client` already extracts `{ error }` into `ApiError`, so the cast just disappears — no validator needed; the caller catches `ApiError`.
  - **~10 complex body casts** (`{ settings }`, `{ entries }`, `{ lorebook }`, `{ url }`, token counts, import results): add a tolerant zod schema to `validators.ts` and pass it to `apiGet`/`apiSend`.
- **Split:** PR1 = the simple error-only sites (one sweep). PR2/3 = the complex bodies, grouped by feature (billing/settings, personas/lorebooks/characters, import/chat). Don't gate on all-at-once.
- **Done when:** no client `await res.json() … as` casts remain (knip/grep clean); migrated flows behave identically (QA).

---

## FE-11 · Drive eslint to 0 warnings (the React 19 sweep)

- **Severity:** Med · **Effort:** incremental, ~24 files · **Where:** the 47 warnings (`33 set-state-in-effect`, `6 purity`, `5 static-components`, `3 refs`).
- **Reality:** these are **not** one mechanical fix. Triage per rule:
  - **`set-state-in-effect` (33):** many are legitimate *post-SSR hydration* or *prop→state sync* (e.g. `use-nsfw-gate` reading localStorage after mount, `discover-feed` restoring scroll count, `model-picker` open-load). For each: either (a) refactor to derive-during-render / `key`-remount / event-handler, or (b) if genuinely an external-sync effect, keep it and scope a precise `// eslint-disable-next-line` with a one-line why. Goal is *intentional*, not blanket-suppressed.
  - **`purity` (6) / `static-components` (5) / `refs` (3):** smaller, targeted — usually a value computed in render that should be `useMemo`/moved out, a component defined inside another, or a ref read during render. Fix directly.
- **Do:** one PR per cluster of files (e.g. admin tables, billing forms, the Wave 4 hooks, the discover/model-picker pair). Update the audit's signal table as the count drops.
- **Done when:** `eslint .` reports **0 warnings**; every remaining disable is annotated with a reason. (This is what lets `reactCompiler: true` actually memoize instead of bailing.)

---

## FE-12 · Prefetch model lists server-side → SWR `fallbackData`

- **Severity:** Low-Med · **Risk:** low · **Depends on:** FE-6 ✅ (the SWR hooks exist; `useApiQuery` already accepts `fallbackData`).
- **Two opportunities (verified feasible):**
  1. **Model picker on the chat page (high-frequency).** `chat-room.tsx` already loads `readEffectiveSettings(userId)` (active + saved profiles). Server-fetch the model list per configured source there, pass down through `ChatPanel` → `ConnectionSwitcher` → `ModelPickerDialog` as initial props, and seed the per-source `useApiQuery` with `fallbackData` (or skip the fetch when present). Removes the on-open fetch waterfall for the most-used opener.
  2. **Char catalog on the connection page (cleaner, lower-volume).** `connection/page.tsx` already loads `readSettings` + `readMaskedSecrets`. When the active source is Char, server-fetch `/api/char-models` + `/api/billing/balance` and pass as `fallbackData` into `useConnectionSettings`. (BYOK providers can't be prefetched — credential state isn't known server-side; leave `useConnectionTest` as-is.)
- **Relation to FE-1:** complementary — SWR makes the *client* fetch cached/race-safe; FE-12 removes the *initial* client fetch for first paint. `fallbackData` is the seam.
- **Done when:** the model picker (chat) and the Char catalog (connection) render initial data without an on-mount/on-open client fetch; subsequent revalidation still works.

---

## Tracker

| ID | Task | New file(s) | Sev | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| T-1 | Test harness (Vitest + RTL + MSW + Playwright) | `vitest.config.ts`, `*.test.tsx` | High | 1–2d | ⬜ recommended (decision) |
| FE-10a | `AdminSortKey` union | — | Low | 15m | ☑ `edaa19b4d` |
| FE-8a | `<StatusBadge variant size>` + 12 sites | `ui/status-badge.tsx` | Low | ¾d | ☑ `02fd3b519` |
| FE-8b | `<IconButton variant>` + glass-pair dedup + message-row | `ui/icon-button.tsx` | Low | ½d | ☑ `5beef71d8` |
| FE-9 | `next/dynamic` ModelPickerDialog | — | Med | ½d | ☑ `3b4d01081` (/benchmark pending) |
| FE-12 | server-prefetch Char catalog/balance → `fallbackData` | — | Low-Med | 1d | 🟡 `9c084cea5` (connection page done; chat model-picker deferred) |
| FE-10b | migrate 26 response casts → `apiSend` + validators | (extend `validators.ts`) | Low | 2–3 PRs | ⬜ not started |
| FE-11 | eslint 47 → 0 | — | Med | var. | ⬜ not started (do after T-1) |
| FE-8c | `<ResponsiveGrid>` + `<FormActions>` (opt) | `ui/responsive-grid.tsx`, `ui/form-actions.tsx` | Low | ½d | ⬜ optional |

**Signal-metric targets:**

| Metric | Now | After Wave 5 |
| --- | --- | --- |
| `eslint .` warnings | 47 | **0** |
| `next/dynamic` boundaries | 0 | model-picker + modal cluster |
| Client response casts (`as` on JSON) | 26 | 0 (routed through `api-client`) |
| Stringly-typed sort keys | `admin-users-table` only | 0 |
| First-paint client model fetches | 2 (chat picker, connection Char) | 0 (seeded via `fallbackData`) |
| Shared UI primitives | none | `StatusBadge`, `IconButton` (+ optional grid/form-actions) |
| Component test coverage | none | Vitest + RTL on Wave 4 hooks (if T-1 taken) |

**Verification:** tsc + eslint + knip after every PR; `/benchmark` for FE-9; `/browse` QA for the behavior-preserving ones. The standing gap — no React test harness — is what **T-1** addresses; until then, rendered behavior remains manually verified.
