// Regression test for the reserve LEAK on a config throw (audit #22).
//
// chat/route.ts reserves the turn's max cost, then awaits resolveUpstream().
// resolveUpstream is contracted to NEVER throw — it returns { upstream, terminalError }
// — and the route releases the reserve only on a RETURNED terminalError (route.ts:300).
// Before the fix, `await loadCharConfig()` sat OUTSIDE any try in resolveUpstream's
// charModel branch: a malformed/unreadable char-models.yaml REJECTED, the POST 500'd,
// and the `held` reserve was never released — leaking every in-flight user's max hold
// for RESERVE_TTL (10 min). The fix wraps that load so the throw becomes a terminalError.
//
// This proves the full sequence the route runs:
//   reserve (held) → config throws → resolveUpstream RESOLVES to a terminalError
//   (no throw) → the route's release path runs → reserve is `released`, not leaked,
//   and the held credit returns to available.
//
//   node --import ./scripts/ts-register.mjs scripts/billing-reserve-leak-tests.ts
//     (needs DATABASE_URL / .env.local + the dev Postgres up)
//
// Skips LOUDLY (exit 0) if the DB isn't reachable, so `npm run test:billing` stays
// green on a machine without the local Postgres running (same contract as its siblings).

import { readFileSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";

// pgPool in lib/billing/wallet reads process.env.DATABASE_URL AT IMPORT — set it
// from .env.local BEFORE importing anything under src/lib (hence dynamic imports).
if (!process.env.DATABASE_URL) {
  try {
    const raw = readFileSync(".env.local", "utf8");
    const m = raw.match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1]?.trim().replace(/^["']|["']$/g, "");
  } catch {
    /* ignore */
  }
}

// CHAR_MODELS_CONFIG is captured when char-catalog is first imported → point it at
// a temp fixture BEFORE any import below. We start with a VALID catalog, then
// overwrite this same path with a malformed one to force loadCharConfig() to throw.
const cfgPath = path.join(os.tmpdir(), `char-models-reserve-leak-test-${process.pid}.yaml`);
process.env.CHAR_MODELS_CONFIG = cfgPath;
// Pin catalog resolution to this fixture file — REQUIRED here, not just cosmetic:
// since the catalog→Postgres migration (#17) loadCharConfig() prefers the DB doc
// when present, so on a seeded dev DB (a) decrypting the doc without a key throws
// and (b) — worse — overwriting the YAML with malformed content below would be a
// no-op, so the "config throws" regression scenario (audit #22) would never fire.
// Forcing file-only makes the malformed-YAML throw real again. Same discipline as
// billing-catalog-tests.ts.
process.env.CHAR_CATALOG_SOURCE = "file";
process.env.CHAR_SECRETS_KEY ??= "reserve-leak-tests-key";
const VALID_YAML = `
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
`;
// Unclosed YAML flow sequence — js-yaml throws on load, so readAndValidate (and
// thus loadCharConfig) rejects. This is the "malformed char-models.yaml" case.
const MALFORMED_YAML = `catalog: [unclosed`;
writeFileSync(cfgPath, VALID_YAML, "utf-8");

const USER = "audit-reserve-leak-user";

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
  console.log("\nReserve-leak regression (audit #22: config throw releases the reserve)");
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

  const { resolveUpstream } = await import("../src/lib/inference/chat-inference.ts");
  const { reserveTurn } = await import("../src/lib/billing/chat-billing.ts");
  const { adjust, getBalance, releaseReserve } = await import("../src/lib/billing/wallet.ts");
  const { resolveCatalogModel, reloadCharConfig } = await import("../src/lib/billing/char-catalog.ts");
  const { AppSettingsSchema } = await import("../src/lib/settings/settings-schema.ts");

  const cleanup = async () => {
    await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet WHERE user_id=$1", [USER]);
  };

  try {
    await cleanup();

    // --- Phase 1: valid catalog → fund → reserve (held) ---------------------
    await reloadCharConfig();
    const charModel = await resolveCatalogModel("char-fast");
    check("catalog resolves char-fast (valid config)", !!charModel, String(charModel));
    if (!charModel) throw new Error("fixture catalog did not resolve char-fast");

    const FUND_MICRO = 10_000_000; // $10
    await adjust({ userId: USER, amountMicro: FUND_MICRO, kind: "adjustment", source: "test", refId: "seed" });

    const connection = {
      ...AppSettingsSchema.parse({}).connection,
      source: "char",
      model: "char-fast",
    };
    const messages = [{ role: "user" as const, content: "hello" }];
    const effMaxTokens = 128;

    const reservation = await reserveTurn({
      userId: USER,
      charModel,
      isManaged: true,
      messages,
      model: "char-fast",
      effMaxTokens,
      chatId: "chat-reserve-leak",
    });
    check("reserveTurn succeeds with a funded wallet", reservation.ok === true, JSON.stringify(reservation));
    const reserveId = reservation.ok ? reservation.reserveId : null;
    check("a reserveId was issued (managed turn holds credit)", !!reserveId, String(reserveId));
    if (!reserveId) throw new Error("no reserveId issued");

    {
      const { rows } = await pool.query<{ status: string }>(
        "SELECT status FROM wallet_reserve WHERE id=$1 AND user_id=$2",
        [reserveId, USER]
      );
      check("reserve row is 'held' before resolveUpstream", rows[0]?.status === "held", rows[0]?.status);
      const bal = await getBalance(USER);
      check("held credit reduces available below the funded balance", bal.availableMicro < FUND_MICRO, JSON.stringify(bal));
    }

    // --- Phase 2: malformed catalog → resolveUpstream must NOT throw ---------
    writeFileSync(cfgPath, MALFORMED_YAML, "utf-8");
    // Bust the catalog cache so the next loadCharConfig() re-reads the now-malformed
    // file and throws. reloadCharConfig itself rejects (it eagerly re-loads) — swallow it.
    await reloadCharConfig().catch(() => {});

    let threw = false;
    let resolution: Awaited<ReturnType<typeof resolveUpstream>> | null = null;
    try {
      resolution = await resolveUpstream({
        privateTurn: false,
        userId: USER,
        charModel,
        connection,
        messages,
        stop: [],
        effMaxTokens,
      });
    } catch (err) {
      threw = true;
      console.log(`    (resolveUpstream threw: ${(err as Error)?.message})`);
    }
    check("resolveUpstream does NOT throw on a malformed catalog (the fix)", threw === false);
    check("resolveUpstream returns no upstream", !!resolution && resolution.upstream === null, JSON.stringify(resolution?.upstream ?? null));
    check(
      "resolveUpstream returns a terminalError (backend_unreachable)",
      resolution?.terminalError?.code === "backend_unreachable",
      JSON.stringify(resolution?.terminalError ?? null)
    );

    // --- Phase 3: the route's release path runs → reserve released ----------
    // Mirror chat/route.ts:300 — upstream is null, so release the hold.
    if (resolution && !resolution.upstream) {
      await releaseReserve(USER, reserveId);
    }
    {
      const { rows } = await pool.query<{ status: string }>(
        "SELECT status FROM wallet_reserve WHERE id=$1 AND user_id=$2",
        [reserveId, USER]
      );
      check("reserve row is 'released' (not leaked 'held') after the throw path", rows[0]?.status === "released", rows[0]?.status);
      const bal = await getBalance(USER);
      check("held credit returned to available (no leak)", bal.availableMicro === FUND_MICRO, JSON.stringify(bal));
      check("no debit occurred (balance unchanged)", bal.balanceMicro === FUND_MICRO, JSON.stringify(bal));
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
  console.error("reserve-leak test harness error:", e);
  rmSync(cfgPath, { force: true });
  process.exit(2);
});
