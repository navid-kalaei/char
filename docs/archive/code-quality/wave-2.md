# Wave 2 — Slim `api/chat/route.ts`: Execution Plan

_Derived from [CODE-QUALITY-IMPROVEMENT-PLAN.md](./CODE-QUALITY-IMPROVEMENT-PLAN.md) Wave 2 (BE-8/9/10). Re-verified against `refactor/drizzle-query-builder-crud` on 2026-06-25 by reading the actual files. **Several of the audit's premises were stale — this plan corrects them and re-scopes accordingly.** Where this plan and the audit/parent plan disagree, this plan is the verified one. Same convention as [WAVE-1-PLAN.md](./WAVE-1-PLAN.md)._

## Premise corrections (read first)

| Parent-plan claim | Verified reality | Impact |
| --- | --- | --- |
| `route.ts` is 857 LOC, "entire pipeline inline in one POST" | **856 LOC.** The stream *mechanism* is already extracted — `pumpTurn` lives in `src/lib/inference/pump.ts` (lifted verbatim in a prior pass; see its header). What's inline is the POLICY: the `PumpHooks` closures (`cleanReply`/`finalize`/`persistReply`/`meterTurn`/`classify*`) + everything upstream of the pump. | "Stream pump → `chat-stream.ts`" is **already done**. BE-8 is now about the *orchestration glue*, not the pump. |
| Summarisation at 312–406 | **313–407** | minor |
| Vector memory at 408–463 | **409–464** | minor |
| Reserve + failover + BYOK at 528–685 → one `chat-billing.ts` | Two distinct concerns at different lines: **reserve gate 527–562** (pure billing) and **upstream resolution 577–698** (inference + failover taxonomy + fake-inference seam + BYOK; *no wallet mutation*). They should split into **two** modules, not one. | re-scoped: `chat-inference.ts` (resolve) ≠ `chat-billing.ts` (reserve/settle). |
| Stream pump + settle at 700–857 → keep or `chat-stream.ts` | Pump is already external. Lines **700–847** are the inline hook closures. The only money in them is the settle math inside `meterTurn` (798–845). | settle math → `chat-billing.ts`; the clean/finalize/persist closures are short + chat-specific → **stay in route**. |
| BE-9: "side-effecting writes buried inside validation branches" (`connection/test` 49–64) | The `writeSecret` in `connection/test` is **already a discrete, commented step ("1) Persist a freshly-entered key")** after `readJsonBody`, not buried in a zod branch. | BE-9's `connection/test` half is largely moot; the real BE-9 win is the PATCH dispatch. Stays **optional**. |
| — (not in parent plan) | `scripts/billing-catalog-routing-tests.ts` is a **hand-maintained reproduction** of route.ts's managed failover path: _"reproduces exactly what route.ts does… kept in lockstep with route.ts `isFailoverWorthy`."_ | **New BE-8 payoff:** extracting the failover loop lets this test import the *real* code, deleting the lockstep-drift copy. Call this out as a deliverable. |

Existing infra confirmed present:
- `pumpTurn(upstream, hooks)` in `pump.ts` — provider/DB-agnostic, unit-tested by `test:pump`.
- Wallet primitives (`reserveForTurn`/`settleTurn`/`recordSettleInputs`/`releaseReserve`/`debit`) already in `wallet.ts` (post-BE-5).
- Inference primitives: `streamNativeGenerate`, `resolveBackendConnection`, `buildGenerateBody`, `getCredentialFrom`, `loadCharConfig`.
- Memory primitives: `insertMessages`/`queryMemory`/`fuseByRRF` (`vector-memory.ts`); `summariseSlice` (`summariser.ts`).
- Error helper: `handleUpstreamError`/`logUpstreamError`/`classifyUpstreamError`/`messageForCode` (post-BE-2).
- Fake-inference seam: `isFakeInferenceEnabled`/`resolveFakeConfig`/`fakeChatStreamResponse`.

## The gate (run after every PR)

```bash
npx tsc --noEmit                 # 0 errors
npx eslint .                     # 0 errors; warning count must not increase (baseline 50)
npx knip                         # unused-export count must not increase
# Money-path suites — the WHOLE POINT of this wave is keeping these green:
npm run test:billing             # 6 sub-suites incl. fake-inference + catalog-routing
npm run test:pump                # stream protocol / FINAL_MARKER / ERROR_MARKER
npm run test:inference           # native generate / SSE
npm run test:vectors             # recall / RRF
```

`docker compose up -d` (Postgres on `127.0.0.1:55432`), `DATABASE_URL` in `.env.local`. Don't run `next build` while `next dev` is live (shared `.next`). A purely structural move must leave `tsc`/test counts identical — a broken test means it wasn't behavior-preserving; stop and reconcile.

**Risk note (load-bearing invariants — do NOT regress):**
- `FINAL_MARKER` / `ERROR_MARKER` wire contract (reply-cleanup + error-sanitization memories).
- Reserve→settle idempotency: reserve the BRANDED max; settle the actual; release on no output. `recordSettleInputs` is the durable anchor for `reconcileUnsettledReserves`. Idempotent on `reserveId` / `(source, refId)`.
- Failover taxonomy `isFailoverWorthy` (5xx/408/429/401/403 retry; 4xx-shape terminal; mid-stream never failed over).
- Drain-to-persist: no abort signal on the upstream fetch — the stream outlives client disconnect so the full reply persists.
- `LOOB_FAKE_INFERENCE`: fakes only the provider HTTP response; reserve/settle/ledger/pricing run for real.

---

## Recommended PR order

Ordered by money-risk (low → high). Each is one atomic, behavior-preserving PR; re-run the full money gate after each.

```
PR1  BE-8a  chat-memory.ts        index + RRF recall      no money            ½d
PR2  BE-8b  chat-inference.ts     resolveUpstream + failover (no wallet mut.)  ¾d
PR3  BE-8c  chat-summarisation.ts threshold + summary debit (fire-and-forget)  ½d
PR4  BE-8d  chat-billing.ts       reserve gate + settle math (CORE money)      ¾d
PR5  BE-8e  prepareChatTurn ctx   parse/guards/load (optional — lands <300)    ½d
--- optional, lower urgency ---
PR6  BE-9   chat-sessions PATCH dispatch map                                   ½d
PR7  BE-10  split prompt-composer.compose()                                    1d
```

Rationale: memory first (zero wallet impact, proves the context-object seam). Inference next — it produces a `Response` but mutates no wallet, and it pays off immediately by letting `billing-catalog-routing-tests.ts` import the real failover loop. Summarisation third — it carries a fire-and-forget, idempotent debit. The reserve/settle core money path is last and most isolated by then. PR5 is the optional cleanup that actually drops the route under 300; PR1–4 alone get it to ~330–360.

Each helper takes a **plain context object** and returns a result (or mutates the passed `chat`/returns new fields) — no hidden globals, so each becomes independently unit-testable (the stated goal of the wave).

---

## PR1 · BE-8a — `chat-memory.ts` (semantic recall)

- **Risk:** low (best-effort throughout; failure → empty recall) · **Effort:** ½d
- **Where:** route.ts **409–464**.
- **Do:** Extract `recallMemories(args): Promise<MemoryItem[]>` where
  `args = { userId, chat, history, settings, character, personaName, dryRun }`.
  It owns: the index-aged-out-turns step (`insertMessages` + `setVectorIndexed`, gated on `!dryRun && indexTarget > chat.vectorIndexedThrough`) and the hybrid RRF recall (context-window query + last-user query → `fuseByRRF` → filter by `recallCutoff` → `slice(topK)`). Returns `retrievedMemories`. Keep all the hidden-message filtering and the `vectorProtectRecent` / `vectorQueryMessageCount` semantics byte-identical.
- **Caution:** preserve the `setVectorIndexed(...).catch(() => {})` swallow and the "embed with speaker label" formatting (`${userLabel/charName}: ${content}`) — recall fidelity depends on it.
- **Done when:** route calls `retrievedMemories = await recallMemories(...)`; `chat-memory.ts` is importable + has a focused unit test (seed a chat, assert indexed-through advances and recall excludes the protect window).
- **Tests:** `npm run test:vectors` + full money gate.

## PR2 · BE-8b — `chat-inference.ts` (upstream resolution + failover)

- **Risk:** low–med (produces a `Response`; **no wallet mutation**) · **Effort:** ¾d
- **Where:** route.ts **577–698** + `isFailoverWorthy` (97–100).
- **Do:** Extract
  `resolveUpstream(args): Promise<{ upstream: Response | null; terminalError: {message;code;status} | null; servedBackend: {model;credential} | null }>`
  where `args = { charModel, settings, composedMessages, stop, effMaxTokens, fakeOverride, userId }`. Move `isFailoverWorthy` with it (export it). It owns: the char-catalog backend loop (priority order, fake-inference per-attempt branch, `getCredentialFrom`/`resolveBackendConnection`/`buildGenerateBody`/`streamNativeGenerate`, the failover taxonomy, transport-vs-status terminal branches) **and** the BYOK single-attempt branch (`getProvider().secretKey` → `readSecretValue` → `streamNativeGenerate`, using `handleUpstreamError`). Route keeps the `if (!upstreamResp) releaseReserve + 502` block (it's billing-adjacent) — `resolveUpstream` just reports the terminal error, never touches the wallet.
- **Payoff — kill the lockstep copy:** after this lands, re-point `scripts/billing-catalog-routing-tests.ts` to import the real `resolveUpstream`/`isFailoverWorthy` instead of its hand-maintained reproduction, deleting the "kept in lockstep" drift. (Do this in the same PR or an immediate follow-up; note it in the commit.)
- **Caution:** no abort signal (drain-to-persist). Preserve the `status === 200 ? 502 : status` normalisation and the fake-inference `i`-indexed `failFirst` behavior exactly.
- **Done when:** route gets `{ upstream, terminalError, servedBackend }` from one call; failover + BYOK behavior unchanged; routing test imports real code.
- **Tests:** `npm run test:billing` (esp. `test:billing:routing`, `test:billing:fake`), `npm run test:inference`.

## PR3 · BE-8c — `chat-summarisation.ts`

- **Risk:** med (carries a fire-and-forget, idempotent debit) · **Effort:** ½d
- **Where:** route.ts **313–407**.
- **Do:** Extract `maybeSummarise(args): Promise<void>` (mutates the passed `chat.summary`/`chat.summarisedThrough` in place, as today) where
  `args = { userId, chat, history, settings, character, personaName, userNameFallback, charModel, characterId }`.
  It owns: the threshold check, the hidden-message-excluded slice, `summariseSlice`, `setSummary`, the branded-vs-BYOK `recordUsage`, and the managed `debit` (idempotent on `${chat.id}:${keepFrom}`). Keep the outer `try/catch` "carry on without summary" swallow and the `void debit(...).catch(logUpstreamError)` exactly.
- **Caution:** the debit's `baseCostMicro` math (provider cost vs `quoteFromTokensMicro` on the *real backend* model) and `commissionPercent: 0` are the margin contract — move verbatim. The summary's branded-model-under-`"char"` usage-log rule must survive.
- **Done when:** route calls `await maybeSummarise(...)` before composing; summary refresh + summary debit behavior unchanged.
- **Tests:** `npm run test:billing` (debit idempotency), full gate.

## PR4 · BE-8d — `chat-billing.ts` (reserve gate + settle)

- **Risk:** med-high (the core money path) · **Effort:** ¾d · **Do last of the BE-8 set**
- **Where:** route.ts **527–562** (reserve gate) + **798–845** (settle math inside `meterTurn`).
- **Do:** Two focused functions:
  1. `reserveTurn(args): Promise<{ ok: true; reserveId: string } | { ok: false; response: NextResponse }>` — wraps the managed pre-flight reserve (estimate prompt tokens → `quoteMaxFromPriceMicro` → `reserveForTurn` → 402 on insufficient credit). Route does `const r = await reserveTurn(...); if (!r.ok) return r.response; reserveId = r.reserveId;`.
  2. `settleMeteredTurn(args): Promise<void>` — the body of `meterTurn`'s managed branch: branded `actualMicro` (`quoteFromTokensPriceMicro`), `baseMicro` (provider cost vs real-backend estimate), `recordSettleInputs` (awaited anchor) → `void settleTurn(...).then(maybeNotifyLowBalance)`. Plus the empty-output `releaseReserve` branch.
  The `meterTurn` hook in route shrinks to: compute tokens/cost, `recordUsage(...)`, then `await settleMeteredTurn(...)`. `recordUsage` (usage-log, not wallet) can stay in the route hook or move alongside — keep it in the hook to keep this module wallet-only.
- **Caution:** the **ordering invariant** — `recordSettleInputs` is awaited (durable anchor) BEFORE the fire-and-forget `settleTurn`; a lost settle is finished by `reconcileUnsettledReserves`. Do not reorder or make the anchor fire-and-forget. Reserve the BRANDED max; settle the ACTUAL. Idempotent on `reserveId`.
- **Done when:** reserve gate and settle are independently importable + unit-testable; route's `meterTurn` is thin; reserve→settle→release debits identically under `LOOB_FAKE_INFERENCE`.
- **Tests:** `npm run test:billing` (ALL sub-suites — wallet, reconcile, fake, routing), `npm run test:pump`.

## PR5 · BE-8e — `prepareChatTurn` context builder (optional, lands route < 300)

- **Risk:** low (pure validation/loading move; no money) · **Effort:** ½d
- **Where:** route.ts **134–311** (parse → guards → parallel load → managed resolution → chat resolve → author's note → user-turn append → swipe/continue setup).
- **Do:** Extract `prepareChatTurn(req, userId): Promise<{ ok: false; response: NextResponse } | { ok: true; ctx: ChatTurnContext }>` returning a discriminated union so early-returns become `if (!prep.ok) return prep.response`. `ctx` carries `{ body, character, persona, settings, lorebooks, chat, charModel, isManaged, dryRun, swipe, continueTurn, history, swipeIndex, continueIndex, continueBase }`. This is what actually drops the route under 300; PR1–4 alone leave it ~330–360.
- **Caution:** the rate-limit + dryRun-inspector gates have side-channel order (admin exempt, `CHAR_PROMPT_INSPECTOR`); keep them first and in order. The `appendMessage` user-turn write must stay before compose.
- **Done when:** route POST reads as: `prepareChatTurn → maybeSummarise → recallMemories → compose → (dryRun return) → reserveTurn → resolveUpstream → pumpTurn` + thin hooks. `route.ts` < 300 LOC.
- **Tests:** full gate; spot-check NSFW gate + swipe/continue guards still 4xx correctly.

---

## PR6 · BE-9 — Flatten `chat-sessions/[chatId]` PATCH (optional)

- **Risk:** med (behavior change if batching is enabled) · **Effort:** ½d
- **Where:** `chat-sessions/[chatId]/route.ts` PATCH **63–154** — a priority cascade of early-returning `if` branches (archived / clear / truncateFrom / swipe-trio / setHidden / edit / title / authorsNote), each with its own `purgeChat` semantics.
- **Reality check:** the parent plan also names the `connection/test` inline secret-write — **already a discrete commented step**, not buried in validation. Skip that half.
- **Do:** Convert the cascade to a dispatch map keyed by operation, each entry declaring its handler + whether it purges the vector store. Preserve per-op purge rules exactly (clear/truncate/setHidden/edit purge; swipe-trio purges only when `index < vectorIndexedThrough`; title/authorsNote/archive don't). **Decide explicitly:** keep single-op-per-call (pure refactor, zero behavior change — recommended) OR allow batched ops (new capability; the frontend sends one op per call today, so batching is speculative — defer unless a caller needs it).
- **Done when:** PATCH dispatches by operation; purge semantics identical; if batching is added, order + purge precedence is defined and tested.
- **Tests:** `npm run test:chat-store`, `npm run test:vectors` (purge-on-mutation).

## PR7 · BE-10 — Split `prompt-composer.compose()` (optional, lowest urgency)

- **Risk:** med · **Effort:** 1d
- **Where:** `prompt-composer.ts` `compose()` **151–632** (~480 LOC, pure, well-sectioned: 1 lorebook pick · 2 system message · 3 fixed extras + depth/PHI · 4 history-budget window · 5 assemble).
- **Do:** Extract `compose-system.ts` (sections 1–2 → `systemContent` + `triggeredEntries`), `compose-budget.ts` (section 4 → history window selection + `fixedTokens`/`SAFETY_MARGIN` math), `compose-memory.ts` (the inject-non-duplicated-recall step). `compose()` becomes the assembler that wires them. The sections share `tmpl`/`count` closures and `count(systemContent)` feeds the budget — thread those as params, don't duplicate.
- **Caution:** this is the ST-parity prompt contract (operator-precedence preamble, card override slots, `{{original}}` interpolation, depth-injection splice order, continuity reminder position). It is pure and **heavily test-covered** — capture a golden `compose()` output for a fixed input and assert byte-identical before/after each extraction.
- **Decision:** **Defer entirely if Wave 2's risk budget is spent on BE-8.** It's the lowest-urgency item in the wave and touches the most load-bearing prompt logic.
- **Done when:** `compose()` reads as composition of the three; golden output identical.
- **Tests:** lorebook/compose coverage (`npm run test:lorebooks`), a new golden-prompt assertion.

---

## Tracker

| ID | Task | New file | Risk | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| BE-8a | Extract semantic recall | `chat-memory.ts` | low | ½d | ☑ |
| BE-8b | Extract upstream resolution + failover; re-point routing test | `chat-inference.ts` | low-med | ¾d | ☑ |
| BE-8c | Extract summarisation + summary debit | `chat-summarisation.ts` | med | ½d | ☑ |
| BE-8d | Extract reserve gate + settle math | `chat-billing.ts` | med-high | ¾d | ☑ |
| BE-8e | Extract request-context builder | `prepare-chat-turn.ts` | low | ½d | ☑ |
| BE-9 | PATCH dispatch map (optional) | — | med | ½d | ⊘ skipped — as a pure single-op refactor it's indirection with no functional gain (the plan keeps single-op; batching is speculative and unused by the frontend). "Leave a seam, not a framework." Revisit only if batched PATCH ops become a real need. |
| BE-10 | Split `compose()` (optional, defer-able) | `compose-{system,budget,memory}.ts` | med | 1d | ⊘ deferred — lowest-urgency item, touches the most load-bearing ST-parity prompt contract for cosmetic gain. Revisit with a golden-output assertion if `compose()` needs further change. |

**Landed commits** (branch `refactor/drizzle-query-builder-crud`):
`bd61d7fe0` BE-8a · `41af538bf` BE-8b · `4cf345bac` BE-8c · `2dd31f958` BE-8d · `7ccc94bdc` BE-8e.

**New files:** `src/lib/chat-memory.ts`, `src/lib/chat-inference.ts`, `src/lib/chat-summarisation.ts`, `src/lib/chat-billing.ts`, `src/lib/prepare-chat-turn.ts`. Also: `scripts/ts-resolve-hook.mjs` now resolves barrel directory imports.

**Signal metrics (actual):**

| Metric | Before | After BE-8 | Target | Note |
| --- | --- | --- | --- | --- |
| `api/chat/route.ts` LOC | 856 | **384** | < 300 | residual is the pump-hook closures (clean/finalize/persist/meter wiring) the plan keeps in-route; a hard <300 needs a `buildTurnHooks` factory — not done (would touch the delicate stream protocol). |
| Money/memory/summarisation/inference unit-testable in isolation | no | **yes** | yes | each is an importable module with a plain-data seam. |
| `route.ts ↔ routing-test` failover duplication | copy kept in lockstep | **deleted** | none | `billing-catalog-routing-tests.ts` imports the real `isFailoverWorthy`. |

**Verification:** full money gate green after every PR — tsc 0, eslint 0err/50warn, knip clean, and the in-process suites (billing pricing/fake/catalog/routing/wallet/reconcile, pump, inference, vectors, chat-store). The whole route was re-validated end-to-end on `test:e2e:full` (isolated fake-inference server: managed turn → ~$0.02 debit → ledger entry → 402 at zero balance) and `test:e2e:smoke` (persona/settings/chat/archive round-trips) — 13/13 each.

**Net:** BE-8 (the only non-optional item, the whole point of the wave) is complete and validated end-to-end. Route is a thin orchestrator at 384 LOC (-55%); money/memory/summarisation/inference are independently importable. The route didn't reach a hard <300 because the pump-hook closures stay in-route by design (extracting them would mean surgery on the FINAL_MARKER/ERROR_MARKER stream wiring for ~85 LOC of cosmetic gain). BE-9/BE-10 remain optional with real tradeoffs.
