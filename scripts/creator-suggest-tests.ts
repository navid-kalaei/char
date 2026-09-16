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
  await wipeUsers(pgPool, [USER_A, USER_B, USER_C, USER_D]);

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
      beforeSelf.balanceMicro - (await wallet.getBalance(USER_A)).balanceMicro === PRICE,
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
      beforeAll.balanceMicro - (await wallet.getBalance(USER_A)).balanceMicro === allDealt * PRICE,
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
  const ledger = await wallet.getLedger(USER_A, { limit: 200 });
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

  // --- 14. a resumed hand finishes the one it started, never a second one ----
  // The crash simulated here: a runner dies after some cards landed and BEFORE
  // the terminal write, leaving the row `queued` with `dealt` already stamped
  // (per card, as each is charged — that stamp is what makes this state honest).
  // Its lease then lapses and the row is re-leased. The cap belongs to the ROW,
  // so the second pass may only deal the remainder: "charged per suggestion
  // dealt, never above the cap" has to survive a restart, not just a happy run.
  await settings.writeSettings(USER_C, { creatorMaxSuggestions: 8 });
  await fund(USER_C, PRICE * 3); // the wallet, not the cap, ends the first pass
  const resumeIdea = (await store.createOrReopenIdea(USER_C, "a cartographer of drowned roads"))
    .idea;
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
    beforeResume.balanceMicro - afterResume.balanceMicro === (dealtTotal - dealtFirst) * PRICE,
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

  // --- 16. task-binding freeze: the quoted per-model price holds -------------
  // The task→model→route money contract: binding the nominee task to a pricier
  // model quotes that model's flat price, FREEZES model+price on the deal row at
  // enqueue, and settles every card from the ROW — so a map/catalog edit (or a
  // rebind) mid-queue can never move an already-quoted hand's bill. Needs the
  // REAL catalog to carry char-prime (the resolver reads it; the example
  // template ships it) — skipped honestly when this environment's doesn't.
  {
    const catalogMod = await import("../src/lib/billing/char-catalog.ts");
    // Unreadable catalog (no at-rest key in this shell) = same skip as absent:
    // the binding resolver would equally fall back to the pin there.
    const boundModel = await catalogMod.resolveCatalogModel("char-prime").catch(() => null);
    const primeEntry = schema.SUGGESTION_PRICES_MICRO["char-prime"];
    if (!boundModel || !primeEntry) {
      console.log(
        "  \x1b[33m⊘ SKIP\x1b[0m binding-freeze: this environment's catalog has no readable char-prime",
      );
    } else {
      const USER_E = "creator-suggest-e";
      await wipeUsers(pgPool, [USER_E]);
      await fund(USER_E, primeEntry.priceMicro * 10);
      await settings.writeSettings(USER_E, {
        creatorMaxSuggestions: 4,
        taskBindings: { creator_suggestion: { source: "char", model: "char-prime" } },
      });
      const boundIdea = (await store.createOrReopenIdea(USER_E, "a bound-model idea")).idea;
      const beforeBound = await wallet.getBalance(USER_E);
      const boundKick = await dealer.enqueueDeal(USER_E, boundIdea.id);
      check("binding: deal accepted", boundKick.ok === true, JSON.stringify(boundKick));
      const frozen = await pgPool.query<{ model_id: string | null; price_micro: number | null }>(
        "SELECT model_id, price_micro FROM creator_deal WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1",
        [USER_E],
      );
      check(
        "binding: model + per-model price FROZEN on the row at enqueue",
        frozen.rows[0]?.model_id === "char-prime" &&
          frozen.rows[0]?.price_micro === primeEntry.priceMicro,
        JSON.stringify(frozen.rows[0]),
      );
      // Rebind mid-queue — must not touch the frozen hand.
      await settings.writeSettings(USER_E, { taskBindings: {} });
      await drain();
      const boundDealt = await dealt(USER_E, boundIdea.id);
      const afterBound = await wallet.getBalance(USER_E);
      check(
        "binding: every card settles at the FROZEN per-model price, rebind ignored",
        boundDealt > 0 &&
          beforeBound.balanceMicro - afterBound.balanceMicro === boundDealt * primeEntry.priceMicro,
        `dealt ${boundDealt}, moved ${beforeBound.balanceMicro - afterBound.balanceMicro}, per-card ${primeEntry.priceMicro}`,
      );
      check("binding: no hold left behind", afterBound.heldMicro === 0);
      await wipeUsers(pgPool, [USER_E]);
    }
  }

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
      "count: charged exactly dealt × price",
      beforeCount.balanceMicro - afterCount.balanceMicro === twoDealt * PRICE,
      `moved ${beforeCount.balanceMicro - afterCount.balanceMicro}, expected ${twoDealt * PRICE}`,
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

  await wipeUsers(pgPool, [USER_A, USER_B, USER_C, USER_D]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
