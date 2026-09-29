// VT-118: /settings/account lists sessions through our own route
// (GET /api/account/sessions → lib/auth/sessions.ts), because Better Auth's
// list is fresh-gated and 403'd from a session's second day. This suite pins
// the half that makes that safe: the read is scoped by userId at the data
// layer (hygiene rule 6), returns only unexpired rows, and never another
// user's session. Needs Postgres (DATABASE_URL); no server.
//
//   npm run test:account-sessions

import { ensureDatabaseUrl } from "./test-support.ts";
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

const A = "acctSessionsTestA";
const B = "acctSessionsTestB";
const DAY = 86_400_000;

async function main() {
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { listActiveSessions } = await import("../src/lib/auth/sessions.ts");
  const { newPublicId } = await import("../src/lib/short-id.ts");
  const { AccountSessionsResponseSchema } = await import("../src/lib/validators.ts");
  const cleanup = () => wipeTestFootprint(pgPool, { ids: [A, B], keepUsers: false });
  await cleanup();
  try {
    for (const id of [A, B]) {
      await pgPool.query(
        `INSERT INTO "user" (id, name, email, "emailVerified", short_id) VALUES ($1, $1, $2, true, $3)`,
        [id, `${id}@sessions.test`, newPublicId()],
      );
    }
    const now = Date.now();
    const rows: [string, string, number, number][] = [
      // [id, userId, createdAt, expiresAt] — A's first is 3 days old: the
      // case Better Auth's fresh gate refused.
      ["sessA-old", A, now - 3 * DAY, now + 4 * DAY],
      ["sessA-new", A, now - DAY / 24, now + 7 * DAY],
      ["sessA-expired", A, now - 9 * DAY, now - 2 * DAY],
      ["sessB", B, now - DAY / 24, now + 7 * DAY],
    ];
    for (const [id, userId, created, expires] of rows) {
      await pgPool.query(
        `INSERT INTO session (id, token, "userId", "createdAt", "updatedAt", "expiresAt", "userAgent", "ipAddress")
         VALUES ($1, $1 || '-token', $2, $3, $3, $4, 'Mozilla/5.0 (Macintosh)', '127.0.0.1')`,
        [id, userId, new Date(created), new Date(expires)],
      );
    }

    const a = await listActiveSessions(A);
    check("A sees exactly its two unexpired sessions, newest first",
      JSON.stringify(a.map((s) => s.id)) === JSON.stringify(["sessA-new", "sessA-old"]), JSON.stringify(a.map((s) => s.id)));
    check("a 3-day-old session is listed (the fresh gate's case)", a.some((s) => s.id === "sessA-old"));
    check("an expired session is not listed", !a.some((s) => s.id === "sessA-expired"));
    check("A never sees B's session", !a.some((s) => s.id === "sessB" || s.token === "sessB-token"));
    const b = await listActiveSessions(B);
    check("B sees only its own session", b.length === 1 && b[0]?.id === "sessB");
    check("an unknown user sees nothing", (await listActiveSessions("acctSessionsTestNobody")).length === 0);

    // The wire shape the client parses (one declaration, rule 11), and dates
    // the client can render.
    const wire = AccountSessionsResponseSchema.safeParse(JSON.parse(JSON.stringify({ sessions: a })));
    check("the response parses with the client's schema", wire.success, wire.success ? "" : wire.error.message);
    const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    check("createdAt/expiresAt go out as ISO 8601", a.every((s) => ISO.test(s.createdAt) && ISO.test(s.expiresAt)), a[0]?.createdAt);
  } finally {
    const { failures } = await cleanup();
    if (failures.length) fail++;
    await pgPool.end();
  }
  console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
