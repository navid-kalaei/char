// Live PhotoDNA preflight — proves an env file's CSAM-screen credential WORKS
// against Microsoft's real endpoint before a deploy ships it. check-env.mjs
// proves the FILE is well-formed (pairing, key format); this proves the key
// authenticates and the request shape the adapter sends
// (src/lib/images/csam-provider.ts) is one the service accepts: a synthetic
// 200×200 JPEG is POSTed to the Match endpoint and the answer must be
// Status.Code 3000 with IsMatch=false.
//
// Failure semantics (vendor doctrine, same as stripe-preflight.mjs):
//   PROVEN misconfig → exit 1, blocks the deploy. With the screen armed and
//     fail-closed, a rejected key means EVERY upload would be refused in prod.
//     401/403 (key), 400/404/415 or a non-3000 Status (request shape).
//   CANNOT verify → warn, exit 0. 429/5xx/network: a PhotoDNA outage must not
//     block deploying unrelated fixes (the app degrades to 503 on uploads).
//   ⊘ skipped when the screen is off or the provider is not photodna.
//
// Usage: node scripts/photodna-preflight.mjs [envfile]   (default .env.production;
// a *.enc path is decrypted via sops). Run by deploy.sh step 2/8; also
// `npm run check:photodna -- .env.production.enc` to prove a fresh credential.

import sharp from "sharp";
import { readEnvFile } from "./lib/env-file.mjs";

const path = process.argv[2] ?? ".env.production";
const DEFAULT_MATCH_URL = "https://api.microsoftmoderator.com/photodna/v1.0/Match";
const STATUS_OK = 3000;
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

const screen = (env.CHAR_CSAM_SCREEN ?? "").trim().toLowerCase();
const provider = (env.CHAR_CSAM_PROVIDER ?? "").trim().toLowerCase();
const key = (env.PHOTODNA_SUBSCRIPTION_KEY ?? "").trim();
const url = (env.PHOTODNA_MATCH_URL ?? "").trim() || DEFAULT_MATCH_URL;

console.log(`\nPhotoDNA preflight — ${path} (CHAR_ENV=${env.CHAR_ENV || "unset"})`);

if (!["on", "1", "true", "yes"].includes(screen)) {
  console.log(`  ⊘ CHAR_CSAM_SCREEN is not on (${screen || "unset"}) — nothing to verify (check:env judges the posture)`);
  process.exit(0);
}
if (provider !== "photodna") {
  console.log(`  ⊘ CHAR_CSAM_PROVIDER=${provider || "unset"} — not photodna, nothing to verify live`);
  process.exit(0);
}
if (!key) {
  FAIL("CHAR_CSAM_PROVIDER=photodna but PHOTODNA_SUBSCRIPTION_KEY is blank — every upload would be refused");
  process.exit(1);
}

// The probe: a solid synthetic image inside PhotoDNA's envelope (≥160 px,
// well under 4 MB) — the same JPEG shape the adapter sends.
const probe = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#4080c0" } })
  .jpeg({ quality: 85 })
  .toBuffer();

const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
try {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "image/jpeg", "Ocp-Apim-Subscription-Key": key },
    body: new Uint8Array(probe),
    signal: ctrl.signal,
  });
  if (res.status === 401 || res.status === 403) {
    FAIL(`PhotoDNA rejected PHOTODNA_SUBSCRIPTION_KEY (HTTP ${res.status}) — revoked/wrong key? With the screen fail-closed, every upload would be refused`);
  } else if (res.status === 429 || res.status >= 500) {
    WARN(`PhotoDNA answered HTTP ${res.status} — cannot verify (not blocking; uploads would 503 until it recovers)`);
  } else if (res.status !== 200) {
    FAIL(`PhotoDNA answered HTTP ${res.status} to the adapter's request shape — the Match URL or request format is wrong (${url})`);
  } else {
    const body = await res.json().catch(() => null);
    const code = body?.Status?.Code;
    if (typeof code !== "number" || typeof body?.IsMatch !== "boolean") {
      FAIL(`PhotoDNA returned a body the adapter does not recognise: ${JSON.stringify(body).slice(0, 200)}`);
    } else if (code !== STATUS_OK) {
      FAIL(`PhotoDNA Status ${code}: ${body.Status?.Description ?? "(no description)"} — the probe is outside the service's envelope; fix the adapter before deploying`);
    } else if (body.IsMatch !== false) {
      FAIL(`PhotoDNA reports IsMatch=${body.IsMatch} on a solid synthetic image — the account or endpoint is not behaving as the adapter expects`);
    } else {
      OK(`key authenticates; Match endpoint accepts the adapter's request (Status ${code}, IsMatch=false, TrackingId=${body.TrackingId ?? "n/a"})`);
    }
  }
} catch (e) {
  WARN(`PhotoDNA unreachable (${e.name === "AbortError" ? `timeout after ${TIMEOUT_MS} ms` : e.message}) — live check skipped (not blocking)`);
} finally {
  clearTimeout(timer);
}

if (failed) {
  console.log("\nPhotoDNA preflight FAILED — fix the credential/endpoint before deploying.\n");
  process.exit(1);
}
console.log("");
