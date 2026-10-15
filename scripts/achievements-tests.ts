// Achievements (docs/features/celebrations.md §Achievements): the unlock seam
// inserts once and reports false after, every read/write is scoped by userId
// (hygiene rule 6 — the cross-user checks are what catch an IDOR), unseen →
// seen round-trips, account deletion purges the rows, and the HTTP half
// (401 / 400 / isolation over a booted `next dev`). Needs DATABASE_URL.
//
//   npm run test:achievements

import { spawn, type ChildProcess } from "node:child_process";
import { ensureDatabaseUrl, loadEnvFile, testModerationEnv } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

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

const A = "achievementsTestA";
const B = "achievementsTestB";
const RUN = Date.now().toString(36);
const HTTP_EMAIL = `achievements-${RUN}@local.dev`;
const HTTP_PASSWORD = "Achievements!2026";
const PORT = Number(process.env.ACHIEVEMENTS_PORT ?? 3182);
const BASE = `http://localhost:${PORT}`;

async function main() {
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { newPublicId } = await import("../src/lib/short-id.ts");
  const { unlockAchievement, listAchievements, markAchievementsSeen } = await import("../src/lib/achievements/unlock.ts");
  const { retireDeletedUser } = await import("../src/lib/auth/account-cleanup.ts");
  const { ACHIEVEMENT_KEYS, AchievementsResponseSchema } = await import("../src/lib/achievements/keys.ts");
  const cleanup = () => wipeTestFootprint(pgPool, { ids: [A, B], emailLike: `achievements-${RUN}%@local.dev`, keepUsers: false });
  await cleanup();
  let server: ChildProcess | undefined;
  try {
    for (const id of [A, B]) {
      await pgPool.query(
        `INSERT INTO "user" (id, name, email, "emailVerified", short_id) VALUES ($1, $1, $2, true, $3)`,
        [id, `${id}@achievements.test`, newPublicId()],
      );
    }
    const [first, second] = ACHIEVEMENT_KEYS;

    console.log("\nunlock seam");
    check("first unlock inserts (true)", (await unlockAchievement(A, first)) === true);
    check("second unlock of the same key is a no-op (false)", (await unlockAchievement(A, first)) === false);
    check("a second key unlocks independently", (await unlockAchievement(A, second)) === true);
    const rows = await pgPool.query(`SELECT key, seen_at FROM user_achievement WHERE user_id = $1 ORDER BY unlocked_at`, [A]);
    check("exactly one row per key, unseen", rows.rowCount === 2 && rows.rows.every((r: { seen_at: unknown }) => r.seen_at === null), String(rows.rowCount));
    // Best-effort contract: a broken insert reports false, never throws.
    // (`key` is text in the DB, so the only way to break it here is a bad
    // user_id — NULL violates NOT NULL.)
    let threw = false;
    let bad = true;
    try {
      bad = await unlockAchievement(null as unknown as string, first);
    } catch {
      threw = true;
    }
    check("a failing insert returns false and never throws", !threw && bad === false);

    console.log("\nisolation");
    const aList = await listAchievements(A);
    const bList = await listAchievements(B);
    check("A lists its two rows, oldest first", aList.length === 2 && aList[0]?.key === first && aList[1]?.key === second);
    check("B sees none of A's rows", bList.length === 0, JSON.stringify(bList));
    check("B cannot mark A's rows seen", (await markAchievementsSeen(B, [first])) === 0);
    const afterB = await pgPool.query(`SELECT seen_at FROM user_achievement WHERE user_id = $1 AND key = $2`, [A, first]);
    check("…and A's row is still unseen", afterB.rows[0]?.seen_at === null);

    console.log("\nunseen → seen");
    check("A marks one of its rows seen (1 changed)", (await markAchievementsSeen(A, [first])) === 1);
    const partial = await listAchievements(A);
    check("the other stays unseen", partial.find((r) => r.key === first)?.seenAt !== null && partial.find((r) => r.key === second)?.seenAt === null);
    check("marking the same row again changes nothing (seen_at stamped once)", (await markAchievementsSeen(A, [first])) === 0);
    check("an empty key list is a no-op", (await markAchievementsSeen(A, [])) === 0);
    check("the list parses with the client's schema", AchievementsResponseSchema.safeParse(JSON.parse(JSON.stringify({ achievements: partial }))).success);

    console.log("\naccount deletion");
    await unlockAchievement(B, first);
    await retireDeletedUser({ id: A, email: null, name: null });
    const gone = await pgPool.query(`SELECT 1 FROM user_achievement WHERE user_id = $1`, [A]);
    const kept = await pgPool.query(`SELECT 1 FROM user_achievement WHERE user_id = $1`, [B]);
    check("retireDeletedUser removes A's rows", gone.rowCount === 0, String(gone.rowCount));
    check("…and leaves B's", kept.rowCount === 1, String(kept.rowCount));

    console.log("\nover HTTP (a booted server)");
    loadEnvFile(".env.local");
    server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
      env: {
        ...process.env,
        ...testModerationEnv(),
        NEXT_DIST_DIR: ".next-achievements",
        PORT: String(PORT),
        TURNSTILE_SECRET_KEY: "",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
        AUTH_DISABLE_RATELIMIT: "1",
        CHAR_ALLOW_NO_OBSERVABILITY: "1",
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
    if (up) {
      let cookie = "";
      const f = async (path: string, init: RequestInit = {}, withCookie = true) => {
        const res = await fetch(`${BASE}${path}`, {
          ...init,
          redirect: "manual",
          headers: { "Content-Type": "application/json", Origin: BASE, ...(withCookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) },
        });
        const set = res.headers.getSetCookie();
        if (set.length && withCookie) {
          const map = new Map(cookie ? cookie.split("; ").map((c) => [c.split("=")[0] ?? "", c]) : []);
          for (const c of set) {
            const firstPair = c.split(";")[0] ?? "";
            map.set(firstPair.split("=")[0] ?? "", firstPair);
          }
          cookie = [...map.values()].join("; ");
        }
        return res;
      };
      check("GET /api/achievements with no session → 401", (await f("/api/achievements", {}, false)).status === 401);
      check("POST /api/achievements/seen with no session → 401", (await f("/api/achievements/seen", { method: "POST", body: JSON.stringify({ keys: [first] }) }, false)).status === 401);

      const su = await f("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email: HTTP_EMAIL, password: HTTP_PASSWORD, name: "Achievements" }) });
      check("signed up", su.status === 200, String(su.status));
      const ob = await f("/api/onboarding", { method: "POST", body: JSON.stringify({ birthdate: "1995-06-15", gender: "female" }) });
      check("onboarded", ob.status < 300, String(ob.status));
      const httpUserId = String((await pgPool.query(`SELECT id FROM "user" WHERE email = $1`, [HTTP_EMAIL])).rows[0]?.id ?? "");
      await unlockAchievement(httpUserId, second);

      const get = await f("/api/achievements");
      const body = AchievementsResponseSchema.safeParse(await get.json());
      check("GET → 200, a body the client schema accepts", get.status === 200 && body.success, String(get.status));
      check("…with only this user's row, unseen — never B's", body.success && body.data.achievements.length === 1 && body.data.achievements[0]?.key === second && body.data.achievements[0]?.seenAt === null, body.success ? JSON.stringify(body.data) : "");

      check("POST seen with an unknown key → 400", (await f("/api/achievements/seen", { method: "POST", body: JSON.stringify({ keys: ["nope"] }) })).status === 400);
      check("POST seen with an empty list → 400", (await f("/api/achievements/seen", { method: "POST", body: JSON.stringify({ keys: [] }) })).status === 400);
      check("POST seen with malformed JSON → 400", (await f("/api/achievements/seen", { method: "POST", body: "{" })).status === 400);
      // B's row has the same key: a cross-user stamp must not touch it.
      const seen = await f("/api/achievements/seen", { method: "POST", body: JSON.stringify({ keys: [first, second] }) });
      const seenBody = (await seen.json()) as { seen?: number };
      check("POST seen → 200, stamps exactly the caller's own unseen row", seen.status === 200 && seenBody.seen === 1, `${seen.status} ${JSON.stringify(seenBody)}`);
      const bStill = await pgPool.query(`SELECT seen_at FROM user_achievement WHERE user_id = $1 AND key = $2`, [B, first]);
      check("…and B's same-key row stays unseen", bStill.rows[0]?.seen_at === null);
      const again = AchievementsResponseSchema.safeParse(await (await f("/api/achievements")).json());
      check("GET after seen → the row carries seenAt (no re-fire on the next page)", again.success && again.data.achievements[0]?.seenAt !== null);
    }
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
    const { failures } = await cleanup();
    if (failures.length) fail++;
    await pgPool.end();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
