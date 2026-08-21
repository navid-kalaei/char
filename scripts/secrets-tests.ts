// Integration tests for the char-owned secret store (src/lib/secrets.ts, Postgres
// `user_secret`). Needs Postgres up (DATABASE_URL); no provider/network. Covers:
//   - encrypt-at-rest (the stored row is ciphertext, never the raw key)
//   - raw round-trip (readSecretValue decrypts)
//   - masked view shape (Record<key, [{id,value,label,active}]>)
//   - has / upsert / delete-by-id / delete-all
//   - per-user isolation
//
//   npm run test:secrets

import { readFileSync } from "fs";
process.env.CHAR_SECRETS_KEY = "test-secret-key-for-secrets-suite-deadbeef";
// pgPool (lib/auth/db) reads DATABASE_URL at import — load it from .env.local
// before the dynamic imports below.
if (!process.env.DATABASE_URL) {
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1]?.trim().replace(/^["']|["']$/g, "");
  } catch {
    /* no .env.local */
  }
}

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

const USER = "secrets-test-user";
const USER_B = "secrets-test-user-b";
const KEY = "api_key_openrouter";
const RAW = "sk-or-v1-supersecret-1234";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const secrets = await import("../src/lib/connection/secrets.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const cleanup = () =>
    pgPool.query(`DELETE FROM user_secret WHERE user_id = ANY($1)`, [[USER, USER_B]]).catch(() => {});
  await cleanup();

  // --- write + raw round-trip ----------------------------------------------
  const { id } = await secrets.writeSecret(USER, KEY, RAW, "OpenRouter (test)");
  check("write returns an id", typeof id === "string" && id.length > 0);
  check("readSecretValue round-trips the raw key", (await secrets.readSecretValue(USER, KEY)) === RAW);

  // --- encryption at rest (inspect the row) --------------------------------
  const { rows } = await pgPool.query<{ value_enc: string }>(
    `SELECT value_enc FROM user_secret WHERE user_id = $1 AND secret_key = $2`,
    [USER, KEY]
  );
  check("row stored as enc:v1 ciphertext", rows[0]?.value_enc.startsWith("enc:v1:") === true);
  check("row does NOT contain the raw key", !rows[0]?.value_enc.includes(RAW));

  // --- masked view ----------------------------------------------------------
  const masked = await secrets.readMaskedSecrets(USER);
  const entries = masked[KEY] ?? [];
  check("masked: one entry under the key", Array.isArray(entries) && entries.length === 1);
  check("masked: value masked, not raw", entries[0]?.value !== RAW && entries[0]?.value.includes("1234") === true);
  check("masked: label + active", entries[0]?.label === "OpenRouter (test)" && entries[0].active === true);

  // --- has ------------------------------------------------------------------
  check("hasSecret true after write", (await secrets.hasSecret(USER, KEY)) === true);
  check("hasSecret false for unknown key", (await secrets.hasSecret(USER, "api_key_openai")) === false);

  // --- upsert (one row per source) -----------------------------------------
  await secrets.writeSecret(USER, KEY, "sk-or-v1-rotated-9999", "Rotated");
  const after = await secrets.readMaskedSecrets(USER);
  check("upsert keeps exactly one entry", after[KEY]?.length === 1);
  check("upsert stores the new value", (await secrets.readSecretValue(USER, KEY)) === "sk-or-v1-rotated-9999");

  // --- per-user isolation ---------------------------------------------------
  check("other user has no secret", (await secrets.hasSecret(USER_B, KEY)) === false);
  check("other user reads null", (await secrets.readSecretValue(USER_B, KEY)) === null);

  // --- delete by mismatched id is a no-op ----------------------------------
  await secrets.deleteSecret(USER, KEY, "not-the-real-id");
  check("delete with wrong id leaves the key", (await secrets.hasSecret(USER, KEY)) === true);

  // --- delete all -----------------------------------------------------------
  await secrets.deleteSecret(USER, KEY);
  check("delete removes the key", (await secrets.hasSecret(USER, KEY)) === false);
  check("masked empty after delete", Object.keys(await secrets.readMaskedSecrets(USER)).length === 0);
  check("readSecretValue null for unknown key", (await secrets.readSecretValue(USER, "api_key_openai")) === null);

  // --- account deletion purges EVERY credential, immediately ----------------
  // Not on the 30-day content sweep: that window exists so a late abuse report
  // or chargeback can be answered, and an API key answers neither. A surviving
  // credential after deletion is liability, so this is the behavioural half of
  // the `user_secret` entry in ERASURE_COVERAGE (the classification alone would
  // pass even if nothing actually deleted the rows).
  await secrets.writeSecret(USER, KEY, "sk-purge-me", "primary");
  await secrets.writeSecret(USER, "api_key_openai", "sk-purge-me-too", "second");
  await secrets.writeSecret(USER_B, KEY, "sk-keep-mine", "b");
  check("two credentials seeded for the doomed user", (await secrets.hasAnySecret(USER)) === true);

  const { retireDeletedUser } = await import("../src/lib/auth/account-cleanup.ts");
  await retireDeletedUser({ id: USER, email: null, name: null });

  check("account deletion purged every credential", (await secrets.hasAnySecret(USER)) === false);
  check(
    "…including the second key, not just the first",
    (await secrets.readSecretValue(USER, "api_key_openai")) === null,
  );
  check(
    "🔒 and ANOTHER user's credential is untouched",
    (await secrets.readSecretValue(USER_B, KEY)) === "sk-keep-mine",
  );
  // Idempotent: the delete hook can be retried, and a second run must not throw.
  await retireDeletedUser({ id: USER, email: null, name: null });
  check("a second purge is a clean no-op", (await secrets.hasAnySecret(USER)) === false);

  await cleanup();
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
