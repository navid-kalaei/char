// Verify the edge in front of char: is the host proxied by Cloudflare, and does
// CHAR_TRUST_PROXY_HOPS match that topology?
//
//   npm run verify:edge -- --url https://your-domain
//   npm run verify:edge -- --url https://your-domain --origin 203.0.113.7   # also test bypass
//
// Run it from anywhere for the external probes; run it ON THE SERVER (or pass
// --hops) to get a verdict on the hop count, since only the server knows what the
// app is actually running with.
//
// WHY THIS EXISTS: nothing in the app exposes the client IP it resolved, so
// `docs/operations/cloudflare.md` task 0 was a by-hand comparison of two facts a
// human had to hold in their head. This closes that: it probes the live topology,
// then feeds the exact X-Forwarded-For chain that topology produces into the REAL
// `clientIp()` — the shipped function, not a copy — and asserts it returns the
// visitor rather than Cloudflare's edge.
//
// WHAT IT CANNOT DO: prove the geo-block works. That needs a request from a blocked
// jurisdiction; the VPN-free recipe (temporarily match your own IP) stays manual in
// cloudflare.md task 3. It also cannot see your Cloudflare rules — no API token is
// used, by design.

import { readFileSync } from "fs";

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? (process.argv[i + 1] ?? null) : null;
}

const url = arg("url");
const origin = arg("origin");
const hopsOverride = arg("hops");
const envFile = arg("env-file") ?? ".env.production";

if (!url) {
  console.error(`Usage: npm run verify:edge -- --url https://<domain> [--origin <ip>] [--hops <n>] [--env-file <path>]

  --url       public base URL to probe (required)
  --origin    origin server IP — tests whether the edge can be bypassed
  --hops      the CHAR_TRUST_PROXY_HOPS the app runs with, if not readable locally
  --env-file  where to read CHAR_TRUST_PROXY_HOPS from (default .env.production)`);
  process.exit(2);
}

let pass = 0;
let fail = 0;
const notes: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const base = url.replace(/\/$/, "");
console.log(`\nEdge verification → ${base}\n`);

// ── 1. Topology: is this host proxied by Cloudflare? ────────────────────────
let proxied = false;
try {
  const res = await fetch(`${base}/api/health`, { redirect: "manual" });
  const cfRay = res.headers.get("cf-ray");
  const server = res.headers.get("server") ?? "";
  proxied = Boolean(cfRay) || /cloudflare/i.test(server);
  check(`GET /api/health reachable (${res.status})`, res.status < 500, `status ${res.status}`);
  console.log(
    `  → topology: ${proxied ? "\x1b[36mPROXIED by Cloudflare\x1b[0m" : "\x1b[36mDIRECT (no CDN)\x1b[0m"}` +
      `${cfRay ? ` (cf-ray ${cfRay.slice(0, 12)}…)` : ""}`
  );
} catch (e) {
  check("GET /api/health reachable", false, e instanceof Error ? e.message : String(e));
  console.log("\n  Cannot continue without reaching the host.");
  process.exit(1);
}

// The whole point: each proxy that APPENDS to XFF is one hop.
const expectedHops = proxied ? 2 : 1;

// ── 2. What is the app actually configured with? ────────────────────────────
let actualHops: number | null = hopsOverride ? Number(hopsOverride) : null;
if (actualHops === null) {
  try {
    const m = readFileSync(envFile, "utf8").match(/^\s*CHAR_TRUST_PROXY_HOPS\s*=\s*(\d+)/m);
    if (m?.[1]) actualHops = Number(m[1]);
  } catch {
    /* not on the server */
  }
}

if (actualHops === null) {
  notes.push(
    `Could not read CHAR_TRUST_PROXY_HOPS (no ${envFile} here). Re-run ON THE SERVER, or pass --hops <n>. Expected for this topology: ${expectedHops}.`
  );
  console.log(`  \x1b[33m⊘\x1b[0m hop count not checked (see notes)`);
} else {
  check(
    `CHAR_TRUST_PROXY_HOPS=${actualHops} matches the detected topology (expected ${expectedHops})`,
    actualHops === expectedHops,
    actualHops < expectedHops
      ? "TOO LOW: the app reads the CDN edge IP as the visitor, so every visitor shares one rate-limit bucket"
      : "TOO HIGH: a client can forge X-Forwarded-For and bypass per-IP limits"
  );
}

// ── 3. Does the SHIPPED clientIp() resolve the visitor under this topology? ──
// Import after setting the env, because clientIp reads the hop count at module load.
const VISITOR = "198.51.100.77";
const CF_EDGE = "172.70.100.5";
const NGINX_APPENDED = proxied ? CF_EDGE : VISITOR;
// What a forged header turns into by the time it reaches the app: the client's
// value, then whatever each proxy appended.
const chain = proxied
  ? ["1.2.3.4", VISITOR, NGINX_APPENDED] // client-forged, CF appended visitor, nginx appended edge
  : ["1.2.3.4", NGINX_APPENDED]; // client-forged, nginx appended the real peer

process.env.CHAR_TRUST_PROXY_HOPS = String(actualHops ?? expectedHops);
const { clientIp } = await import("../src/lib/client-ip.ts");
const req = new Request("https://example.test/api/whatever", {
  headers: { "x-forwarded-for": chain.join(", ") },
});
const resolved = clientIp(req);
check(
  `clientIp() resolves the visitor (${VISITOR}) from "${chain.join(", ")}"`,
  resolved === VISITOR,
  `got ${resolved ?? "null"} — ${resolved === CF_EDGE ? "that's Cloudflare's edge, not your visitor" : "forged or wrong entry"}`
);

// The security direction: a client that stuffs EXTRA entries must not shift the answer.
const stuffed = proxied
  ? ["a", "b", "c", VISITOR, NGINX_APPENDED]
  : ["a", "b", "c", NGINX_APPENDED];
const stuffedResolved = clientIp(
  new Request("https://example.test/x", { headers: { "x-forwarded-for": stuffed.join(", ") } })
);
check(
  "a client stuffing extra X-Forwarded-For entries cannot change the resolved IP",
  stuffedResolved === VISITOR,
  `got ${stuffedResolved ?? "null"}`
);

// ── 4. Geo-block exclusions must stay reachable ─────────────────────────────
// These are the paths cloudflare.md task 2 requires excluding. We can only confirm
// they aren't blocked FROM HERE — an allowed geo. A 403 here means over-blocking.
for (const path of [
  "/api/health",
  "/api/billing/webhook/stripe",
  "/api/billing/webhook/nowpayments",
]) {
  try {
    const res = await fetch(`${base}${path}`, { method: "GET", redirect: "manual" });
    // Any non-403 is fine: the webhook legitimately rejects a GET, it just must not
    // be blocked at the edge.
    check(`${path} is not edge-blocked (${res.status})`, res.status !== 403, `status ${res.status}`);
  } catch (e) {
    check(`${path} is not edge-blocked`, false, e instanceof Error ? e.message : String(e));
  }
}

// ── 5. Can the edge be bypassed at the origin? ──────────────────────────────
if (origin) {
  // Node's fetch can't pin a hostname to an IP (no --resolve equivalent), and
  // faking it with a Host header wouldn't survive TLS SNI. Hand off the one-liner
  // rather than pretend to test it.
  const host = new URL(base).host;
  console.log(`  \x1b[33m⊘\x1b[0m origin bypass — run the curl in the notes`);
  notes.push(
    `Origin bypass, run this yourself:\n      curl -sI --resolve ${host}:443:${origin} https://${host}/api/health\n      A CONNECTION FAILURE is the PASS (origin only accepts Cloudflare). A 200 means anyone who learns ${origin} can skip the geo-block entirely.`
  );
} else {
  notes.push(
    "Pass --origin <server-ip> to get the origin-bypass curl recipe (an edge geo-block is bypassable via a reachable origin IP)."
  );
}

// ── What this script structurally cannot check ──────────────────────────────
notes.push(
  "NOT covered: that the geo rule actually blocks the UK / US states. That needs a request from a blocked jurisdiction — use the temporary self-IP recipe in docs/operations/cloudflare.md task 3."
);

if (notes.length) {
  console.log("\nNotes:");
  for (const n of notes) console.log(`  • ${n}`);
}
console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m`);
if (fail > 0) process.exitCode = 1;
