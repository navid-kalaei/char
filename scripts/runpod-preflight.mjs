#!/usr/bin/env node
// Live Runpod preflight — the deploy-time twin of scripts/novita-preflight.mjs
// for the ComfyUI serverless endpoint behind the image catalog's runpod rows
// (docs/roadmap/engineering/runpod-image-generation.md §3.2). check:catalog
// already proved the key and endpoint id are well-formed; this proves they are
// LIVE, read-only, against the endpoint's /health:
//
//   401/403         → the key is revoked/rotated          → exit 1, BLOCKS the deploy
//   404             → the endpoint id no longer exists    → exit 1, BLOCKS the deploy
//   unhealthy>0     → workers crash-looping (image/volume) → loud warn (a live job proves more)
//   network/5xx/429 → Runpod having a bad minute          → warn, exit 0
//
// A vendor outage must never stop us shipping a security fix; a proven
// misconfiguration on our side must never ship. Usage:
//   node scripts/runpod-preflight.mjs [path/to/image-models.yaml]

import { readFileSync } from "node:fs";
import yaml from "js-yaml";

const path = process.argv[2] ?? "data/image-models.yaml";
const BASE = process.env.RUNPOD_API_BASE || "https://api.runpod.ai/v2";

let cfg;
try {
  cfg = yaml.load(readFileSync(path, "utf8"));
} catch (e) {
  console.error(`✗ cannot read/parse ${path}: ${e.message}`);
  process.exit(1);
}

const key = cfg?.credentials?.runpod;
const rows = (Array.isArray(cfg?.catalog) ? cfg.catalog : []).filter(
  (m) => m && m.enabled && m.backend && m.backend.provider === "runpod",
);
if (rows.length === 0) {
  console.log("⊘ no enabled runpod rows in the image catalog — nothing to verify");
  process.exit(0);
}
if (typeof key !== "string" || !key.trim()) {
  console.log("⊘ no credentials.runpod in the catalog — nothing to verify (check:catalog owns filled-ness)");
  process.exit(0);
}

const endpoints = [...new Set(rows.map((m) => String(m.backend.endpointId)))];
let blocked = false;
for (const id of endpoints) {
  let res;
  try {
    res = await fetch(`${BASE}/${id}/health`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    console.warn(`⚠ runpod preflight: ${id}/health unreachable (${e.message}) — vendor outage doctrine: not blocking`);
    continue;
  }
  if (res.status === 401 || res.status === 403) {
    console.error(`✗ runpod preflight: ${res.status} from ${id}/health — credentials.runpod is revoked/rotated.`);
    console.error(`  Fix: 'npm run catalog:edit -- data/image-models.<env>.enc.yaml' with a key from console.runpod.io/user/settings`);
    blocked = true;
    continue;
  }
  if (res.status === 404) {
    console.error(`✗ runpod preflight: endpoint ${id} does not exist (404) — the catalog rows point at a deleted endpoint.`);
    blocked = true;
    continue;
  }
  if (!res.ok) {
    console.warn(`⚠ runpod preflight: ${id}/health → ${res.status} — vendor outage doctrine: not blocking`);
    continue;
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* a 2xx with an odd body is still "reachable" */
  }
  const w = body?.workers ?? {};
  const j = body?.jobs ?? {};
  if ((w.unhealthy ?? 0) > 0) {
    console.warn(
      `⚠ runpod preflight: ${id} has ${w.unhealthy} UNHEALTHY worker(s) — a crash-looping container (image pull / volume). Renders will queue. Inspect with 'runpodctl serverless logs ${id}'.`,
    );
  }
  console.log(
    `✓ runpod preflight: ${id} reachable — workers idle=${w.idle ?? 0} ready=${w.ready ?? 0} running=${w.running ?? 0} throttled=${w.throttled ?? 0} · jobs queued=${j.inQueue ?? 0} failed=${j.failed ?? 0}`,
  );
}
process.exit(blocked ? 1 : 0);
