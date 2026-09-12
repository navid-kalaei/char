// Summariser hung-provider degrade test (fragility sweep #22) + the summary-model
// escalation router (audit S1).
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
//
// The SAME harness shape (a local server + a file-only catalog reverse-proxied to
// it) drives audit S1's escalation router in part 2, because a refusal is a
// PROVIDER response and the fake-inference seam cannot produce one. A second
// server answers by requested model: `refuse-upstream` returns finish_reason
// content_filter, `turn-upstream` returns a real summary. That is the whole
// router — cheap pin refuses → escalate to the turn model → commit + bill ONCE,
// on the turn model, at the unchanged refId.

import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";
import { seedLineage } from "./lib/test-ids.mjs";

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
  // Part 2's provider: answers by requested model — a content_filter refusal for
  // the cheap pin, a real summary for the turn model. One JSON handler, no fakes.
  const REFUSED_SUMMARY = "- they crossed the ford at dusk";
  const replyServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += String(c)));
    req.on("end", () => {
      let model = "";
      try {
        model = String((JSON.parse(raw) as { model?: unknown }).model ?? "");
      } catch {
        model = "";
      }
      const refuse = model === "refuse-upstream";
      // The AI SDK always streams (generateParts uses streamText), so the fixture
      // must speak OpenAI-format SSE — a plain JSON body yields no parts at all.
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      // The SDK validates the full OpenAI chunk shape — id/object/created/model
      // and an indexed choice are required, not optional decoration.
      const chunk = (choice: unknown, usage?: unknown) =>
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-fixture",
            object: "chat.completion.chunk",
            created: 1,
            model,
            choices: [choice],
            ...(usage ? { usage } : {}),
          })}\n\n`,
        );
      if (!refuse) chunk({ index: 0, delta: { role: "assistant", content: REFUSED_SUMMARY }, finish_reason: null });
      chunk({ index: 0, delta: {}, finish_reason: refuse ? "content_filter" : "stop" }, {
        prompt_tokens: 500,
        completion_tokens: 50,
        total_tokens: 550,
      });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise<void>((resolve) => replyServer.listen(0, "127.0.0.1", resolve));
  const replyAddr = replyServer.address();
  const replyPort = typeof replyAddr === "object" && replyAddr ? replyAddr.port : 0;

  const catalogPath = join(mkdtempSync(join(tmpdir(), "summariser-hang-")), "char-models.yaml");
  writeFileSync(
    catalogPath,
    [
      "credentials:",
      "  hang:",
      "    provider: openai",
      "    apiKey: test-key",
      `    reverseProxy: http://127.0.0.1:${port}/v1`,
      "  reply:",
      "    provider: openai",
      "    apiKey: test-key",
      `    reverseProxy: http://127.0.0.1:${replyPort}/v1`,
      "catalog:",
      "  - id: hang-model",
      "    name: Hang Model",
      "    price: { inputPerMillion: 1, outputPerMillion: 1 }",
      "    backends:",
      "      - credential: hang",
      "        model: hang-upstream",
      "        priority: 1",
      "  - id: refuse-model",
      "    name: Refusing Cheap Summariser",
      "    price: { inputPerMillion: 1, outputPerMillion: 1 }",
      "    backends:",
      "      - credential: reply",
      "        model: refuse-upstream",
      "        priority: 1",
      "  - id: turn-model",
      "    name: Turn Model",
      "    price: { inputPerMillion: 10, outputPerMillion: 10 }",
      "    backends:",
      "      - credential: reply",
      "        model: turn-upstream",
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
    // seedLineage's rows are keyed by fixture id, not by user — wipeUsers's
    // user-keyed delete list does not reach the card.
    await pgPool.query(`DELETE FROM character_lineage WHERE user_id = $1`, [U]).catch(() => {});
    await pgPool.query(`DELETE FROM character_card WHERE card_id = 'hang-card'`).catch(() => {});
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
    // `chat.lineage_id` is FK'd to character_lineage (0066), so the fixture tree
    // needs a real lineage row to hang off — the bare id used to insert fine.
    await seedLineage(pgPool, U, "hang-lineage", "hang-card");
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
        userName: "User",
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

    // ── Part 2 (audit S1): the summary-model escalation router ────────────────
    // A cheap catalog pin that CONTENT-FILTERS must not kill the chat's memory:
    // it escalates once to the (permissive) turn model, commits that result, and
    // bills exactly ONE call — the committed one — on the UNCHANGED refId. The
    // refused primary is a confirmed zero-value call the platform absorbs, so it
    // gets neither a usage row nor a debit.
    const refuseModel = await catalog.resolveCatalogModel("refuse-model");
    const turnModel = await catalog.resolveCatalogModel("turn-model");
    if (!refuseModel || !turnModel) {
      check("S1 harness: refuse-model + turn-model resolve from the catalog", false);
    } else {
      /** A fresh chat with enough backlog that summarisation is genuinely due. */
      const freshChat = async (lineage: string) => {
        await seedLineage(pgPool, U, lineage, "hang-card");
        const c = await chats.getOrCreateActiveChat(U, lineage, "hang-card", {
          seedFirstMessage: "The scene begins.",
        });
        for (let i = 0; i < 6; i++) {
          await chats.appendMessage(U, c.id, { role: "user", content: `turn ${i} — worth remembering` });
          await chats.appendMessage(U, c.id, { role: "character", content: `reply ${i}` });
        }
        const read = await chats.readChatById(U, c.id);
        if (!read) throw new Error("fresh chat vanished");
        return read;
      };
      // recordUsage + debitWallet are fire-and-forget (off the reply critical path),
      // so the rows land shortly AFTER maybeSummarise resolves. Poll briefly rather
      // than racing them.
      const settle = async (want: () => Promise<boolean>): Promise<void> => {
        for (let i = 0; i < 40; i++) {
          if (await want()) return;
          await new Promise((r) => setTimeout(r, 50));
        }
      };
      const summaryRows = async (chatId: string) =>
        (
          await pgPool.query<{ model: string }>(
            `SELECT model FROM usage_event WHERE user_id = $1 AND kind = 'summary' AND chat_id = $2`,
            [U, chatId],
          )
        ).rows;
      const summaryDebits = async (chatId: string) =>
        (
          await pgPool.query<{ ref_id: string }>(
            `SELECT ref_id FROM wallet_ledger WHERE user_id = $1 AND source = 'summary' AND ref_id LIKE $2`,
            [U, `${chatId}%`],
          )
        ).rows;

      console.log("\n  S1 escalation: a refusing cheap pin escalates to the turn model:");
      const esc = await freshChat("s1-escalate-lineage");
      await summarisation.maybeSummarise({
        userId: U,
        chat: esc,
        history: esc.messages,
        settings,
        userName: "User",
        characterName: "Marra",
        characterId: "hang-card",
        charModel: turnModel,
        summaryModel: refuseModel,
        dryRun: false,
        providerTimeoutMs: 5000,
      });
      const escAfter = await chats.readChatById(U, esc.id);
      check("escalation: the turn model's summary was committed", (escAfter?.summary ?? "") === REFUSED_SUMMARY, JSON.stringify(escAfter?.summary));
      check("escalation: the pointer advanced", (escAfter?.summarisedThrough ?? 0) > 0);
      await settle(async () => (await summaryRows(esc.id)).length > 0 && (await summaryDebits(esc.id)).length > 0);
      const escRows = await summaryRows(esc.id);
      check("escalation: exactly ONE summary usage row (the refused primary is not billed)", escRows.length === 1, JSON.stringify(escRows));
      check("escalation: …and it is attributed to the TURN model, not the cheap pin", escRows[0]?.model === "turn-model", JSON.stringify(escRows));
      const escDebits = await summaryDebits(esc.id);
      check("escalation: exactly ONE summary debit", escDebits.length === 1, JSON.stringify(escDebits));
      check(
        "escalation: on the UNCHANGED refId (<chatId>:<foldTo>) — billing idempotency per fold point is intact",
        escDebits[0]?.ref_id === `${esc.id}:${escAfter?.summarisedThrough}`,
        JSON.stringify(escDebits),
      );

      console.log("\n  S1 hold: a refusal with nothing to escalate to holds the pointer:");
      const held = await freshChat("s1-hold-lineage");
      const heldThrough = held.summarisedThrough;
      await summarisation.maybeSummarise({
        userId: U,
        chat: held,
        history: held.messages,
        settings,
        userName: "User",
        characterName: "Marra",
        characterId: "hang-card",
        charModel: refuseModel,
        summaryModel: null, // no dedicated pin → nothing to escalate to
        dryRun: false,
        providerTimeoutMs: 5000,
      });
      // Give the (absent) async tail the same window the positive case got, so
      // "nothing billed" is a real observation and not a race we won.
      await new Promise((r) => setTimeout(r, 500));
      const heldAfter = await chats.readChatById(U, held.id);
      check(
        "refused: the running summary is NOT overwritten with the empty completion",
        (heldAfter?.summary ?? "") === "",
        JSON.stringify(heldAfter?.summary),
      );
      check("refused: the pointer HOLDS (the slice is retried next turn)", (heldAfter?.summarisedThrough ?? -1) === heldThrough);
      check("refused: nothing billed — no usage row", (await summaryRows(held.id)).length === 0);
      check("refused: nothing billed — no debit", (await summaryDebits(held.id)).length === 0);
    }
  } finally {
    await wipeAll().catch(() => {});
    hangServer.closeAllConnections();
    replyServer.closeAllConnections();
    await new Promise<void>((resolve) => hangServer.close(() => resolve()));
    await new Promise<void>((resolve) => replyServer.close(() => resolve()));
    console.log(`\n  ${pass} passed, ${fail} failed`);
    await pgPool.end();
    if (fail > 0) process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
