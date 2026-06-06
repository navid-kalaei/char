#!/usr/bin/env node
/**
 * End-to-end tenant-isolation test: proves user A cannot read or even detect
 * user B's data through the running app. Signs up two ephemeral users, has A
 * create data of every kind, then asserts B is blind to it — and crucially that
 * cross-tenant access returns 404 (not 403/200), so there's no existence oracle.
 *
 * Requires the app running (BASE, default http://localhost:3100) AND the ST
 * server up (for character/avatar/BYOK checks).
 *
 *   node scripts/isolation-tests.mjs
 *   BASE=http://localhost:3000 node scripts/isolation-tests.mjs
 *
 * Exit code 0 = all assertions passed, 1 = a leak/failure was found.
 */
const BASE = process.env.BASE ?? "http://localhost:3100";
const ORIGIN = BASE;
const stamp = Date.now();

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** A tiny cookie-jar fetch wrapper: one object = one logged-in session. */
function makeClient() {
  let cookie = "";
  return async function req(pathname, { method = "GET", json, form, headers = {} } = {}) {
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    // Satisfy the CSRF middleware by default, but let a caller override Origin
    // (the cross-origin rejection test passes a hostile Origin on purpose).
    if (method !== "GET" && !h.Origin) h.Origin = ORIGIN;
    let body;
    if (json !== undefined) {
      h["Content-Type"] = "application/json";
      body = JSON.stringify(json);
    } else if (form !== undefined) {
      body = form;
    }
    const res = await fetch(`${BASE}${pathname}`, { method, headers: h, body, redirect: "manual" });
    const setCookie = res.headers.getSetCookie?.() ?? [];
    if (setCookie.length) {
      const jar = new Map(cookie ? cookie.split("; ").map((c) => [c.split("=")[0], c]) : []);
      for (const c of setCookie) {
        const first = c.split(";")[0];
        jar.set(first.split("=")[0], first);
      }
      cookie = [...jar.values()].join("; ");
    }
    return res;
  };
}

async function signUp(client, email) {
  const res = await client("/api/auth/sign-up/email", {
    method: "POST",
    json: { email, password: "password12345", name: email },
  });
  if (!res.ok) throw new Error(`sign-up failed for ${email}: ${res.status} ${await res.text()}`);
}

async function jsonOf(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function main() {
  console.log(`Isolation tests against ${BASE}\n`);
  const A = makeClient();
  const B = makeClient();
  const emailA = `iso-a-${stamp}@test.dev`;
  const emailB = `iso-b-${stamp}@test.dev`;
  await signUp(A, emailA);
  await signUp(B, emailB);
  console.log(`Signed up A=${emailA} and B=${emailB}\n`);

  // --- A creates data of every kind --------------------------------------
  console.log("A creates private data:");
  // authorsNote is a per-user key. (systemPrompt moved to admin-only instance
  // settings — a non-admin PUT is silently dropped, so it can't be the probe.)
  await A("/api/settings", { method: "PUT", json: { authorsNote: `A-SECRET-${stamp}` } });
  const personaRes = await A("/api/personas", { method: "POST", json: { name: `A-PERSONA-${stamp}` } });
  check("A can create a persona", personaRes.status === 201, `got ${personaRes.status}`);

  // Character via multipart -> ST (best-effort: needs ST up).
  let charId = null;
  const fd = new FormData();
  fd.append("payload", JSON.stringify({ name: `A-CHAR-${stamp}` }));
  const charRes = await A("/api/characters/create", { method: "POST", form: fd });
  if (charRes.ok) {
    charId = (await jsonOf(charRes))?.characterId ?? null;
    check("A can create a character (ST up)", Boolean(charId), `got ${charRes.status}`);
  } else {
    console.log(`  ! character create returned ${charRes.status} (ST down?) — skipping char checks`);
  }
  await A("/api/connection/key", { method: "POST", json: { source: "openai", value: `sk-A-${stamp}` } });

  // --- positive controls: A sees its own ---------------------------------
  console.log("\nA sees its OWN data (positive control):");
  const aSettings = await jsonOf(await A("/api/settings"));
  check("A's settings reflect A's write", aSettings?.settings?.authorsNote === `A-SECRET-${stamp}`);
  const aKeys = await jsonOf(await A("/api/connection/key"));
  const aHasOpenai = Array.isArray(aKeys?.keys?.api_key_openai) && aKeys.keys.api_key_openai.length > 0;
  check("A sees its own openai key", aHasOpenai);

  // --- the real test: B is BLIND to A's data -----------------------------
  console.log("\nB cannot see A's data (isolation):");
  const bPersonas = await jsonOf(await B("/api/personas"));
  const bSeesAPersona = (bPersonas?.personas ?? []).some((p) => p.name === `A-PERSONA-${stamp}`);
  check("B does NOT see A's persona", !bSeesAPersona);

  const bSettings = await jsonOf(await B("/api/settings"));
  check(
    "B does NOT see A's authorsNote",
    bSettings?.settings?.authorsNote !== `A-SECRET-${stamp}`,
    `B got "${bSettings?.settings?.authorsNote?.slice(0, 24)}"`
  );

  const bKeys = await jsonOf(await B("/api/connection/key"));
  const bSeesOpenai = Array.isArray(bKeys?.keys?.api_key_openai) && bKeys.keys.api_key_openai.length > 0;
  check("B does NOT see A's openai key", !bSeesOpenai);

  if (charId) {
    const bAvatar = await B(`/api/avatar/${encodeURIComponent(charId)}`);
    check(
      "B gets 404 (not 403/200) for A's character avatar",
      bAvatar.status === 404,
      `got ${bAvatar.status}`
    );
    const aAvatar = await A(`/api/avatar/${encodeURIComponent(charId)}`);
    check("A CAN load its own character avatar", aAvatar.status === 200, `got ${aAvatar.status}`);
  }

  // --- auth gate + CSRF sanity ------------------------------------------
  console.log("\nAuth gate + CSRF:");
  const anon = makeClient();
  const anonApi = await anon("/api/settings");
  check("unauthenticated /api/settings → 401", anonApi.status === 401, `got ${anonApi.status}`);
  const xorigin = await A("/api/settings", { method: "PUT", json: {}, headers: { Origin: "http://evil.example" } });
  check("cross-origin mutation → 403", xorigin.status === 403, `got ${xorigin.status}`);

  console.log(`\n${failed === 0 ? "PASS" : "FAIL"}: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("Test harness error:", err);
  process.exit(1);
});
