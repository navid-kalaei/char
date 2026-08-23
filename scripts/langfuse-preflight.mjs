// Live Langfuse preflight — when CHAR_PROMPT_PLATFORM=langfuse, prove the
// trace platform actually AUTHENTICATES before a deploy ships. check-env.mjs
// proves the trio (LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY) is filled; the adapter
// (src/lib/prompts/platform.ts) never throws, so wrong keys otherwise become a
// silent reportError no-op on every trace, forever.
//
// Self-hosted posture (owner call 2026-08-22, same as glitchtip-preflight):
// ANY provable failure — bad platform value, missing keys, rejected creds,
// unreachable host — exits 1 and blocks the deploy. One carve-out: prod's
// LANGFUSE_HOST is the docker-internal origin (http://langfuse-web:3000 on
// char_internal, NO published host port — see docker-compose.langfuse.prod.yml),
// which this host-side script cannot reach. There the boot gate
// (verifyTracePlatformAtBoot, src/lib/observability-gate.ts) is the authority:
// it probes the same endpoint IN-network and refuses the boot, which fails the
// deploy at step 7 (health wait). We note that and pass.
//
// Usage: node scripts/langfuse-preflight.mjs [envfile]   (default
// .env.production; *.enc decrypted via sops). Run by deploy.sh step 2/8.

import { readEnvFile } from "./lib/env-file.mjs";

const path = process.argv[2] ?? ".env.production";

let env;
try {
  env = readEnvFile(path);
} catch (e) {
  console.error(`✗ cannot read/decrypt ${path}: ${e.message}`);
  process.exit(1);
}

const kind = (env.CHAR_PROMPT_PLATFORM ?? "").trim().toLowerCase();
console.log(`\nLangfuse preflight — ${path} (CHAR_PROMPT_PLATFORM=${kind || "unset"})`);

if (kind === "" || kind === "fake") {
  console.log("  ⊘ trace platform off — nothing to verify");
  process.exit(0);
}
if (kind !== "langfuse") {
  console.log(`  ✗ invalid CHAR_PROMPT_PLATFORM="${kind}" — the boot gate refuses this outright`);
  process.exit(1);
}

const host = (env.LANGFUSE_HOST ?? "").trim().replace(/\/+$/, "");
const pk = (env.LANGFUSE_PUBLIC_KEY ?? "").trim();
const sk = (env.LANGFUSE_SECRET_KEY ?? "").trim();
const missing = [
  ["LANGFUSE_HOST", host],
  ["LANGFUSE_PUBLIC_KEY", pk],
  ["LANGFUSE_SECRET_KEY", sk],
].filter(([, v]) => !v).map(([k]) => k);
if (missing.length) {
  console.log(`  ✗ ${missing.join(", ")} blank/missing — the adapter would silently no-op every trace (check:env blocks this too)`);
  process.exit(1);
}

// Host-side reachability mapping (the glitchtip-preflight pattern):
//   host.docker.internal[:port] → 127.0.0.1:<same port> (that IS this host)
//   langfuse-web[:port]         → unreachable from the host (no published port);
//                                 defer to the in-network boot gate.
const hostname = host.replace(/^https?:\/\//, "").replace(/:\d+$/, "");
let origin = host;
if (hostname === "host.docker.internal") {
  origin = host.replace("host.docker.internal", "127.0.0.1");
} else if (hostname === "langfuse-web") {
  console.log("  ⊘ LANGFUSE_HOST is the docker-internal origin (no published host port) — the BOOT GATE verifies it in-network; a bad config still fails the deploy at step 7 (health wait)");
  process.exit(0);
}

let res;
try {
  res = await fetch(`${origin}/api/public/projects`, {
    headers: { authorization: `Basic ${Buffer.from(`${pk}:${sk}`).toString("base64")}` },
    signal: AbortSignal.timeout(15_000),
  });
} catch (e) {
  console.log(`  ✗ Langfuse UNREACHABLE at ${origin} (${e.message}) — the boot gate would refuse to start; deploy blocked`);
  process.exit(1);
}

if (res.status === 401 || res.status === 403) {
  console.log(`  ✗ Langfuse REJECTED the keys (HTTP ${res.status}) — every trace would silently no-op`);
  process.exit(1);
}
if (!res.ok) {
  console.log(`  ✗ Langfuse answered HTTP ${res.status} — trace platform not healthy; deploy blocked`);
  process.exit(1);
}
console.log(`  ✓ keys authenticate against ${origin}`);
console.log("\n✓ Langfuse preflight passed");
