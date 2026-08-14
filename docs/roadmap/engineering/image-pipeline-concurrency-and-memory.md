# Image pipeline: concurrency & memory — open work

**Status: §3.1–§3.3 SHIPPED 2026-08-10; §3.4 remains future work.** Raised
2026-07-27 while verifying community slice 2c against the real provider.
Shipped ahead of an expected traffic surge:

- **§3.1** — `src/lib/images/concurrency.ts`: global per-process semaphore
  around `generateImage` (`CHAR_IMAGE_MAX_CONCURRENT`, default 16 — sized
  against the live prod host: 8 GB RAM total, ~300 MiB app baseline, so cap 16
  worst-cases ~290 MiB; headroom to ~32 via env, `=0` disables). Over the cap
  → typed `busy` → **503 + Retry-After (15 s)**, taken AFTER the per-user rate
  check and BEFORE the wallet reserve. Both client engines
  (`use-image-generation`, `use-studio-thread`) and the studio queue runner
  treat busy like the rate brake: wait, keep the tile, go again — never a
  charge, never a failure state.
- **§3.2** — `getBlobStream` (R2 `transformToWebStream` / dev-disk
  `createReadStream`) and `/img/[hash]` now STREAMS with `Content-Length`;
  the 404 family and headers are unchanged (`test:images` 166 + 
  `test:community-images` 84 stayed green byte-for-byte).
- **§3.3** — `maxDuration = 120` on both generating routes.
- **§5's missing test** — `npm run test:image-concurrency`
  (`scripts/image-concurrency-tests.ts`): the fake provider gained
  `CHAR_FAKE_IMAGE_BYTES` / `CHAR_FAKE_IMAGE_DELAY_MS` knobs; 8 parallel
  generations at 1.9 MB/3 s against cap 4 → exactly 4 succeed, 4 get busy
  503s, only 4 are charged, slots release. Standalone (the slow knobs would
  drag a shared CI server); run it when touching the pipeline.

**One-line summary:** there are no memory *leaks* in the image pipeline, but
there is no bound on concurrent generations either, and each in-flight
generation holds ~7–9 MiB for up to 90 s. Concurrency is currently limited only
by per-user rate limits, which do not compose into a global limit.

---

## 1. What is already safe — don't re-litigate this

The leak analysis came out clean, and the reasons are structural rather than
lucky. Recorded here so nobody spends a day re-deriving it:

- **Image bytes are function-local.** `generateImage` holds `bytes` in a local;
  it is collectable the moment the handler returns. No cache, no map, no
  module-level retention anywhere on the path.
- **The rate limiter is DB-backed** (`chat_rate_hit`), not an in-memory bucket
  map, so it cannot grow with distinct users.
- **Module-level state is bounded singletons only**: the image/char catalog
  docs and one S3 client instance.
- **The client cancels on unmount** — the studio's `AbortController` is torn
  down by an effect destructor, enforced by `npm run test:client-cleanup`.

Known nit, deliberately not fixed: `AbortSignal.timeout()` does not cancel its
timer when the fetch settles early, so up to 90 s of pending timer objects can
accumulate under load. They are tiny and self-clearing — noise, not a leak.

---

## 2. The problem: unbounded concurrency × a large per-request footprint

### 2.1 Per-generation memory

Measured against a real generated portrait (1,945,650 bytes — the `realistic`
roster's 832×1216 output):

| step | held | source |
| --- | --- | --- |
| provider download | ~1.86 MiB | `new Uint8Array(await dl.arrayBuffer())` in `providers/novita.ts` |
| screen call — base64 | +~2.47 MiB | the image part is base64-encoded into the request body (how every OpenAI-compatible provider accepts images) |
| screen call — JSON body | +~2.47 MiB | the serialized request string |
| **peak** | **~7–9 MiB** | held for the life of the request |

⚠ **Provenance:** the 1.86 MiB is *measured*. The base64/JSON figures are
*arithmetic* over that measurement plus the known provider encoding — they are
not observed heap. A real load test could move the total by roughly ±2×. The
leak analysis in §1 is high-confidence; these numbers are not.

### 2.2 The duration multiplier

In-flight count = arrival rate × request duration, and the duration is long:
**p50 15.4 s, p95 20.3 s, hard budget 90 s** (measured, 40 real generations).
A generation is synchronous inside the request by design — `generate.ts` carries
the original `ponytail:` note saying a job table is the upgrade path.

| concurrent generations | approx. resident |
| --- | --- |
| 50 | ~0.4 GB |
| 100 | ~0.8 GB |
| 300 | ~2.4 GB — OOM territory for a typical container |

### 2.3 Why the existing rate limit does not save you

`checkRateLimit({ bucket: "image_generate", subject: userId, perMin: 5 })` is
**per user**. 200 distinct users generating once each is 200 concurrent
requests, every one of them inside its limit. There is no global semaphore
anywhere in `src/lib` (verified: no `p-limit`, `Semaphore`, or `maxConcurrent`),
no `maxDuration` on `POST /api/images/generate`, and Node accepts every
connection offered. **Concurrency is unbounded.**

### 2.4 The second, probably larger source: `/img/[hash]`

`getBlob` is buffered, not streamed (its own `ponytail:` note says so), so every
**cold** image view holds ~1.9 MiB. Views vastly outnumber generations, and
private images are served `Cache-Control: private` — no CDN, no shared cache —
so today every cold view is an origin read. Slice 5's public images get
`public, max-age=86400` and the edge absorbs them; private ones never will.

---

## 3. The work, cheapest first

### 3.1 Global concurrency cap on `generateImage` — **do this first**

A process-level semaphore around the generate flow. Over the cap, return a new
typed error (`busy`) → **503 + `Retry-After`**, which the studio already knows
how to render as a failure state (inputs kept, "you were not charged").

- **Effort:** ~20 lines, or `p-limit`. One new `GenerateImageErrorCode`, one
  `STATUS` entry, one studio branch.
- **Buys:** turns an OOM into a clean, honest 503. This is the single best
  safety-to-diff ratio in this document.
- **Note:** per-process, so N replicas give N×cap. Still bounded, which is the
  whole point. Size the cap from container memory: `cap ≈ (budget_MB / 9)`.
- **Placement:** inside `generateImage`, *before* the wallet reserve — a
  rejected request must not take a hold. Put it after the rate-limit gate so the
  cheaper per-user check still runs first.

### 3.2 Stream `/img/[hash]` instead of buffering

Switch `getBlob` to `transformToWebStream()` and pass the stream through the
route. This is the upgrade path the existing `ponytail:` note already names.

- **Effort:** small, but touches the serving contract — keep the 404 family
  (§ the feature doc) byte-identical.
- **Buys:** serving memory goes from `O(concurrent views × 1.9 MiB)` to roughly
  constant. Probably the bigger real-world win once there is traffic.

### 3.3 Set `maxDuration` on the generate route

Belt-and-braces so nothing can hold its footprint past the intended budget even
if the provider misbehaves in a way `AbortSignal.timeout` misses.

### 3.4 Job table + client polling — the real fix, later

Move generation out of the request: a job row, a worker, client polling. This is
what `generate.ts`'s `ponytail:` note anticipates. It removes the duration
multiplier entirely and makes the memory profile a function of worker count
rather than of traffic.

- **Do NOT do this yet.** It is a large change, and at p95 20 s the synchronous
  poll is comfortably inside proxy timeouts. §3.1 buys the safety far cheaper.

---

## 4. When this stops being theoretical

Act when any of these becomes true:

- Sustained concurrent generations approach `container_memory_MB / 9`.
- p95 generation latency climbs toward the 90 s budget (raises the multiplier).
- `generation_failed` volume spikes — under memory pressure, failures cost the
  platform full provider spend at zero revenue and produce **no** user-visible
  signal (see the feature doc's real-provider notes).
- Image dimensions or the roster's step count increase — both scale the
  footprint linearly.

## 5. How to actually verify this

None of §2 has been load-tested; it is arithmetic over measured sizes. The
missing artifact is a concurrency test — N simultaneous `POST
/api/images/generate` against the `CHAR_FAKE_IMAGE` seam with a
realistically-sized fake payload (the current fake returns a **1×1 PNG**, which
is exactly why this never showed up in `test:images`), watching RSS. That fake
would need a size knob to be useful here. See
[testing-strategy.md](testing-strategy.md).
