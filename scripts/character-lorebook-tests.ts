// Integration tests for CHARACTER-SIDE lorebook binding — the inverse of the
// lorebook-side character checkbox list (roadmap memory doc §7.0: "bind from the
// character"). Covers the new lib seam the route is a thin wrapper over:
//   • lorebookRefsForCharacter / setLorebookLinksForCharacter (link, unlink, replace)
//   • characterLoreView (attached / available / globalCount derivation)
//   • create-and-attach (createLorebook pre-linked)
//   • per-user ISOLATION — user B cannot attach user A's book, cannot see A's
//     character (the gate the route's ownership check relies on), and B's links
//     are never disturbed by A's writes.
// Postgres-backed; needs DATABASE_URL.
//
//   npm run test:character-lorebook

import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";
import { emptyCharacterCard } from "../src/lib/characters/character-card.ts";
ensureDatabaseUrl();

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

const LIB = "charlore-library";
const USER_A = "charlore-a";
const USER_B = "charlore-b";
const USERS = [LIB, USER_A, USER_B];

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { createCharacterCard, getCharacterById } = await import("../src/lib/characters/characters.ts");
  const {
    createLorebook,
    updateLorebook,
    addEntry,
    lorebookRefsForCharacter,
    resolveLorebookRef,
    setLorebookLinksForCharacter,
    characterLoreView,
    authoredLoreView,
    getLorebook,
    importCharacterBook,
    LorebookError,
  } = await import("../src/lib/lorebooks/lorebooks.ts");
  const { getOrCreateActiveChat, readChatById } = await import("../src/lib/chat/chats.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, USERS);

  // ── Fixtures: a character + a book for each of two users ──────────────────
  function card(name: string) {
    const c = emptyCharacterCard();
    c.name = name;
    c.firstMessage = "hi";
    return c;
  }
  const avatar = () => new File([Buffer.from("AV")], "a.png", { type: "image/png" });
  // BOTH id spaces, on purpose (§10 A2). The lorebook API speaks `characterRefs`
  // — the humane short ids — while the junction table and every store call stay
  // on the lineage uuid. Holding them separately is what makes a currency slip
  // in either direction fail here instead of silently linking nothing.
  const a = await createCharacterCard(USER_A, card("Aria"), avatar());
  const b = await createCharacterCard(USER_B, card("Bram"), avatar());
  const charA = a.lineageId;
  const refA = a.ref;
  const charB = b.lineageId;
  const bookA = await createLorebook(USER_A, { name: "Aria's World" });
  const bookA2 = await createLorebook(USER_A, { name: "Spare Book" });
  const bookB = await createLorebook(USER_B, { name: "Bram's World" });

  // ── 1. Initially unlinked ─────────────────────────────────────────────────
  check("new character has no attached books", (await lorebookRefsForCharacter(USER_A, charA)).length === 0);

  // ── 2. Attach + view ──────────────────────────────────────────────────────
  await setLorebookLinksForCharacter(USER_A, charA, [bookA.id]);
  const idsAfter = await lorebookRefsForCharacter(USER_A, charA);
  check("attach links the book", idsAfter.length === 1 && idsAfter[0] === bookA.id);

  const view1 = await characterLoreView(USER_A, charA);
  check("view.attached shows the linked book", view1.attached.length === 1 && view1.attached[0]?.ref === bookA.id);
  check("view.available excludes the attached book", !view1.available.some((b) => b.ref === bookA.id));
  check("view.available includes the other owned book", view1.available.some((b) => b.ref === bookA2.id));
  check("view.globalCount is 0 (no globals)", view1.globalCount === 0);
  // The reverse slip (VT-096): the editor and /lore passed the humane REF, the
  // junction matched nothing, and an attached book read as "No books attached
  // yet". It must throw, never read as empty.
  let refRejected = false;
  try {
    await characterLoreView(USER_A, refA);
  } catch {
    refRejected = true;
  }
  check("a character REF is refused where the lineage UUID is expected", refRejected);

  // ── 3. Replace set (idempotent PUT semantics) ─────────────────────────────
  await setLorebookLinksForCharacter(USER_A, charA, [bookA.id, bookA2.id]);
  check("replacing the set attaches both", (await lorebookRefsForCharacter(USER_A, charA)).length === 2);
  await setLorebookLinksForCharacter(USER_A, charA, []);
  check("empty set detaches all", (await lorebookRefsForCharacter(USER_A, charA)).length === 0);

  // ── 4. Create-and-attach ──────────────────────────────────────────────────
  const made = await createLorebook(USER_A, {
    name: "Fresh Lore",
    description: "",
    globallyEnabled: false,
    characterRefs: [refA],
  });
  check("create-and-attach links the new book", (await lorebookRefsForCharacter(USER_A, charA))[0] === made.id);
  // The uuid is NOT a ref: passing it where a ref belongs must be refused as a
  // foreign character, never quietly accepted.
  let uuidRejected = false;
  try {
    await createLorebook(USER_A, { name: "uuid-as-ref", characterRefs: [charA] });
  } catch (err) {
    uuidRejected = err instanceof LorebookError && err.status === 404;
  }
  check("a lineage UUID is refused where a character REF is expected", uuidRejected);

  // ── 5. Global books surface as globalCount, not available/attached ─────────
  const globalBook = await createLorebook(USER_A, { name: "House Rules", globallyEnabled: true });
  const view2 = await characterLoreView(USER_A, charA);
  check("global book counts in globalCount", view2.globalCount === 1);
  check("global book is not in available", !view2.available.some((b) => b.ref === globalBook.id));
  check("global book is not in attached", !view2.attached.some((b) => b.ref === globalBook.id));

  // ── 6. ISOLATION ──────────────────────────────────────────────────────────
  // B cannot attach A's book to B's character (foreign book → LorebookError 404).
  let rejected = false;
  try {
    await setLorebookLinksForCharacter(USER_B, charB, [bookA.id]);
  } catch (err) {
    rejected = err instanceof LorebookError && err.status === 404;
  }
  check("B cannot attach A's book (404)", rejected);
  check("B's character stays unlinked after the rejected attach", (await lorebookRefsForCharacter(USER_B, charB)).length === 0);

  // B cannot read A's character (the gate the route's ownership check uses).
  check("B cannot resolve A's character (getCharacterById null)", (await getCharacterById(USER_B, charA)) === null);
  // ...and A cannot read B's book.
  check("A cannot read B's book (getLorebook null)", (await getLorebook(USER_A, bookB.id)) === null);

  // A's writes never disturb B's links: link B's own book to B's char, then have
  // A churn its own links, and confirm B is untouched.
  await setLorebookLinksForCharacter(USER_B, charB, [bookB.id]);
  await setLorebookLinksForCharacter(USER_A, charA, [bookA.id]);
  await setLorebookLinksForCharacter(USER_A, charA, []);
  check("B's link survives A's churn", (await lorebookRefsForCharacter(USER_B, charB))[0] === bookB.id);

  // L1 (fixed): createLorebook/updateLorebook used to take `characterIds`
  // straight from the request, so B could land a junction row pointing at A's
  // character. Both now verify ownership of every id first — a foreign lineage
  // is a 404, and the book is not created.
  let createRejected = false;
  try {
    await createLorebook(USER_B, { name: "B's book, A's character", characterRefs: [refA] });
  } catch (err) {
    createRejected = err instanceof LorebookError && err.status === 404;
  }
  check("createLorebook rejects a character id the caller doesn't own", createRejected);
  const bookB2 = await createLorebook(USER_B, { name: "B's second book" });
  let updateRejected = false;
  try {
    await updateLorebook(USER_B, bookB2.id, { characterRefs: [refA] });
  } catch (err) {
    updateRejected = err instanceof LorebookError && err.status === 404;
  }
  check("updateLorebook rejects a character id the caller doesn't own", updateRejected);
  check(
    "no junction row from ANY of B's books points at A's character",
    (await pgPool.query(
      `SELECT 1 FROM lorebook_character lc JOIN lorebook l ON l.id = lc.lorebook_id
        WHERE lc.character_id = $1 AND l.user_id = $2`,
      [charA, USER_B]
    )).rowCount === 0
  );
  // Positive control: the check must reject only FOREIGN ids, not linking at all.
  const preLinked = await createLorebook(USER_A, { name: "A's pre-linked book", characterRefs: [refA] });
  check("A can still pre-link A's OWN character", preLinked.characterRefs[0] === refA);
  await setLorebookLinksForCharacter(USER_A, charA, []); // back to the state below

  // The delete inside setLorebookLinksForCharacter is scoped to books THIS user
  // owns. Nothing covered that until now: removing the scope left all 37 checks
  // green, because no test ever produced a junction row pointing at ANOTHER
  // user's book. That state is no longer reachable through the API (above), so
  // plant it DIRECTLY — the scope is defence in depth, and it must not rot just
  // because the write that used to reach it is closed.
  const crossBook = await createLorebook(USER_B, { name: "B's book, A's character" });
  // The junction keys on the uuid PK (§10 A2 leaves internal FKs there), while
  // `crossBook.id` is the short ref — resolve before writing raw SQL.
  const crossBookRow = await resolveLorebookRef(USER_B, crossBook.id);
  if (!crossBookRow) throw new Error("fixture: B's book did not resolve");
  await pgPool.query("INSERT INTO lorebook_character (lorebook_id, character_id) VALUES ($1, $2)", [
    crossBookRow.id,
    charA,
  ]);
  const crossLinked = async () =>
    (await pgPool.query("SELECT 1 FROM lorebook_character WHERE lorebook_id = $1 AND character_id = $2", [
      crossBookRow.id,
      charA,
    ])).rowCount === 1;
  check("cross-user junction row exists to begin with (fixture sanity)", await crossLinked());
  check("A never sees B's book on A's character", (await lorebookRefsForCharacter(USER_A, charA)).length === 0);
  await setLorebookLinksForCharacter(USER_A, charA, [bookA.id]);
  await setLorebookLinksForCharacter(USER_A, charA, []);
  check("A's lore edit does NOT delete B's junction row", await crossLinked());

  // ── 7. importCharacterBook — ingest an embedded card book ─────────────────
  // Fresh user/character so the ingest is isolated from A's churn above.
  const charC = (await createCharacterCard(USER_A, card("Cira"), avatar())).lineageId;
  const embedded = {
    name: "Cira's World",
    scan_depth: 6,
    entries: [
      // ST shapes: case_sensitive→inverse, comment→title, constant honoured.
      { comment: "The harbor", keys: ["harbor", "docks"], content: "A foggy trade port.", case_sensitive: false, constant: false },
      { name: "Codeword", keys: [], content: "The codeword is Phoenix.", constant: true, enabled: true },
      { keys: ["ignored"], content: "Disabled entry.", enabled: false },
    ],
  };
  const made2 = await importCharacterBook(USER_A, charC, embedded, "Cira");
  check("importCharacterBook returns the new book", !!made2 && made2.name === "Cira's World");
  check("imported book is attached to the character", (await lorebookRefsForCharacter(USER_A, charC))[0] === made2!.id);
  check("all 3 entries ingested", made2!.entries.length === 3);
  const harbor = made2!.entries.find((e) => e.title === "The harbor");
  check("comment → title mapped", !!harbor && harbor.content === "A foggy trade port.");
  check("case_sensitive:false → caseInsensitive:true", !!harbor && harbor.caseInsensitive === true);
  check("constant entry preserved", made2!.entries.some((e) => e.constant === true));
  check("disabled entry preserved as disabled", made2!.entries.some((e) => e.enabled === false));
  check("book scan_depth applied to entries", made2!.entries.every((e) => e.scanDepth === 6));
  check("empty/absent book → null (nothing to ingest)", (await importCharacterBook(USER_A, charC, { entries: [] }, "Cira")) === null);

  // ── 8. authoredLoreView — the read-only Memory-drawer/route view (§7.0) ────
  // What the in-chat "Authored lore" surface renders: the books that inject for
  // a character, read-only, plus the "Lore (N)" count. Same query the inference
  // path runs (lorebooksForCharacter), so it can't drift from what injects.
  const d = await createCharacterCard(USER_A, card("Dyne"), avatar());
  const charD = d.lineageId;
  const charDObj = await getCharacterById(USER_A, charD);
  const bookD = await createLorebook(USER_A, { name: "Dyne's Lore", characterRefs: [d.ref] });
  await addEntry(USER_A, bookD.id, { title: "The Spire", keys: ["spire"], content: "A black tower.", enabled: true });
  await addEntry(USER_A, bookD.id, { title: "Always", content: "Constant fact.", constant: true, enabled: true });
  await addEntry(USER_A, bookD.id, { title: "Off entry", keys: ["x"], content: "disabled", enabled: false });

  const loreD = await authoredLoreView(USER_A, charD);
  const bD = loreD.books.find((b) => b.id === bookD.id);
  check("authoredLoreView returns the attached book", !!bD);
  check("view includes all entries (incl. disabled)", !!bD && bD.entries.length === 3);
  check("entryCount counts only ENABLED entries", loreD.entryCount === 2);
  check("constant entry is flagged", !!bD && bD.entries.some((e) => e.constant && e.enabled));
  check("disabled entry preserved + flagged off", !!bD && bD.entries.some((e) => !e.enabled));
  check("entry exposes title/keys/content for the read view", !!bD && bD.entries.some((e) => e.title === "The Spire" && e.keys.includes("spire") && e.content === "A black tower."));

  // Globals inject for every character, so the view surfaces them too.
  const globalD = await createLorebook(USER_A, { name: "Global Lore", globallyEnabled: true });
  await addEntry(USER_A, globalD.id, { title: "World", content: "It rains.", enabled: true });
  const loreD2 = await authoredLoreView(USER_A, charD);
  check("view includes globally-enabled books", loreD2.books.some((b) => b.id === globalD.id && b.globallyEnabled));
  check("entryCount includes global enabled entries", loreD2.entryCount === 3);

  // ISOLATION — the gates the GET /lore route relies on. The view is user-scoped,
  // and the chat→character resolution (readChatById) 404s a foreign chat.
  const loreForB = await authoredLoreView(USER_B, charD);
  check("authoredLoreView is user-scoped (B sees none of A's books)", !loreForB.books.some((b) => b.id === bookD.id || b.id === globalD.id));
  const chatD = await getOrCreateActiveChat(USER_A, charD, charDObj!.cardId);
  check("A can read own chat (route resolves → lore)", (await readChatById(USER_A, chatD.id)) !== null);
  check("B cannot resolve A's chat (route → 404, no lore leak)", (await readChatById(USER_B, chatD.id)) === null);

  console.log(`\n${pass} passed, ${fail} failed`);
  // Teardown, not just setup: wiping only on the way IN leaves this suite's
  // characters, lorebooks and chats in the database until the NEXT run, which
  // is what `npm run test:db-residue` has been reporting (it fails on rows
  // referencing users that are neither alive nor product-tombstoned).
  // docs/operations/test-db-hygiene.md.
  await wipeUsers(pgPool, USERS).catch(() => {});
  await pgPool.end().catch(() => {});
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
