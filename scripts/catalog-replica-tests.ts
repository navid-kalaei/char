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
      - { credential: or-primary, model: openai/gpt-4o, priority: 1, providerPrefs: { ignore: [azure] } }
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

  // Start from a clean doc, then seed the catalog into Postgres from the YAML —
  // after SNAPSHOTTING the doc the DB holds (a dev DB's real catalog), restored
  // at the end; this suite used to leave the app on the YAML fallback.
  const snapshot = (await pgPool.query<{ data: unknown; updated_at: string }>("SELECT data, updated_at FROM char_catalog WHERE id = 'global'")).rows[0] ?? null;
  const restoreCatalog = async () => {
    await pgPool.query("DELETE FROM char_catalog WHERE id = 'global'").catch(() => {});
    if (snapshot)
      await pgPool
        .query("INSERT INTO char_catalog (id, data, updated_at) VALUES ('global', $1::jsonb, $2)", [JSON.stringify(snapshot.data), snapshot.updated_at])
        .catch((e) => console.warn("could not restore the pre-test catalog doc:", e));
  };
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
    else onReply?.(m);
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

  // ── Phase 4: memory-extraction model (catalog root, feeds the metered path) ──
  console.log("\n  Phase 4 extraction-model edits:");

  // SET → persists to the root + resolveExtractionModel() returns that model.
  await cat.adminSetExtractionModel("char-keep");
  check("setExtraction persists extractionModelId", (await cat.reloadCharConfig())!.extractionModelId === "char-keep");
  check("resolveExtractionModel() returns the selected model", (await cat.resolveExtractionModel())?.id === "char-keep");

  // CLEAR (null) → pointer removed + resolveExtractionModel() null (reuse turn model).
  await cat.adminSetExtractionModel(null);
  check("clear removes extractionModelId", (await cat.reloadCharConfig())!.extractionModelId === undefined);
  check("resolveExtractionModel() null when unset (reuse turn model)", (await cat.resolveExtractionModel()) === null);

  // INVALID unknown id → domain error, doc unchanged.
  let exUnknown = false;
  try {
    await cat.adminSetExtractionModel("no-such-model");
  } catch (err) {
    exUnknown = /No model/.test(String(err));
  }
  check("setExtraction unknown model rejected", exUnknown);
  check("rejected setExtraction did not set the pointer", (await cat.reloadCharConfig())!.extractionModelId === undefined);

  // DISABLED model → validateConfig loud gate ("does not match an enabled catalog model").
  await cat.adminSetModelEnabled("char-keep", false);
  let exDisabled = false;
  try {
    await cat.adminSetExtractionModel("char-keep");
  } catch (err) {
    exDisabled = /does not match an enabled catalog model/.test(String(err));
  }
  check("setExtraction to a DISABLED model rejected", exDisabled);
  check("rejected disabled-set left pointer unset", (await cat.reloadCharConfig())!.extractionModelId === undefined);
  await cat.adminSetModelEnabled("char-keep", true); // restore

  // DISABLE-BLOCK: while a model is the active extractor, disabling it is rejected
  // (billing safety — no silent fallback to the pricier turn model) and rolled back.
  await cat.adminSetExtractionModel("char-keep");
  let disableBlocked = false;
  try {
    await cat.adminSetModelEnabled("char-keep", false);
  } catch (err) {
    disableBlocked = /does not match an enabled catalog model/.test(String(err));
  }
  check("disabling the active extractor is blocked", disableBlocked);
  const afterBlock = (await cat.reloadCharConfig())!;
  check(
    "blocked disable rolled back — model still enabled + still the extractor",
    afterBlock.catalog.find((m) => m.id === "char-keep")!.enabled === true && afterBlock.extractionModelId === "char-keep"
  );

  // DELETE the extractor model → extractionModelId auto-clears (adminDeleteModel).
  await cat.adminAddModel({ id: "char-ex-tmp", name: "Temp Extractor", credential: "or-primary", backendModel: "openai/gpt-4o-mini" });
  await cat.adminSetExtractionModel("char-ex-tmp");
  check("extractor pointer set to the temp model", (await cat.reloadCharConfig())!.extractionModelId === "char-ex-tmp");
  await cat.adminDeleteModel("char-ex-tmp");
  check("deleting the extractor model auto-clears extractionModelId", (await cat.reloadCharConfig())!.extractionModelId === undefined);

  await cat.adminSetExtractionModel(null); // leave the pointer unset for the rest of the suite

  // ── Audit S1: the rolling-summary model pin (same contract, second pointer) ──
  console.log("\n  S1 summary-model edits:");

  check("resolveSummaryModel() null out of the box (ships unpinned → turn model)", (await cat.resolveSummaryModel()) === null);
  await cat.adminSetSummaryModel("char-keep");
  check("setSummary persists summaryModelId", (await cat.reloadCharConfig())!.summaryModelId === "char-keep");
  check("resolveSummaryModel() returns the selected model", (await cat.resolveSummaryModel())?.id === "char-keep");
  check("the two pins are INDEPENDENT (extraction stays unset)", (await cat.reloadCharConfig())!.extractionModelId === undefined);

  await cat.adminSetSummaryModel(null);
  check("clear removes summaryModelId", (await cat.reloadCharConfig())!.summaryModelId === undefined);
  check("resolveSummaryModel() null when unset (reuse turn model)", (await cat.resolveSummaryModel()) === null);

  await cat.adminSetModelEnabled("char-keep", false);
  let sumDisabled = false;
  try {
    await cat.adminSetSummaryModel("char-keep");
  } catch (err) {
    sumDisabled = /does not match an enabled catalog model/.test(String(err));
  }
  check("setSummary to a DISABLED model rejected", sumDisabled);
  check("rejected disabled-set left the summary pointer unset", (await cat.reloadCharConfig())!.summaryModelId === undefined);
  await cat.adminSetModelEnabled("char-keep", true); // restore

  // DELETE the summariser model → summaryModelId auto-clears (adminDeleteModel).
  await cat.adminAddModel({ id: "char-sum-tmp", name: "Temp Summariser", credential: "or-primary", backendModel: "openai/gpt-4o-mini" });
  await cat.adminSetSummaryModel("char-sum-tmp");
  await cat.adminDeleteModel("char-sum-tmp");
  check("deleting the summary model auto-clears summaryModelId", (await cat.reloadCharConfig())!.summaryModelId === undefined);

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

  // Replacing a backend from the editor (which never shows providerPrefs) must
  // keep the declared host prefs — rebuilding the entry used to drop them, so
  // every admin save silently un-pinned the model (2026-09-06 review).
  await cat.adminUpsertBackend("char-keep", 0, { credential: "or-primary", model: "openai/gpt-4o", costIn: 1, costOut: 2 });
  {
    const kept = (await cat.reloadCharConfig())!.catalog.find((m) => m.id === "char-keep")!.backends[0]!;
    check("upsertBackend (replace) preserves providerPrefs", JSON.stringify(kept.providerPrefs) === JSON.stringify({ ignore: ["azure"] }), JSON.stringify(kept.providerPrefs));
    check("…and the cost it was given", kept.cost?.inputPerMillion === 1 && kept.cost.outputPerMillion === 2);
    const view = await cat.getAdminCatalogView();
    const vb = view.catalog.find((m) => m.id === "char-keep")!.backends[0]!;
    check("admin view carries declared prefs and the derived routing", JSON.stringify(vb.providerPrefs) === JSON.stringify({ ignore: ["azure"] }) && vb.routing !== undefined);
  }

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

  // ── Phase 3: credential editing (write-only secrets, encrypted at rest) ──────
  console.log("\n  Phase 3 credential edits:");

  // Raw DB read: the persisted JSONB doc, exactly as it sits on disk. Used to prove
  // the credentials block is encrypted (enc:v1:) and never holds a plaintext key.
  async function rawDocJson(): Promise<string> {
    const { rows } = await pgPool.query<{ data: unknown }>(
      "SELECT data FROM char_catalog WHERE id = 'global'"
    );
    return JSON.stringify(rows[0]?.data ?? null);
  }

  // Add a new credential with a fresh key.
  await cat.adminUpsertCredential({ name: "or-secondary", provider: "openrouter", apiKey: "sk-or-NEW" });
  const afterAdd = await cat.getAdminCatalogView();
  check(
    "add credential → hasKey, no key/password leaked in admin view",
    afterAdd.credentials.some((c) => c.name === "or-secondary" && c.hasKey) &&
      !JSON.stringify(afterAdd).includes("sk-or-NEW")
  );
  const rawAfterAdd = await rawDocJson();
  check(
    "credentials block encrypted at rest (enc:v1:) — plaintext key NOT in the DB",
    rawAfterAdd.includes("enc:v1:") && !rawAfterAdd.includes("sk-or-NEW")
  );

  // A backend on the new credential resolves + DECRYPTS to the real key in-process.
  await cat.adminUpsertBackend("char-fast", null, { credential: "or-secondary", model: "openai/gpt-4o" });
  const cfgAdd = (await cat.reloadCharConfig())!;
  check("backend on new credential decrypts to the real key", cat.getCredentialFrom(cfgAdd, "or-secondary").apiKey === "sk-or-NEW");
  await cat.adminDeleteBackend("char-fast", 1); // detach so the delete-unreferenced test below is clean

  // ROTATE: replace the key → new value decrypts, old plaintext gone from the DB.
  await cat.adminUpsertCredential({ name: "or-secondary", provider: "openrouter", apiKey: "sk-or-ROTATED" });
  const cfgRot = (await cat.reloadCharConfig())!;
  const rawAfterRot = await rawDocJson();
  check(
    "rotate → new key decrypts, old key gone from the DB",
    cat.getCredentialFrom(cfgRot, "or-secondary").apiKey === "sk-or-ROTATED" &&
      !rawAfterRot.includes("sk-or-NEW") &&
      !rawAfterRot.includes("sk-or-ROTATED")
  );

  // EDIT provider/reverseProxy WITHOUT a key → the key is RETAINED (write-only).
  await cat.adminUpsertCredential({ name: "or-secondary", provider: "openrouter", reverseProxy: "https://proxy.example/v1" });
  const cfgKept = (await cat.reloadCharConfig())!;
  check(
    "edit reverseProxy with blank key → key retained + proxy set",
    cat.getCredentialFrom(cfgKept, "or-secondary").apiKey === "sk-or-ROTATED" &&
      cat.getCredentialFrom(cfgKept, "or-secondary").reverseProxy === "https://proxy.example/v1"
  );
  // The reverseProxy URL (a non-secret routing URL) IS surfaced for pre-fill.
  check(
    "admin view surfaces reverseProxy URL (non-secret) for pre-fill",
    (await cat.getAdminCatalogView()).credentials.find((c) => c.name === "or-secondary")?.reverseProxy ===
      "https://proxy.example/v1"
  );

  // DELETE unreferenced → gone.
  await cat.adminDeleteCredential("or-secondary");
  check("delete unreferenced credential → gone", !(await cat.reloadCharConfig())!.credentials["or-secondary"]);

  // DELETE referenced (or-primary backs char-fast) → rejected + doc unchanged.
  let refDelRejected = false;
  try {
    await cat.adminDeleteCredential("or-primary");
  } catch (err) {
    refDelRejected = /is used by model/.test(String(err));
  }
  check("delete REFERENCED credential rejected (friendly error)", refDelRejected);
  check("referenced-delete rolled back — credential still present", !!(await cat.reloadCharConfig())!.credentials["or-primary"]);

  // Unknown / keyless provider → rejected (validateConfig gate), doc unchanged.
  let unknownProv = false;
  try {
    await cat.adminUpsertCredential({ name: "bad-prov", provider: "nope", apiKey: "x" });
  } catch (err) {
    unknownProv = /unknown provider/.test(String(err));
  }
  check("unknown provider rejected", unknownProv);
  let keylessProv = false;
  try {
    // "char" is the managed provider — no API-key slot (secretKey ""), so it can't hold a key.
    await cat.adminUpsertCredential({ name: "bad-keyless", provider: "char", apiKey: "x" });
  } catch (err) {
    keylessProv = /no API-key slot/.test(String(err));
  }
  check("keyless provider (char) rejected", keylessProv);
  check(
    "rejected credential edits did not land",
    !(await cat.reloadCharConfig())!.credentials["bad-prov"] && !(await cat.reloadCharConfig())!.credentials["bad-keyless"]
  );

  // A NEW credential with no key is rejected (write-only key required on create).
  let noKeyNew = false;
  try {
    await cat.adminUpsertCredential({ name: "keyless-new", provider: "openrouter" });
  } catch (err) {
    noKeyNew = /requires an API key/.test(String(err));
  }
  check("new credential without a key rejected", noKeyNew);

  // Final guard: no raw key surfaces in EITHER the admin view or the public catalog.
  const adminJson = JSON.stringify(await cat.getAdminCatalogView());
  const publicJson = JSON.stringify(await cat.getPublicCatalog());
  check(
    "no raw key in admin view or public catalog JSON",
    !adminJson.includes("sk-or-") && !publicJson.includes("sk-or-")
  );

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
  await restoreCatalog();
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
