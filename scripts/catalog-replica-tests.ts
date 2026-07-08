// Item #17 — proves the managed catalog is now cross-replica: an admin edit on
// one process is visible to a SECOND process purely through the shared Postgres
// doc, with NO same-process reload signal. This is the multi-replica property the
// old disk + per-process cache lacked (an edit landed on one replica; others kept
// serving a stale catalog → users on different replicas billed at different
// prices).
//
// A single process CANNOT expose this: its in-memory cache would serve the parent
// its own fresh write regardless. So we fork a SECOND OS process (separate memory
// ⇒ only the DB can carry the change). Honest limitation, same as test:concurrency:
// a true two-replica deployment is *simulated* with two processes, not real replicas.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/catalog-replica-tests.ts
//   (needs DATABASE_URL / .env.local + a migrated DB with the char_catalog table)

import { fork } from "node:child_process";
import os from "os";
import path from "path";
import { writeFileSync, rmSync } from "fs";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

// A key so the credentials block encrypts/decrypts on seed + read.
process.env.CHAR_SECRETS_KEY ??= "replica-tests-key";
// Parent uses the DB source of truth (never file-only).
delete process.env.CHAR_CATALOG_SOURCE;

const cfgPath = path.join(os.tmpdir(), `char-models-replica-${process.pid}.yaml`);
process.env.CHAR_MODELS_CONFIG = cfgPath;

const SEED_YAML = `
credentials:
  or-primary:
    provider: openrouter
    apiKey: sk-or-REPLICA
defaultModelId: char-fast
catalog:
  - id: char-fast
    name: Char Fast
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: or-primary, model: openai/gpt-4o-mini, priority: 1 }
  - id: char-keep
    name: Char Keep
    price: { inputPerMillion: 3, outputPerMillion: 4 }
    backends:
      - { credential: or-primary, model: openai/gpt-4o, priority: 1 }
`;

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

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  writeFileSync(cfgPath, SEED_YAML, "utf-8");
  const cat = await import("../src/lib/billing/char-catalog.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  // Start from a clean doc, then seed the catalog into Postgres from the YAML.
  await pgPool.query("DELETE FROM char_catalog WHERE id = 'global'");
  await cat.reimportCatalogFromFile();

  // Sanity: the parent process sees the seeded catalog.
  const pub0 = await cat.getPublicCatalog();
  check("parent: seeded model is public", pub0.some((m) => m.id === "char-fast"));
  check("parent: credentials round-tripped (managed enabled)", await cat.isCharCatalogEnabled());

  // Fork the "replica". CHAR_MODELS_RELOAD_TTL_MS=0 → it re-probes the DB on every
  // load (deterministic). CHAR_MODELS_CONFIG points at the SAME seed file, so if
  // DB-source ever regressed the worker would read the stale file and the second
  // assertion below would fail — exactly the signal we want.
  const worker = fork("scripts/catalog-replica-worker.ts", [JSON.stringify({ modelId: "char-fast" })], {
    execArgv: process.execArgv, // inherit --import ./scripts/ts-register.mjs
    env: {
      ...process.env,
      CHAR_MODELS_RELOAD_TTL_MS: "0",
      CHAR_CATALOG_SOURCE: "auto",
      CHAR_MODELS_CONFIG: cfgPath,
    },
  });

  type Reply = { read?: number; enabled?: boolean; error?: string; fatal?: string };
  let onReady: (() => void) | null = null;
  let onReply: ((r: Reply) => void) | null = null;
  const ready = new Promise<void>((r) => (onReady = r));
  worker.on("message", (m: Record<string, unknown>) => {
    if (m?.ready) onReady?.();
    else onReply?.(m as Reply);
  });
  function nextReply(): Promise<Reply> {
    return new Promise((resolve) => (onReply = resolve));
  }

  await ready;

  // Read #1 — BEFORE the parent's edit: the replica sees the model enabled.
  worker.send({ cmd: "read", n: 1 });
  const r1 = await nextReply();

  // The parent (a different process) disables the model — a DB-only write.
  await cat.adminSetModelEnabled("char-fast", false);

  // Read #2 — AFTER the edit: the replica must now see it disabled, learned purely
  // from the shared DB (it never got a reload signal).
  worker.send({ cmd: "read", n: 2 });
  const r2 = await nextReply();

  worker.send({ cmd: "bye" });

  check("replica read #1 (pre-edit): model ENABLED", r1.enabled === true, JSON.stringify(r1));
  check(
    "replica read #2 (post-edit): model DISABLED — cross-replica change visible with no local reload",
    r2.enabled === false,
    JSON.stringify(r2)
  );

  await cat.adminSetModelEnabled("char-fast", true); // restore for the mutation tests

  // ── DB-backed admin mutations (moved out of the pure no-DB catalog suite) ────
  console.log("\n  admin mutations (Postgres write path):");

  // Round-trip: a structured-output toggle persists to the DB and reloads.
  await cat.adminSetStructuredOutput("char-fast", true);
  const afterOn = await cat.reloadCharConfig();
  check("structuredOutput edit persists to DB + reloads", afterOn!.catalog.find((m) => m.id === "char-fast")!.structuredOutput === true);
  await cat.adminSetStructuredOutput("char-fast", false);
  check("structuredOutput cleared on disable", (await cat.reloadCharConfig())!.catalog.find((m) => m.id === "char-fast")!.structuredOutput === false);

  // Credentials never surface in the admin view (keys stay server-side).
  check("admin view exposes no api keys", JSON.stringify(await cat.getAdminCatalogView()).includes("sk-or-") === false);

  // A rejected edit (unknown model) throws the DOMAIN error (not a DB error) and
  // leaves the doc unchanged (the tx rolled back).
  let rejected = false;
  try {
    await cat.adminSetDefaultModel("no-such-model");
  } catch (err) {
    rejected = /No model/.test(String(err));
  }
  check("unknown-model edit rejected with domain error", rejected);
  const afterReject = await cat.reloadCharConfig();
  check("rejected edit did NOT clobber the catalog", afterReject!.catalog.length === 2 && afterReject!.catalog.some((m) => m.id === "char-fast"));

  // ── Phase 2: full field + model + backend editing ──────────────────────────
  console.log("\n  Phase 2 field / model / backend edits:");

  // Field patch round-trips (price + name + reasoning multiplier + context).
  await cat.adminSetModelFields("char-fast", {
    name: "Char Fast (edited)",
    inputPerMillion: 5,
    outputPerMillion: 9,
    contextWindow: 32000,
  });
  const edited = (await cat.reloadCharConfig())!.catalog.find((m) => m.id === "char-fast")!;
  check(
    "setFields persists name + price + context",
    edited.name === "Char Fast (edited)" &&
      edited.price.inputPerMillion === 5 &&
      edited.price.outputPerMillion === 9 &&
      edited.contextWindow === 32000
  );
  // Clearing a field (null) removes it.
  await cat.adminSetModelFields("char-fast", { contextWindow: null });
  check("setFields null clears the field", (await cat.reloadCharConfig())!.catalog.find((m) => m.id === "char-fast")!.contextWindow === undefined);

  // A field edit that fails validation (negative price) throws + rolls back.
  let badField = false;
  try {
    await cat.adminSetModelFields("char-fast", { inputPerMillion: -1 });
  } catch {
    badField = true;
  }
  check("negative-price edit rejected", badField);
  check("rolled back — price unchanged at 5", (await cat.reloadCharConfig())!.catalog.find((m) => m.id === "char-fast")!.price.inputPerMillion === 5);

  // Add + delete a model.
  await cat.adminAddModel({ id: "char-new", name: "Char New", credential: "or-primary", backendModel: "openai/gpt-4o-mini" });
  check("addModel creates the model", (await cat.reloadCharConfig())!.catalog.some((m) => m.id === "char-new"));
  let dupRejected = false;
  try {
    await cat.adminAddModel({ id: "char-new", name: "dup", credential: "or-primary", backendModel: "x" });
  } catch {
    dupRejected = true;
  }
  check("duplicate model id rejected", dupRejected);
  await cat.adminDeleteModel("char-new");
  check("deleteModel removes it", !(await cat.reloadCharConfig())!.catalog.some((m) => m.id === "char-new"));

  // Add a failover backend, then delete it; the last backend can't be removed.
  await cat.adminUpsertBackend("char-fast", null, { credential: "or-primary", model: "openai/gpt-4o" });
  check("upsertBackend appends a failover backend", (await cat.reloadCharConfig())!.catalog.find((m) => m.id === "char-fast")!.backends.length === 2);
  await cat.adminDeleteBackend("char-fast", 1);
  check("deleteBackend removes it", (await cat.reloadCharConfig())!.catalog.find((m) => m.id === "char-fast")!.backends.length === 1);
  let lastBackend = false;
  try {
    await cat.adminDeleteBackend("char-fast", 0);
  } catch {
    lastBackend = true;
  }
  check("cannot delete the last backend", lastBackend);

  // With the doc absent, an edit fails loudly (no silent file re-creation).
  await pgPool.query("DELETE FROM char_catalog WHERE id = 'global'");
  await cat.reloadCharConfig();
  let noCatalog = false;
  try {
    await cat.adminSetModelEnabled("char-fast", false);
  } catch (err) {
    noCatalog = /No managed catalog/.test(String(err));
  }
  check("edit with no catalog doc throws (must seed first)", noCatalog);

  // Clean up: drop the doc + temp file.
  await pgPool.query("DELETE FROM char_catalog WHERE id = 'global'");
  rmSync(cfgPath, { force: true });
  await pgPool.end();

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  rmSync(cfgPath, { force: true });
  console.error("harness error:", e);
  process.exit(2);
});
