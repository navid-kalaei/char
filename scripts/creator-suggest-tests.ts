// Integration tests for the Character Creator v2 suggestion dealer (slice 2).
// Needs DATABASE_URL. Covers the three money/product contracts the design fixes:
//
//   - DEDUPE drops near-twins BEFORE display — by name, by given name, and by
//     tag overlap — against the idea's own cards, the idea's cast, AND the
//     user's library; dropped rows are kept as the audit trail and NEVER charged
//   - the CAP is a ceiling (4|6|8, read server-side), never a promise
//   - CHARGED == DEALT: the ledger moves by exactly `dealt × charge`; dropped and
//     failed cards move it by zero, and no reserve is left holding funds
//   - COST-PLUS (B13): every card's charge is provider cost × MARGIN_TARGET via
//     managedChargeMicro, and a realistic-cost deal raises no negative-margin alert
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
// The fake card's usage is the audit's losing card (B13: glm-5.2 on Alibaba,
// 2385 + 114 tokens, $0.00265) — the one the flat 2,100 µUSD price undercharged.
process.env.CHAR_FAKE_INFERENCE = "prompt=2385;completion=114;cost=0.00265";
const FAKE_COST_MICRO = 2650;
// The per-user brake, pinned for §15. The MINUTE window is disabled and the day
// window is the one under test: this suite deals ~10 hands in two seconds, which
// is not a rate a human reaches but is well past a minute budget — so leaving the
// default on would trip the brake in §1-§7 instead of in the case that means to.
process.env.CHAR_CREATOR_DEAL_RATE_PER_MIN = "0";
process.env.CHAR_CREATOR_DEAL_RATE_PER_DAY = "24";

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
const USER_C = "creator-suggest-c";
const USER_D = "creator-suggest-d";
const USER_G = "creator-suggest-g";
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
  const price = await import("../src/lib/characters/creator-deal-price.ts");
  const costPlus = await import("../src/lib/billing/cost-plus.ts");
  const { MARGIN_TARGET } = await import("../src/lib/billing/margin-policy.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER_A, USER_B, USER_C, USER_D, USER_G]);

  // The dealer reads the ACTIVE prompt row even on the fake path (the row is
  // what pins the model), so the task must be seeded. Absent-only.
  await prompts.seedPromptsIfAbsent();

  // Every payment-anomaly the run raises, by scope (alertPaymentAnomaly logs
  // `[payment-anomaly] <scope>` before it pushes to GlitchTip).
  const anomalies: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    const head = typeof args[0] === "string" ? args[0] : "";
    if (head.startsWith("[payment-anomaly]")) anomalies.push(head.slice("[payment-anomaly] ".length));
    origError(...args);
  };

  /** One card's hold, exactly as runDeal sizes it (idea's own prompt, card's angle). */
  const holdFor = async (idea: string, index: number, avoid = "") => {
    const angle = dealer.ANGLES[index % dealer.ANGLES.length] ?? "";
    const q = await price.dealCardQuote(null, { idea, angle, avoid });
    if (!q) throw new Error("no priceable creator_suggestion model in this environment");
    return q.holdMicro;
  };
  const baseQuote = await price.dealCardQuote(null, { idea: IDEA, angle: "-", avoid: "" });
  if (!baseQuote) throw new Error("no priceable creator_suggestion model in this environment");
  /** Generous per-card funding unit (a hold is the most one card can need). */
  const PRICE = baseQuote.holdMicro * 2;
  /** What every fake card is charged — the cost-plus seam over the fake usage. */
  const CHARGE = costPlus.costPlusChargeMicro({
    providerCostUsd: FAKE_COST_MICRO / 1_000_000,
    price: baseQuote.model.price,
    promptTokens: 2385,
    completionTokens: 114,
  }).costMicro;
  check(
    "cost-plus: the audit's card is charged ≥ its cost × MARGIN_TARGET",
    CHARGE >= FAKE_COST_MICRO * MARGIN_TARGET,
    `charge ${CHARGE} vs cost ${FAKE_COST_MICRO} × ${MARGIN_TARGET}`,
  );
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
  /** The batch row itself — §14 asserts on `dealt`, which no read path exposes. */
  const dealRow = async (id: string) => {
    const res = await pgPool.query<{ dealt: number; status: string }>(
      "SELECT dealt, status FROM creator_deal WHERE id = $1",
      [id],
    );
    return res.rows[0] ?? null;
  };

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
    "charge: ledger moved by exactly dealt × cost-plus charge",
    before.balanceMicro - after.balanceMicro === nDealt * CHARGE,
    `moved ${before.balanceMicro - after.balanceMicro}, expected ${nDealt * CHARGE}`,
  );
  check(
    "charge: no reserve left holding funds",
    after.heldMicro === 0 && after.availableMicro === after.balanceMicro,
    `held ${after.heldMicro}`,
  );

  const settled = await store.listIdeas(USER_A, { ideaId: ideaA.id });
  check("deal: `dealing` clears when the batch finishes", settled[0]?.dealing === false);

  // The locked gender/age (flaws audit §1.2) have to survive the ROUND TRIP —
  // they are read back off the row at BUILD time, long after the deal, and that
  // is the only thing that stops the blueprint guessing a gender from prose.
  // Asserted against the DB, not the concept object: a column the writer forgets
  // typechecks fine and loses the lock silently.
  const rows = (
    await pgPool.query<{ gender: string | null; age: number | null }>(
      `select gender, age from creator_suggestion where user_id = $1 and idea_id = $2`,
      [USER_A, ideaA.id],
    )
  ).rows;
  check("lock: every dealt row persisted a gender", rows.length > 0 && rows.every((r) => r.gender !== null));
  check(
    "lock: every dealt row persisted an adult age",
    rows.length > 0 && rows.every((r) => r.age !== null && r.age >= 18),
    JSON.stringify(rows.map((r) => r.age)),
  );

  // Sections 2–5 test the near-twin drop, which is TEMPORARILY DISABLED (see
  // NEAR_TWIN_DROP_ENABLED in creator-deal.ts + the backlog doc). They gate on
  // the flag so flipping it back re-arms them without touching this file; while
  // off, the else-branch asserts the DISABLED contract instead: twins deal.
  if (dealer.NEAR_TWIN_DROP_ENABLED) {
    // --- 2. dedupe by NAME, against the idea's existing cards -----------------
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

    // --- 3. dedupe by NAME within ONE batch (siblings can't see each other) --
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
      beforeSelf.balanceMicro - (await wallet.getBalance(USER_A)).balanceMicro === CHARGE,
    );

    // --- 4. dedupe by TAG OVERLAP (distinct names, one tag set) --------------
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

    // --- 5. dedupe against the user's LIBRARY --------------------------------
    // A character the user already owns, named like the fake dealer's first card.
    const cardId = await cstore.putCard(
      { name: "Maren Voss", description: "Keeper of a decommissioned light." },
      null,
      Date.now(),
      null,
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
  } else {
    console.log(
      "  \x1b[33m⊘ SKIP\x1b[0m dedupe sections 2–5: NEAR_TWIN_DROP_ENABLED is off (backlog: docs/operations/creator-near-twin-dedupe-2026-08-18.md)",
    );
    // The disabled contract, end to end: a second hand of IDENTICAL siblings
    // (the FAKE_SUGGEST_DUP marker) all DEAL, nothing is recorded dropped_dup,
    // and every dealt card is charged — CHARGED == DEALT survives the disable.
    const dupIdea = (await store.createOrReopenIdea(USER_A, `${IDEA} ${dealer.FAKE_SUGGEST_DUP}`))
      .idea;
    const beforeAll = await wallet.getBalance(USER_A);
    await dealer.enqueueDeal(USER_A, dupIdea.id);
    await drain();
    const allDealt = await dealt(USER_A, dupIdea.id);
    check("dedupe-off: identical siblings ALL deal", allDealt === 4, `dealt ${allDealt}`);
    check("dedupe-off: nothing recorded dropped_dup", (await dropped(USER_A, dupIdea.id)) === 0);
    check(
      "dedupe-off: charged for every dealt card",
      beforeAll.balanceMicro - (await wallet.getBalance(USER_A)).balanceMicro === allDealt * CHARGE,
    );
  }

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
  const ids1 = new Set((await store.listSuggestions(USER_A, parallel1.id)).map((s) => s.id));
  const ids2 = (await store.listSuggestions(USER_A, parallel2.id)).map((s) => s.id);
  check(
    "parallel: each idea's cards belong only to it",
    ids1.size > 0 && ids2.length > 0 && !ids2.some((id) => ids1.has(id)),
    `${ids1.size} vs ${ids2.length}`,
  );

  // --- 8. the balance gate ---------------------------------------------------
  const poorIdea = (await store.createOrReopenIdea(USER_B, IDEA)).idea;
  const refused = await dealer.enqueueDeal(USER_B, poorIdea.id);
  // The enqueue gate quotes one card on an empty idea and the first angle.
  const enqueueHold = await holdFor("", 0);
  check("balance: a zero wallet is refused", refused.ok === false);
  check(
    "balance: refused as insufficient_balance with both figures",
    refused.ok === false &&
      refused.code === "insufficient_balance" &&
      refused.requiredMicro === enqueueHold &&
      refused.availableMicro === 0,
  );
  await drain();
  check("balance: nothing was dealt", (await dealt(USER_B, poorIdea.id)) === 0);
  check("balance: nothing was charged", (await wallet.getBalance(USER_B)).balanceMicro === 0);

  // --- 9. the wallet is the cap when it is smaller than the cap --------------
  // Exactly two holds: the third card's reserve is refused, so the wallet — not
  // the cap — ends the hand.
  const THIN = "someone new entirely";
  const twoHolds = (await holdFor(THIN, 0)) + (await holdFor(THIN, 1));
  await fund(USER_B, twoHolds);
  await settings.writeSettings(USER_B, { creatorMaxSuggestions: 8 });
  const thinIdea = (await store.createOrReopenIdea(USER_B, THIN)).idea;
  await dealer.enqueueDeal(USER_B, thinIdea.id);
  await drain();
  const thinDealt = await dealt(USER_B, thinIdea.id);
  check(
    "balance: deals only what the wallet covers, silently",
    thinDealt === 2,
    `dealt ${thinDealt} on a 2-card balance`,
  );
  const thinAfter = await wallet.getBalance(USER_B);
  check(
    "balance: charged the two cards at cost-plus, no overdraft",
    thinAfter.balanceMicro === twoHolds - 2 * CHARGE && thinAfter.balanceMicro >= 0,
    `balance ${thinAfter.balanceMicro}`,
  );
  check("balance: no stranded hold", thinAfter.heldMicro === 0);
  // The short hand says WHY: the idea page reads this to say "add credit"
  // instead of blaming the cards (the old copy always said "near-twins").
  const thinDetail = await store.getIdeaDetail(USER_B, thinIdea.id);
  check(
    "balance: the short hand's reason rides the idea wire",
    thinDetail?.lastDealFailure === "insufficient_balance",
    String(thinDetail?.lastDealFailure),
  );
  check(
    "balance: …and only the owner's deals feed it (isolation)",
    (await store.getIdeaDetail(USER_A, thinIdea.id)) === null,
  );

  // --- 9b. a provider that reports NO usage never deals a free card ----------
  // Cost-plus over 0/0 tokens is a $0 charge (the flat price this replaced
  // charged regardless) — the dealer falls back to its own token estimate.
  {
    const envBefore = process.env.CHAR_FAKE_INFERENCE;
    process.env.CHAR_FAKE_INFERENCE = `${envBefore};nousage=1`;
    try {
      await fund(USER_B, 1_000_000);
      await settings.writeSettings(USER_B, { creatorMaxSuggestions: 4 });
      const nuIdea = (await store.createOrReopenIdea(USER_B, "a courier nobody can track")).idea;
      const nuBefore = (await wallet.getBalance(USER_B)).balanceMicro;
      await dealer.enqueueDeal(USER_B, nuIdea.id);
      await drain();
      const moved = nuBefore - (await wallet.getBalance(USER_B)).balanceMicro;
      const nuDealt = await dealt(USER_B, nuIdea.id);
      check("no-usage: the hand was dealt", nuDealt === 4, String(nuDealt));
      check(
        "no-usage: …and every card CHARGED on the token estimate, never free",
        moved >= nuDealt * 1_000,
        `moved ${moved} for ${nuDealt} cards`,
      );
      check("no-usage: no stranded hold", (await wallet.getBalance(USER_B)).heldMicro === 0);
      // A missing provider cost MUST page (it is the estimate-priced path) —
      // and those expected alerts are taken out of §18's "none fired" ledger.
      const expected = anomalies.filter((a) => a === "cost-plus-margin-no-provider-cost").length;
      check("no-usage: each estimate-priced card raised the no-provider-cost alert", expected === nuDealt, String(expected));
      for (let i = anomalies.length - 1; i >= 0; i--) {
        if (anomalies[i] === "cost-plus-margin-no-provider-cost") anomalies.splice(i, 1);
      }
    } finally {
      process.env.CHAR_FAKE_INFERENCE = envBefore;
    }
  }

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
  const estQuote = await price.dealCardQuote(null, { idea: "", angle: "-", avoid: "" });
  check(
    "estimate: per-card est. is the dealCardQuote estimate",
    estQuote != null && estimate.priceMicro === estQuote.estimateMicro,
    `${estimate.priceMicro} vs ${estQuote?.estimateMicro}`,
  );
  check("estimate: ceiling is est. × cap", estimate.maxMicro === estimate.priceMicro * 4);
  check(
    "estimate: covers the realistic card's provider cost",
    estimate.priceMicro >= FAKE_COST_MICRO,
    `est ${estimate.priceMicro}`,
  );
  const detail = await store.getIdeaDetail(USER_A, ideaA.id);
  check(
    "estimate: rides on the idea read the UI already makes",
    detail?.estimate.priceMicro === estimate.priceMicro,
  );

  // --- 13. ledger sanity: every debit is a cost-plus creator debit ----------
  const ledger = await wallet.getLedger(USER_A, { limit: 200 });
  const debits = ledger.filter((e) => e.kind === "debit");
  check(
    "ledger: every debit is one card's cost-plus charge",
    debits.length > 0 && debits.every((d) => d.amountMicro === -CHARGE),
    debits.map((d) => d.amountMicro).join(","),
  );
  check(
    "ledger: every debit is ≥ its recorded cost × MARGIN_TARGET (basis provider_cost)",
    debits.every(
      (d) =>
        typeof d.meta?.baseCostMicro === "number" &&
        -d.amountMicro >= d.meta.baseCostMicro * MARGIN_TARGET &&
        d.meta?.chargeBasis === "provider_cost" &&
        typeof d.meta?.model === "string",
    ),
    JSON.stringify(debits[0]?.meta),
  );
  check(
    "ledger: every debit is tagged as a creator suggestion (margin-visible)",
    debits.every(
      (d) =>
        d.meta?.kind === dealer.CREATOR_LEDGER_META_KIND &&
        typeof d.meta?.baseCostMicro === "number",
    ),
  );

  // --- 14. a resumed hand finishes the one it started, never a second one ----
  // The crash simulated here: a runner dies after some cards landed and BEFORE
  // the terminal write, leaving the row `queued` with `dealt` already stamped
  // (per card, as each is charged — that stamp is what makes this state honest).
  // Its lease then lapses and the row is re-leased. The cap belongs to the ROW,
  // so the second pass may only deal the remainder: "charged per suggestion
  // dealt, never above the cap" has to survive a restart, not just a happy run.
  await settings.writeSettings(USER_C, { creatorMaxSuggestions: 8 });
  // Exactly three holds: the wallet, not the cap, ends the first pass.
  const RESUME = "a cartographer of drowned roads";
  await fund(
    USER_C,
    (await holdFor(RESUME, 0)) + (await holdFor(RESUME, 1)) + (await holdFor(RESUME, 2)),
  );
  const resumeIdea = (await store.createOrReopenIdea(USER_C, RESUME)).idea;
  const firstPass = await dealer.enqueueDeal(USER_C, resumeIdea.id);
  const dealId = firstPass.ok ? firstPass.dealId : "";
  await drain();
  const dealtFirst = await dealt(USER_C, resumeIdea.id);
  check("resume: the wallet cut the first pass short", dealtFirst === 3, `dealt ${dealtFirst}`);
  const rowFirst = await dealRow(dealId);
  check(
    "resume: the row counted exactly the cards it charged for",
    rowFirst?.dealt === dealtFirst,
    `row ${rowFirst?.dealt ?? "?"} vs ${dealtFirst}`,
  );

  await fund(USER_C, PRICE * 50);
  // Exactly what a lapsed lease leaves behind: still queued, due now, `dealt` intact.
  await pgPool.query("UPDATE creator_deal SET status = 'queued', next_attempt_at = $2 WHERE id = $1", [
    dealId,
    Date.now(),
  ]);
  const beforeResume = await wallet.getBalance(USER_C);
  await drain();
  const dealtTotal = await dealt(USER_C, resumeIdea.id);
  check("resume: the total never exceeds the cap", dealtTotal <= 8, `dealt ${dealtTotal}`);
  check("resume: the second pass dealt exactly the remainder", dealtTotal === 8, `dealt ${dealtTotal}`);
  const afterResume = await wallet.getBalance(USER_C);
  check(
    "resume: charged only for the cards the second pass dealt",
    beforeResume.balanceMicro - afterResume.balanceMicro === (dealtTotal - dealtFirst) * CHARGE,
    `moved ${beforeResume.balanceMicro - afterResume.balanceMicro}`,
  );
  check("resume: no hold left behind", afterResume.heldMicro === 0);
  // The regression guard proper. A pass that re-ran the WHOLE cap would still
  // land 8 cards — dedupe would silently eat the three it repeated — so the
  // count alone can't tell the two apart. Zero drops is what says the second
  // pass only ever reached for the cards that were missing.
  check(
    "resume: it never re-dealt a card the first pass had already dealt",
    (await dropped(USER_C, resumeIdea.id)) === 0,
    `${await dropped(USER_C, resumeIdea.id)} dropped`,
  );
  const rowDone = await dealRow(dealId);
  check(
    "resume: the finished row's count matches the cards on screen",
    rowDone?.dealt === dealtTotal && rowDone?.status === "done",
    `row ${rowDone?.dealt ?? "?"}/${rowDone?.status ?? "?"}`,
  );

  // --- 15. the per-user brake ------------------------------------------------
  // Not an annotation contract — the abuse guard the wallet cannot be, because a
  // card dedupe drops is PLATFORM-paid and never debited. USER_D has no balance,
  // so this exhausts the budget without spending a cent, which also proves the
  // ordering: the brake runs BEFORE the money gate.
  const brakeIdea = (await store.createOrReopenIdea(USER_D, "an idea farm")).idea;
  const codes: string[] = [];
  for (let i = 0; i < 25; i++) {
    const attempt = await dealer.enqueueDeal(USER_D, brakeIdea.id);
    codes.push(attempt.ok ? "ok" : attempt.code);
  }
  check(
    "brake: a normal session is never refused",
    codes.slice(0, 24).every((c) => c !== "rate_limited"),
    codes.join(","),
  );
  check("brake: past the day's budget it refuses", codes[24] === "rate_limited", codes[24]);
  const brakeRefusal = await dealer.enqueueDeal(USER_D, brakeIdea.id);
  check(
    "brake: the refusal says when to come back",
    brakeRefusal.ok === false && (brakeRefusal.retryAfterSec ?? 0) > 0,
  );
  check("brake: nothing was dealt", (await dealt(USER_D, brakeIdea.id)) === 0);
  check("brake: nothing was charged", (await wallet.getBalance(USER_D)).balanceMicro === 0);

  // --- 17. per-press count: narrows the hand, never widens, never sticky -----
  // "＋ more, but just 2" on the Suggestions screen rides the deal request as
  // `count`; the settings cap stays the ceiling AND stays unwritten.
  {
    const USER_F = "creator-suggest-f";
    await wipeUsers(pgPool, [USER_F]);
    await fund(USER_F, PRICE * 20);
    await settings.writeSettings(USER_F, { creatorMaxSuggestions: 4 });

    const countIdea = (await store.createOrReopenIdea(USER_F, "a smaller top-up hand")).idea;
    const beforeCount = await wallet.getBalance(USER_F);
    const two = await dealer.enqueueDeal(USER_F, countIdea.id, 2);
    check("count: accepted at the requested size", two.ok === true && two.cap === 2, JSON.stringify(two));
    await drain();
    const twoDealt = await dealt(USER_F, countIdea.id);
    check("count: deals exactly the requested hand", twoDealt === 2, `dealt ${twoDealt}`);
    const afterCount = await wallet.getBalance(USER_F);
    check(
      "count: charged exactly dealt × cost-plus charge",
      beforeCount.balanceMicro - afterCount.balanceMicro === twoDealt * CHARGE,
      `moved ${beforeCount.balanceMicro - afterCount.balanceMicro}, expected ${twoDealt * CHARGE}`,
    );

    const wideIdea = (await store.createOrReopenIdea(USER_F, "a widening attempt")).idea;
    const wide = await dealer.enqueueDeal(USER_F, wideIdea.id, 8);
    check(
      "count: can never widen past the settings cap",
      wide.ok === true && wide.cap === 4,
      JSON.stringify(wide),
    );
    await drain();

    // The route's zod rejects 0 at the boundary; the dealer floors defensively.
    const zeroIdea = (await store.createOrReopenIdea(USER_F, "a zero request")).idea;
    const zero = await dealer.enqueueDeal(USER_F, zeroIdea.id, 0);
    check("count: a zero request floors to one card", zero.ok === true && zero.cap === 1, JSON.stringify(zero));
    await drain();

    check(
      "count: the sticky settings cap is untouched",
      (await settings.readSettings(USER_F)).creatorMaxSuggestions === 4,
    );
    await wipeUsers(pgPool, [USER_F]);
  }

  // --- 19. "Create directly": deal AND build every card, no picking ---------
  // The money contract: the enqueue gate is all-or-nothing over the WHOLE press
  // (every card's hold + every card's build hold); the deal is charged exactly
  // as a plain deal; the builds go through the Build bar's own enqueue (frozen
  // CREATOR_BUILD_HOLD_MICRO, nothing debited until the runner settles); and a
  // build refused after the hand lands charges nothing and loses no card.
  {
    const { CREATOR_BUILD_HOLD_MICRO } = schema;
    await settings.writeSettings(USER_G, { creatorMaxSuggestions: 4 });
    const enqueueHold = await holdFor("", 0);
    const REQUIRED = dealer.autoBuildRequiredMicro(2, enqueueHold);
    check(
      "auto: the requirement is every card's hold + every build hold",
      REQUIRED === 2 * enqueueHold + 2 * CREATOR_BUILD_HOLD_MICRO,
      `${REQUIRED}`,
    );
    const castOf = async (ideaId: string) =>
      (
        await pgPool.query<{ id: string; price_micro: number | null; suggestion_id: string | null }>(
          "SELECT id, price_micro, suggestion_id FROM creator_cast_member WHERE user_id = $1 AND idea_id = $2",
          [USER_G, ideaId],
        )
      ).rows;
    const dealsOf = async (ideaId: string) =>
      (
        await pgPool.query<{ auto_build: boolean }>(
          "SELECT auto_build FROM creator_deal WHERE idea_id = $1",
          [ideaId],
        )
      ).rows;
    /** Run the one due deal WITHOUT the detached build kicks (runDueCreatorDeals
     *  fires them) — then park what it queued, so the dev server's build loop
     *  on this same DB can't run a real build for a test user. */
    const runAutoDeal = async (): Promise<number> => {
      const leased = await dealer.leaseDueDeal();
      if (!leased) return -1;
      const queued = await dealer.runDeal(leased);
      await pgPool.query("UPDATE creator_cast_member SET next_attempt_at = NULL WHERE user_id = $1", [USER_G]);
      return queued;
    };
    const picked = async (ideaId: string) =>
      (await store.listSuggestions(USER_G, ideaId, { statuses: ["picked"] })).length;

    // 19a. one µUSD short of the whole press is refused, and nothing happens.
    const autoIdea = (await store.createOrReopenIdea(USER_G, "a ferryman who owes the river")).idea;
    await fund(USER_G, REQUIRED - 1);
    const short = await dealer.enqueueDeal(USER_G, autoIdea.id, 2, { autoBuild: true });
    check(
      "auto gate: one µUSD short of suggestions + builds is a 402 quoting the whole press",
      short.ok === false &&
        short.code === "insufficient_balance" &&
        short.requiredMicro === REQUIRED &&
        short.availableMicro === REQUIRED - 1,
      JSON.stringify(short),
    );
    check("auto gate: no deal row was written", (await dealsOf(autoIdea.id)).length === 0);
    check(
      "auto gate: nothing was charged or held",
      (await wallet.getBalance(USER_G)).availableMicro === REQUIRED - 1,
    );
    // The same wallet still covers a plain hand — the gate is the mode's, not a
    // new floor on dealing.
    check("auto gate: …while a plain deal's one-card gate is unchanged", REQUIRED - 1 >= enqueueHold);

    // 19b. exactly enough: the hand deals, every card is picked and queued.
    await fund(USER_G, 1);
    const before = await wallet.getBalance(USER_G);
    const ok = await dealer.enqueueDeal(USER_G, autoIdea.id, 2, { autoBuild: true });
    check("auto: exactly the requirement is accepted", ok.ok === true && ok.cap === 2, JSON.stringify(ok));
    check("auto: the mode is frozen on the row", (await dealsOf(autoIdea.id))[0]?.auto_build === true);
    const live = await store.getIdeaDetail(USER_G, autoIdea.id);
    check(
      "auto: the wire says a Create-directly hand is landing",
      live?.autoDealing === true && live.idea.dealing,
    );
    const queued = await runAutoDeal();
    check("auto: both dealt cards were queued as builds", queued === 2, `queued ${queued}`);
    check("auto: no card is left to pick", (await dealt(USER_G, autoIdea.id)) === 0);
    check("auto: every card is `picked`", (await picked(autoIdea.id)) === 2);
    const members = await castOf(autoIdea.id);
    check(
      "auto: one cast member per card, each frozen at the build hold",
      members.length === 2 &&
        members.every((m) => m.price_micro === CREATOR_BUILD_HOLD_MICRO && m.suggestion_id !== null),
      JSON.stringify(members),
    );
    const after = await wallet.getBalance(USER_G);
    check(
      "auto money: the deal charged exactly dealt × cost-plus — the builds nothing yet",
      before.balanceMicro - after.balanceMicro === 2 * CHARGE,
      `moved ${before.balanceMicro - after.balanceMicro}, expected ${2 * CHARGE}`,
    );
    check("auto money: no hold left behind by the deal", after.heldMicro === 0, `held ${after.heldMicro}`);
    check(
      "auto money: what remains covers both build holds (the gate's promise)",
      after.availableMicro >= 2 * CREATOR_BUILD_HOLD_MICRO,
      `${after.availableMicro}`,
    );
    const landed = await store.getIdeaDetail(USER_G, autoIdea.id);
    check(
      "auto: the hand is over and its cards are cast, not deck",
      landed?.autoDealing === false && landed.idea.dealing === false && landed.cast.length === 2,
    );

    // 19c. the wallet is spent elsewhere between the gate and the landing: the
    // builds are refused all-or-nothing, the cards stay pickable, and only the
    // suggestions are charged.
    const RACE = "a lamplighter on the last street";
    const raceIdea = (await store.createOrReopenIdea(USER_G, RACE)).idea;
    const topUp = REQUIRED - (await wallet.getBalance(USER_G)).availableMicro;
    if (topUp > 0) await fund(USER_G, topUp);
    const raced = await dealer.enqueueDeal(USER_G, raceIdea.id, 2, { autoBuild: true });
    check("auto race: accepted at enqueue", raced.ok === true);
    // Another surface holds everything but room for the two cards — generous
    // (2 × PRICE = four holds), because the run-time hold is sized with the
    // user's library in the avoid list, which the hand above just grew. Still
    // far below one build hold, so the builds MUST be refused.
    const cardHolds = 2 * PRICE;
    check(
      "auto race: after the two charges, the room left can't fit both builds",
      cardHolds - 2 * CHARGE < 2 * CREATOR_BUILD_HOLD_MICRO,
      `${cardHolds}`,
    );
    const spentElsewhere = await wallet.reserveForTurn({
      userId: USER_G,
      maxCostMicro: (await wallet.getBalance(USER_G)).availableMicro - cardHolds,
      priceKnown: true,
      model: "test:elsewhere",
    });
    check("auto race: the other surface's hold landed", spentElsewhere.ok === true);
    const beforeRace = await wallet.getBalance(USER_G);
    const raceQueued = await runAutoDeal();
    check("auto race: no build was queued", raceQueued === 0, `queued ${raceQueued}`);
    check("auto race: no cast member was minted", (await castOf(raceIdea.id)).length === 0);
    check("auto race: both cards stay pickable on the idea page", (await dealt(USER_G, raceIdea.id)) === 2);
    const afterRace = await wallet.getBalance(USER_G);
    check(
      "auto race: only the suggestions were charged",
      beforeRace.balanceMicro - afterRace.balanceMicro === 2 * CHARGE,
      `moved ${beforeRace.balanceMicro - afterRace.balanceMicro}`,
    );
    if (spentElsewhere.ok) await wallet.releaseReserve(USER_G, spentElsewhere.reserveId);
    check("auto race: no stranded hold", (await wallet.getBalance(USER_G)).heldMicro === 0);

    // 19d. a plain hand from the same user is untouched by the mode.
    const plainIdea = (await store.createOrReopenIdea(USER_G, "a cartographer of dreams")).idea;
    await fund(USER_G, PRICE * 4);
    await dealer.enqueueDeal(USER_G, plainIdea.id, 2);
    check("plain: the row is not auto", (await dealsOf(plainIdea.id))[0]?.auto_build === false);
    const plainQueued = await runAutoDeal();
    check("plain: nothing is built", plainQueued === 0 && (await castOf(plainIdea.id)).length === 0);
    check("plain: the cards wait to be picked", (await dealt(USER_G, plainIdea.id)) === 2);

    // 19e. isolation: another user can't auto-deal this idea.
    await fund(USER_B, REQUIRED * 2);
    const foreign = await dealer.enqueueDeal(USER_B, autoIdea.id, 2, { autoBuild: true });
    check("auto isolation: a foreign idea is not_found", foreign.ok === false && foreign.code === "not_found");
    check("auto isolation: no row under the owner's idea from the stranger", (await dealsOf(autoIdea.id)).length === 1);
  }

  // --- 18. no money anomaly on a realistic-cost deal ------------------------
  // The B13 regression proper: GlitchTip 173 was `negative-margin` on exactly
  // this card's usage. Cost-plus must also never fall back to the estimate or
  // bind the ceiling on it.
  check(
    "anomaly: no negative-margin / cost-plus alert fired across every deal",
    !anomalies.some((a) => a === "negative-margin" || a.startsWith("cost-plus-margin")),
    anomalies.join(", "),
  );
  console.error = origError;

  await wipeUsers(pgPool, [USER_A, USER_B, USER_C, USER_D, USER_G]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
