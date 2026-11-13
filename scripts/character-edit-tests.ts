// Integration tests for character EDITING (v1): the lineage edit lifecycle —
// edit → new snapshot + history, revert, optimistic-concurrency conflict,
// unchanged-avatar blob reuse, identical-content no-op, chat pinning + "use
// latest", sticky-untrusted across edits, and clone-to-edit of a public char.
// Postgres-backed; needs DATABASE_URL.
//
//   npm run test:character-edit

import { ensureDatabaseUrl, setTestModerationConfig, wipeUsers } from "./test-support.ts";
import { emptyCharacterCard } from "../src/lib/characters/character-card.ts";
ensureDatabaseUrl();
// Slice 5a routed the admin publish through the one publish core, so it now runs
// the §10.1 screen like every other publish path. This suite is about lineage
// editing, not moderation, so it takes the fake seam (NODE_ENV stays
// non-production, which is what keeps `isFakeInferenceEnabled` honest) — the
// screen's own behaviour is covered by test:character-publish.
process.env.CHAR_FAKE_INFERENCE ??= "prompt=1;completion=1;cost=0;reply=test";
// An in-process suite inherits no moderation posture and every moderation
// setting is mandatory: without this the publish screen threw on the unset
// CHAR_PUBLISH_SCREEN and publish came back 503 locally (CI sets the env for
// the whole job, which hid it). Shipping posture; the fake seam allows.
setTestModerationConfig();

/** Set once main() has its pool — the crash handler still cleans up. */
let cleanup: (() => Promise<void>) | null = null;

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

const ADMIN = "charedit-admin";
const USER = "charedit-user";
const USERS = [ADMIN, USER];

async function tolerant<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const {
    createCharacterCard,
    updateCharacterCard,
    revertCharacter,
    setVersionLabel,
    getCharacterById,
    getCharacterSnapshot,
    listCharacterHistory,
    CharacterEditConflict,
  } = await import("../src/lib/characters/characters.ts");
  const { getOrCreateActiveChat, setChatToCurrentSnapshot, readChatById, startNewChat } =
    await import("../src/lib/chat/chats.ts");
  const { buildUserChatExport } = await import("../src/lib/chat/chat-export.ts");
  const { isImported, markImported } = await import("../src/lib/characters/character-trust.ts");
  const { clonePublicCharacter: cloneRaw, publishCharacter } = await import("../src/lib/characters/public-library.ts");
  // The clone door answers a result union (a paid character can be `locked`);
  // these assertions only care about "a lineage, or nothing".
  const clonePublicCharacter = async (...args: Parameters<typeof cloneRaw>) => {
    const r = await cloneRaw(...args);
    return r.ok ? r : null;
  };
  const { getCard } = await import("../src/lib/characters/character-store.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  // The clone-to-edit section publishes, and slice 5a routes EVERY publish through
  // the §10.1 screen — whose first act is `getActivePrompt("publish_screen")`,
  // which fails closed when no active row exists. Prompts are normally seeded at
  // BOOT (instrumentation.ts → seedPromptsIfAbsent), and a test script never boots
  // the app: on a dev database that has run the server the row is already there, so
  // this only bites a FRESH database — i.e. it passed locally and failed in CI with
  // a bare "Character not found" (publish returned 503, then clonePublicCharacter
  // threw on the null id). Seed it here, as task-exec/task-outcome/prompt-admin do.
  // Absent-only + advisory-locked, so it never clobbers an existing row.
  const { seedPromptsIfAbsent } = await import("../src/lib/prompts/prompt-store.ts");
  await seedPromptsIfAbsent();
  cleanup = async () => {
    await wipeUsers(pgPool, USERS);
    await pgPool.end().catch(() => {});
  };
  await wipeUsers(pgPool, USERS);

  const base = emptyCharacterCard();
  base.name = "Aria";
  base.description = "A wandering bard.";
  base.firstMessage = "*strums a lute* Care for a song?";
  const avatar = Buffer.from("AVATAR-V1");
  const created = await createCharacterCard(USER, base, avatar);
  const L = created.lineageId;
  const C1 = created.cardId;

  // --- edit → new snapshot, lineage moves, history grows --------------------
  const edited = { ...base, description: "A wandering bard with a silver lute." };
  const r1 = await updateCharacterCard(USER, L, edited, null, C1);
  const C2 = r1.cardId;
  check("edit: new immutable snapshot (cardId changes)", C2 !== C1);
  check("edit: lineage id is stable", r1.lineageId === L);
  check("edit: reports changed=true + the new version number (for the in-place save banner)", r1.changed === true && r1.version === 2);
  check("edit: getCharacterById resolves the NEW snapshot", (await getCharacterById(USER, L))?.cardId === C2);
  let hist = await listCharacterHistory(USER, L);
  check("edit: history has 2 snapshots, newest first + flagged current", hist.length === 2 && hist[0]?.cardId === C2 && hist[0].isCurrent);

  // --- unchanged avatar reuses the same content-addressed blob --------------
  check(
    "edit: unchanged avatar reuses the same blob (no PNG copy)",
    (await getCard(C1))?.avatarHash === (await getCard(C2))?.avatarHash &&
      (await getCard(C2))?.avatarHash !== null
  );

  // --- identical content → no new snapshot (dedup) --------------------------
  const r1b = await updateCharacterCard(USER, L, edited, null, C2);
  check("edit: identical content is a no-op (same cardId, no history growth)", r1b.cardId === C2);
  check("edit: no-op reports changed=false + the unchanged current version (banner says 'No changes')", r1b.changed === false && r1b.version === 2);
  check("edit: history unchanged after no-op", (await listCharacterHistory(USER, L)).length === 2);

  // --- optimistic concurrency: stale base is rejected -----------------------
  let conflict = false;
  try {
    await updateCharacterCard(USER, L, { ...edited, description: "race" }, null, C1 /* stale */);
  } catch (e) {
    conflict = e instanceof CharacterEditConflict;
  }
  check("edit: stale baseCardId → CharacterEditConflict", conflict);

  // --- concurrent edits: exactly one wins, the loser is a clean 409 ---------
  // Two edits off the same base (two tabs / double-click Save) are serialized by
  // the per-lineage lock; the loser sees a moved current snapshot and surfaces a
  // CharacterEditConflict (mapped to 409) — never a raw unique-violation (502).
  const conc = await createCharacterCard(USER, { ...base, name: "Race" }, null);
  const cResults = await Promise.allSettled([
    updateCharacterCard(USER, conc.lineageId, { ...base, name: "Race", description: "tab A" }, null, conc.cardId),
    updateCharacterCard(USER, conc.lineageId, { ...base, name: "Race", description: "tab B" }, null, conc.cardId),
  ]);
  const fulfilled = cResults.filter((r) => r.status === "fulfilled");
  const rejected = cResults.filter((r) => r.status === "rejected");
  check(
    "edit: concurrent edits → exactly one succeeds",
    fulfilled.length === 1 && rejected.length === 1
  );
  check(
    "edit: the losing concurrent edit is a CharacterEditConflict (409), not a raw error",
    rejected.length === 1 &&
      (rejected[0] as PromiseRejectedResult).reason instanceof CharacterEditConflict
  );
  check(
    "edit: concurrent race leaves a consistent single history append",
    (await listCharacterHistory(USER, conc.lineageId)).length === 2
  );

  // --- chat pinning + "use latest" ------------------------------------------
  // A chat started before this point would have pinned C1; start one now (pins
  // the current C2), then edit again to C3 and confirm it stays on C2.
  const chat = await getOrCreateActiveChat(USER, L, C2, { seedFirstMessage: base.firstMessage });
  check("chat: pinned to the current snapshot at creation", chat.characterId === C2);
  const r2 = await updateCharacterCard(USER, L, { ...edited, description: "Now with a new song." }, null, C2);
  const C3 = r2.cardId;
  const afterEdit = await readChatById(USER, chat.id);
  check("chat: stays pinned to its snapshot after an edit", afterEdit?.characterId === C2);
  check("chat: pinned snapshot still resolves its OWN bytes", (await getCharacterSnapshot(USER, L, C2))?.cardId === C2);
  check("chat: current lineage snapshot has moved on", (await getCharacterById(USER, L))?.cardId === C3);
  await setChatToCurrentSnapshot(USER, L, chat.id, C3);
  check('chat: "use latest" re-pins to the current snapshot', (await readChatById(USER, chat.id))?.characterId === C3);

  // "use latest" is guarded by the caller's lineageId: re-pinning chat from
  // lineage L under a DIFFERENT lineage must be rejected (no cross-character
  // re-pin), mirroring setActiveChat. Use a second character to supply a foreign
  // lineageId + snapshot.
  const other = await createCharacterCard(USER, { ...base, name: "Other" }, null);
  let crossGuard = false;
  try {
    await setChatToCurrentSnapshot(USER, other.lineageId, chat.id, other.cardId);
  } catch {
    crossGuard = true;
  }
  check(
    'chat: "use latest" rejects re-pinning across characters',
    crossGuard && (await readChatById(USER, chat.id))?.characterId === C3
  );

  // --- revert: distinct-versions view; the badge just moves ------------------
  // The log is still append-only underneath (revert appends a row re-pointing to
  // C1), but listCharacterHistory collapses to DISTINCT versions {C1,C2,C3}, so
  // reverting reads as "make C1 current" — no duplicate row, version numbers
  // stay stable, and C3 is still present (nothing destroyed).
  const rev = await revertCharacter(USER, L, C1);
  check("revert: lineage current back to the chosen snapshot", rev.cardId === C1 && (await getCharacterById(USER, L))?.cardId === C1);
  hist = await listCharacterHistory(USER, L);
  const cur = hist.find((h) => h.isCurrent);
  check(
    "revert: collapses to 3 distinct versions, current badge on the chosen one",
    hist.length === 3 &&
      hist.filter((h) => h.isCurrent).length === 1 &&
      cur?.cardId === C1 &&
      cur?.version === 1 &&
      hist.some((h) => h.cardId === C3), // C3 still present — nothing destroyed
    `len=${hist.length} cur=${cur?.cardId} v=${cur?.version}`
  );
  check(
    "revert: version numbers are stable across the revert (C2=v2, C3=v3)",
    hist.find((h) => h.cardId === C2)?.version === 2 && hist.find((h) => h.cardId === C3)?.version === 3
  );

  // --- version labels (rename) ----------------------------------------------
  await setVersionLabel(USER, L, C2, "Silver lute");
  check("label: set surfaces in history", (await listCharacterHistory(USER, L)).find((h) => h.cardId === C2)?.label === "Silver lute");
  await setVersionLabel(USER, L, C2, "Renamed");
  check("label: re-set overwrites", (await listCharacterHistory(USER, L)).find((h) => h.cardId === C2)?.label === "Renamed");
  check("label: other versions stay unnamed", (await listCharacterHistory(USER, L)).find((h) => h.cardId === C3)?.label === null);
  await setVersionLabel(USER, L, C2, "   ");
  check("label: blank clears the name", (await listCharacterHistory(USER, L)).find((h) => h.cardId === C2)?.label === null);
  let labelGuard = false;
  try {
    await setVersionLabel(USER, L, "0".repeat(32), "nope");
  } catch {
    labelGuard = true;
  }
  check("label: rejects a cardId not in the lineage", labelGuard);

  // --- start a new chat pinned to a specific (historical) version -----------
  // Lineage is currently on C1; pin a fresh chat to the historical C2 snapshot.
  const vchat = await startNewChat(USER, L, C2, { seedFirstMessage: base.firstMessage });
  check("chat-from-version: new chat pins the chosen historical snapshot", vchat.characterId === C2);
  check("chat-from-version: that snapshot resolves under the lineage", (await getCharacterSnapshot(USER, L, C2))?.cardId === C2);
  check(
    "chat-from-version: a snapshot outside the lineage/ownership is not entitled",
    (await getCharacterSnapshot(USER, L, "0".repeat(32))) === null
  );

  // --- chat-export resolves the pinned name after an edit/revert ------------
  // The chat above is pinned to C3, but the lineage has since reverted to C1, so
  // C3 is a historical snapshot that no lineage's currentCardId equals. Resolving
  // by the pinned cardId (the old behavior) would return null; resolving by the
  // chat's lineageId → its pinned snapshot recovers the exact name.
  const exportDoc = await buildUserChatExport(
    { id: USER, email: null, name: null },
    { id: ADMIN, email: null, name: null },
    "2026-06-26T00:00:00.000Z"
  );
  // The export document addresses a chat by its humane ref (§10 A2), never the uuid.
  const exportedChat = exportDoc.chats.find((c) => c.id === chat.shortId);
  check(
    "export: chat name resolves to the pinned snapshot after edit+revert",
    exportedChat?.characterId === C3 && exportedChat?.characterName === "Aria",
    `got name=${exportedChat?.characterName ?? "null"}`
  );

  // --- imported lineage stays sticky-untrusted across edits -----------------
  const imp = await createCharacterCard(USER, { ...base, name: "Imported" }, null);
  await markImported(USER, imp.lineageId); // trust is keyed by lineageId
  await updateCharacterCard(USER, imp.lineageId, { ...base, name: "Imported", description: "edited" }, null, imp.cardId);
  check("trust: imported lineage stays untrusted after an edit", (await isImported(USER, imp.lineageId)) === true);

  // --- clone-to-edit: public char forks to a private, independent lineage ----
  const pub = await createCharacterCard(ADMIN, { ...base, name: "Public Aria" }, null);
  const published = await tolerant(publishCharacter(ADMIN, pub.lineageId));
  const publicId = published && published.ok ? published.publicId : null;
  check("clone-to-edit: publish returns a catalog public id", typeof publicId === "string");
  const clone = await clonePublicCharacter(USER, publicId!);
  check("clone-to-edit: a new lineage owned by the user", !!clone && clone.lineageId !== pub.lineageId);
  await updateCharacterCard(USER, clone!.lineageId, { ...base, name: "My Aria", description: "mine now" }, null, pub.cardId);
  check("clone-to-edit: editing the copy moves only the copy", (await getCharacterById(USER, clone!.lineageId))?.name === "My Aria");
  check("clone-to-edit: the public original is untouched", (await getCharacterById(ADMIN, pub.lineageId))?.cardId === pub.cardId);

  const done = cleanup;
  cleanup = null;
  await done();
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await cleanup?.().catch((e: unknown) => console.error("cleanup failed:", e));
  process.exit(1);
});
