// The admin billing account picker searches EVERY user in SQL
// (`searchUsersForAdmin` → GET /api/admin/users/search), replacing a 500-row
// `listUsers` prefetch under which account #501 could never be selected.
// Postgres-backed (needs DATABASE_URL); the HTTP half boots its own `next dev`.
//
//   npm run test:admin-user-search
//
// Covers: a user beyond the 500th by creation date is found; `%` and `_` are
// literal; the result is capped at ADMIN_USER_SEARCH_MAX (and limit > cap is a
// 400); an empty query lists nothing; no response carries a uuid; no session →
// 401; a plain user → 403; an admin without 2FA → the withAdmin refusal; the
// `?user=` deep link renders the label in the server HTML, and the page without
// it ships no user list.

import { spawn, type ChildProcess } from "node:child_process";
import { ensureDatabaseUrl, loadEnvFile, testModerationEnv } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { parseTotpUri, totp } from "./totp.mjs";
ensureDatabaseUrl();

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const RUN = Date.now().toString(36);
const P = `aus-${RUN}`; // every seeded email starts with this
const FILLERS = 505;
const PASSWORD = "AdminUserSearch!2026";
const PORT = Number(process.env.ADMIN_USER_SEARCH_PORT ?? 3182);
const BASE = `http://localhost:${PORT}`;

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { searchUsersForAdmin, adminUserOptionByRef, ADMIN_USER_SEARCH_MAX } = await import("../src/lib/auth/user-refs.ts");
  const { AdminUserSearchResponseSchema } = await import("../src/lib/validators.ts");

  let server: ChildProcess | null = null;
  try {
    // ── Seed: 505 newest fillers, one OLDEST target, one literal-`%` email ──
    await pgPool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", short_id, "createdAt", "updatedAt")
       SELECT gen_random_uuid()::text, 'Filler ' || n, $1 || '-f' || lpad(n::text, 4, '0') || '@local.dev', true,
              substr(md5(random()::text), 1, 12), now() + n * interval '1 ms', now()
       FROM generate_series(1, ${FILLERS}) AS n`,
      [P],
    );
    await pgPool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", short_id, "createdAt", "updatedAt") VALUES
       (gen_random_uuid()::text, 'Oldest Account', $1, true, substr(md5(random()::text), 1, 12), '2000-01-01', now()),
       (gen_random_uuid()::text, 'Percent', $2, true, substr(md5(random()::text), 1, 12), now(), now())`,
      [`${P}-oldest@local.dev`, `${P}-100%off@local.dev`],
    );
    const seeded = (await pgPool.query(`SELECT id, short_id FROM "user" WHERE email LIKE $1`, [`${P}-%`])).rows as {
      id: string;
      short_id: string;
    }[];
    const uuids = seeded.map((r) => r.id);

    console.log("store (searchUsersForAdmin)");
    const newer = await pgPool.query(
      `SELECT count(*)::int AS n FROM "user" WHERE "createdAt" > (SELECT "createdAt" FROM "user" WHERE email = $1)`,
      [`${P}-oldest@local.dev`],
    );
    const newerCount = (newer.rows[0] as { n: number } | undefined)?.n ?? 0;
    check("fixture: the target sits beyond the 500th account by creation date", newerCount >= 500, String(newerCount));
    const oldest = await searchUsersForAdmin(`${P}-oldest`, 20);
    check("a user beyond the 500th by creation date is found", oldest.length === 1 && oldest[0]?.email === `${P}-oldest@local.dev`, JSON.stringify(oldest));
    check("…and by name, case-insensitively", (await searchUsersForAdmin(`oldest account`, 20)).some((u) => u.email === `${P}-oldest@local.dev`));
    const byRef = oldest[0] ? await searchUsersForAdmin(oldest[0].id, 20) : [];
    check("…and by its short_id ref", byRef.length === 1 && byRef[0]?.id === oldest[0]?.id);

    const pct = await searchUsersForAdmin(`${P}-100%`, 20);
    check("`%` is literal (matches only the email containing it)", pct.length === 1 && pct[0]?.email === `${P}-100%off@local.dev`, String(pct.length));
    const under = await searchUsersForAdmin(`${P}_f0001`, 20);
    check("`_` is literal (not a one-character wildcard)", under.length === 0, String(under.length));

    const capped = await searchUsersForAdmin(P, 1000);
    check(`the result is capped at ${ADMIN_USER_SEARCH_MAX}`, capped.length === ADMIN_USER_SEARCH_MAX, String(capped.length));
    const emails = capped.map((u) => u.email);
    check("…ordered by email (stable between keystrokes)", emails.join("|") === [...emails].sort().join("|"));
    check("an empty query lists nothing", (await searchUsersForAdmin("   ", 20)).length === 0);
    check("rows carry the short ref, never the uuid", capped.every((u) => !uuids.includes(u.id) && /^[0-9a-f]{12}$/.test(u.id)));
    check("the deep-link lookup resolves a ref", (await adminUserOptionByRef(oldest[0]?.id ?? "x"))?.email === `${P}-oldest@local.dev`);
    check("…and an unknown ref is null", (await adminUserOptionByRef("nope-not-a-ref")) === null);

    // ── Over HTTP ───────────────────────────────────────────────────────────
    console.log("\nover HTTP (a booted server)");
    loadEnvFile(".env.local");
    server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
      env: {
        ...process.env,
        ...testModerationEnv(),
        NEXT_DIST_DIR: ".next-admin-user-search",
        PORT: String(PORT),
        TURNSTILE_SECRET_KEY: "",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
        AUTH_DISABLE_RATELIMIT: "1",
        CHAR_ALLOW_NO_OBSERVABILITY: "1",
        // The fixture below seeds a drifted wallet; this server must not alert on it.
        CHAR_INTEGRITY_INTERVAL_MS: "0",
      },
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) {
      try {
        up = (await fetch(`${BASE}/api/health`)).status < 500;
      } catch {
        /* not up yet */
      }
      if (!up) await new Promise((r) => setTimeout(r, 1000));
    }
    check("server booted", up);
    if (!up) return;

    /** A cookie-jar client. */
    const client = () => {
      let cookie = "";
      return async (path: string, init: RequestInit = {}) => {
        const res = await fetch(`${BASE}${path}`, {
          ...init,
          redirect: "manual",
          headers: { "Content-Type": "application/json", Origin: BASE, ...(cookie ? { Cookie: cookie } : {}) },
        });
        const set = res.headers.getSetCookie();
        if (set.length) {
          const map = new Map(cookie ? cookie.split("; ").map((c) => [c.split("=")[0] ?? "", c]) : []);
          for (const c of set) {
            const first = c.split(";")[0] ?? "";
            map.set(first.split("=")[0] ?? "", first);
          }
          cookie = [...map.values()].join("; ");
        }
        return res;
      };
    };
    const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
    /** Sign up + onboard; optionally promote to admin. Returns the signed-up client. */
    const makeUser = async (email: string, admin: boolean) => {
      const c = client();
      await c("/api/auth/sign-up/email", post({ email, password: PASSWORD, name: "Search Test" }));
      await c("/api/onboarding", post({ birthdate: "1990-01-01", gender: "female" }));
      // The (app) onboarding gate needs a handle too, or every page is a 307.
      const handle = `aus${RUN}${email.split("-").at(-1)?.split("@")[0] ?? ""}`.slice(0, 20);
      const claim = await c("/api/community/handle", post({ handle }));
      if (claim.status !== 200) throw new Error(`handle claim failed for ${email}: ${claim.status}`);
      if (admin) await pgPool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [email]);
      return c;
    };
    const signIn = async (email: string) => {
      const c = client();
      await c("/api/auth/sign-in/email", post({ email, password: PASSWORD }));
      return c;
    };

    const plain = await makeUser(`${P}-plain@local.dev`, false);
    await makeUser(`${P}-admin1@local.dev`, true);
    const adminNo2fa = await signIn(`${P}-admin1@local.dev`); // fresh session sees the role
    const setup = await makeUser(`${P}-admin2@local.dev`, true);
    const enable = (await (await setup("/api/auth/two-factor/enable", post({ password: PASSWORD }))).json()) as { totpURI?: string };
    if (typeof enable.totpURI !== "string") throw new Error("could not enroll the admin in 2FA");
    const t = parseTotpUri(enable.totpURI);
    if (!t.secret) throw new Error("totpURI had no secret");
    await setup("/api/auth/two-factor/verify-totp", post({ code: totp(t.secret, t) }));
    const admin = await signIn(`${P}-admin2@local.dev`);
    await admin("/api/auth/two-factor/verify-totp", post({ code: totp(t.secret, t) }));

    const url = (q: string, limit?: number) => `/api/admin/users/search?q=${encodeURIComponent(q)}${limit === undefined ? "" : `&limit=${limit}`}`;
    check("no session → 401", (await client()(url(P))).status === 401);
    check("a plain user → 403", (await plain(url(P))).status === 403);
    const no2fa = await adminNo2fa(url(P));
    const no2faBody = (await no2fa.json().catch(() => ({}))) as { error?: string };
    check("an admin without 2FA → the withAdmin refusal (403 TwoFactorRequired)", no2fa.status === 403 && no2faBody.error === "TwoFactorRequired", `${no2fa.status} ${JSON.stringify(no2faBody)}`);

    const res = await admin(url(`${P}-oldest`));
    const text = await res.text();
    const body = AdminUserSearchResponseSchema.safeParse(JSON.parse(text));
    check("an enrolled admin → 200, the shape the picker parses", res.status === 200 && body.success, `${res.status} ${text.slice(0, 200)}`);
    check("…finding the account beyond the 500th", body.success && body.data.items[0]?.email === `${P}-oldest@local.dev`);
    const all = await admin(url(P));
    const allText = await all.text();
    check(`default limit returns at most ${ADMIN_USER_SEARCH_MAX}`, AdminUserSearchResponseSchema.safeParse(JSON.parse(allText)).data?.items.length === ADMIN_USER_SEARCH_MAX);
    check("the response never contains a uuid", !uuids.some((u) => allText.includes(u) || text.includes(u)));
    check("limit above the cap → 400", (await admin(url(P, 50))).status === 400);
    check("limit 0 → 400", (await admin(url(P, 0))).status === 400);
    check("limit not a number → 400", (await admin(`${url(P)}&limit=abc`)).status === 400);

    // The panels label their own rows now (no user-table prefetch): a banned
    // user with a negative cached balance and no ledger rows is BOTH a
    // risk-review negative wallet and an integrity drift.
    const oldestEmail = `${P}-oldest@local.dev`;
    await pgPool.query(`UPDATE "user" SET banned = true WHERE email = $1`, [oldestEmail]);
    await pgPool.query(
      `INSERT INTO wallet (user_id, balance_micro) SELECT id, -999999999999 FROM "user" WHERE email = $1`,
      [oldestEmail],
    );
    const risk = (await (await admin("/api/admin/billing/risk")).json()) as {
      negativeWallets?: { userId: string; email: string | null; banned: boolean }[];
    };
    const neg = risk.negativeWallets?.find((w) => w.email === oldestEmail);
    check("risk: a negative wallet carries its own email + ban state", neg?.banned === true && neg.userId === oldest[0]?.id, JSON.stringify(neg));
    const integrity = (await (await admin("/api/admin/billing/integrity")).json()) as {
      drifted?: { userId: string; email: string | null }[];
    };
    const drift = integrity.drifted?.find((d) => d.email === oldestEmail);
    check("integrity: a drifted wallet carries its own email", drift?.userId === oldest[0]?.id, JSON.stringify(integrity.drifted?.slice(0, 3)));
    const stats = await admin("/api/admin/billing/stats?days=30");
    check("stats still answers 200", stats.status === 200);

    const oldRef = oldest[0]?.id ?? "";
    const linked = await admin(`/admin/billing?user=${oldRef}`);
    const linkedHtml = await linked.text();
    check("?user=<ref> deep link: the label is in the SERVER html (before hydration)", linked.status === 200 && linkedHtml.includes(`${P}-oldest@local.dev`), `${linked.status} → ${linked.headers.get("location") ?? ""}`);
    const bareRes = await admin("/admin/billing");
    const bare = await bareRes.text();
    check("the page without ?user= renders and ships no user list", bareRes.status === 200 && !bare.includes(`${P}-f0001@local.dev`) && !bare.includes(`${P}-oldest@local.dev`), String(bareRes.status));
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
    await wipeTestFootprint(pgPool, { emailLike: `${P}-%@local.dev` });
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  await pgPool.end();
  if (fail > 0) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
