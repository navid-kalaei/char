# Wave 4 — Decompose the God-Components: Execution Plan

_Derived from [CODE-QUALITY-IMPROVEMENT-PLAN.md](./CODE-QUALITY-IMPROVEMENT-PLAN.md) Wave 4 (FE-5/6/7). Re-verified against `refactor/drizzle-query-builder-crud` on 2026-06-25 by reading all three target files end-to-end (three parallel structural maps). **Several parent-plan premises were stale, mis-ranged, or overstated — this plan corrects them and re-scopes accordingly.** Where this plan and the audit/parent plan disagree, this plan is the verified one. Same convention as [WAVE-1-PLAN.md](./WAVE-1-PLAN.md) / [WAVE-2-PLAN.md](./WAVE-2-PLAN.md) / [WAVE-3-PLAN.md](./WAVE-3-PLAN.md)._

This wave breaks the three worst client components into orchestrators + hooks + presentational pieces, **consuming the Wave 3 foundation** (`api-client`, `validators`, `useApiQuery`, `useAsyncAction`, `buildSearchParams`/`useDebouncedValue`). Two of the three also absorb the **fetch migrations Wave 3 deliberately deferred** (`chat-panel` 9 fetches, `connection-form` 11) — those files are being rewritten here anyway, so they migrate now rather than being touched twice.

## What Wave 3 shipped (the tools this wave consumes)

Confirmed present on the branch:
- `src/lib/api-client.ts` — `apiGet`/`apiSend`/`apiBlob`, zod-validated, single `ApiError` shape, implicit same-origin cookies. **JSON only** — see the streaming caveat in FE-5.
- `src/lib/validators.ts` — zod response schemas (extend here for the new endpoints).
- `src/lib/hooks/use-api-query.ts` — `useApiQuery` (SWR; dedup/cache/race-safety, conditional `null` key, `fallbackData`).
- `src/lib/hooks/use-async-action.ts` — `useAsyncAction(fn) → { run, busy, error, reset }`.
- `src/lib/hooks/use-url-search-state.ts` — **`buildSearchParams`** (pure, node-tested 9/9) + **`useDebouncedValue`**. (Note: there is no stateful `useUrlSearchState` export — FE-3 was decomposed into these two pure pieces. This matters for FE-7, below.)

**FE-4 (`useInlineEdit`) was deferred into FE-5** — it is built here as a minimal seam, not earlier.

## Premise corrections (read first)

| Parent-plan / audit claim | Verified reality | Impact |
| --- | --- | --- |
| FE-5: "12 `useState`" in chat-panel | **7 `useState` + 4 `useRef` in `ChatPanel`; 5 `useState` + 1 `useRef` in the nested `ChatMenu`** (12 = 7+5). The line refs (391–479, 520–544) are `ChatPanel`-local. | Decompose `ChatPanel` and `ChatMenu` as two state owners; `ChatMenu`'s 3 fetches migrate too. |
| FE-5: "streamReply ~100 lines (242–354) + protocol decoders called **inline** (289–334)" | Range ✅ (113 LOC, 242–354). Decoders are **imported** (`decodeLiveText`/`decodeError` from `@/lib/inference/protocol`, line 33), **called** at 301 & 316 — not inline logic. | `useMessageStreaming` wraps the fetch+read loop + rollback; the protocol decoders stay imported pure fns (wire contract — do not touch). |
| FE-5: "**four** message-mutation handlers (391–479)" | **Five** standalone CRUD handlers: `swipeNew` (403–434), `swipeTo` (438–468), `toggleHidden` (483–501), `deleteFrom` (504–518), `saveEdit` (525–544) — plus `continueReply` (473–479), an orchestrator that proxies to `streamReply`. Range undercounts by 65 lines. | `useChatMessages` covers 5 handlers; `continueReply` belongs with streaming. |
| FE-5: "per-message actions UI → `<MessageActions>`" | Not yet a component — the action buttons are inline in `<MessageRow>` (996–1210), specifically the swipe controls + hidden indicator + hover button group at **1100–1204**. | Extract `<MessageActions>` out of `MessageRow`. |
| FE-5: chat-panel is a big `set-state-in-effect` source | **Only 1** such warning in chat-panel. Its 3 effects: chat-switch reset (185–199, the lone setState one, `exhaustive-deps` intentionally disabled), auto-grow textarea (204–209, pure DOM), auto-scroll (211–222, pure DOM). | Decomposing chat-panel clears ~1 warning, not "most." See the cross-cutting correction below. |
| FE-6: "22 `useState`" in connection-form | **Confirmed exactly 22** (lines 88–113); no `useReducer`/`useRef`. The genuine worst offender. | Split into 4–5 hooks; target < 8. |
| FE-6: "3 overlapping model-loading effects (154–222)" | ✅ Three effects: BYOK auto-load (155–186), Char catalog+balance — **2 parallel fetches** (191–213), auto-select-first-model (217–222). Races are **real but mild** (different target state; redundant probe on Char transition). 4th effect = OAuth exchange (494–535). | `useConnectionSettings` (SWR) replaces the two fetching effects + their cancel-flags. |
| FE-6: "three near-identical save/switch/put functions (289–443)" | **~70% boilerplate-similar, bodies diverge.** `save()` (289–368, key POST → settings PUT, 5 setStates), `switchToProfile()` (373–393, 1 POST, resets 5 states), `putProfiles()` (397–413, shared PUT utility), plus `clearKey()` (445–473, DELETE). | `useAsyncAction` carries the try/busy/finally (~50 LOC saved); per-caller setState stays. Don't force one signature. |
| FE-6: "inline OAuth PKCE flow (475–536)" | ✅ Fully self-contained: crypto utils (50–71), `authorize()` (477–491), exchange effect (494–535). **Zero state entanglement** — the cleanest extraction in the wave. | Do `useOpenRouterOAuth` **first**. |
| FE-7: "useDiscoverFilters **on FE-3's `useUrlSearchState`**" | **There is no `useUrlSearchState`** (FE-3 shipped `buildSearchParams` + `useDebouncedValue`). And discover's filters are **client `window.history`-driven** (push/replace/pop for back-button semantics), **not** `router.push` — so the table-style hook would be the wrong primitive anyway. | `useDiscoverFilters` is a **bespoke history machine** that may *reuse* `buildSearchParams` for serialization; it does **not** sit on a Wave 3 stateful hook. |
| FE-7: "filter + URL + NSFW + 3 render modes **intermingled** (131–369)" | Range ✅ but it's **well-layered, not intermingled**: state (131–146) → NSFW gate (149–223) → history machine (225–303) → computed results (305–369). | Clean 2-hook + 1-component split; low entanglement except the history machine. |
| FE-7: discover fetches client-side | **Zero `fetch()`** — all data is server-rendered props; the age-gate uses `router.refresh()`. | FE-7 needs **no** `api-client`/`useApiQuery` (FE-1 is *not* a dependency); only FE-3's pure helpers. |
| Wave 4 "clears most of the 36 `set-state-in-effect` warnings as a by-product" | **Overstated.** The 35 remaining warnings span **24 files**; the three god-components hold only **8** (connection-form 3, discover-browser 4, chat-panel 1). The other **27** live in `model-picker-dialog` (5), `billing-form` (2), `token-count` (2), and a long tail of 1-each. | Wave 4 clears ~8 of 35. The bulk is **FE-11 (Wave 5) mop-up**. Don't size Wave 4 on a lint-count payoff it won't deliver. |

### Cross-cutting fetch-migration note

Wave 3 **explicitly deferred** `connection-form` (11) and `chat-panel` (9) fetches to this wave. They migrate to `api-client` *as part of* FE-5/FE-6 — with one hard exception:

> **Streaming caveat (FE-5):** `api-client` parses JSON and cannot carry the `/api/chat` streamed response body. `useMessageStreaming` keeps a **raw `fetch`** (reading `res.body`), or we add a thin `apiStream(url, body)` escape hatch to `api-client` that returns the raw `Response` (cookies + error-normalization, no JSON parse). Prefer the escape hatch only if it stays < ~15 LOC; otherwise leave the one streaming fetch raw and migrate the other 8 PATCH/DELETE calls. The `FINAL_MARKER`/`ERROR_MARKER` decode path is untouched either way (see reply-cleanup + error-sanitization memories).

## The gate (run after every PR)

```bash
npx tsc --noEmit          # 0 errors
npx eslint .              # 0 errors; warnings MUST NOT increase (baseline 49: 35 set-state-in-effect, 6 purity, 5 static-components, 3 refs)
npx knip                  # unused-export count must not increase
npm run test:validators   # + test:url-search-state, + any pure node test a PR adds
```

**Verification model (unchanged from Wave 3 — there is still no React test harness):**
1. **Pure pieces get node tests.** Any new pure serializer/validator (e.g. new `validators.ts` schemas for the chat-session / connection endpoints) gets a `scripts/*-tests.ts` + `test:*` script, mirroring `validators-tests.ts`.
2. **Hooks + decomposed components get live `/browse` QA.** These are behavior-preserving refactors; the proof is the UI behaving identically. Per-component QA checklists are in each section.
3. **eslint warning count is a hard gate.** Expect a *small* decrease (≤8 from these three files); do not hand-patch the unrelated 27 here.

A purely structural decomposition must leave `tsc`/test counts identical and QA behavior unchanged. Any behavior drift in QA means the move wasn't behavior-preserving — stop and reconcile.

---

## Recommended PR order

All three foundations exist, so FE-5/6/7 are independently shippable. Sequence by **risk and blast radius**: FE-7 is the safest warm-up (no money, no streaming, no fetches), FE-6 is mechanical-but-wide, FE-5 is the highest-risk (the money + streaming path). Each component is split into small sub-PRs so `/health` stays readable and reverts stay cheap.

```
FE-7  discover-browser  (767 → ~450)   no fetch / no money / 2 hooks + 1 component   ~1d   3 PRs
FE-6  connection-form   (1039 → <450)  22 useState → hooks; 11 fetches migrate       ~1.5d 4 PRs
FE-5  chat-panel        (1210 → <400)  streaming + money + CRUD; 9 fetches migrate    ~2d   4 PRs
```

> Rationale for leading with FE-7, not the parent plan's FE-5-first: FE-7 touches no wire contracts, no billing, and no fetches — it's the lowest-risk place to establish the "hook-extraction + sub-component" muscle for this wave before touching the streaming/money path. FE-5 last, when the pattern is proven. (If you prefer the parent ordering, the PRs are independent — order is a risk preference, not a dependency.)

---

## FE-7 · Decompose `discover-browser.tsx` (767 → ~450)

- **Risk:** low–med (the history machine is subtle; everything else is mechanical) · **Effort:** ~1d · **Depends on:** FE-3's `buildSearchParams`/`useDebouncedValue` only (**not** FE-1)
- **Where:** `src/components/discover/discover-browser.tsx`. New: `src/lib/hooks/use-discover-filters.ts`, `src/lib/hooks/use-nsfw-gate.ts`, `src/components/discover/discover-feed.tsx`.

### PR 7a — `useNsfwGate` (cookie/localStorage + server age-gate)
- **Move:** constants (83–96, incl. `setAgeCookie`), signals (`hasNsfw` 144, `showNsfw`/`ageOpen` 145–146, `ageGateOpen` 197), localStorage hydration (152–160), toggle flow (`setShowNsfwPersisted`/`requestToggleNsfw`/`confirmAge` 162–192), first-visit age-gate (198–223). Takes `{ hasNsfw, needsAgeConfirm }` + `router`; returns `{ showNsfw, nsfwUnlocked, ageOpen, ageGateOpen, requestToggleNsfw, onAgeAdult, onAgeMinor, onAgeDismiss }`.
- **Preserve exactly:** `nsfwUnlocked = showNsfw && hasNsfw` (server permission AND client preference); `onAgeAdult` writes cookie + localStorage **and** calls `router.refresh()` (server re-render with NSFW cards); the escape-hatch effect (281–283) that clears an NSFW tag filter when the gate closes — leave it wired (pass `useDiscoverFilters`'s `clear` in, or expose an `onLock` callback). See user-demographics + discover-gender-segments memories.
- **Done when:** all NSFW/age state lives in the hook; `DiscoverBrowser` only consumes its return.

### PR 7b — `useDiscoverFilters` (the history machine)
- **Move:** filter state (`query` 131, `activeTag` 132; `sort` 133 may stay local — it doesn't sync to URL), the 4 refs (`activeTagRef`/`queryRef`/`filteringRef`/`pushedRef` 227–231), `commit()` (238–262), the thin wrappers `toggleTag`/`pickTag`/`clearText`/`clear` (264–277), and the `popstate` listener (288–303). Returns `{ activeTag, query, filtering, commit, toggleTag, pickTag, clearText, clear }`.
- **Reuse, don't re-derive:** serialize the URL via FE-3's `buildSearchParams` instead of the hand-rolled `urlFor()`; optionally debounce the free-text field with `useDebouncedValue`. **Do not** route through `router.push` — discover is soft client-state; `window.history.pushState/replaceState/back` is the correct primitive (back-button returns to the un-filtered browse).
- **Preserve exactly (the delicate part):** first-filter = **push**, refine = **replace**, clear = **pop** (`pushedRef` gates this); refs update atomically with state inside `commit()`; the `popstate` listener re-derives state from the URL and cleans up on unmount (302).
- **Done when:** the back/forward + push/replace/pop semantics are identical under QA.

### PR 7c — `<DiscoverFeed>` sub-component
- **Move:** the render-mode dispatch (514–551): browse-with-hero (`personalSections` + Discover heading + After-Dark `DiscoverRow` shelf when `nsfwUnlocked` + `children` server rows + full-catalog `<Feed>`) vs. `<FilteredResults>` when `filtering`. `Feed` (579–650), `CardGrid` (652–667), `FilteredResults` (669–717), `ZeroState` (720–766) are **already** components — move/reuse, don't rewrite.
- **Keep in `DiscoverBrowser`:** the sticky search+sort bar and the two modals (`ConfirmDialog`, `AgeGateModal`) — they bind tightly to filter/gate state. Keep the computed `useMemo`s (`sorted` 316, `visible` 333, `nsfwShelf` 341, `displaySuggestions` 348, `results` 356) in the orchestrator (they compose the two hooks' outputs) and pass results down.
- **Preserve:** gender-segment shelves arrive via the `children` prop (server-rendered) — `DiscoverFeed` just renders `children`; the segment→synthetic-chip filtering keeps working through `commit`.
- **Done when:** `DiscoverBrowser` is orchestrator + bar + modals; render modes live in `<DiscoverFeed>`; URL + age-gate behavior unchanged.

- **`as` casts:** only `e.target.value as SortKey` (420) — type-safe at source, leave (or fold into FE-10's `SortKey` union later).
- **QA:** browse renders (hero, gender shelves, full grid); search + tag filter + sort; **back/forward button** round-trip; After-Dark toggle (logged-in adult); first-visit age-gate (logged-out) → adult unlock → NSFW cards appear → minor/dismiss paths; gate-close clears an active NSFW tag.

---

## FE-6 · Decompose `connection-form.tsx` (1039 → < 450)

- **Risk:** med (BYOK/profile/OAuth/billing surfaces; 11 fetches migrate) · **Effort:** ~1.5d · **Depends on:** FE-1 (api-client/validators), FE-2 (`useAsyncAction`)
- **Where:** `src/app/(app)/connection/connection-form.tsx`. New: `src/lib/hooks/use-openrouter-oauth.ts`, `src/lib/hooks/use-connection-test.ts`, `src/lib/hooks/use-connection-settings.ts` (SWR). Extend `validators.ts` for the connection responses.

### PR 6a — `useOpenRouterOAuth` (most isolated; do first)
- **Move:** crypto utils (50–71: `generateCodeVerifier`/`generateCodeChallenge`/`base64UrlEncode`, `VERIFIER_STORAGE_KEY`), `authorize()` (477–491), the code-exchange effect (494–535). Migrate its 2 fetches (`/api/connection/oauth/openrouter` POST 506, `/api/connection/key` GET 522) to `api-client`. Returns `{ oauth, authorize, /* exchange runs internally */ }` and surfaces fresh keys back to the form (callback or shared key state).
- **Preserve:** PKCE verifier in localStorage; URL cleaned after read to prevent replay (500); both error stages.
- **Done when:** OAuth state + crypto + exchange are fully in the hook; zero PKCE logic left in the component.

### PR 6b — Consolidate the write functions via `useAsyncAction` + migrate fetches
- **Touch:** `save()` (289–368), `switchToProfile()` (373–393), `putProfiles()` (397–413), `clearKey()` (445–473). Wrap each in `useAsyncAction` for the busy/error/finally skeleton; **keep the divergent bodies** (different endpoints + per-caller setState). Migrate their fetches (`/api/connection/key` POST 302 / DELETE 448, `/api/settings` PUT 336 & 398, `/api/connection/active` POST 376) to `apiSend`. Kill the 3 error-cast sites (308, 346, 454) via the centralized `ApiError`.
- **Caution:** `save()` chains key-POST → settings-PUT and the masked-key reflection (savedKeys) is duplicated with `runTest()` — note it but don't dedup mid-move (separate PR). Use **independent `useAsyncAction` instances** per action (cleanest per the Wave 3 FE-2 finding), not a keyed union.
- **Done when:** the four writes share no hand-rolled try/finally; responses validated; behavior identical.

### PR 6c — `useConnectionTest` (probe/test) + migrate
- **Move:** `runTest()` (243–287) and the BYOK auto-load effect (155–186 — same `/api/connection/test` probe). Migrate both fetches (165, 247) to `api-client` with a `ModelsResponse` validator (reuse Wave 3's if shape-compatible). Returns `{ test, models, loadingModels, savedKeys, setSavedKeys, runTest }`.
- **Preserve:** the "key just used → reflect into savedKeys + clear apiKey" branch (271–279); the auto-load `ready` gate (saved key OR pollinations OR custom+url) and its cancel flag.
- **Done when:** test + auto-load probe live in one hook; the racey cancel-flag is gone (SWR/`useApiQuery` handles it if you key the probe; otherwise keep an `AbortController`).

### PR 6d — `useConnectionSettings` (SWR) + presentational shell
- **Move:** Char catalog + balance (`charModels`/`balanceUsd`/`loadingChar` 111–113, effects 191–213) onto `useApiQuery` (`/api/char-models`, `/api/billing/balance`) — kills the 2 parallel fetches + cancel-flag. Keep the auto-select-first-model effect (217–222) but drive it off the SWR data. The remaining form state (`form` 88, `update`/`changeProvider` 224–241) + profile-UI state stays, but the component is now presentational + hook wiring.
- **Done when:** the 3 racey model-loading effects are gone; `connection-form.tsx` is presentational + hooks; `useState` count well under 8 (from 22); BYOK / profile-switch / OAuth / test / Char-catalog all work (see connection-byok + connection-profiles memories).

- **QA:** pick provider; paste + test BYOK key (model list populates); save connection (live/no-key pill); switch saved profile (model + key reset); rename/delete profile; OpenRouter OAuth round-trip; Char provider → branded catalog + balance render + auto-select; clear key.

---

## FE-5 · Decompose `chat-panel.tsx` (1210 → < 400)

- **Risk:** med–high (the money + streaming + swipe/continue/hide wire contracts) · **Effort:** ~2d · **Depends on:** FE-1, FE-2, FE-4 (built here)
- **Where:** `src/app/chat/[id]/chat-panel.tsx`. New: `src/lib/hooks/use-message-streaming.ts`, `src/lib/hooks/use-chat-messages.ts`, `src/lib/hooks/use-inline-edit.ts` (FE-4 minimal), `src/components/chat/message-actions.tsx` (or co-located).

### PR 5a — `useMessageStreaming` (most self-contained)
- **Move:** `streamReply()` (242–354, 113 LOC) + its nested rollback closure (252–255) + `continueReply` (473–479, the continue orchestrator that calls `streamReply` with `continueBase`). Returns `{ pending, error, streamReply, continueReply }` (or accepts `{ onMessages, onError }` callbacks against the lifted message state).
- **Streaming caveat (see cross-cutting note):** keep the `/api/chat` POST as a **raw `fetch`** reading `res.body`, **or** add a small `apiStream` escape hatch to `api-client`. Do **not** route it through `apiSend` (JSON parse breaks streaming).
- **Preserve exactly (wire contracts):** `decodeLiveText`/`decodeError` stay imported from `@/lib/inference/protocol` (called 301, 316); `FINAL_MARKER` continue-glue (305–310); swipe settlement fold (`settleSwipe` 333); the three error branches (276–280, 318–321, 338–340) + rollback. See reply-cleanup + error-sanitization memories.
- **Done when:** streaming + continue live in the hook; `pending` reads in callers unchanged; the isolated fake-inference path still produces a debit (validate against the e2e, per fake-inference-billing-seam memory).

### PR 5b — `useChatMessages` (the 5 CRUD handlers) + migrate fetches
- **Move:** `swipeNew` (403–434), `swipeTo` (438–468), `toggleHidden` (483–501), `deleteFrom` (504–518), `saveEdit` (525–544). Migrate the 5 `PATCH /api/chat-sessions/{chatId}` fetches (414, 460, 493, 510, 536) to `apiSend`; wrap busy/error in `useAsyncAction` where it fits. Add a `ChatSessionPatch` validator if a response body is read.
- **Preserve exactly:** the optimistic-update + rollback per handler (swipeNew reverts via `settleSwipe`; swipeTo is best-effort, no revert by design 466; toggleHidden/deleteFrom/saveEdit re-sync via `router.refresh()`); the swipe storage invariant + `selectSwipe` vs legacy-greeting `setSwipes` branch; hidden-from-prompt semantics. See response-swipes + chat-continue-hide memories.
- **Done when:** the 5 handlers live in the hook; no hand-rolled try/finally; swipe/hide/delete/edit behavior byte-identical under QA.

### PR 5c — `useInlineEdit` (FE-4 minimal) + `<MessageActions>` + `ChatMenu` migration
- **`useInlineEdit`:** extract `{ editingIndex, editDraft, beginEdit, cancel }` (520–544 state half; the persist stays in `useChatMessages.saveEdit`). Minimal seam per the Wave 3 FE-4 decision — don't over-build to absorb divergent save bodies.
- **`<MessageActions>`:** pull the action UI out of `<MessageRow>` (1100–1204: swipe prev/next + counter, hidden indicator, hover group of edit/regenerate/continue/toggle-hidden/delete). Props for callbacks + `disabled`.
- **`ChatMenu` (809–988):** migrate its 3 fetches — `commitRename` (844), `clearCurrent` (866) PATCH + `deleteCurrent` (882) DELETE — to `apiSend`, wrap busy in `useAsyncAction`.
- **Done when:** edit state is a hook; action buttons are a component; `ChatMenu` uses `api-client`.

### PR 5d — Orchestrator slim-down
- **Do:** reduce `ChatPanel` to composition — message state + the 2 pure DOM effects (auto-grow 204–209, auto-scroll 211–222) + the chat-switch reset effect (185–199, keep its intentional `exhaustive-deps` disable) + hook wiring + the render tree (header, message list → `<MessageRow>`/`<MessageActions>`, error banner, composer).
- **Done when:** `chat-panel.tsx` is well under ~400 LOC and mostly composition; the 1 `set-state-in-effect` warning here is gone (the reset effect can likely move to a key-based remount or stay if it's the lone intentional one); swipe/edit/delete/continue/hide all still work.

- **QA:** send message (stream renders, debit on managed key); regenerate (swipe-new) + cycle swipes; continue reply (extends in place); edit a message (optimistic + persist); delete-from-here (truncate); toggle hidden; rename/clear/delete chat via menu; error banner on upstream failure (sanitized).

---

## Tracker

| ID | Task | New files | Risk | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| FE-7a | `useNsfwGate` | `lib/hooks/use-nsfw-gate.ts` | low | — | ☑ `f6197951c` |
| FE-7b | `useDiscoverFilters` (history machine) | `lib/hooks/use-discover-filters.ts` | low-med | — | ☑ `164773f84` |
| FE-7c | `<DiscoverFeed>` | `components/discover/discover-feed.tsx` | low | — | ☑ `035bbcfb3` (767 → 369 LOC) |
| FE-6a | `useOpenRouterOAuth` | `lib/hooks/use-openrouter-oauth.ts` | low | — | ☑ `765c3fcd4` |
| FE-6b | `useConnectionTest` + migrate fetches | `lib/hooks/use-connection-test.ts` | med | — | ☑ `3a05a0959` |
| FE-6c | `useConnectionSettings` (SWR) | `lib/hooks/use-connection-settings.ts` | med | — | ☑ `029369746` |
| FE-6d | `useConnectionProfiles` + migrate writes | `lib/hooks/use-connection-profiles.ts` | med | — | ☑ `a05670519` (22 → 7 useState, 11 → 0 fetch) |
| FE-6e | extract presentational pieces | `connection-saved.tsx`, `connection-form-fields.tsx` | low | — | ☑ `2c3877e50` (1039 → 533 LOC) |
| FE-5a | `useMessageStreaming` (raw streaming fetch kept) | `lib/hooks/use-message-streaming.ts`, `lib/chat-message.ts` | med-high | — | ☑ `1b5df0fb9` |
| FE-5b | `useChatMessages` (5 CRUD) + `useInlineEdit` + migrate | `lib/hooks/use-chat-messages.ts`, `lib/hooks/use-inline-edit.ts` | med | — | ☑ `9c2fb479d` |
| FE-5c | `ChatMenu` → own file + migrate 3 fetches | `chat/[id]/chat-menu.tsx` | low-med | — | ☑ `6cdbd663b` |
| FE-5d | `<MessageRow>`/`<MessageActions>` + slim orchestrator | `chat/[id]/message-row.tsx` | low | — | ☑ `6f773cb2c` (1210 → 461 LOC) |

**Signal-metric targets (update the audit table as PRs land):**

| Metric | Now | After Wave 4 |
| --- | --- | --- |
| Largest source file | `chat-panel.tsx` 1210 | < 400 |
| God files (> 1000 LOC) | 2 (`chat-panel` 1210, `connection-form` 1039) | 0 |
| Max `useState` in one component | 22 (`connection-form`) | < 8 |
| Raw `fetch()` in `chat-panel` / `connection-form` | 9 / 11 (deferred from Wave 3) | routed through `api-client` (1 streaming fetch may stay raw) |
| `next/dynamic` boundaries | 0 | still 0 (FE-9 / Wave 5) |
| `eslint .` warnings | 49 (35 set-state-in-effect, 6 purity, 5 static, 3 refs) | ~41 (the 8 in these 3 files clear; the other 27 set-state-in-effect are **FE-11/Wave 5**) |

**Carries into Wave 5:** the extracted hooks/components are the units FE-8 (UI primitives — `IconButton`/`StatusBadge` already duplicated across these files), FE-9 (`next/dynamic` the now-smaller `chat-panel`/`connection-form`/`discover-browser` + model-picker modal), FE-10 (`SortKey` union — discover's `as SortKey`), FE-11 (the remaining 27 `set-state-in-effect`), and FE-12 (server-prefetch model lists via SWR `fallbackData` into `useConnectionSettings`) operate on.

**Verification note:** no React test harness exists; hooks/components are verified by `tsc` + `eslint` (no warning increase) + `knip` + new pure node-tests for any added validators/serializers + a live `/browse` QA pass per the per-component checklists above before the branch ships. The streaming/money path (FE-5) additionally validates against the isolated fake-inference e2e.

### Premise corrections found during execution

- **FE-7 — kept `urlFor`, did not reuse `buildSearchParams`.** The plan flagged reuse as optional ("may reuse"); the bespoke `urlFor` (bare `/` vs `/?…` prefix) is already correct and node-tested-by-use, and translating it onto `buildSearchParams`'s spec/default model risked drifting the bookmarkable URL for zero LOC gain. Chose behavior-preservation. `useDebouncedValue` not needed either — discover's history machine already coalesces via push/replace, no per-keystroke debounce.
- **FE-7 result: 767 → 369 LOC** (target was ~450). The escape-hatch effect (clear an active NSFW tag when the gate locks) stayed in the orchestrator as a composition concern over both hooks, rather than coupling the two hooks. eslint 49 → 48 (a `set-state-in-effect` cleared when the `popstate` listener moved into `useDiscoverFilters`).

### Premise corrections found during execution (FE-6)

- **The write functions are an `apiSend` adoption, not `useAsyncAction`.** Every write (save/switch/rename/delete/clearKey) routes errors to `setTest`/the StatusPill — a bespoke shared error surface, not a generic per-action `error`. Per the Wave 3 FE-2 precedent (admin-user-actions), `useAsyncAction` would have changed that surface, so the win was migrating all 11 fetches to `apiSend` (killing the manual headers/json/`.catch(()=>({}))`/`as {error}` casts) while keeping each function's structure + `saving`/`switching` flags. Behavior-preserving: HTTP errors throw `ApiError` (server `{error}` → message; the outer catches already use `err.message`), network errors stay `TypeError` → generic message.
- **Hit `<8 useState` only by also extracting `useConnectionProfiles`.** The parent plan listed OAuth/test/settings hooks but not a profiles hook; without it the 7 profile states floor the count at ~14. So FE-6d extracts the saved-connections roster (state + switch/rename/delete/putProfiles) behind `onActivate`/`onClearSaved`/`onError` callbacks. Result: **22 → 7 useState**.
- **LOC landed at 533, not `<450`.** The state/effect/fetch concentration (the actual god-component debt) is fully resolved — 5 hooks + 2 presentational components extracted, 11 → 0 raw fetches, 3 racey model-load effects → SWR. The residual 533 is cohesive presentational JSX (provider/model/advanced sections); the `<450` aspirational target would need extracting those sections too (deferred — diminishing returns, prop-threading risk on the money-adjacent form with no React test harness). 1039 → 533 is a 49% cut.
- **One `set-state-in-effect` cleared** (the Char-catalog effect → SWR). eslint 48 → 47.

### Premise corrections found during execution (FE-5)

- **Kept the `/api/chat` fetch raw — no `apiStream` escape hatch.** `useMessageStreaming` reads `res.body` as a stream; routing through api-client would break it. The escape hatch wasn't worth it for a single call site, so the streaming fetch stays raw inside the hook (the other 8 PATCH/DELETE calls — 5 in `useChatMessages`, 3 in `ChatMenu` — migrated to `apiSend`). FINAL_MARKER/ERROR_MARKER decode untouched.
- **`useMessageStreaming` + `useChatMessages` split cleanly (non-circular) by keeping `messages` in the orchestrator.** Streaming owns `pending`/`error` and only writes messages via the passed `setMessages` (functional updates, no `messages` dependency); CRUD depends on `streamReply` but streaming doesn't depend on CRUD. The `messages` spine stays a `useState` in the orchestrator. A `reset()` from the streaming hook replaces the inline `setPending(false)`/`setError(null)` on chat switch (no new effect, no new warning).
- **`useInlineEdit` shipped as the generic minimal seam** (`{ editingIndex, editDraft, beginEdit(i, initial), cancel, save }`); the persist is `useChatMessages.saveMessageEdit`, so the hook stays presentation-agnostic and reusable (the deferred FE-4).
- **Two presentational extractions beyond the hooks** (`ChatMenu` → `chat-menu.tsx`, `MessageRow`+`MessageActions` → `message-row.tsx`) plus the shared `lib/chat-message.ts` (Message + pure swipe helpers) took the orchestrator **1210 → 461 LOC** (62%). 461 is "mostly composition" (render + send + scroll + hook wiring); the lone `set-state-in-effect` (the chatId reset effect, intentional `exhaustive-deps` disable) remains. `<400` would need extracting the composer + message-list render too — deferred (prop-threading risk on the streaming path, no React test harness), consistent with FE-6 landing at 533.

## Wave 4 outcome

All three god-components decomposed. Final gate green throughout (`tsc` 0 errors, `eslint` 0 errors / **47** warnings — down from 49; `knip` clean). New deps: none (SWR already present from Wave 3).

| File | Before | After | useState | fetch() |
| --- | --- | --- | --- | --- |
| `discover-browser.tsx` | 767 | 369 | 6 → 3 | 0 (n/a) |
| `connection-form.tsx` | 1039 | 533 | 22 → 7 | 11 → 0 |
| `chat-panel.tsx` | 1210 | 461 | 12 → 8 (7 ChatPanel + 1 atBottom; rest in hooks) | 9 → 0 |

**God files (>1000 LOC): 2 → 0.** New hooks: `use-nsfw-gate`, `use-discover-filters`, `use-openrouter-oauth`, `use-connection-test`, `use-connection-settings`, `use-connection-profiles`, `use-message-streaming`, `use-chat-messages`, `use-inline-edit`. New components/modules: `discover-feed`, `connection-saved`, `connection-form-fields`, `connection-types`, `chat-menu`, `message-row`, `chat-message`. 20 deferred fetches (connection-form 11 + chat-panel 9) now route through `api-client` (one streaming fetch stays raw, by design).

**Verification:** tsc + eslint + knip green after every sub-PR; no React test harness, so the 14 migrated/decomposed flows still want a live `/browse` QA pass before the branch ships (discover browse/search/back-button/age-gate; connection BYOK-test/save/profile-switch/OAuth/Char-catalog; chat send/stream/swipe/continue/edit/delete/hide/menu) — gate-green proves type/shape integrity, not rendered behavior. The chat money path additionally warrants the fake-inference e2e.
