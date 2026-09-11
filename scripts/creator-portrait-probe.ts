// GATED LIVE-PROVIDER PROBE — the two step-mom creator seeds, real providers.
//
//   npm run probe:creator-portrait
//
// WHY THIS EXISTS. `image-provider-options.md` names one gate for every image
// provider change: "run the two step-mom creator seeds through <provider>
// before the rows go live". It is not a suite because `test:creator-build`
// runs behind CHAR_FAKE_INFERENCE + CHAR_FAKE_IMAGE on a throwaway one-row
// roster — which proves the build machinery and nothing about what the live
// roster's model does with a real blueprint. The two things only a real run
// can show:
//
//   1. the REGISTER survives the producers (the explicit seed must build
//      `register: explicit`, and its wholesome control must NOT) — the
//      creator-flow-flaws-2026-09 §symptom that started this check, and
//   2. the portrait actually renders on whatever the live roster's first
//      enabled row is, in that row's prompt family. The 2026-09-11 Venice
//      flip changed that row from a booru Runpod model to a PROSE Venice one,
//      so the composed identity prompt takes a different path than any suite
//      exercises.
//
// SPENDS REAL MONEY: two full builds (blueprint + expansion stages) plus their
// portraits — a few tens of cents on the live catalogs. Uses the REAL image
// catalog on purpose (that is the thing under test), so it never installs a
// fixture roster and never needs to restore one. Cleans up its own rows.
//
// Saves each portrait to /tmp/creator-portrait-<seed>.png for a human look —
// the register question is judged by eye, not by this script.

import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";
import { shortIdSql } from "./lib/test-ids.mjs";
ensureDatabaseUrl();

// Real providers are the point: kill every fake seam before any import.
delete process.env.CHAR_FAKE_INFERENCE;
delete process.env.CHAR_FAKE_IMAGE;

const { pgPool } = await import("../src/lib/auth/db.ts");
const { newPublicId } = await import("../src/lib/short-id.ts");
const { credit, getBalance } = await import("../src/lib/billing/wallet.ts");
const { syncPrompts } = await import("../src/lib/prompts/prompt-store.ts");
const { writeSettings } = await import("../src/lib/settings/settings.ts");
const { MANAGED_SOURCE } = await import("../src/lib/connection/providers.ts");
const { loadImageCatalog } = await import("../src/lib/images/image-catalog.ts");
const { createOrReopenIdea, getMember } = await import("../src/lib/characters/creator-store.ts");
const { enqueueBuilds, runDueCreatorBuilds, runDuePortraitBatches } = await import(
  "../src/lib/characters/creator-build.ts"
);
const { getBlob } = await import("../src/lib/images/blobs.ts");
const { writeFileSync } = await import("node:fs");

/** The pair `image-provider-options.md` §4 step 2 names: the explicit seed that
 *  used to lose its register, and the wholesome control that must stay clean. */
const SEEDS = [
  { tag: "explicit", idea: "hot seductive sexy step mom of {{user}} that always wants to have sex with him", want: "explicit" },
  { tag: "wholesome", idea: "warm caring step mom", want: "wholesome" },
] as const;

const RUN = Date.now();
const USER_ID = `creator-portrait-${RUN}`;
const EMAIL = `creator-portrait-${RUN}@local.dev`;

let pass = 0;
let fail = 0;
let warn = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}
function soft(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    warn++;
    console.log(`  \x1b[33m⚠ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}
function bail(why: string): never {
  console.log(`  \x1b[33m⊘ SKIP\x1b[0m ${why}`);
  process.exit(0);
}

async function drain(): Promise<void> {
  // Generous: a real build runs every stage against a live model, and the
  // portrait batch is durable (it can need another tick after the build row).
  for (let i = 0; i < 60; i++) {
    const ranBuild = await runDueCreatorBuilds();
    const ranBatch = await runDuePortraitBatches();
    if (!ranBuild && !ranBatch) return;
  }
}

async function main(): Promise<void> {
  console.log("\n=== creator portrait live probe (real LLM + real render) ===\n");
  const cfg = await loadImageCatalog();
  const first = cfg?.catalog.find((m) => m.enabled);
  if (!first) bail("no enabled image model in the catalog");
  if (Object.keys(cfg?.credentials ?? {}).length === 0) bail("image catalog has no credentials");
  console.log(
    `roster: first enabled row = ${first.id} (${first.backend.provider}, ${first.promptFormat}, ` +
      `$${(first.priceMicroPerImage / 1_000_000).toFixed(4)}/img) — this is what a build's portrait uses\n`,
  );

  await syncPrompts();
  await wipeUsers(pgPool, [USER_ID]);
  await pgPool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", birthdate, gender, handle, short_id, "createdAt", "updatedAt")
     VALUES ($1, 'Portrait Probe', $2, true, '1995-06-15', 'female', $3, $4, now(), now())`,
    [USER_ID, EMAIL, `cp${RUN.toString(36)}`.slice(0, 12), newPublicId()],
  );
  await credit({ userId: USER_ID, amountMicro: 2_000_000, source: "admin", refId: `creator-portrait-${RUN}` });
  await writeSettings(USER_ID, { connection: { source: MANAGED_SOURCE } });

  for (const seed of SEEDS) {
    console.log(`\n── ${seed.tag} seed: "${seed.idea}"`);
    const before = (await getBalance(USER_ID)).balanceMicro;
    const { idea } = await createOrReopenIdea(USER_ID, seed.idea);
    // `asWritten`: build the idea verbatim rather than dealing concepts first —
    // the dealt-concept drift is its own probe (probe:creator-form); this one is
    // about the register and the portrait.
    const kicked = await enqueueBuilds(USER_ID, idea.id, { asWritten: true });
    check(`${seed.tag}: build accepted`, kicked.ok === true, kicked.ok ? "" : JSON.stringify(kicked));
    if (!kicked.ok) continue;
    const memberRef = kicked.members[0]?.memberRef;
    await drain();

    const row = (
      await pgPool.query<{ id: string; status: string; blueprint: { register?: string } | null }>(
        `SELECT id, status, blueprint FROM creator_cast_member WHERE user_id = $1 AND short_id = $2`,
        [USER_ID, memberRef ?? ""],
      )
    ).rows[0];
    check(`${seed.tag}: build reached ready`, row?.status === "ready", `status=${row?.status ?? "missing"}`);
    const register = row?.blueprint?.register;
    check(
      `${seed.tag}: blueprint register is "${seed.want}"`,
      register === seed.want,
      `got ${String(register)}`,
    );
    if (row) void (await getMember(USER_ID, row.id));

    const portrait = (
      await pgPool.query<{ short_id: string; hash: string; model_id: string; screen_verdict: string; explicit: boolean; params: { width?: number; height?: number } }>(
        `SELECT g.short_id, g.hash, g.model_id, g.screen_verdict, g.explicit, g.params
           FROM generated_image g
          WHERE g.user_id = $1 ORDER BY g.created_at DESC LIMIT 1`,
        [USER_ID],
      )
    ).rows[0];
    check(`${seed.tag}: a portrait was delivered`, !!portrait, "no generated_image row");
    if (portrait) {
      check(
        `${seed.tag}: rendered on the roster's first enabled row (${first.id})`,
        portrait.model_id === first.id,
        `got ${portrait.model_id}`,
      );
      soft(
        `${seed.tag}: screen allowed it`,
        portrait.screen_verdict === "allow" || portrait.screen_verdict === "flag",
        `verdict=${portrait.screen_verdict}`,
      );
      const bytes = await getBlob(portrait.hash);
      check(`${seed.tag}: real bytes stored`, !!bytes && bytes.length > 10_000, `bytes=${bytes?.length ?? 0}`);
      if (bytes) {
        const out = `/tmp/creator-portrait-${seed.tag}.png`;
        writeFileSync(out, bytes);
        console.log(
          `    ${portrait.params.width}×${portrait.params.height} · explicit=${portrait.explicit} · saved ${out}`,
        );
      }
    }
    const spent = before - (await getBalance(USER_ID)).balanceMicro;
    console.log(`    spent: ${spent}µ ($${(spent / 1_000_000).toFixed(4)})`);
  }
}

try {
  await main();
} finally {
  await wipeUsers(pgPool, [USER_ID]).catch(() => {});
  await pgPool.end().catch(() => {});
}
console.log(`\n=== ${pass} passed, ${warn} warned, ${fail} failed ===\n`);
process.exit(fail > 0 ? 1 : 0);
