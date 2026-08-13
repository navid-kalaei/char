// DB-level tests for resolveChatCreditGate (chat-billing.ts) — the proactive,
// NON-blocking "add credit or connect your own key" notice on a fresh chat.
// Covers: managed + $0 + no BYOK (blocked), managed + funded (not blocked),
// managed + $0 with a usable BYOK profile saved but INACTIVE (not blocked —
// the user isn't actually stuck), active usable BYOK (not blocked), and active
// BYOK with neither key nor alt-routing (not blocked — out of scope: that's a
// connection problem, not a credit one; the trickiest branch to get wrong).
// Runs against the dev Postgres with throwaway user ids and cleans up after
// itself. Uses a temp CHAR_MODELS_CONFIG fixture (same pattern as
// billing-catalog-tests.ts) so it needs no real admin catalog.
//
//   node scripts/chat-credit-gate-tests.ts        (needs DATABASE_URL / .env.local + DB up)
//
// Skips LOUDLY (exit 0) if the DB isn't reachable, so `npm run test:billing`
// stays green on a machine without the local Postgres running.

import { readFileSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";

// writeSecret/readSecretValue need an encryption key (see secrets-tests.ts).
process.env.CHAR_SECRETS_KEY ??= "test-secret-key-for-chat-credit-gate-suite-deadbeef";

// pgPool in lib/billing/wallet reads process.env.DATABASE_URL AT IMPORT — set
// it from .env.local BEFORE importing anything under src/lib (hence the
// dynamic imports below).
if (!process.env.DATABASE_URL) {
  try {
    const raw = readFileSync(".env.local", "utf8");
    const m = raw.match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1]?.trim().replace(/^["']|["']$/g, "");
  } catch {
    /* ignore */
  }
}

// CHAR_MODELS_CONFIG is captured when char-catalog is first imported, so point
// it at a temp fixture BEFORE any import below. Pin catalog resolution to that
// fixture (not the dev DB's char_catalog doc): since the catalog→Postgres
// migration (#17) loadCharConfig() prefers the DB doc when present, so on a
// seeded dev DB the fixture is silently shadowed, "char-fast" doesn't resolve,
// and the gate fails open (blocked:false). Same discipline as billing-catalog-tests.ts.
const cfgPath = path.join(os.tmpdir(), `char-models-credit-gate-test-${process.pid}.yaml`);
process.env.CHAR_MODELS_CONFIG = cfgPath;
process.env.CHAR_CATALOG_SOURCE = "file";
writeFileSync(
  cfgPath,
  `
credentials:
  or-primary:
    provider: openrouter
    apiKey: sk-or-test
defaultModelId: char-fast
catalog:
  - id: char-fast
    name: Char Fast
    description: Quick replies.
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: or-primary, model: openai/gpt-4o-mini, priority: 1 }
`,
  "utf-8"
);

const USER_NO_BYOK = "audit-credit-gate-no-byok";
const USER_FUNDED = "audit-credit-gate-funded";
const USER_INACTIVE_BYOK = "audit-credit-gate-inactive-byok";
const USER_ACTIVE_BYOK = "audit-credit-gate-active-byok";
const USER_BROKEN_BYOK = "audit-credit-gate-broken-byok";
const ALL_USERS = [USER_NO_BYOK, USER_FUNDED, USER_INACTIVE_BYOK, USER_ACTIVE_BYOK, USER_BROKEN_BYOK];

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

async function main() {
  console.log("\nChat credit-gate tests");
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    rmSync(cfgPath, { force: true });
    process.exit(0);
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("SELECT 1");
  } catch {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m Postgres not reachable (start the dev DB to run these)");
    await pool.end().catch(() => {});
    rmSync(cfgPath, { force: true });
    process.exit(0);
  }

  const { resolveChatCreditGate } = await import("../src/lib/billing/chat-billing.ts");
  const { reloadCharConfig } = await import("../src/lib/billing/char-catalog.ts");
  const { adjust } = await import("../src/lib/billing/wallet.ts");
  const { writeSecret, deleteSecret } = await import("../src/lib/connection/secrets.ts");
  const { AppSettingsSchema } = await import("../src/lib/settings/settings-schema.ts");
  // Tables are owned by the boot-time migrator (migrations own the schema).

  const cleanup = async () => {
    for (const u of ALL_USERS) {
      await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM wallet WHERE user_id=$1", [u]);
    }
    await deleteSecret(USER_INACTIVE_BYOK, "api_key_openrouter").catch(() => {});
    await deleteSecret(USER_ACTIVE_BYOK, "api_key_openrouter").catch(() => {});
  };

  function baseSettings() {
    return AppSettingsSchema.parse({});
  }
  function managedConnection() {
    return { ...baseSettings().connection, source: "char", model: "char-fast" };
  }
  function byokConnection() {
    return { ...baseSettings().connection, source: "openrouter", model: "openai/gpt-4o-mini" };
  }

  try {
    await cleanup();
    await reloadCharConfig();

    console.log("\nManaged connection, no BYOK anywhere");
    {
      const settings = { ...baseSettings(), connection: managedConnection(), connectionProfiles: [] };
      const gate = await resolveChatCreditGate(USER_NO_BYOK, settings);
      check("blocked with $0 balance and no BYOK", gate.blocked === true, JSON.stringify(gate));
      if (gate.blocked) {
        check("availableUsd is 0", gate.availableUsd === 0, String(gate.availableUsd));
        check("requiredUsd is positive", gate.requiredUsd > 0, String(gate.requiredUsd));
      }
    }

    console.log("\nManaged connection, sufficiently funded");
    {
      await adjust({ userId: USER_FUNDED, amountMicro: 10_000_000, kind: "adjustment", source: "test", refId: "seed" });
      const settings = { ...baseSettings(), connection: managedConnection(), connectionProfiles: [] };
      const gate = await resolveChatCreditGate(USER_FUNDED, settings);
      check("not blocked with a $10 balance", gate.blocked === false, JSON.stringify(gate));
    }

    console.log("\nManaged connection, $0 balance, but a usable BYOK profile saved (inactive)");
    {
      await writeSecret(USER_INACTIVE_BYOK, "api_key_openrouter", "sk-or-test-key", "test");
      const settings = {
        ...baseSettings(),
        connection: managedConnection(),
        connectionProfiles: [{ id: "p1", name: "My OpenRouter", connection: byokConnection() }],
      };
      const gate = await resolveChatCreditGate(USER_INACTIVE_BYOK, settings);
      check("not blocked — a saved usable BYOK profile means the user isn't stuck", gate.blocked === false, JSON.stringify(gate));
    }

    console.log("\nActive BYOK connection with a real key");
    {
      await writeSecret(USER_ACTIVE_BYOK, "api_key_openrouter", "sk-or-test-key", "test");
      const settings = { ...baseSettings(), connection: byokConnection(), connectionProfiles: [] };
      const gate = await resolveChatCreditGate(USER_ACTIVE_BYOK, settings);
      check("not blocked — active connection is usable BYOK", gate.blocked === false, JSON.stringify(gate));
    }

    console.log("\nActive BYOK connection with NEITHER key nor alt-routing (broken/unconfigured)");
    {
      const settings = { ...baseSettings(), connection: byokConnection(), connectionProfiles: [] };
      const gate = await resolveChatCreditGate(USER_BROKEN_BYOK, settings);
      check(
        "not blocked — broken BYOK is a connection problem, not a credit one (out of scope)",
        gate.blocked === false,
        JSON.stringify(gate)
      );
    }
  } finally {
    await cleanup();
    await pool.end().catch(() => {});
    rmSync(cfgPath, { force: true });
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("chat-credit-gate test harness error:", e);
  rmSync(cfgPath, { force: true });
  process.exit(2);
});
