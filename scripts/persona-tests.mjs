// Persona CRUD reliability tests for loob.
//
// Exercises the full persona surface the UI relies on — create (defaults,
// validation, enum coercion), read, partial update, active/default pointers,
// delete repointing, avatar upload/serve limits, auth gating, and
// concurrent-create safety — entirely through the public HTTP API, the same
// way the browser drives it.
//
// Run against a dev server (TURNSTILE_SECRET_KEY must be blank so the captcha
// is bypassed for sign-up):
//   npm run dev          # or the port-3100 test server
//   node scripts/persona-tests.mjs
//
// Unlike context-tests this needs no ST session and no inspector — personas
// live entirely in loob. It signs in a DEDICATED user (persona-test@local.dev)
// and wipes that user's personas at the start, so the loob-test@local.dev
// fixtures used by context-tests are never touched.

const LOOB = process.env.LOOB_BASE ?? "http://localhost:3100";
const EMAIL = process.env.PERSONA_TEST_EMAIL ?? "persona-test@local.dev";
const PASSWORD = process.env.PERSONA_TEST_PASSWORD ?? "password12345";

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

// Minimal valid 1x1 transparent PNG.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

async function signIn() {
  // Sign up (ignore "already exists") then sign in — same dance as test-auth.mjs.
  await fetch(`${LOOB}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: LOOB },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD, name: "persona-test" }),
  }).catch(() => {});
  const signin = await fetch(`${LOOB}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: LOOB },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (!signin.ok) throw new Error(`sign-in failed: ${signin.status} ${await signin.text()}`);
  let cookie = cookiesFrom(signin);
  return async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = LOOB;
    const res = await fetch(`${LOOB}${path}`, { ...opts, headers });
    cookie = cookiesFrom(res, cookie);
    return res;
  };
}

const json = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function main() {
  const f = await signIn();

  const listStore = async () => (await f("/api/personas")).json();
  const create = (body) => f("/api/personas", json(body));
  const wipe = async () => {
    const store = await listStore();
    for (const p of store.personas) await f(`/api/personas/${p.id}`, { method: "DELETE" });
  };

  // ===== TEST 0: auth gating ===============================================
  console.log("\nTEST 0 — unauthenticated requests are rejected");
  {
    const anon = await fetch(`${LOOB}/api/personas`);
    check("GET /api/personas without session -> 401", anon.status === 401, `got ${anon.status}`);
    const anonPost = await fetch(`${LOOB}/api/personas`, {
      ...json({ name: "intruder" }),
      headers: { "Content-Type": "application/json", Origin: LOOB },
    });
    check("POST /api/personas without session -> 401", anonPost.status === 401, `got ${anonPost.status}`);
  }

  await wipe();

  // ===== TEST 1: create — minimal input, defaults, first-persona pointers ==
  console.log("\nTEST 1 — create with minimal input applies ST-parity defaults");
  let first;
  {
    const res = await create({ name: "  Mira  " });
    check("create -> 201", res.status === 201, `got ${res.status}`);
    first = (await res.json()).persona;
    check("name is trimmed", first?.name === "Mira", `got ${JSON.stringify(first?.name)}`);
    check("id looks like a UUID", /^[0-9a-f-]{36}$/.test(first?.id ?? ""));
    check("default position = IN_PROMPT (0)", first?.position === 0);
    check("default depth = 2", first?.depth === 2);
    check("default role = SYSTEM (0)", first?.role === 0);
    check(
      "string fields default empty",
      first?.description === "" && first?.title === "" && first?.lorebook === ""
    );
    check("locks default false", first?.lockToCharacter === false && first?.lockToChat === false);
    check("avatarPath starts null", first?.avatarPath === null);
    check("timestamps set", first?.createdAt > 0 && first?.updatedAt > 0);

    const store = await listStore();
    check("persona persisted in list", store.personas.some((p) => p.id === first.id));
    check("first persona becomes active", store.activeId === first.id, `got ${store.activeId}`);
    check("first persona becomes default", store.defaultId === first.id, `got ${store.defaultId}`);
  }

  // ===== TEST 2: create — full payload round-trips ==========================
  console.log("\nTEST 2 — create with full payload persists every field");
  let second;
  {
    const payload = {
      name: "Kael — 探検家",
      description: "A grizzled cartographer who maps {{char}}'s world for {{user}}.",
      title: "Royal Cartographer",
      position: 4,
      depth: 7,
      role: 2,
      lorebook: "atlas-of-ruins",
      lockToCharacter: true,
      lockToChat: true,
    };
    const res = await create(payload);
    check("create -> 201", res.status === 201, `got ${res.status}`);
    second = (await res.json()).persona;
    const echoed = Object.entries(payload).every(([k, v]) => second?.[k] === v);
    check("every field round-trips (incl. unicode name)", echoed, JSON.stringify(second));

    const store = await listStore();
    check("second persona does NOT steal active", store.activeId === first.id);
    check("second persona does NOT steal default", store.defaultId === first.id);

    const got = await (await f(`/api/personas/${second.id}`)).json();
    check("GET by id returns the persona", got?.persona?.id === second.id);
  }

  // ===== TEST 3: create — validation rejects bad input ======================
  console.log("\nTEST 3 — create validation");
  {
    const noName = await create({ description: "nameless" });
    check("missing name -> 400", noName.status === 400, `got ${noName.status}`);
    const blankName = await create({ name: "   " });
    check("whitespace-only name -> 400", blankName.status === 400, `got ${blankName.status}`);
    const badJson = await f("/api/personas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    check("malformed JSON -> 400", badJson.status === 400, `got ${badJson.status}`);
    const store = await listStore();
    check("rejected creates left no residue", store.personas.length === 2, `got ${store.personas.length}`);
  }

  // ===== TEST 4: create — out-of-range enums coerce, never 500 =============
  console.log("\nTEST 4 — enum/number coercion on create");
  {
    const res = await create({ name: "Weird", position: 99, role: 7, depth: -5 });
    check("garbage enums still -> 201", res.status === 201, `got ${res.status}`);
    const p = (await res.json()).persona;
    check("position 99 coerced to 0", p?.position === 0, `got ${p?.position}`);
    check("role 7 coerced to 0", p?.role === 0, `got ${p?.role}`);
    check("depth -5 clamped to 0", p?.depth === 0, `got ${p?.depth}`);

    const res2 = await create({ name: "Weird2", depth: 3.9, position: "4", role: null });
    const p2 = (await res2.json()).persona;
    check("fractional depth floors to 3", p2?.depth === 3, `got ${p2?.depth}`);
    check("non-numeric position falls back to 0", p2?.position === 0, `got ${p2?.position}`);
    check("null role falls back to 0", p2?.role === 0, `got ${p2?.role}`);
    await f(`/api/personas/${p.id}`, { method: "DELETE" });
    await f(`/api/personas/${p2.id}`, { method: "DELETE" });
  }

  // ===== TEST 5: update — partial merge ====================================
  console.log("\nTEST 5 — update merges partial input");
  {
    const res = await f(`/api/personas/${second.id}`, {
      ...json({ title: "Cartographer Emeritus" }),
      method: "PUT",
    });
    check("PUT -> 200", res.status === 200, `got ${res.status}`);
    const p = (await res.json()).persona;
    check("title updated", p?.title === "Cartographer Emeritus");
    check("untouched fields survive (name)", p?.name === second.name);
    check("untouched fields survive (depth)", p?.depth === 7);
    check("updatedAt bumped", p?.updatedAt >= second.updatedAt);

    const clearName = await f(`/api/personas/${second.id}`, { ...json({ name: "" }), method: "PUT" });
    check("clearing name -> 400", clearName.status === 400, `got ${clearName.status}`);
    const missing = await f(`/api/personas/no-such-id`, { ...json({ name: "x" }), method: "PUT" });
    check("PUT unknown id -> 404", missing.status === 404, `got ${missing.status}`);
  }

  // ===== TEST 6: active/default pointer management ==========================
  console.log("\nTEST 6 — active/default pointers");
  {
    const set = await f("/api/personas/active", json({ activeId: second.id }));
    check("set active -> 200", set.status === 200, `got ${set.status}`);
    let store = await listStore();
    check("activeId updated", store.activeId === second.id);
    check("defaultId untouched", store.defaultId === first.id);

    const bad = await f("/api/personas/active", json({ activeId: "no-such-id" }));
    check("unknown activeId -> 404", bad.status === 404, `got ${bad.status}`);

    const clear = await f("/api/personas/active", json({ activeId: null }));
    check("clear active -> 200", clear.status === 200, `got ${clear.status}`);
    store = await listStore();
    check("activeId cleared to null", store.activeId === null);

    const setDefault = await f("/api/personas/active", json({ defaultId: second.id }));
    check("set default -> 200", setDefault.status === 200, `got ${setDefault.status}`);
    store = await listStore();
    check("defaultId updated", store.defaultId === second.id);

    // restore for the delete-repointing test
    await f("/api/personas/active", json({ activeId: second.id, defaultId: second.id }));
  }

  // ===== TEST 7: avatar upload / serve / limits =============================
  console.log("\nTEST 7 — avatar upload and serving");
  {
    const form = new FormData();
    form.append("avatar", new Blob([TINY_PNG], { type: "image/png" }), "avatar.png");
    const up = await f(`/api/personas/${second.id}/avatar`, { method: "POST", body: form });
    check("upload -> 200", up.status === 200, `got ${up.status} ${await up.clone().text()}`);
    const p = (await up.json()).persona;
    check(
      "avatarPath is a versioned URL",
      typeof p?.avatarPath === "string" && p.avatarPath.startsWith(`/api/personas/avatar/${second.id}?v=`),
      p?.avatarPath
    );

    const img = await f(p.avatarPath);
    check("avatar serves -> 200", img.status === 200, `got ${img.status}`);
    check("content-type image/png", img.headers.get("content-type") === "image/png");
    const body = Buffer.from(await img.arrayBuffer());
    check("served bytes match upload", body.equals(TINY_PNG), `${body.length} vs ${TINY_PNG.length} bytes`);

    const form2 = new FormData();
    form2.append("avatar", new Blob([TINY_PNG], { type: "image/png" }), "avatar.png");
    const up2 = await f(`/api/personas/${second.id}/avatar`, { method: "POST", body: form2 });
    const p2 = (await up2.json()).persona;
    check("re-upload bumps ?v= (cache-bust)", p2?.avatarPath !== p?.avatarPath, p2?.avatarPath);

    const empty = new FormData();
    empty.append("avatar", new Blob([], { type: "image/png" }), "empty.png");
    const upEmpty = await f(`/api/personas/${second.id}/avatar`, { method: "POST", body: empty });
    check("empty file -> 400", upEmpty.status === 400, `got ${upEmpty.status}`);

    const big = new FormData();
    big.append("avatar", new Blob([Buffer.alloc(5 * 1024 * 1024 + 1)], { type: "image/png" }), "big.png");
    const upBig = await f(`/api/personas/${second.id}/avatar`, { method: "POST", body: big });
    check("oversize file -> 413", upBig.status === 413, `got ${upBig.status}`);

    const garbage = new FormData();
    garbage.append("avatar", new Blob([Buffer.from("#!/bin/sh\necho pwned")], { type: "image/png" }), "fake.png");
    const upGarbage = await f(`/api/personas/${second.id}/avatar`, { method: "POST", body: garbage });
    check("non-image bytes -> 415 (magic-byte check)", upGarbage.status === 415, `got ${upGarbage.status}`);

    // JPEG and WebP magic headers are accepted (matches the form's accept list).
    const jpegish = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
    const webpish = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(64)]);
    for (const [label, buf] of [["jpeg", jpegish], ["webp", webpish]]) {
      const fd = new FormData();
      fd.append("avatar", new Blob([buf]), `a.${label}`);
      const up2 = await f(`/api/personas/${second.id}/avatar`, { method: "POST", body: fd });
      check(`${label} magic bytes accepted`, up2.status === 200, `got ${up2.status}`);
    }
    // restore a real PNG so later avatar checks serve sensible bytes
    const restore = new FormData();
    restore.append("avatar", new Blob([TINY_PNG], { type: "image/png" }), "avatar.png");
    await f(`/api/personas/${second.id}/avatar`, { method: "POST", body: restore });

    const noField = new FormData();
    noField.append("something", "else");
    const upNoField = await f(`/api/personas/${second.id}/avatar`, { method: "POST", body: noField });
    check("missing avatar field -> 400", upNoField.status === 400, `got ${upNoField.status}`);

    const orphan = new FormData();
    orphan.append("avatar", new Blob([TINY_PNG], { type: "image/png" }), "a.png");
    const upOrphan = await f(`/api/personas/no-such-id/avatar`, { method: "POST", body: orphan });
    check("upload to unknown persona -> 404", upOrphan.status === 404, `got ${upOrphan.status}`);

    const traversal = await f(`/api/personas/avatar/..%2F..%2Fpersonas`);
    check("traversal id -> 404", traversal.status === 404, `got ${traversal.status}`);
  }

  // ===== TEST 8: delete repoints active/default =============================
  console.log("\nTEST 8 — delete repoints active/default");
  {
    // state: first + second exist; second is active AND default (set in TEST 6)
    const del = await f(`/api/personas/${second.id}`, { method: "DELETE" });
    check("DELETE -> 200", del.status === 200, `got ${del.status}`);
    let store = await listStore();
    check("persona removed from list", !store.personas.some((p) => p.id === second.id));
    check("activeId repointed to survivor", store.activeId === first.id, `got ${store.activeId}`);
    check("defaultId repointed to survivor", store.defaultId === first.id, `got ${store.defaultId}`);

    const avatarGone = await f(`/api/personas/avatar/${second.id}`);
    check("deleted persona's avatar is gone", avatarGone.status === 404, `got ${avatarGone.status}`);

    const again = await f(`/api/personas/${second.id}`, { method: "DELETE" });
    check("double-delete -> 404", again.status === 404, `got ${again.status}`);

    const delLast = await f(`/api/personas/${first.id}`, { method: "DELETE" });
    check("delete last persona -> 200", delLast.status === 200, `got ${delLast.status}`);
    store = await listStore();
    check("empty store: activeId null", store.activeId === null);
    check("empty store: defaultId null", store.defaultId === null);
    check("empty store: no personas", store.personas.length === 0);
  }

  // ===== TEST 9: concurrent creates don't lose writes =======================
  console.log("\nTEST 9 — concurrent creates (read-modify-write safety)");
  {
    const N = 10;
    const results = await Promise.all(
      Array.from({ length: N }, (_, i) => create({ name: `Racer ${i}` }))
    );
    check("all concurrent creates -> 201", results.every((r) => r.status === 201));
    const store = await listStore();
    const racers = store.personas.filter((p) => p.name.startsWith("Racer "));
    check(
      `all ${N} personas survive concurrent writes`,
      racers.length === N,
      `only ${racers.length}/${N} persisted — lost update in personas.json read-modify-write`
    );
    check("exactly one active pointer after race", typeof store.activeId === "string");
  }

  await wipe();
  const finalStore = await listStore();
  check("cleanup: store empty again", finalStore.personas.length === 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("\nFATAL:", err);
  process.exit(1);
});
