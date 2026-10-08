// Local CI harness (R12): runs the same gates as .github/workflows/ci.yml on
// this machine, so "will CI pass?" is answered before pushing.
//
//   npm run ci:local            # everything (DB phase needs Docker/Colima up)
//   npm run ci:local -- --no-db # skip the database phase
//
// Phases mirror ci.yml jobs:
//   static   → actionlint, drizzle-kit check, tsc, lint, route-guard,
//              catalog template, NEXT_PUBLIC wiring
//   unit     → vitest
//   database → throwaway pgvector container (same image as CI's service
//              container) on a spare port → db:setup → status → test:ci:db
//
// The database suite list itself lives ONLY in scripts/ci-db-suites.mjs
// (single-source rule) — this file never names an individual suite.
import { spawnSync } from "node:child_process";

const noDb = process.argv.includes("--no-db");
const PG_PORT = process.env.CI_LOCAL_PG_PORT || "54329";
const PG_CONTAINER = "char-ci-local-pg";
const PG_IMAGE = "pgvector/pgvector:pg18"; // must match ci.yml's service image

const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { stdio: "inherit", ...opts });
const ok = (r) => r.status === 0;

let failed = null;
const step = (name, cmd, args, opts) => {
  if (failed) return;
  console.log(`\n══ ${name} ══`);
  const t0 = Date.now();
  if (!ok(run(cmd, args, opts))) failed = name;
  else console.log(`✓ ${name} (${Math.round((Date.now() - t0) / 1000)}s)`);
};

// ── static ───────────────────────────────────────────────────────────────────
// actionlint validates the workflow YAML itself (expression typos, bad event
// names, shellcheck on run: blocks). Optional: warn-don't-fail when absent.
if (ok(spawnSync("actionlint", ["--version"], { stdio: "ignore" }))) {
  step("actionlint", "actionlint", []);
} else {
  console.log("⚠ actionlint not installed (brew install actionlint) — workflow YAML not validated");
}
step("drizzle-kit check", "npx", ["drizzle-kit", "check"]);
step("typecheck (src + scripts)", "npm", ["run", "typecheck"]);
step("lint", "npm", ["run", "lint"]);
step("route-guard", "npm", ["run", "test:route-guard"]);
step("catalog template", "node", [
  "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
  "scripts/check-catalog.mjs",
  "data/char-models.example.yaml",
]);
step("NEXT_PUBLIC wiring", "npm", ["run", "check:nextpublic"]);

// ── unit ─────────────────────────────────────────────────────────────────────
step("unit tests (vitest)", "npm", ["test"]);
// Layer-1 eval validators (audit §5) — pure graders, no DB, no spend.
step("eval validators", "npm", ["run", "test:evals"]);

// ── database ─────────────────────────────────────────────────────────────────
const dockerUp = ok(spawnSync("docker", ["info"], { stdio: "ignore" }));
if (failed) {
  // fall through to the report
} else if (noDb) {
  console.log("\n⚠ database phase SKIPPED (--no-db) — the CI `database` job is not predicted by this run");
} else if (!dockerUp) {
  console.log("\n⚠ database phase SKIPPED — Docker is not reachable (colima start), so the CI `database` job is not predicted by this run");
} else {
  console.log(`\n══ database: throwaway ${PG_IMAGE} on :${PG_PORT} ══`);
  spawnSync("docker", ["rm", "-f", PG_CONTAINER], { stdio: "ignore" }); // stale leftover
  const started = ok(
    run("docker", [
      "run", "-d", "--name", PG_CONTAINER,
      "-e", "POSTGRES_USER=ci", "-e", "POSTGRES_PASSWORD=ci", "-e", "POSTGRES_DB=ci",
      "-p", `127.0.0.1:${PG_PORT}:5432`,
      PG_IMAGE,
    ])
  );
  if (!started) {
    failed = "database container start";
  } else {
    // Wait for readiness (CI uses the same pg_isready healthcheck).
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      ready = ok(spawnSync("docker", ["exec", PG_CONTAINER, "pg_isready", "-U", "ci"], { stdio: "ignore" }));
      if (!ready) spawnSync("sleep", ["1"]);
    }
    if (!ready) failed = "postgres readiness";
    const dbEnv = {
      env: {
        ...process.env,
        DATABASE_URL: `postgresql://ci:ci@localhost:${PG_PORT}/ci`,
        BETTER_AUTH_SECRET: "ci-not-a-real-secret-ci-not-a-real-secret",
        NODE_ENV: "test",
        // SENTRY_DSN is boot-required (observability-gate); mirror CI's explicit
        // opt-out so the DB suites' servers boot without an error backend.
        CHAR_ALLOW_NO_OBSERVABILITY: "1",
        // Moderation config is MANDATORY and has NO opt-out (moderation-config.ts):
        // mirror ci.yml's job env so a local CI rehearsal matches the runner.
        CHAR_PUBLISH_SCREEN: "on",
        CHAR_IMAGE_SCREEN: "on",
        CHAR_CARD_SCREEN: "on",
        CHAR_CSAM_SCREEN: "on",
        CHAR_CSAM_PROVIDER: "fake",
        CHAR_QUARANTINE_KEY: "Y2hhci1jaS1xdWFyYW50aW5lLWtleS1ub3QtcmVhbCE=",
        CHAR_MODERATION_POLICY: "config/moderation-policy.yaml",
        CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS: "12",
      },
    };
    step("db:setup (bootstrap from empty)", "npm", ["run", "db:setup"], dbEnv);
    step("db:migrate:status (no pending)", "npm", ["run", "db:migrate:status"], dbEnv);
    step("test:ci:db (the single-source suite list)", "npm", ["run", "test:ci:db"], dbEnv);
    spawnSync("docker", ["rm", "-f", PG_CONTAINER], { stdio: "ignore" });
  }
}

// ── report ───────────────────────────────────────────────────────────────────
if (failed) {
  console.error(`\n✗ ci:local FAILED at: ${failed}`);
  process.exit(1);
}
console.log("\n✓ ci:local green — a push should pass CI");
