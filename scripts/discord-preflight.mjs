// Live Discord preflight — proves the billing alert channel actually accepts a
// post before a deploy ships. check-env.mjs proves the STRING is a well-formed
// webhook URL; this proves the webhook still EXISTS (a deleted channel or a
// rotated token is a 404/401 here, not a money alert nobody ever receives).
//
// It POSTs a real one-line ping, deliberately: the whole point of
// margin-integrity-plan P0 is that delivery to a human has never been observed
// end-to-end, and a message in the channel is the only thing that proves it.
//
// Failure semantics (the project rule: block on PROVEN misconfig, warn on
// cannot-verify):
//   401/403/404      → the webhook is gone/rotated  → exit 1, BLOCKS the deploy
//   429 / 5xx / network → Discord having a bad minute → warn, exit 0
// A Discord outage must never stop us deploying a security fix.
//
// Usage: node scripts/discord-preflight.mjs [envfile]   (default .env.production;
// a *.enc path is decrypted via sops). Run by deploy.sh right after check:env.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const path = process.argv[2] ?? ".env.production";

function parseEnv(raw) {
  const out = {};
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

let raw;
try {
  raw = path.endsWith(".enc")
    ? execFileSync("sops", ["-d", "--input-type", "dotenv", "--output-type", "dotenv", path], { encoding: "utf8" })
    : readFileSync(path, "utf8");
} catch (e) {
  console.error(`✗ cannot read/decrypt ${path}: ${e.message}`);
  process.exit(1);
}
const env = parseEnv(raw);

const hook = env.DISCORD_BILLING_WEBHOOK_URL ?? "";
const charEnv = env.CHAR_ENV ?? "";
const sha = process.env.GIT_SHA ?? "unknown";

console.log(`\nDiscord billing-alert preflight — ${path} (CHAR_ENV=${charEnv || "unset"})`);

// Required-ness is check-env.mjs's job (it ERRORS on a blank value in a
// production env file). Here an unset hook is simply nothing to verify.
if (!hook) {
  console.log("  ⊘ DISCORD_BILLING_WEBHOOK_URL not set — nothing to ping (check:env owns whether that is allowed)");
  process.exit(0);
}

let res;
try {
  res = await fetch(hook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      content: `🚀 **[${charEnv || "dev"}] deploy preflight** — billing alert channel is live (${sha})`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
} catch (e) {
  console.log(`  ⚠ Discord unreachable (${e.message}) — cannot verify (not blocking)`);
  process.exit(0);
}

if (res.status === 401 || res.status === 403 || res.status === 404) {
  console.log(
    `  ✗ Discord rejected the webhook (${res.status}) — it was DELETED or its token rotated. Every payment anomaly would post into the void.`
  );
  console.log("\n✗ Discord preflight FAILED — recreate the channel webhook and update the env (npm run env:edit)");
  process.exit(1);
}
if (!res.ok) {
  // 429 (rate limited) and 5xx are Discord's problem, not ours.
  console.log(`  ⚠ Discord answered ${res.status} — cannot verify (not blocking)`);
  process.exit(0);
}
console.log(`  ✓ webhook accepted the ping (${res.status}) — check the channel for the message`);
console.log("\n✓ Discord preflight passed");
process.exit(0);
