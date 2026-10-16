import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

// Guard for the 2026-10-16 bug: a stalled `pgPool.connect()` (Colima VM under
// memory pressure → 10 s connect timeout) in a background tick escaped as an
// unhandledRejection AND left the tick's `running` flag stuck true, so the loop
// never ticked again until restart. Every advisory-locked loop must instead
// LOG the failure and keep ticking. See
// docs/roadmap/engineering/background-tick-connect-timeout-2026-10-16.md.

const connect = vi.fn<() => Promise<unknown>>();
vi.mock("./lib/auth/db", () => ({ pgPool: { connect } }));
// The NOWPayments tick no-ops unless the rail is configured — force it on so
// the tick reaches the pool like the others.
vi.mock("./lib/billing/nowpayments", () => ({
  isNowpaymentsConfigured: () => true,
  runNowpaymentsReconcileSweep: async () => undefined,
}));

const STALL = new Error("Connection terminated due to connection timeout");

/** A checked-out client whose try-lock LOSES, so no sweep body (and none of its
 * heavy imports) ever runs — the loop plumbing is all that's under test. */
type Query = (sql: string, params?: unknown[]) => Promise<{ rows: { got: boolean }[] }>;
function lockLostClient() {
  return {
    query: vi.fn<Query>(async () => ({ rows: [{ got: false }] })),
    release: vi.fn(),
  };
}

type Loops = typeof import("./instrumentation-node");
type LoopStarter = { [K in keyof Loops]: Loops[K] extends () => void ? K : never }[keyof Loops];

// Every loop that checks out a pool client, with the env knob that sets its
// cadence (1 s here) and the log tag its catch prints.
const LOCKED_LOOPS: Array<{ start: LoopStarter; env: string; tag: string }> = [
  { start: "startReconcileLoop", env: "CHAR_RECONCILE_INTERVAL_MS", tag: "[reconcile-loop]" },
  { start: "startBalanceIntegrityLoop", env: "CHAR_INTEGRITY_INTERVAL_MS", tag: "[integrity-loop]" },
  { start: "startHostHealthLoop", env: "CHAR_HOST_HEALTH_INTERVAL_MS", tag: "[host-health]" },
  { start: "startRealizedMarginLoop", env: "CHAR_REALIZED_MARGIN_INTERVAL_MS", tag: "[realized-margin]" },
  { start: "startProviderSnapshotLoop", env: "CHAR_SNAPSHOT_INTERVAL_MS", tag: "[provider-snapshots]" },
  { start: "startPaymentWatchLoop", env: "CHAR_PAYMENT_WATCH_INTERVAL_MS", tag: "[payment-watch]" },
  { start: "startNowpaymentsReconcileLoop", env: "CHAR_NOWPAYMENTS_RECONCILE_INTERVAL_MS", tag: "[nowpayments-reconcile]" },
  { start: "startRetentionPruneLoop", env: "CHAR_RETENTION_INTERVAL_MS", tag: "[retention]" },
  { start: "startObservabilityHeartbeatLoop", env: "CHAR_OBS_HEARTBEAT_INTERVAL_MS", tag: "[observability-heartbeat]" },
];
// Longest warm-up delay among the loops (host-health / obs-heartbeat: 10 min);
// advancing past it fires every loop's first tick and then ~600 interval ticks.
const PAST_EVERY_WARMUP_MS = 600_000 + 5_000;

describe("background loops survive a failed pool checkout", () => {
  let errors: MockInstance<typeof console.error>;
  let logs: MockInstance<typeof console.log>;
  beforeEach(() => {
    vi.useFakeTimers();
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
    logs = vi.spyOn(console, "log").mockImplementation(() => {});
    connect.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    errors.mockRestore();
    logs.mockRestore();
    for (const { env } of LOCKED_LOOPS) delete process.env[env];
  });

  for (const { start, env, tag } of LOCKED_LOOPS) {
    it(`${start}: a connect timeout is logged with "${tag}" and the loop ticks again`, async () => {
      // First checkout stalls out; every later one succeeds (pool recovered).
      connect.mockRejectedValueOnce(STALL).mockImplementation(async () => lockLostClient());
      process.env[env] = "1000";
      const loops = await import("./instrumentation-node");
      loops[start]();

      await vi.advanceTimersByTimeAsync(PAST_EVERY_WARMUP_MS);

      // Before the fix: ONE call — the rejection escaped `tick()` unhandled and
      // `running` stayed true, so every later tick returned at the guard.
      expect(connect.mock.calls.length).toBeGreaterThanOrEqual(2);
      const logged = errors.mock.calls.some(
        (args) => typeof args[0] === "string" && args[0].startsWith(tag) && args[1] === STALL
      );
      expect(logged, `${tag} must log the connect failure instead of rethrowing it`).toBe(true);
    });
  }

  it("withFleetLock releases the client and returns LOCK_HELD when another instance holds the key", async () => {
    const client = lockLostClient();
    connect.mockResolvedValue(client);
    const { withFleetLock, LOCK_HELD } = await import("./instrumentation-node");
    const body = vi.fn(async () => "ran");
    await expect(withFleetLock(1, body)).resolves.toBe(LOCK_HELD);
    expect(body).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("withFleetLock runs the body under the lock, then unlocks and releases even when it throws", async () => {
    const client = {
      query: vi.fn<Query>(async () => ({ rows: [{ got: true }] })),
      release: vi.fn(),
    };
    connect.mockResolvedValue(client);
    const { withFleetLock } = await import("./instrumentation-node");
    await expect(withFleetLock(7, async () => "ran")).resolves.toBe("ran");
    await expect(
      withFleetLock(7, async () => {
        throw new Error("body failed");
      })
    ).rejects.toThrow("body failed");
    const sql = client.query.mock.calls.map((c) => String(c[0]));
    expect(sql.filter((s) => s.includes("pg_try_advisory_lock"))).toHaveLength(2);
    expect(sql.filter((s) => s.includes("pg_advisory_unlock"))).toHaveLength(2);
    expect(client.release).toHaveBeenCalledTimes(2);
  });
});
