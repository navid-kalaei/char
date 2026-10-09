#!/usr/bin/env node
// Release smoke: read-only functional probes against a deployed instance
// (deployment.md §0). Goes beyond "the process is up": proves the deployed SHA
// is the one intended, the public pages actually render, the static assets the
// HTML references really serve (the baked-empty NEXT_PUBLIC_* / broken-chunk
// class), and an unauthenticated API request gets a clean 401 — the whole
// auth + DB session path answering without a 500.
//
//   node scripts/smoke-release.mjs                                  # origin default
//   node scripts/smoke-release.mjs --base http://127.0.0.1:3001
//   node scripts/smoke-release.mjs --base https://char.chat --sha <git-sha>
//
// Read-only by construction — no signup, no writes, safe against production.
// deploy.sh runs it as its final step against the origin port.

const args = process.argv.slice(2);
const val = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const BASE = (val("--base") ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const SHA = val("--sha");

let failed = 0;
const ok = (name, detail = "") => console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
const bad = (name, detail) => {
  failed++;
  console.error(`  ✗ ${name} — ${detail}`);
};

const get = async (path) => {
  const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
  const body = await res.text();
  return { res, body };
};

console.log(`smoke-release against ${BASE}`);

try {
  // 1. Health: 200, db reachable, and the SHA we think we deployed.
  const { res: h, body: hb } = await get("/api/health");
  let health;
  try {
    health = JSON.parse(hb);
  } catch {
    health = null;
  }
  if (h.status !== 200 || health?.status !== "ok" || health?.db !== true) {
    bad("health", `status ${h.status}, body ${hb.slice(0, 120)}`);
  } else if (SHA && !(String(health.version).startsWith(SHA) || SHA.startsWith(String(health.version)))) {
    bad("health SHA", `deployed ${health.version}, expected ${SHA} — is the old image still serving?`);
  } else {
    ok("health", `db ok, version ${health.version}`);
  }

  // 1b. Prompt store completeness: every registered LLM task must have an active
  // prompt (boot syncPrompts seeds them; an aborted sync = features 503 on use).
  if (!Array.isArray(health?.prompts?.missing)) {
    bad("prompts", `health has no prompts.missing field — old image or broken health route?`);
  } else if (health.prompts.missing.length > 0) {
    bad("prompts", `tasks with no active prompt: ${health.prompts.missing.join(", ")}`);
  } else {
    ok("prompts", "all tasks have an active prompt");
  }

  // 1c. And that each active prompt's pinned MODEL exists in THIS environment's
  // managed catalog. The per-env catalogs are sops-encrypted and edited
  // separately from the code that pins them, so a task can ship pinned to a
  // model the environment has never heard of — which fails per call, at run
  // time, in production. Empty on a BYOK-only deploy (no catalog to check).
  if (!Array.isArray(health?.prompts?.unresolved)) {
    bad("prompt models", `health has no prompts.unresolved field — old image or broken health route?`);
  } else if (health.prompts.unresolved.length > 0) {
    bad(
      "prompt models",
      `tasks pinned to a model missing from the catalog: ${health.prompts.unresolved.join(", ")}` +
        ` — add it with 'npm run catalog:edit -- data/char-models.<env>.enc.yaml'; if the YAML already has it,` +
        ` the DB catalog is stale (YAML is seed-only): re-import with 'catalog:seed -- --force' (deploy.sh §sync comment)`,
    );
  } else {
    ok("prompt models", "every active prompt's model resolves in the catalog");
  }

  // 1d. …and that the screen tasks' pinned models are CAPABLE of screening: the
  // screens send image inputs with forced structured output, so a pin without
  // vision + structuredOutput 400s every call and fails image generation /
  // publishing CLOSED product-wide. Tolerant of an old image (field absent =
  // skip with a warning path is wrong here — gate like 1b/1c).
  if (!Array.isArray(health?.prompts?.ineligible)) {
    bad("prompt capability", `health has no prompts.ineligible field — old image or broken health route?`);
  } else if (health.prompts.ineligible.length > 0) {
    bad(
      "prompt capability",
      `screen task(s) pinned to a model without vision+structuredOutput: ${health.prompts.ineligible.join(", ")}` +
        ` — repin at /admin/prompts or set vision/structuredOutput on the model in the catalog`,
    );
  } else {
    ok("prompt capability", "screen pins are vision+structured capable");
  }

  // 2. Discover (logged out): renders HTML and references real assets.
  const { res: home, body: homeBody } = await get("/");
  if (home.status !== 200 || !/text\/html/.test(home.headers.get("content-type") ?? "")) {
    bad("GET /", `status ${home.status}`);
  } else {
    ok("GET /", `${homeBody.length} bytes of HTML`);
    // Every stylesheet + one script the page references must actually serve —
    // catches broken static serving and a build that half-copied its assets.
    const css = homeBody.match(/href="(\/_next\/[^"]+\.css)"/)?.[1];
    const js = homeBody.match(/src="(\/_next\/static\/[^"]+\.js)"/)?.[1];
    for (const [label, asset, minBytes] of [
      ["stylesheet", css, 1000],
      ["script chunk", js, 1000],
    ]) {
      if (!asset) {
        bad(label, "not referenced in the HTML at all");
        continue;
      }
      const { res: a, body: ab } = await get(asset);
      if (a.status !== 200 || ab.length < minBytes) {
        bad(label, `${asset} → status ${a.status}, ${ab.length} bytes`);
      } else {
        ok(label, `${asset.split("/").pop()} (${ab.length} bytes)`);
      }
    }
  }

  // 3. Login page renders.
  const { res: login } = await get("/login");
  if (login.status !== 200) bad("GET /login", `status ${login.status}`);
  else ok("GET /login");

  // 4. Unauthenticated API → clean 401 (auth wrapper + session path alive, not 500).
  const { res: api } = await get("/api/settings");
  if (api.status !== 401) bad("unauth GET /api/settings", `expected 401, got ${api.status}`);
  else ok("unauth GET /api/settings", "401 as expected");

  // 5. robots.txt (public route through the proxy allowlist).
  const { res: robots } = await get("/robots.txt");
  if (robots.status !== 200) bad("GET /robots.txt", `status ${robots.status}`);
  else ok("GET /robots.txt");
} catch (err) {
  bad("smoke run", err instanceof Error ? err.message : String(err));
}

if (failed > 0) {
  console.error(`\n✗ smoke-release: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("\n✓ smoke-release: all checks passed");
