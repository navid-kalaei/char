// Drift guard for the age-bucket SQL shared by the two demographics surfaces:
// the /admin/analytics per-character grid (demographicsPerCharacter) and a
// character's audience breakdown (characterDetail().audience). Both bucket the
// user's stored ISO birthdate, and until this suite existed they did it with two
// SEPARATE copies of the CASE expression — so one could silently drift (a moved
// boundary, a renamed label) and put the SAME user in two different buckets
// across two admin views, with nothing failing. They now share the single
// ageCase() fragment; this test is what keeps them sharing it.
//
// It seeds one user per interesting age (both sides of every boundary, plus a
// malformed and a NULL birthdate) with one usage_event row each on a private
// character, then asserts BOTH surfaces report the same bucket for that user AND
// that the bucket is the expected one — so a both-copies-wrong regression fails
// too, not just a divergence.
//
//   npm run test:analytics-demographics

import { ensureDatabaseUrl } from "./test-support.ts";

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

const CHAR_ID = "char-demoparity";
const CHAR_NAME = "Demo Parity";

/** An ISO birthdate that is `years` old today, plus a day of slack so the age
 * never lands exactly on a boundary that a timezone skew could flip. */
function birthdateAgedYears(years: number): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// One seeded user per case. `birthdate: null` and the malformed string are the
// two ways the CASE falls through to 'unknown'. Ages sit on BOTH sides of every
// boundary (17/18, 24/25, 34/35, 44/45) so a moved boundary cannot pass.
const CASES: { id: string; gender: string | null; birthdate: string | null; bucket: string }[] = [
  { id: "demoParity01", gender: "female", birthdate: birthdateAgedYears(16), bucket: "<18" },
  { id: "demoParity02", gender: "female", birthdate: birthdateAgedYears(18), bucket: "18-24" },
  { id: "demoParity03", gender: "male", birthdate: birthdateAgedYears(24), bucket: "18-24" },
  { id: "demoParity04", gender: "male", birthdate: birthdateAgedYears(25), bucket: "25-34" },
  { id: "demoParity05", gender: "female", birthdate: birthdateAgedYears(34), bucket: "25-34" },
  { id: "demoParity06", gender: "nonbinary", birthdate: birthdateAgedYears(35), bucket: "35-44" },
  { id: "demoParity07", gender: "nonbinary", birthdate: birthdateAgedYears(44), bucket: "35-44" },
  { id: "demoParity08", gender: "male", birthdate: birthdateAgedYears(45), bucket: "45+" },
  { id: "demoParity09", gender: "female", birthdate: birthdateAgedYears(70), bucket: "45+" },
  // Malformed → 'unknown' (must NOT parse as a date and must NOT throw).
  { id: "demoParity10", gender: "male", birthdate: "1990-1-1", bucket: "unknown" },
  { id: "demoParity11", gender: "male", birthdate: "not-a-date", bucket: "unknown" },
  // Never onboarded: NULL birthdate AND NULL gender → 'unknown' on both axes.
  { id: "demoParity12", gender: null, birthdate: null, bucket: "unknown" },
];

/** gender as the SQL coalesce reports it (NULL / '' → 'unknown'). */
function expectedGender(g: string | null): string {
  return g ? g : "unknown";
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const A = await import("../src/lib/analytics/admin-analytics.ts");
  const { newPublicId } = await import("../src/lib/short-id.ts");

  const ids = CASES.map((c) => c.id);
  const cleanup = async () => {
    await pgPool.query(`DELETE FROM usage_event WHERE user_id = ANY($1)`, [ids]);
    await pgPool.query(`DELETE FROM "user" WHERE id = ANY($1)`, [ids]);
  };
  await cleanup();

  for (const c of CASES) {
    await pgPool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", birthdate, gender, short_id)
       VALUES ($1, $1, $2, true, $3, $4, $5)`,
      [c.id, `${c.id}@parity.test`, c.birthdate, c.gender, newPublicId()]
    );
    // One inference on the private character — enough for both surfaces to see
    // this user as part of that character's audience.
    await pgPool.query(
      `INSERT INTO usage_event
         (id, user_id, kind, provider, model, chat_id, character_id, character_name,
          prompt_tokens, completion_tokens, total_tokens, token_source, cost_usd)
       VALUES (gen_random_uuid(), $1, 'chat', 'test', 'parity-model', $2, $3, $4, 10, 5, 15, 'estimated', 0)`,
      [c.id, `chat-${c.id}`, CHAR_ID, CHAR_NAME]
    );
  }

  console.log("\nAge-bucket parity: demographicsPerCharacter vs characterDetail().audience");

  const range = { from: null, to: null };
  const grid = (await A.demographicsPerCharacter(range)).filter((x) => x.character === CHAR_NAME);
  const detail = await A.characterDetail(range, CHAR_NAME);

  check("characterDetail resolves the seeded character", detail !== null);
  if (!detail) {
    await cleanup();
    await pgPool.end().catch(() => {});
    console.log(`\n\x1b[31m=== ${pass} passed, ${fail} failed ===\x1b[0m`);
    process.exit(1);
  }

  // ── 1. Each seeded user's bucket is the EXPECTED one, on both surfaces ──────
  // A (gender, bucket) cell holds exactly the users we seeded into it, so the
  // per-case expectation is checked through the cell's user count.
  const cellKey = (gender: string, bucket: string) => `${gender}|${bucket}`;
  const tally = (rows: { gender: string; ageBucket: string; users: number }[]) => {
    const m = new Map<string, number>();
    for (const x of rows) m.set(cellKey(x.gender, x.ageBucket), x.users);
    return m;
  };
  const expected = new Map<string, number>();
  for (const c of CASES) {
    const k = cellKey(expectedGender(c.gender), c.bucket);
    expected.set(k, (expected.get(k) ?? 0) + 1);
  }

  const gridCells = tally(grid);
  const audienceCells = tally(detail.audience);

  for (const [k, n] of expected) {
    check(
      `grid cell ${k} = ${n} user(s)`,
      gridCells.get(k) === n,
      `got ${gridCells.get(k) ?? "absent"}`
    );
    check(
      `audience cell ${k} = ${n} user(s)`,
      audienceCells.get(k) === n,
      `got ${audienceCells.get(k) ?? "absent"}`
    );
  }

  // ── 2. The two surfaces AGREE, cell for cell (the actual drift guard) ───────
  // Not just "each is individually right": the same (gender, bucket) key set,
  // with the same counts. A boundary moved in one copy only shows up here.
  const norm = (m: Map<string, number>) =>
    [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(", ");
  check(
    "the two surfaces report an IDENTICAL (gender, ageBucket, users) set",
    norm(gridCells) === norm(audienceCells),
    `grid[${norm(gridCells)}] vs audience[${norm(audienceCells)}]`
  );

  // Every seeded user is accounted for exactly once on each surface (no user
  // silently dropped by a birthdate the CASE fails to classify).
  const total = (m: Map<string, number>) => [...m.values()].reduce((s, n) => s + n, 0);
  check(`grid counts all ${CASES.length} seeded users`, total(gridCells) === CASES.length, `got ${total(gridCells)}`);
  check(
    `audience counts all ${CASES.length} seeded users`,
    total(audienceCells) === CASES.length,
    `got ${total(audienceCells)}`
  );

  await cleanup();
  await pgPool.end().catch(() => {});

  console.log(
    fail === 0
      ? `\n\x1b[32m=== ${pass} passed, 0 failed ===\x1b[0m`
      : `\n\x1b[31m=== ${pass} passed, ${fail} failed ===\x1b[0m`
  );
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
