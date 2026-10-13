// The server-paged personal lists (mobile M-24): /characters, /lorebooks,
// My images, /ideas and the studio's own-character picker (`?shape=studio`,
// the /characters query with a second row shape) sort, filter and page on the
// server now. Postgres-backed (needs
// DATABASE_URL). Covers each list's order, its pages, its filters, and that a
// second user's rows never appear in the first user's pages or counts (rule 6).
//
//   npm run test:list-paging

import { randomUUID } from "node:crypto";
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

const USER = "list-paging-test";
const OTHER = "list-paging-test-b";
const STUDIO = "list-paging-test-s";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { createCharacterCard } = await import("../src/lib/characters/characters.ts");
  const { archiveCharacter } = await import("../src/lib/characters/character-archive.ts");
  const { loadLibraryPage } = await import("../src/lib/characters/library-page.ts");
  const { startNewChat, appendMessage } = await import("../src/lib/chat/chats.ts");
  const { createLorebook } = await import("../src/lib/lorebooks/lorebooks.ts");
  const { listLorebookRows } = await import("../src/lib/lorebooks/lorebook-list.ts");
  const { insertGeneratedImage } = await import("../src/lib/images/store.ts");
  const { listImagePage, listImageSubjects, imageLibrarySummary } = await import("../src/lib/images/library.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER, OTHER, STUDIO]);

  try {
    // ── /characters ──────────────────────────────────────────────────────────
    async function make(userId: string, name: string) {
      const input = emptyCharacterCard();
      input.name = name;
      input.description = `${name} is a test character.`;
      const made = await createCharacterCard(userId, input, null);
      await sleep(5); // distinct added_at, so "newest" has one right answer
      return made;
    }
    const bravo = await make(USER, "Bravo");
    const alpha = await make(USER, "alpha");
    const charlie = await make(USER, "Charlie");
    const archived = await make(USER, "Delta");
    await make(OTHER, "Aardvark");
    {
      const { writeCharacterTags } = await import("../src/lib/characters/characters.ts");
      await writeCharacterTags(USER, charlie.lineageId, "Charlie", ["lighthouse"]);
    }
    await archiveCharacter(USER, archived.lineageId);
    // alpha gets a real chat (a user turn); charlie only an unanswered opener.
    const alphaChat = await startNewChat(USER, alpha.lineageId, alpha.cardId);
    await appendMessage(USER, alphaChat.id, { role: "user", content: "hello" });
    await startNewChat(USER, charlie.lineageId, charlie.cardId);

    const viewer = { userId: USER, isAdmin: false, userName: "you", publisher: { name: "T", handle: null } };
    const names = (p: { items: { name: string }[] }) => p.items.map((c) => c.name).join(",");

    const newest = await loadLibraryPage(viewer, "newest", { offset: 0, limit: 10 });
    check("characters: newest first, archived and other user's excluded", names(newest) === "Charlie,alpha,Bravo", names(newest));
    check("characters: total counts only the listed ones", newest.total === 3, String(newest.total));
    check("characters: archivedCount", newest.archivedCount === 1, String(newest.archivedCount));
    const az = await loadLibraryPage(viewer, "az", { offset: 0, limit: 10 });
    check("characters: A–Z ignores case", names(az) === "alpha,Bravo,Charlie", names(az));
    const chatted = await loadLibraryPage(viewer, "chatted", { offset: 0, limit: 10 });
    check("characters: last chatted leads with the REAL chat; the rest A–Z", names(chatted) === "alpha,Bravo,Charlie", names(chatted));
    const p1 = await loadLibraryPage(viewer, "newest", { offset: 0, limit: 2 });
    const p2 = await loadLibraryPage(viewer, "newest", { offset: 2, limit: 2 });
    check("characters: pages split in order, no overlap", names(p1) === "Charlie,alpha" && names(p2) === "Bravo");
    const alphaCard = chatted.items.find((c) => c.name === "alpha");
    const charlieCard = chatted.items.find((c) => c.name === "Charlie");
    check("characters: real chat counted", alphaCard?.chatCount === 1, String(alphaCard?.chatCount));
    check("characters: an opener-only chat is not counted", charlieCard?.chatCount === 0);
    check("characters: card resumes its real chat", alphaCard?.href.endsWith(`/${alphaChat.shortId}`) === true, alphaCard?.href);
    check("characters: non-admin gets no admin controls", chatted.items.every((c) => !c.actions.publish && !c.actions.editTags));
    // Search (M-26): every word must match somewhere in the card's searchable text.
    const find = async (q: string) => names(await loadLibraryPage(viewer, "az", { offset: 0, limit: 10, q }));
    check("search: by name, case-insensitive", (await find("BRAVO")) === "Bravo");
    check("search: by description", (await find("test character")) === "alpha,Bravo,Charlie");
    check("search: every word must match", (await find("alpha test")) === "alpha");
    check("search: a `%` is literal, not a wildcard", (await find("%")) === "");
    check("search: never another user's character", (await find("aardvark")) === "");
    check("search: never an archived one", (await find("delta")) === "");
    const searched = await loadLibraryPage(viewer, "az", { offset: 0, limit: 10, q: "charlie" });
    check("search: total counts the matches", searched.total === 1, String(searched.total));
    check("search: by tag", (await find("lighthouse")) === "Charlie");
    {
      // The rest of what the card + peek show: personality, scenario, hook and
      // the three desire lists — each findable on its own.
      const input = emptyCharacterCard();
      input.name = "Echo";
      input.description = "Plain.";
      input.personality = "brooding sardonic";
      input.scenario = "a stranded zeppelin";
      input.identity = { age: "30", pronouns: "she/her", hook: "owes you a favour" };
      input.desire = { kinks: ["candlewax"], turnOns: ["velvet gloves"], turnOffs: ["loud chewing"] };
      await createCharacterCard(USER, input, null);
      const foreign = emptyCharacterCard();
      foreign.name = "Foxtrot";
      foreign.desire = { kinks: ["candlewax"], turnOns: [], turnOffs: [] };
      await createCharacterCard(OTHER, foreign, null);
    }
    check("search: by personality", (await find("sardonic")) === "Echo");
    check("search: by scenario", (await find("zeppelin")) === "Echo");
    check("search: by identity hook", (await find("favour")) === "Echo");
    check("search: by kink", (await find("candlewax")) === "Echo", "and never the other user's");
    check("search: by turn-on", (await find("velvet")) === "Echo");
    check("search: by turn-off", (await find("chewing")) === "Echo");
    check("search: terms may span fields", (await find("brooding zeppelin velvet")) === "Echo");
    check("search: desire list keys are not text", (await find("turnOffs")) === "");
    const otherView = await loadLibraryPage({ ...viewer, userId: OTHER }, "newest", { offset: 0, limit: 10 });
    check("characters: the other user sees only theirs", names(otherView) === "Foxtrot,Aardvark" && otherView.total === 2, names(otherView));

    // ── /lorebooks ───────────────────────────────────────────────────────────
    await createLorebook(USER, { name: "Old book" });
    await sleep(5);
    await createLorebook(USER, { name: "Bound book", characterRefs: [alpha.ref] });
    await sleep(5);
    await createLorebook(USER, { name: "New book", globallyEnabled: true });
    await createLorebook(OTHER, { name: "Foreign book" });
    const books = await listLorebookRows(USER, { offset: 0, limit: 2 });
    const rest = await listLorebookRows(USER, { offset: 2, limit: 2 });
    check("lorebooks: newest first, paged", books.items.map((b) => b.name).join(",") === "New book,Bound book" && rest.items.map((b) => b.name).join(",") === "Old book");
    check("lorebooks: total excludes the other user's", books.total === 3, String(books.total));
    check("lorebooks: bound character's NAME is on the row", books.items[1]?.characterNames.join() === "alpha");
    check("lorebooks: entry count without loading entries", books.items.every((b) => b.entryCount === 0));
    const foreign = await listLorebookRows(OTHER, { offset: 0, limit: 10 });
    check("lorebooks: the other user sees only theirs", foreign.total === 1 && foreign.items[0]?.name === "Foreign book");

    // ── My images ────────────────────────────────────────────────────────────
    const base = Date.now();
    async function image(userId: string, lineageId: string, at: number) {
      return insertGeneratedImage({
        id: randomUUID(),
        userId,
        characterLineageId: lineageId,
        personaId: null,
        hash: randomUUID().replaceAll("-", ""),
        modelId: "test-model",
        prompt: "p",
        userPrompt: null,
        negative: null,
        params: { checkpoint: "test", width: 512, height: 512, steps: 1, guidance: 1, sampler: "euler", seed: 1 },
        explicit: false,
        screenVerdict: "allow",
        screenReason: null,
        createdAt: at,
      });
    }
    const i1 = await image(USER, charlie.lineageId, base + 1);
    const i2 = await image(USER, alpha.lineageId, base + 2);
    const i3 = await image(USER, charlie.lineageId, base + 3);
    await image(OTHER, alpha.lineageId, base + 4); // OTHER's row on USER's lineage: still OTHER's
    const view = (sort: "newest" | "oldest" | "az", subject: string | null = null) => ({ sort, subject, published: "all" as const });
    const ids = (p: { items: { id: string }[] }) => p.items.map((i) => i.id).join(",");
    const imgNewest = await listImagePage(USER, view("newest"), { offset: 0, limit: 2 });
    const imgNext = await listImagePage(USER, view("newest"), { offset: 2, limit: 2 });
    check("images: newest first, paged, other user's excluded", ids(imgNewest) === `${i3},${i2}` && ids(imgNext) === i1);
    check("images: total", imgNewest.total === 3, String(imgNewest.total));
    const imgOldest = await listImagePage(USER, view("oldest"), { offset: 0, limit: 10 });
    check("images: oldest first", ids(imgOldest) === `${i1},${i2},${i3}`);
    const imgAz = await listImagePage(USER, view("az"), { offset: 0, limit: 10 });
    check("images: A→Z by subject, newest first within one", ids(imgAz) === `${i2},${i3},${i1}`, ids(imgAz));
    const onlyCharlie = await listImagePage(USER, view("newest", charlie.ref), { offset: 0, limit: 10 });
    check("images: subject filter by ref", ids(onlyCharlie) === `${i3},${i1}` && onlyCharlie.total === 2);
    const unpublished = await listImagePage(USER, { sort: "newest", subject: null, published: "published" }, { offset: 0, limit: 10 });
    check("images: published filter (none published)", unpublished.total === 0);
    const subjects = await listImageSubjects(USER);
    check("images: subjects are this user's, A→Z", subjects.map((s) => s.name).join(",") === "alpha,Charlie");
    const summary = await imageLibrarySummary(USER);
    check("images: summary counts and newest", summary.total === 3 && summary.newestAt === base + 3);
    const otherImages = await listImagePage(OTHER, view("newest"), { offset: 0, limit: 10 });
    check("images: the other user sees only theirs", otherImages.total === 1);
    check("images: a foreign lineage's name never leaks to the other user", otherImages.items[0]?.subjectName === null);

    // ── /ideas ───────────────────────────────────────────────────────────────
    const { createOrReopenIdea, listIdeaPage } = await import("../src/lib/characters/creator-store.ts");
    const { db } = await import("../src/db/index.ts");
    const { creatorCastMember } = await import("../src/db/schema/creator.ts");
    const { newPublicId } = await import("../src/lib/short-id.ts");
    async function idea(userId: string, text: string) {
      const { idea: row } = await createOrReopenIdea(userId, text);
      await sleep(5); // distinct created_at, so "newest" has one right answer
      return row;
    }
    const iLake = await idea(USER, "a lake house with {{user}}");
    const iTower = await idea(USER, "a lighthouse keeper");
    const iCity = await idea(USER, "a city at night");
    await idea(OTHER, "a foreign lake");
    // iLake gets two cast members, iCity one: "Biggest cast" has one right answer.
    for (const [ideaId, lineageId] of [
      [iLake.id, alpha.lineageId],
      [iLake.id, bravo.lineageId],
      [iCity.id, charlie.lineageId],
    ] as const) {
      const at = Date.now();
      await db.insert(creatorCastMember).values({
        id: randomUUID(),
        shortId: newPublicId(),
        userId: USER,
        ideaId,
        lineageId,
        status: "ready",
        createdAt: at,
        updatedAt: at,
      });
    }
    const ideaView = (sort: "newest" | "opened" | "cast", q = "") => ({ sort, q });
    const texts = (p: { items: { text: string }[] }) => p.items.map((i) => i.text).join("|");
    const opt = (offset: number, limit: number) => ({ offset, limit, userName: "Nav" });
    const iNewest = await listIdeaPage(USER, ideaView("newest"), opt(0, 2));
    const iNext = await listIdeaPage(USER, ideaView("newest"), opt(2, 2));
    check(
      "ideas: newest first, paged, no overlap, other user's excluded",
      texts(iNewest) === `${iCity.text}|${iTower.text}` && texts(iNext) === iLake.text,
      `${texts(iNewest)} / ${texts(iNext)}`,
    );
    check("ideas: total and all", iNewest.total === 3 && iNewest.all === 3, `${iNewest.total}/${iNewest.all}`);
    const iCast = await listIdeaPage(USER, ideaView("cast"), opt(0, 10));
    check("ideas: biggest cast first, newest breaks the tie", texts(iCast) === `${iLake.text}|${iCity.text}|${iTower.text}`, texts(iCast));
    check("ideas: rollups ride the page", iCast.items[0]?.castCount === 2 && iCast.items[0].readyCount === 2);
    const iFound = await listIdeaPage(USER, ideaView("newest", "lake nav"), opt(0, 10));
    check("ideas: search reads {{user}} as the displayed name", texts(iFound) === iLake.text, texts(iFound));
    check("ideas: search total counts matches, all the shelf", iFound.total === 1 && iFound.all === 3);
    const iForeign = await listIdeaPage(USER, ideaView("newest", "foreign"), opt(0, 10));
    check("ideas: search never finds another user's idea", iForeign.total === 0);
    const iPast = await listIdeaPage(USER, ideaView("newest"), opt(10, 10));
    check("ideas: a page past the end is empty, not an error", iPast.items.length === 0 && iPast.total === 3);
    const iOther = await listIdeaPage(OTHER, ideaView("newest"), opt(0, 10));
    check("ideas: the other user sees only theirs, cast count 0", iOther.all === 1 && iOther.items[0]?.castCount === 0);

    // ── The studio picker's own characters (`?shape=studio`) ─────────────────
    // The SAME `pageLineageIds` as /characters with a second row shape; a
    // search ranks name-prefix → name-contains → card text in SQL.
    {
      const { studioPickerPage } = await import("../src/lib/studio/studio-picker.ts");
      const { loadPickerCharacters } = await import("../src/app/studio/[characterRef]/load-studio.ts");
      const { createStudioSession } = await import("../src/lib/studio/sessions.ts");
      const { SECTION_CAP } = await import("../src/components/studio/studio-picker-sections.ts");
      const mk = async (name: string, over: { personality?: string } = {}) => {
        const input = emptyCharacterCard();
        input.name = name;
        input.description = "A studio test character.";
        if (over.personality) input.personality = over.personality;
        return createCharacterCard(STUDIO, input, null);
      };
      const marlowe = await mk("Marlowe");
      await mk("Mara");
      await mk("Marcy");
      const tamar = await mk("Tamar");
      await mk("Amara");
      const ella = await mk("Ella", { personality: "a marigold heart" });
      await mk("Bram");
      for (let i = 0; i < SECTION_CAP + 2; i++) await mk(`Filler ${i}`);
      const zeph = await mk("Zephyrine");
      const gone = await mk("Marla Archived");
      await archiveCharacter(STUDIO, gone.lineageId);
      {
        const foreign = emptyCharacterCard();
        foreign.name = "Marforeign";
        await createCharacterCard(OTHER, foreign, null);
      }
      // Studio recency: Marlowe, then Tamar (newer). Ella: a real chat only.
      await createStudioSession(STUDIO, marlowe.lineageId);
      await sleep(5);
      await createStudioSession(STUDIO, tamar.lineageId);
      const ellaChat = await startNewChat(STUDIO, ella.lineageId, ella.cardId);
      await appendMessage(STUDIO, ellaChat.id, { role: "user", content: "hi" });
      await image(STUDIO, tamar.lineageId, Date.now());
      // A favourite (the card's `fav` flag), the way an imported ST card carries it.
      await pgPool.query(
        `UPDATE character_card SET card = jsonb_set(card, '{fav}', 'true') WHERE card_id = $1`,
        [zeph.cardId],
      );

      const sv = { ...viewer, userId: STUDIO };
      const page = (order: "studio" | "az" | "chatted" | "newest", q = "", offset = 0, limit = 50) =>
        studioPickerPage(STUDIO, order, { offset, limit, q });
      const nm = (p: { items: { name: string }[] }) => p.items.map((c) => c.name).join(",");

      check("studio: ranking — prefix (A–Z tie), then contains (A–Z tie), then card text",
        nm(await page("az", "mar")) === "Mara,Marcy,Marlowe,Amara,Tamar,Ella", nm(await page("az", "mar")));
      check("studio: inside a rank the studio order breaks ties (studio session first)",
        nm(await page("studio", "mar")) === "Marlowe,Mara,Marcy,Tamar,Amara,Ella", nm(await page("studio", "mar")));
      check("studio: the search is case-insensitive and `%` literal",
        nm(await page("az", "MAR")) === nm(await page("az", "mar")) && (await page("az", "%")).total === 0);
      const unsearched = await page("studio", "", 0, 4);
      check("studio: unsearched studio order — studio recency, then real chat, then A–Z",
        nm(unsearched) === "Tamar,Marlowe,Ella,Amara", nm(unsearched));
      const tamarRow = unsearched.items[0];
      check("studio: rows carry studio recency, last use and the image count",
        (tamarRow?.studioUsedAt ?? 0) > 0 && tamarRow?.lastUsedAt === tamarRow?.studioUsedAt && tamarRow?.imageCount === 1,
        JSON.stringify(tamarRow));
      check("studio: a chat-only row has lastUsedAt but no studioUsedAt",
        unsearched.items[2]?.studioUsedAt === 0 && (unsearched.items[2]?.lastUsedAt ?? 0) > 0);

      // Same ids as the library shape, for every sort, with and without q, per page.
      let same = true;
      let detail = "";
      for (const sort of ["az", "chatted", "newest"] as const) {
        for (const q of ["", "mar", "studio test"]) {
          for (const offset of [0, 3]) {
            const lib = await loadLibraryPage(sv, sort, { offset, limit: 3, q });
            const st = await page(sort, q, offset, 3);
            const a = lib.items.map((c) => c.characterRef).join();
            const b = st.items.map((c) => c.ref).join();
            if (a !== b || lib.total !== st.total) {
              same = false;
              detail = `${sort}/${q}/${offset}: ${a} vs ${b} (${lib.total}/${st.total})`;
            }
          }
        }
      }
      check("studio: same ids and count as the library shape for the same q/sort/offset", same, detail);

      const sections = await loadPickerCharacters(STUDIO);
      const library = await loadLibraryPage(sv, "newest", { offset: 0, limit: 1 });
      check("studio: sections are bounded at SECTION_CAP; the count is the library count",
        sections.mine.items.length === SECTION_CAP && sections.mine.total === library.total && library.total === 15,
        `${sections.mine.items.length}/${sections.mine.total}/${library.total}`);
      check("studio: a character past SECTION_CAP is not in the section but IS found by search",
        !sections.mine.items.some((c) => c.ref === zeph.ref) &&
          (await page("studio", "zephy")).items.some((c) => c.ref === zeph.ref));
      check("studio: favourites section = the fav-flagged card only",
        nm(sections.favorites) === "Zephyrine" && sections.favorites.total === 1 && sections.favorites.items[0]?.favorite === true,
        nm(sections.favorites));
      check("studio: an archived character is never listed or found", (await page("az", "archived")).total === 0);
      check("studio: 🔒 never another user's character", (await page("az", "marforeign")).total === 0);
      const foreignView = await studioPickerPage(OTHER, "studio", { offset: 0, limit: 50, q: "mar" });
      check("studio: 🔒 the other user's search sees only theirs",
        nm(foreignView) === "Marforeign" && foreignView.total === 1, nm(foreignView));
      check("studio: a page past the end is empty with the count kept",
        (await page("studio", "", 100, 5)).items.length === 0 && (await page("studio", "", 100, 5)).total === 15);
    }
  } finally {
    await wipeUsers(pgPool, [USER, OTHER, STUDIO]);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  await pgPool.end();
  if (fail > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
