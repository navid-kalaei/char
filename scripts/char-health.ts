// Char managed-catalog health check — dev/debug CLI + 5-minute poller.
//
//   npm run health:char            # probe once, print a table, write data/char-health.json
//   npm run health:char -- --watch # same, then re-probe every 5 minutes (Ctrl-C to stop)
//   npm run health:char -- --json  # machine-readable: print the JSON report only
//
// It probes each branded model's backends down the REAL managed path (a direct
// provider call with the catalog credential's key + a 1-token generate) — so
// green here means /api/chat would route. It writes data/char-health.json, which
// the admin dashboard reads, so a cron/`--watch` run keeps the dashboard's
// status fresh without anyone clicking.
//
// For a real cron instead of --watch (survives restarts):
//   */5 * * * * cd /path/to/char && npm run health:char >> /var/log/char-health.log 2>&1
//
// Needs the same env as the app (DATABASE_URL, …). It loads .env.local
// automatically for keys not already set.

import { readFileSync } from "node:fs";

// --- minimal .env.local loader (no dep; mirrors other scripts) --------------
try {
  const raw = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    const key = m[1];
    if (process.env[key] !== undefined) continue;
    let val = m[2].trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
} catch {
  // No .env.local — rely on the ambient environment.
}

const args = new Set(process.argv.slice(2));
const WATCH = args.has("--watch");
const JSON_ONLY = args.has("--json");
const INTERVAL_MS = 5 * 60 * 1000;

// Import AFTER env is loaded so module-load-time env reads see the right values.
const { runAndStoreHealth } = await import("../src/lib/billing/char-health");
type Report = Awaited<ReturnType<typeof runAndStoreHealth>>;

function printTable(r: Report): void {
  if (!r.present) {
    console.log("✗ No data/char-models.yaml — managed inference is OFF.");
    return;
  }
  if (!r.ok) {
    console.log(`✗ Config invalid: ${r.error}`);
    return;
  }
  const avail = r.models.filter((m) => m.available).length;
  console.log(
    `\nChar catalog health — ${r.checkedAt} (${r.durationMs}ms) — ${avail}/${r.models.length} available\n`
  );
  for (const m of r.models) {
    const flag = m.available ? "\x1b[32m●\x1b[0m" : "\x1b[31m●\x1b[0m";
    const tags = [
      !m.enabled ? "disabled" : null,
      m.enabled && !m.showToUsers ? "hidden" : null,
    ]
      .filter(Boolean)
      .join(", ");
    console.log(`${flag} ${m.name} (${m.id})${tags ? `  [${tags}]` : ""}`);
    for (const b of m.backends) {
      const line = b.ok
        ? `\x1b[32m✓\x1b[0m ${b.latencyMs}ms`
        : `\x1b[31m✗\x1b[0m ${b.status ?? "—"} ${b.code ?? ""} ${b.error ?? ""}`.trim();
      console.log(`    #${b.priority} ${b.model} via ${b.credential} — ${line}`);
    }
  }
  console.log("");
}

async function runOnce(): Promise<Report> {
  const report = await runAndStoreHealth();
  if (JSON_ONLY) console.log(JSON.stringify(report, null, 2));
  else printTable(report);
  return report;
}

async function main(): Promise<void> {
  const first = await runOnce();
  if (!WATCH) {
    // Non-zero exit when nothing is available — useful for cron alerting.
    process.exit(first.ok && first.models.some((m) => m.available) ? 0 : 1);
  }
  console.log(`Watching — re-checking every ${INTERVAL_MS / 60000} minutes. Ctrl-C to stop.`);
  setInterval(() => {
    runOnce().catch((e) => console.error("health check failed:", e));
  }, INTERVAL_MS);
}

main().catch((e) => {
  console.error("✗ FATAL:", e);
  process.exit(1);
});
