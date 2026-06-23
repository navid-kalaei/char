// Pure-unit tests for the char-native secret store (Phase 1 of ST decoupling,
// docs/ST-DECOUPLING-AND-CHARACTER-STORAGE.md §5c). Exercises the CHAR-NATIVE
// path only — CHAR_NATIVE_SECRETS=1 AND CHAR_NATIVE_INFERENCE=1 so writeSecret
// never dual-writes to ST (no network, no SillyTavern, no Postgres):
//   - encrypt-at-rest (on-disk value is ciphertext, never the raw key)
//   - raw round-trip (readSecretValue decrypts)
//   - masked view shape parity with ST (Record<key, [{id,value,label,active}]>)
//   - has / overwrite / delete-by-id / delete-all
//   - per-user isolation
//   - readSecretValue returns null when the native flag is off
//
// Uses a throwaway user dir under data/users/ and removes it on the way out.
//
//   npm run test:secrets

process.env.CHAR_SECRETS_KEY = "test-secret-key-for-secrets-suite-deadbeef";
process.env.CHAR_NATIVE_SECRETS = "1";
process.env.CHAR_NATIVE_INFERENCE = "1"; // char-only — suppress ST dual-write

import { readFileSync, rmSync } from "fs";
import * as secrets from "../src/lib/secrets.ts";
import { userDataDir, userDataPath } from "../src/lib/user-paths.ts";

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

function cleanup() {
  for (const u of [USER, USER_B]) {
    try {
      rmSync(userDataDir(u), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

async function main() {
  cleanup();

  // --- write + raw round-trip ----------------------------------------------
  const { id } = await secrets.writeSecret(USER, KEY, RAW, "OpenRouter (test)");
  check("write returns an id", typeof id === "string" && id.length > 0);

  const raw = await secrets.readSecretValue(USER, KEY);
  check("readSecretValue round-trips the raw key", raw === RAW, `got ${raw}`);

  // --- encryption at rest ---------------------------------------------------
  const onDisk = readFileSync(userDataPath(USER, "secrets.json"), "utf-8");
  check("on-disk file does NOT contain the raw key", !onDisk.includes(RAW));
  check("on-disk value is enc:v1 ciphertext", onDisk.includes("enc:v1:"));

  // --- masked view (shape parity with ST) ----------------------------------
  const masked = await secrets.readMaskedSecrets(USER);
  const entries = masked[KEY];
  check("masked: one entry under the secret key", Array.isArray(entries) && entries.length === 1);
  check("masked: value is masked, not raw", entries[0].value !== RAW && entries[0].value.includes("1234"));
  check("masked: label preserved", entries[0].label === "OpenRouter (test)");
  check("masked: active true", entries[0].active === true);

  // --- has ------------------------------------------------------------------
  check("hasSecret true after write", (await secrets.hasSecret(USER, KEY)) === true);
  check("hasSecret false for unknown key", (await secrets.hasSecret(USER, "api_key_openai")) === false);
  check("hasSecret false for empty key", (await secrets.hasSecret(USER, "")) === false);

  // --- overwrite (single entry, fixes ST's append/resurrect model) ----------
  await secrets.writeSecret(USER, KEY, "sk-or-v1-rotated-9999", "Rotated");
  const after = await secrets.readMaskedSecrets(USER);
  check("overwrite keeps exactly one entry", after[KEY].length === 1);
  check("overwrite stores the new value", (await secrets.readSecretValue(USER, KEY)) === "sk-or-v1-rotated-9999");

  // --- per-user isolation ---------------------------------------------------
  check("other user has no secret", (await secrets.hasSecret(USER_B, KEY)) === false);
  check("other user reads null", (await secrets.readSecretValue(USER_B, KEY)) === null);

  // --- delete by mismatched id is a no-op -----------------------------------
  await secrets.deleteSecret(USER, KEY, "not-the-real-id");
  check("delete with wrong id leaves the key", (await secrets.hasSecret(USER, KEY)) === true);

  // --- delete all (no id) ---------------------------------------------------
  await secrets.deleteSecret(USER, KEY);
  check("delete-all removes the key", (await secrets.hasSecret(USER, KEY)) === false);
  check("masked empty after delete", Object.keys(await secrets.readMaskedSecrets(USER)).length === 0);

  // --- native flag off → raw read suppressed --------------------------------
  await secrets.writeSecret(USER, KEY, RAW, "x");
  process.env.CHAR_NATIVE_SECRETS = "";
  check("readSecretValue null when CHAR_NATIVE_SECRETS off", (await secrets.readSecretValue(USER, KEY)) === null);
  process.env.CHAR_NATIVE_SECRETS = "1";

  cleanup();
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});
