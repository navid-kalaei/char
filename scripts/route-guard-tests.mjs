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
//   2. Every route handler authenticates SOMEHOW — anywhere under src/app, not
//      just api/ (a Route Handler can live outside it; /img/[hash] does). Any route.ts that exports a
//      handler must reference one of the sanctioned auth entry points
//      (`withUser`, `withAdmin`, or `getSession`) — unless it's in the explicit
//      PUBLIC_ALLOWLIST below. A new route that forgets auth entirely fails here
//      instead of shipping an open endpoint.
//
// Background: docs/architecture/auth.md §12 (security invariants for new routes).

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// Every route handler, not just src/app/api — a Route Handler can live anywhere
// under app/ (e.g. /img/[hash], the image-serving choke point), and one outside
// api/ is exactly the kind that would otherwise ship unguarded.
const APP_DIR = "src/app";

// Genuinely public / self-authenticating routes. Adding to this list is a
// deliberate "this endpoint is intentionally reachable without a session"
// decision — these must do their own verification (signature, etc.) and the
// path must also be allowed in src/proxy.ts (PUBLIC_PATHS / isPublic).
const PUBLIC_ALLOWLIST = [
  "api/auth/[...all]/route.ts", // Better Auth endpoints — handle their own auth
  "api/health/route.ts", // liveness probe, no sensitive data
  "api/public-avatars/[cardId]/route.ts", // public character avatars
  "api/public-avatars/personas/[id]/[seq]/route.ts", // published-persona version avatars (self-authorizing per row)
  "api/discover/search/route.ts", // Discover search over the live public catalog: read-only, zod'd, rate-limited; session only adds saved/resume
  "api/billing/webhook/stripe/route.ts", // server-to-server; Stripe signature-verified
  "api/billing/webhook/nowpayments/route.ts", // server-to-server; NOWPayments HMAC-verified + GET cross-check
  "og/[kind]/[id]/route.tsx", // OG link-preview cards; scrapers carry no cookie, removed subjects 404
  "app-icon/[variant]/route.tsx", // the manifest's install icons; static brand art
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
    // route.tsx too: an ImageResponse handler is JSX (og/[kind]/[id] went
    // unscanned until 2026-10-06).
    else if (entry === "route.ts" || entry === "route.tsx") out.push(full);
  }
  return out;
}

// Strip `//` line and `/* */` block comments while leaving string/template
// literals INTACT — the authz scan (invariant 3) keys off the `"admin"` string
// literal, so strings must survive, but a `role === "admin"` mention inside a
// COMMENT is documentation, not an authorization branch, and must not trip the
// guard (it did: message-roles.ts's "this is NOT the admin role" note). Passing
// strings through verbatim means this can only remove false positives, never
// hide a real code-level violation.
function stripComments(src) {
  let out = "";
  for (let i = 0; i < src.length; ) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && d === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i += 2; continue; }
    if (c === '"' || c === "'" || c === "`") {
      const q = c; out += c; i++;
      while (i < src.length) {
        out += src[i];
        if (src[i] === "\\") { out += src[i + 1] ?? ""; i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    out += c; i++;
  }
  return out;
}

const HANDLER_RE = /export\s+(?:const|async\s+function)\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
// Admin handlers must read `export const GET = withAdmin(` (the const-assignment
// form). Anything else exporting a handler in an admin route is a violation.
const ADMIN_OK_RE = /export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*=\s*withAdmin\s*\(/;
const ADMIN_HANDLER_RE = /export\s+(?:const|async\s+function)\s+(GET|POST|PUT|PATCH|DELETE)\b/g;

const routes = walk(APP_DIR);
console.log(`\nRoute auth-guard — scanning ${routes.length} route.ts(x) files\n`);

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

// ── Invariant 3: no raw `role === "admin"` authorization in server logic ──────
// withAdmin/requireAdmin enforce the admin 2FA requirement; a raw role check in a
// withUser/getSession route does NOT, so it lets an un-enrolled admin keep admin
// powers. Server-side admin branches must use isActiveAdmin()/withAdmin()/
// requireAdmin() from current-user.ts (the sanctioned definer). Cosmetic role
// checks for UI rendering (which front server-gated actions) live in layouts/
// pages/components and are out of scope here — this scans authorization code only.
const ROLE_ADMIN_RE = /\brole\b[^=!<>\n]*[=!]==?\s*["']admin["']|["']admin["']\s*[=!]==?[^=!<>\n]*\brole\b/;
const AUTHZ_DIRS = ["src/app/api", "src/lib"];
function walkTs(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkTs(full));
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(full);
  }
  return out;
}
const SANCTIONED = "src/lib/auth/current-user.ts"; // the only place role==="admin" may live
let authzScanned = 0;
const rawRoleViolations = [];
for (const dir of AUTHZ_DIRS) {
  for (const file of walkTs(dir)) {
    const rel = file.replace(/\\/g, "/");
    if (rel.endsWith(SANCTIONED)) continue;
    authzScanned++;
    // Scan CODE only — a `role === "admin"` in a comment is documentation.
    if (ROLE_ADMIN_RE.test(stripComments(readFileSync(file, "utf8")))) rawRoleViolations.push(rel);
  }
}
check(
  `no raw role==="admin" in server logic (${authzScanned} api+lib files) — use isActiveAdmin/withAdmin`,
  rawRoleViolations.length === 0,
  `raw admin role check bypasses the 2FA gate in: ${rawRoleViolations.join(", ")}`,
);

// ── 3. No `loading.tsx` above a page that redirects or 404s ─────────────────
// A `loading.tsx` wraps its whole subtree in Suspense, so the response starts
// streaming BEFORE the page body runs — and Next can then no longer answer with
// a real status. `notFound()` degrades to an HTTP 200 carrying the not-found UI
// and `redirect()` to a 200 + client-side navigation, which breaks crawlers,
// link checkers, the no-oracle contract (a 404 that isn't a 404) and every HTTP
// assertion a suite makes about the page.
//
// This has bitten three times: `admin/loading.tsx` turned every admin
// notFound() into a 200 (deleted, auth.md §13); `studio/[characterRef]/` and
// `ideas/[ideaRef]/cast/` did the same to their whole subtrees — found by
// test:canonical-parent, which could not get a 307/308 out of the studio at all.
//
// The rule is page-centric on purpose: a loading.tsx three segments up is just
// as fatal as a sibling one, and the fix is always the same — delete it, or
// move the redirect into a LAYOUT (which runs before streaming starts).
const NAV_RE = /\b(?:notFound|redirect|permanentRedirect|forbidden|unauthorized)\s*\(/;
// Deliberate exceptions, allowlisted as exact `loading.tsx shadows page.tsx`
// PAIRS rather than by directory: a future sibling page under the same
// loading.tsx is then still caught. The only sanctioned reason is a page whose
// ONLY navigation call is the `redirect("/login")` defence-in-depth backstop —
// unreachable in practice (proxy.ts bounces cookie-less visitors and the route
// group's layout gates before the page runs), so its degradation to a 200
// cannot be observed. A page that can `notFound()` never belongs here: that IS
// observable, and a 200 carrying not-found UI is a lie about the resource.
//
// To keep a route-level skeleton on an INDEX whose siblings can 404, move the
// index into an `(index)` route group and put loading.tsx there — the shape
// `chats/(index)/` and `(public)/(discover)/` already use. `characters`,
// `personas` and `lorebooks` were converted that way and kept their skeletons;
// `test:canonical-parent` pins both directions (the index streams `aria-busy`,
// the `[id]` sibling 404s and carries no fallback).
//
// `ideas` was NOT converted, deliberately: its index is a SYNC server component
// wrapping a "use client" child that fetches for itself, so it can never
// suspend and a loading.tsx there would be a file that never renders. Its old
// one was not the index's skeleton at all — it only ever painted over the
// `[ideaRef]` pages, in the index's shape, while breaking their 404.
//
// Still unconverted: `ideas/[ideaRef]/cast`. A group cannot help there — the
// pages UNDER that boundary are the ones that 404 — so restoring its skeleton
// means an in-page <Suspense> around the data, placed after the redirect/404
// decisions run (vercel-react-best-practices: async-suspense-boundaries).
const LOADING_ALLOWLIST = [
  "src/app/(app)/settings/loading.tsx shadows src/app/(app)/settings/page.tsx",
  "src/app/(app)/settings/loading.tsx shadows src/app/(app)/settings/account/page.tsx",
  "src/app/(app)/settings/loading.tsx shadows src/app/(app)/settings/billing/page.tsx",
  "src/app/chats/(index)/import/loading.tsx shadows src/app/chats/(index)/import/page.tsx",
  // The four `(index)` groups exist precisely SO their skeleton stops covering
  // the sibling `[id]`/`[ideaRef]` pages that can 404. What is left inside each
  // group is the index page itself, and only `characters` has a navigation call
  // there at all — the same unreachable `redirect("/login")` backstop as above.
  "src/app/(app)/characters/(index)/loading.tsx shadows src/app/(app)/characters/(index)/page.tsx",
];

function walkPages(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walkPages(full, out);
    else if (entry === "page.tsx") out.push(full);
  }
  return out;
}

const shadowed = [];
let pagesScanned = 0;
for (const page of walkPages(APP_DIR)) {
  const rel = page.replace(/\\/g, "/");
  pagesScanned++;
  if (!NAV_RE.test(stripComments(readFileSync(page, "utf8")))) continue;
  // Walk up to src/app looking for a loading.tsx in any ancestor (or sibling).
  for (let dir = path.dirname(page); dir.startsWith(APP_DIR); dir = path.dirname(dir)) {
    const loading = path.join(dir, "loading.tsx");
    const loadingRel = loading.replace(/\\/g, "/");
    let exists = false;
    try {
      exists = statSync(loading).isFile();
    } catch {
      /* no loading.tsx here */
    }
    if (exists) {
      const pair = `${loadingRel} shadows ${rel}`;
      if (!LOADING_ALLOWLIST.includes(pair)) shadowed.push(pair);
      break;
    }
  }
}
check(
  `no loading.tsx above a redirecting/404ing page (${pagesScanned} page.tsx files)`,
  shadowed.length === 0,
  `Suspense boundary turns the page's status into a 200: ${shadowed.join("; ")}`,
);

console.log(
  `${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m`,
);
if (fail > 0) {
  console.log("\nViolations:");
  for (const f of failures) console.log(`  \x1b[31m✗\x1b[0m ${f}`);
  process.exitCode = 1;
}
