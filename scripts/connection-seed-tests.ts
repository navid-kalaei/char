// Tests for first-run connection seeding (seedProfilesForRead in lib/settings):
//
//   1. Brand-new user, NO managed catalog  → seed NOTHING (no hollow OpenRouter
//      placeholder); connection stays the factory default.
//   2. Brand-new user, managed catalog present → steered onto source "char" with
//      the catalog's default model, and a single "default" profile is seeded.
//   3. A configured BYOK user (has a saved provider key) with a default-looking
//      connection is NEVER steered onto managed — their connection is mirrored.
//
// These guard the fix for the "I signed up and saw a saved OpenRouter connection
// I never set up, and couldn't chat" trap. Settings + secrets live in Postgres,
// so this needs DATABASE_URL. The managed catalog is pointed at a temp YAML via
// CHAR_MODELS_CONFIG, which MUST be set before any import that loads the catalog.
//
//   npm run test:connection-seed

import { readFileSync, writeFileSync, rmSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

// Fixed key so the secrets store can encrypt the BYOK key in case 3 (mirrors
// scripts/secrets-tests.ts); the test DB rows are cleaned up after the run.
process.env.CHAR_SECRETS_KEY = process.env.CHAR_SECRETS_KEY ?? "test-secret-key-for-connection-seed-suite";

if (!process.env.DATABASE_URL) {
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1]?.trim().replace(/^["']|["']$/g, "");
  } catch {
    /* no .env.local */
  }
}

// Point the catalog loader at a temp file BEFORE importing settings/char-catalog.
const TMP = mkdtempSync(join(tmpdir(), "char-seed-"));
const CATALOG_PATH = join(TMP, "char-models.yaml");
process.env.CHAR_MODELS_CONFIG = CATALOG_PATH;
// FILE source, not Postgres: on a lived-in dev DB the stored char_catalog doc
// would otherwise override this suite's fixture entirely (and, when the shell
// lacks the real at-rest key, crash the harness on decrypt). Same pin the
// task-exec suite uses.
process.env.CHAR_CATALOG_SOURCE = "file";
// Keep the reload TTL at 0 so each reloadCharConfig() is honoured immediately.
process.env.CHAR_MODELS_RELOAD_TTL_MS = "0";

const CATALOG_YAML = `
credentials:
  or:
    provider: openrouter
    apiKey: sk-test-key
catalog:
  - id: char-default
    name: Char Default
    description: Test default
    price:
      inputPerMillion: 1
      outputPerMillion: 2
    backends:
      - credential: or
        model: openai/gpt-4o-mini
        priority: 1
defaultModelId: char-default
`;

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const USER = "connection-seed-test-user";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const settings = await import("../src/lib/settings/settings.ts");
  const { DEFAULT_CONNECTION } = settings;
  const { reloadCharConfig } = await import("../src/lib/billing/char-catalog.ts");
  const secrets = await import("../src/lib/connection/secrets.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  const cleanup = async () => {
    await pgPool.query(`DELETE FROM user_settings WHERE id = $1`, [USER]).catch(() => {});
    await pgPool.query(`DELETE FROM user_secret WHERE user_id = $1`, [USER]).catch(() => {});
  };
  await cleanup();

  // --- Case 1: brand-new user, NO catalog → seed nothing -------------------
  rmSync(CATALOG_PATH, { force: true });
  await reloadCharConfig();
  let read = await settings.readSettings(USER);
  check("no-catalog: no phantom profile is seeded", read.connectionProfiles.length === 0,
    `got ${read.connectionProfiles.length}`);
  check("no-catalog: connection stays factory default", read.connection.source === DEFAULT_CONNECTION.source,
    `got ${read.connection.source}`);

  // --- Case 2: brand-new user, catalog present → steered onto Char ---------
  await cleanup();
  writeFileSync(CATALOG_PATH, CATALOG_YAML, "utf8");
  await reloadCharConfig();
  read = await settings.readSettings(USER);
  check("catalog: steered onto source 'char'", read.connection.source === "char",
    `got ${read.connection.source}`);
  check("catalog: connection model is the catalog default", read.connection.model === "char-default",
    `got ${read.connection.model}`);
  check("catalog: exactly one seeded profile", read.connectionProfiles.length === 1,
    `got ${read.connectionProfiles.length}`);
  check("catalog: seeded profile is the 'default' sentinel + char source",
    read.connectionProfiles[0]?.id === "default" && read.connectionProfiles[0]?.connection.source === "char");
  check("catalog: profile uses the branded catalog name, not 'char · id'",
    read.connectionProfiles[0]?.name === "Char Default", `got ${read.connectionProfiles[0]?.name}`);
  check("catalog: activeProfileId points at the seed", read.activeProfileId === "default");

  // --- Case 3: configured BYOK user (has a key) is NOT steered -------------
  await cleanup();
  await secrets.writeSecret(USER, "api_key_openrouter", "sk-user-byok", "test");
  read = await settings.readSettings(USER);
  check("byok: NOT steered onto char (stays default source)",
    read.connection.source === DEFAULT_CONNECTION.source, `got ${read.connection.source}`);
  check("byok: their connection is mirrored into a profile",
    read.connectionProfiles.length === 1 &&
      read.connectionProfiles[0]?.connection.source === DEFAULT_CONNECTION.source);

  await cleanup();
  rmSync(TMP, { recursive: true, force: true });
  await pgPool.end().catch(() => {});
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
