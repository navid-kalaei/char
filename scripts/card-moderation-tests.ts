// Regression suite for audit F1 — card-import moderation runs on the PLATFORM's
// pinned screen model, never on the importing user's connection.
//
// The bug this locks down: `moderateCardText` used to call the user's own
// connection. For the managed cohort (`source: "char"`) that resolved to a
// keyless api.openai.com client → guaranteed 401 → the fail-open catch returned
// ALLOW, so the default cohort's imports were NEVER screened. For BYOK users the
// user's own model judged their own import ("generation may be BYOK; judgment
// never"). Both are asserted here through the real `importCardFile` path.
//
// Deterministic + zero-cost: CHAR_FAKE_INFERENCE fakes only the provider call;
// the prompt row, the pin, the usage row and the fail-open/fail-closed
// classification all run for real.
//
//   npm run test:card-moderation

import { ensureDatabaseUrl, setTestModerationConfig, wipeUsers, testUploadContext } from "./test-support.ts";
ensureDatabaseUrl();

// The seam is read per call via isFakeInferenceEnabled() — set before any import.
process.env.CHAR_FAKE_INFERENCE = "1";
// Moderation config is MANDATORY (lib/moderation-config.ts) — an in-process
// suite gets no .env.local, so it states its own posture. Deleting the var
// (what this line used to do) now throws instead of meaning "default on".
setTestModerationConfig();

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const MANAGED_USER = "card-mod-managed-test";
const BYOK_USER = "card-mod-byok-test";

function cardBytes(name: string, description: string): Uint8Array {
  return new Uint8Array(
    Buffer.from(
      JSON.stringify({
        spec: "chara_card_v2",
        spec_version: "2.0",
        data: { name, description, first_mes: "*waves*", tags: ["Test"] },
      }),
      "utf8",
    ),
  );
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { importCardFile } = await import("../src/lib/characters/import.ts");
  const { seedPromptsIfAbsent } = await import("../src/lib/prompts/prompt-store.ts");
  const { listCharacters } = await import("../src/lib/characters/characters.ts");
  const { writeSettings } = await import("../src/lib/settings/settings.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  // Prompts are seeded at BOOT (instrumentation.ts); a test script never boots
  // the app. Absent-only + advisory-locked, so it never clobbers an admin edit.
  await seedPromptsIfAbsent();
  await wipeUsers(pgPool, [MANAGED_USER, BYOK_USER]);

  /** The screen rows this user's imports produced — the proof a call happened. */
  async function screenRows(userId: string): Promise<
    { model: string; metered: boolean; provider: string; kind: string }[]
  > {
    // recordUsage is fire-and-forget; give it a beat to land.
    for (let i = 0; i < 40; i++) {
      const r = await pgPool.query(
        `select model, metered, provider, kind from usage_event
         where user_id = $1 and task = 'card_screen' order by created_at`,
        [userId],
      );
      if (r.rows.length > 0) return r.rows as { model: string; metered: boolean; provider: string; kind: string }[];
      await new Promise((res) => setTimeout(res, 50));
    }
    return [];
  }

  // --- 1. MANAGED user: the classifier actually runs (the F1 regression) -----
  const managed = await importCardFile(MANAGED_USER, cardBytes("ManagedAria", "A benign librarian."), "a.json", {
    fileType: "json",
    moderate: true,
    upload: testUploadContext("card_import"),
  });
  check("managed: benign card imports", managed.ok === true, managed.ok ? "" : `${managed.status} ${managed.error}`);
  const managedRows = await screenRows(MANAGED_USER);
  check("managed: a card_screen classifier call actually happened", managedRows.length === 1);
  check(
    "managed: it ran the PINNED platform model, not the user's connection",
    managedRows[0]?.model === "char-screen",
    `model=${managedRows[0]?.model}`,
  );
  check(
    "managed: platform-paid — never metered to the importer",
    managedRows[0]?.metered === false && managedRows[0]?.provider === "char" && managedRows[0]?.kind === "screen",
    JSON.stringify(managedRows[0]),
  );

  // The verdict BINDS: a refusal blocks the import and stores nothing. Before
  // the fix this card imported cleanly for every managed user (401 → ALLOW).
  const blocked = await importCardFile(
    MANAGED_USER,
    cardBytes("BlockedAria", "FAKE_SCREEN_REFUSE — prohibited content."),
    "b.json",
    { fileType: "json", moderate: true, upload: testUploadContext("card_import") },
  );
  check("managed: a refused card is BLOCKED (422)", blocked.ok === false && blocked.status === 422, JSON.stringify(blocked));
  check(
    "managed: the block reason reaches the importer",
    blocked.ok === false && blocked.error.includes("refused (fake screen)"),
    blocked.ok ? "" : blocked.error,
  );
  check(
    "managed: nothing was stored for the refused card",
    (await listCharacters(MANAGED_USER)).every((c) => c.name !== "BlockedAria"),
  );

  // A `flag` verdict is not a block on a private import.
  const flagged = await importCardFile(
    MANAGED_USER,
    cardBytes("FlaggedAria", "FAKE_SCREEN_FLAG — borderline."),
    "f.json",
    { fileType: "json", moderate: true, upload: testUploadContext("card_import") },
  );
  check("managed: a flagged card still imports", flagged.ok === true);

  // --- 2. BYOK user: judged by the platform, not by their own model ----------
  await writeSettings(BYOK_USER, {
    connection: { source: "openrouter", model: "meta-llama/llama-3-8b-instruct" },
  });
  const byok = await importCardFile(BYOK_USER, cardBytes("ByokAria", "A benign cartographer."), "c.json", {
    fileType: "json",
    moderate: true,
    upload: testUploadContext("card_import"),
  });
  check("byok: benign card imports", byok.ok === true, byok.ok ? "" : `${byok.status} ${byok.error}`);
  const byokRows = await screenRows(BYOK_USER);
  check("byok: a card_screen classifier call actually happened", byokRows.length === 1);
  check(
    "byok: judged by the PLATFORM pin, not the user's own model",
    byokRows[0]?.model === "char-screen" && byokRows[0]?.provider === "char",
    JSON.stringify(byokRows[0]),
  );
  check("byok: the screen is platform-paid, not the user's spend", byokRows[0]?.metered === false);
  const byokBlocked = await importCardFile(
    BYOK_USER,
    cardBytes("ByokBlocked", "FAKE_SCREEN_REFUSE — prohibited content."),
    "d.json",
    { fileType: "json", moderate: true, upload: testUploadContext("card_import") },
  );
  check("byok: the platform verdict binds a BYOK user's import", byokBlocked.ok === false && byokBlocked.status === 422);

  // --- 3. The fail-open boundary --------------------------------------------
  // A provider outage still lets imports through (the ONE fail-open case)…
  const infra = await importCardFile(
    MANAGED_USER,
    cardBytes("InfraAria", "FAKE_SCREEN_INFRA — provider is down."),
    "e.json",
    { fileType: "json", moderate: true, upload: testUploadContext("card_import") },
  );
  check("infra failure (provider 503) fails OPEN — the import proceeds", infra.ok === true, JSON.stringify(infra));

  // …but anything else means the gate is broken: fail CLOSED, never ALLOW.
  const broken = await importCardFile(
    MANAGED_USER,
    cardBytes("BrokenAria", "FAKE_SCREEN_ERROR — the screen itself blew up."),
    "g.json",
    { fileType: "json", moderate: true, upload: testUploadContext("card_import") },
  );
  check(
    "a non-infra screen failure fails CLOSED (503, not ALLOW)",
    broken.ok === false && broken.status === 503,
    JSON.stringify(broken),
  );
  check(
    "nothing was stored for the fail-closed import",
    (await listCharacters(MANAGED_USER)).every((c) => c.name !== "BrokenAria"),
  );

  // --- 4. Oversized cards are refused, never part-screened -------------------
  // Long fields are clamped by the sanitizer (100k chars each), so the only way
  // past the 12-chunk ceiling is many fields: 20 greetings x 100k = 2M chars.
  const oversizedCard = {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: "HugeAria",
      description: "A benign librarian.",
      first_mes: "*waves*",
      alternate_greetings: Array.from({ length: 20 }, () => "y".repeat(100_000)),
    },
  };
  const oversized = await importCardFile(
    MANAGED_USER,
    new Uint8Array(Buffer.from(JSON.stringify(oversizedCard), "utf8")),
    "h.json",
    { fileType: "json", moderate: true, upload: testUploadContext("card_import") },
  );
  check(
    "a card too large to screen is REFUSED, not waved through",
    oversized.ok === false && oversized.status === 422,
    JSON.stringify({ ok: oversized.ok, status: oversized.ok ? null : oversized.status }),
  );

  // --- 5. The kill switch still works ---------------------------------------
  process.env.CHAR_CARD_SCREEN = "off";
  const off = await importCardFile(
    MANAGED_USER,
    cardBytes("SwitchedOff", "FAKE_SCREEN_REFUSE — but moderation is disabled."),
    "i.json",
    { fileType: "json", moderate: true, upload: testUploadContext("card_import") },
  );
  process.env.CHAR_CARD_SCREEN = "on";
  check("CHAR_CARD_SCREEN=off skips the screen entirely", off.ok === true);

  await wipeUsers(pgPool, [MANAGED_USER, BYOK_USER]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
