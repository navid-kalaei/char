// Shared auth bootstrap for the dev harnesses (context-tests, recall-benchmark).
// Since multi-user auth landed, every loob/ST request must ride a real session.
// This signs a test user into loob AND into their matching ST account, and hands
// back fetch wrappers + the user's per-user chats dir.
//
// Env:
//   LOOB_BASE         (default http://localhost:3100)
//   ST_BASE           (default http://127.0.0.1:9779)
//   TEST_EMAIL        (default loob-test@local.dev) — created on first run
//   TEST_PASSWORD     (default password12345)
//   ST_USER_SECRET    REQUIRED — must match the app's .env so we can derive the
//                     test user's ST password and log into their ST account.
//
// Precondition for context/recall tests: the TEST_CHARACTER must exist in the
// test user's library (create it once via the UI as TEST_EMAIL), since
// characters are now per-user.
import { createHmac } from "crypto";

const LOOB = process.env.LOOB_BASE ?? "http://localhost:3100";
const ST = process.env.ST_BASE ?? "http://127.0.0.1:9779";
const ORIGIN = LOOB;

// Keep in sync with src/lib/auth/st-provision.ts.
function stHandle(userId) {
  return `loob-${userId.toLowerCase().replace(/[^a-z0-9]/g, "")}`.slice(0, 64);
}
function stPassword(userId) {
  const secret = process.env.ST_USER_SECRET;
  if (!secret) throw new Error("ST_USER_SECRET must be set (match the app's .env.local)");
  return createHmac("sha256", secret).update(userId).digest("hex");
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

export async function bootstrapTestSession() {
  const email = process.env.TEST_EMAIL ?? "loob-test@local.dev";
  const password = process.env.TEST_PASSWORD ?? "password12345";

  // Sign up (ignore "already exists") then sign in.
  await fetch(`${LOOB}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ email, password, name: "loob-test" }),
  }).catch(() => {});
  const signin = await fetch(`${LOOB}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  if (!signin.ok) throw new Error(`loob sign-in failed: ${signin.status} ${await signin.text()}`);
  let loobCookie = cookiesFrom(signin);

  const loobFetch = async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: loobCookie };
    if (opts.method && opts.method !== "GET") headers.Origin = ORIGIN;
    const res = await fetch(`${LOOB}${path}`, { ...opts, headers });
    loobCookie = cookiesFrom(res, loobCookie);
    return res;
  };

  const session = await (await loobFetch("/api/auth/get-session")).json();
  const userId = session?.user?.id;
  if (!userId) throw new Error("could not resolve test user id after sign-in");

  // Log into the test user's ST account (provisioned on first loob touch).
  await loobFetch("/api/connection/key"); // triggers ST provisioning if needed
  const handle = stHandle(userId);
  const pw = stPassword(userId);
  const boot = await fetch(`${ST}/csrf-token`);
  let stCookie = cookiesFrom(boot);
  const bootTok = (await boot.json()).token;
  const login = await fetch(`${ST}/api/users/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: stCookie, "x-csrf-token": bootTok },
    body: JSON.stringify({ handle, password: pw }),
  });
  if (!login.ok) throw new Error(`ST login failed for ${handle}: ${login.status}`);
  stCookie = cookiesFrom(login, stCookie);
  const csrf2 = await fetch(`${ST}/csrf-token`, { headers: { Cookie: stCookie } });
  stCookie = cookiesFrom(csrf2, stCookie);
  const stTok = (await csrf2.json()).token;
  const stFetch = (path, opts = {}) =>
    fetch(`${ST}${path}`, {
      ...opts,
      headers: { ...(opts.headers ?? {}), Cookie: stCookie, "x-csrf-token": stTok },
    });

  return { userId, loobFetch, stFetch, LOOB, ST };
}
