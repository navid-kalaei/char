// One-command DB bootstrap, in the REQUIRED order. The Better-Auth tables
// (user/session/account/verification/rateLimit) must exist BEFORE the Drizzle
// migrations run, because migration 0001 does `ALTER TABLE "user" ADD COLUMN …`.
// Running drizzle first on a fresh DB hard-fails. This removes that footgun:
//
//   npm run db:setup            # fresh DB or to bring an existing one fully up
//
// Idempotent — both steps are safe to re-run. Reads DATABASE_URL from the env
// (or .env.local via the child commands). For production, run this as a one-off
// BEFORE booting the server (boot now fails fast if migrations are missing).

import { spawnSync } from "node:child_process";

function step(label, cmd, args) {
  console.log(`\n=== ${label} ===`);
  const r = spawnSync(cmd, args, { stdio: "inherit", env: process.env, shell: false });
  if (r.status !== 0) {
    console.error(`\n[db:setup] "${label}" failed (exit ${r.status}). Aborting.`);
    process.exit(r.status ?? 1);
  }
}

// 1. Better-Auth-owned identity tables FIRST.
step("Better Auth migrate (user/session/account/…)", "npx", [
  "--yes", "@better-auth/cli@latest", "migrate", "--config", "src/lib/auth/auth.ts", "--yes",
]);

// 2. Drizzle app migrations SECOND (0001+ ALTER the Better-Auth `user` table).
step("Drizzle migrate (app tables)", "npm", ["run", "db:migrate"]);

console.log("\n[db:setup] database is fully bootstrapped ✓");
