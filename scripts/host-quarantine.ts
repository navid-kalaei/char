// Host quarantines — the human side of the nightly host-health sweep
// (docs/operations/provider-selection.md §10; src/lib/inference/host-quarantine.ts).
//
//   npm run host:quarantine -- --list                       # what is out of routing right now
//   npm run host:quarantine -- --release <id>               # put a host back early (records who)
//   npm run host:quarantine -- --add <model> <backend> <host> [--days N]   # take one out by hand
//
// The routing change lands within CHAR_MODELS_RELOAD_TTL_MS on every replica —
// the catalog loader's cache key carries the active-quarantine hash.
import { parseArgs } from "node:util";
import { ensureDatabaseUrl, loadEnvFile } from "./test-support.ts";

ensureDatabaseUrl();
loadEnvFile(".env.local");

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    list: { type: "boolean", default: false },
    release: { type: "string" },
    add: { type: "boolean", default: false },
    days: { type: "string" },
    /** Recorded as released_by_user_id — an admin id, when you have one. */
    by: { type: "string" },
  },
});

async function main() {
  const q = await import("../src/lib/inference/host-quarantine.ts");
  if (args.release) {
    const ok = await q.releaseQuarantine(args.release, args.by ?? null);
    console.log(ok ? `released ${args.release}` : `no ACTIVE quarantine with id ${args.release}`);
    return;
  }
  if (args.add) {
    const [model, backend, host] = positionals;
    if (!model || !backend || !host) {
      console.error("--add needs <catalog model id> <backend model id> <host slug>");
      process.exit(2);
    }
    const days = args.days ? Number(args.days) : undefined;
    const { row, created } = await q.quarantineHost({
      modelId: model,
      backendModel: backend,
      host,
      reason: { manual: true, by: args.by ?? null },
      ...(days && Number.isFinite(days) && days > 0 ? { days } : {}),
    });
    console.log(`${created ? "quarantined" : "already active"}: ${row.hostSlug} on ${row.modelId} (${row.backendModel}) until ${row.expiresAt} — id ${row.id}`);
    return;
  }
  const rows = await q.listActiveQuarantines();
  if (rows.length === 0) {
    console.log("no active quarantines");
    return;
  }
  for (const r of rows) {
    const why = (r.reason as { reasons?: { metric: string; value: number; median: number }[] }).reasons ?? [];
    console.log(
      `${r.id}  ${r.modelId.padEnd(18)} ${r.backendModel.padEnd(42)} ${r.hostSlug.padEnd(16)} until ${r.expiresAt}` +
        (why.length ? `  [${why.map((w) => `${w.metric} ${Number(w.value).toFixed(3)} vs median ${Number(w.median).toFixed(3)}`).join("; ")}]` : "  [manual]")
    );
  }
}

main()
  .then(async () => {
    const { pgPool } = await import("../src/lib/auth/db.ts");
    await pgPool.end().catch(() => {});
  })
  .catch((e) => {
    console.error("host:quarantine error:", e);
    process.exit(1);
  });
