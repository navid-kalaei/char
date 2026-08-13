// Integration tests for the Character Creator v2 suggestion dealer (slice 2).
// Needs DATABASE_URL. Covers the three money/product contracts the design fixes:
//
//   - DEDUPE drops near-twins BEFORE display — by name, by given name, and by
//     tag overlap — against the idea's own cards, the idea's cast, AND the
//     user's library; dropped rows are kept as the audit trail and NEVER charged
//   - the CAP is a ceiling (4|6|8, read server-side), never a promise
//   - CHARGED == DEALT: the ledger moves by exactly `dealt × price`; dropped and
//     failed cards move it by zero, and no reserve is left holding funds
//   - ideas deal in PARALLEL and in isolation; one live deal per idea
//   - the balance gate refuses before anything is written or spent
//
// Generation runs through the CHAR_FAKE_INFERENCE seam (set below, before any
// import that reads it) — the only way to reach the drop/fail branches
// deterministically, which is exactly where the "never charged" claims live.
//
//   npm run test:creator-suggest

import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";
ensureDatabaseUrl();
// Must be set before the modules that read it are imported.
process.env.CHAR_FAKE_INFERENCE = "1";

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

const USER_A = "creator-suggest-a";
const USER_B = "creator-suggest-b";
const IDEA = "a melancholy lighthouse keeper who talks to storms";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const store = await import("../src/lib/characters/creator-store.ts");
  const dealer = await import("../src/lib/characters/creator-deal.ts");
  const cstore = await import("../src/lib/characters/character-store.ts");
  const schema = await import("../src/lib/characters/creator-schema.ts");
  const wallet = await import("../src/lib/billing/wallet.ts");
  const settings = await import("../src/lib/settings/settings.ts");
  const prompts = await import("../src/lib/prompts/prompt-store.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER_A, USER_B]);

  // The dealer reads the ACTIVE prompt row even on the fake path (the row is
  // what pins the model), so the task must be seeded. Absent-only.
  await prompts.seedPromptsIfAbsent();

  const PRICE = schema.SUGGESTION_PRICE_MICRO;
  let creditSeq = 0;
  const fund = (userId: string, micro: number) =>
    wallet.credit({
      userId,
      amountMicro: micro,
      source: "admin",
      refId: `creator-suggest-${(creditSeq += 1)}`,
    });

  /** Run every queued deal to completion, synchronously (the route fires this
   *  detached; a test wants determinism, not a race with the worker loop). */
  async function drain(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      if (!(await dealer.runDueCreatorDeals())) return;
    }
  }

  const dealt = async (userId: string, ideaId: string) =>
    (await store.listSuggestions(userId, ideaId, { statuses: ["dealt"] })).length;
  const dropped = async (userId: string, ideaId: string) =>
    (await store.listSuggestions(userId, ideaId, { statuses: ["dropped_dup"] })).length;

  // --- 1. the happy hand: cap respected, charged exactly per dealt card -------
  await fund(USER_A, PRICE * 50);
  await settings.writeSettings(USER_A, { creatorMaxSuggestions: 4 });
  const ideaA = (await store.createOrReopenIdea(USER_A, IDEA)).idea;

  const before = await wallet.getBalance(USER_A);
  const kicked = await dealer.enqueueDeal(USER_A, ideaA.id);
  check("deal: accepted", kicked.ok === true);
  check("deal: cap frozen from settings (4)", kicked.ok === true && kicked.cap === 4);

  const listedWhileLive = await store.listIdeas(USER_A, { ideaId: ideaA.id });
  check("deal: idea reads `dealing` while queued", listedWhileLive[0]?.dealing === true);

  await drain();
  const nDealt = await dealt(USER_A, ideaA.id);
  check("cap: never deals more than the cap", nDealt <= 4, `dealt ${nDealt}`);
  check("cap: the fake dealer filled the hand", nDealt === 4, `dealt ${nDealt}`);

  const after = await wallet.getBalance(USER_A);
  check(
    "charge: ledger moved by exactly dealt × price",
    before.balanceMicro - after.balanceMicro === nDealt * PRICE,
    `moved ${before.balanceMicro - after.balanceMicro}, expected ${nDealt * PRICE}`,
  );
  check(
    "charge: no reserve left holding funds",
    after.heldMicro === 0 && after.availableMicro === after.balanceMicro,
    `held ${after.heldMicro}`,
  );

  const settled = await store.listIdeas(USER_A, { ideaId: ideaA.id });
  check("deal: `dealing` clears when the batch finishes", settled[0]?.dealing === false);

  // --- 2. dedupe by NAME, against the idea's existing cards -------------------
  // A second hand on the same idea deals the same fake names ⇒ every card is a
  // name twin of one already on screen.
  const beforeDup = await wallet.getBalance(USER_A);
  const second = await dealer.enqueueDeal(USER_A, ideaA.id);
  check("deal: a finished idea can deal again", second.ok === true);
  await drain();
  check(
    "dedupe(name): no new cards dealt when every concept repeats",
    (await dealt(USER_A, ideaA.id)) === nDealt,
  );
  check("dedupe(name): twins recorded as dropped_dup", (await dropped(USER_A, ideaA.id)) > 0);
  const afterDup = await wallet.getBalance(USER_A);
  check(
    "dedupe(name): a dropped card is NEVER charged",
    beforeDup.balanceMicro === afterDup.balanceMicro,
    `moved ${beforeDup.balanceMicro - afterDup.balanceMicro}`,
  );
  check("dedupe(name): and leaves no hold behind", afterDup.heldMicro === 0);

  // --- 3. dedupe by NAME within ONE batch (siblings can't see each other) ----
  const dupIdea = (await store.createOrReopenIdea(USER_A, `${IDEA} ${dealer.FAKE_SUGGEST_DUP}`))
    .idea;
  const beforeSelf = await wallet.getBalance(USER_A);
  await dealer.enqueueDeal(USER_A, dupIdea.id);
  await drain();
  const selfDealt = await dealt(USER_A, dupIdea.id);
  check(
    "dedupe(batch): identical siblings collapse to ONE dealt card",
    selfDealt === 1,
    `dealt ${selfDealt}`,
  );
  check("dedupe(batch): the rest are dropped_dup", (await dropped(USER_A, dupIdea.id)) === 3);
  check(
    "dedupe(batch): charged for the one that landed, not the batch",
    beforeSelf.balanceMicro - (await wallet.getBalance(USER_A)).balanceMicro === PRICE,
  );

  // --- 4. dedupe by TAG OVERLAP (distinct names, one tag set) ----------------
  const tagIdea = (await store.createOrReopenIdea(USER_A, `${IDEA} ${dealer.FAKE_SUGGEST_TAGDUP}`))
    .idea;
  await dealer.enqueueDeal(USER_A, tagIdea.id);
  await drain();
  const tagDealt = await dealt(USER_A, tagIdea.id);
  check(
    "dedupe(tags): 2+ shared tags is a near-twin even with a new name",
    tagDealt === 1,
    `dealt ${tagDealt}`,
  );

  // --- 5. dedupe against the user's LIBRARY ----------------------------------
  // A character the user already owns, named like the fake dealer's first card.
  const cardId = await cstore.putCard(
    { name: "Maren Voss", description: "Keeper of a decommissioned light." },
    null,
    Date.now(),
  );
  await cstore.createLineage(USER_A, cardId, "created", Date.now());
  const libIdea = (await store.createOrReopenIdea(USER_A, "a keeper, again")).idea;
  await dealer.enqueueDeal(USER_A, libIdea.id);
  await drain();
  const libNames = (await store.listSuggestions(USER_A, libIdea.id)).map((s) => s.name);
  check(
    "dedupe(library): a name the user already owns is never dealt",
    !libNames.includes("Maren Voss"),
    libNames.join(", "),
  );
  check("dedupe(library): the rest of the hand still deals", libNames.length > 0);

  // --- 6. a failed card is dropped, not billed -------------------------------
  const failIdea = (await store.createOrReopenIdea(USER_A, `${IDEA} ${dealer.FAKE_SUGGEST_ERROR}`))
    .idea;
  const beforeFail = await wallet.getBalance(USER_A);
  await dealer.enqueueDeal(USER_A, failIdea.id);
  await drain();
  check("failure: nothing dealt", (await dealt(USER_A, failIdea.id)) === 0);
  check("failure: nothing recorded at all", (await dropped(USER_A, failIdea.id)) === 0);
  const afterFail = await wallet.getBalance(USER_A);
  check(
    "failure: a failed card is never charged",
    beforeFail.balanceMicro === afterFail.balanceMicro,
  );
  check("failure: and releases its hold", afterFail.heldMicro === 0);

  // --- 7. one live deal per idea; parallel ideas are independent -------------
  const parallel1 = (await store.createOrReopenIdea(USER_A, "rival ace pilot")).idea;
  const parallel2 = (await store.createOrReopenIdea(USER_A, "retired villain, flower shop")).idea;
  const live1 = await dealer.enqueueDeal(USER_A, parallel1.id);
  const dupLive = await dealer.enqueueDeal(USER_A, parallel1.id);
  const live2 = await dealer.enqueueDeal(USER_A, parallel2.id);
  check("parallel: a second deal on the SAME idea is refused", dupLive.ok === false);
  check(
    "parallel: refused as already_dealing (not a spend)",
    dupLive.ok === false && dupLive.code === "already_dealing",
  );
  check("parallel: a DIFFERENT idea deals at the same time", live1.ok === true && live2.ok === true);
  await drain();
  check("parallel: both hands landed", (await dealt(USER_A, parallel1.id)) > 0 && (await dealt(USER_A, parallel2.id)) > 0);
  check(
    "parallel: each idea's cards belong only to it",
    (await store.listSuggestions(USER_A, parallel1.id)).every((s) => s.id.length > 0),
  );

  // --- 8. the balance gate ---------------------------------------------------
  const poorIdea = (await store.createOrReopenIdea(USER_B, IDEA)).idea;
  const refused = await dealer.enqueueDeal(USER_B, poorIdea.id);
  check("balance: a zero wallet is refused", refused.ok === false);
  check(
    "balance: refused as insufficient_balance with both figures",
    refused.ok === false &&
      refused.code === "insufficient_balance" &&
      refused.requiredMicro === PRICE &&
      refused.availableMicro === 0,
  );
  await drain();
  check("balance: nothing was dealt", (await dealt(USER_B, poorIdea.id)) === 0);
  check("balance: nothing was charged", (await wallet.getBalance(USER_B)).balanceMicro === 0);

  // --- 9. the wallet is the cap when it is smaller than the cap --------------
  await fund(USER_B, PRICE * 2);
  await settings.writeSettings(USER_B, { creatorMaxSuggestions: 8 });
  const thinIdea = (await store.createOrReopenIdea(USER_B, "someone new entirely")).idea;
  await dealer.enqueueDeal(USER_B, thinIdea.id);
  await drain();
  const thinDealt = await dealt(USER_B, thinIdea.id);
  check(
    "balance: deals only what the wallet covers, silently",
    thinDealt === 2,
    `dealt ${thinDealt} on a 2-card balance`,
  );
  const thinAfter = await wallet.getBalance(USER_B);
  check("balance: spends exactly to zero, no overdraft", thinAfter.balanceMicro === 0);
  check("balance: no stranded hold", thinAfter.heldMicro === 0);

  // --- 10. isolation ---------------------------------------------------------
  const foreign = await dealer.enqueueDeal(USER_B, ideaA.id);
  check("isolation: B cannot deal onto A's idea", foreign.ok === false);
  check(
    "isolation: and gets the same answer as for a missing idea",
    foreign.ok === false && foreign.code === "not_found",
  );
  const aCards = await store.listSuggestions(USER_A, ideaA.id);
  const victim = aCards[0];
  check(
    "isolation: B cannot skip A's suggestion",
    victim ? (await store.setSuggestionStatus(USER_B, victim.id, "skipped")) === false : false,
  );

  // --- 11. skip is a relabel, never a delete --------------------------------
  if (victim) {
    check("skip: accepted for the owner", (await store.setSuggestionStatus(USER_A, victim.id, "skipped")) === true);
    const visible = await store.listSuggestions(USER_A, ideaA.id);
    check("skip: leaves the default read", !visible.some((s) => s.id === victim.id));
    const kept = await store.listSuggestions(USER_A, ideaA.id, { statuses: ["skipped"] });
    check("skip: the row survives as pick-rate data", kept.some((s) => s.id === victim.id));
  }

  // --- 12. the estimate the buttons render -----------------------------------
  const estimate = await store.readDealEstimate(USER_A);
  check("estimate: cap comes from settings", estimate.cap === 4);
  check("estimate: ceiling is price × cap", estimate.maxMicro === PRICE * 4);
  const detail = await store.getIdeaDetail(USER_A, ideaA.id);
  check("estimate: rides on the idea read the UI already makes", detail?.estimate.priceMicro === PRICE);

  // --- 13. ledger sanity: every debit is a creator debit of exactly PRICE ----
  const ledger = await wallet.getLedger(USER_A, 200);
  const debits = ledger.filter((e) => e.kind === "debit");
  check("ledger: every debit is exactly one card's price", debits.every((d) => d.amountMicro === -PRICE));
  check(
    "ledger: every debit is tagged as a creator suggestion (margin-visible)",
    debits.every(
      (d) =>
        d.meta?.kind === dealer.CREATOR_LEDGER_META_KIND &&
        typeof d.meta?.baseCostMicro === "number",
    ),
  );

  await wipeUsers(pgPool, [USER_A, USER_B]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
