// Phase 4 — proves the two memory-extraction operator knobs that moved into the
// app_settings ADMIN doc (`memoryCombinedPass`, `extractionFailureBreaker`) are
// genuinely INSTANCE-global: an admin value overrides every user's value at read
// time (readEffectiveSettings), a per-user value never wins, and the breaker is
// clamped on write. A fresh instance resolves to the historical defaults so the
// metered extraction path is byte-identical until an admin changes something.
//
// Store-layer DB test (the route's admin gate — isActiveAdmin, admin+2FA — is
// covered structurally by test:route-guard + the /api/settings getSession path).
//
//   Run: node --import ./scripts/ts-register.mjs scripts/settings-admin-tests.ts
//   (needs DATABASE_URL / .env.local + a migrated DB)

import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";

ensureDatabaseUrl();
// Defensive: readEffectiveSettings can touch char-catalog; give it a secrets key.
process.env.CHAR_SECRETS_KEY ??= "settings-admin-tests-key";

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

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.log("settings-admin-tests: no DATABASE_URL — skipping (set .env.local to run).");
    return;
  }

  const s = await import("../src/lib/settings/settings.ts");
  const { DEFAULT_SETTINGS } = await import("../src/lib/settings/settings-schema.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  const USER = "settings-admin-test-user";

  async function clearAdminDoc(): Promise<void> {
    await pgPool.query("DELETE FROM app_settings WHERE id = 'global'");
  }
  async function reset(): Promise<void> {
    await clearAdminDoc();
    await wipeUsers(pgPool, [USER]);
  }

  await reset();

  console.log("\n  Phase 4 memory-extraction admin knobs:");

  // 0. The two knobs are declared admin keys (config pin).
  check(
    "memoryCombinedPass + extractionFailureBreaker are ADMIN_SETTING_KEYS",
    (s.ADMIN_SETTING_KEYS as readonly string[]).includes("memoryCombinedPass") &&
      (s.ADMIN_SETTING_KEYS as readonly string[]).includes("extractionFailureBreaker")
  );

  // 1. Fresh instance → historical defaults (byte-identical metered path).
  const admin0 = await s.readAdminSettings();
  check(
    "unset admin doc → defaults (combinedPass off, breaker 3)",
    admin0.memoryCombinedPass === false && admin0.extractionFailureBreaker === 3,
    `got combined=${admin0.memoryCombinedPass} breaker=${admin0.extractionFailureBreaker}`
  );
  check("schema default breaker is 3", DEFAULT_SETTINGS.extractionFailureBreaker === 3);

  // 2. Admin write persists to the instance doc.
  await s.writeAdminSettings({ memoryCombinedPass: true, extractionFailureBreaker: 7 });
  const admin1 = await s.readAdminSettings();
  check(
    "admin write persists combinedPass + breaker",
    admin1.memoryCombinedPass === true && admin1.extractionFailureBreaker === 7
  );

  // 3. Admin value overrides EVERY user at read time — even a user whose own doc
  //    sets the opposite. This is what makes the knob instance-global.
  await s.writeSettings(USER, { memoryCombinedPass: false, extractionFailureBreaker: 2 });
  const eff = await s.readEffectiveSettings(USER);
  check(
    "readEffectiveSettings: admin overrides the user's own value",
    eff.memoryCombinedPass === true && eff.extractionFailureBreaker === 7,
    `got combined=${eff.memoryCombinedPass} breaker=${eff.extractionFailureBreaker}`
  );

  // 4. Breaker is clamped on write ([1,20]) — defence-in-depth (the route's zod
  //    already rejects <1 / >20 at the edge). A negative exercises the min clamp;
  //    a falsy 0/blank falls back to the default (mirrors maxContextTokens).
  await s.writeAdminSettings({ extractionFailureBreaker: 999 });
  check("breaker clamped to max 20", (await s.readAdminSettings()).extractionFailureBreaker === 20);
  await s.writeAdminSettings({ extractionFailureBreaker: -5 });
  check("negative breaker clamped to min 1", (await s.readAdminSettings()).extractionFailureBreaker === 1);
  await s.writeAdminSettings({ extractionFailureBreaker: 0 });
  check("zero/blank breaker falls back to default 3", (await s.readAdminSettings()).extractionFailureBreaker === 3);

  // 5. Clearing the admin doc restores defaults for all users (no stale user value
  //    resurfaces — the user's own doc still says 2/false but effective = default).
  await clearAdminDoc();
  const eff2 = await s.readEffectiveSettings(USER);
  check(
    "after admin reset → effective falls back to defaults, not the user's value",
    eff2.memoryCombinedPass === false && eff2.extractionFailureBreaker === 3,
    `got combined=${eff2.memoryCombinedPass} breaker=${eff2.extractionFailureBreaker}`
  );

  await reset();
  await pgPool.end();

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
