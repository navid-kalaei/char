#!/usr/bin/env node
// Live Venice preflight — the deploy-time twin of scripts/novita-preflight.mjs
// for the Venice rows in the image catalog (docs/operations/image-provider-options.md).
// check:catalog proves the key is FILLED and well-formed; this proves it
// AUTHENTICATES, read-only, against `GET /api_keys/rate_limits` — the same
// doctrine as the others:
//
//   401/403         → the key is revoked/rotated      → exit 1, BLOCKS the deploy
//   balance $0      → every paid render 402s          → exit 1, BLOCKS the deploy
//   balance < $5    → runway, not misconfiguration    → warn, exit 0
//   network/5xx/429 → Venice having a bad minute       → warn, exit 0
//   no enabled venice rows / no key                    → nothing to verify, exit 0
//
// NOT the models list: `GET /models?type=image` is PUBLIC — verified
// 2026-09-11, it answers 200 with a bogus key and with no key at all, so the
// original version of this file could never have caught a dead key (it still
// does the row↔roster check below, which is all that endpoint is good for).
// `/api_keys/rate_limits` is the one key-scoped endpoint an INFERENCE key may
// call (docs: "the one exception in that group — it works with either key
// type"), and it returns the USD balance, so key validity and the balance
// alert image-provider-options.md §3e asks for are one call.
//
// A vendor outage must never stop us shipping a security fix; a proven
// misconfiguration on our side must never ship. Usage:
//   node scripts/venice-preflight.mjs [path/to/image-models.yaml]

import { readFileSync } from "node:fs";
import yaml from "js-yaml";

const path = process.argv[2] ?? "data/image-models.yaml";
const BASE = process.env.VENICE_API_BASE || "https://api.venice.ai/api/v1";
/** Venice is prepaid: below this there is not much runway left, but it is a
 *  top-up reminder, not a broken deploy. Zero is the broken one. */
const LOW_BALANCE_USD = 5;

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
const get = async (url) => {
  try {
    return await fetch(url, { headers: { authorization: `Bearer ${key.trim()}` }, signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    console.log(`  ⚠ Venice unreachable (${e.message}) — cannot verify (not blocking; a vendor outage must not stop a deploy)`);
    process.exit(0);
  }
};

// 1. Does the key authenticate? The ONLY question a public endpoint cannot
// answer. 402 here = no balance at all, which fails every render the same way.
const res = await get(`${BASE}/api_keys/rate_limits`);
if (res.status === 401 || res.status === 403) {
  console.log(`  ✗ Venice REJECTED the key (HTTP ${res.status}) — revoked or rotated. Every paid render on a venice row would fail.`);
  console.log("\n✗ Venice preflight FAILED — rotate the key in the encrypted image catalog (npm run catalog:edit) and redeploy");
  process.exit(1);
}
if (res.status === 402) {
  console.log("  ✗ Venice says 402 Payment Required — the account has no balance. Every paid render on a venice row would fail.");
  console.log("\n✗ Venice preflight FAILED — top up at venice.ai/settings/api and redeploy");
  process.exit(1);
}
if (!res.ok) {
  console.log(`  ⚠ Venice answered ${res.status} — cannot verify (not blocking)`);
  process.exit(0);
}
console.log("  ✓ key authenticates");

// 2. Runway. Parsed defensively — the balance is a BONUS, so a shape drift must
// degrade to "unknown", never to a failed deploy (the same rule the provider's
// response schema follows).
let balanceUsd = null;
let tier = null;
let permitted = null;
try {
  const body = await res.json();
  // Venice wraps this payload in `data` (verified 2026-09-11); the bare shape
  // is accepted too so a future unwrap does not silently blind the check.
  const info = body?.data ?? body;
  const usd = info?.balances?.USD;
  if (typeof usd === "number" && Number.isFinite(usd)) balanceUsd = usd;
  if (typeof info?.apiTier?.id === "string") tier = info.apiTier.id;
  if (typeof info?.accessPermitted === "boolean") permitted = info.accessPermitted;
} catch {
  /* a 2xx with an odd body still proves the key authenticates */
}
if (permitted === false) {
  console.log("  ✗ Venice reports accessPermitted: false — the key authenticates but may not call inference.");
  console.log("\n✗ Venice preflight FAILED — check the key's permissions/expiry at venice.ai/settings/api");
  process.exit(1);
}
if (tier) console.log(`  ✓ api tier: ${tier} (image rate limit is 20 req/min standard, 60 on partner)`);
if (balanceUsd === null) {
  console.log("  ⊘ balance not in the response — skipped (shape drift; key validity above is unaffected)");
} else if (balanceUsd <= 0) {
  console.log(`  ✗ balance $${balanceUsd.toFixed(4)} — every paid render on a venice row would fail`);
  console.log("\n✗ Venice preflight FAILED — top up at venice.ai/settings/api and redeploy");
  process.exit(1);
} else if (balanceUsd < LOW_BALANCE_USD) {
  console.log(`  ⚠ balance $${balanceUsd.toFixed(2)} — under $${LOW_BALANCE_USD} (~${Math.floor(balanceUsd / 0.01)} renders at $0.0100/img). Top up soon.`);
} else {
  console.log(`  ✓ balance $${balanceUsd.toFixed(2)} (~${Math.floor(balanceUsd / 0.01)} renders at $0.0100/img)`);
}

// 3. Every enabled row's checkpoint must be a model id Venice still lists — a
// renamed/retired id fails 100% of renders exactly like a dead key. This list
// is public (see the header note), so it proves the ROSTER, not the key.
let ids = null;
const listed = await get(`${BASE}/models?type=image`);
if (!listed.ok) {
  console.log(`  ⚠ models list answered ${listed.status} — row↔roster check skipped (not blocking)`);
} else {
  try {
    const body = await listed.json();
    if (Array.isArray(body?.data)) ids = new Set(body.data.map((m) => m?.id).filter((x) => typeof x === "string"));
  } catch {
    /* fall through: an odd body means no roster check, not a failure */
  }
}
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
