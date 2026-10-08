// L1 — the legal hold (src/lib/community/legal-hold.ts), against the real DB
// and a real booted server.
//
//   npm run test:legal-hold
//
// The acceptance list from legal-resilience-plan.md (slice S1):
//   1. a user deleted past the retention window but HELD is not erased by the
//      sweep, and their image bytes survive the blob probe;
//   2. banUser on a held user tombstones (and signs out) but purges no bytes —
//      and the sessions it deletes are copied into the hold first;
//   3. releasing the hold lets the next sweep erase and the probe delete;
//   4. deleteUserImage / deleteLineage / deletePersona / clearChat /
//      truncateMessages / deleteChatsForCharacter refuse a held user with
//      LegalHoldError, and an HTTP route answers a generic 409;
//   5. Better Auth account deletion is refused (403) under a hold, and works
//      again once it is released;
//   6. an expired hold gates nothing;
//   7. another user's identical data is untouched throughout.
// Plus: a hold narrowed to ONE image hash protects exactly that image.
//
// NOT exercised behaviourally: the llm_task_run raw-body prune (door 1b) —
// proving it needs a zero-day retention run, which would scrub every raw task
// body in the dev database. Its wiring is pinned by legal-hold.test.ts.

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import sharp from "sharp";
import { ensureDatabaseUrl, loadEnvFile, setTestModerationConfig } from "./test-support.ts";
import { seedLineage, shortIdSql } from "./lib/test-ids.mjs";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

ensureDatabaseUrl();
setTestModerationConfig();

const RUN = Date.now();
const HELD = `lh-held-${RUN}`;
const OTHER = `lh-other-${RUN}`;
const EXPIRED = `lh-expired-${RUN}`;
const GONE = `lh-gone-${RUN}`; // a deleted account under hold
const GONE_FREE = `lh-gone-free-${RUN}`; // a deleted account NOT under hold
const ADMIN = `lh-admin-${RUN}`;
const USERS = [HELD, OTHER, EXPIRED, ADMIN];
const ALL_IDS = [...USERS, GONE, GONE_FREE];
const DAY_MS = 86_400_000;
const SESSION_IP = "198.51.100.91";

const PORT = Number(process.env.LEGAL_HOLD_PORT ?? 3196);
const BASE = `http://localhost:${PORT}`;
const HTTP_EMAIL = `lh-http-${RUN}@local.dev`;
const HTTP_PASSWORD = "password12345";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}
async function rejectsWithHold(name: string, fn: () => Promise<unknown>, LegalHoldError: new (door: string) => Error): Promise<void> {
  try {
    await fn();
    check(name, false, "resolved — the door did not refuse");
  } catch (err) {
    check(name, err instanceof LegalHoldError, String(err));
  }
}

async function main(): Promise<void> {
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const hold = await import("../src/lib/community/legal-hold.ts");
  const { putBlob, blobExists, deleteBlob } = await import("../src/lib/images/blobs.ts");
  const { deleteBlobIfUnreferenced } = await import("../src/lib/images/store.ts");
  const { deleteUserImage } = await import("../src/lib/images/library.ts");
  const { deleteLineage } = await import("../src/lib/characters/character-store.ts");
  const { createPersona, deletePersona } = await import("../src/lib/personas/personas.ts");
  const { clearChat, truncateMessages, deleteChatsForCharacter } = await import("../src/lib/chat/chats.ts");
  const { eraseExpiredDeletedAccounts, DELETED_ACCOUNT_RETENTION_DAYS } = await import("../src/lib/auth/account-erasure.ts");
  const { banUser } = await import("../src/lib/community/removal.ts");

  const hashes: string[] = [];
  const count = async (sql: string, args: unknown[]): Promise<number> =>
    Number((await pgPool.query<{ n: number }>(sql, args)).rows[0]?.n ?? 0);

  async function seedUser(id: string, role = "user"): Promise<void> {
    await pgPool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", short_id, role) VALUES ($1, $1, $2, true, $3, $4)`,
      [id, `${id}@example.test`, `lh${randomBytes(5).toString("hex")}`, role],
    );
  }
  async function seedSession(userId: string, ip: string): Promise<void> {
    await pgPool.query(
      `INSERT INTO session (id, "expiresAt", token, "createdAt", "updatedAt", "ipAddress", "userAgent", "userId")
       VALUES ($1, now() + interval '7 days', $1, now(), now(), $2, 'lh-ua', $3)`,
      [`lh-sess-${randomUUID()}`, ip, userId],
    );
  }
  /** A generated image row + its bytes in the blob store. */
  async function seedImage(userId: string, lineageId: string, verdict: "allow" | "refuse"): Promise<{ id: string; ref: string; hash: string }> {
    const bytes = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: randomBytes(1)[0] ?? 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();
    const hash = (await import("node:crypto")).createHash("sha256").update(Buffer.concat([bytes, randomBytes(8)])).digest("hex");
    hashes.push(hash);
    await putBlob(hash, bytes);
    const id = randomUUID();
    await pgPool.query(
      `INSERT INTO generated_image
         (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, user_prompt,
          negative, params, explicit, screen_verdict, screen_reason, created_at)
       VALUES ($1, ${shortIdSql()},$2,$3,NULL,$4,'realistic','adult, a test portrait','a test portrait',
               NULL,'{}'::jsonb,false,$5,NULL,$6)`,
      [id, userId, lineageId, hash, verdict, Date.now()],
    );
    const ref = String((await pgPool.query(`SELECT short_id FROM generated_image WHERE id = $1`, [id])).rows[0]?.short_id);
    return { id, ref, hash };
  }
  async function seedChat(userId: string, lineageId: string): Promise<string> {
    const chatId = `${userId}-chat`;
    const now = Date.now();
    await pgPool.query(
      `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
       VALUES ($1,${shortIdSql()},$2,'charX',$4,'held chat',$3,$3)`,
      [chatId, userId, now, lineageId],
    );
    await pgPool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at) VALUES ($1,$2,0,'user','evidence message',$3)`,
      [`${chatId}-m0`, chatId, now],
    );
    return chatId;
  }
  async function tombstone(userId: string, ageDays: number): Promise<void> {
    await pgPool.query(
      `INSERT INTO deleted_account_audit (id, data, updated_at) VALUES ($1,$2,$3)`,
      [userId, JSON.stringify({ userId, email: `${userId}@x.test`, name: "X", deletedAt: new Date(Date.now() - ageDays * DAY_MS).toISOString() }), Date.now()],
    );
  }
  const erasedAt = async (userId: string): Promise<string | null> =>
    ((await pgPool.query<{ v: string | null }>(`SELECT data->>'contentErasedAt' AS v FROM deleted_account_audit WHERE id = $1`, [userId])).rows[0]?.v ?? null);

  let server: ChildProcess | null = null;
  try {
    for (const u of USERS) await seedUser(u, u === ADMIN ? "admin" : "user");
    const lineages: Record<string, string> = {};
    for (const u of [HELD, OTHER, EXPIRED, GONE, GONE_FREE]) lineages[u] = await seedLineage(pgPool, u, `${u}-lin`, "charX");
    const lin = (u: string): string => lineages[u] ?? "";
    await seedSession(HELD, SESSION_IP);
    const heldImg = await seedImage(HELD, lin(HELD), "allow");
    const heldRefused = await seedImage(HELD, lin(HELD), "refuse");
    const otherImg = await seedImage(OTHER, lin(OTHER), "allow");
    const otherRefused = await seedImage(OTHER, lin(OTHER), "refuse");
    const otherNarrow = await seedImage(OTHER, lin(OTHER), "refuse");
    // The user-facing door only ever finds non-refused images, so the door
    // test needs its own narrowed hold on a normal one.
    const otherNarrowAllowed = await seedImage(OTHER, lin(OTHER), "allow");
    const expiredImg = await seedImage(EXPIRED, lin(EXPIRED), "allow");
    const heldChat = await seedChat(HELD, lin(HELD));
    await seedChat(GONE, lin(GONE));
    await seedChat(GONE_FREE, lin(GONE_FREE));
    const heldPersona = await createPersona(HELD, { name: "Held persona" });
    const otherPersona = await createPersona(OTHER, { name: "Other persona" });

    // ── placement ───────────────────────────────────────────────────────────
    console.log("\nplacing holds");
    const h = await hold.placeHold({
      userId: HELD,
      placedBy: ADMIN,
      reason: "csam_report",
      until: hold.holdUntil(hold.HOLD_DAYS_US),
      reference: "CT-123",
    });
    check("an account hold is active for the held user", (await hold.activeHoldForUser(HELD))?.id === h.id);
    check("…and for nobody else", (await hold.activeHoldForUser(OTHER)) === null);
    check(
      "placement wrote a moderation_action 'hold' row naming the hold",
      (await count(`SELECT count(*)::int AS n FROM moderation_action WHERE action = 'hold' AND target_id = $1 AND cascade->'hold'->>'id' = $2`, [HELD, h.id])) === 1,
    );
    const snap0 = hold.HeldSessionSchema.array().safeParse(h.sessionSnapshot);
    check("placement snapshotted the user's login sessions (IP kept)", snap0.success && snap0.data.some((s) => s.ipAddress === SESSION_IP), JSON.stringify(h.sessionSnapshot));
    // An EXPIRED hold — placed directly with an end in the past.
    await pgPool.query(
      `INSERT INTO legal_hold (id, user_id, reason, placed_by, placed_at, until) VALUES ($1,$2,'other',$3,$4,$5)`,
      [`lh-exp-${RUN}`, EXPIRED, ADMIN, Date.now() - 2 * DAY_MS, Date.now() - DAY_MS],
    );
    check("an expired hold is not active", (await hold.activeHoldForUser(EXPIRED)) === null);
    // A hold narrowed to ONE of OTHER's images.
    await hold.placeHold({ userId: OTHER, placedBy: ADMIN, reason: "takedown", until: hold.holdUntil(hold.HOLD_DAYS_CA), imageHash: otherNarrow.hash });
    await hold.placeHold({ userId: OTHER, placedBy: ADMIN, reason: "takedown", until: hold.holdUntil(hold.HOLD_DAYS_CA), imageHash: otherNarrowAllowed.hash });
    check("an image-narrowed hold does NOT hold the whole account", (await hold.activeHoldForUser(OTHER)) === null);

    // ── 4. the user-action doors ────────────────────────────────────────────
    console.log("\n4. destructive doors refuse a held user");
    await rejectsWithHold("deleteUserImage", () => deleteUserImage(HELD, heldImg.ref), hold.LegalHoldError);
    await rejectsWithHold("deleteLineage", () => deleteLineage(HELD, lin(HELD)), hold.LegalHoldError);
    await rejectsWithHold("deletePersona", () => deletePersona(HELD, heldPersona.id), hold.LegalHoldError);
    await rejectsWithHold("clearChat", () => clearChat(HELD, heldChat), hold.LegalHoldError);
    await rejectsWithHold("truncateMessages", () => truncateMessages(HELD, heldChat, 0), hold.LegalHoldError);
    await rejectsWithHold("deleteChatsForCharacter", () => deleteChatsForCharacter(HELD, lin(HELD)), hold.LegalHoldError);
    check("the held image row survived", (await count(`SELECT count(*)::int AS n FROM generated_image WHERE id = $1`, [heldImg.id])) === 1);
    check("the held lineage survived", (await count(`SELECT count(*)::int AS n FROM character_lineage WHERE id = $1`, [lin(HELD)])) === 1);
    check("the held chat + message survived", (await count(`SELECT count(*)::int AS n FROM chat_message WHERE chat_id = $1`, [heldChat])) === 1);
    check("the held persona survived", (await count(`SELECT count(*)::int AS n FROM persona WHERE user_id = $1`, [HELD])) === 1);

    console.log("\n6/7. expired holds and other users are untouched");
    check("an EXPIRED hold gates nothing: deleteUserImage succeeds", await deleteUserImage(EXPIRED, expiredImg.ref));
    check("user B: deleteUserImage succeeds", await deleteUserImage(OTHER, otherImg.ref));
    await deletePersona(OTHER, otherPersona.id);
    check("user B: deletePersona succeeds", (await count(`SELECT count(*)::int AS n FROM persona WHERE user_id = $1`, [OTHER])) === 0);
    await rejectsWithHold("user B's image-narrowed hold refuses deleting THAT image", () => deleteUserImage(OTHER, otherNarrowAllowed.ref), hold.LegalHoldError);

    // ── 9. the blob probe ───────────────────────────────────────────────────
    console.log("\n9. the blob probe (every byte-loss path converges here)");
    // A 'refuse' row does not keep bytes by itself — only the hold can.
    await deleteBlobIfUnreferenced(heldRefused.hash);
    check("held account: bytes behind a refuse-only row SURVIVE the probe", await blobExists(heldRefused.hash));
    await deleteBlobIfUnreferenced(otherNarrow.hash);
    check("image-narrowed hold: those bytes SURVIVE the probe", await blobExists(otherNarrow.hash));
    await deleteBlobIfUnreferenced(otherRefused.hash);
    check("user B, no hold: bytes behind a refuse-only row are DELETED", !(await blobExists(otherRefused.hash)));

    // ── 1. the erasure sweep ────────────────────────────────────────────────
    console.log("\n1. the deleted-account erasure sweep");
    await hold.placeHold({ userId: GONE, placedBy: ADMIN, reason: "law_enforcement", until: hold.holdUntil(hold.HOLD_DAYS_CA) });
    await tombstone(GONE, DELETED_ACCOUNT_RETENTION_DAYS + 10);
    await tombstone(GONE_FREE, DELETED_ACCOUNT_RETENTION_DAYS + 10);
    await eraseExpiredDeletedAccounts();
    check("a held deleted account is NOT erased (tombstone unstamped)", (await erasedAt(GONE)) === null);
    check("…its chat survives", (await count(`SELECT count(*)::int AS n FROM chat WHERE user_id = $1`, [GONE])) === 1);
    check("an unheld deleted account past the window IS erased", (await erasedAt(GONE_FREE)) !== null);
    check("…its chat is gone", (await count(`SELECT count(*)::int AS n FROM chat WHERE user_id = $1`, [GONE_FREE])) === 0);

    // ── 2. ban under hold ───────────────────────────────────────────────────
    console.log("\n2. banUser on a held user");
    await seedSession(HELD, "198.51.100.92"); // a session that appears AFTER placement
    const ban = await banUser({ adminUserId: ADMIN, userId: HELD, reason: "underage" });
    check("the ban succeeds (tombstoning is never gated)", ban.ok, JSON.stringify(ban));
    check("the held user is signed out (sessions deleted)", (await count(`SELECT count(*)::int AS n FROM session WHERE "userId" = $1`, [HELD])) === 0);
    const after = hold.HeldSessionSchema.array().safeParse(
      (await pgPool.query(`SELECT session_snapshot FROM legal_hold WHERE id = $1`, [h.id])).rows[0]?.session_snapshot,
    );
    check(
      "…but the session the ban deleted was copied into the hold first",
      after.success && after.data.some((s) => s.ipAddress === "198.51.100.92" && s.capturedBy.startsWith("ban:")),
      JSON.stringify(after),
    );
    check("bytes stay after the ban", (await blobExists(heldImg.hash)) && (await blobExists(heldRefused.hash)));

    // ── 3. release ──────────────────────────────────────────────────────────
    console.log("\n3. release");
    const rel = await hold.releaseHold(h.id, ADMIN);
    check("release succeeds and is audited", rel.ok && (await count(`SELECT count(*)::int AS n FROM moderation_action WHERE action = 'release_hold' AND target_id = $1`, [HELD])) === 1);
    check("a second release is refused, not repeated", (await hold.releaseHold(h.id, ADMIN)).ok === false);
    check("the row is kept as the audit (release is a write)", (await count(`SELECT count(*)::int AS n FROM legal_hold WHERE id = $1 AND released_at IS NOT NULL`, [h.id])) === 1);
    await deleteBlobIfUnreferenced(heldRefused.hash);
    check("after release the probe deletes the unreferenced bytes", !(await blobExists(heldRefused.hash)));
    check("after release deleteUserImage succeeds", await deleteUserImage(HELD, heldImg.ref));
    const goneHold = (await pgPool.query(`SELECT id FROM legal_hold WHERE user_id = $1`, [GONE])).rows[0]?.id as string;
    await hold.releaseHold(goneHold, ADMIN);
    await eraseExpiredDeletedAccounts();
    check("after release the next sweep erases the deleted account", (await erasedAt(GONE)) !== null);

    // ── 4/5 over HTTP ───────────────────────────────────────────────────────
    console.log("\n4/5. over HTTP (a booted server)");
    loadEnvFile(".env.local");
    server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
      env: {
        ...process.env,
        NEXT_DIST_DIR: ".next-legal-hold",
        PORT: String(PORT),
        TURNSTILE_SECRET_KEY: "",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
        AUTH_DISABLE_RATELIMIT: "1",
      },
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) {
      try {
        up = (await fetch(`${BASE}/api/auth/get-session`)).status < 500;
      } catch {
        /* not up yet */
      }
      if (!up) await new Promise((r) => setTimeout(r, 1000));
    }
    check("server booted", up);
    if (up) {
      let cookie = "";
      const jar = (res: Response) => {
        const set = res.headers.getSetCookie();
        const map = new Map(cookie ? cookie.split("; ").map((c) => [c.split("=")[0], c]) : []);
        for (const c of set) {
          const first = c.split(";")[0] ?? "";
          map.set(first.split("=")[0], first);
        }
        cookie = [...map.values()].join("; ");
      };
      const f = async (path: string, init: RequestInit = {}) => {
        const res = await fetch(`${BASE}${path}`, {
          ...init,
          headers: { "Content-Type": "application/json", Origin: BASE, Cookie: cookie, ...(init.headers ?? {}) },
        });
        jar(res);
        return res;
      };
      await f("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email: HTTP_EMAIL, password: HTTP_PASSWORD, name: "Hold Http" }) });
      const signin = await f("/api/auth/sign-in/email", { method: "POST", body: JSON.stringify({ email: HTTP_EMAIL, password: HTTP_PASSWORD }) });
      check("signed in", signin.ok, String(signin.status));
      const httpUserId = String((await pgPool.query(`SELECT id FROM "user" WHERE email = $1`, [HTTP_EMAIL])).rows[0]?.id ?? "");
      ALL_IDS.push(httpUserId);
      const created = await f("/api/personas", { method: "POST", body: JSON.stringify({ name: "Http persona" }) });
      const persona = ((await created.json()) as { persona?: { id?: string } }).persona;
      check("created a persona over HTTP", created.status === 201 && !!persona?.id, String(created.status));
      const httpHold = await hold.placeHold({ userId: httpUserId, placedBy: ADMIN, reason: "other", until: hold.holdUntil(hold.HOLD_DAYS_CA) });

      const del = await f(`/api/personas/${encodeURIComponent(persona?.id ?? "")}`, { method: "DELETE" });
      const delBody = (await del.json()) as { error?: string; code?: string };
      check("DELETE /api/personas/[id] under hold → 409 conflict", del.status === 409 && delBody.code === "conflict", `${del.status} ${JSON.stringify(delBody)}`);
      check("…with a generic message that never says 'legal' or 'hold'", !/legal|hold|csam|police/i.test(delBody.error ?? ""), delBody.error);

      const delUser = await f("/api/auth/delete-user", { method: "POST", body: JSON.stringify({ password: HTTP_PASSWORD }) });
      const delUserText = await delUser.text();
      check("Better Auth delete-user under hold → 403", delUser.status === 403, `${delUser.status} ${delUserText.slice(0, 160)}`);
      check("…and the account row still exists", (await count(`SELECT count(*)::int AS n FROM "user" WHERE id = $1`, [httpUserId])) === 1);
      check("…with no 'legal hold' wording in the response", !/legal|hold/i.test(delUserText), delUserText.slice(0, 160));

      await hold.releaseHold(httpHold.id, ADMIN);
      const delUser2 = await f("/api/auth/delete-user", { method: "POST", body: JSON.stringify({ password: HTTP_PASSWORD }) });
      check("after release, delete-user succeeds", delUser2.ok, `${delUser2.status} ${(await delUser2.text()).slice(0, 160)}`);
      check("…and the account row is gone", (await count(`SELECT count(*)::int AS n FROM "user" WHERE id = $1`, [httpUserId])) === 0);
    }
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
    await wipeTestFootprint(pgPool, { ids: ALL_IDS.filter(Boolean), keepUsers: false });
    await pgPool.query(`DELETE FROM deleted_account_audit WHERE id = ANY($1)`, [ALL_IDS.filter(Boolean)]);
    for (const hash of hashes) await deleteBlob(hash).catch(() => {});
    await pgPool.end();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0 || pass === 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
