#!/usr/bin/env node
// Live Venice preflight — the deploy-time twin of scripts/novita-preflight.mjs
// for the Venice rows in the image catalog (docs/operations/image-provider-options.md).
// check:catalog proves the key is FILLED and well-formed; this proves it
// AUTHENTICATES, read-only, against the public models list (which needs a
// valid key to return the per-key view) — the same doctrine as the others:
//
//   401/403         → the key is revoked/rotated      → exit 1, BLOCKS the deploy
//   network/5xx/429 → Venice having a bad minute       → warn, exit 0
//   no enabled venice rows / no key                    → nothing to verify, exit 0
//
// A vendor outage must never stop us shipping a security fix; a proven
// misconfiguration on our side must never ship. Usage:
//   node scripts/venice-preflight.mjs [path/to/image-models.yaml]

import { readFileSync } from "node:fs";
import yaml from "js-yaml";

const path = process.argv[2] ?? "data/image-models.yaml";
const BASE = process.env.VENICE_API_BASE || "https://api.venice.ai/api/v1";

let cfg;
try {
  cfg = yaml.load(readFileSync(path, "utf8"));
} catch (e) {
  console.error(`✗ cannot read/parse ${path}: ${e.message}`);
  process.exit(1);
}

const rows = (Array.isArray(cfg?.catalog) ? cfg.catalog : []).filter(
  (m) => m && m.enabled && m.backend && m.backend.provider === "venice",
);
if (rows.length === 0) {
  console.log("⊘ no enabled venice rows in the image catalog — nothing to verify");
  process.exit(0);
}
const credName = rows[0].backend.credential ?? "venice";
const key = cfg?.credentials?.[credName];
if (typeof key !== "string" || !key.trim()) {
  console.log(`⊘ no credentials.${credName} in the catalog — nothing to verify (check:catalog owns filled-ness)`);
  process.exit(0);
}

console.log(`\nVenice key preflight — ${path} (${rows.length} enabled row(s))`);
let res;
try {
  res = await fetch(`${BASE}/models?type=image`, {
    headers: { authorization: `Bearer ${key.trim()}` },
    signal: AbortSignal.timeout(15_000),
  });
} catch (e) {
  console.log(`  ⚠ Venice unreachable (${e.message}) — cannot verify (not blocking; a vendor outage must not stop a deploy)`);
  process.exit(0);
}
if (res.status === 401 || res.status === 403) {
  console.log(`  ✗ Venice REJECTED the key (HTTP ${res.status}) — revoked or rotated. Every paid render on a venice row would fail.`);
  console.log("\n✗ Venice preflight FAILED — rotate the key in the encrypted image catalog (npm run catalog:edit) and redeploy");
  process.exit(1);
}
if (!res.ok) {
  console.log(`  ⚠ Venice answered ${res.status} — cannot verify (not blocking)`);
  process.exit(0);
}

// The key works. Bonus, deterministic: every enabled row's checkpoint must be
// a model id Venice still lists — a renamed/retired id fails 100% of renders
// exactly like a dead key, and the list is right here.
let ids = null;
try {
  const body = await res.json();
  if (Array.isArray(body?.data)) ids = new Set(body.data.map((m) => m?.id).filter((x) => typeof x === "string"));
} catch {
  /* a 2xx with an odd body still proves the key authenticates */
}
console.log("  ✓ key authenticates");
if (ids) {
  const missing = rows.filter((m) => !ids.has(String(m.backend.checkpoint)));
  if (missing.length > 0) {
    console.log(`  ✗ venice row(s) name a model id Venice no longer lists: ${missing.map((m) => `${m.id} → ${m.backend.checkpoint}`).join(", ")}`);
    console.log("\n✗ Venice preflight FAILED — fix the row's backend.checkpoint (curl the models endpoint in image-provider-options.md §5)");
    process.exit(1);
  }
  console.log(`  ✓ all ${rows.length} enabled row checkpoint(s) are listed`);
}
console.log("\n✓ Venice preflight passed");
