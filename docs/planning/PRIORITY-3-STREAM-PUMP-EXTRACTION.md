# Priority 3 — Extract the chat stream pump out of `chat/route.ts`

**Source:** `docs/planning/CODE-QUALITY-ASSESSMENT.md` §Priority 3
**Effort:** ~2–3 days · **Risk:** medium (hot path — land Priority 1 CI first)
**Type:** behavior-preserving refactor + protocol dedup + isolated tests. **No behavior change.**

---

## Problem

`src/app/api/chat/route.ts` is 1026 lines. The bottom third (lines **753–1011**) is a single
inline `new ReadableStream({ async start(controller) {...} })` that, in one closure:

- parses the upstream OpenAI SSE byte stream (buffer / `\n\n` split / `data:` lines / `[DONE]` / `JSON.parse`),
- pulls deltas + usage via `extractDeltaText` / `extractUsage`,
- forwards bytes to the client through `emit()` with `clientGone` disconnect tracking,
- **drains-to-persist** (keeps reading upstream after the client leaves so the full reply is saved),
- captures timing (`streamStart` / `firstTokenAt` / `streamEnd`),
- routes mid-stream provider errors to the `ERROR_MARKER` channel,
- and in one `finally`: cleans the reply, persists it (append / swipe / continue), emits `FINAL_MARKER`,
  closes the controller, then fires `recordUsage` + `settleTurn`/`releaseReserve` fire-and-forget.

Two further smells:

1. **The SSE marker protocol is defined twice.** `FINAL_MARKER` / `ERROR_MARKER` / `ERROR_SEP` live at
   `route.ts:82–90` **and** are re-declared at `chat-panel.tsx:89–94`. The client (`streamReply`,
   `chat-panel.tsx:249–378`) hand-reimplements the decode. A drift in either copy silently corrupts
   the stream contract.
2. This is the **least-isolated, highest-stakes** code in the app (it settles billing) and has **no
   isolated test** — it's only exercised incidentally through `e2e-realchat` / `e2e-full`.

---

## Design — mechanism vs. policy

The pump tangles a **mechanism** (parse SSE, forward bytes, drain, emit markers, close in the right
order) with **policy** (how to clean, where to persist, how to bill). Split them so the mechanism
becomes pure and testable, and policy stays in the route as small, individually reviewable closures.

### New module layout — `src/lib/inference/` (directory + barrel)

Promote today's single file into a directory so `@/lib/inference` still resolves via a barrel
(`streamNativeGenerate`, `nativeListModels`, `nonStreamNativeGenerate`, `partsToSseResponse`,
`partsToJsonResponse`, `GenPart` keep their import paths — only 3 `src/` importers + 1 test).

```
src/lib/inference/
  index.ts          # barrel: re-exports provider.ts + pump.ts public API
  provider.ts       # ← today's inference.ts verbatim (generateParts, *Sse/*Json, nativeListModels)
  protocol.ts       # FINAL_MARKER / ERROR_MARKER / ERROR_SEP + encode/decode helpers — CLIENT-SAFE
  sse.ts            # SseDelta + extractDeltaText + extractUsage + parseSseStream(reader)
  pump.ts           # pumpTurn(...) → ReadableStream<Uint8Array>
```

**Hard constraint:** `protocol.ts` must have **zero server imports** (no AI SDK, no `pg`, no
`fs`) — it is imported by the client component `chat-panel.tsx`. Keep it to string constants + two
pure functions (`encodeError(code,msg)`, `decodeFinalAndError(acc)`), so the Next.js client bundle
can pull it without dragging in the provider/runtime graph. This is the single source of truth that
kills smell #1.

### `sse.ts` — pure SSE → event parser

Move `SseDelta`, `extractUsage`, `extractDeltaText` (`route.ts:143–187`) here unchanged, and add:

```ts
type StreamEvent =
  | { type: "text"; text: string }
  | { type: "usage"; promptTokens: number; completionTokens: number; costUsd: number | null }
  | { type: "error"; rawMessage: string }   // raw provider text — caller classifies
  | { type: "done" };

async function* parseSseStream(reader): AsyncGenerator<StreamEvent>
```

This is exactly the inner `while` loop from `route.ts:791–837`, lifted out: buffer management,
`\n\n` framing, `data:`-line join, `[DONE]` → `done`, `JSON.parse` → delta/usage/error,
non-JSON heartbeats skipped. Note it mirrors `provider.ts`'s `GenPart` but stays distinct: the route
consumes a `Response` body (real provider SSE, fake-inference SSE, or our own synthesized SSE), so
the SSE parse is the real seam — not `GenPart`.

### `pump.ts` — the mechanism, with three injected policy seams

```ts
interface PumpHooks {
  /** Clean the raw assembled text into the canonical reply. Returns "" if empty. */
  cleanReply(assembled: string): string;
  /** Persist the cleaned reply (append / swipe / continue). Returns ids or null. */
  persistReply(cleaned: string): Promise<{ messageId: string | null; swipeId: number | null }>;
  /** Fire-and-forget meter+settle. Called AFTER the controller closes; never awaited. */
  meterTurn(result: {
    assembled: string;
    cleaned: string;
    finalText: string;
    providerUsage: { promptTokens: number; completionTokens: number; costUsd: number | null } | null;
    messageId: string | null;
    swipeId: number | null;
    ttftMs: number | null;
    durationMs: number;
  }): void;
  /** Map raw mid-stream provider error text → user-safe {code,message}. */
  classifyError(rawMessage: string): { code: string; message: string };
  /** Glue continuation text onto the base, for continue mode. Identity for normal turns. */
  finalize(cleaned: string): string;   // wraps joinContinuation / continueBase
}

function pumpTurn(upstream: Response, hooks: PumpHooks): ReadableStream<Uint8Array>
```

`pumpTurn` owns the `ReadableStream`, the `TextEncoder`/`TextDecoder`, `emit()` + `clientGone`, the
drain loop over `parseSseStream`, timing, the `FINAL_MARKER`/`ERROR_MARKER` emission, and the
**persist-before-close** ordering. The route keeps all domain knowledge inside the four closures it
passes in — `cleanReply` closes over `character`/`settings`/`stop`; `persistReply` closes over
swipe/continue indices + `appendMessage`/`addSwipe`/`editMessage`; `meterTurn` closes over
`charModel`/`reserveId`/`servedBackend`/`recordUsage`/`settleTurn`/`releaseReserve`/the pricing
quotes; `finalize` closes over `continueBase`/`joinContinuation`.

Result: `route.ts` drops from 1026 → ~750 lines, the `start()` closure becomes a ~30-line call site
that builds the four hooks and returns `pumpTurn(upstream, hooks)`.

### Client side

`chat-panel.tsx` deletes its three marker re-declarations (`89–94`) and imports them from
`@/lib/inference/protocol`, and uses `decodeFinalAndError(acc)` where it currently hand-slices
(`313–345`). No behavior change — same constants, same algorithm, one definition.

---

## Invariants that MUST survive the move (the landmines)

These are load-bearing and currently enforced only by inline comments. The isolated tests below
exist to pin each one:

1. **Persist BEFORE `controller.close()`.** A disconnected client makes `close()` throw; doing it
   first would skip the append and silently drop the reply (the original "messages not stored" bug,
   `route.ts:861–864`).
2. **Drain-to-persist.** After `clientGone`, `emit()` no-ops but the read loop keeps going so the
   full reply is still assembled + saved. No `AbortSignal` is wired to upstream — preserve that.
3. **`FINAL_MARKER` only when `cleaned` is truthy** (`909`). Empty reply ⇒ no marker, and
   `releaseReserve` instead of settle (`1004–1008`).
4. **Token estimate counts `assembled`, not `cleaned`** (`940–942`) — cleaned strips text the
   provider still billed; continue base isn't in `assembled`.
5. **Continue mode** persists `joinContinuation(base, cleaned)` and `FINAL_MARKER` carries the joined
   whole (`867–870`, `909`).
6. **Mid-stream error** emits `ERROR_MARKER + code + ERROR_SEP + message` then still falls through to
   the `finally` so any partial reply is persisted (`811–822`, `846`/`838–845`).
7. **Meter/settle is fire-and-forget AFTER close**, never awaited (`922–926`); runs on the
   `clientGone` path too.
8. **Usage chunk arrives last with empty `choices`** — `providerUsage` takes the latest, never
   collides with a content delta (`824–826`).

The refactor changes *where* this code lives, not *what* it does. The known fire-and-forget settle
risk (assessment §Known-risk 1 / Priority 4) is **left in place** — extraction makes `meterTurn` a
single named seam that P4's reconciliation sweep can later target, but P3 adds no retry.

---

## Isolated tests — `scripts/stream-pump-tests.ts` (`npm run test:pump`)

Follow the existing `scripts/inference-tests.ts` pattern: pure unit, no network, no DB, `check()`
helper, mock inputs. Feed `pumpTurn` a fake `upstream` Response built from a canned SSE string and
spy hooks, then read the output stream and assert emitted bytes + hook calls.

- [ ] **`sse.ts`**: `parseSseStream` over multi-chunk / split-across-`\n\n` input → correct deltas;
      `[DONE]` → `done`; usage chunk parsed; `{error}` chunk → `error` event; heartbeats skipped.
      `extractUsage` rejects non-finite / missing fields (port the `route.ts:167–187` logic checks).
- [ ] **`protocol.ts`**: `decodeFinalAndError` round-trips encode; partial-marker (leading NUL) is
      hidden until complete; `ERROR_MARKER` before/after `FINAL_MARKER` both parse.
- [ ] **Pump happy path**: deltas forwarded verbatim → then `FINAL_MARKER + finalText`;
      `persistReply` called once with cleaned text; `meterTurn` called once with `assembled`/usage.
- [ ] **Client-disconnect**: make `emit` throw after N bytes (closed controller) → loop still drains,
      `persistReply` + `meterTurn` still called with the FULL reply (invariant 1+2).
- [ ] **Empty reply**: no `FINAL_MARKER`, no `persistReply`, `meterTurn`/release path for no output
      (invariant 3).
- [ ] **Mid-stream error**: `ERROR_MARKER` emitted, partial still persisted (invariant 6).
- [ ] **Continue mode**: `finalize` glues base; persisted + `FINAL_MARKER` carry the joined whole
      (invariant 5).
- [ ] **provider usage vs estimate**: usage chunk present → `meterTurn` gets `providerUsage`; absent →
      null so route estimates from `assembled` (invariant 4+8).

---

## Step order

1. **Land Priority 1 (CI + aggregate runner) first** — this is the net. Do not start P3 without it.
2. Create `protocol.ts`; point both `route.ts` and `chat-panel.tsx` at it; delete the duplicate
   constants. Verify chat still streams. *(smallest, safest, independently shippable commit)*
3. Create `sse.ts`; move `SseDelta`/`extractDeltaText`/`extractUsage` + the parse loop; route calls
   `parseSseStream`. Add the `sse.ts` unit tests.
4. Create `pump.ts` with `pumpTurn` + `PumpHooks`; rewrite the route's `start()` as four closures +
   one `pumpTurn` call. Add the pump tests.
5. Convert `inference.ts` → `inference/provider.ts` + `inference/index.ts` barrel; update the 3
   importers and `inference-tests.ts`'s explicit `../src/lib/inference.ts` path.
6. Wire `test:pump` into `npm test` / `test:all` (from P1).

Ship steps 2–5 as **separate commits** so each is independently revertable on the hot path.

---

## Verification (respect the dev-server / build memories)

- `tsc --noEmit` (P1's `typecheck`) — **not** `next build` against the live `next dev` (shared
  `.next` clobbers it; use a separate `distDir` if a build is needed).
- `npm run test:pump` + `npm run test:inference` (pure, fast, no DB).
- `npm run test:billing` + `npm run test:billing:fake` — proves reserve/settle/ledger still balance
  through the extracted `meterTurn` using the `CHAR_FAKE_INFERENCE` seam (bills for real, zero spend).
- `npm run test:e2e:realchat` / `test:e2e:full` before vs. after — end-to-end stream + persist parity.
- Reuse the running dev server or a separate port; never `pkill` it.

## Out of scope (explicitly)

- Settle reconciliation / retry sweep → **Priority 4**.
- Any change to the failover loop, reserve gate, summarisation, or vector recall (lines above 753).
- The redirect-following SSRF gap and stale DDL (assessment §Known-risks 2–3).
