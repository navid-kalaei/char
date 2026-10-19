// Live end-to-end storage smoke test (hardening Phase 5).
//
// Proves the migrated stores round-trip through the REAL HTTP routes → lib →
// Postgres, which the per-store integration tests don't cover (they call the lib
// directly). It exercises personas, settings, character create, chat sessions,
// and archive/restore, asserting each survives a reload (i.e. is actually in PG).
//
// Self-contained: it boots its OWN `next dev` on a separate port with an
// isolated NEXT_DIST_DIR (.next-e2e), so the user's running dev server and its
// .next dir are never touched. Captcha is disabled for the child (TURNSTILE
// secret blank). No inference: this is a storage smoke, so it never calls
// /api/chat. Cleans up the throwaway user's rows from Postgres at the end.
//
//   npm run test:e2e:smoke
//
// Reuses .env.local for DATABASE_URL / BETTER_AUTH_SECRET etc. If a server is
// already running, set CHAR_BASE=<url> to skip the boot and run against it.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import sharp from "sharp";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

const PORT = Number(process.env.E2E_PORT ?? 3199);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `e2e-${RUN}@local.dev`;
const PASSWORD = "password12345";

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

/** Load KEY=VALUE lines from .env.local into process.env if not already set. */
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

// ── HTTP helpers (cookie jar, signin) — mirrors billing-tests.mjs ────────────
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

async function signIn(email, password, name) {
  const signup = await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password, name }),
  }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
  const signin = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!signin.ok) {
    // Surface the sign-up outcome too — a 429 here means the auth rate limit was
    // hit (set AUTH_DISABLE_RATELIMIT on the server), not a storage bug.
    const why = signup.ok ? "" : ` (sign-up was ${signup.status}: ${(await signup.text()).slice(0, 120)})`;
    throw new Error(`sign-in failed: ${signin.status} ${await signin.text()}${why}`);
  }
  let cookie = cookiesFrom(signin);
  const f = async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = BASE;
    const res = await fetch(`${BASE}${path}`, { ...opts, headers });
    cookie = cookiesFrom(res, cookie);
    return res;
  };
  return f;
}

const json = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

// ── Server lifecycle ─────────────────────────────────────────────────────────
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

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-e2e)…`);
  const child = spawn(
    "npx",
    ["next", "dev", "-p", String(PORT)],
    {
      env: {
        ...process.env,
        NEXT_DIST_DIR: ".next-e2e",
        PORT: String(PORT),
        // Disable captcha for the child so sign-up works headless.
        TURNSTILE_SECRET_KEY: "",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
        // A test server must not rate-limit the test (5 sign-ups/hour/IP would
        // trip after a few runs). Honored by auth.ts's rateLimit.enabled gate.
        AUTH_DISABLE_RATELIMIT: "1",
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

async function cleanupUser() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — the old hand-rolled
    // list here contained six table names that don't exist and silently no-oped.
    await wipeTestFootprint(pool, { emailLike: `e2e-${RUN}%@local.dev` });
  } finally {
    await pool.end().catch(() => {});
  }
}

async function runSmoke() {
  console.log(`\nE2E storage smoke → ${BASE}\n`);
  const f = await signIn(EMAIL, PASSWORD, "E2E Tester");
  const session = await (await f("/api/auth/get-session")).json().catch(() => ({}));
  check("signed in a throwaway user", typeof session?.user?.id === "string");

  // ── Personas ───────────────────────────────────────────────────────────────
  console.log("\nPersonas round-trip");
  let p = await (await f("/api/personas")).json();
  const before = Array.isArray(p.personas) ? p.personas.length : 0;
  const created = await f("/api/personas", json({ name: "E2E Persona", description: "smoke" }));
  check("POST /api/personas → 201", created.status === 201, `status ${created.status}`);
  // Malformed body (name must be a string) → rejected at the edge by zod.
  const bad = await f("/api/personas", json({ name: 123 }));
  check("POST /api/personas with bad types → 400 (route validation)", bad.status === 400, `status ${bad.status}`);
  p = await (await f("/api/personas")).json();
  check(
    "persona persisted + readable after reload (from PG)",
    p.personas.length === before + 1 && p.personas.some((x) => x.name === "E2E Persona")
  );

  // ── Settings ─────────────────────────────────────────────────────────────────
  // This is a PER-USER storage smoke (a plain throwaway user), so assert on a
  // per-user field (authorsNote). systemPrompt is an admin-only key that PUT
  // /api/settings only writes for an *active* admin (isActiveAdmin = admin AND
  // 2FA-enrolled — route.ts), so it deliberately round-trips to "" here; the
  // admin+2FA instance-settings path is covered by test:2fa, not this smoke.
  console.log("\nSettings round-trip");
  const marker = `E2E-${RUN}`;
  const put = await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ authorsNote: marker }) });
  check("PUT /api/settings → 200", put.status === 200, `status ${put.status}`);
  const s = await (await f("/api/settings")).json();
  check("setting persisted after reload (from PG)", s?.settings?.authorsNote === marker, JSON.stringify(s?.settings?.authorsNote));

  // Per-user memoryModel override (BYOK memory-extraction lever): the exact call
  // the Settings → "Character memory" control makes. Asserts the route persists it
  // AND returns it on reload (it's per-user, never admin-redacted). Clears back to
  // "" (= use the chat model, the default) to prove the reset round-trips too.
  const memPut = await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memoryModel: "cheap/byok-extractor" }) });
  check("PUT /api/settings {memoryModel} → 200", memPut.status === 200, `status ${memPut.status}`);
  const memPersisted = memPut.status === 200 ? (await memPut.json())?.settings?.memoryModel : undefined;
  check("memoryModel returned in the PUT response (not redacted)", memPersisted === "cheap/byok-extractor", JSON.stringify(memPersisted));
  const s2 = await (await f("/api/settings")).json();
  check("memoryModel persisted after reload (from PG)", s2?.settings?.memoryModel === "cheap/byok-extractor", JSON.stringify(s2?.settings?.memoryModel));
  const memClear = await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memoryModel: "" }) });
  const s3 = memClear.status === 200 ? await (await f("/api/settings")).json() : null;
  check('memoryModel clears back to "" (default = use chat model)', s3?.settings?.memoryModel === "", JSON.stringify(s3?.settings?.memoryModel));

  // ── Character + chat session ────────────────────────────────────────────────
  console.log("\nCharacter + chat round-trip");
  const form = new FormData();
  form.append("payload", JSON.stringify({ name: "E2E Char", firstMessage: "Hello from E2E." }));
  const createChar = await f("/api/characters", { method: "POST", body: form });
  const charBody = await createChar.json().catch(() => ({}));
  // §10 A2: the create response hands back ONE id, the humane short ref — the
  // same form every character path and body takes. No uuid crosses here.
  const characterRef = charBody.ref;
  check("POST /api/characters → ref", createChar.ok && typeof characterRef === "string", `status ${createChar.status} ${JSON.stringify(charBody)}`);
  check("…and it is a humane ref, not a uuid", /^[a-z0-9]{12}$/.test(String(characterRef)), String(characterRef));

  // §10 A2: the chats route projects through `chatToWire`, so a chat has ONE id
  // on the wire and it is the humane ref. There is no uuid to hold onto here.
  let chatRef = null;
  if (characterRef) {
    const newChat = await f(`/api/characters/${encodeURIComponent(characterRef)}/chats`, json({ action: "new" }));
    const cb = await newChat.json().catch(() => ({}));
    chatRef = cb?.chat?.id ?? null;
    check("POST /api/characters/:ref/chats {new} → chat created", newChat.status === 201 && typeof chatRef === "string", `status ${newChat.status}`);
    check("…and the wire id is the humane ref, not the internal uuid", /^[a-z0-9]{12}$/.test(String(chatRef)), String(chatRef));

    const listed = await (await f(`/api/characters/${encodeURIComponent(characterRef)}/chats`)).json();
    check(
      "chat persisted + listed after reload (from PG)",
      Array.isArray(listed.chats) && listed.chats.some((c) => c.id === chatRef) && listed.activeId === chatRef
    );
  }

  // ── Avatar upload → serve round-trip + rejection (real HTTP, item #16) ──────
  // Character avatars live in the blob store (`<hash>.avatar`), persona avatars
  // in Postgres bytea. This proves the full upload → store → serve path for both
  // through the real routes AND that the content-type + size gates reject bad
  // uploads (the character routes had NO check before).
  console.log("\nAvatar upload/serve round-trip (character: blob store · persona: bytea)");
  // A POLYGLOT upload: a real 6×4 PNG with a script payload appended after IEND.
  // The route must accept it (it IS an image) but what gets stored and served is
  // OUR re-encode — the payload never reaches the origin (backlog #5).
  const polyglotPayload = Buffer.from("<script>alert('polyglot')</script>");
  const avatarBytes = Buffer.concat([
    await sharp({ create: { width: 6, height: 4, channels: 3, background: "#4080c0" } }).png().toBuffer(),
    polyglotPayload,
  ]);
  const isCleanReencode = async (served) => {
    if (!served || served.includes(polyglotPayload) || served.equals(avatarBytes)) return false;
    const meta = await sharp(served).metadata().catch(() => null);
    return meta?.format === "png" && meta.width === 6 && meta.height === 4;
  };

  const avForm = new FormData();
  avForm.append("payload", JSON.stringify({ name: "E2E Avatar Char", firstMessage: "hi" }));
  avForm.append("avatar", new Blob([avatarBytes], { type: "image/png" }), "a.png");
  const avCreate = await f("/api/characters", { method: "POST", body: avForm });
  const avBody = await avCreate.json().catch(() => ({}));
  check("POST create with a valid avatar → ok + avatarFile", avCreate.ok && typeof avBody.avatarFile === "string", `status ${avCreate.status} ${JSON.stringify(avBody)}`);
  if (typeof avBody.avatarFile === "string") {
    const cardId = avBody.avatarFile.replace(/\.png$/, "");
    const getAv = await f(`/api/avatars/${encodeURIComponent(cardId)}`);
    const served = getAv.ok ? Buffer.from(await getAv.arrayBuffer()) : null;
    check("GET /api/avatars/:id → 200 image/png (served from the blob store)", getAv.status === 200 && (getAv.headers.get("content-type") ?? "").includes("image/png"), `status ${getAv.status}`);
    check("served character avatar is OUR re-encode: same pixels, polyglot payload gone (round-trip via the avatar store)", await isCleanReencode(served));
  }
  // Non-image + oversized uploads are refused at the route (415 / 413).
  const txtForm = new FormData();
  txtForm.append("payload", JSON.stringify({ name: "E2E Bad Avatar", firstMessage: "hi" }));
  txtForm.append("avatar", new Blob([Buffer.from("this is definitely not an image")], { type: "text/plain" }), "a.txt");
  check("POST create with a non-image avatar → 415", (await f("/api/characters", { method: "POST", body: txtForm })).status === 415);
  const bigForm = new FormData();
  bigForm.append("payload", JSON.stringify({ name: "E2E Big Avatar", firstMessage: "hi" }));
  bigForm.append("avatar", new Blob([new Uint8Array(11 * 1024 * 1024)], { type: "image/png" }), "big.png");
  // An 11 MB body trips the platform's multipart parse limit first (formData()
  // throws → 400) before our 10 MB cap (413). Either way the upload is REFUSED
  // and never stored — the security property. The exact 413 boundary is unit-
  // covered by src/lib/image-validation.test.ts.
  const bigStatus = (await f("/api/characters", { method: "POST", body: bigForm })).status;
  check("POST create with an oversized avatar → refused (413/400, never stored)", bigStatus === 413 || bigStatus === 400, `status ${bigStatus}`);

  // Persona avatar (per-user) — upload, serve, and reject a non-image.
  const avpRes = await f("/api/personas", json({ name: "E2E Avatar Persona" }));
  const avpId = (await avpRes.json().catch(() => ({})))?.persona?.id;
  check("created a persona for the avatar test", typeof avpId === "string", `status ${avpRes.status}`);
  if (typeof avpId === "string") {
    const pForm = new FormData();
    pForm.append("avatar", new Blob([avatarBytes], { type: "image/png" }), "p.png");
    const pUp = await f(`/api/personas/${encodeURIComponent(avpId)}/avatar`, { method: "POST", body: pForm });
    check("POST persona avatar → 200", pUp.status === 200, `status ${pUp.status}`);
    const pGet = await f(`/api/personas/${encodeURIComponent(avpId)}/avatar`);
    const pServed = pGet.ok ? Buffer.from(await pGet.arrayBuffer()) : null;
    check("GET persona avatar → OUR re-encode: same pixels, polyglot payload gone (round-trip via the avatar store)", pGet.status === 200 && (await isCleanReencode(pServed)));
    check("GET persona avatar → nosniff PNG", (pGet.headers.get("content-type") ?? "").includes("image/png") && pGet.headers.get("x-content-type-options") === "nosniff");
    const pBad = new FormData();
    pBad.append("avatar", new Blob([Buffer.from("nope")], { type: "text/plain" }), "p.txt");
    check("POST persona non-image avatar → 415", (await f(`/api/personas/${encodeURIComponent(avpId)}/avatar`, { method: "POST", body: pBad })).status === 415);

    // Rate limit (backlog #5): every upload route shares the per-user
    // `image_upload` bucket (default 10/min). Uploads so far in this run count
    // against it; keep posting until the brake trips, then prove the 429 shape
    // and that the refused upload changed nothing. LAST in this section — the
    // user is throttled for the rest of the minute.
    const servedBefore = Buffer.from(await (await f(`/api/personas/${encodeURIComponent(avpId)}/avatar`)).arrayBuffer());
    let tripped = null;
    for (let i = 0; i < 14 && !tripped; i++) {
      const again = new FormData();
      again.append("avatar", new Blob([avatarBytes], { type: "image/png" }), "p.png");
      const r = await f(`/api/personas/${encodeURIComponent(avpId)}/avatar`, { method: "POST", body: again });
      if (r.status === 429) tripped = r;
      else if (r.status !== 200) { check(`upload #${i} unexpected status`, false, `status ${r.status}`); break; }
    }
    const trippedBody = tripped ? await tripped.json().catch(() => ({})) : {};
    check(
      "image uploads trip the per-user rate limit → 429 rate_limited + Retry-After",
      !!tripped && trippedBody.code === "rate_limited" && /^\d+$/.test(tripped.headers.get("retry-after") ?? ""),
      tripped ? `body ${JSON.stringify(trippedBody)}` : "never tripped in 14 uploads",
    );
    const servedAfter = Buffer.from(await (await f(`/api/personas/${encodeURIComponent(avpId)}/avatar`)).arrayBuffer());
    check("…the refused upload stored nothing (avatar bytes unchanged)", servedBefore.equals(servedAfter));
    const charAfterTrip = new FormData();
    charAfterTrip.append("payload", JSON.stringify({ name: "E2E Throttled Char", firstMessage: "hi" }));
    charAfterTrip.append("avatar", new Blob([avatarBytes], { type: "image/png" }), "a.png");
    const charTrip = await f("/api/characters", { method: "POST", body: charAfterTrip });
    check("…the character route shares the bucket → 429 too", charTrip.status === 429, `status ${charTrip.status}`);
    const charNoAvatar = new FormData();
    charNoAvatar.append("payload", JSON.stringify({ name: "E2E Unthrottled Char", firstMessage: "hi" }));
    const noAvatarRes = await f("/api/characters", { method: "POST", body: charNoAvatar });
    check("…but a create WITHOUT an avatar is not an upload and still passes", noAvatarRes.status === 200, `status ${noAvatarRes.status}`);
  }

  // ── Avatar focal point (PATCH avatarFocalY, audit M1) ───────────────────────
  // A display preference on the lineage: 0–1 or null, never a new version.
  // Cross-user isolation is asserted in test:character-store (the store's
  // owner-scoped update); here the HTTP edges: shape, range, auth, unknown ref.
  if (characterRef) {
    console.log("\nAvatar focal point — PATCH /api/characters/[id]");
    const focal = (body, ref = characterRef) => f(`/api/characters/${encodeURIComponent(ref)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const set = await focal({ avatarFocalY: 0.42 });
    check("PATCH avatarFocalY:0.42 → 200 and echoes it", set.status === 200 && (await set.json())?.avatarFocalY === 0.42, `status ${set.status}`);
    const cleared = await focal({ avatarFocalY: null });
    check("PATCH avatarFocalY:null clears it", cleared.status === 200 && (await cleared.json())?.avatarFocalY === null, `status ${cleared.status}`);
    for (const [label, bad] of [["negative", -0.1], ["above 1", 1.01], ["string", "0.5"]]) {
      const res = await focal({ avatarFocalY: bad });
      check(`PATCH avatarFocalY ${label} → 400`, res.status === 400, `status ${res.status}`);
    }
    const unknown = await focal({ avatarFocalY: 0.5 }, "zzzzzzzzzzzz");
    check("PATCH avatarFocalY on an unknown ref → 404", unknown.status === 404, `status ${unknown.status}`);
    const noCookie = await fetch(`${BASE}/api/characters/${encodeURIComponent(characterRef)}`, { method: "PATCH", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ avatarFocalY: 0.5 }) });
    check("PATCH avatarFocalY without a session → 401", noCookie.status === 401, `status ${noCookie.status}`);
  }

  // ── Per-chat reply length (PATCH replyTokens) + the settings default ────────
  // The per-chat override and the user default both allow 0 ("model max") and
  // reject anything above the platform ceiling. Wrong shapes are 400s, a
  // cookieless hit is a 401, and the value must survive a reload.
  if (chatRef) {
    console.log("\nReply length — per-chat override + settings default");
    const patch = (body) => f(`/api/chats/${encodeURIComponent(chatRef)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const r600 = await patch({ replyTokens: 600 });
    const r600Body = r600.ok ? await r600.json() : {};
    check("PATCH replyTokens:600 → 200 and echoes the override", r600.status === 200 && r600Body?.chat?.replyTokensOverride === 600, `status ${r600.status}`);
    const reloaded = await (await f(`/api/chats/${encodeURIComponent(chatRef)}`)).json();
    check("override persisted after reload (from PG)", reloaded?.chat?.replyTokensOverride === 600, JSON.stringify(reloaded?.chat?.replyTokensOverride));
    const r0 = await patch({ replyTokens: 0 });
    check("PATCH replyTokens:0 (model max) → 200, stored as 0", r0.status === 200 && (await r0.json())?.chat?.replyTokensOverride === 0, `status ${r0.status}`);
    const rNull = await patch({ replyTokens: null });
    check("PATCH replyTokens:null clears the override", rNull.status === 200 && (await rNull.json())?.chat?.replyTokensOverride === null, `status ${rNull.status}`);
    for (const [label, bad] of [["negative", -1], ["above ceiling", 99_999], ["fractional", 1.5], ["string", "600"]]) {
      const res = await patch({ replyTokens: bad });
      check(`PATCH replyTokens ${label} → 400`, res.status === 400, `status ${res.status}`);
    }
    const noCookie = await fetch(`${BASE}/api/chats/${encodeURIComponent(chatRef)}`, { method: "PATCH", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ replyTokens: 600 }) });
    check("PATCH replyTokens without a session → 401", noCookie.status === 401, `status ${noCookie.status}`);

    // The settings default: 0 must round-trip as 0 (it used to be coerced to 1).
    const put0 = await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connection: { maxTokens: 0 } }) });
    check("PUT settings connection.maxTokens:0 → 200", put0.status === 200, `status ${put0.status}`);
    const s0 = await (await f("/api/settings")).json();
    check("maxTokens 0 persisted as 0 (not coerced to 1)", s0?.settings?.connection?.maxTokens === 0, JSON.stringify(s0?.settings?.connection?.maxTokens));
    const putBig = await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connection: { maxTokens: 99_999 } }) });
    check("PUT settings connection.maxTokens above the ceiling → 400", putBig.status === 400, `status ${putBig.status}`);
    const putBack = await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connection: { maxTokens: 1024 } }) });
    check("PUT settings connection.maxTokens:1024 → 200 (restore)", putBack.status === 200, `status ${putBack.status}`);
  }

  // ── Archive / restore ────────────────────────────────────────────────────────
  if (chatRef && characterRef) {
    console.log("\nArchive / restore round-trip");
    // Archive is a flag, not exclusion: listChats still returns the chat but
    // sets archived=true (the UI sections it). Assert the flag flips — that
    // round-trips the migrated archive registry (idSetStore → readArchivedChatIds).
    const arch = await f(`/api/chats/${encodeURIComponent(chatRef)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived: true }) });
    check("PATCH archived:true → 200", arch.ok, `status ${arch.status}`);
    let listed = await (await f(`/api/characters/${encodeURIComponent(characterRef)}/chats`)).json();
    check("chat flagged archived=true after reload (from PG registry)", listed.chats.find((c) => c.id === chatRef)?.archived === true);

    const restore = await f(`/api/chats/${encodeURIComponent(chatRef)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived: false }) });
    check("PATCH archived:false → 200", restore.ok, `status ${restore.status}`);
    listed = await (await f(`/api/characters/${encodeURIComponent(characterRef)}/chats`)).json();
    check("chat flagged archived=false after restore", listed.chats.find((c) => c.id === chatRef)?.archived === false);

    // ── On-demand "Update memory now" (3.4) ────────────────────────────────────
    // The Memory drawer button's endpoint: forces one extraction pass and returns
    // the fresh memoryView. Extraction itself is best-effort (no provider key in
    // smoke → it holds the window silently), so this asserts the ROUTE contract —
    // auth-gated, 200, and the view shape the drawer renders.
    console.log("\nOn-demand memory extraction");
    const extract = await f(`/api/chats/${encodeURIComponent(chatRef)}/memory/extract`, { method: "POST", headers: { Origin: BASE } });
    check("POST /memory/extract (authed) → 200", extract.status === 200, `status ${extract.status}`);
    const exView = extract.status === 200 ? await extract.json() : {};
    check(
      "extract returns the memoryView shape (cast/places/facts + memoryEnabled)",
      Array.isArray(exView.cast) && Array.isArray(exView.places) && Array.isArray(exView.facts) && typeof exView.memoryEnabled === "boolean",
      JSON.stringify(Object.keys(exView))
    );
    // withUser must block an unauthenticated hit (no cookie jar) — a bare POST 401s.
    const noAuth = await fetch(`${BASE}/api/chats/${encodeURIComponent(chatRef)}/memory/extract`, { method: "POST", headers: { Origin: BASE } });
    check("POST /memory/extract without a session → 401", noAuth.status === 401, `status ${noAuth.status}`);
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
    } else {
      const up = await waitForServer(5000);
      if (!up) {
        console.log(`  \x1b[33m⊘ SKIP\x1b[0m no server reachable at ${BASE}`);
        return;
      }
    }
    await runSmoke();
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await cleanupUser().catch((e) => console.error("cleanup failed:", e));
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
