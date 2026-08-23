// Live Novita key preflight — proves the image-generation credential still
// WORKS before a deploy ships. check-catalog.mjs proves the key is FILLED
// (no placeholder); this proves it authenticates: a rotated/revoked key passes
// every static check and then fails 100% of paid generations at runtime
// (cleanly refunded — which is exactly why nobody notices without an alert).
//
// Probe: GET /v3/user — the read-only balance endpoint the pricing runbook
// already uses (docs/operations/image-model-pricing.md §measuring). A 2xx also
// returns credit_balance, so an out-of-credit account (fails renders exactly
// like a dead key) is surfaced here too.
//
// Failure semantics (owner call 2026-08-22 — the THIRD-PARTY posture, unlike
// glitchtip-preflight's block-everything):
//   401/403          → the key is revoked/rotated     → exit 1, BLOCKS the deploy
//   credit_balance 0 → renders will fail              → loud warn (not blocking:
//                       balance is fixable post-deploy without a redeploy)
//   network/5xx/429  → Novita having a bad minute     → warn, exit 0
// A vendor outage must never stop us shipping a security fix (the OpenRouter
// pricing check in check-catalog.mjs follows the same doctrine).
//
// Usage: node scripts/novita-preflight.mjs [image-catalog.yaml]
//   default data/image-models.yaml; deploy.sh passes the sops-decrypted
//   $IMAGE_CATALOG_PLAIN. NOVITA_BASE_URL overrides the API base (tests).

import { readFileSync } from "node:fs";
import yaml from "js-yaml";

const path = process.argv[2] ?? "data/image-models.yaml";
const BASE = process.env.NOVITA_BASE_URL || "https://api.novita.ai";

console.log(`\nNovita key preflight — ${path}`);

let cfg;
try {
  cfg = yaml.load(readFileSync(path, "utf8"));
} catch (e) {
  console.error(`✗ cannot read/parse ${path}: ${e.message}`);
  process.exit(1);
}

const key = cfg?.credentials?.novita;
if (typeof key !== "string" || key.trim() === "") {
  // Filled-ness is check-catalog.mjs's job (it errors on placeholders); an
  // absent key here is a fake-seam/dev roster with nothing to verify.
  console.log("  ⊘ no credentials.novita in the catalog — nothing to verify (check:catalog owns filled-ness)");
  process.exit(0);
}

let res;
try {
  res = await fetch(`${BASE}/v3/user`, {
    headers: { authorization: `Bearer ${key.trim()}` },
    signal: AbortSignal.timeout(15_000),
  });
} catch (e) {
  console.log(`  ⚠ Novita unreachable (${e.message}) — cannot verify (not blocking; a vendor outage must not stop a deploy)`);
  process.exit(0);
}

if (res.status === 401 || res.status === 403) {
  console.log(`  ✗ Novita REJECTED the key (HTTP ${res.status}) — it was revoked or rotated. Every paid image generation would fail (users refunded, feature dead).`);
  console.log("\n✗ Novita preflight FAILED — rotate the key in the encrypted image catalog (npm run catalog:edit) and redeploy");
  process.exit(1);
}
if (!res.ok) {
  console.log(`  ⚠ Novita answered ${res.status} — cannot verify (not blocking)`);
  process.exit(0);
}

let balance = null;
try {
  const body = await res.json();
  if (typeof body?.credit_balance === "number") balance = body.credit_balance;
} catch {
  /* a 2xx with an odd body still proves the key authenticates */
}
console.log(`  ✓ key authenticates${balance != null ? ` — credit_balance ${balance}` : ""}`);
if (balance === 0) {
  console.log("  ⚠ credit_balance is ZERO — renders will fail exactly like a dead key until the account is topped up");
}
console.log("\n✓ Novita preflight passed");
