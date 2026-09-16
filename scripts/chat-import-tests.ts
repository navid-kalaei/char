// SillyTavern chat-import tests: the parser matrix (pure), the storage contract
// (dense seq, swipe invariant, memory pointers, no seeded opener), idempotency, the
// ST round-trip, and — the ones that actually matter — the SECURITY paths:
// cross-user isolation, forged lineage ids, and prototype pollution.
//
//   Run: npm run test:chat-import
//
// Needs Postgres (DATABASE_URL / .env.local). Parser tests run regardless.

import { readFileSync } from "node:fs";
import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";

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
function section(name: string) {
  console.log(`\n\x1b[1m${name}\x1b[0m`);
}

const USER_A = "chatimport-test-a";
const USER_B = "chatimport-test-b";

const enc = (s: string) => new TextEncoder().encode(s);
const jsonl = (...lines: unknown[]) => enc(lines.map((l) => JSON.stringify(l)).join("\n"));

const HEADER = { chat_metadata: { note_prompt: "Stay in character." }, user_name: "unused", character_name: "unused" };
const msg = (over: Record<string, unknown> = {}) => ({
  name: "Akiko",
  is_user: false,
  is_system: false,
  send_date: "2026-05-29T11:37:59.288Z",
  mes: "Hello there.",
  extra: {},
  ...over,
});

async function main() {
  const { parseStChat, titleFromFilename } = await import("../src/lib/chat-import/st-jsonl.ts");
  const { toStJsonl } = await import("../src/lib/chat-import/st-export.ts");
  const { stChatExportFilename, slugForFilename } = await import("../src/lib/chat/chat-export.ts");

  // ────────────────────────────────────────────────────────────────────────────
  section("Parser — the happy path");

  const basic = parseStChat(
    jsonl(HEADER, msg(), msg({ name: "Navid", is_user: true, mes: "Hi!" })),
    "Akiko - 2026-05-29.jsonl"
  );
  check("reads a header + messages", basic.kind === "ok");
  if (basic.kind === "ok") {
    check("maps is_user → role", basic.chat.messages[0]?.role === "character" && basic.chat.messages[1]?.role === "user");
    check("lifts chat_metadata.note_prompt → authorsNote", basic.chat.authorsNote === "Stay in character.");
    check("title comes from the filename", basic.chat.title === "Akiko - 2026-05-29");
    check(
      "character name falls back to the speaker when the header says 'unused'",
      basic.chat.characterName === "Akiko"
    );
  }

  const noHeader = parseStChat(jsonl(msg(), msg()), "x.jsonl");
  check(
    "a file with NO header line still parses (line 1 is a message)",
    noHeader.kind === "ok" && noHeader.chat.messages.length === 2
  );

  // ────────────────────────────────────────────────────────────────────────────
  section("Parser — hostile and malformed input");

  const corrupt = parseStChat(
    enc([JSON.stringify(HEADER), "{not json", JSON.stringify(msg()), "", "also{ not json"].join("\n")),
    "x.jsonl"
  );
  check(
    "corrupt lines are SKIPPED and COUNTED, not fatal",
    corrupt.kind === "ok" && corrupt.chat.messages.length === 1 && corrupt.chat.skippedLines === 2,
    corrupt.kind === "ok" ? `skipped=${corrupt.chat.skippedLines}` : corrupt.kind
  );

  const truncated = parseStChat(
    enc([JSON.stringify(HEADER), JSON.stringify(msg()), '{"mes":"cut off ha'].join("\n")),
    "x.jsonl"
  );
  check(
    "a truncated final line is skipped, the rest survives",
    truncated.kind === "ok" && truncated.chat.messages.length === 1 && truncated.chat.skippedLines === 1
  );

  check("an empty file is rejected", parseStChat(enc(""), "x.jsonl").kind === "not_jsonl");
  check("a non-JSON file is rejected, not best-efforted", parseStChat(enc("hello\nworld"), "x.jsonl").kind === "not_jsonl");
  check(
    "valid JSON with zero messages is an error, not an empty chat",
    parseStChat(jsonl(HEADER), "x.jsonl").kind === "no_messages"
  );

  const bom = parseStChat(enc("﻿" + [JSON.stringify(HEADER), JSON.stringify(msg())].join("\r\n")), "x.jsonl");
  check("BOM + CRLF are handled", bom.kind === "ok" && bom.chat.messages.length === 1);

  // Prototype pollution: JSON.parse creates an OWN "__proto__" key. Prove nothing leaks.
  const polluted = parseStChat(
    enc(
      [
        JSON.stringify(HEADER),
        '{"mes":"payload","is_user":false,"__proto__":{"polluted":"yes"},"constructor":{"x":1},"prototype":{"y":2}}',
      ].join("\n")
    ),
    "x.jsonl"
  );
  const proto = Object.prototype as unknown as Record<string, unknown>;
  check("__proto__ / constructor / prototype keys do not pollute", polluted.kind === "ok" && proto.polluted === undefined);
  check(
    "the message itself still imports",
    polluted.kind === "ok" && polluted.chat.messages[0]?.content === "payload"
  );
  if (polluted.kind === "ok") {
    const m0 = polluted.chat.messages[0] as unknown as Record<string, unknown>;
    check("no unknown keys survive onto the message object", m0 !== undefined && m0.polluted === undefined);
  }

  const deep = { ...msg(), extra: { a: { b: { c: { d: { e: { f: "deep" } } } } } } };
  const deepR = parseStChat(jsonl(HEADER, deep), "x.jsonl");
  check(
    "a deeply-nested `extra` is dropped and REPORTED (never silently lost)",
    deepR.kind === "ok" && deepR.chat.droppedExtras === true && !("extra" in (deepR.chat.messages[0] ?? {}))
  );

  // ────────────────────────────────────────────────────────────────────────────
  section("Parser — send_date, all three shapes ST has written");

  const dates = parseStChat(
    jsonl(
      HEADER,
      msg({ send_date: "2026-05-29T11:37:59.288Z" }),
      msg({ send_date: 1_700_000_000_000 }),
      msg({ send_date: 1_700_000_000 }),
      msg({ send_date: "May 5, 2024 1:23pm" }),
      msg({ send_date: "total garbage" }),
      msg({ send_date: undefined })
    ),
    "x.jsonl"
  );
  check("all six date forms parse", dates.kind === "ok" && dates.chat.messages.length === 6);
  if (dates.kind === "ok") {
    const ats = dates.chat.messages.map((m) => m.at);
    check("NO timestamp is ever NaN", ats.every((a) => Number.isFinite(a)), JSON.stringify(ats));
    check("ISO parses", ats[0] === Date.parse("2026-05-29T11:37:59.288Z"));
    check("epoch ms passes through", ats[1] === 1_700_000_000_000);
    check("epoch SECONDS is upscaled to ms", ats[2] === 1_700_000_000_000);
    // NB: Date.parse("May 5, 2024 1:23pm") is NaN — the meridiem is glued to the
    // minutes. Parsing it at all requires detaching it (see toEpochMs), which is why
    // the expectation is the SPACED form.
    check("the legacy human form parses (the one Date.parse alone returns NaN for)", ats[3] === Date.parse("May 5, 2024 1:23 pm"));
    check("garbage/missing dates synthesize forward, preserving order", (ats[4] ?? 0) > (ats[3] ?? 0) && (ats[5] ?? 0) > (ats[4] ?? 0));
  }

  // ────────────────────────────────────────────────────────────────────────────
  section("Parser — the swipe invariant (content === swipes[swipe_id])");

  const oor = parseStChat(
    jsonl(HEADER, msg({ mes: "ACTIVE", swipes: ["a", "b"], swipe_id: 99 })),
    "x.jsonl"
  );
  check(
    "an out-of-range swipe_id is clamped and `mes` wins",
    oor.kind === "ok" &&
      oor.chat.messages[0]?.swipe_id === 1 &&
      oor.chat.messages[0]?.swipes?.[1] === "ACTIVE" &&
      oor.chat.messages[0]?.content === "ACTIVE"
  );

  const disagree = parseStChat(
    jsonl(HEADER, msg({ mes: "TRUTH", swipes: ["wrong", "also wrong"], swipe_id: 0 })),
    "x.jsonl"
  );
  check(
    "swipes disagreeing with `mes` are REPAIRED around `mes`",
    disagree.kind === "ok" &&
      disagree.chat.messages[0]?.swipes?.[0] === "TRUTH" &&
      disagree.chat.messages[0]?.content === "TRUTH"
  );

  const single = parseStChat(jsonl(HEADER, msg({ mes: "x", swipes: ["x"], swipe_id: 0 })), "x.jsonl");
  check(
    "a degenerate 1-length swipes array is dropped (ST writes one per ordinary reply)",
    single.kind === "ok" && single.chat.messages[0]?.swipes === undefined
  );

  // ────────────────────────────────────────────────────────────────────────────
  section("Parser — is_system, unicode, group detection");

  const sys = parseStChat(jsonl(HEADER, msg({ is_system: true }), msg()), "x.jsonl");
  check(
    "is_system → hidden (kept out of the prompt, same as ST)",
    sys.kind === "ok" && sys.chat.messages[0]?.hidden === true && sys.chat.messages[1]?.hidden === false
  );

  const uni = parseStChat(
    jsonl(HEADER, msg({ mes: "emoji 🎭🔥 rtl مرحبا بالعالم cjk 日本語" })),
    "x.jsonl"
  );
  check("unicode / emoji / RTL survive intact", uni.kind === "ok" && uni.chat.messages[0]?.content.includes("🎭") === true);

  const group = parseStChat(
    jsonl(HEADER, msg({ name: "Debbie" }), msg({ name: "Tesla" }), msg({ name: "Rachel" })),
    "x.jsonl"
  );
  check("3+ distinct speakers → group chat, SKIPPED not flattened", group.kind === "group_chat");

  const twoWay = parseStChat(
    jsonl(HEADER, msg({ name: "Ann" }), msg({ name: "Bob" }), msg({ name: "Ann" })),
    "x.jsonl"
  );
  check("2 speakers who INTERLEAVE → group chat", twoWay.kind === "group_chat");

  // The false positive that a naive "≥2 distinct names" check would cause.
  const renamed = parseStChat(
    jsonl(HEADER, msg({ name: "OldName" }), msg({ name: "OldName" }), msg({ name: "NewName" }), msg({ name: "NewName" })),
    "x.jsonl"
  );
  check(
    "a RENAMED character (contiguous blocks) is NOT a group chat — it imports",
    renamed.kind === "ok",
    renamed.kind
  );

  const groupFlag = parseStChat(jsonl({ ...HEADER, is_group: true }, msg()), "x.jsonl");
  check("an explicit is_group header wins regardless of speakers", groupFlag.kind === "group_chat");

  // ────────────────────────────────────────────────────────────────────────────
  section("Parser — caps");

  const many = parseStChat(jsonl(HEADER, ...Array.from({ length: 10_000 }, () => msg())), "x.jsonl");
  check("a 10k-message file imports (under the cap)", many.kind === "ok" && many.chat.messages.length === 10_000);

  const huge = parseStChat(jsonl(HEADER, msg({ mes: "x".repeat(100_001) })), "x.jsonl");
  check("an over-long message body is REJECTED, not truncated", huge.kind === "too_large");

  const manySwipes = parseStChat(
    jsonl(HEADER, msg({ swipes: Array.from({ length: 65 }, (_, i) => `s${i}`), swipe_id: 0 })),
    "x.jsonl"
  );
  check("too many swipes on one message is rejected", manySwipes.kind === "too_large");

  // ────────────────────────────────────────────────────────────────────────────
  section("Filenames — untrusted, and header-injection proof");

  check(
    "path separators are stripped from a title",
    titleFromFilename("../../etc/passwd.jsonl") === "passwd"
  );
  check(
    "control chars + bidi overrides are stripped",
    titleFromFilename("evil‮txt.jsonl ") === "eviltxt"
  );
  const injected = stChatExportFilename('a"; rm -rf /\r\nX-Evil: 1', "2026-07-13T00:00:00.000Z");
  check(
    "a hostile chat title cannot inject a Content-Disposition header",
    !/[\r\n";]/.test(injected) && injected.endsWith(".jsonl"),
    injected
  );
  // An allowlist, so anything outside [a-z0-9_-] becomes a separator — including the
  // accented letters and the emoji. The property that matters is what CANNOT survive.
  const slugged = slugForFilename("Ünïcode 🎭 <script>alert(1)</script>");
  check("slugForFilename is an allowlist (nothing outside [a-z0-9_-] survives)", /^[a-z0-9_-]*$/.test(slugged), slugged);

  // ────────────────────────────────────────────────────────────────────────────
  section("Caps — the platform ceiling (drift guard)");

  // next.config.mjs can't import TypeScript, so the body limit is mirrored there by
  // hand. If someone changes one and not the other, chat import silently starts
  // truncating uploads again — which is exactly how this was found. Fail loudly.
  const limits = await import("../src/lib/chat-import/limits.ts");
  const nextConfig = readFileSync("next.config.mjs", "utf8");
  // `proxyClientMaxBodySize` since Next 16 renamed it — this regex still said
  // `middlewareClientMaxBodySize`, so it matched nothing and the check had been
  // failing on `undefined` rather than on real drift. (`npm run test:body-ceiling`
  // is the stronger guard: it validates the key against Next's own config schema,
  // so the NEXT rename trips there instead of rotting the same way.)
  const configured = /proxyClientMaxBodySize:\s*["']([^"']+)["']/.exec(nextConfig)?.[1];
  check(
    "next.config.mjs proxyClientMaxBodySize matches MAX_REQUEST_BODY_CONFIG",
    configured === limits.MAX_REQUEST_BODY_CONFIG,
    `next.config=${configured} limits=${limits.MAX_REQUEST_BODY_CONFIG}`
  );
  check(
    "the per-request total cap fits UNDER the platform body ceiling",
    limits.MAX_TOTAL_BYTES < limits.MAX_REQUEST_BODY_BYTES,
    `${limits.MAX_TOTAL_BYTES} vs ${limits.MAX_REQUEST_BODY_BYTES}`
  );
  check(
    "a single file cap fits under the per-request total",
    limits.MAX_FILE_BYTES <= limits.MAX_TOTAL_BYTES
  );
  check(
    "the largest real ST chat measured (4.3 MB) is comfortably importable",
    4.3 * 1024 * 1024 < limits.MAX_FILE_BYTES
  );

  // ────────────────────────────────────────────────────────────────────────────
  section("Round-trip — ST → Char → ST");

  const original = jsonl(
    HEADER,
    msg({ mes: "Greeting." }),
    msg({ name: "Navid", is_user: true, mes: "Hi." }),
    msg({ mes: "ACTIVE", swipes: ["first", "ACTIVE", "third"], swipe_id: 1 }),
    msg({ mes: "hidden one", is_system: true })
  );
  const rt1 = parseStChat(original, "Akiko.jsonl");
  if (rt1.kind !== "ok") {
    check("round-trip: first parse", false, rt1.kind);
  } else {
    const exported = toStJsonl(rt1.chat.messages, {
      characterName: "Akiko",
      userName: "Navid",
      authorsNote: rt1.chat.authorsNote,
      createdAt: rt1.chat.firstAt,
    });
    const rt2 = parseStChat(enc(exported), "Akiko.jsonl");
    check("round-trip: the export re-parses", rt2.kind === "ok");
    if (rt2.kind === "ok") {
      const a = rt1.chat.messages;
      const b = rt2.chat.messages;
      check("round-trip: message count", a.length === b.length);
      check("round-trip: roles + order", a.every((m, i) => m.role === b[i]?.role));
      check("round-trip: content", a.every((m, i) => m.content === b[i]?.content));
      check("round-trip: hidden preserved", a.every((m, i) => m.hidden === b[i]?.hidden));
      check("round-trip: swipes + swipe_id preserved", JSON.stringify(a.map((m) => [m.swipes, m.swipe_id])) === JSON.stringify(b.map((m) => [m.swipes, m.swipe_id])));
      check("round-trip: timestamps preserved", a.every((m, i) => m.at === b[i]?.at));
      check("round-trip: author's note preserved", rt1.chat.authorsNote === rt2.chat.authorsNote);
    }
    // The ST import handler's actual gate (src/endpoints/chats.js): line 1 must be
    // JSON carrying user_name | name | chat_metadata.
    const header = JSON.parse(exported.split("\n")[0] ?? "{}");
    check(
      "export satisfies ST's own import gate (user_name | name | chat_metadata)",
      header.user_name !== undefined || header.name !== undefined || header.chat_metadata !== undefined
    );
    check(
      "export omits chat_metadata.integrity (ST would throw IntegrityMismatchError on save)",
      header.chat_metadata?.integrity === undefined
    );
    check(
      "export carries NO admin/billing fields",
      !/generations|promptTokens|totalTokens|costUsd|exportedBy|"model"|provider/.test(exported)
    );
  }

  // ────────────────────────────────────────────────────────────────────────────
  if (!process.env.DATABASE_URL) {
    console.log("\n  \x1b[33m⊘ SKIP\x1b[0m DB tests — DATABASE_URL not set");
    return report();
  }

  const cstore = await import("../src/lib/characters/character-store.ts");
  const { createImportedChat, readChatById, readImportedHashes, deleteChat, resolveChatRef } = await import("../src/lib/chat/chats.ts");
  const { commitFiles, analyzeFiles, sha256 } = await import("../src/lib/chat-import/commit.ts");
  const { enqueueMemoryJob, leaseNextJob, readJobsForChat } = await import("../src/lib/memory/memory-jobs.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  await wipeUsers(pgPool, [USER_A, USER_B]);

  // Give each user a character to import into.
  const cardA = await cstore.putCard({ name: "Akiko", description: "d" }, null, Date.now(), null);
  // Two id spaces (§10 A2): `commitFiles` speaks REFS on its wire — that is the
  // ownership gate — while readChatById and the job queue stay on uuids.
  const { id: lineageA, shortId: refA } = await cstore.createLineage(USER_A, cardA, "imported", Date.now());
  const cardB = await cstore.putCard({ name: "Bee", description: "d" }, null, Date.now(), null);
  const { id: lineageB, shortId: refB } = await cstore.createLineage(USER_B, cardB, "imported", Date.now());

  section("Storage — the contract");

  const file = {
    filename: "Akiko - chat.jsonl",
    bytes: jsonl(
      HEADER,
      msg({ mes: "Greeting." }),
      msg({ name: "Navid", is_user: true, mes: "Hi." }),
      msg({ mes: "B", swipes: ["A", "B"], swipe_id: 1 }),
      msg({ mes: "sys", is_system: true })
    ),
  };
  const [committed] = await commitFiles(USER_A, [file], [{ sha256: sha256(file.bytes), characterRef: refA }]);
  check("commit succeeds", committed?.ok === true, committed && !committed.ok ? committed.error : "");

  const chatId = committed?.ok ? (await resolveChatRef(USER_A, committed.chatRef))?.id ?? "" : "";
  const stored = chatId ? await readChatById(USER_A, chatId) : null;
  check("the chat is readable back", stored !== null);
  if (stored) {
    check("no opener was seeded — line 1 of the file IS the greeting", stored.messages.length === 4 && stored.messages[0]?.content === "Greeting.");
    check("pinned to the lineage's current snapshot", stored.characterId === cardA && stored.lineageId === lineageA);
    check("hidden preserved", stored.messages[3]?.hidden === true);
    check(
      "swipe invariant holds in the DB: content === swipes[swipe_id]",
      stored.messages[2]?.content === "B" && stored.messages[2]?.swipes?.[stored.messages[2]?.swipe_id ?? 0] === "B"
    );
    check("author's note imported", stored.authorsNote === "Stay in character.");
    check("version starts at 0 (CAS intact)", stored.version === 0);
    check(
      "METERED memory pointers land at the END (no silent bill on the next reply)",
      stored.summarisedThrough === 4 && stored.extractedThrough === 4
    );
    check(
      "vector pointer is 0 — it is backfilled by the queued worker (local + free)",
      stored.vectorIndexedThrough === 0
    );

    const { rows } = await pgPool.query<{ seq: number }>(
      "SELECT seq FROM chat_message WHERE chat_id = $1 ORDER BY seq",
      [chatId]
    );
    check(
      "seq is DENSE from 0",
      rows.length === 4 && rows.every((r, i) => r.seq === i),
      rows.map((r) => r.seq).join(",")
    );
  }

  const jobs = await readJobsForChat(USER_A, chatId);
  check(
    "a vector backfill job was QUEUED (not run inline)",
    jobs.some((j) => j.kind === "vector_backfill" && j.status === "queued")
  );

  section("Idempotency");

  const again = await commitFiles(USER_A, [file], [{ sha256: sha256(file.bytes), characterRef: refA }]);
  check("re-dropping the SAME file is refused as a duplicate", again[0]?.ok === false);
  const { rows: countRows } = await pgPool.query<{ n: string }>(
    "SELECT COUNT(*)::text AS n FROM chat WHERE user_id = $1",
    [USER_A]
  );
  check("…and no second chat was created", countRows[0]?.n === "1", `chats=${countRows[0]?.n}`);

  const hashes = await readImportedHashes(USER_A);
  check("the file shows as already-imported in analyze", hashes.has(sha256(file.bytes)));
  const analyzed = await analyzeFiles(USER_A, [file], hashes);
  check("…and the review screen says so", analyzed.files[0]?.reason === "duplicate");

  section("Idempotency — after a (soft) delete");

  await deleteChat(USER_A, chatId);
  const afterDelete = await readImportedHashes(USER_A);
  check("a soft-deleted import releases its hash", !afterDelete.has(sha256(file.bytes)));
  const reimport = await commitFiles(USER_A, [file], [{ sha256: sha256(file.bytes), characterRef: refA }]);
  check(
    "…so the user can re-import a chat they deleted (not blocked forever)",
    reimport[0]?.ok === true,
    reimport[0] && !reimport[0].ok ? reimport[0].error : ""
  );

  section("🔒 Security — cross-user isolation");

  // B tries to import a chat INTO A's character.
  const bIntoA = await commitFiles(USER_B, [file], [{ sha256: sha256(file.bytes), characterRef: refA }]);
  check(
    "user B CANNOT import into user A's lineage (forged character ref → not found)",
    bIntoA[0]?.ok === false,
    bIntoA[0]?.ok ? "IMPORTED! IDOR!" : ""
  );
  const { rows: aChats } = await pgPool.query<{ n: string }>(
    "SELECT COUNT(*)::text AS n FROM chat WHERE user_id = $1",
    [USER_B]
  );
  check("…and nothing was written for B either", aChats[0]?.n === "0", `chats=${aChats[0]?.n}`);

  // B's own import works — proving the refusal above is about ownership, not a bug.
  const bOwn = await commitFiles(USER_B, [file], [{ sha256: sha256(file.bytes), characterRef: refB }]);
  check("user B CAN import into their OWN lineage", bOwn[0]?.ok === true);

  // A cannot read B's chat.
  const bChatId = bOwn[0]?.ok ? (await resolveChatRef(USER_B, bOwn[0].chatRef))?.id ?? "" : "";
  check("user A cannot read user B's chat (data-layer scoping → null)", (await readChatById(USER_A, bChatId)) === null);
  check("user B can read their own", (await readChatById(USER_B, bChatId)) !== null);

  // The two users importing the SAME bytes must both succeed — the unique index is
  // per-user, not global.
  check("the same file imported by two different users is not a 'duplicate'", bOwn[0]?.ok === true);

  const bJobs = await readJobsForChat(USER_A, bChatId);
  check("user A cannot see user B's memory jobs", bJobs.length === 0);

  section("Security — the analyze/commit swap guard");

  const other = { filename: "other.jsonl", bytes: jsonl(HEADER, msg({ mes: "different bytes" })) };
  // Commit the reviewed digest, but send DIFFERENT bytes.
  const swapped = await commitFiles(USER_A, [other], [{ sha256: sha256(file.bytes), characterRef: refA }]);
  check(
    "bytes that don't match the reviewed digest are REFUSED (no swap between review and commit)",
    swapped[0]?.ok === false
  );

  section("Memory jobs — the queue");

  const liveChat = reimport[0]?.ok ? (await resolveChatRef(USER_A, reimport[0].chatRef))?.id ?? "" : "";
  await enqueueMemoryJob(USER_A, liveChat, "memory_backfill");
  await enqueueMemoryJob(USER_A, liveChat, "memory_backfill"); // double-click
  const { rows: jobRows } = await pgPool.query<{ n: string }>(
    "SELECT COUNT(*)::text AS n FROM chat_memory_job WHERE chat_id = $1 AND kind = 'memory_backfill' AND status IN ('queued','running')",
    [liveChat]
  );
  check("enqueue is idempotent — a double-click cannot queue (or bill) twice", jobRows[0]?.n === "1", `jobs=${jobRows[0]?.n}`);

  const leased = await leaseNextJob();
  check("a job can be leased", leased !== null);
  check("…and is marked running (so another replica skips it)", leased?.status === "running");

  await wipeUsers(pgPool, [USER_A, USER_B]);
  await pgPool.end().catch(() => {});
  report();
}

function report() {
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m\n`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
