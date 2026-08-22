// HTTP ROUTE-CONTRACT smoke for the two API families that had no live coverage
// (url-redesign-backlog #7): the creator tree `/api/ideas/*` (14 handlers) and
// the admin catalog/prompt doors (`/api/admin/models` + `/health` + `/reload`,
// `/api/admin/prompts/[task]` + `/runs`).
//
// WHAT THIS IS. `test:creator-store` / `test:creator-build` / `test:prompt-admin`
// already cover the BEHAVIOUR at the store layer, and they do it far better than
// an HTTP suite could — a real build needs a fake inference seam, a fake image
// roster and a temp catalog. What a store test structurally cannot catch is the
// wiring: a route file that moved, a method that is no longer exported, a path
// param that stopped parsing, an auth wrapper that fell off. That is this file's
// whole job, and it needs no money, no LLM and no fixtures beyond an account.
//
// The three probes, per handler:
//   1. NO COOKIE → 401. This is `proxy.ts` answering, not the handler — which is
//      exactly what makes it worth pinning: it proves none of these paths drifted
//      into PUBLIC_PATHS. (It says nothing about the file, hence probe 2.)
//   2. WRONG METHOD, signed in → 405. Next answers 405 only when the route file
//      exists and does not export that verb; a file that MOVED answers 404. This
//      is the probe that catches a rename. It must carry a session, or proxy.ts
//      401s it before Next route-matches at all.
//   3. SIGNED IN, well-formed but unknown refs → 404 (never 500). Proves every
//      path param still parses and reaches its userId-scoped resolver: rename
//      the `[ideaRef]` folder and the handler reads `undefined`, which throws
//      inside decodeURIComponent and surfaces as a 500, not a 404.
// Plus the real gates that cost nothing to reach: §10 A10 no-oracle on the ideas
// tree (a foreign ref is byte-identical to an absent one), the zero-balance 402
// on the two money doors, and the full admin gate matrix (anon / plain user /
// admin without 2FA / admin with 2FA) on all five admin doors.
//
// NOTHING here mutates shared state: the admin probes deliberately pick
// arguments that reach the store and are REFUSED (an unknown modelId, a
// non-uuid promptId), so no catalog edit and no prompt version is written. The
// one write anywhere is the `view_runs` access record the runs GET logs by
// design — swept by wipeTestFootprint (llm_prompt_audit).
//
//   npm run test:route-contract
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR. Set CHAR_BASE
// to run against a running server. REQUIRES DATABASE_URL.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

// 3183: below canonical-parent's 3184 (see community-browse-tests for the ladder).
const PORT = Number(process.env.ROUTE_CONTRACT_PORT ?? 3183);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const EMAIL_LIKE = `rcontract-${RUN}%@local.dev`;
/** A well-formed short id (short-id.ts alphabet) that resolves to nothing. */
const ABSENT = "qqqqqqqqqqqq";
/** A task that exists in TASK_DEFS — the `[task]` segment's happy value. */
const REAL_TASK = "enhance_description";

let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

function loadEnvLocal() {
  let raw = "";
  try {
    raw = readFileSync(".env.local", "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) {
    const first = c.split(";")[0];
    jar.set(first.split("=")[0], first);
  }
  return [...jar.values()].join("; ");
}

function client() {
  let cookie = "";
  return {
    async fetch(path, opts = {}) {
      const headers = { ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${path}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
  };
}

const body = (method, payload) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});
const json = (payload) => body("POST", payload);

// ── TOTP (the admin-with-2FA session) — same implementation as
//    moderation-queue-tests.mjs; kept local because a plain .mjs suite cannot
//    import behind the `@/` alias and this is 30 lines of RFC 6238.
function base32Decode(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s.replace(/=+$/, "").toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) continue;
    bits += idx.toString(2).padStart(5, "0");
  }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}

function totp(secretB32, { digits = 6, period = 30, t = Date.now() } = {}) {
  const key = base32Decode(secretB32);
  let counter = Math.floor(t / 1000 / period);
  const buf = Buffer.alloc(8);
  for (let i = 7; i >= 0; i--) {
    buf[i] = counter & 0xff;
    counter = Math.floor(counter / 256);
  }
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0xf;
  const bin =
    ((hmac[off] & 0x7f) << 24) |
    ((hmac[off + 1] & 0xff) << 16) |
    ((hmac[off + 2] & 0xff) << 8) |
    (hmac[off + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, "0");
}

function parseTotpUri(uri) {
  const u = new URL(uri);
  return {
    secret: u.searchParams.get("secret"),
    digits: Number(u.searchParams.get("digits") || 6),
    period: Number(u.searchParams.get("period") || 30),
  };
}

async function makeUser(pool, tag, name) {
  const email = `rcontract-${RUN}-${tag}@local.dev`;
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up ${tag}: ${su.status}`);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "male" }));
  if (ob.status >= 300) throw new Error(`onboarding ${tag}: ${ob.status}`);
  const h = await c.fetch("/api/community/handle", json({ handle: `t${RUN}${tag}` }));
  if (h.status !== 200) throw new Error(`handle ${tag}: ${h.status}`);
  await pool.query(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  const { rows } = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
  return { client: c, email, id: rows[0]?.id };
}

async function waitForServer(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-rcontract)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-rcontract",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

/**
 * The route table under test. `method` is the verb the file exports; `absent` is
 * the path built entirely from refs that resolve to nothing; `expect` is what a
 * signed-in caller should get on that path (404 for a resolver miss, 400 for a
 * schema/enum gate that fires before any lookup). `wrong` is a verb the file
 * does NOT export — the existence probe.
 */
const IDEAS_ROUTES = [
  { method: "POST", path: "/api/ideas", wrong: "DELETE", absent: null },
  { method: "GET", path: "/api/ideas", wrong: "DELETE", absent: null },
  { method: "GET", path: `/api/ideas/${ABSENT}`, wrong: "DELETE", absent: true, expect: 404 },
  { method: "POST", path: `/api/ideas/${ABSENT}/cast`, wrong: "GET", absent: true, expect: 404, payload: { asWritten: true } },
  { method: "POST", path: `/api/ideas/${ABSENT}/deal`, wrong: "GET", absent: true, expect: 404, payload: {} },
  { method: "POST", path: `/api/ideas/${ABSENT}/suggestions/${ABSENT}/skip`, wrong: "GET", absent: true, expect: 404 },
  { method: "GET", path: `/api/ideas/${ABSENT}/cast/${ABSENT}`, wrong: "DELETE", absent: true, expect: 404 },
  { method: "GET", path: `/api/ideas/${ABSENT}/cast/${ABSENT}/portraits`, wrong: "DELETE", absent: true, expect: 404 },
  { method: "POST", path: `/api/ideas/${ABSENT}/cast/${ABSENT}/portrait`, wrong: "GET", absent: true, expect: 404 },
  { method: "POST", path: `/api/ideas/${ABSENT}/cast/${ABSENT}/avatar`, wrong: "GET", absent: true, expect: 404, payload: { imageId: "x" } },
  { method: "PUT", path: `/api/ideas/${ABSENT}/cast/${ABSENT}/card`, wrong: "GET", absent: true, expect: 404, payload: { card: {} } },
  { method: "PATCH", path: `/api/ideas/${ABSENT}/cast/${ABSENT}/look`, wrong: "GET", absent: true, expect: 404, payload: { look: "a" } },
  { method: "POST", path: `/api/ideas/${ABSENT}/cast/${ABSENT}/sections/identity/reroll`, wrong: "GET", absent: true, expect: 404 },
  // `restore` is LORE-ONLY by design (prose sections revert through the card's
  // history chain), so the section-key gate fires BEFORE any lookup. Both sides
  // are pinned: a prose key is a 400 that never touches the store, `lore` falls
  // through to the same unknown-member 404 as its siblings.
  { method: "POST", path: `/api/ideas/${ABSENT}/cast/${ABSENT}/sections/identity/restore`, wrong: "GET", absent: true, expect: 400 },
  { method: "POST", path: `/api/ideas/${ABSENT}/cast/${ABSENT}/sections/lore/restore`, wrong: "GET", absent: true, expect: 404 },
  { method: "POST", path: `/api/ideas/${ABSENT}/cast/${ABSENT}/sections/identity/retry`, wrong: "GET", absent: true, expect: 404 },
];

const ADMIN_ROUTES = [
  { method: "PATCH", path: "/api/admin/models", wrong: "DELETE", payload: { action: "setDefault", modelId: "__no_such_model__" }, expect: 400 },
  { method: "GET", path: "/api/admin/models/health", wrong: "DELETE", expect: 200 },
  { method: "POST", path: "/api/admin/models/health", wrong: "DELETE", expect: null },
  { method: "POST", path: "/api/admin/models/reload", wrong: "GET", expect: null },
  { method: "PATCH", path: `/api/admin/prompts/${REAL_TASK}`, wrong: "DELETE", payload: { action: "activate", promptId: "not-a-uuid" }, expect: 400 },
  { method: "GET", path: `/api/admin/prompts/${REAL_TASK}/runs`, wrong: "DELETE", expect: 200 },
];

async function run(pool) {
  console.log(`\nAPI route contract (ideas + admin doors) → ${BASE}\n`);

  const a = await makeUser(pool, "a", "Ida Author");
  const b = await makeUser(pool, "b", "Bo Other");

  // ── ideas: the real read/write path that needs no money ───────────────────
  const sentence = `a lighthouse keeper who talks to the fog ${RUN}`;
  const created = await a.client.fetch("/api/ideas", json({ text: sentence }));
  const createdBody = await created.json().catch(() => ({}));
  check(
    "POST /api/ideas creates an idea and returns its detail",
    created.status === 200 && typeof createdBody.idea?.ref === "string",
    `status ${created.status} body ${JSON.stringify(createdBody).slice(0, 200)}`,
  );
  const ideaRef = createdBody.idea?.ref;

  const reopened = await a.client.fetch("/api/ideas", json({ text: sentence }));
  const reopenedBody = await reopened.json().catch(() => ({}));
  check(
    "POST /api/ideas with the same sentence REOPENS rather than forking a twin",
    reopened.status === 200 && reopenedBody.reopened === true && reopenedBody.idea?.ref === ideaRef,
    `status ${reopened.status} reopened ${reopenedBody.reopened} ref ${reopenedBody.idea?.ref}`,
  );

  const shelf = await a.client.fetch("/api/ideas");
  const shelfBody = await shelf.json().catch(() => ({}));
  check(
    "GET /api/ideas returns the shelf with the deal estimate",
    shelf.status === 200 &&
      Array.isArray(shelfBody.ideas) &&
      shelfBody.ideas.some((i) => i.ref === ideaRef) &&
      shelfBody.estimate != null,
    `status ${shelf.status} body ${JSON.stringify(shelfBody).slice(0, 200)}`,
  );

  const detail = await a.client.fetch(`/api/ideas/${ideaRef}`);
  check(`GET /api/ideas/[ideaRef] reads that idea`, detail.status === 200, `status ${detail.status}`);

  // §10 A10: someone else's REAL ref must be indistinguishable from a fake one.
  const foreign = await b.client.fetch(`/api/ideas/${ideaRef}`);
  const absent = await b.client.fetch(`/api/ideas/${ABSENT}`);
  check(
    "🔒 §10 A10 no-oracle: another user's real ideaRef is byte-identical to an absent one",
    foreign.status === absent.status &&
      (await foreign.text()) === (await absent.text()),
    `foreign ${foreign.status} vs absent ${absent.status}`,
  );

  // The two money doors, on a zero-balance account: a real gate answer proves
  // the route parsed its ref AND reached the store, without spending anything.
  for (const [label, path, payload] of [
    ["deal", `/api/ideas/${ideaRef}/deal`, {}],
    ["cast", `/api/ideas/${ideaRef}/cast`, { asWritten: true }],
  ]) {
    const res = await a.client.fetch(path, json(payload));
    const b2 = await res.json().catch(() => ({}));
    check(
      `POST …/${label} on a zero-balance account answers the wallet gate (402)`,
      res.status === 402 && b2.code === "insufficient_balance",
      `status ${res.status} code ${b2.code} body ${JSON.stringify(b2).slice(0, 160)}`,
    );
  }
  const badCast = await a.client.fetch(`/api/ideas/${ideaRef}/cast`, json({ nope: 1 }));
  check("POST …/cast rejects a body that matches neither variant (400)", badCast.status === 400, `status ${badCast.status}`);

  // ── the three structural probes, every ideas handler ──────────────────────
  for (const r of IDEAS_ROUTES) {
    const label = `${r.method} ${r.path.replace(new RegExp(ABSENT, "g"), "<absent>")}`;
    const noCookie = await fetch(`${BASE}${r.path}`, {
      method: r.method,
      redirect: "manual",
      headers: { "Content-Type": "application/json", Origin: BASE },
      ...(r.method === "GET" ? {} : { body: JSON.stringify(r.payload ?? {}) }),
    });
    check(`🔒 ${label} without a cookie → 401`, noCookie.status === 401, `status ${noCookie.status}`);

    // Signed in ON PURPOSE: `proxy.ts` answers a cookie-less request to a
    // non-public path with its own 401 before Next ever route-matches, so an
    // anonymous probe cannot tell 405 from 404.
    const wrong = await a.client.fetch(r.path, { method: r.wrong });
    check(
      `${r.wrong} ${r.path.replace(new RegExp(ABSENT, "g"), "<absent>")} → 405 (the route file is AT this path)`,
      wrong.status === 405,
      `status ${wrong.status} — 404 here means the route MOVED`,
    );

    if (r.absent) {
      const res = await a.client.fetch(
        r.path,
        r.method === "GET" ? {} : body(r.method, r.payload ?? {}),
      );
      check(
        `${label} with unknown refs → ${r.expect} (params parse, resolver runs)`,
        res.status === r.expect,
        `status ${res.status} — a 500 here means a path param stopped parsing`,
      );
    }
  }

  // ── admin doors ───────────────────────────────────────────────────────────
  const plain = a.client;
  const noTwoFa = await makeUser(pool, "adm1", "Admin NoTwoFA");
  await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [noTwoFa.email]);
  const adminNo2fa = client();
  await adminNo2fa.fetch("/api/auth/sign-in/email", json({ email: noTwoFa.email, password: PASSWORD }));

  const adminSetup = await makeUser(pool, "adm2", "Admin TwoFA");
  await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [adminSetup.email]);
  const enableRes = await adminSetup.client.fetch("/api/auth/two-factor/enable", json({ password: PASSWORD }));
  const enableBody = await enableRes.json().catch(() => ({}));
  const totpURI = enableBody.totpURI ?? enableBody?.data?.totpURI;
  if (typeof totpURI !== "string") throw new Error("could not enroll the admin in 2FA");
  const parsed = parseTotpUri(totpURI);
  await adminSetup.client.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));
  const admin = client();
  await admin.fetch("/api/auth/sign-in/email", json({ email: adminSetup.email, password: PASSWORD }));
  await admin.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));

  for (const r of ADMIN_ROUTES) {
    const label = `${r.method} ${r.path}`;
    const opts = r.method === "GET" ? {} : body(r.method, r.payload ?? {});

    const noCookie = await fetch(`${BASE}${r.path}`, {
      method: r.method,
      redirect: "manual",
      headers: { "Content-Type": "application/json", Origin: BASE },
      ...(r.method === "GET" ? {} : { body: JSON.stringify(r.payload ?? {}) }),
    });
    check(`🔒 ${label} without a cookie → 401`, noCookie.status === 401, `status ${noCookie.status}`);

    const asPlain = await plain.fetch(r.path, opts);
    check(`🔒 ${label} as a non-admin → 403`, asPlain.status === 403, `status ${asPlain.status}`);

    const as1fa = await adminNo2fa.fetch(r.path, opts);
    const as1faBody = await as1fa.json().catch(() => ({}));
    check(
      `🔒 ${label} as an admin WITHOUT 2FA → 403 TwoFactorRequired`,
      as1fa.status === 403 && String(as1faBody.error).toLowerCase().includes("twofactor"),
      `status ${as1fa.status} error ${as1faBody.error}`,
    );

    // Signed in (as a plain user) for the same reason as the ideas probe: the
    // method match happens before withAdmin runs, so 405 is role-independent —
    // but proxy.ts would 401 a cookie-less probe before Next saw the path.
    const wrong = await plain.fetch(r.path, { method: r.wrong });
    check(
      `${r.wrong} ${r.path} → 405 (the route file is AT this path)`,
      wrong.status === 405,
      `status ${wrong.status} — 404 here means the route MOVED`,
    );

    if (r.expect != null) {
      const res = await admin.fetch(r.path, opts);
      check(
        `${label} as a 2FA admin → ${r.expect}`,
        res.status === r.expect,
        `status ${res.status} body ${(await res.text()).slice(0, 160)}`,
      );
    }
  }

  // The `[task]` segment is a real enum gate, not a free-text passthrough.
  const badTaskRuns = await admin.fetch("/api/admin/prompts/__not_a_task__/runs");
  check("GET …/prompts/<unknown task>/runs → 400 (the segment parses through llmTaskSchema)", badTaskRuns.status === 400, `status ${badTaskRuns.status}`);
  const badTaskPatch = await admin.fetch(
    "/api/admin/prompts/__not_a_task__",
    body("PATCH", { action: "activate", promptId: crypto.randomUUID() }),
  );
  check("PATCH …/prompts/<unknown task> → 400", badTaskPatch.status === 400, `status ${badTaskPatch.status}`);
  // `?limit` is coerce+catch: junk falls back to the default rather than 400ing.
  const junkLimit = await admin.fetch(`/api/admin/prompts/${REAL_TASK}/runs?limit=not-a-number`);
  check("GET …/runs?limit=<junk> falls back to the default rather than 400ing", junkLimit.status === 200, `status ${junkLimit.status}`);
  const badAction = await admin.fetch("/api/admin/models", body("PATCH", { action: "__bogus__" }));
  check("PATCH /api/admin/models with an unknown action → 400 (zod, before any write)", badAction.status === 400, `status ${badAction.status}`);
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  let server = null;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
  try {
    if (!EXTERNAL) {
      server = bootServer();
      if (!(await waitForServer())) {
        console.log("  \x1b[31m✗ server did not become ready\x1b[0m");
        process.exitCode = 2;
        return;
      }
    } else if (!(await waitForServer(5000))) {
      console.log(`  \x1b[33m⊘ SKIP\x1b[0m no server at ${BASE}`);
      return;
    }
    await run(pool);
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await wipeTestFootprint(pool, { emailLike: EMAIL_LIKE }).catch((e) =>
      console.error("cleanup failed:", e),
    );
    await pool.end().catch(() => {});
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
  }
  console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m`);
  if (fail > 0) process.exitCode = 1;
}

main();
