// A second OS process ("replica") that runs ONE Privacy Pass sweep at a shared
// instant, for the two-process renewal race in privacy-pass-tests.mjs. Forked
// with the parent's execArgv (the TS loader). Protocol (as concurrency-worker.ts):
// → {ready}; ← {go, startAt}; → {sweep|error}.
const cfg = JSON.parse(process.argv[2] ?? "{}");
const { runPrivacyPassSweep } = await import("../../src/lib/privacy/pass.ts");
process.send?.({ ready: true });
process.on("message", async (m) => {
  if (!m?.go) return;
  while (Date.now() < m.startAt) {
    /* spin to the shared instant */
  }
  try {
    const r = await runPrivacyPassSweep({ now: cfg.now ?? Date.now() });
    process.send?.({ ok: true, result: JSON.parse(JSON.stringify(r ?? null)) });
  } catch (e) {
    process.send?.({ ok: false, error: String(e?.stack ?? e) });
  }
  process.exit(0);
});
