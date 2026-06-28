// Static guard test: keep the auth/2FA model from rotting as routes are added.
//
//   npm run test:route-guard
//
// Two invariants, enforced by reading the route files (no server needed):
//
//   1. ADMIN routes are admin-gated. Every handler exported from
//      src/app/api/admin/**/route.ts must be wrapped in `withAdmin(...)`.
//      withAdmin is also where the admin 2FA requirement is enforced, so a
//      hand-rolled role check (or a bare handler) would silently skip both the
//      role gate AND the 2FA gate. This is the privilege-escalation backstop.
//
//   2. Every API route authenticates SOMEHOW. Any route.ts that exports a
//      handler must reference one of the sanctioned auth entry points
//      (`withUser`, `withAdmin`, or `getSession`) — unless it's in the explicit
//      PUBLIC_ALLOWLIST below. A new route that forgets auth entirely fails here
//      instead of shipping an open endpoint.
//
// Background: docs/architecture/auth.md §12 (security invariants for new routes).

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const API_DIR = "src/app/api";

// Genuinely public / self-authenticating routes. Adding to this list is a
// deliberate "this endpoint is intentionally reachable without a session"
// decision — these must do their own verification (signature, etc.) and the
// path must also be allowed in src/proxy.ts (PUBLIC_PATHS / isPublic).
const PUBLIC_ALLOWLIST = [
  "api/auth/[...all]/route.ts", // Better Auth endpoints — handle their own auth
  "api/health/route.ts", // liveness probe, no sensitive data
  "api/public-avatar/[id]/route.ts", // public character avatars
  "api/billing/webhook/stripe/route.ts", // server-to-server; Stripe signature-verified
];

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
  } else {
    fail++;
    failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry === "route.ts") out.push(full);
  }
  return out;
}

const HANDLER_RE = /export\s+(?:const|async\s+function)\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
// Admin handlers must read `export const GET = withAdmin(` (the const-assignment
// form). Anything else exporting a handler in an admin route is a violation.
const ADMIN_OK_RE = /export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*=\s*withAdmin\s*\(/;
const ADMIN_HANDLER_RE = /export\s+(?:const|async\s+function)\s+(GET|POST|PUT|PATCH|DELETE)\b/g;

const routes = walk(API_DIR);
console.log(`\nRoute auth-guard — scanning ${routes.length} route.ts files\n`);

for (const file of routes) {
  const rel = file.split(`${path.sep}app${path.sep}`).pop().replace(/\\/g, "/"); // api/...
  const src = readFileSync(file, "utf8");

  const handlers = [...src.matchAll(HANDLER_RE)].map((m) => m[1]);
  const destructured = /export\s+const\s+\{[^}]*\b(GET|POST|PUT|PATCH|DELETE)\b/.test(src);
  const hasHandlers = handlers.length > 0 || destructured;
  if (!hasHandlers) continue; // not a handler module (e.g. config-only)

  const isAdmin = rel.startsWith("api/admin/");
  const isAllowlisted = PUBLIC_ALLOWLIST.some((p) => rel.endsWith(p));

  if (isAdmin) {
    // Every admin handler must be `= withAdmin(...)`.
    const adminHandlers = [...src.matchAll(ADMIN_HANDLER_RE)].map((m) => m[1]);
    for (const method of adminHandlers) {
      const methodOk = new RegExp(
        `export\\s+const\\s+${method}\\s*=\\s*withAdmin\\s*\\(`,
      ).test(src);
      check(`admin ${rel} ${method} wrapped in withAdmin`, methodOk, "use withAdmin(...)");
    }
    // Belt-and-suspenders: at least one withAdmin present.
    check(`admin ${rel} uses withAdmin`, ADMIN_OK_RE.test(src), "no withAdmin found");
    continue;
  }

  if (isAllowlisted) {
    pass++; // intentionally public — skip the auth-reference requirement
    continue;
  }

  const authed = /\bwithUser\s*\(|\bwithAdmin\s*\(|\bgetSession\s*\(/.test(src);
  check(
    `${rel} references an auth check`,
    authed,
    "no withUser/withAdmin/getSession — add the guard, or allowlist if truly public (and update src/proxy.ts)",
  );
}

console.log(
  `${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m`,
);
if (fail > 0) {
  console.log("\nViolations:");
  for (const f of failures) console.log(`  \x1b[31m✗\x1b[0m ${f}`);
  process.exitCode = 1;
}
