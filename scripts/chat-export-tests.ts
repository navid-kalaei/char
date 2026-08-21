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

import { ensureDatabaseUrl } from "./test-support.ts";
import { seedLineage, shortIdSql } from "./lib/test-ids.mjs";

// Chats + registries are Postgres-backed — load DATABASE_URL from .env.local.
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

const now = 1_700_000_000_000;

interface SeedOpts {
  id: string;
  characterId: string;
  title?: string;
  at: number;
  messages?: Array<{ role: "user" | "character"; content: string; at: number; hidden?: boolean }>;
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const userA = "userA000";
  const userB = "userB000";

  const { archiveChat } = await import("../src/lib/chat/chat-archive.ts");
  const { markChatDeleted } = await import("../src/lib/chat/chat-trash.ts");
  const { wipeUsers } = await import("./test-support.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const chatsMod = await import("../src/lib/chat/chats.ts");
  const { listAllChatsForExport } = chatsMod;
  const { exportFilename, modelSegmentsByChat, generationsByMessage } = await import(
    "../src/lib/chat/chat-export.ts"
  );

  await wipeUsers(pgPool, [userA, userB]); // clean any prior run
  await listAllChatsForExport(userA); // triggers lazy `chat` table creation

  // Seed chat rows directly. The chat row holds metadata in real columns; the
  // messages live in chat_message rows — seed both.
  const seed = async (userId: string, opts: SeedOpts) => {
    // `lineage_id` is NOT NULL since 0061 and FK-backed since 0065, so the
    // fixture's synthetic identity must be a real row. It still carries no
    // card — this suite is about export shape and isolation, not about
    // resolving character names.
    const lineageId = await seedLineage(pgPool, userId, `lin-${userId}-${opts.characterId}`, opts.characterId);
    await pgPool.query(
      `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
       VALUES ($1, ${shortIdSql()}, $2, $3, $4, $5, $6, $6)`,
      [opts.id, userId, opts.characterId, lineageId, opts.title ?? "", opts.at]
    );
    const messages = opts.messages ?? [{ role: "character", content: "hi", at: opts.at }];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      await pgPool.query(
        `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [`${opts.id}-m${i}`, opts.id, i, m?.role, m?.content, m?.at, m?.hidden ?? false]
      );
    }
  };

  // userA: one normal, one archived, one soft-deleted.
  await seed(userA, {
    id: "a-normal",
    characterId: "charX",
    title: "Normal chat",
    at: now + 3000,
    messages: [
      { role: "character", content: "hello", at: now + 3000 },
      { role: "user", content: "hi there", at: now + 3100 },
    ],
  });
  await seed(userA, { id: "a-archived", characterId: "charX", title: "Archived", at: now + 2000 });
  await seed(userA, { id: "a-deleted", characterId: "charY", title: "Deleted", at: now + 1000 });
  await archiveChat(userA, "a-archived");
  await markChatDeleted(userA, "a-deleted");

  // userB: one chat that must NEVER show up in A's export.
  await seed(userB, { id: "b-secret", characterId: "charZ", title: "B's private chat", at: now + 5000 });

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
  check("B export returns only B's chat", b.length === 1 && b[0]?.id === "b-secret");
  check("B export contains NO chat belonging to A", !b.some((c) => c.id.startsWith("a-")));

  // A user with no chats dir at all → empty export, no throw.
  const none = await listAllChatsForExport("userNONE0");
  check("user with no chats yields empty export", none.length === 0);

  console.log("\nExport filename sanitization");
  check(
    "derives from email local-part",
    exportFilename({ id: "x", email: "alice@example.com", name: null }, "2026-06-17T00:00:00.000Z") ===
      "char-chats-alice-2026-06-17.json"
  );
  const inj = exportFilename(
    { id: "x", email: 'e"vil\r\nSet-Cookie: x@example.com', name: null },
    "2026-06-17T00:00:00.000Z"
  );
  check("strips quotes / CRLF (no header injection)", !/["\r\n]/.test(inj), inj);
  check(
    "falls back to a safe name when email is empty",
    exportFilename({ id: "", email: null, name: null }, "2026-06-17T00:00:00.000Z") ===
      "char-chats-user-2026-06-17.json"
  );

  // ── Per-chat model segments + per-message generations (pure rollups) ───────
  // These are the v2 enrichment helpers. They take flat usage rows (oldest-
  // first, as chatUsageRowsForUser returns them) and group them — no DB needed.
  console.log("\nModel segments & per-message generations (v2)");

  type Row = Parameters<typeof modelSegmentsByChat>[0][number];
  const mk = (o: Partial<Row> & { chatId: string; model: string; atMs: number }): Row => ({
    chatId: o.chatId,
    messageId: o.messageId ?? null,
    swipeId: o.swipeId ?? null,
    model: o.model,
    provider: o.provider ?? "char",
    atMs: o.atMs,
    promptTokens: o.promptTokens ?? 0,
    completionTokens: o.completionTokens ?? 0,
    totalTokens: o.totalTokens ?? (o.promptTokens ?? 0) + (o.completionTokens ?? 0),
    tokenSource: o.tokenSource ?? "provider",
    ttftMs: o.ttftMs ?? null,
    generationDurationMs: o.generationDurationMs ?? null,
  });

  const rows: Row[] = [
    // chat c1: M1 on sonnet, then M2 generated on sonnet, then M2 regenerated on opus (switch).
    mk({ chatId: "c1", messageId: "m1", swipeId: 0, model: "sonnet", atMs: 100, promptTokens: 10, completionTokens: 5, ttftMs: 800, generationDurationMs: 4000 }),
    mk({ chatId: "c1", messageId: "m2", swipeId: 0, model: "sonnet", atMs: 200, promptTokens: 20, completionTokens: 10 }),
    mk({ chatId: "c1", messageId: "m2", swipeId: 1, model: "opus", atMs: 300, promptTokens: 22, completionTokens: 12, ttftMs: 1100, generationDurationMs: 6000 }),
    // chat c2: single model, plus one row with no messageId (predates message-ids).
    mk({ chatId: "c2", messageId: "m9", swipeId: 0, model: "opus", atMs: 50, promptTokens: 7, completionTokens: 3 }),
    mk({ chatId: "c2", messageId: null, model: "opus", atMs: 60, promptTokens: 1, completionTokens: 1 }),
  ];

  const segs = modelSegmentsByChat(rows);
  const c1 = segs.get("c1") ?? [];
  check("c1 has two model segments", c1.length === 2, `got ${c1.length}`);
  check("c1 segments ordered by first use (sonnet → opus)", c1[0]?.model === "sonnet" && c1[1]?.model === "opus");
  check("c1 sonnet segment sums requests + tokens", c1[0]?.requests === 2 && c1[0]?.totalTokens === 45, JSON.stringify(c1[0]));
  check("c1 opus segment first-use is the switch moment", c1[1]?.firstAtMs === 300 && c1[1]?.requests === 1);
  const c2 = segs.get("c2") ?? [];
  check("c2 is single-model (no switch)", c2.length === 1 && c2[0]?.requests === 2, JSON.stringify(c2));

  const gens = generationsByMessage(rows);
  check("m2 carries both generations, swipe-ordered", gens.get("m2")?.length === 2 && gens.get("m2")?.[0]?.swipeId === 0 && gens.get("m2")?.[1]?.swipeId === 1);
  check("m2 generations record model per swipe", gens.get("m2")?.[0]?.model === "sonnet" && gens.get("m2")?.[1]?.model === "opus");
  check("m1 carries ttft + duration metrics", gens.get("m1")?.[0]?.ttftMs === 800 && gens.get("m1")?.[0]?.generationDurationMs === 4000);
  check("rows without a messageId are skipped", !gens.has("undefined") && [...gens.keys()].sort().join(",") === "m1,m2,m9");

  await wipeUsers(pgPool, [userA, userB]);
  await pgPool.end().catch(() => {});

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
