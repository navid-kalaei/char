# Background-tick connect timeout + silent loop death (2026-10-16)

**Symptom:** dev server logs `Connection terminated due to connection timeout`
from `pgPool.connect()` in two background ticks, one of them as an
`⨯ unhandledRejection`, followed by the process exiting (Node crash report
`node-2026-10-16-000602.ips`, `SIGABRT` after `abort()`).

```
[nowpayments-reconcile] tick failed (will retry next tick): Error: Connection terminated due to connection timeout
    at async tick (src/instrumentation-node.ts:694:22)
⨯ unhandledRejection: Error: Connection terminated due to connection timeout
    at async tick (src/instrumentation-node.ts:57:20)
  [cause]: Error: Connection terminated unexpectedly
```

**Verdict:** two causes. The timeout itself is the Colima VM stalling under
host memory pressure (same as root cause 1 in
[db-out-of-memory-root-causes-2026-10-15.md](db-out-of-memory-root-causes-2026-10-15.md)).
The `unhandledRejection` is a code bug: five loops in `instrumentation-node.ts`
call `pgPool.connect()` outside their `try`, so a single failed connect both
escapes unhandled and leaves `running = true` forever, killing that loop
silently until restart.

---

## Evidence

| Check | Result |
|---|---|
| `docker ps` / `docker stats` | `char-postgres` up 6 h, healthy, 229 MB RSS |
| `docker logs --since 3h char-postgres` | no crash-restart, no `terminating`, no `recovery mode`; only routine `untracked child process … exit code 0` lines (exit 0 does not trigger PG 18's `HandleChildCrash`) |
| `sysctl vm.swapusage` | 4.0 GB of 5.1 GB swap used |
| `docker stats`, Langfuse stack | ≈ 3.5 GB of the 7.7 GB VM (clickhouse 1.5 GB, web 1 GB, minio 0.5 GB, worker 0.5 GB) |
| `~/Library/Logs/DiagnosticReports/node-2026-10-16-000602.ips` | `EXC_CRASH SIGABRT`, `abort() called` — the process-exit chain from the 10-15 write-up |
| `pgrep -f 'next dev'` | nothing running — the server did exit |

Postgres never refused or dropped the connection on its side. The pool's
`connectionTimeoutMillis: 10_000` fired because the TCP path through the
Colima port-forward on `127.0.0.1:55432` stalled while the host was swapping.

---

## Root cause 1 — host memory pressure stalls the VM (environmental)

Unchanged from the 2026-10-15 investigation: 16 GB Mac, 8 GB VM with the
Langfuse stack resident, `next dev` sized to an 8 GB heap, swap nearly full.
Under pressure the VM stalls, in-flight connects time out, idle sockets die.

**Fix:** `npm run langfuse:down` unless running `test:langfuse`; consider a
smaller Colima VM or `NODE_OPTIONS=--max-old-space-size=4096` for `next dev`.

**Note on the uncommitted `pool.on("error")` in `src/lib/auth/db.ts`:** it is
attached inside `createPool()`, and the pool is reused from `globalThis` across
hot reloads. A dev server that was already running when the edit was made keeps
the OLD pool with NO listener. The handler takes effect only after a dev-server
restart. Commit it and restart.

---

## Root cause 2 — `connect()` outside `try` kills the loop silently (code bug)

Compare the two ticks in the log:

```ts
// startNowpaymentsReconcileLoop — correct: logged "will retry next tick"
running = true;
try {
  const { pgPool } = await import("./lib/auth/db");
  const client = await pgPool.connect();          // line 694, inside try
  …
} catch (err) { console.error("… (will retry next tick):", err); }
finally { running = false; }

// startReconcileLoop — bug: unhandledRejection, loop dead
running = true;
const { pgPool } = await import("./lib/auth/db");
const client = await pgPool.connect();            // line 57, BEFORE try
try { … } catch { … } finally { client.release(); running = false; }
```

When `connect()` rejects in the second shape:

1. No `catch` is in scope → the rejection propagates out of `tick()`, which
   `setInterval(() => void tick(), …)` discards → `unhandledRejection`.
2. `running` was set `true` two lines earlier and the `finally` that resets it
   is never reached → every later tick returns at `if (running) return;`.
   The loop is dead for the life of the process, with no further log line.

Five loops have this shape (`running = true` then a bare `connect()`):

| Loop | `connect()` line | What silently stops |
|---|---|---|
| `startReconcileLoop` | 57 | reserve settle sweep, promo grant sweep, image-failure spike alert |
| `startHostHealthLoop` | 440 | provider host health |
| `startRealizedMarginLoop` | 499 | realized-margin computation |
| `startProviderSnapshotLoop` | 571 | provider snapshots |
| `startPaymentWatchLoop` | 630 | payment watch |

Correct already: `startNowpaymentsReconcileLoop` (694) and
`startObservabilityHeartbeatLoop` (876, connect inside `try`). Lines 146 and
744 are one-shot helpers, not `running`-guarded ticks.

In production the same bug means one transient DB blip at the wrong moment
stops money reconciliation until the next deploy, with nothing in the logs
after the first error.

**Fix (shipped 2026-10-16):** the hand-rolled block — checkout, try-lock, body,
unlock, release — now has ONE copy, `withFleetLock(key, fn)` in
`src/instrumentation-node.ts`. It returns `LOCK_HELD` when another instance
holds the key and THROWS on a failed checkout, so every tick's `try { … } catch
{ log } finally { running = false }` encloses the connect by construction. All
nine advisory-locked sweeps (the seven inline ticks plus `runBalanceIntegrityScan`
and `runRetentionPrune`, whose `{ error: true }` contract now also covers a
connect failure) route through it.

**Guard:** `src/instrumentation-node.test.ts` starts each of the nine loops
against a pool whose first checkout rejects, then asserts the failure is logged
under the loop's tag and the pool is checked out again on a later tick. Against
the pre-fix source it fails exactly as predicted: the five stuck loops with
"expected 1 to be ≥ 2", integrity + retention on the missing log line,
NOWPayments + observability heartbeat passing. `test:billing:invariants`
Sweep E covers the helper against real Postgres (lock acquired, concurrent scan
skips, re-acquire after release).

---

## Root cause 3 — a CHECKED-OUT client's dead socket is an uncaught exception (code bug, found 10:49)

The dev server died again at 10:49 PDT (`node-2026-10-16-104930.ips`, the same
`process.exit → abort` chain) with the pool-level `pool.on("error")` already
committed and live. The tick errors preceded it by ~40 s; Postgres logged only
`unexpected EOF on client connection with an open transaction` — the app
leaving, not the DB failing. No crash-restart, no advisory lock held.

Mechanism, reproduced against the dev DB (`pg_terminate_backend` on a held
client): pg-pool's idle listener covers a client only while it sits in the
pool — `_acquireClient` removes it and attaches nothing. pg's `Client` emits
`'error'` on every socket death (`_handleErrorEvent`, even with an active
query, which is rejected first). A client held across a sweep (`withFleetLock`
holds one for the whole `fn`; `db.transaction` holds one per tx) therefore has
`listenerCount('error') === 0`, the emit is an `uncaughtException`, and
Sentry's fatal handler exits the process. **The lock is involved only in that
it is the longest-held client.**

**Fix:** `pool.on("connect", client => client.on("error", log))` in
`createPool()` — `'connect'` fires once per new physical client, so the
listener lives for the client's life. Guard: `db.test.ts` (emits `'connect'`
with a bare `EventEmitter`, asserts one listener and no throw).

## Same-class sweep (latched one-shot failures)

Checked every busy flag, memoised in-flight promise, pool checkout and slot
release in `src/`. One sibling found and fixed: `src/lib/memory/embedder.ts`
cached a REJECTED `pipePromise` forever, so one failed import/download of the
embedding model (network blip, OOM under the same host pressure) made every
later `embed()` reject until restart. Now un-cached on failure, like
`runMigrations`' `ran = null`. Guard: `src/lib/memory/embedder.test.ts`
(fails on the old code with "promise rejected … instead of resolving").

Clean: the five non-locking queue loops (all awaits inside try/finally), the
boot migrator (resets its memo on failure), both catalog loaders (`inflight`
cleared in `finally`), every slot-pool release (image generate, playground,
chat route wrapper, the pump's `finally`), and the single app `pg.Pool`.
Left alone: `celebrate.ts`'s `firePromise ??= import("canvas-confetti")`
latches a failed chunk load for the page session (client-only, cosmetic).

---

## Checklist

- [x] Commit `pool.on("error")` in `src/lib/auth/db.ts` (+ `db.test.ts`), restart dev server
- [ ] Commit `pool.on("connect")` client listener (root cause 3), restart dev server
- [x] Move `connect()` inside `try` in the five loops above (→ `withFleetLock`)
- [x] Guard test: a tick whose `connect()` rejects must log and leave `running === false`
- [ ] `npm run langfuse:down` when not testing Langfuse
