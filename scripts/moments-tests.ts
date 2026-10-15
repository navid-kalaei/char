// Server-owned moments (docs/features/celebrations.md §Server-owned moments):
// the ONE eligibility predicate (post-value trigger, 7-day reshow, max 2 shows,
// dismissed/clicked end it, the membership seam), the stamps, cross-user
// isolation (hygiene rule 6 — the IDOR check), the deletion purge, and the
// HTTP half (401 / 400 / isolation over a booted `next dev`). Needs DATABASE_URL.
//
//   npm run test:moments

import { spawn, type ChildProcess } from "node:child_process";
import { ensureDatabaseUrl, loadEnvFile, testModerationEnv } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

ensureDatabaseUrl();
// The predicate switches the Discord ask off when the invite URL is blank; pin
// it on for the lib half so the policy is what's under test, not the env.
process.env.NEXT_PUBLIC_DISCORD_INVITE_URL ||= "https://discord.gg/moments-test";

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

const A = "momentsTestA";
const B = "momentsTestB";
const RUN = Date.now().toString(36);
const HTTP_EMAIL = `moments-${RUN}@local.dev`;
const HTTP_EMAIL_2 = `moments-${RUN}-b@local.dev`;
const HTTP_PASSWORD = "Moments!2026";
const PORT = Number(process.env.MOMENTS_PORT ?? 3183);
const BASE = `http://localhost:${PORT}`;

async function main() {
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { newPublicId } = await import("../src/lib/short-id.ts");
  const { MS_PER_DAY } = await import("../src/lib/now.ts");
  const { MOMENT_KEYS, ASK_MAX_SHOWS, ASK_RESHOW_DAYS, MomentsResponseSchema } = await import("../src/lib/moments/keys.ts");
  const { pendingMoments, recordMomentShown, recordMomentAction, readMoment, hasSentChatMessage } = await import("../src/lib/moments/store.ts");
  const { unlockAchievement } = await import("../src/lib/achievements/unlock.ts");
  const { retireDeletedUser } = await import("../src/lib/auth/account-cleanup.ts");
  const chats = await import("../src/lib/chat/chats.ts");
  const cstore = await import("../src/lib/characters/character-store.ts");
  const cleanup = () =>
    wipeTestFootprint(pgPool, { ids: [A, B], emailLike: `moments-${RUN}%@local.dev`, keepUsers: false });
  await cleanup();
  let server: ChildProcess | undefined;
  const [KEY] = MOMENT_KEYS;
  try {
    for (const id of [A, B]) {
      await pgPool.query(
        `INSERT INTO "user" (id, name, email, "emailVerified", short_id) VALUES ($1, $1, $2, true, $3)`,
        [id, `${id}@moments.test`, newPublicId()],
      );
    }
    // A real card + lineage (FKs), one chat per user.
    const cardId = await cstore.putCard({ name: "Moments fixture" }, null, 1000, null);
    const lineageA = (await cstore.createLineage(A, cardId, "created", 1000)).id;
    const lineageB = (await cstore.createLineage(B, cardId, "created", 1000)).id;
    const chatA = await chats.getOrCreateActiveChat(A, lineageA, cardId, { seedFirstMessage: "Hi" });
    const chatB = await chats.getOrCreateActiveChat(B, lineageB, cardId, { seedFirstMessage: "Hi" });

    const T0 = 1_800_000_000_000;

    console.log("\npost-value trigger");
    check("a character-only chat (the opener) is not a sent message", (await hasSentChatMessage(A)) === false);
    check("nothing pends before the user has chatted", (await pendingMoments(A, { now: T0 })).length === 0);
    await chats.appendMessage(A, chatA.id, { role: "user", content: "hello" });
    check("one user message → sent", (await hasSentChatMessage(A)) === true);
    check("…and the Discord ask pends", JSON.stringify(await pendingMoments(A, { now: T0 })) === JSON.stringify([KEY]));
    check("B (no message of their own) does not pend off A's message", (await pendingMoments(B, { now: T0 })).length === 0);

    console.log("\nshow policy");
    await recordMomentShown(A, KEY, T0);
    let row = await readMoment(A, KEY);
    check("first show: shown_count 1, first = last = now", row?.shownCount === 1 && row.firstShownAt === T0 && row.lastShownAt === T0, JSON.stringify(row));
    check("not pending right after a show", (await pendingMoments(A, { now: T0 + 1000 })).length === 0);
    check("still not pending a day short of the reshow window", (await pendingMoments(A, { now: T0 + (ASK_RESHOW_DAYS - 1) * MS_PER_DAY })).length === 0);
    const T1 = T0 + (ASK_RESHOW_DAYS + 1) * MS_PER_DAY;
    check(`pending again ${ASK_RESHOW_DAYS + 1} days later (injected clock)`, (await pendingMoments(A, { now: T1 })).length === 1);
    await recordMomentShown(A, KEY, T1);
    row = await readMoment(A, KEY);
    check("second show: shown_count 2, first kept, last moved", row?.shownCount === ASK_MAX_SHOWS && row.firstShownAt === T0 && row.lastShownAt === T1, JSON.stringify(row));
    check(`never again after ${ASK_MAX_SHOWS} shows, even 30 days on`, (await pendingMoments(A, { now: T1 + 30 * MS_PER_DAY })).length === 0);

    console.log("\nanswers end it");
    await chats.appendMessage(B, chatB.id, { role: "user", content: "hello" });
    check("B pends once B has chatted", (await pendingMoments(B, { now: T0 })).length === 1);
    await recordMomentAction(B, KEY, "dismissed", T0);
    check("dismissed → never (no show needed first)", (await pendingMoments(B, { now: T0 + 365 * MS_PER_DAY })).length === 0);
    await recordMomentAction(B, KEY, "dismissed", T0 + 5000);
    check("the first answer sticks (dismissed_at not moved)", (await readMoment(B, KEY))?.dismissedAt === T0);
    await recordMomentAction(B, KEY, "clicked", T0 + 9000);
    const bRow = await readMoment(B, KEY);
    check("clicked is stamped beside it, shown_count untouched", bRow?.clickedAt === T0 + 9000 && bRow.shownCount === 0, JSON.stringify(bRow));

    console.log("\nthe membership seam (Session 3)");
    const C = `${A}-fresh`;
    // A third, chatted user with no row: the seam is asked last, and only then.
    await pgPool.query(`INSERT INTO "user" (id, name, email, "emailVerified", short_id) VALUES ($1, $1, $2, true, $3)`, [C, `${C}@moments.test`, newPublicId()]);
    const lineageC = (await cstore.createLineage(C, cardId, "created", 1000)).id;
    const chatC = await chats.getOrCreateActiveChat(C, lineageC, cardId, {});
    await chats.appendMessage(C, chatC.id, { role: "user", content: "hello" });
    let asked = 0;
    const member = async () => {
      asked++;
      return true;
    };
    const notMember = async () => {
      asked++;
      return false;
    };
    check("isAlreadyMember true → not pending", (await pendingMoments(C, { now: T0, isAlreadyMember: member })).length === 0 && asked === 1);
    check("isAlreadyMember false → pending", (await pendingMoments(C, { now: T0, isAlreadyMember: notMember })).length === 1 && asked === 2);
    asked = 0;
    check("the seam is NOT asked when the row already blocks (B is dismissed)", (await pendingMoments(B, { now: T0, isAlreadyMember: member })).length === 0 && asked === 0);
    check("…nor before value (no message yet)", (await pendingMoments(`${A}-nobody`, { now: T0, isAlreadyMember: member })).length === 0 && asked === 0);

    console.log("\nconfig switch");
    const saved = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL;
    process.env.NEXT_PUBLIC_DISCORD_INVITE_URL = "";
    check("blank invite URL → the Discord ask never pends", (await pendingMoments(C, { now: T0 })).length === 0);
    process.env.NEXT_PUBLIC_DISCORD_INVITE_URL = saved;

    console.log("\nisolation");
    check("B's stamps never touched A's row", (await readMoment(A, KEY))?.dismissedAt === null && (await readMoment(A, KEY))?.clickedAt === null);
    check("A's stamps never created a row for B's key beyond B's own", (await pgPool.query(`SELECT count(*)::int AS n FROM user_moment WHERE user_id = $1`, [B])).rows[0]?.n === 1);

    console.log("\naccount deletion");
    await retireDeletedUser({ id: A, email: null, name: null });
    const gone = await pgPool.query(`SELECT 1 FROM user_moment WHERE user_id = $1`, [A]);
    const kept = await pgPool.query(`SELECT 1 FROM user_moment WHERE user_id = $1`, [B]);
    check("retireDeletedUser removes A's rows", gone.rowCount === 0, String(gone.rowCount));
    check("…and leaves B's", kept.rowCount === 1, String(kept.rowCount));
    await pgPool.query(`DELETE FROM user_moment WHERE user_id = $1`, [C]);
    await wipeTestFootprint(pgPool, { ids: [C], keepUsers: false });

    console.log("\nover HTTP (a booted server)");
    loadEnvFile(".env.local");
    server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
      env: {
        ...process.env,
        ...testModerationEnv(),
        NEXT_DIST_DIR: ".next-moments",
        PORT: String(PORT),
        TURNSTILE_SECRET_KEY: "",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
        AUTH_DISABLE_RATELIMIT: "1",
        CHAR_ALLOW_NO_OBSERVABILITY: "1",
        NEXT_PUBLIC_DISCORD_INVITE_URL: process.env.NEXT_PUBLIC_DISCORD_INVITE_URL ?? "",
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
      const session = () => {
        let cookie = "";
        return async (path: string, init: RequestInit = {}, withCookie = true) => {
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
      };
      const f = session();
      const g = session();
      const POST = (action: string) => ({ method: "POST", body: JSON.stringify({ action }) });
      check("GET /api/moments with no session → 401", (await f("/api/moments", {}, false)).status === 401);
      check(`POST /api/moments/${KEY} with no session → 401`, (await f(`/api/moments/${KEY}`, POST("shown"), false)).status === 401);

      const signUp = async (fetcher: typeof f, email: string) => {
        const su = await fetcher("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email, password: HTTP_PASSWORD, name: "Moments" }) });
        const ob = await fetcher("/api/onboarding", { method: "POST", body: JSON.stringify({ birthdate: "1995-06-15", gender: "female" }) });
        return su.status === 200 && ob.status < 300;
      };
      check("user 1 signed up + onboarded", await signUp(f, HTTP_EMAIL));
      check("user 2 signed up + onboarded", await signUp(g, HTTP_EMAIL_2));
      const uid = async (email: string) => String((await pgPool.query(`SELECT id FROM "user" WHERE email = $1`, [email])).rows[0]?.id ?? "");
      const u1 = await uid(HTTP_EMAIL);
      const u2 = await uid(HTTP_EMAIL_2);

      let get = await f("/api/moments");
      let body = MomentsResponseSchema.safeParse(await get.json());
      check("GET → 200, the client schema accepts it; nothing pends before a message", get.status === 200 && body.success && body.data.asks.length === 0 && body.data.achievements.length === 0, `${get.status} ${body.success ? JSON.stringify(body.data) : ""}`);

      // Value delivered: a user message in a chat of their own + an achievement.
      const lineage1 = (await cstore.createLineage(u1, cardId, "created", 1000)).id;
      const chat1 = await chats.getOrCreateActiveChat(u1, lineage1, cardId, {});
      await chats.appendMessage(u1, chat1.id, { role: "user", content: "hello" });
      await unlockAchievement(u1, "first_message");
      get = await f("/api/moments");
      body = MomentsResponseSchema.safeParse(await get.json());
      check("after a message: the ask AND the unseen achievement in ONE body", body.success && body.data.asks[0]?.key === KEY && body.data.achievements[0]?.seenAt === null, body.success ? JSON.stringify(body.data) : "");

      check("POST an unknown key → 400", (await f("/api/moments/rate_the_app", POST("shown"))).status === 400);
      check("POST an unknown action → 400", (await f(`/api/moments/${KEY}`, POST("seen"))).status === 400);
      check("POST malformed JSON → 400", (await f(`/api/moments/${KEY}`, { method: "POST", body: "{" })).status === 400);
      check("POST shown → 200", (await f(`/api/moments/${KEY}`, POST("shown"))).status === 200);
      const r1 = await readMoment(u1, KEY);
      check("…stamps the caller's own row (shown_count 1)", r1?.shownCount === 1 && r1.lastShownAt !== null, JSON.stringify(r1));
      body = MomentsResponseSchema.safeParse(await (await f("/api/moments")).json());
      check("GET after shown → no ask (fresh last_shown_at)", body.success && body.data.asks.length === 0);

      // The IDOR half: user 2 cannot read or stamp user 1's row.
      body = MomentsResponseSchema.safeParse(await (await g("/api/moments")).json());
      check("user 2's GET shows only user 2's state (no ask, no achievement)", body.success && body.data.asks.length === 0 && body.data.achievements.length === 0);
      check("user 2 POST dismissed → 200 (their own row)", (await g(`/api/moments/${KEY}`, POST("dismissed"))).status === 200);
      const r1b = await readMoment(u1, KEY);
      const r2 = await readMoment(u2, KEY);
      check("…user 1's row is untouched", r1b?.dismissedAt === null && r1b.shownCount === 1, JSON.stringify(r1b));
      check("…and user 2's row carries the dismissal", r2 !== null && r2.dismissedAt !== null && r2.shownCount === 0, JSON.stringify(r2));
      check("a forged user id in the body is ignored (identity is the session)", (await g(`/api/moments/${KEY}`, { method: "POST", body: JSON.stringify({ action: "clicked", userId: u1 }) })).status === 200 && (await readMoment(u1, KEY))?.clickedAt === null);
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
