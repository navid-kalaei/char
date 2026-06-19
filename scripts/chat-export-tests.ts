// Deterministic unit tests for the admin chat-export core. The security-
// critical guarantee here is ISOLATION: listAllChatsForExport(userId) reads
// exactly one user's directory, so an export of user A can never contain user
// B's chats — the same per-directory tenancy the whole app rests on. We also
// cover the lifecycle flags (archived / soft-deleted chats must appear in an
// admin export, flagged, not silently dropped) and the download-filename
// sanitizer (no header-injection chars).
//
//   Run: node --import ./scripts/ts-register.mjs scripts/chat-export-tests.ts
//
// Pure filesystem + pure helpers — no DB, no ST, no network. We chdir into a
// throwaway temp dir BEFORE importing the modules so user-paths resolves its
// USERS_ROOT under the temp dir, then clean it up at the end.

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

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

const now = 1_700_000_000_000;

function chatFile(opts: {
  id: string;
  characterId: string;
  title?: string;
  at: number;
  messages?: Array<{ role: "user" | "character"; content: string; at: number; hidden?: boolean }>;
}) {
  return JSON.stringify({
    id: opts.id,
    characterId: opts.characterId,
    title: opts.title ?? "",
    messages: opts.messages ?? [{ role: "character", content: "hi", at: opts.at }],
    summary: "",
    summarisedThrough: 0,
    vectorIndexedThrough: 0,
    createdAt: opts.at,
    updatedAt: opts.at,
    authorsNote: "",
  });
}

async function main() {
  const tmp = await mkdtemp(path.join(tmpdir(), "loob-export-"));
  process.chdir(tmp);

  const userA = "userA000";
  const userB = "userB000";
  const aChats = path.join(tmp, "data", "users", userA, "chats");
  const bChats = path.join(tmp, "data", "users", userB, "chats");
  await mkdir(aChats, { recursive: true });
  await mkdir(bChats, { recursive: true });

  // userA: one normal, one archived, one soft-deleted.
  await writeFile(
    path.join(aChats, "a-normal.json"),
    chatFile({
      id: "a-normal",
      characterId: "charX",
      title: "Normal chat",
      at: now + 3000,
      messages: [
        { role: "character", content: "hello", at: now + 3000 },
        { role: "user", content: "hi there", at: now + 3100 },
      ],
    })
  );
  await writeFile(
    path.join(aChats, "a-archived.json"),
    chatFile({ id: "a-archived", characterId: "charX", title: "Archived", at: now + 2000 })
  );
  await writeFile(
    path.join(aChats, "a-deleted.json"),
    chatFile({ id: "a-deleted", characterId: "charY", title: "Deleted", at: now + 1000 })
  );
  // Registries marking lifecycle state.
  await writeFile(
    path.join(tmp, "data", "users", userA, "archived-chats.json"),
    JSON.stringify({ archivedIds: ["a-archived"] })
  );
  await writeFile(
    path.join(tmp, "data", "users", userA, "deleted-chats.json"),
    JSON.stringify({ deletedIds: ["a-deleted"] })
  );

  // userB: one chat that must NEVER show up in A's export.
  await writeFile(
    path.join(bChats, "b-secret.json"),
    chatFile({ id: "b-secret", characterId: "charZ", title: "B's private chat", at: now + 5000 })
  );

  // Import AFTER chdir so user-paths' USERS_ROOT points into the temp dir.
  const { listAllChatsForExport } = await import("../src/lib/chats.ts");
  const { exportFilename } = await import("../src/lib/chat-export.ts");

  console.log("\nChat export — isolation & lifecycle");

  const a = await listAllChatsForExport(userA);
  const aIds = a.map((c) => c.id).sort();
  check("A export returns all 3 of A's chats (incl. archived + deleted)", a.length === 3, `got ${a.length}`);
  check(
    "A export ids are exactly A's",
    JSON.stringify(aIds) === JSON.stringify(["a-archived", "a-deleted", "a-normal"]),
    aIds.join(",")
  );
  check("A export contains NO chat belonging to B", !a.some((c) => c.id === "b-secret"));

  const archived = a.find((c) => c.id === "a-archived");
  const deleted = a.find((c) => c.id === "a-deleted");
  const normal = a.find((c) => c.id === "a-normal");
  check("archived chat flagged archived=true, deleted=false", !!archived && archived.archived === true && archived.deleted === false);
  check("soft-deleted chat flagged deleted=true, archived=false", !!deleted && deleted.deleted === true && deleted.archived === false);
  check("normal chat flagged archived=false, deleted=false", !!normal && normal.archived === false && normal.deleted === false);
  check("normal chat carries its messages", !!normal && normal.messages.length === 2);

  const b = await listAllChatsForExport(userB);
  check("B export returns only B's chat", b.length === 1 && b[0].id === "b-secret");
  check("B export contains NO chat belonging to A", !b.some((c) => c.id.startsWith("a-")));

  // A user with no chats dir at all → empty export, no throw.
  const none = await listAllChatsForExport("userNONE0");
  check("user with no chats yields empty export", none.length === 0);

  console.log("\nExport filename sanitization");
  check(
    "derives from email local-part",
    exportFilename({ id: "x", email: "alice@example.com", name: null }, "2026-06-17T00:00:00.000Z") ===
      "loob-chats-alice-2026-06-17.json"
  );
  const inj = exportFilename(
    { id: "x", email: 'e"vil\r\nSet-Cookie: x@example.com', name: null },
    "2026-06-17T00:00:00.000Z"
  );
  check("strips quotes / CRLF (no header injection)", !/["\r\n]/.test(inj), inj);
  check(
    "falls back to a safe name when email is empty",
    exportFilename({ id: "", email: null, name: null }, "2026-06-17T00:00:00.000Z") ===
      "loob-chats-user-2026-06-17.json"
  );

  await rm(tmp, { recursive: true, force: true });

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
