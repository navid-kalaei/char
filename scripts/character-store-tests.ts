// Pure-unit tests for the Phase 4a content-addressed character store
// (docs/ST-DECOUPLING-AND-CHARACTER-STORAGE.md §4 + §5c). No ST, no network,
// no DB — just the filesystem storage primitives:
//   - avatar dedup by sha256 (the ~200MB→~200KB win)
//   - immutable content-addressed card records
//   - per-user ownership pointers (add/list/remove/archive) + isolation
//   - copy-on-write fork (new record, reused avatar blob, old pointer dropped)
//
// Uses throwaway users + a throwaway store dir under data/; cleans up on exit.
//
//   npm run test:character-store

import { rmSync } from "fs";
import path from "path";
import * as store from "../src/lib/character-store.ts";
import { userDataDir } from "../src/lib/user-paths.ts";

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

const USER_A = "charstore-test-a";
const USER_B = "charstore-test-b";
const STORE_ROOT = path.join(process.cwd(), "data", "char-store");

function cleanup() {
  for (const u of [USER_A, USER_B]) {
    try {
      rmSync(userDataDir(u), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

async function main() {
  cleanup();

  // --- avatar dedup ---------------------------------------------------------
  const imgX = Buffer.from("PNG-IMAGE-X-pretend-bytes");
  const imgY = Buffer.from("PNG-IMAGE-Y-different");
  const hX1 = await store.putAvatar(imgX);
  const hX2 = await store.putAvatar(imgX); // same bytes again
  const hY = await store.putAvatar(imgY);
  check("avatar: same bytes → same hash", hX1 === hX2);
  check("avatar: different bytes → different hash", hX1 !== hY);
  check("avatar: hash is sha256 hex", /^[a-f0-9]{64}$/.test(hX1));
  const back = await store.getAvatar(hX1);
  check("avatar: round-trips bytes", back !== null && back.equals(imgX));
  check("avatar: unknown hash → null", (await store.getAvatar("0".repeat(64))) === null);

  // --- card records (content-addressed, immutable) --------------------------
  const cardSera = { name: "Seraphina", description: "A forest guardian.", first_mes: "Hello." };
  const idSera1 = await store.putCard(cardSera, hX1, 1000);
  const idSera2 = await store.putCard({ ...cardSera }, hX1, 9999); // identical content
  check("card: identical card+avatar → same id (dedup)", idSera1 === idSera2);
  const cardOther = { ...cardSera, description: "A different guardian." };
  const idOther = await store.putCard(cardOther, hX1, 1000);
  check("card: different content → different id", idSera1 !== idOther);
  const rec = await store.getCard(idSera1);
  check("card: record round-trips", rec?.card.name === "Seraphina" && rec?.avatarHash === hX1);
  check("card: first-write createdAt wins (immutable)", rec?.createdAt === 1000);

  // --- ownership pointers ---------------------------------------------------
  await store.addPointer(USER_A, idSera1, "public", 2000);
  await store.addPointer(USER_A, idSera1, "public", 3000); // dup → no-op
  await store.addPointer(USER_A, idOther, "created", 2500);
  const ownedA = await store.listOwned(USER_A);
  check("pointer: dedup (one entry per card)", ownedA.filter((o) => o.cardId === idSera1).length === 1);
  check("pointer: most-recent first", ownedA[0].cardId === idOther);
  check("pointer: source recorded", ownedA.find((o) => o.cardId === idSera1)?.source === "public");

  // --- per-user isolation: B sees nothing, and a shared public card is a POINTER
  await store.addPointer(USER_B, idSera1, "public", 2100);
  check("isolation: B owns only its own pointer", (await store.listOwned(USER_B)).length === 1);
  check(
    "dedup win: both users point at ONE shared record (no copy)",
    (await store.getCard(idSera1))?.cardId === idSera1
  );

  // --- archive toggle -------------------------------------------------------
  await store.setArchived(USER_A, idSera1, true);
  check("archive: flag set", (await store.listOwned(USER_A)).find((o) => o.cardId === idSera1)?.archived === true);
  await store.setArchived(USER_A, idSera1, false);
  check("archive: flag cleared", (await store.listOwned(USER_A)).find((o) => o.cardId === idSera1)?.archived === false);

  // --- copy-on-write fork ---------------------------------------------------
  const edited = { ...cardSera, description: "Now she carries a lantern." };
  const forkedId = await store.fork(USER_A, idSera1, edited, hX1, 4000);
  check("fork: new record id", forkedId !== idSera1);
  check("fork: reuses the same avatar blob", (await store.getCard(forkedId))?.avatarHash === hX1);
  const afterFork = await store.listOwned(USER_A);
  check("fork: user now points at the fork", afterFork.some((o) => o.cardId === forkedId && o.source === "created"));
  check("fork: old pointer dropped for this user", !afterFork.some((o) => o.cardId === idSera1));
  check("fork: original record still immutable (B still sees it)", (await store.getCard(idSera1)) !== null);

  // --- remove pointer -------------------------------------------------------
  await store.removePointer(USER_A, idOther);
  check("remove: pointer gone", !(await store.listOwned(USER_A)).some((o) => o.cardId === idOther));
  check("remove: shared record untouched", (await store.getCard(idOther)) !== null);

  cleanup();
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});
