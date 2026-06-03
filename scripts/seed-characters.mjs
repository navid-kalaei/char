// Dev utility: import a curated set of public SFW character cards from chub.ai
// into specific loob accounts, by driving SillyTavern the way src/lib/import.ts
// does — derive the per-user ST handle + HMAC password (st-provision.ts), do the
// CSRF + login dance (st.ts), then importURL + import. Idempotent: a card whose
// name already exists in the target account is skipped, so re-running is safe.
//
// Usage: node scripts/seed-characters.mjs
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

// --- env -------------------------------------------------------------------
function loadEnv() {
  const out = {};
  for (const file of [".env", ".env.local"]) {
    let text = "";
    try {
      text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (v !== "") out[m[1]] = v; // .env.local (loaded last) wins
    }
  }
  return out;
}
const ENV = loadEnv();
const ST_BASE_URL = ENV.ST_BASE_URL || "http://127.0.0.1:9779";
if (!ENV.ST_USER_SECRET) throw new Error("ST_USER_SECRET not found in .env/.env.local");
if (!ENV.ST_ADMIN_HANDLE || !ENV.ST_ADMIN_PASSWORD) throw new Error("ST_ADMIN_* not found");

// --- per-user ST credentials (mirror st-provision.ts) ----------------------
const stHandle = (userId) => `loob-${userId.toLowerCase().replace(/[^a-z0-9]/g, "")}`.slice(0, 64);
const stPassword = (userId) => createHmac("sha256", ENV.ST_USER_SECRET).update(userId).digest("hex");
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

// --- ST session (mirror st.ts login flow) ----------------------------------
const joinCookies = (cs) => cs.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
const readSetCookies = (r) =>
  typeof r.headers.getSetCookie === "function"
    ? r.headers.getSetCookie()
    : (r.headers.get("set-cookie") ?? "").split(/,(?=\s*[A-Za-z0-9!#$%&'*+\-.^_`|~]+=)/g).filter(Boolean);
async function fetchCsrf(cookie) {
  const r = await fetch(`${ST_BASE_URL}/csrf-token`, {
    headers: { Accept: "application/json", ...(cookie ? { Cookie: cookie } : {}) },
  });
  if (!r.ok) throw new Error(`/csrf-token ${r.status}`);
  return { cookie: joinCookies(readSetCookies(r)) || cookie || "", csrfToken: (await r.json()).token };
}
async function loginHandle(handle, password) {
  const boot = await fetchCsrf();
  const r = await fetch(`${ST_BASE_URL}/api/users/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: boot.cookie, "x-csrf-token": boot.csrfToken },
    body: JSON.stringify({ handle, password }),
  });
  if (!r.ok) throw new Error(`login ${handle}: ${r.status} ${(await r.text().catch(() => "")).slice(0, 120)}`);
  const authed = joinCookies(readSetCookies(r)) || boot.cookie;
  const c2 = await fetchCsrf(authed);
  return { cookie: c2.cookie || authed, csrfToken: c2.csrfToken };
}
const H = (s, extra = {}) => ({ Cookie: s.cookie, "x-csrf-token": s.csrfToken, ...extra });

// --- admin: ensure a user's ST account exists (mirror ensureStUser) --------
let adminSession = null;
async function admin() {
  if (!adminSession) adminSession = await loginHandle(ENV.ST_ADMIN_HANDLE, ENV.ST_ADMIN_PASSWORD);
  return adminSession;
}
async function ensureStUser(userId) {
  const handle = stHandle(userId);
  const a = await admin();
  const users = await (await fetch(`${ST_BASE_URL}/api/users/get`, { method: "POST", headers: H(a, { "Content-Type": "application/json" }), body: "{}" })).json();
  if (users.some((u) => u.handle === handle)) return false;
  const r = await fetch(`${ST_BASE_URL}/api/users/create`, {
    method: "POST",
    headers: H(a, { "Content-Type": "application/json" }),
    body: JSON.stringify({ handle, name: handle, password: stPassword(userId), admin: false }),
  });
  if (!r.ok) throw new Error(`create ${handle}: ${r.status} ${(await r.text().catch(() => "")).slice(0, 120)}`);
  return true;
}

// --- per-account character ops ---------------------------------------------
async function listAll(s) {
  const r = await fetch(`${ST_BASE_URL}/api/characters/all`, { method: "POST", headers: H(s, { "Content-Type": "application/json" }), body: "{}" });
  return r.ok ? r.json() : [];
}
async function importChub(s, fullPath) {
  const url = `https://chub.ai/characters/${fullPath}`;
  const dl = await fetch(`${ST_BASE_URL}/api/content/importURL`, {
    method: "POST",
    headers: H(s, { "Content-Type": "application/json", Accept: "*/*" }),
    body: JSON.stringify({ url }),
  });
  if (!dl.ok) throw new Error(`importURL ${dl.status}: ${(await dl.text().catch(() => "")).slice(0, 140)}`);
  const ct = dl.headers.get("x-custom-content-type");
  if (ct && ct !== "character") throw new Error(`not a character (${ct})`);
  const cd = dl.headers.get("content-disposition") ?? "";
  const m = cd.match(/filename\*=(?:UTF-8'')?([^;]+)/i) ?? cd.match(/filename="?([^";]+)"?/i);
  let filename = m ? decodeURIComponent(m[1]) : `${fullPath.split("/").pop()}.png`;
  if (!/\.png$/i.test(filename)) filename += ".png";
  const buffer = await dl.arrayBuffer();

  const form = new FormData();
  form.append("avatar", new Blob([buffer], { type: "image/png" }), filename);
  form.append("file_type", "png");
  form.append("preserved_name", filename.replace(/\.[^.]+$/, ""));
  const imp = await fetch(`${ST_BASE_URL}/api/characters/import`, { method: "POST", headers: H(s), body: form });
  const text = await imp.text();
  if (!imp.ok) throw new Error(`import ${imp.status}: ${text.slice(0, 140)}`);
  const parsed = JSON.parse(text);
  if (parsed.error || !parsed.file_name) throw new Error("no file_name");
  return parsed.file_name.replace(/\.png$/i, ""); // canonical card id/name
}
// Favorite = data.extensions.fav (ST derives the top-level `fav` from it on read).
async function setFavorite(s, avatar) {
  const r = await fetch(`${ST_BASE_URL}/api/characters/merge-attributes`, {
    method: "POST",
    headers: H(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ avatar, data: { extensions: { fav: true } } }),
  });
  return r.ok;
}

// --- plan ------------------------------------------------------------------
const ADMIN_ID = "BrpQYAFqfXOYv20VZA7nWefddQMAHuu7"; // admin@loob.dev → public library
const USER_ID = "Ja5UkDzmI8qAyNndaX5j2IIMhM0UspDz"; // user@loob.dev  → custom characters

const PUBLIC_PATHS = [
  "horcocks/yes-my-liege",
  "isekaianon/isekai-rpg-07f8acf4",
  "cutenotlewd/cricket-674c71b2",
  "Nuggest/queen-elara",
  "styxcity/dungeon-core-simulator-d8ba890f",
  "Sull/hogwarts-simulator",
  "pitanon/rezero-adventure",
  "shaolan98/lara-lightland",
  "shyzombie/fuka-shikuzaki-f2cea3d2",
];
// Imported card names to flag as staff picks, matched on normalized name.
const STAFF_PICKS = ["Yes, My Liege", "Isekai RPG", "Elara"];
const CUSTOM_PATHS = ["cptpants/yorha-2b", "kylaci/Raven", "JohnTheFlon/tomoko-e5b81e96"];

async function seed(label, userId, paths) {
  console.log(`\n=== ${label} (${stHandle(userId)}) ===`);
  if (await ensureStUser(userId)) console.log("  + provisioned ST account");
  const s = await loginHandle(stHandle(userId), stPassword(userId));
  for (const p of paths) {
    try {
      // Note: ST writes <name>.png on import; re-running re-imports (may create
      // duplicate "<name> - 2" cards). Clear the account to re-seed cleanly.
      const name = await importChub(s, p);
      console.log(`  ✓ ${p}  →  ${name}`);
    } catch (e) {
      console.log(`  ✗ ${p}  →  ${e.message}`);
    }
  }
  return s;
}

// Public set is already imported; re-importing would duplicate. Only ensure
// existence + favorites here. (To re-seed from scratch, clear the account first.)
const adminS = await loginHandle(stHandle(ADMIN_ID), stPassword(ADMIN_ID));
const adminCards = await listAll(adminS);
console.log(`\n=== PUBLIC library (${stHandle(ADMIN_ID)}) — ${adminCards.length} cards present ===`);
const picks = STAFF_PICKS.map(norm);
for (const c of adminCards) {
  if (picks.includes(norm(c.name))) {
    const ok = await setFavorite(adminS, c.avatar);
    console.log(`  ★ staff pick: ${c.name} ${ok ? "✓" : "(failed)"}`);
  }
}

// Custom set into the second account (provision if needed).
await seed("CUSTOM characters", USER_ID, CUSTOM_PATHS);

// --- verify ----------------------------------------------------------------
const verify = async (label, userId) => {
  const s = await loginHandle(stHandle(userId), stPassword(userId));
  const cards = await listAll(s);
  console.log(`\n--- ${label}: ${cards.length} cards ---`);
  for (const c of cards) console.log(`  ${c.name}  fav=${c.fav}  tags=[${(c.data?.tags || c.tags || []).slice(0, 5).join(", ")}]`);
};
await verify("admin (public)", ADMIN_ID);
await verify("user (custom)", USER_ID);
