// Seed helper for the NIGHTLY billing e2e workflow (.github/workflows/nightly.yml).
// The HTTP/e2e billing suites (billing-tests.mjs, billing-e2e-audit.mjs) need a
// booted server, an ADMIN account, managed inference enabled, and a character
// owned by that admin. This script provisions exactly that against an already-
// running server + Postgres, then prints the env the suites consume (appending
// to $GITHUB_ENV when present so later workflow steps inherit it).
//
//   CHAR_BASE=http://localhost:3199 DATABASE_URL=… node scripts/billing-nightly-seed.mjs
//
// Idempotent-ish: signs up the admin (first signup is auto-admin per auth.ts) and
// also force-promotes via SQL so it works even if the user already existed.

import { appendFileSync } from "node:fs";
import pg from "pg";

const BASE = process.env.CHAR_BASE ?? "http://localhost:3199";
const EMAIL = process.env.CHAR_ADMIN_EMAIL ?? "billing-admin@local.dev";
const PASSWORD = process.env.CHAR_ADMIN_PASSWORD ?? "password12345";

function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) { const first = c.split(";")[0]; jar.set(first.split("=")[0], first); }
  return [...jar.values()].join("; ");
}

async function signIn(email, password, name) {
  await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password, name }),
  }).catch(() => {});
  const signin = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!signin.ok) throw new Error(`sign-in failed: ${signin.status} ${await signin.text()}`);
  let cookie = cookiesFrom(signin);
  return async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = BASE;
    const r = await fetch(`${BASE}${path}`, { ...opts, headers });
    cookie = cookiesFrom(r, cookie);
    return r;
  };
}

async function promoteToAdmin(email) {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL required to promote admin");
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [email]);
  } finally {
    await pool.end().catch(() => {});
  }
}

async function main() {
  // First signup is auto-admin (auth.ts); promote via SQL too so this is robust
  // even if the row already exists from a prior run.
  await signIn(EMAIL, PASSWORD, "Billing Admin");
  await promoteToAdmin(EMAIL);
  // Re-sign-in so the session carries role=admin.
  const f = await signIn(EMAIL, PASSWORD, "Billing Admin");
  const session = await (await f("/api/auth/get-session")).json().catch(() => ({}));
  if (session?.user?.role !== "admin") throw new Error(`admin promotion failed (role=${session?.user?.role})`);

  // Enable managed (metered) inference AND point the connection at a catalog
  // model — otherwise the connection defaults to "openrouter" (BYOK), the audit's
  // managed turns wouldn't meter, and its precondition probe would skip the run.
  // The connection is replaced wholesale; zod fills the rest from defaults.
  await f("/api/settings", {
    method: "PUT", // /api/settings is PUT-only (POST → 405)
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      managedInferenceEnabled: true,
      connection: { source: "char", model: process.env.CHAR_TEST_MODEL ?? "char-prime", maxTokens: 512 },
    }),
  });

  // Create a character owned by the admin (the audit chats with it as admin).
  const form = new FormData();
  form.append("payload", JSON.stringify({ name: "Billing Nightly Char", firstMessage: "Hello." }));
  const created = await f("/api/characters/create", { method: "POST", body: form });
  const body = await created.json().catch(() => ({}));
  const characterId = body.characterId;
  if (!created.ok || typeof characterId !== "string") {
    throw new Error(`character create failed: ${created.status} ${JSON.stringify(body)}`);
  }

  const out = [
    `CHAR_ADMIN_EMAIL=${EMAIL}`,
    `CHAR_ADMIN_PASSWORD=${PASSWORD}`,
    `CHAR_TEST_CHARACTER_ID=${characterId}`,
  ];
  console.log("seeded billing nightly fixtures:");
  for (const line of out) console.log(`  ${line}`);
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, out.join("\n") + "\n");
}

main().catch((e) => {
  console.error("billing nightly seed failed:", e);
  process.exit(1);
});
