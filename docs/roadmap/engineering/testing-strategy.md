# Automated Testing Strategy

> **Status (audit 2026-08-22):** the §7 billing focus is essentially complete — **all six
> Tier-1 money-correctness cases and the §7.4 fast-check invariant suite are DONE and in CI**
> (`ci-db-suites.mjs`). The §2 inventory is stale (now ~77 vitest files and ~150 `test:*`
> scripts, TS 5.9.3). Still open: **Playwright** E2E, **k6** load tests, `docs/USER-FLOWS.md`,
> the five heavy components (`ChatPanel`, `EditCharacterForm`, `ModelPickerDialog`,
> `DiscoverBrowser`, `AuthForm`), the nightly random-seed invariants re-run, and ~8 Tier-2/3
> stragglers (lazy TTL-sweep firing, reconcile `limit`/mid-loop error, rate-limit
> boundaries/fail-open, pagination clamps, `failStatus`/`noUsage` fake knobs), plus the §4.2
> vitest-projects consolidation.
> **Scope:** Frontend, backend, load testing, interactive flows, edge cases, and user-flow documentation.
> **Current focus:** The active testing effort is scoped to the **billing + wallet domain** — see [§7 Billing & wallet — complete flow coverage plan](#7-billing--wallet--complete-flow-coverage-plan) for the flow map, coverage matrix, and prioritized checklist. The rest of this document is the broader backdrop.

---

## 1. Executive summary

`char` already has a genuinely strong testing foundation that most platforms its size lack. This document inventories what exists, identifies the gaps, and proposes an **additive, incremental** strategy — not a rip-and-replace.

The four real holes are:

1. **Real-browser E2E of interactive flows** — the chat-send-and-stream journey has *no* automated browser coverage.
2. **Load testing** — none exists today.
3. **Component coverage** of the heavy client components (`ChatPanel`, `EditCharacterForm`, `ModelPickerDialog`, `DiscoverBrowser`, `AuthForm`).
4. **Committed user-flow documentation** that doubles as a coverage map.

The single most valuable asset for testing is the **`CHAR_FAKE_INFERENCE` seam**, which synthesizes the provider SSE response while running the *real* billing pipeline. It makes chat deterministic, free, and fast without faking the parts that matter — and it underpins both the E2E and load-testing recommendations below.

### Recommended stack at a glance

| Layer | Tool | Status | Why |
|---|---|---|---|
| Backend unit/integration | **Vitest (node project)** — migrate the 30 `*-tests.ts` incrementally | Consolidate | Parallelism, reporting, watch, CI annotations; one runner for FE+BE via Vitest *projects* |
| Pure-logic correctness | **fast-check** (property-based) | ✅ Adopted | Billing math (`billing-invariants-tests.ts`); token budgeting, prompt truncation, `cleanResponse` still to fuzz |
| Component tests | **Vitest browser mode** (Playwright provider) for the heavy components; keep jsdom for logic | Add | Real DOM for portals/focus-traps/scroll that jsdom fakes badly |
| **E2E / interactive flows** | **Playwright** | **Add (highest priority)** | The missing layer: streaming, avatar upload, modals, keyboard nav, auth, mobile viewport, Stripe test mode |
| **Load testing** | **k6** (Grafana) | **Add** | Scriptable JS, native SSE support, thresholds as CI pass/fail gates |
| Visual regression | Playwright `toHaveScreenshot` (scoped) | Add later | Tailwind theming (light/dark + gender themes) is high-value but high-maintenance — scope tightly |
| Flow docs | **`docs/USER-FLOWS.md`** + Mermaid, cross-linked to Playwright specs | Add | Strong existing `docs/` culture; make tests the proof of the doc |

---

## 2. Current state inventory

### 2.1 Test runners in use

The project runs **two distinct test orchestration systems**:

**A. Vitest (React/component layer)**
- `npm run test` → `vitest run`
- `npm run test:watch` → `vitest`
- Config: `vitest.config.ts` (jsdom env, `@/*` alias, no globals)
- Setup: `vitest.setup.ts` (imports `@testing-library/jest-dom`, wires `cleanup()` after each test)

**B. Node scripts (integration + DB + E2E)**
- 30+ discrete npm scripts invoking `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --import ./scripts/ts-register.mjs scripts/<name>-tests.ts`
- Each suite is self-contained, uses a custom `check(name, condition, detail)` assertion helper
- Examples: `test:secrets`, `test:chat-store`, `test:billing` (composite of 7 sub-tests), `test:e2e:smoke`, `test:e2e:full`

**C. Linting / type checking**
- `npm run lint` → `eslint .`
- `npx tsc --noEmit` (CI)

**D. DB / schema gates**
- `db:migrate:status` (pending-migration gate)
- `test:schema-drift` (auth-mirror drift guard)
- `test:rollback` (down migration + re-apply round-trip)

### 2.2 Frameworks & dependencies

| Package | Version | Purpose |
|---|---|---|
| `vitest` | ^4.1.9 | React/unit runner + SSE/protocol unit tests |
| `@testing-library/react` | ^16.3.2 | Component rendering helpers |
| `@testing-library/jest-dom` | ^6.9.1 | DOM matchers |
| `jsdom` | ^29.1.1 | Browser simulation for Vitest |
| `@vitejs/plugin-react` | ^6.0.3 | JSX support in Vitest |
| `drizzle-kit` | ^0.31.10 | Schema gen + migration consistency check |
| `ai` (AI SDK) | — | `MockLanguageModelV3` + `simulateReadableStream` for protocol tests |

**Not present:** Jest, Cypress, Playwright, Storybook, any load-testing tool, any visual-regression tool. The Node-based suites use bare scripts (no framework) with a custom `check()` helper.

### 2.3 Test files & counts

**Vitest (React + lib layer) — 6 files** in `src/**/*.test.ts(x)`:
- `src/lib/api-client.test.ts`
- `src/lib/ssrf.test.ts` — import-by-URL SSRF guard (private-IP/redirect/DNS-rebinding), stubs `fetch` + `node:dns`
- `src/lib/hooks/use-chat-messages.test.ts`
- `src/lib/hooks/use-message-streaming.test.ts`
- `src/lib/hooks/use-discover-filters.test.ts`
- `src/lib/hooks/use-connection-test.test.ts`

**Node integration suites — 30 files** in `scripts/*-tests.ts`, roughly:
- *Storage/ORM (8):* chat-store, chat-export, character-store, character-edit, lorebook-store, lorebook, secrets, validation
- *Billing (6):* pricing, fake-inference, wallet, reconcile, catalog, catalog-routing
- *Provider/inference (3):* inference, stream-pump, vector
- *Character/persona (4):* characters-native, character-edit, character-store, lineage-migration
- *Feature/behavior (5):* connection-picker, connection-seed, sampling-resolution, analytics-smoke, analytics-chatrun
- *Memory (1):* `memory-tests.ts` — the dynamic memory tier's eval harness (entity store,
  extraction via the deterministic fake seam, injection, rollback, billing, and Concern-6
  co-gate + combined pass, entity resolution + canon seed, and the finish-reason vocabulary
  regression); scenarios **A–T**. In-process + DB-backed, runs in the CI `database`
  job (§2.6).
- *Other DB-backed:* url-search-state, validators, concurrency, public-library-native, import-native
- *Schema/migration:* schema-drift (+ `db-rollback-roundtrip.mjs`)

**E2E / HTTP-level `.mjs` files** in `scripts/` (boot an isolated `next dev`):
- `e2e-smoke.mjs` — storage round-trip via HTTP routes
- `e2e-full.mjs` — full feature HTTP e2e
- `e2e-realchat.mjs` — real chat flow
- `billing-tests.mjs` — billing e2e assertions (nightly)
- `billing-e2e-audit.mjs` — billing audit-trail verification (nightly)
- `memory-cogate-e2e.mjs` (`test:memory:cogate`) — route-level Concern-6 verification: `/api/chat`
  honors the extraction cadence and `memoryCombinedPass` skips the pre-compose summariser (a
  summary is written but ZERO `kind='summary'` usage rows). Fake inference + fake extraction, no
  spend. **Manual/local** (like the other general e2e scripts — not in per-PR CI).

**Gated live-provider probes** in `scripts/` (spend real money, SKIP without a catalog/key — never
in CI): `roster-relevance-probe.ts` (`probe:roster`), `structured-nsfw-probe.ts`
(`probe:structured-nsfw`), `combined-memory-probe.ts` (`probe:combined-memory` — the Concern-6
A/B: SFW/NSFW/dense parity of the combined vs two-call path), `finish-reason-probe.ts`
(`probe:finish-reason` — confirms the `FinishReason` normalizer maps what real providers actually
emit; `stop`/`length`/`tool_calls` per provider, `content_filter` opt-in only via
`PROBE_CONTENT_FILTER_PROMPT` since it needs a real refusal).

### 2.4 Test patterns

- **Vitest unit:** stubs globals (`vi.stubGlobal("fetch", …)`), mocks modules (`vi.mock("@/lib/api-client")`), no DB/server.
- **Vitest hook:** `renderHook` + `act` from `@testing-library/react`, mocked API client, custom SSE mock (`@/test/sse` — `streamResponse`, `errorChunk`, `finalChunk`).
- **Node integration:** loads `DATABASE_URL` from `.env.local` before imports, wipes test rows via `pgPool.query()`, imports app libs directly, asserts via `check()`, cleans up on teardown.
- **Inference protocol:** AI SDK `MockLanguageModelV3` + `simulateReadableStream`, drives `streamText()`, asserts SSE/JSON synthesis.
- **Fake inference:** `CHAR_FAKE_INFERENCE` flag → `fakeChatStreamResponse()` synthesizes the SSE stream; **real** pricing/debit runs against it; refuses to activate when `NODE_ENV=production`.
- **E2E HTTP:** spawns `next dev` in an isolated `.next-e2e` dir on `E2E_PORT` (default 3199), creates a throwaway user, harvests cookies via `/api/auth/sign-in/email`, runs against real Postgres, deletes test rows + kills server on teardown. **`/api/chat` is skipped** in smoke (captcha left blank).

### 2.5 Helper / setup files

| File | Purpose |
|---|---|
| `vitest.config.ts` | jsdom env, setup files, `@/*` alias |
| `vitest.setup.ts` | imports jest-dom, `cleanup()` after each test |
| `scripts/test-support.ts` | `ensureDatabaseUrl()`, `wipeUsers(pool, userIds)` |
| `scripts/ts-register.mjs` | ESM register hook for extensionless TS imports |
| `scripts/ts-resolve-hook.mjs` | resolution logic; maps `../auth/db` → `.ts`, stubs `next/cache` |
| `scripts/stubs/next-cache.mjs` | no-op `next/cache` stub for Node-side lib tests |

### 2.6 CI configuration (`.github/workflows/ci.yml`)

- **Job 1 `static`** (~30–60s): `drizzle-kit check`, `tsc --noEmit`, `npm run lint`.
- **Job 2 `unit-tests`** (~30s): `npm test` (Vitest).
- **Job 3 `database`** (~5–10 min): Postgres 18 + pgvector service container; bootstrap schema (Better Auth → Drizzle), migration gate, schema-drift guard, rollback round-trip, then 12 storage/ORM suites, the **memory-tier eval harness** (`test:memory`, scenarios A–T), lineage backfill, billing (wallet + reconcile), and vector memory (last — downloads embedding model).

### 2.7 Database handling in tests

- **Real Postgres** (not in-memory, not testcontainers). `DATABASE_URL` from `.env.local` or CI env; CI uses `pgvector/pgvector:pg18`.
- **Migrations:** ordered bootstrap (Better Auth schema → Drizzle migrations), not auto-run in tests; `db:migrate:status` gates pending migrations; `test:rollback` validates down-migration round-trip.
- **Cleanup:** explicit row deletion via `wipeUsers(pool, [ids])`, not DB recreation. Test-specific user IDs + cleanup at start and end.
- **No fixtures/seeds:** tests create data through the app's ORM.

---

## 3. Architecture context

### 3.1 Stack

- **Next.js 16.2.9** (App Router), **React 19.2.7**, TypeScript 5.6.3, standalone output, React Compiler enabled.
- **Tailwind CSS 4.3.1** (no CSS modules), HSL design tokens, light/dark + parked accent themes (`.theme-rose/.theme-amethyst/.theme-teal` — no longer gender-mapped; admin-preview only), chat-specific tokens.
- **Zod 4** for validation (no react-hook-form; validation is ad-hoc / in custom hooks).
- **Drizzle ORM** + `node-postgres` over Postgres (pgvector); 36 tables; JSONB for settings/health/active-pointers and card data.
- **Better Auth** (sessions + Discord OAuth), **Stripe** (top-ups), **PostHog** (analytics), AI SDK for inference, Sentry/GlitchTip error tracking.

### 3.2 Frontend hot spots (testing-relevant)

- **`ChatPanel`** (`src/app/chats/[id]/chat-panel.tsx`) — streaming UI, optimistic updates, swipe generation, continue-in-place, inline edit, auto-scroll. Hooks: `useMessageStreaming`, `useChatMessages`, `useInlineEdit`, `useCoarsePointer`.
- **`EditCharacterForm`** (`src/app/(app)/characters/character-form.tsx`) — ~400 lines, 15+ fields, avatar upload (`FileReader` → data URL), dynamic `alternateGreetings`, sampling presets, debounced per-field token counts, `beforeunload` unsaved-changes guard.
- **`ModelPickerDialog`** (`src/components/model-picker-dialog.tsx`) — portal-based command palette across providers, keyboard nav, favorites/recents, desktop card / mobile sheet.
- **`DiscoverBrowser`** (`src/components/discover/discover-browser.tsx`) — client-side filtering over 100+ cards, trait chips via context, URL-synced filter state, first-visit NSFW age gate.
- **`AuthForm`** (`src/components/auth-form.tsx`) — login/signup toggle, email-verify branch, Turnstile CAPTCHA, Discord OAuth.
- **State:** server components by default; local `useState` + custom hooks on the client; minimal context (Discover filters); `router.refresh()` after mutations; no Redux/Zustand.

### 3.3 Backend hot paths & side effects

- **API routes** under `src/app/api/**`. Auth/validation chokepoints: `withUser` / `withAdmin` wrappers (`src/lib/auth/current-user.ts`) inject the verified `userId`; `readJsonBody(req, Schema)` + zod (`src/lib/validation.ts`) at every write edge. userId is **always** read from the verified session, never from the body/query/path.
- **Chat inference path:** `POST /api/chat` (`withUser`) → `prepareChatTurn()` (validation, rate limit, NSFW gate, ownership, swipe/continue guards) → `resolveUpstream()` (`src/lib/inference/chat-inference.ts`; managed-model failover across backends on 5xx/408/429/401/403; BYOK = single attempt) → `streamNativeGenerate()` (AI SDK `streamText`, wrapped by `partsToSseResponse` into an **in-memory** OpenAI-format SSE `Response`) → `pumpTurn()` (`src/lib/inference/pump.ts`; reads that in-memory stream — **not** the raw provider socket, which the AI SDK layer owns and drains to completion independent of the pump; forwards deltas, **drain-to-persist** even on client disconnect, emits `FINAL_MARKER`, fires metering hooks).
- **Stream protocol** (`src/lib/inference/protocol.ts`): `FINAL_MARKER` separates live stream from canonical cleaned reply; `ERROR_MARKER` carries mid-stream classified errors over HTTP 200.
- **Billing/wallet** (`src/lib/billing/wallet.ts`): prepaid µUSD wallet, row-locked (`SELECT … FOR UPDATE`) reserve → settle → release, append-only ledger (credit/debit/refund/chargeback/adjustment), idempotent on `(source, refId)`; Stripe webhook (`/api/billing/webhook/stripe`, unauthenticated, signature-verified, idempotent on event ID). Catalog pricing bills branded price regardless of which backend served the turn.
- **External deps:** OpenRouter + OpenAI/Anthropic/DeepSeek/xAI/Groq/Mistral/Perplexity/Cohere (managed + BYOK), Stripe, Better Auth, Discord OAuth, PostHog, Postgres, vector store/embedder, email.
- **No background jobs / cron / queues.** Metering, presence updates, and memory embedding are fire-and-forget. Webhooks are synchronous (Stripe retries on 5xx).
- **`CHAR_FAKE_INFERENCE` seam** (`src/lib/billing/fake-inference.ts`): `isFakeInferenceEnabled()` = `NODE_ENV !== "production" && !!process.env.CHAR_FAKE_INFERENCE`. `fakeChatStreamResponse()` emits a real OpenAI-compatible SSE stream (word deltas + usage chunk + `[DONE]`), supports `failFirst`/`failStatus` for failover testing. Reserve/settle/ledger run for real against the synthetic cost — **no path grants free inference or alters debit math.**

---

## 4. Recommendations by area

### 4.1 Frontend

**Keep** Vitest + RTL for hook/logic tests; **expand** to the heavy client components that currently have none: `ChatPanel`, `EditCharacterForm`, `ModelPickerDialog`, `DiscoverBrowser`, `AuthForm`.

**Tradeoff to be honest about:** jsdom is great for logic but lies about real rendering — portals, focus traps, scroll-into-view, and the `ReadableStream` marker protocol all behave subtly differently. For those few components, use **Vitest 4 browser mode** (drives real Chromium via Playwright). Already on Vitest 4, so it's a config addition, not a new dependency tree.

- **jsdom (fast, cheap):** hook reducers, optimistic-update logic, filter state, form validation.
- **Browser mode (slower, real):** `ModelPickerDialog` focus/escape/backdrop, `ChatPanel` streaming + auto-scroll, avatar `FileReader` preview.

**Visual regression:** defer. The theme matrix (light/dark × rose/amethyst/teal) multiplies snapshots and they're brittle. When done, scope to ~5 canonical screens via Playwright screenshots, gated non-blocking initially.

### 4.2 Backend

**a) Consolidate onto Vitest `projects`.** The bespoke `check()` harness works but gives no parallelism, no `--filter`, no watch, no CI annotations. Vitest "projects" (workspaces) runs the **jsdom frontend** and a **node backend** project under one runner/report. Migrate incrementally — point a node project's `include` at `scripts/*-tests.ts`, convert file-by-file when you touch a suite. *Tradeoff:* real migration effort across 30 files, but it's opportunistic, not big-bang.

**b) Unlock parallel DB tests.** Today `wipeUsers()` against a shared DB with fixed user IDs forces serial execution.
- **Schema-per-worker / template-DB-per-worker** (*recommended*): each worker gets an isolated DB cloned from a migrated template (`CREATE DATABASE … TEMPLATE`). Fast, fully parallel, no interference.
- **Transaction-rollback-per-test:** faster still, but breaks for code managing its own transactions — the wallet `SELECT … FOR UPDATE` paths do, so it won't apply uniformly here.

**Contract testing:** the zod schemas already *are* the contract. Add a layer asserting each route's request/response against its schema, and fuzz inputs against the schemas (see §4.5). Optionally derive OpenAPI from zod for external/BYOK consumers.

**Keep real Postgres** — don't go in-memory (pgvector + `FOR UPDATE` won't reproduce). Testcontainers only if local/CI drift becomes painful; the GH Actions service container already gives parity.

### 4.3 E2E / flows requiring user interaction — **the headline gap**

The `.mjs` e2e scripts hand-roll a cookie jar over raw HTTP and **skip `/api/chat` entirely**. The most important interactive flow — send a message and watch it stream — has **no automated browser coverage**.

**Recommendation: adopt Playwright**, reusing the harness pattern already invented. `e2e-smoke.mjs` already spawns `next dev` in an isolated `.next-e2e` dir with a throwaway user and cleanup — that maps directly onto Playwright's `webServer` + `globalSetup`/`globalTeardown`. Same pattern, maintained framework, plus tracing, video, auto-retry, parallel workers.

Critical interaction-heavy flows to cover:
- **Chat turn** — send → stream tokens → `FINAL_MARKER` swap → swipe → continue → edit-in-place (run with `CHAR_FAKE_INFERENCE` for determinism and zero cost).
- **Character lifecycle** — create from scratch → avatar upload → edit → revision/clone → archive (the active `feat/character-editing` work).
- **Auth/onboarding** — signup → email-verify branch → onboarding age/gender gate → first-run connection seeding.
- **Billing** — top-up via Stripe test mode + Stripe CLI replaying the signed webhook → balance reflects credit → insufficient-balance reserve block.
- **Mobile** — the art-led chat header, history bottom sheet, long-press action sheet, and coarse-pointer affordances, at a mobile viewport.

**Why Playwright over alternatives:** best-in-class streaming/SSE handling, native file-upload and mobile emulation, trace viewer (doubles as flow documentation, §4.6), and it can also drive API-request E2E (so it can subsume `e2e-full.mjs` over time). Cypress is the main alternative but is weaker on multi-tab/streaming and slower in CI.

**Complementary, not a substitute:** gstack's `/qa`, `/browse`, `/canary` skills are excellent for *agent-driven exploratory* dogfooding and post-deploy canaries — but they're not committed, deterministic, CI-gating tests. Use both: Playwright for the regression net, gstack for exploration and production canaries.

### 4.4 Load testing — currently nonexistent

**Recommendation: k6.** JS-scripted, first-class SSE support, thresholds (`http_req_duration p(95)<…`) as CI pass/fail gates. Artillery is a fine YAML-first alternative; Gatling is heavier (JVM). k6 fits best.

**The key insight:** run load tests with `CHAR_FAKE_INFERENCE` so you measure **your system**, not the provider's latency (which would dominate every number and cost real money). What to actually stress:

- **The streaming pump** under many concurrent streams — including the *drain-to-persist* invariant (does the server keep reading upstream and persisting when clients disconnect mid-stream at scale?).
- **The wallet `SELECT … FOR UPDATE` per turn** — the most likely contention point. Safe per-user (rows don't collide across users), but worth probing: a single user hammering, and global throughput of reserve→settle→ledger writes.
- **`/api/connection/models`** multi-source enumeration and **webhook replay** idempotency under burst.

Baselines to establish: p95 first-token latency (app overhead only), sustained tokens/sec, concurrent-stream ceiling, DB connection-pool saturation point.

### 4.5 Edge cases

**a) Property-based testing with `fast-check`** for pure logic — highest ROI for a platform handling money:
- **Billing math:** `quoteFromProviderCostMicro`, reserve/settle/release invariants (balance == SUM(ledger); never negative; idempotency on `(source, refId)`).
- **Token budgeting / context truncation** in `prompt-composer` (never exceed `maxContextTokens`; never drop the system prompt).
- **`cleanResponse` / anti-repetition pipeline** and stream-marker parsing (`FINAL_MARKER`, `ERROR_MARKER` with NUL separators) — feed adversarial byte sequences.

**b) Explicit scenario tests** for the stateful edge cases the architecture creates:
- Client disconnect mid-stream → reply still fully persisted (drain-to-persist).
- Provider failover (`failFirst=N`) → next backend, correct billing at branded price.
- Mid-stream `ERROR_MARKER` (HTTP 200 but error) → surfaced cleanly, not billed.
- Insufficient balance → reserve blocks before any provider call.
- Webhook replay (same Stripe event ID) → credited once.
- Rate-limit hit, NSFW gate for non-adults, untrusted imported-card trust gating.
- Concurrency: two turns on one chat, swipe races (extend `concurrency-tests.ts`).

**c) Schema fuzzing:** throw malformed/oversized/wrong-type bodies at every route; assert the `readJsonBody` + zod chokepoint rejects cleanly (never 500s, never reaches business logic).

### 4.6 Documenting user flows

**Recommendation: a canonical `docs/USER-FLOWS.md` catalog, cross-linked to Playwright specs — tests are the proof the doc is true.** Fits the existing per-feature `docs/` culture.

Structure:
- **One entry per critical journey** with a stable flow ID (e.g. `FLOW-CHAT-001`): preconditions → steps → expected outcome → which Playwright spec covers it (`@FLOW-CHAT-001` tag in the test title). Doubles as a **coverage map** — any flow without a linked spec is a visible gap.
- **Mermaid diagrams** for the genuinely complex flows: chat turn lifecycle (compose → reserve → stream → pump → settle), billing reserve/settle/release, character edit→revision→lineage pinning, auth/onboarding gating.
- **Auto-generated evidence:** Playwright trace viewer + video per flow is the best "show me what the user sees" artifact; `playwright show-report` is shareable.

**Tradeoff vs alternatives:** dedicated test-case managers or BDD/Gherkin (`playwright-bdd`) add ceremony. Gherkin is worth it only if non-engineers author flows; for an eng-owned codebase, tagged Playwright specs + one markdown catalog is lighter and stays in sync (tests fail when the flow breaks).

---

## 5. Phasing by importance

Phases are ordered by **importance** — severity of what breaks if untested × business/user impact — not by build convenience. This reconciles the two orderings elsewhere in this doc: §7.5's build order (billing first, because billing is the active effort) and the older "biggest coverage gain first" framing (Playwright first).

**The one judgment call:** P0 leads with billing because money-correctness failures are the highest *severity* even if lower *frequency*, and it's the stated current focus (§7). P1's chat E2E is the biggest *coverage* gain. If you'd rather optimize for breadth-of-coverage over severity, swap P0 ↔ P1.

### P0 — Money correctness (highest severity: a bug moves real dollars)

The current focus (§7), and the work with the worst failure mode. Almost entirely *extends existing suites* — low infra cost, high payoff.

- **Billing Tier 1 checklist** (§7.3): BYOK bills nothing (0 ledger rows), chargeback end-to-end (`charge.dispute.created` → clawback + `needsReview`), non-zero commission in the live chat path, summarizer reserve-less debit, unpriced-model reserve gate, explicit `/api/chat` 402 on insufficient credit.
- **`scripts/billing-invariants-tests.ts`** (§7.4) — the one genuinely new file. `fast-check` over random op sequences asserting the 5 invariants.

### P1 — The headline coverage gap (highest coverage gain)

The single most important user journey — send a message and watch it stream — has **zero** automated browser coverage (§4.3).

- **Adopt Playwright**, reusing the `e2e-smoke.mjs` harness pattern (isolated `.next-e2e`, throwaway user, cleanup → `webServer` + `globalSetup`).
- **Chat-turn E2E** under `CHAR_FAKE_INFERENCE`: send → stream → `FINAL_MARKER` swap → swipe → continue → edit-in-place.
- Seed **`docs/USER-FLOWS.md`** with the top ~8 journeys, cross-linked to specs (the coverage map).

### P2 — Robustness edges + load baselines (establish now, while traffic is low)

- **Billing Tier 2** (§7.3): TTL lazy sweep, reconcile limits/boundaries, failover status mixes, Stripe customer idempotency + malformed webhooks, rate-limit boundaries, ledger pagination clamps.
- **k6 load tests** (§4.4) under `CHAR_FAKE_INFERENCE`: the streaming pump (drain-to-persist at scale) + wallet `SELECT … FOR UPDATE` contention. CI thresholds as pass/fail gates; capture p95 first-token, concurrent-stream ceiling, pool saturation.
- Remaining P1 Playwright flows: character lifecycle, auth/onboarding gating, Stripe top-up, mobile shell.

### P3 — Broaden correctness (cheap confidence, non-money)

- **`fast-check`** on token budgeting / context truncation and `cleanResponse` / stream-marker parsing (§4.5a).
- **Component coverage** of the heavy components — Vitest **browser mode** for the portal/streaming/focus-trap ones (`ModelPickerDialog`, `ChatPanel`, avatar `FileReader`); jsdom for the logic ones (§4.1).
- **Billing Tier 3** (§7.3): fake-inference clamps, catalog malformed-YAML + admin mutations, pricing with zero/negative tokens.

### P4 — Infrastructure & polish (lowest urgency, opportunistic)

- **Consolidate** the 30 `*-tests.ts` onto Vitest **projects** + **parallel DB isolation** (template-DB-per-worker) (§4.2). Migrate file-by-file when you touch a suite — never big-bang.
- **Scoped visual regression** (§4.1) once everything above is stable — ~5 canonical screens, non-blocking.

---

## 6. Open decisions

- **Runner consolidation:** migrate the 30 `*-tests.ts` to Vitest projects, or keep the bespoke harness and only add new layers around it? (Lean: migrate, incrementally.)
- **E2E framework:** Playwright (strong rec) vs. extending the `.mjs` HTTP scripts?
- **Load tool:** k6 (rec) vs. Artillery?
- **Visual regression:** in-scope now or explicitly deferred?

---

## 7. Billing & wallet — complete flow coverage plan

This is the **current focus**. The goal is coverage of *every* billing/wallet flow. The good news: billing is already the best-tested domain in the codebase — 8 suites spanning unit → integration (real Postgres) → HTTP/e2e. "Test all the flows" therefore means **closing ~20 specific untested branches** and **adding property-based invariant tests**, almost entirely by *extending the existing suites* rather than building new infrastructure.

### 7.1 The billing/wallet flow inventory

**Wallet lifecycle** (`src/lib/billing/wallet.ts`)
- `reserveForTurn` — pre-flight hold; lazy TTL sweep (10 min); branches: happy, `insufficient_credit`, `unpriced_model`; row-locked (`SELECT … FOR UPDATE`) on the `wallet` row.
- `settleTurn` — debit actual cost, mark reserve settled; no-op if already settled/released or `actualCostMicro == 0`; idempotent on `(source='inference', refId=reserveId)`.
- `recordSettleInputs` — durable anchor written *before* fire-and-forget settle, so reconciliation can finish a failed settle.
- `releaseReserve` — unwind a hold without debit; idempotent.
- `reconcileUnsettledReserves` — sweep leaked reserves: settle anchored ones, release truly abandoned ones (grace 15 min / abandon 60 min / limit 500).

**Ledger** (`src/lib/billing/wallet.ts`)
- `applyLedger` — single insert + balance-cache update, idempotent via `ON CONFLICT (source, ref_id)`.
- Kinds: `credit` / `debit` / `refund` / `chargeback` / `adjustment`.
- Invariant: `wallet.balance_micro == SUM(wallet_ledger.amount_micro)` (`verifyBalanceInvariant`).
- `getLedger` / `getLedgerStats` — paginated read + lifetime aggregates.

**Metered inference billing** (`src/lib/billing/chat-billing.ts`, `src/app/api/chats/[id]/messages/route.ts`)
- **Managed** (`charModel != null`): reserve at branded max → settle at branded actual (token count × catalog price, **independent of which backend served**). COGS attribution from provider-reported cost, else token-estimate fallback.
- **BYOK** (`charModel == null`): `reserveId == null`, **zero wallet mutations**.
- Failover billing: branded price regardless of backend swaps.
- Summarizer: a **reserve-less `debit()`** path, skipped for a managed user at or below $0 available (billing audit F5).

**Pricing / µUSD math** (`src/lib/billing/usage-pricing.ts`)
- `MICRO_PER_USD = 1_000_000` (integer math, no float drift).
- Reserve = ceil (never under-reserve); settle = round-nearest.
- `quoteMaxMicro` / `quoteMaxFromPriceMicro` (reserve), `quoteFromProviderCostMicro` / `quoteFromTokensMicro` / `quoteFromTokensPriceMicro` (settle), commission multiplier, UNKNOWN-model fallback ($0.5/$1.5 per M).

**Catalog** (`src/lib/billing/char-catalog.ts`)
- YAML load + validation (credentials exist, providers known, prices ≥ 0, no dup ids), hot reload on mtime.
- Branded price per model; backends with priority; public vs admin projections.
- Admin mutations: `adminSetDefaultModel` / `adminSetModelEnabled` / `adminMoveModel` / `adminMoveBackend`.

**Stripe** (`src/lib/billing/stripe.ts`)
- `createTopupCheckout` — min $10, idempotent customer in `payment_customer`, `payment_topup` row.
- `verifyStripeEvent` — signature verify before any mutation.
- `handleStripeEvent` — idempotent on event id (`webhook_event`); handles `checkout.session.completed` (credit), `charge.refunded` (refund clawback), `charge.dispute.created` (chargeback + `needsReview`).
- `clawbackForCharge` — delta math so partial/cumulative refunds never double-count.

**Admin** (`src/lib/billing/wallet.ts`, `wallet-analytics.ts`, `src/app/api/admin/billing/**`)
- `adjust` (signed comp-credit/correction, may drive balance negative), `markClawbackReviewed`, risk dashboards (`getNegativeWallets`, `getClawbackEvents`, `getRiskCounts`), platform stats (`getPlatformStats`, `getUserBreakdown`).

**Rate limiting** (`src/lib/billing/chat-rate-limit.ts`)
- Fixed-window per-minute (default 30) + per-day (default 2000); fail-open on DB error; admins exempt.

**Test seam** (`src/lib/billing/fake-inference.ts`)
- `isFakeInferenceEnabled` = `NODE_ENV !== 'production' && CHAR_FAKE_INFERENCE`; config precedence DEFAULTS < env < request override; `failFirst`/`failStatus`/`noUsage`/`cost` knobs; synthetic SSE + summary responses. **Real** reserve/settle/ledger run against the synthetic cost.

### 7.2 Coverage matrix (existing 8 suites)

Existing suites: `billing-pricing-tests.ts`, `billing-fake-inference-tests.ts`, `billing-catalog-tests.ts` (unit); `billing-catalog-routing-tests.ts`, `billing-wallet-tests.ts`, `billing-reconcile-tests.ts` (integration, real PG); `billing-tests.mjs`, `billing-e2e-audit.mjs` (HTTP/e2e).

| Flow | Status | Untested branch (if not full) |
|---|---|---|
| Reserve happy path | ✅ Covered | — |
| Reserve insufficient_credit | ✅ Covered | no explicit API-level 402 assertion |
| Reserve unpriced_model gate | ❌ Gap | `unpriced=true` path never hit |
| Reserve TTL lazy sweep | ⚠️ Partial | only manual `status='expired'`, not the sweep trigger |
| Settle (managed) | ✅ Covered | only primary + one failover backend |
| Settle (BYOK = zero wallet writes) | ⚠️ Partial | no explicit "0 ledger rows" assertion |
| Settle idempotency | ✅ Covered | — |
| Release hold | ✅ Covered | — |
| Summarizer reserve-less debit | ❌ Gap | path never exercised for billing |
| Reconcile (metered / abandoned / already-settled) | ✅ Covered | limit enforcement, mid-loop DB error, exact grace/abandon boundaries |
| Ledger balance invariant | ✅ Covered | systematic/random sequences (see §7.4) |
| Credit (Stripe top-up) | ✅ Covered | customer idempotency, multiple top-ups |
| Debit (metered) | ✅ Covered | BYOK + summarizer paths |
| Refund delta clawback | ✅ Covered | — |
| Chargeback (`charge.dispute.created`) | ⚠️ Partial | no HTTP webhook test of the dispute path / `needsReview` |
| Clawback review | ✅ Covered | — |
| Admin adjust | ✅ Covered | invalid `userId` GET |
| Rate limit | ✅ Covered | exact boundary, disabled (`0`) state, fail-open |
| Catalog load + branded pricing | ✅ Covered | malformed YAML *syntax*, admin mutations |
| Commission multiplier | ⚠️ Partial | unit-tested at 0%/10% only; never asserted end-to-end |
| Fake-inference seam | ✅ Covered | invalid-range clamps (neg tokens, >1e6, bad failStatus), explicit `noUsage` |
| Stripe webhook signature | ✅ Covered | — |
| Failover billing | ⚠️ Partial | mixed statuses (503→400), all-400 terminal, reserve gate before any attempt |
| Concurrency (reserve / clawback / credit) | ✅ Covered | — |

### 7.3 Prioritized checklist

**Tier 1 — money-correctness (a bug here moves real dollars)**
- [ ] **BYOK bills nothing** — managed turn debits, BYOK turn produces **0 ledger rows**. → `billing-e2e-audit.mjs`
- [ ] **Chargeback end-to-end** — replay `charge.dispute.created`; assert clawback + `needsReview`. → `billing-tests.mjs`
- [ ] **Non-zero commission in the live chat path** — run with non-zero commission, assert `dropMicro`. → `billing-e2e-audit.mjs`
- [ ] **Summarizer debit** — reserve-less `debit()` + invariant + concurrency. → `billing-wallet-tests.ts`
- [ ] **Unpriced-model reserve gate** — `unpriced=true` → `{ok:false,"unpriced_model"}`, no backend attempt. → `billing-catalog-routing-tests.ts`
- [ ] **Explicit `/api/chat` 402** — insufficient credit returns 402 before any provider call. → `billing-tests.mjs`

**Tier 2 — robustness / lifecycle edges**
- [ ] Lazy TTL sweep actually fires (not just manual expiry). → `billing-wallet-tests.ts`
- [ ] Reconcile: `limit` enforcement, DB error mid-loop, exact grace/abandon boundaries. → `billing-reconcile-tests.ts`
- [ ] Failover: 503→400-terminal, all-400 terminal-early, reserve gate rejects before any backend. → `billing-catalog-routing-tests.ts`
- [ ] Stripe: customer idempotency, concurrent credits across different events, malformed/missing webhook fields. → `billing-tests.mjs`
- [ ] Rate limit: exact per-min/per-day boundary, disabled (`0`) state, fail-open on DB error. → `billing-tests.mjs`
- [ ] Read paths: ledger pagination clamps (`limit=0`, huge offset), admin GET with invalid `userId`. → `billing-tests.mjs`

**Tier 3 — input validation / config**
- [ ] Fake-inference clamps: negative tokens, `>1e6`, `failStatus` outside `[400,599]`, explicit `noUsage`. → `billing-fake-inference-tests.ts`
- [ ] Catalog: malformed YAML *syntax*; admin mutations (`adminSetModelEnabled` / `adminMoveModel` / `adminMoveBackend`). → `billing-catalog-tests.ts`
- [ ] Pricing with zero/negative token counts. → `billing-pricing-tests.ts`

### 7.4 Highest-leverage addition: property-based invariant suite

Hand-written cases only cover what we thought of. Add **`fast-check`** to generate thousands of random operation sequences and assert the invariants that must *always* hold. New suite: **`scripts/billing-invariants-tests.ts`** (integration, real Postgres) — the only genuinely new file.

Invariants to assert over arbitrary sequences of credit/debit/refund/chargeback/adjustment/reserve/settle/release:
1. `balance_micro == SUM(ledger.amount_micro)` always.
2. Reserves never drive *available* balance negative (only admin `adjust` may go negative).
3. `clawbackForCharge` never over-claws across any ordering/duplication of refund + dispute events for one charge.
4. Reserve (ceil) `>=` settle (round) for the same turn — never under-reserved.
5. Replaying any `(source, refId)` is a no-op.

### 7.5 Build order & run cadence

**Build order:** Tier 1 → `billing-invariants-tests.ts` → Tier 2 → Tier 3 (Tier 2/3 opportunistically, when next touching each area).

**Run cadence:**
- **Every PR (blocking, in the CI `database` job):** the unit suites + all integration suites including the new `invariants` suite. Run property tests with a **fixed seed** and a modest count (~500 sequences) so they're deterministic and fast.
- **Nightly:** the HTTP/e2e suites (`billing-tests.mjs`, `billing-e2e-audit.mjs`) — they boot the server, keep them off the per-PR path. Re-run property tests with a **higher count + random seed** to keep finding new sequences.
- **Pre-deploy:** `billing-e2e-audit.mjs` against staging (it self-heals balances, so it's safe to run live).

---

## Appendix: key file references

| Concern | File |
|---|---|
| Vitest config / setup | `vitest.config.ts`, `vitest.setup.ts` |
| Node test helpers | `scripts/test-support.ts`, `scripts/ts-register.mjs`, `scripts/ts-resolve-hook.mjs` |
| CI | `.github/workflows/ci.yml` |
| Auth/validation chokepoints | `src/lib/auth/current-user.ts`, `src/lib/validation.ts` |
| Chat inference path | `src/app/api/chats/[id]/messages/route.ts`, `src/lib/chat/prepare-chat-turn.ts`, `src/lib/inference/chat-inference.ts`, `src/lib/inference/provider.ts`, `src/lib/inference/pump.ts` |
| Stream protocol | `src/lib/inference/protocol.ts` |
| Billing/wallet | `src/lib/billing/wallet.ts`, `src/lib/billing/char-catalog.ts`, `src/lib/billing/stripe.ts` |
| Fake inference seam | `src/lib/billing/fake-inference.ts` |
| Heavy frontend components | `src/app/chats/[id]/chat-panel.tsx`, `src/app/(app)/characters/character-form.tsx`, `src/components/model-picker-dialog.tsx`, `src/components/discover/discover-browser.tsx`, `src/components/auth-form.tsx` |
| Proxy / CSRF / auth gate | `src/proxy.ts` |
| Existing E2E scripts | `scripts/e2e-smoke.mjs`, `scripts/e2e-full.mjs`, `scripts/e2e-realchat.mjs` |
