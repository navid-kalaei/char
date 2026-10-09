// Live NOWPayments preflight — proves an env file's crypto-rail API key
// authenticates against the PRODUCTION API base the app calls
// (src/lib/billing/nowpayments.ts API_BASE) before a deploy ships it.
// check-env.mjs proves the pairing (API key + IPN secret together); this proves
// the key itself. Without a working key every credit fails the mandatory
// GET /v1/payment/{id} cross-check — users pay, nothing lands.
//
// Probe: GET /v1/merchant/coins with x-api-key (read-only). Measured
// 2026-10-08: a junk, blank or sandbox key answers 403 {code:"INVALID_API_KEY"}
// here and on /v1/payment/{id} alike; a valid key answers 200.
// The IPN secret has no live API — it is proven post-deploy by a real IPN
// landing a credit (deployment.md, NOWPayments).
//
// Failure semantics (vendor doctrine, same as stripe-/photodna-preflight.mjs):
//   PROVEN misconfig → exit 1: 401/403 (key rejected), or one half of the pair.
//   CANNOT verify → warn, exit 0: 429/5xx/network.
//   ⊘ skipped when both halves are blank (the rail is simply off).
//
// Usage: node scripts/nowpayments-preflight.mjs [envfile]  (default .env.production;
// a *.enc path is decrypted via sops). Run by deploy.sh step 2/8; also
// `npm run check:nowpayments -- .env.production.enc`.

import { readEnvFile } from "./lib/env-file.mjs";

const path = process.argv[2] ?? ".env.production";
const URL_COINS = "https://api.nowpayments.io/v1/merchant/coins";
const TIMEOUT_MS = 20_000;

let env;
try {
  env = readEnvFile(path);
} catch (e) {
  console.error(`✗ cannot read/decrypt ${path}: ${e.message}`);
  process.exit(1);
}

let failed = false;
const OK = (m) => console.log(`  ✓ ${m}`);
const WARN = (m) => console.log(`  ⚠ ${m}`);
const FAIL = (m) => { failed = true; console.log(`  ✗ ${m}`); };

const key = (env.NOWPAYMENTS_API_KEY ?? "").trim();
const ipn = (env.NOWPAYMENTS_IPN_SECRET ?? "").trim();
console.log(`\nNOWPayments preflight — ${path} (CHAR_ENV=${env.CHAR_ENV || "unset"})`);

if (!key && !ipn) {
  console.log("  ⊘ NOWPAYMENTS_* blank — crypto top-ups off, nothing to verify");
  process.exit(0);
}
if (!key || !ipn) {
  FAIL(`only ${key ? "NOWPAYMENTS_API_KEY" : "NOWPAYMENTS_IPN_SECRET"} is set — the rail would take invoices it can never credit`);
} else {
  try {
    const res = await fetch(URL_COINS, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = (await res.text()).slice(0, 200);
    if (res.status === 401 || res.status === 403)
      FAIL(`NOWPayments rejected NOWPAYMENTS_API_KEY (HTTP ${res.status}: ${body}) — wrong/revoked key, or a SANDBOX key against the production API`);
    else if (res.status === 429 || res.status >= 500)
      WARN(`NOWPayments answered HTTP ${res.status} — cannot verify (not blocking)`);
    else if (res.status !== 200) FAIL(`NOWPayments answered HTTP ${res.status} to a read-only key probe: ${body}`);
    else OK("API key authenticates against the production API");
  } catch (e) {
    WARN(`NOWPayments unreachable (${e.name === "TimeoutError" ? `timeout after ${TIMEOUT_MS} ms` : e.message}) — live check skipped (not blocking)`);
  }
}

if (failed) {
  console.log("\nNOWPayments preflight FAILED — fix the credential before deploying.\n");
  process.exit(1);
}
console.log("");
