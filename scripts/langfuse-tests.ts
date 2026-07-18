// Iteration-6 LangfusePlatform tests (docs/roadmap/engineering/langfuse-integration-plan.md §0/§2/§3).
// Concerns (Phase 1 = 1–3; Phase 2 added the kill switch + check:env deploy gate):
//   1. SDK-isolation grep guard — the Langfuse client may live in EXACTLY ONE module
//      (src/lib/prompts/platform.ts). Fails the build if imported anywhere else.
//   2. Secret redaction — LANGFUSE_SECRET_KEY can never leak into an error event.
//   3. Selector — CHAR_PROMPT_PLATFORM closed union resolves to the right platform.
//   4. Kill switch — with the flag off, the app makes ZERO Langfuse network calls.
//   5. check:env — the no-egress guard rejects a *.langfuse.com host + a missing key.
//   6. Live writeTrace + deleteTraces against a LOCAL Langfuse. SKIPS cleanly when
//      LANGFUSE_HOST is unset (mirrors how DB-backed suites skip without DATABASE_URL),
//      so CI without a Langfuse still passes.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/langfuse-tests.ts
//   Live portion needs `npm run langfuse:up` + LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY.

import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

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

const ADAPTER = "src/lib/prompts/platform.ts";

// ── 1. SDK-isolation grep guard ─────────────────────────────────────────────
// Walk src/ + scripts/ and fail if anything OTHER than the adapter imports the
// Langfuse SDK (`from "langfuse"`, `require("langfuse")`, `langfuse-node`, …).
function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(p);
  }
}

function sdkIsolationTest(): void {
  console.log("\n  SDK isolation (golden rule):");
  const files: string[] = [];
  walk("src", files);
  walk("scripts", files);
  // Any import/require of the Langfuse SDK packages. The REST client in the adapter
  // uses plain `fetch`, so a hit here is a real leak of the client into another file.
  const sdkImport = /(?:from\s+['"]|require\(\s*['"]|import\(\s*['"])langfuse(?:-node|\/[^'"]*)?['"]/;
  const offenders: string[] = [];
  for (const f of files) {
    if (f.endsWith(ADAPTER) || f.endsWith("scripts/langfuse-tests.ts")) continue;
    if (sdkImport.test(readFileSync(f, "utf8"))) offenders.push(f);
  }
  check(
    "Langfuse SDK is imported in no file outside the adapter",
    offenders.length === 0,
    offenders.join(", "),
  );

  // Positive control: the guard's own regex must actually match a real import line,
  // so a future refactor that neuters the pattern is caught here rather than silently
  // passing a broken guard.
  check(
    "grep pattern matches a real langfuse import (guard is not inert)",
    sdkImport.test(`import { Langfuse } from "langfuse";`) &&
      sdkImport.test(`const x = require("langfuse-node");`),
  );
}

/** Load LANGFUSE_* from .env.local into the environment if absent (mirrors
 *  ensureDatabaseUrl). Without this the live section skips even with a Langfuse up. */
function ensureLangfuseEnv(): void {
  let text = "";
  try {
    text = readFileSync(".env.local", "utf8");
  } catch {
    return;
  }
  for (const key of ["LANGFUSE_HOST", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"]) {
    if (process.env[key]) continue;
    const m = text.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, "m"));
    if (m?.[1]) process.env[key] = m[1].trim().replace(/^["']|["']$/g, "");
  }
}

async function main() {
  ensureLangfuseEnv();
  sdkIsolationTest();

  // ── 2. Secret redaction ───────────────────────────────────────────────────
  console.log("\n  secret redaction:");
  const { redactSecrets } = await import("../src/lib/inference/upstream-error.ts");
  const sk = "sk-lf-7a8e7ba3-6ff1-449f-a244-81deae2f1692";
  const pk = "pk-lf-057fffd0-0ced-40d8-a336-6a4a8aa50309";
  const scrubbed = redactSecrets(`auth failed with key ${sk} and public ${pk}`);
  check("LANGFUSE_SECRET_KEY is redacted", !scrubbed.includes(sk), scrubbed);
  check("LANGFUSE_PUBLIC_KEY is redacted", !scrubbed.includes(pk), scrubbed);
  // Defense-in-depth: a base64 Basic auth header (base64(pk:sk)) would be scrubbed
  // by the 40+ char rule if it ever landed in an event, per the corrected comment.
  const authHeader = `Basic ${Buffer.from(`${pk}:${sk}`).toString("base64")}`;
  const b64 = authHeader.slice("Basic ".length);
  check("base64 Basic auth header is redacted", !redactSecrets(`Authorization: ${authHeader}`).includes(b64));

  // ── 3. Selector ───────────────────────────────────────────────────────────
  console.log("\n  selector (CHAR_PROMPT_PLATFORM closed union):");
  const platformMod = await import("../src/lib/prompts/platform.ts");
  // getPromptPlatform is lazy + memoized: it re-selects whenever the cached instance
  // is falsy. setPromptPlatform(null) clears it, forcing a fresh resolve of the flag.
  function selectFor(flag: string | undefined): unknown {
    if (flag === undefined) delete process.env.CHAR_PROMPT_PLATFORM;
    else process.env.CHAR_PROMPT_PLATFORM = flag;
    platformMod.setPromptPlatform(null as never);
    return platformMod.getPromptPlatform();
  }
  check("unset flag → FakePlatform", selectFor(undefined) instanceof platformMod.FakePlatform);
  check("'fake' → FakePlatform", selectFor("fake") instanceof platformMod.FakePlatform);
  check("'langfuse' → LangfusePlatform", selectFor("langfuse") instanceof platformMod.LangfusePlatform);
  check("'LANGFUSE' (case-insensitive) → LangfusePlatform", selectFor("LANGFUSE") instanceof platformMod.LangfusePlatform);
  let badFlagThrew = false;
  try {
    selectFor("bogus");
  } catch (err) {
    badFlagThrew = /Invalid CHAR_PROMPT_PLATFORM/.test(String(err));
  }
  delete process.env.CHAR_PROMPT_PLATFORM;
  check("garbage flag fails loud (assertNever-guarded union)", badFlagThrew);
  platformMod.setPromptPlatform(new platformMod.FakePlatform());

  // ── 4. Kill switch: platform=fake ⇒ ZERO Langfuse network calls ────────────
  // The reversibility guarantee (§0): with the flag off the app behaves exactly as
  // today. Wrap global fetch and prove the fake path never reaches out — a regression
  // that instantiated a real client or issued a write would bump the counter.
  console.log("\n  kill switch (platform=fake ⇒ zero Langfuse network calls):");
  {
    const origFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
      calls++;
      return origFetch(...args);
    }) as typeof fetch;
    delete process.env.CHAR_PROMPT_PLATFORM;
    platformMod.setPromptPlatform(null as never);
    const p = platformMod.getPromptPlatform();
    check(
      "fake platform selected (not a LangfusePlatform)",
      p instanceof platformMod.FakePlatform && !(p instanceof platformMod.LangfusePlatform),
    );
    await p.writeTrace({
      id: "kill", userId: "kill", task: "enhance_description", promptId: "kill",
      model: "kill", groupId: "kill", attempt: 1, input: "kill", output: "kill",
      costMicro: null, durationMs: null, outcome: null, finalText: null,
      createdAt: new Date().toISOString(),
    });
    await p.deleteTraces("kill");
    await p.pruneTracesOlderThan(new Date().toISOString());
    globalThis.fetch = origFetch;
    check("no fetch call made by the fake platform (kill switch holds)", calls === 0, `calls=${calls}`);
    platformMod.setPromptPlatform(new platformMod.FakePlatform());
  }

  // ── 5. check:env deploy-gate guards (the no-egress line + required keys) ────
  // Spawn scripts/check-env.mjs against synthetic env files and assert exit codes —
  // this is the deploy gate that must reject a cloud host or a missing key.
  console.log("\n  check:env Langfuse guards:");
  {
    const { execFileSync } = await import("node:child_process");
    const { mkdtempSync, writeFileSync, unlinkSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join: pjoin } = await import("node:path");
    const dir = mkdtempSync(pjoin(tmpdir(), "char-envtest-"));
    const file = pjoin(dir, "env");
    // A minimal but VALID base (the four hard-required vars) so a passing Langfuse
    // config yields exit 0; each case appends its own Langfuse lines.
    const BASE = [
      "POSTGRES_PASSWORD=abc123def456",
      "BETTER_AUTH_SECRET=supersecretvalue",
      "BETTER_AUTH_URL=https://char.chat",
      "BETTER_AUTH_TRUSTED_ORIGINS=https://char.chat",
    ].join("\n");
    function runCheckEnv(extra: string[]): { code: number; out: string } {
      writeFileSync(file, `${BASE}\n${extra.join("\n")}\n`);
      try {
        const out = execFileSync("node", ["scripts/check-env.mjs", file], { encoding: "utf8" });
        return { code: 0, out };
      } catch (e) {
        const err = e as { status?: number; stdout?: string; stderr?: string };
        return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
      }
    }
    const valid = runCheckEnv([
      "CHAR_PROMPT_PLATFORM=langfuse",
      "LANGFUSE_HOST=https://langfuse.char.chat",
      "LANGFUSE_PUBLIC_KEY=pk-lf-x",
      "LANGFUSE_SECRET_KEY=sk-lf-x",
    ]);
    check("valid self-hosted langfuse config passes (exit 0)", valid.code === 0, valid.out);

    const cloud = runCheckEnv([
      "CHAR_PROMPT_PLATFORM=langfuse",
      "LANGFUSE_HOST=https://cloud.langfuse.com",
      "LANGFUSE_PUBLIC_KEY=pk-lf-x",
      "LANGFUSE_SECRET_KEY=sk-lf-x",
    ]);
    check("*.langfuse.com host FAILS the deploy (exit 1 + egress error)",
      cloud.code === 1 && /langfuse\.com/i.test(cloud.out) && /CLOUD|egress/i.test(cloud.out), cloud.out);

    // A subdomain of langfuse cloud (regional host) must also fail — substring-proof.
    const region = runCheckEnv([
      "CHAR_PROMPT_PLATFORM=langfuse",
      "LANGFUSE_HOST=https://us.cloud.langfuse.com",
      "LANGFUSE_PUBLIC_KEY=pk-lf-x",
      "LANGFUSE_SECRET_KEY=sk-lf-x",
    ]);
    check("regional cloud host (us.cloud.langfuse.com) FAILS too", region.code === 1, region.out);

    const missing = runCheckEnv([
      "CHAR_PROMPT_PLATFORM=langfuse",
      "LANGFUSE_HOST=https://langfuse.char.chat",
      "LANGFUSE_PUBLIC_KEY=pk-lf-x",
    ]);
    check("missing LANGFUSE_SECRET_KEY FAILS (exit 1)",
      missing.code === 1 && /LANGFUSE_SECRET_KEY/.test(missing.out), missing.out);

    const pub = runCheckEnv([
      "CHAR_PROMPT_PLATFORM=langfuse",
      "LANGFUSE_HOST=https://langfuse.char.chat",
      "LANGFUSE_PUBLIC_KEY=pk-lf-x",
      "LANGFUSE_SECRET_KEY=sk-lf-x",
      "NEXT_PUBLIC_LANGFUSE_SECRET_KEY=sk-lf-x",
    ]);
    check("NEXT_PUBLIC_LANGFUSE_* FAILS (server-only keys)",
      pub.code === 1 && /NEXT_PUBLIC_LANGFUSE/.test(pub.out), pub.out);

    // The no-egress guard must NOT wait for the flag flip — a cloud host is rejected
    // even while the platform is off, so it can't lurk until someone enables langfuse.
    const cloudOff = runCheckEnv(["LANGFUSE_HOST=https://cloud.langfuse.com"]);
    check("cloud host fails even with platform off (guard doesn't wait for the flip)",
      cloudOff.code === 1 && /langfuse\.com/i.test(cloudOff.out), cloudOff.out);

    // Sanity: platform off + no langfuse vars is a clean pass.
    const off = runCheckEnv(["CHAR_PROMPT_PLATFORM="]);
    check("platform off with no langfuse config passes (exit 0)", off.code === 0, off.out);

    // ── Overlay-secret guard (the .env.langfuse.production sibling) ──────────
    // With the flag on, a sibling overlay file carrying a dev-default secret must FAIL;
    // real secrets pass; an ABSENT overlay warns (stack may run elsewhere) but doesn't fail.
    const overlayFile = pjoin(dir, ".env.langfuse.production");
    const APP_LF = [
      "CHAR_PROMPT_PLATFORM=langfuse",
      "LANGFUSE_HOST=https://langfuse.char.chat",
      "LANGFUSE_PUBLIC_KEY=pk-lf-x",
      "LANGFUSE_SECRET_KEY=sk-lf-x",
    ];
    const REAL_OVERLAY = [
      "NEXTAUTH_SECRET=aVeryRealSecretValueHere",
      "SALT=aVeryRealSaltValueHere",
      `ENCRYPTION_KEY=${"a".repeat(64)}`,
      "POSTGRES_PASSWORD=realpgpassword",
      "DATABASE_URL=postgresql://postgres:realpgpassword@postgres:5432/postgres",
      "CLICKHOUSE_PASSWORD=realchpassword",
      "REDIS_AUTH=realredispassword",
      "MINIO_ROOT_PASSWORD=realminiopassword",
      "LANGFUSE_INIT_USER_PASSWORD=realinitpassword",
    ];
    function withOverlay(lines: string[]): { code: number; out: string } {
      writeFileSync(overlayFile, `${lines.join("\n")}\n`);
      try {
        return runCheckEnv(APP_LF);
      } finally {
        unlinkSync(overlayFile);
      }
    }
    const good = withOverlay(REAL_OVERLAY);
    check("overlay with real secrets passes (exit 0)", good.code === 0, good.out);

    const weak = withOverlay(
      REAL_OVERLAY.map((l) => (l.startsWith("MINIO_ROOT_PASSWORD=") ? "MINIO_ROOT_PASSWORD=miniosecret" : l)),
    );
    check("overlay dev-default secret (miniosecret) FAILS (exit 1)",
      weak.code === 1 && /DEV default/.test(weak.out), weak.out);

    const zeros = withOverlay(
      REAL_OVERLAY.map((l) => (l.startsWith("ENCRYPTION_KEY=") ? `ENCRYPTION_KEY=${"0".repeat(64)}` : l)),
    );
    check("overlay all-zeros ENCRYPTION_KEY FAILS", zeros.code === 1 && /ENCRYPTION_KEY/.test(zeros.out), zeros.out);

    const badDb = withOverlay(
      REAL_OVERLAY.map((l) =>
        l.startsWith("DATABASE_URL=") ? "DATABASE_URL=postgresql://postgres:postgres@postgres:5432/postgres" : l,
      ),
    );
    check("overlay DATABASE_URL still :postgres@ with a changed PG password FAILS",
      badDb.code === 1 && /DATABASE_URL/.test(badDb.out), badDb.out);

    // Absent overlay + flag on = WARN, not ERROR (the stack may be on another host).
    const absent = runCheckEnv(APP_LF);
    check("absent overlay warns but does not fail the deploy (exit 0)", absent.code === 0, absent.out);
  }

  // ── 6. Live writeTrace + deleteTraces (skips without a local Langfuse) ─────
  console.log("\n  live Langfuse writeTrace + deleteTraces:");
  const host = (process.env.LANGFUSE_HOST ?? "").trim();
  const pubKey = (process.env.LANGFUSE_PUBLIC_KEY ?? "").trim();
  const secKey = (process.env.LANGFUSE_SECRET_KEY ?? "").trim();
  if (!host || !pubKey || !secKey) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY not set (no local Langfuse)");
  } else {
    const authHeader = `Basic ${Buffer.from(`${pubKey}:${secKey}`).toString("base64")}`;
    const base = host.replace(/\/+$/, "");
    // A unique-per-run userId so the suite is isolated and re-runnable. No Date/random
    // in workflow scripts, but this is a plain node script — a timestamp is fine.
    const userId = `test-user-${Date.now()}`;
    const runId = `test-run-${Date.now()}`;

    const lf = new platformMod.LangfusePlatform();

    // writeTrace must NEVER throw, even mid-call.
    let threw = false;
    try {
      await lf.writeTrace({
        id: runId,
        userId,
        task: "enhance_description",
        promptId: "p-test",
        model: "char-prime",
        groupId: "g-test",
        attempt: 1,
        input: "test input",
        output: "test output",
        costMicro: 1234,
        durationMs: 250,
        outcome: null,
        finalText: null,
        createdAt: new Date().toISOString(),
      });
    } catch {
      threw = true;
    }
    check("writeTrace never throws", !threw);

    // Poll until the async worker has ingested the trace (best-effort, bounded).
    async function traceCount(): Promise<number> {
      const res = await fetch(`${base}/api/public/traces?userId=${encodeURIComponent(userId)}&limit=10`, {
        headers: { Authorization: authHeader },
      });
      if (!res.ok) return -1;
      const body = (await res.json()) as { data?: unknown[] };
      return Array.isArray(body.data) ? body.data.length : -1;
    }
    let count = 0;
    for (let i = 0; i < 10; i++) {
      count = await traceCount();
      if (count > 0) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
    check("writeTrace lands the trace in Langfuse (userId-tagged)", count === 1, `count=${count}`);

    // deleteTraces must NEVER throw and must queue removal of the user's traces.
    let delThrew = false;
    try {
      await lf.deleteTraces(userId);
    } catch {
      delThrew = true;
    }
    check("deleteTraces never throws", !delThrew);

    // Deletion is queued server-side (Langfuse worker); completion latency depends
    // on worker throughput, not our code, so poll generously (~90s) to absorb a
    // backed-up queue. Normal latency is a few seconds; a trace still present after
    // this window means the delete didn't take, not just that it's slow.
    let gone = false;
    for (let i = 0; i < 60; i++) {
      const c = await traceCount();
      if (c === 0) {
        gone = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    check("deleteTraces removes the user's traces (async erase completes)", gone);

    // best-effort no-throw when misconfigured: an adapter with no host must no-op,
    // never crash a task/account-deletion.
    const savedHost = process.env.LANGFUSE_HOST;
    delete process.env.LANGFUSE_HOST;
    const unconfigured = new platformMod.LangfusePlatform();
    let unconfiguredThrew = false;
    try {
      await unconfigured.writeTrace({
        id: "x",
        userId: "x",
        task: "enhance_description",
        promptId: "x",
        model: "x",
        groupId: "x",
        attempt: 1,
        input: "x",
        output: "x",
        costMicro: null,
        durationMs: null,
        outcome: null,
        finalText: null,
        createdAt: new Date().toISOString(),
      });
      await unconfigured.deleteTraces("x");
    } catch {
      unconfiguredThrew = true;
    }
    if (savedHost !== undefined) process.env.LANGFUSE_HOST = savedHost;
    check("unconfigured adapter no-ops (no host) without throwing", !unconfiguredThrew);
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
