// Host-health sweep — the DB half (fragility rule 15: the raw SQL is only verified
// by execution) plus the guardrails and the catalog merge, end to end:
//
//   npm run test:host-health          (needs DATABASE_URL / .env.local + DB up)
//
// Seeds usage_event rows in the exact shape the chat route writes (provider
// 'char', served_host, finish_reason, attempts, empty turns as completion 0),
// runs the real aggregation, the pure detector, then the sweep with an INJECTED
// roster (no network), and asserts: the bad host is quarantined, the pinned host
// is alerted-not-quarantined, the ≥2-eligible guardrail holds, and the catalog
// loader merges the quarantine into the backend's effective routing.ignore
// (CHAR_CATALOG_SOURCE=auto — the file path never sees quarantines).
//
// Teardown: wipeTestFootprint() for the user-keyed usage rows, plus this suite's
// own tagged DELETE for host_quarantine (no user key on that table).
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();
const RUN = randomUUID().slice(0, 8);
const USER = `hh-${RUN}`;
const MODEL = `test-hh-${RUN}`;
const BACKEND = `test-vendor/hh-${RUN}`;
const cfgPath = path.join(os.tmpdir(), `char-hh-test-${process.pid}.yaml`);
process.env.CHAR_MODELS_CONFIG = cfgPath;
process.env.CHAR_MODELS_RELOAD_TTL_MS = "0";
process.env.CHAR_CATALOG_SOURCE = "auto";
process.env.CHAR_SECRETS_KEY ??= "hh-tests-key";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const SEED_YAML = `
credentials:
  or-primary:
    provider: openrouter
    apiKey: sk-or-HH
defaultModelId: ${MODEL}
catalog:
  - id: ${MODEL}
    name: HH Test
    price: { inputPerMillion: 3, outputPerMillion: 9 }
    contextWindow: 100000
    backends:
      - { credential: or-primary, model: ${BACKEND}, priority: 1, providerPrefs: { order: [pinned] } }
`;

const HOSTS = ["pinned", "good", "fine", "bad", "worse"] as const;
const roster = () => ({
  ok: true as const,
  endpoints: HOSTS.map((tag) => ({
    tag,
    slug: tag,
    providerName: tag,
    quantization: null,
    contextLength: 200_000,
    maxCompletionTokens: 32_000,
    supportedParameters: ["temperature", "top_p", "max_tokens", "stop"],
    price: { prompt: 1, completion: 3 },
    listWorst: { prompt: 1, completion: 3 },
    discount: 0,
    timeVarying: false,
    uptime30m: 100,
    uptime1d: 100,
    latencyP50Ms: 500,
    latencyP90Ms: 900,
    throughputP50: 50,
  })),
});

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("SELECT 1");
  } catch {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m Postgres not reachable (start the dev DB to run these)");
    await pool.end().catch(() => {});
    return;
  }
  writeFileSync(cfgPath, SEED_YAML, "utf-8");
  const cat = await import("../src/lib/billing/char-catalog.ts");
  const hh = await import("../src/lib/inference/host-health-watch.ts");
  const q = await import("../src/lib/inference/host-quarantine.ts");
  const { wipeTestFootprint } = await import("./lib/test-cleanup.mjs");

  // Seed: a REAL catalog doc from the fixture so the merge can be observed —
  // after SNAPSHOTTING whatever doc the DB holds (a dev DB's real catalog), so
  // teardown puts it back instead of leaving the app on the YAML fallback.
  const snapshot = (await pool.query<{ data: unknown; updated_at: string }>("SELECT data, updated_at FROM char_catalog WHERE id = 'global'")).rows[0] ?? null;
  await pool.query("DELETE FROM char_catalog WHERE id = 'global'");
  await cat.reimportCatalogFromFile();

  /** One usage row exactly as the chat route writes it. */
  const seed = async (host: string, over: { completion?: number; finish?: string | null; attempts?: number; ttft?: number; duration?: number } = {}) => {
    await pool.query(
      `INSERT INTO usage_event (id, user_id, kind, provider, model, served_model, served_credential, served_host, finish_reason, attempts,
                                prompt_tokens, completion_tokens, total_tokens, token_source, ttft_ms, generation_duration_ms, cost_usd, price_known, metered, created_at)
       VALUES ($1, $2, 'chat', 'char', $3, $4, 'or-primary', $5, $6, $7, 800, $8, $9, 'provider', $10, $12, 0.001, true, $11, now() - interval '1 hour')`,
      [randomUUID(), USER, MODEL, BACKEND, host, over.finish ?? "stop", over.attempts ?? 1, over.completion ?? 200, 800 + (over.completion ?? 200), over.ttft ?? 700, (over.completion ?? 200) > 0, over.duration ?? 6_000]
    );
  };

  try {
    // 40 turns per host. good/fine: clean. bad: 40% empties (+ the retry that
    // fires on each). worse: every fifth turn REFUSED (content_filter). pinned
    // is ALSO bad (30% empties) — the guardrail must alert instead of
    // quarantining it. Outliers are judged against PEERS, so a fixture where
    // most hosts are bad would (correctly) flag only the worst — keep the
    // majority clean.
    for (let i = 0; i < 40; i++) {
      await seed("good");
      await seed("fine", { ttft: 650, duration: 5_500 });
      await seed("pinned", i % 10 < 3 ? { completion: 0, finish: "stop", attempts: 2 } : {});
      await seed("bad", i % 5 < 2 ? { completion: 0, finish: "stop", attempts: 2 } : {});
      await seed("worse", i % 5 === 0 ? { completion: 0, finish: "content_filter" } : {});
    }

    console.log("\nAggregation SQL");
    const rows = (await hh.loadHostHealthRows()).filter((r) => r.model === MODEL);
    check("the aggregation executes and groups per host", rows.length === HOSTS.length, JSON.stringify(rows.map((r) => r.host)));
    const bad = rows.find((r) => r.host === "bad");
    check("empty rate = completion_tokens = 0 share", bad?.emptyRate === 0.4, JSON.stringify(bad));
    check("retry rate = attempts > 1 share", bad?.retryRate === 0.4, JSON.stringify(bad));
    const worse = rows.find((r) => r.host === "worse");
    check("content_filter rate counted from finish_reason", worse?.contentFilterRate === 0.2, JSON.stringify(worse));
    check("p90 TTFT is read from ttft_ms", rows.find((r) => r.host === "fine")?.ttftP90Ms === 650, JSON.stringify(rows.map((r) => [r.host, r.ttftP90Ms])));
    check(
      "p90 duration is read from generation_duration_ms",
      rows.find((r) => r.host === "fine")?.durationP90Ms === 5_500,
      JSON.stringify(rows.map((r) => [r.host, r.durationP90Ms])),
    );

    console.log("\nSQL → findHostOutliers");
    const outliers = hh.findHostOutliers(rows);
    const names = outliers.map((o) => o.host).sort();
    check("bad, worse and the (bad) pinned host are outliers; good/fine are not", JSON.stringify(names) === JSON.stringify(["bad", "pinned", "worse"]), JSON.stringify(names));

    console.log("\nSweep with guardrails (injected roster)");
    const realErr = console.error;
    const errLines: string[] = [];
    console.error = (...a: unknown[]) => {
      errLines.push(a.map((x) => String(x)).join(" "));
    };
    let res;
    try {
      res = await hh.runHostHealthSweep({ endpoints: async () => roster(), config: await cat.reloadCharConfig() });
    } finally {
      console.error = realErr;
    }
    check("the sweep runs", res.ok, JSON.stringify(res));
    const quarantined = res.quarantined.filter((x) => x.model === MODEL).map((x) => x.host).sort();
    check("bad + worse are quarantined", JSON.stringify(quarantined) === JSON.stringify(["bad", "worse"]), JSON.stringify(res.quarantined));
    check(
      "the PINNED bad host is alerted, never quarantined",
      res.skipped.some((s) => s.host === "pinned" && s.reason === "pinned") && errLines.some((l) => l.includes("host-health-pinned-host-bad") && l.includes(MODEL)),
      JSON.stringify(res.skipped)
    );
    check("each quarantine alerted with the revert command", errLines.filter((l) => l.includes("host-health-quarantined") && l.includes("--release")).length === 2);

    console.log("\nQuarantines reach routing (catalog merge)");
    const cfg = await cat.reloadCharConfig();
    const backend = cfg?.catalog.find((m) => m.id === MODEL)?.backends[0];
    check("routing.ignore carries the quarantined slugs", JSON.stringify([...(backend?.routing?.ignore ?? [])].sort()) === JSON.stringify(["bad", "worse"]), JSON.stringify(backend?.routing));
    check("the declared prefs are untouched", JSON.stringify(backend?.providerPrefs) === JSON.stringify({ order: ["pinned"] }), JSON.stringify(backend?.providerPrefs));
    const active = (await q.listActiveQuarantines()).filter((r) => r.modelId === MODEL);
    check("two active rows, with the metrics in reason", active.length === 2 && active.every((r) => Array.isArray((r.reason as { reasons?: unknown[] }).reasons)), JSON.stringify(active.map((r) => r.reason)));

    console.log("\nIdempotence + the ≥2-eligible guardrail");
    let res2;
    console.error = () => {};
    try {
      res2 = await hh.runHostHealthSweep({ endpoints: async () => roster(), config: await cat.reloadCharConfig() });
    } finally {
      console.error = realErr;
    }
    check("a second sweep quarantines nothing new", res2.quarantined.filter((x) => x.model === MODEL).length === 0, JSON.stringify(res2.quarantined));
    check("…and reports the two as already active", res2.skipped.filter((s) => s.model === MODEL && s.reason === "already_active").length === 2, JSON.stringify(res2.skipped));
    // Shrink the roster to 3 hosts (pinned, good, bad): quarantining `bad` would
    // leave pinned+good = 2 — allowed; quarantining one more would not.
    const released = active.find((r) => r.hostSlug === "bad");
    if (released) await q.releaseQuarantine(released.id, null);
    const tiny = { ok: true as const, endpoints: roster().endpoints.filter((e) => ["pinned", "good", "bad"].includes(e.tag)) };
    let res3;
    console.error = (...a: unknown[]) => {
      errLines.push(a.map((x) => String(x)).join(" "));
    };
    try {
      res3 = await hh.runHostHealthSweep({ endpoints: async () => tiny, config: await cat.reloadCharConfig() });
    } finally {
      console.error = realErr;
    }
    check(
      "a host a person just released is left alone (cooldown)",
      res3.skipped.some((s) => s.host === "bad" && s.reason === "recently_released"),
      JSON.stringify(res3.skipped)
    );

    console.log("\nRelease + the routing follows");
    for (const r of (await q.listActiveQuarantines()).filter((x) => x.modelId === MODEL)) await q.releaseQuarantine(r.id, null);
    const after = (await cat.reloadCharConfig())?.catalog.find((m) => m.id === MODEL)?.backends[0];
    check("released quarantines leave routing.ignore", !after?.routing?.ignore?.length, JSON.stringify(after?.routing));
  } finally {
    await wipeTestFootprint(pool, { ids: [USER], keepUsers: true }).catch(() => {});
    await pool.query("DELETE FROM host_quarantine WHERE model_id LIKE 'test-hh-%'").catch(() => {});
    await pool.query("DELETE FROM char_catalog WHERE id = 'global'").catch(() => {});
    if (snapshot)
      await pool
        .query("INSERT INTO char_catalog (id, data, updated_at) VALUES ('global', $1::jsonb, $2)", [JSON.stringify(snapshot.data), snapshot.updated_at])
        .catch((e) => console.warn("could not restore the pre-test catalog doc:", e));
    await pool.end().catch(() => {});
    const { pgPool } = await import("../src/lib/auth/db.ts");
    await pgPool.end().catch(() => {});
  }
  console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("host-health test harness error:", e);
  process.exit(2);
});
