// Live Stripe preflight — verifies an env file's Stripe config against
// Stripe's REAL API before a deploy ships it. check-env.mjs proves the FILE is
// well-formed; this proves the values actually WORK:
//
//   1. The secret key authenticates (a rolled/revoked key is a 401 here, not a
//      dead payment page in prod), and its live/test mode matches CHAR_ENV.
//   2. A webhook endpoint exists for THIS env's BETTER_AUTH_URL and subscribes
//      to every event type dispatchStripeEvent handles — the list is parsed
//      from src/lib/billing/stripe.ts's own `case` labels, so a new handler
//      automatically becomes a required event (no second list to update; the
//      human-readable checklist is docs/operations/stripe-webhooks.md).
//
// Failure semantics: PROVEN misconfiguration (bad key, wrong-account pair,
// missing endpoint/events) exits 1 and blocks the deploy; CANNOT-VERIFY
// (Stripe unreachable, network flake) warns and exits 0 — a Stripe outage
// must not block deploying unrelated fixes.
//
// The one thing this CANNOT check is whether STRIPE_WEBHOOK_SECRET matches the
// endpoint's signing secret — Stripe never returns it. Verify that half
// post-deploy: `stripe trigger checkout.session.expired`, then confirm the
// event's pending_webhooks drains to 0 (stripe-webhooks.md §verify).
//
// Usage: node scripts/stripe-preflight.mjs [envfile]   (default .env.production;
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

let failed = false;
const OK = (m) => console.log(`  ✓ ${m}`);
const WARN = (m) => console.log(`  ⚠ ${m}`);
const FAIL = (m) => { failed = true; console.log(`  ✗ ${m}`); };

const sk = env.STRIPE_SECRET_KEY ?? "";
const charEnv = env.CHAR_ENV ?? "";

console.log(`\nStripe preflight — ${path} (CHAR_ENV=${charEnv || "unset"})`);

if (!sk) {
  console.log("  ⊘ STRIPE_SECRET_KEY not set — BYOK-only instance, nothing to verify");
  process.exit(0);
}

async function stripeGet(pathname) {
  const res = await fetch(`https://api.stripe.com${pathname}`, {
    headers: { Authorization: `Bearer ${sk}` },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

// ── 1. the secret key authenticates, in the right mode ───────────────────────
let reachable = true;
try {
  const { status, body } = await stripeGet("/v1/balance");
  if (status === 401) {
    FAIL("STRIPE_SECRET_KEY rejected by Stripe (401) — revoked/rolled key? Payments would be down");
  } else if (status !== 200) {
    WARN(`Stripe answered ${status} to the key check — cannot verify (not blocking)`);
    reachable = false;
  } else {
    OK(`secret key authenticates (livemode=${body.livemode})`);
    if (charEnv === "production" && body.livemode !== true)
      FAIL("CHAR_ENV=production but the key is TEST-mode — real users could not pay");
    if (charEnv === "staging" && body.livemode === true)
      FAIL("CHAR_ENV=staging but the key is LIVE-mode — staging tests would move real money");
  }
} catch (e) {
  WARN(`Stripe unreachable (${e.message}) — live checks skipped (not blocking)`);
  reachable = false;
}

// ── 2. the webhook endpoint exists and covers every handled event ────────────
// Required events = the case labels of dispatchStripeEvent — the code itself
// is the source of truth for what must be subscribed.
const REQUIRED = [
  ...readFileSync(new URL("../src/lib/billing/stripe.ts", import.meta.url), "utf8")
    .matchAll(/^\s*case "([a-z_]+(?:\.[a-z_]+)+)":/gm),
].map((m) => m[1]);
if (REQUIRED.length === 0) {
  FAIL("could not parse any event types out of src/lib/billing/stripe.ts — preflight needs updating");
}

const appUrl = (env.BETTER_AUTH_URL ?? "").replace(/\/$/, "");
if (!reachable) {
  // already warned above
} else if (charEnv !== "production" && charEnv !== "staging") {
  console.log("  ⊘ CHAR_ENV is not staging/production — endpoint check skipped (dev uses `stripe listen`)");
} else if (!appUrl) {
  WARN("BETTER_AUTH_URL not set — cannot locate this env's webhook endpoint");
} else {
  try {
    const { status, body } = await stripeGet("/v1/webhook_endpoints?limit=100");
    if (status !== 200) {
      WARN(`webhook endpoint list returned ${status} — cannot verify (not blocking)`);
    } else {
      const wanted = `${appUrl}/api/billing/webhook/stripe`;
      const ep = (body.data ?? []).find((e) => e.url === wanted && e.status === "enabled");
      if (!ep) {
        FAIL(`no ENABLED webhook endpoint for ${wanted} on this Stripe account/mode — top-ups would never credit`);
      } else {
        const events = ep.enabled_events ?? [];
        const missing = events.includes("*") ? [] : REQUIRED.filter((t) => !events.includes(t));
        if (missing.length > 0) {
          FAIL(`webhook endpoint ${ep.id} is missing handled events (dead code until subscribed): ${missing.join(", ")}`);
        } else {
          OK(`webhook endpoint ${ep.id} covers all ${REQUIRED.length} handled events`);
        }
      }
    }
  } catch (e) {
    WARN(`webhook endpoint check failed (${e.message}) — cannot verify (not blocking)`);
  }
}

console.log(
  failed
    ? "\n✗ Stripe preflight FAILED — fix the above before deploying (docs/operations/stripe-webhooks.md)"
    : "\n✓ Stripe preflight passed (signing secret still needs the post-deploy trigger check — stripe-webhooks.md §verify)"
);
process.exit(failed ? 1 : 0);
