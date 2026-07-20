// Summariser hung-provider degrade test (fragility sweep #22).
//
//   npm run test:summariser-hang
//
// #22 gave every provider call an AbortSignal. `npm run test:provider-signal`
// proves statically that a signal is PASSED at every call site — but passing a
// signal and *degrading correctly when it fires* are different claims, and only
// the second one matters to a user mid-conversation.
//
// This is the second claim, for the highest-stakes path. The summariser runs
// inside chat-turn processing (and on the memory-job worker, which has no
// deadline of its own) while a wallet reserve is held. Before the timeout, a
// provider that accepted the socket and never answered pinned that turn forever.
//
// Harness modelled on the #8 one in scripts/task-exec-tests.ts: a local server
// that ACCEPTS the connection and never responds, plus a file-only Char catalog
// whose credential reverse-proxies to it — so the REAL (non-fake) provider path
// runs against a hung socket with zero egress. CHAR_FAKE_INFERENCE is deleted
// for the hang case precisely because the fake seam would skip the branch under
// test.
//
// The degrade contract (src/lib/memory/chat-summarisation.ts): maybeSummarise
// catches everything, warns, and returns — the turn proceeds WITHOUT a summary
// refresh. So the assertions are: it does not throw, it returns within the
// budget, the chat's summary state is untouched (no half-written summary), and
// nothing is billed for a call that never produced output.

import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";

ensureDatabaseUrl();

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

const U = "summariser-hang-user";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  // A socket that accepts and never answers. The abort budget is the only way out.
  const hangServer = createServer(() => {
    /* never respond */
  });
  await new Promise<void>((resolve) => hangServer.listen(0, "127.0.0.1", resolve));
  const addr = hangServer.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  // File-only catalog pointing the managed credential at the hung socket. Must be
  // set BEFORE the dynamic imports — char-catalog reads these at module load.
  const catalogPath = join(mkdtempSync(join(tmpdir(), "summariser-hang-")), "char-models.yaml");
  writeFileSync(
    catalogPath,
    [
      "credentials:",
      "  hang:",
      "    provider: openai",
      "    apiKey: test-key",
      `    reverseProxy: http://127.0.0.1:${port}/v1`,
      "catalog:",
      "  - id: hang-model",
      "    name: Hang Model",
      "    price: { inputPerMillion: 1, outputPerMillion: 1 }",
      "    backends:",
      "      - credential: hang",
      "        model: hang-upstream",
      "        priority: 1",
    ].join("\n"),
  );
  process.env.CHAR_MODELS_CONFIG = catalogPath;
  process.env.CHAR_CATALOG_SOURCE = "file";
  // The branch under test is the REAL provider call — the fake seam would skip it.
  delete process.env.CHAR_FAKE_INFERENCE;

  const chats = await import("../src/lib/chat/chats.ts");
  const summarisation = await import("../src/lib/memory/chat-summarisation.ts");
  const { AppSettingsSchema } = await import("../src/lib/settings/settings-schema.ts");
  const catalog = await import("../src/lib/billing/char-catalog.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  const charModel = await catalog.resolveCatalogModel("hang-model");
  if (!charModel) {
    console.log("  \x1b[31m✗\x1b[0m could not load the hang catalog model — harness broken");
    process.exit(1);
  }

  /** wipeUsers covers the chat tables but NOT the money/telemetry ones, and this
   *  test asserts on their EMPTINESS — a stale row from a prior run would fail it. */
  async function wipeAll(): Promise<void> {
    await wipeUsers(pgPool, [U]);
    for (const t of ["usage_event", "wallet_ledger", "wallet"]) {
      await pgPool.query(`DELETE FROM ${t} WHERE user_id = $1`, [U]).catch(() => {});
    }
  }

  try {
    await wipeAll();

    // A chat with enough turns that summarisation is genuinely due. summaryThreshold
    // is deliberately tiny so maybeSummarise reaches the provider call rather than
    // returning early on its own necessity check.
    const settings = AppSettingsSchema.parse({
      summaryThreshold: 2,
      summaryKeepRecent: 1,
    });
    const chat = await chats.getOrCreateActiveChat(U, "hang-lineage", "hang-card", {
      seedFirstMessage: "The scene begins.",
    });
    for (let i = 0; i < 6; i++) {
      await chats.appendMessage(U, chat.id, { role: "user", content: `turn ${i} — something worth remembering` });
      await chats.appendMessage(U, chat.id, { role: "character", content: `reply ${i}` });
    }
    const before = await chats.readChatById(U, chat.id);
    const history = before?.messages ?? [];
    // maybeSummarise MUTATES the chat object in place, so snapshot primitives —
    // comparing the object to itself afterwards can never fail.
    const summaryBefore = before?.summary ?? "";
    const throughBefore = before?.summarisedThrough ?? 0;
    check("precondition: chat has no summary yet", (before?.summary ?? "") === "", JSON.stringify(before?.summary));

    console.log("\n  hung provider → summariser degrades (#22):");
    const t0 = Date.now();
    let threw: unknown = null;
    try {
      await summarisation.maybeSummarise({
        userId: U,
        chat: before!,
        history,
        settings,
        characterName: "Marra",
        characterId: "hang-card",
        charModel,
        dryRun: false,
        providerTimeoutMs: 300,
      });
    } catch (err) {
      threw = err;
    }
    const elapsed = Date.now() - t0;

    // The degrade contract: swallowed, not surfaced. A throw here would abort the
    // user's chat turn because of a best-effort background refresh.
    check("maybeSummarise does NOT throw on a hung provider", threw === null, String(threw));
    check("aborted within the wall-clock budget", elapsed < 5000, `${elapsed}ms`);

    // No half-written state: a summary that never came back must not advance the
    // pointer, or the un-summarised messages would be dropped from the window.
    const after = await chats.readChatById(U, chat.id);
    check(
      "summary text unchanged in the DB (no partial write)",
      (after?.summary ?? "") === summaryBefore,
      `${JSON.stringify(summaryBefore)} -> ${JSON.stringify(after?.summary)}`,
    );
    check(
      "summarisedThrough pointer NOT advanced in the DB",
      (after?.summarisedThrough ?? 0) === throughBefore,
      `${throughBefore} -> ${after?.summarisedThrough}`,
    );

    // Nothing to bill: the call produced no tokens. A usage row here would mean
    // charging a user for a request that never returned.
    const { rows: usage } = await pgPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM usage_event WHERE user_id = $1 AND kind = 'summary'`,
      [U],
    );
    check("no summary usage row recorded for the aborted call", usage[0]?.n === 0, JSON.stringify(usage[0]));

    // Non-vacuity: prove the harness actually reached the provider. If the catalog
    // or the necessity check had short-circuited, every assertion above would pass
    // trivially on a call that never left the process.
    check(
      "the call really did reach the hung socket (took ~the budget, not ~0ms)",
      elapsed >= 250,
      `${elapsed}ms — under the 300ms budget means the provider was never called`,
    );
  } finally {
    await wipeAll().catch(() => {});
    hangServer.closeAllConnections();
    await new Promise<void>((resolve) => hangServer.close(() => resolve()));
    console.log(`\n  ${pass} passed, ${fail} failed`);
    await pgPool.end();
    if (fail > 0) process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
