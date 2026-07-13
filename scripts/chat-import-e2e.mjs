// Chat import/export over the REAL HTTP stack. This is where the security claims are
// actually proven — the lib tests can't see a route guard, a response header, or a
// rate limiter.
//
//   Run: npm run test:chat-import:e2e
//
// Boots an isolated `next dev` on its own port + NEXT_DIST_DIR (never touches the
// dev server's .next), signs up two real users, and tries to make each one reach the
// other's data.

import { spawn } from "child_process";
import { readFileSync } from "fs";
import pg from "pg";

const PORT = Number(process.env.CHATIMPORT_PORT ?? 3195);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL_A = `import-a-${RUN}@local.dev`;
const EMAIL_B = `import-b-${RUN}@local.dev`;
// The burst test gets its OWN user: the limiter is per-user, so sharing one with the
// functional tests would let them starve each other's budget (they did, first time).
const EMAIL_C = `import-c-${RUN}@local.dev`;
const PASSWORD = "password12345";

// Low enough that the burst test trips it quickly, high enough that the functional
// flow above it (≈8 import-bucket calls for user A) never runs out.
const IMPORT_PER_MIN = 12;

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
function section(n) {
  console.log(`\n\x1b[1m${n}\x1b[0m`);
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

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-chatimport)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-chatimport",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_IMPORT_RATE_PER_MIN: String(IMPORT_PER_MIN),
      // The worker would otherwise churn through backfill jobs during the test.
      CHAR_MEMORY_JOB_INTERVAL_MS: "0",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

async function waitForServer(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/auth/get-session`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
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

async function signIn(email) {
  await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password: PASSWORD, name: email.split("@")[0] }),
  }).catch(() => {});
  const signin = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!signin.ok) throw new Error(`sign-in failed: ${signin.status} ${await signin.text()}`);
  let cookie = cookiesFrom(signin);
  return async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = BASE;
    const res = await fetch(`${BASE}${path}`, { ...opts, headers });
    cookie = cookiesFrom(res, cookie);
    return res;
  };
}

const HEADER = { chat_metadata: { note_prompt: "" }, user_name: "unused", character_name: "unused" };
const mkMsg = (over = {}) => ({
  name: "Akiko",
  is_user: false,
  is_system: false,
  send_date: "2026-05-29T11:37:59.288Z",
  mes: "Hello there.",
  extra: {},
  ...over,
});
const chatFile = (...msgs) => [HEADER, ...msgs].map((l) => JSON.stringify(l)).join("\n");

function filePart(name, content) {
  return new File([content], name, { type: "application/octet-stream" });
}

/** Import a character card so there's something to attach a chat to. */
async function createCharacter(f, name) {
  const card = {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: { name, description: `${name} is a test character.`, first_mes: "Hi!" },
  };
  const form = new FormData();
  form.append("file", new File([JSON.stringify(card)], `${name}.json`, { type: "application/json" }));
  const res = await f("/api/import/upload", { method: "POST", body: form });
  if (!res.ok) throw new Error(`card import failed: ${res.status} ${await res.text()}`);
  const body = await res.json();
  return body.characterId; // = lineageId
}

async function analyze(f, files) {
  const form = new FormData();
  for (const [name, content] of files) form.append("files", filePart(name, content));
  const res = await f("/api/chats/import/analyze", { method: "POST", body: form });
  return { res, body: await res.json().catch(() => ({})) };
}

async function commit(f, files, selections) {
  const form = new FormData();
  for (const [name, content] of files) form.append("files", filePart(name, content));
  form.append("selections", JSON.stringify({ selections }));
  const res = await f("/api/chats/import/commit", { method: "POST", body: form });
  return { res, body: await res.json().catch(() => ({})) };
}

async function cleanupUsers() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    for (const email of [EMAIL_A, EMAIL_B, EMAIL_C]) {
      const { rows } = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
      const id = rows[0]?.id;
      if (!id) continue;
      await pool.query(`DELETE FROM chat_memory_job WHERE user_id = $1`, [id]).catch(() => {});
      await pool
        .query(
          `DELETE FROM character_lineage_history WHERE lineage_id IN (SELECT id FROM character_lineage WHERE user_id = $1)`,
          [id]
        )
        .catch(() => {});
      for (const t of [
        "chat",
        "chat_active",
        "chat_archive",
        "chat_deleted",
        "chat_rate_hit",
        "character_pointer",
        "character_lineage",
        "character_imported",
        "user_secret",
        "persona_pref",
        "persona",
      ]) {
        await pool.query(`DELETE FROM ${t} WHERE user_id = $1`, [id]).catch(() => {});
      }
      await pool.query(`DELETE FROM user_settings WHERE id = $1`, [id]).catch(() => {});
      await pool.query(`DELETE FROM "user" WHERE id = $1`, [id]).catch(() => {});
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

async function run() {
  section("Auth — no session, no data");
  const noAuth = await fetch(`${BASE}/api/chats/import/analyze`, {
    method: "POST",
    headers: { Origin: BASE },
    body: new FormData(),
  });
  check("POST /api/chats/import/analyze without a session → 401", noAuth.status === 401, `status ${noAuth.status}`);
  const noAuthExport = await fetch(`${BASE}/api/chat-sessions/whatever/export`, { headers: { Origin: BASE } });
  check("GET  …/export without a session → 401", noAuthExport.status === 401, `status ${noAuthExport.status}`);

  const a = await signIn(EMAIL_A);
  const b = await signIn(EMAIL_B);
  const lineageA = await createCharacter(a, "Akiko");
  const lineageB = await createCharacter(b, "Bee");

  section("Analyze — the review model (writes nothing)");
  const good = chatFile(mkMsg(), mkMsg({ name: "Navid", is_user: true, mes: "Hi." }));
  const { res: aRes, body: aBody } = await analyze(a, [["Akiko - chat.jsonl", good]]);
  check("analyze → 200", aRes.status === 200, `status ${aRes.status}`);
  const row = aBody.files?.[0];
  check("auto-matches the character by name", row?.matchedLineageId === lineageA, JSON.stringify(row?.matchedLineageId));
  check("status is ready", row?.status === "ready");
  check("message count is reported", row?.messageCount === 2);
  check("the user's own characters are offered", aBody.characters?.some((c) => c.lineageId === lineageA));

  section("Analyze — the failure paths a user will actually hit");
  const { body: badBody } = await analyze(a, [["broken.jsonl", "not json at all\nnope"]]);
  check("an unparsable file is reported, not imported", badBody.files?.[0]?.reason === "not_jsonl");

  const groupChat = chatFile(mkMsg({ name: "Debbie" }), mkMsg({ name: "Tesla" }), mkMsg({ name: "Rachel" }));
  const { body: groupBody } = await analyze(a, [["group.jsonl", groupChat]]);
  check("a group chat is SKIPPED with a stated reason", groupBody.files?.[0]?.reason === "group_chat");
  check("…and the reason names the speakers", /Debbie/.test(groupBody.files?.[0]?.detail ?? ""));

  const wrongExt = new FormData();
  wrongExt.append("files", filePart("chat.txt", good));
  const extRes = await a("/api/chats/import/analyze", { method: "POST", body: wrongExt });
  check("a wrong-extension file → 415", extRes.status === 415, `status ${extRes.status}`);

  const oversized = new FormData();
  oversized.append("files", filePart("huge.jsonl", "x".repeat(9 * 1024 * 1024))); // > MAX_FILE_BYTES (8 MB)
  const bigRes = await a("/api/chats/import/analyze", { method: "POST", body: oversized });
  check("an oversized file → 413", bigRes.status === 413, `status ${bigRes.status}`);

  // The regression that started all this: Next's middleware body buffer defaults to
  // 10 MB and TRUNCATES past it, so a genuinely large (but legal) chat used to die as
  // a confusing "Invalid form data". A real 1023-message ST chat is ~4.3 MB.
  const bigButLegal = chatFile(...Array.from({ length: 4000 }, (_, i) => mkMsg({ mes: "y".repeat(1200) + i })));
  const { res: bigOk, body: bigBody } = await analyze(a, [["long.jsonl", bigButLegal]]);
  check(
    `a legitimately large chat (${(bigButLegal.length / 1024 / 1024).toFixed(1)} MB, 4000 msgs) imports — not truncated`,
    bigOk.status === 200 && bigBody.files?.[0]?.messageCount === 4000,
    `status ${bigOk.status} count ${bigBody.files?.[0]?.messageCount}`
  );

  const badForm = await a("/api/chats/import/analyze", {
    method: "POST",
    headers: { "Content-Type": "multipart/form-data; boundary=nope" },
    body: "garbage",
  });
  check("malformed multipart → 400 (not a 500)", badForm.status === 400, `status ${badForm.status}`);

  section("Commit — and its trust boundary");
  const sha = aBody.files[0].sha256;
  const { res: cRes, body: cBody } = await commit(a, [["Akiko - chat.jsonl", good]], [{ sha256: sha, lineageId: lineageA }]);
  check("commit → 200", cRes.status === 200, `status ${cRes.status}`);
  check("the chat was imported", cBody.results?.[0]?.ok === true, JSON.stringify(cBody.results?.[0]));
  const chatId = cBody.results?.[0]?.chatId;

  const { body: dupBody } = await commit(a, [["Akiko - chat.jsonl", good]], [{ sha256: sha, lineageId: lineageA }]);
  check("re-committing the same bytes is refused as a duplicate", dupBody.results?.[0]?.ok === false);

  section("🔒 Security — cross-user isolation (the IDOR tests)");
  const { body: idorBody } = await commit(
    b,
    [["Akiko - chat.jsonl", good]],
    [{ sha256: sha, lineageId: lineageA }] // B pointing at A's character
  );
  check(
    "user B CANNOT import into user A's character (forged lineageId)",
    idorBody.results?.[0]?.ok === false,
    idorBody.results?.[0]?.ok ? "IMPORTED — IDOR!" : ""
  );

  const bReadsA = await b(`/api/chat-sessions/${encodeURIComponent(chatId)}/export`);
  check(
    "user B CANNOT export user A's chat → 404 (not 403, so ids can't be enumerated)",
    bReadsA.status === 404,
    `status ${bReadsA.status}`
  );
  const bBackfill = await b(`/api/chat-sessions/${encodeURIComponent(chatId)}/memory/backfill`);
  check("user B CANNOT read the backfill quote for A's chat → 404", bBackfill.status === 404, `status ${bBackfill.status}`);

  section("Export — the download, and what it must not contain");
  const exp = await a(`/api/chat-sessions/${encodeURIComponent(chatId)}/export`);
  check("owner CAN export their own chat → 200", exp.status === 200, `status ${exp.status}`);
  const disposition = exp.headers.get("content-disposition") ?? "";
  check("Content-Disposition: attachment", /^attachment;/.test(disposition), disposition);
  check("…with a sanitized filename (no CR/LF/quote injection)", /filename="[a-z0-9_.-]+"$/.test(disposition.trim()), disposition);
  check("X-Content-Type-Options: nosniff", exp.headers.get("x-content-type-options") === "nosniff");
  check("not an HTML content type", /ndjson/.test(exp.headers.get("content-type") ?? ""));
  check("Cache-Control: no-store", /no-store/.test(exp.headers.get("cache-control") ?? ""));

  const body = await exp.text();
  const lines = body.split("\n");
  const header = JSON.parse(lines[0]);
  check(
    "line 1 satisfies ST's import gate (user_name | name | chat_metadata)",
    header.user_name !== undefined || header.name !== undefined || header.chat_metadata !== undefined
  );
  check("one message per line", lines.length === 3, `lines=${lines.length}`);
  check(
    "the export carries NO admin/billing fields",
    !/generations|promptTokens|completionTokens|totalTokens|costUsd|exportedBy|tokenSource|ttftMs/.test(body)
  );
  check("…and no other user's anything", !body.includes(EMAIL_B));

  const crossSite = await a(`/api/chat-sessions/${encodeURIComponent(chatId)}/export`, {
    headers: { "Sec-Fetch-Site": "cross-site" },
  });
  check(
    "a cross-site drive-by download is refused → 403 (SameSite=Lax would send the cookie)",
    crossSite.status === 403,
    `status ${crossSite.status}`
  );

  section("Rate limiting — 429 + Retry-After");
  // A dedicated user, so the burst below can't eat the budget the tests above rely on.
  const c = await signIn(EMAIL_C);
  let limited = null;
  for (let i = 0; i < IMPORT_PER_MIN + 3; i++) {
    const r = await c("/api/chats/import/analyze", { method: "POST", body: new FormData() });
    if (r.status === 429) {
      limited = r;
      break;
    }
  }
  check("a burst of imports is rate-limited → 429", limited !== null, "never tripped");
  if (limited) {
    const retryAfter = Number(limited.headers.get("retry-after"));
    check("…with a Retry-After header", Number.isFinite(retryAfter) && retryAfter > 0, String(retryAfter));
    check("…that is <= the 1h cap (RETRY_AFTER_CAP_SEC)", retryAfter <= 3600, String(retryAfter));
    const rlBody = await limited.json().catch(() => ({}));
    check("…and a machine-readable code", rlBody.code === "rate_limited");
  }
}

async function main() {
  loadEnvLocal();
  let server = null;
  try {
    if (!EXTERNAL) {
      server = bootServer();
      const up = await waitForServer();
      if (!up) {
        console.log("  \x1b[31m✗ server did not become ready in time\x1b[0m");
        process.exitCode = 2;
        return;
      }
    }
    await run();
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await cleanupUsers().catch((e) => console.error("cleanup failed:", e));
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
  }
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exitCode = fail === 0 && pass > 0 ? 0 : 1;
}

main();
