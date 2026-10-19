// Integration tests for the Character Creator v2 build pipeline (slice 3).
// Needs DATABASE_URL. Covers the contracts the design fixes:
//
//   - STAGE SEQUENCING: identity → description → personality → story, then
//     lore ∥ voice, portrait auto-rendering off the look line; ready flips at
//     voice; every section persists as it lands (per-section timestamps)
//   - EARLY-CREATE + RESUME: the CAST MEMBER row (and the lineage — its private
//     storage) exists from build start; the member row is the queue, so a
//     kicked build finishes. The wire hands out ONLY the memberRef —
//     characterRef/lineageId arrive when the build turns ready
//   - BIRTH AT READY: while the member is a DRAFT its lineage is UNBORN —
//     absent from listCharacters, publishCharacter answers not_found, and
//     unbornSheetRefs addresses the member's sheet; draft→ready births it
//   - FAILURE ISOLATION: a failed stage keeps everything landed, leaves
//     downstream pending, and its free retry resumes THROUGH the dependents
//   - REROLL: regenerates one section only (wand-priced, llm_task_run row),
//     siblings byte-identical, old version restorable (card history for prose,
//     the prev_lore stash + `restoreLore` for the lore rows)
//   - PORTRAIT BATCHES: exactly 2 per priced tap, one batch in flight, every
//     render kept in the gallery, avatar only by tap
//   - MONEY: the flat price charged exactly once per character (first portrait
//     INCLUDED — no separate image debit), batches and rerolls charged
//     separately, total failure → charge='refunded' and the ledger nets zero,
//     retry-after-refund re-charges
//   - NOTIFICATIONS: build_ready lands for an unwatched build, suppressed for
//     a watched one
//   - THE BRAKE: the platform-paid taps (build start, the free section retry)
//     are bounded per user, refusing before the money gate
//
// Generation runs through CHAR_FAKE_INFERENCE, renders through CHAR_FAKE_IMAGE
// (both set below, before any import that reads them); per-stage failures are
// forced via the CHAR_FAKE_BUILD_FAIL env knob.
//
//   npm run test:creator-build

import path from "node:path";
import { register } from "node:module";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { ensureDatabaseUrl, setTestModerationConfig, wipeUsers } from "./test-support.ts";
import { MARGIN_TARGET } from "../src/lib/billing/margin-policy.ts";
import { blueprintDriftWarnings } from "../src/lib/characters/creator-schema.ts";
ensureDatabaseUrl();
// Observe reportError (audit B2): must be registered before the dynamic imports.
register("./stubs/sentry-spy-hook.mjs", import.meta.url);
type SpiedReport = { err: unknown; tags?: { scope?: string }; extra?: Record<string, unknown>; level?: string };
const spied = (scope: string): SpiedReport[] =>
  ((globalThis as { __sentrySpy?: SpiedReport[] }).__sentrySpy ?? []).filter((r) => r.tags?.scope === scope);
// Must be set before the modules that read them are imported. The tiny fake
// cost keeps 6 stages + a portrait × MARGIN_TARGET well under the build's hold,
// so the cost-plus clamp alarm (real plumbing, fake economics) stays quiet —
// the one cap-hit case below raises the cost on purpose.
const FAKE_BASE = "cost=0.0005";
const FAKE_STAGE_MICRO = 500; // FAKE_BASE's cost=0.0005, in µ — what ONE fake stage attempt bills
process.env.CHAR_FAKE_INFERENCE = FAKE_BASE;
// Mandatory moderation config for an in-process suite. This one runs with the
// generation screen OFF (every render allowed, no classifier call); the one
// refusal case below flips it ON for a single retry.
setTestModerationConfig({ imageScreen: "off" });
process.env.CHAR_FAKE_IMAGE = "1";
// The §cap checks are written against a 3-slot lease (4th pick queues, 5-pick
// drains); the shipped default is 8 (largest hand) — pin the knob, not the test.
process.env.CHAR_CREATOR_BUILD_MAX_CONCURRENT = "3";

// A throwaway image roster with a KNOWN price/cost and no credentials (the
// fake render never needs a key) — the image-tests pattern: written + exported
// through the env BEFORE the dynamic imports, DB doc snapshotted and restored
// so a dev database's real roster survives the run. `tier: standard` matters:
// the build picks its portrait model via the user's (default standard) tier.
// DERIVED from the house margin, not hand-set: `assertLiveCostsMeasured` refuses
// an image catalog selling under MARGIN_TARGET, so a hardcoded price/cost pair
// becomes an invalid fixture the day the rule moves (it did, 2× → 3×, 2026-08-16).
const IMG_COST = 10_000;
const IMG_PRICE = Math.ceil(IMG_COST * MARGIN_TARGET);
const IMG_YAML = path.join(mkdtempSync(path.join(tmpdir(), "char-buildcat-")), "image-models.yaml");
writeFileSync(
  IMG_YAML,
  [
    // The fake render never reads the key, but the credential the model names
    // must EXIST — modelsMissingCredential() rejects a dangling reference on
    // every catalog write path (the guard this fixture's own leak motivated).
    "credentials: { novita: fake-build-test-key, venice: fake-build-test-key }",
    "catalog:",
    "  - id: buildtest",
    "    name: Build Test Model",
    "    hintTag: photorealistic",
    "    enabled: true",
    "    tier: standard",
    `    priceMicroPerImage: ${IMG_PRICE}`,
    `    costMicroPerImage: ${IMG_COST}`,
    "    promptFormat: prose",
    "    explicitCapable: true",
    "    backend:",
    "      provider: novita",
    "      credential: novita",
    "      checkpoint: build-test.safetensors",
    "      params: { width: 832, height: 1216, steps: 32, guidance: 6, sampler: DPM++ 2M Karras }",
    // §4f: a RETIRED model a legacy member is still frozen to (audit B1)…
    "  - id: buildtest-retired",
    "    name: Retired Build Model",
    "    hintTag: photorealistic",
    "    enabled: false",
    "    tier: standard",
    `    priceMicroPerImage: ${IMG_PRICE}`,
    `    costMicroPerImage: ${IMG_COST}`,
    "    promptFormat: prose",
    "    explicitCapable: true",
    "    backend:",
    "      provider: novita",
    "      credential: novita",
    "      checkpoint: retired.safetensors",
    "      params: { width: 832, height: 1216, steps: 32, guidance: 6, sampler: DPM++ 2M Karras }",
    // …and a Venice row (the narrowest seed range — audit B12). `ultra`, so the
    // standard-tier pick every other section relies on stays `buildtest`.
    "  - id: buildtest-venice",
    "    name: Venice Build Model",
    "    hintTag: photorealistic",
    "    enabled: true",
    "    tier: ultra",
    `    priceMicroPerImage: ${IMG_PRICE}`,
    `    costMicroPerImage: ${IMG_COST}`,
    "    promptFormat: prose",
    "    explicitCapable: true",
    "    capabilities: []",
    "    backend:",
    "      provider: venice",
    "      credential: venice",
    "      checkpoint: lustify-v8",
    "      params: { width: 832, height: 1216, steps: 30, guidance: 6, sampler: DPM++ 2M Karras }",
  ].join("\n"),
);
process.env.CHAR_IMAGE_MODELS_CONFIG = IMG_YAML;
process.env.CHAR_IMAGE_MODELS_RELOAD_TTL_MS = "0";

// The reroll costume runs through runTask, which resolves the REAL char
// catalog (the pipeline's fake path never does). A throwaway FILE-source
// roster with char-prime keeps that resolve deterministic and CI-safe — no
// dev DB catalog, no real credentials, no .env.local secret needed.
const CHAR_YAML = path.join(path.dirname(IMG_YAML), "char-models.yaml");
writeFileSync(
  CHAR_YAML,
  [
    "credentials:",
    "  test-cred:",
    "    provider: openrouter",
    "    apiKey: sk-or-test",
    "defaultModelId: char-prime",
    "catalog:",
    "  - id: char-prime",
    "    name: Char Prime",
    "    description: Test roster twin of the wand model.",
    "    price: { inputPerMillion: 1.2, outputPerMillion: 2.4 }",
    "    backends:",
    "      - { credential: test-cred, model: test/prime, priority: 1 }",
    "  - id: char-concept",
    "    name: Char Concept",
    "    description: Test roster twin of the build pin (2026-08-18 GLM repin).",
    "    price: { inputPerMillion: 0.6, outputPerMillion: 2.2 }",
    "    backends:",
    "      - { credential: test-cred, model: test/concept, priority: 1 }",
  ].join("\n"),
);
process.env.CHAR_MODELS_CONFIG = CHAR_YAML;
// The per-user brake on the platform-paid taps (build start + free retry),
// pinned for §9b. The MINUTE window is off and the DAY window is the one under
// test: this suite starts a handful of builds and retries them within seconds,
// which no human does — leaving the default 6/min on would trip the brake in
// §1-§10 instead of in the case that means to. (The dealer suite's reasoning.)
process.env.CHAR_CREATOR_BUILD_RATE_PER_MIN = "0";
// Sized to USER_A's build taps in this file (the §5a cap-hit build made it 25,
// 2026-09-23); §9b spends exactly this budget on USER_C and expects the next
// tap refused — ONE number for both, or a new build case breaks the far end.
const BUILD_DAY_BUDGET = 25;
process.env.CHAR_CREATOR_BUILD_RATE_PER_DAY = String(BUILD_DAY_BUDGET);
// Same reasoning for the IMAGE bucket: one user's batches back-to-back exceed
// the default 5/min, and a rate-limited candidate is RESCHEDULED (still
// queued), which is not the short-delivery case §8 means to assert.
process.env.CHAR_IMAGE_RATE_PER_MIN = "0";

process.env.CHAR_CATALOG_SOURCE = "file";
process.env.CHAR_MODELS_RELOAD_TTL_MS = "0";
process.env.CHAR_SECRETS_KEY ??= "creator-build-tests-key";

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

const USER_A = "creator-build-a";
const USER_B = "creator-build-b";
const USER_C = "creator-build-c"; // the brake's throwaway farm (§9b) — never funded
const USER_D = "creator-build-d"; // the concurrency-cap 5-pick (§10)
const USER_E = "creator-build-e"; // §10's neighbour — must not starve behind D's cap
const USER_F = "creator-build-f"; // §sweep's subject — a clean population (audit B1/B5/B12)
const USER_G = "creator-build-g"; // §5c's resumed builds (audit F3) — its own ledger
const IDEA = "a melancholy lighthouse keeper who talks to storms";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const settings = await import("../src/lib/settings/settings.ts");
  const store = await import("../src/lib/characters/creator-store.ts");
  const builder = await import("../src/lib/characters/creator-build.ts");
  const schema = await import("../src/lib/characters/creator-schema.ts");
  const chars = await import("../src/lib/characters/characters.ts");
  const cstore = await import("../src/lib/characters/character-store.ts");
  const published = await import("../src/lib/community/published-characters.ts");
  const wallet = await import("../src/lib/billing/wallet.ts");
  const costPlus = await import("../src/lib/billing/cost-plus.ts");
  const prompts = await import("../src/lib/prompts/prompt-store.ts");
  const lorebooks = await import("../src/lib/lorebooks/lorebooks.ts");
  const imageLib = await import("../src/lib/images/library.ts");
  const catalog = await import("../src/lib/images/image-catalog.ts");
  const { SEED_MAX } = await import("../src/lib/images/providers/contract.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER_A, USER_B, USER_C, USER_D, USER_E, USER_F, USER_G]);

  // The stages read ACTIVE prompt rows even on the fake path. syncPrompts, not
  // absent-only seeding: the fallback-chain test below needs the CODE seed
  // (model + fallbackModels) active, exactly as a booted server would have it —
  // and asserting the propagation here is what catches a repin that never
  // reaches an already-seeded database.
  await prompts.syncPrompts();

  // Install the throwaway image roster (snapshot → reimport → restore). The
  // restore MUST survive any exit path: an interrupted run once left the
  // credential-less `buildtest` fixture installed in the dev DB (2026-08-21),
  // 502ing every real generation until someone traced it. `finally` covers a
  // throw; a SIGINT/SIGTERM handler covers Ctrl-C (finally does NOT run when
  // the process is killed by a signal).
  const catSnapshot = (
    await pgPool
      .query<{ data: unknown; updated_at: string | number }>(
        `SELECT data, updated_at FROM image_catalog WHERE id = 'global'`,
      )
      .catch(() => null)
  )?.rows[0];
  await catalog.reimportImageCatalogFromFile();
  let catRestored = false;
  const restoreCatalogOnce = async () => {
    if (catRestored) return;
    catRestored = true;
    if (catSnapshot) {
      await pgPool.query(
        `INSERT INTO image_catalog (id, data, updated_at) VALUES ('global', $1, $2)
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
        [JSON.stringify(catSnapshot.data), catSnapshot.updated_at],
      );
    } else {
      await pgPool.query(`DELETE FROM image_catalog WHERE id = 'global'`).catch(() => {});
    }
  };
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.once(sig, () => {
      console.error(`\n${sig} — restoring the real image catalog before exit…`);
      void restoreCatalogOnce()
        .catch((e) => console.error("catalog restore failed:", e))
        .finally(() => process.exit(130));
    });
  }
  try {

  // A build is COST-PLUS under one hold (2026-09-23): the wallet gates on HOLD,
  // the debit is the summed provider COGS × MARGIN_TARGET, capped at HOLD. The
  // expected figure comes from the seam itself, never a re-typed multiplier.
  const HOLD = schema.CREATOR_BUILD_HOLD_MICRO;
  const chargeOf = (baseCostMicro: number): number =>
    costPlus.costPlusCappedMicro({ providerCostMicro: baseCostMicro, known: true, capMicro: HOLD }).costMicro;
  let creditSeq = 0;
  const fund = (userId: string, micro: number) =>
    wallet.credit({
      userId,
      amountMicro: micro,
      source: "admin",
      refId: `creator-build-${(creditSeq += 1)}`,
    });

  /** Run queued builds + batches to completion, deterministically. */
  async function drain(): Promise<void> {
    for (let i = 0; i < 30; i++) {
      const ranBuild = await builder.runDueCreatorBuilds();
      const ranBatch = await builder.runDuePortraitBatches();
      if (!ranBuild && !ranBatch) return;
    }
  }

  /** The enqueue wire hands out ONLY the member ref; resolve it back to the
   *  full cast-member row (id, lineageId, status, sections) the way the
   *  sheet's routes do. Null-safe: an unresolvable ref is the caller's check
   *  to fail, not a crash here. */
  const memberOf = async (userId: string, memberRef: string | undefined) => {
    const ref = memberRef ? await store.resolveMemberRef(userId, memberRef) : null;
    return ref ? await store.getMember(userId, ref.id) : null;
  };

  const failEnv = (sections: string): void => {
    if (sections) process.env[builder.FAKE_BUILD_FAIL_ENV] = sections;
    else delete process.env[builder.FAKE_BUILD_FAIL_ENV];
  };
  /** Steer the fake image provider on a PINNED member: the look line is derived
   *  and read-only now, so the marker goes into the pinned outfit directly (no
   *  product path edits a pinned visual — by decision, the Studio only overrides
   *  per session). */
  const setVisualOutfit = async (memberId: string, outfit: string): Promise<void> => {
    await pgPool.query(
      `UPDATE creator_cast_member SET visual = jsonb_set(visual, '{outfit}', to_jsonb($2::text)) WHERE id = $1`,
      [memberId, outfit],
    );
  };
  const debitsOf = async (userId: string) =>
    (await wallet.getLedger(userId, { limit: 200 })).filter((e) => e.kind === "debit");
  const notifCount = async (userId: string, targetId: string) =>
    Number(
      (
        await pgPool.query<{ n: string }>(
          // notify() aggregates onto an unread row (bumps `count`), so sum it.
          `SELECT coalesce(sum(count), 0) AS n FROM notification WHERE user_id = $1 AND kind = 'build_ready' AND target_id = $2`,
          [userId, targetId],
        )
      ).rows[0]?.n ?? 0,
    );

  await fund(USER_A, HOLD * 20 + IMG_PRICE * 20);
  // Rerolls run through runTask, whose entitlement gate wants the MANAGED
  // connection (BYOK users get wands 403'd — the accepted asymmetry).
  await settings.writeSettings(USER_A, { connection: { source: "char", model: "char-prime" } });

  // --- 1. the happy build: one suggestion → a chattable character ------------
  const ideaA = (await store.createOrReopenIdea(USER_A, IDEA)).idea;
  const sugId = await store.recordSuggestion(USER_A, ideaA.id, {
    name: "Maren Voss",
    hook: "she thinks you're the storm that finally answered back",
    blurb: "Last keeper of a decommissioned light.",
    gender: "female",
    age: 34,
    tags: ["melancholy", "coastal-gothic"],
    status: "dealt",
  });
  check("setup: suggestion recorded", sugId !== null);

  const before1 = await wallet.getBalance(USER_A);
  const kicked = await builder.enqueueBuilds(USER_A, ideaA.id, { suggestionRefs: [sugId ?? ""] });
  check("build: accepted", kicked.ok === true);
  const m1 = kicked.ok ? kicked.members[0] : undefined;
  check(
    "build: returns the member ref (never a lineage id — that stays server-side)",
    /^[a-z0-9]{12}$/.test(m1?.memberRef ?? ""),
  );
  const b1 = await memberOf(USER_A, m1?.memberRef);
  if (!b1) throw new Error("no cast member row — cannot continue");

  // Early-create: the character row exists NOW, before any stage ran.
  const draftChar = await chars.getCharacterById(USER_A, b1.lineageId);
  check("early-create: character exists at enqueue", draftChar !== null);
  check("early-create: named from the suggestion", draftChar?.name === "Maren Voss");
  check(
    "early-create: creator notes stamped with the verbatim idea",
    Boolean(draftChar?.creatorNotes?.includes(IDEA)),
  );
  check(
    "early-create: the hook rides the identity extension",
    draftChar?.identity?.hook === "she thinks you're the storm that finally answered back",
  );
  // Slice 6 (§05b): the cast cell's italic line reads that SAME extension out
  // of the card JSON — the one assertion that catches the jsonb path going
  // wrong, since a bad path returns null and renders as a silently blank line.
  const castHook = (await store.listCast(USER_A, ideaA.id)).find(
    (m) => m.memberRef === b1.shortId,
  );
  check(
    "cast: the wire hook is the card's hook, verbatim",
    castHook?.hook === draftChar?.identity?.hook,
    JSON.stringify({ wire: castHook?.hook, card: draftChar?.identity?.hook }),
  );
  check("early-create: member row is a resumable DRAFT", b1.status === "draft");
  // Birth gate, DRAFT half: the lineage exists (it is the member's storage)
  // but the CHARACTER does not, anywhere the product looks — the library
  // excludes it, publish answers not_found, and the sheet refs are what a
  // typed chat URL would redirect to.
  check(
    "birth(draft): listCharacters does NOT include the unborn lineage",
    !(await chars.listCharacters(USER_A)).some((c) => c.id === b1.lineageId),
  );
  const sheetRefs = await store.unbornSheetRefs(USER_A, b1.lineageId);
  check(
    "birth(draft): unbornSheetRefs addresses the member's sheet",
    sheetRefs?.ideaRef === ideaA.shortId && sheetRefs?.memberRef === b1.shortId,
  );
  const publishDraft = await published.publishCharacter(USER_A, b1.lineageId, { avatarGate: true });
  check(
    "birth(draft): publishCharacter answers not_found for an unborn lineage",
    publishDraft.ok === false && publishDraft.code === "not_found",
    JSON.stringify(publishDraft),
  );
  check(
    "isolation: a member ref does not resolve cross-user",
    (await store.resolveMemberRef(USER_B, b1.shortId)) === null,
  );
  check(
    "early-create: the pick was claimed (dealt → picked)",
    (await store.listSuggestions(USER_A, ideaA.id, { statuses: ["picked"] })).some(
      (s) => s.id === sugId,
    ),
  );
  check(
    "exclusive-write: the pipeline owns the card while queued",
    (await builder.buildHasExclusiveWrite(USER_A, b1.lineageId)) === true,
  );

  await drain();

  const done1 = await store.getMember(USER_A, b1.id);
  const s1 = done1?.sections ?? {};
  check(
    "stages: every section landed",
    schema.CREATOR_BUILD_SECTIONS.every((k) => s1[k]?.state === "done"),
    JSON.stringify(s1),
  );
  check("stages: build is ready", done1?.status === "ready");

  // --- Latency instrumentation (the admin Builds tab reads exactly these) ----
  {
    const t = await pgPool.query<{ created_at: string; started_at: string | null; ready_at: string | null }>(
      `SELECT created_at, started_at, ready_at FROM creator_cast_member WHERE id = $1`,
      [b1.id],
    );
    const row = t.rows[0];
    const created = Number(row?.created_at);
    const started = row?.started_at === null || row?.started_at === undefined ? null : Number(row.started_at);
    const ready = row?.ready_at === null || row?.ready_at === undefined ? null : Number(row.ready_at);
    check(
      "timing: started_at and ready_at are stamped, in order",
      started !== null && ready !== null && created <= started && started <= ready,
      JSON.stringify({ created, started, ready }),
    );
    // Every LANDED section carries its own wall clock; nothing that never ran does.
    const landed = schema.CREATOR_BUILD_SECTIONS.filter((k) => s1[k]?.state === "done");
    check(
      "timing: every landed section carries a non-negative ms",
      landed.length > 0 && landed.every((k) => typeof s1[k]?.ms === "number" && (s1[k]?.ms ?? -1) >= 0),
      JSON.stringify(Object.fromEntries(landed.map((k) => [k, s1[k]?.ms]))),
    );
    // The end-to-end number the job_succeeded event carries must match the row.
    const ev = await pgPool.query<{ duration_ms: string | null }>(
      `SELECT props->>'duration_ms' AS duration_ms FROM analytics_event
        WHERE user_id = $1 AND name = 'job_succeeded' AND props->>'kind' = 'creator_build'
          AND props->>'job_id' = $2`,
      [USER_A, b1.id],
    );
    const emitted = ev.rows[0]?.duration_ms;
    check(
      "timing: job_succeeded carries duration_ms matching ready_at - created_at",
      emitted != null && ready !== null && Number(emitted) === ready - created,
      JSON.stringify({ emitted, row: ready !== null ? ready - created : null }),
    );

    // Rule 15: the admin queries are raw SQL (jsonb_each, percentile_cont FILTER,
    // width_bucket) — tsc cannot check them, only execution can.
    const admin = await import("../src/lib/analytics/admin-analytics.ts");
    const r = { from: null, to: null };
    const lat = await admin.buildLatencyStats(r);
    const stageRows = await admin.buildStageLatency(r);
    const out = await admin.buildOutcomes(r);
    const series = await admin.buildsDailySeries(r);
    check(
      "admin: buildLatencyStats measures the finished build",
      lat.ready >= 1 && lat.p50Ms !== null && lat.p95Ms !== null && lat.waitP50Ms !== null,
      JSON.stringify(lat),
    );
    check(
      "admin: latency buckets total the measured builds",
      lat.buckets.reduce((n, b) => n + b.count, 0) === lat.ready,
      JSON.stringify(lat.buckets),
    );
    check(
      "admin: buildStageLatency returns every stage, in pipeline order",
      stageRows.length === schema.CREATOR_BUILD_SECTIONS.length &&
        stageRows.every((x, i) => x.stage === schema.CREATOR_BUILD_SECTIONS[i]) &&
        stageRows.some((x) => x.p50Ms !== null),
      JSON.stringify(stageRows.map((x) => [x.stage, x.done, x.p50Ms])),
    );
    check(
      "admin: buildOutcomes counts the ready build",
      out.total >= 1 && out.ready >= 1 && series.length >= 1,
      JSON.stringify({ out, days: series.length }),
    );
  }
  // Birth gate, READY half: the flip is the visibility event.
  // `Character.id` is the humane ref (§10 A2), so match on the lineage's ref,
  // not its uuid — the uuid never appears as an id on any surface.
  const b1Ref = (await cstore.getLineage(USER_A, b1.lineageId))?.shortId;
  check(
    "birth(ready): listCharacters now includes the born character",
    b1Ref !== undefined && (await chars.listCharacters(USER_A)).some((c) => c.id === b1Ref),
  );
  check(
    "birth(ready): unbornSheetRefs is null once born",
    (await store.unbornSheetRefs(USER_A, b1.lineageId)) === null,
  );
  const at = (k: (typeof schema.CREATOR_BUILD_SECTIONS)[number]) => s1[k]?.at ?? 0;
  check(
    "stages: the wave follows the blueprint (no section lands before identity)",
    (["description", "personality", "story", "lore", "voice"] as const).every(
      (k) => at(k) >= at("identity"),
    ),
  );
  check(
    "exclusive-write: released once every section landed",
    (await builder.buildHasExclusiveWrite(USER_A, b1.lineageId)) === false,
  );

  const c1 = await chars.getCharacterById(USER_A, b1.lineageId);
  check("card: description landed", Boolean(c1?.description?.includes("fake description")));
  check("card: personality landed", Boolean(c1?.personality?.includes("fake personality")));
  // The blueprint's desire lists are promoted to the CARD at birth
  // (`data.extensions.desire`), so the sheets can show them and an edit or a
  // reroll cannot lose them. The fake blueprint is the wholesome control:
  // empty kinks, a warmth-shaped turn-on, one limit.
  check(
    "card: the blueprint's desire lists ride the desire extension",
    JSON.stringify(c1?.desire) ===
      JSON.stringify({ kinks: [], turnOns: ["someone who waits out a silence"], turnOffs: ["being pitied"] }),
    JSON.stringify(c1?.desire),
  );
  check("card: story landed in scenario", Boolean(c1?.scenario?.includes("fake story")));
  check("card: first message landed", Boolean(c1?.firstMessage?.includes("fake first message")));
  check("card: exactly the 2 fake alternate greetings", c1?.alternateGreetings.length === 2);
  // The build's model pin ignores QUOTE_RULE in prose, so the `"double quotes"`
  // convention is enforced on the card write, not asked for — the fake greeting
  // is single-quoted on purpose.
  check(
    "card: single-quoted model dialogue is normalized to double quotes",
    c1?.alternateGreetings[0]?.includes('"You came back,"') === true &&
      c1?.alternateGreetings[0]?.includes("'You came back,'") === false,
    c1?.alternateGreetings[0],
  );
  check("card: sample dialogue landed", Boolean(c1?.messageExample?.includes("<START>")));
  check("card: identity extras landed", c1?.identity?.age === "34" && c1?.identity?.pronouns === "she/her");
  // Phase 4: the canon document persists on the row — resume and retry read it
  // from here instead of re-buying the blueprint call.
  const bpRow = await pgPool.query<{ blueprint: unknown }>(
    `SELECT blueprint FROM creator_cast_member WHERE id = $1`,
    [b1.id],
  );
  check(
    "blueprint: persisted on the build row (valid CreatorBlueprintResult)",
    schema.creatorBlueprintResultSchema.safeParse(bpRow.rows[0]?.blueprint).success,
  );

  // Lore: real lorebook rows, bound to the character.
  const boundBooks = await lorebooks.lorebookRefsForCharacter(USER_A, b1.lineageId);
  check("lore: a lorebook is bound to the character", boundBooks.length === 1);
  const book1 = boundBooks[0] ? await lorebooks.getLorebook(USER_A, boundBooks[0]) : null;
  check("lore: the fake hand's 4 entries landed", book1?.entries.length === 4, `${book1?.entries.length}`);
  check(
    "lore: entries carry trigger keys",
    Boolean(book1?.entries.every((e) => e.keys.length > 0)),
  );

  // Portrait: rendered, recorded faithfully, applied as the avatar.
  const images1 = await imageLib.listUserImages(USER_A, {
    kind: "character",
    characterLineageId: b1.lineageId,
  });
  check("portrait: exactly one render for the build", images1.length === 1);
  check("portrait: applied as the avatar (byte copy)", Boolean(c1?.avatarHash) && c1?.avatarHash === images1[0]?.hash);
  // VT-100: the card-written portrait has no user words, so the wire carries no
  // prompt at all; the render prompt the checks below read stays on the row.
  check("portrait: the wire view carries no prompt (the render prompt is server-only)", images1[0]?.prompt === null);
  const portraitRow = await imageLib.findUserImage(USER_A, images1[0]?.id ?? "");
  const renderPrompt = portraitRow?.prompt ?? "";
  // Audit I3: the prompt opens on the pronoun-derived subject tag, deterministically
  // (the fake hand's identity is she/her). Without it the checkpoint's own bias picks
  // the gender and the age — the "female character rendered male" symptom.
  check(
    // The fixture model is promptFormat: prose, so the subject is the gender+age
    // half WITHOUT the booru count tag — that split is the point of the branch.
    "portrait: the prompt opens on the pronoun-derived subject tag",
    renderPrompt.startsWith("adult woman, ") === true,
    renderPrompt.slice(0, 60),
  );
  // Visual identity (2026-09-06): pinned once from the blueprint, the look line
  // derived from it, the portrait rendered from it, and the applied avatar
  // recorded as the member's canonical reference (the studio's img2img default).
  const mv1 = await store.getMember(USER_A, b1.id);
  check("visual: pinned on the member from the blueprint", mv1?.visual?.hair === "windswept dark hair" && mv1.visual.marks.length === 1);
  check("visual: the look line is DERIVED from it (prose, outfit included)", typeof mv1?.look === "string" && mv1.look.startsWith("adult woman, ") && mv1.look.includes("wearing"));
  check("visual: the portrait prompt carries the pinned hair", renderPrompt.includes("windswept dark hair") === true);
  // `form` is the half that only reaches IMAGES, and it is the half the
  // blueprint drops (repairBlueprintForm backfills it). Pin both ends.
  check("visual: the non-human `form` is pinned on the member", mv1?.visual?.form === "winged angel");
  check("visual: the portrait prompt carries the `form` tag", renderPrompt.includes("winged angel") === true);
  check(
    "visual: `form` renders in SLOT 2, right after the subject anchor",
    /^1?(girl|boy|person)?[^,]*, ?(adult (woman|man)|androgynous adult)?,? ?winged angel/.test(renderPrompt) ||
      renderPrompt.indexOf("winged angel") < renderPrompt.indexOf("windswept dark hair"),
  );
  // The wire view's `id` is the humane short id; the reference stores the row id.
  check("visual: the applied avatar is the canonical reference", Boolean(portraitRow?.id) && mv1?.referenceImageId === portraitRow?.id);
  check(
    "visual(isolation): B cannot point A's member at an image",
    (await store.setMemberReferenceImage(USER_B, b1.lineageId, portraitRow?.id ?? "")) === false &&
      (await store.getMember(USER_A, b1.id))?.referenceImageId === portraitRow?.id,
  );
  check(
    "portrait: no booru count tag on a prose checkpoint",
    renderPrompt.includes("1girl") === false,
    renderPrompt.slice(0, 60),
  );
  check(
    "portrait: no hardcoded style tag fighting the checkpoint",
    renderPrompt.includes("painterly") === false,
  );
  const params1 = await pgPool.query<{ params: { seed: number; checkpoint: string } }>(
    `SELECT params FROM generated_image WHERE character_lineage_id = $1`,
    [b1.lineageId],
  );
  check(
    "portrait: an explicit seed was minted (never -1)",
    (params1.rows[0]?.params.seed ?? -1) >= 0,
    `seed ${params1.rows[0]?.params.seed}`,
  );
  check(
    "portrait: checkpoint rides the row for faithful rerolls",
    params1.rows[0]?.params.checkpoint === "build-test.safetensors",
  );

  // Money: ONE cost-plus debit, first portrait included, nothing held.
  const after1 = await wallet.getBalance(USER_A);
  const debits1 = await debitsOf(USER_A);
  check("money: exactly one debit (no separate image debit)", debits1.length === 1);
  const base1 = debits1[0]?.meta?.baseCostMicro;
  check(
    "money: the debit is a creator build with real COGS, traceable to the member",
    debits1[0]?.meta?.kind === builder.CREATOR_BUILD_LEDGER_META_KIND &&
      debits1[0]?.meta?.memberId === b1.id &&
      debits1[0]?.meta?.lineageId === b1.lineageId &&
      typeof base1 === "number" &&
      base1 >= IMG_COST,
    JSON.stringify(debits1[0]?.meta),
  );
  // Six fake stages at 500 µ each + the portrait at IMG_COST: the COGS is the
  // SUM of what landed, portrait included (it enters at kick, from the catalog).
  check(
    "money: COGS = the portrait's catalog cost + every landed stage",
    typeof base1 === "number" && base1 > IMG_COST && (base1 - IMG_COST) % 500 === 0,
    String(base1),
  );
  const moved1 = before1.balanceMicro - after1.balanceMicro;
  check(
    "money: charged COGS × MARGIN_TARGET through the seam — exactly, once",
    typeof base1 === "number" && moved1 === chargeOf(base1) && moved1 === Math.round(base1 * MARGIN_TARGET),
    `moved ${moved1}, base ${base1}, expected ${typeof base1 === "number" ? chargeOf(base1) : "?"}`,
  );
  check("money: under the hold, so the debit is provider_cost-based (not clamped)", moved1 < HOLD && debits1[0]?.meta?.chargeBasis === "provider_cost");
  check("money: no reserve left holding funds", after1.heldMicro === 0);
  check("money: charge state reads settled", (await builder.getMemberDetail(USER_A, b1.id))?.charge === "settled");

  // Notification: nobody was watching → a durable inbox row. `target_id` is
  // the LINEAGE short id (the born character the inbox links to), never the
  // member ref — listInbox's private branch resolves characters, not members.
  const lin1 = await cstore.getLineage(USER_A, b1.lineageId);
  if (!lin1) throw new Error("no lineage row — cannot continue");
  check("notify: build_ready landed for the unwatched build", (await notifCount(USER_A, lin1.shortId)) === 1);

  // The wire the sheet polls.
  const detail1 = await builder.getMemberDetail(USER_A, b1.id);
  check("wire: detail carries the idea + look + card", Boolean(detail1 && detail1.ideaText === IDEA && detail1.look && detail1.character.name === "Maren Voss"));
  check("wire: portrait batch estimate is size × price", detail1?.estimate.portraitBatchMicro === IMG_PRICE * schema.PORTRAIT_BATCH_SIZE);
  {
    const est = await store.readDealEstimate(USER_A);
    check(
      "wire: build estimate + hold ride the deal estimate",
      est.buildPriceMicro === schema.CREATOR_BUILD_ESTIMATE_MICRO && est.buildMaxMicro === HOLD,
      JSON.stringify(est),
    );
  }
  // Slice 5 wire extensions: the ✎ edit path needs lineageId + the CAS base,
  // and the whole card must ride along (PUT replaces the card, so a one-field
  // commit round-trips this). The rail needs the avatar hash; the Lore card
  // needs the build's hand as addressable rows.
  check(
    "wire: memberRef is the sheet's identity; characterRef is the born character's",
    detail1?.memberRef === b1.shortId && detail1?.characterRef === lin1.shortId,
  );
  check("wire: lineageId (born) + current cardId ride the detail", detail1?.lineageId === b1.lineageId && typeof detail1?.cardId === "string" && detail1.cardId.length > 0);
  check(
    "wire: cardInput is the FULL card (fields the sheet never shows included)",
    detail1?.cardInput.description === detail1?.character.description &&
      typeof detail1?.cardInput.creatorNotes === "string" &&
      detail1.cardInput.creatorNotes.includes(IDEA),
  );
  check("wire: avatarHash matches the applied first portrait", typeof detail1?.character.avatarHash === "string" && detail1.character.avatarHash.length > 0);
  check(
    "wire: lore hand rides as addressable rows",
    Boolean(detail1?.lore && detail1.lore.bookRef && detail1.lore.entries.length >= 1 && detail1.lore.entries.every((e) => e.id && e.title && e.keys.length >= 1)),
    JSON.stringify(detail1?.lore),
  );
  // Slice 6 (§05): the Ready card's "Publish…" door. A never-published
  // character resolves to null so the flow opens as a FIRST publish — the one
  // thing the irreversibility screen must not get wrong.
  check("wire: an unpublished character has no publication", detail1?.published === null);
  const wireParse = schema.creatorBuildDetailWireSchema.safeParse(JSON.parse(JSON.stringify(detail1)));
  check("wire: detail round-trips its own schema", wireParse.success, wireParse.success ? "" : String(wireParse.error));

  // --- 2. a WATCHED build suppresses its notification ------------------------
  const sug2 = await store.recordSuggestion(USER_A, ideaA.id, {
    name: "Ilya Petrov",
    hook: "his newest letters are about you",
    blurb: "Young replacement keeper.",
    gender: "female",
    age: 34,
    tags: ["anxious", "soft"],
    status: "dealt",
  });
  const kicked2 = await builder.enqueueBuilds(USER_A, ideaA.id, { suggestionRefs: [sug2 ?? ""] });
  const b2 = await memberOf(USER_A, kicked2.ok ? kicked2.members[0]?.memberRef : undefined);
  if (!b2) throw new Error("second build failed to enqueue");
  await builder.getMemberDetail(USER_A, b2.id); // the sheet polls = watching
  await drain();
  const lin2 = await cstore.getLineage(USER_A, b2.lineageId);
  if (!lin2) throw new Error("second build has no lineage row");
  check(
    "notify: suppressed while the owner watches the sheet",
    (await notifCount(USER_A, lin2.shortId)) === 0,
  );
  check(
    "stages: the watched build still finished",
    (await store.getMember(USER_A, b2.id))?.status === "ready",
  );

  // --- 2b. the CAST PAGE watches through the idea read (audit §3.11) ----------
  // One poller per page: the cast page no longer polls N member details, so its
  // idea read (`?watch=1` → watchIdeaCast) is the heartbeat for every draft.
  {
    const mk = async (name: string) => {
      const sug = await store.recordSuggestion(USER_A, ideaA.id, {
        name,
        hook: "watched from the cast page",
        blurb: "A keeper.",
        gender: "female",
        age: 30,
        tags: ["soft"],
        status: "dealt",
      });
      const k = await builder.enqueueBuilds(USER_A, ideaA.id, { suggestionRefs: [sug ?? ""] });
      const m = await memberOf(USER_A, k.ok ? k.members[0]?.memberRef : undefined);
      if (!m) throw new Error("watch build failed to enqueue");
      return m;
    };
    const stamp = async (id: string) =>
      (await pgPool.query<{ w: string | null }>(`SELECT watched_at::text AS w FROM creator_cast_member WHERE id = $1`, [id])).rows[0]?.w ?? null;

    // Isolation first: another user "watching" this idea id stamps nothing.
    const foreign = await mk("Foreign Watch");
    await builder.watchIdeaCast(USER_B, ideaA.id);
    check("watch: another user's watchIdeaCast stamps nothing (isolation)", (await stamp(foreign.id)) === null);
    await drain();
    const linF = await cstore.getLineage(USER_A, foreign.lineageId);
    check("watch: …so the unwatched build still notifies", (await notifCount(USER_A, linF?.shortId ?? "")) === 1);

    const watched = await mk("Cast Page Watch");
    await builder.watchIdeaCast(USER_A, ideaA.id);
    check("watch: the owner's cast-page read stamps the draft", (await stamp(watched.id)) !== null);
    check("watch: …and never a READY member (nothing left to suppress)", (await stamp(foreign.id)) === null);
    await drain();
    const linW = await cstore.getLineage(USER_A, watched.lineageId);
    check("watch: build_ready suppressed for a build watched from the cast page", (await notifCount(USER_A, linW?.shortId ?? "")) === 0);
    // Hand back the two build taps this block spent (USER_A's day budget is
    // sized to the rest of the file — the C-M1 block's idiom).
    await pgPool.query(
      `DELETE FROM chat_rate_hit WHERE ctid IN (SELECT ctid FROM chat_rate_hit WHERE bucket = 'creator_build' AND user_id = $1 ORDER BY created_at DESC LIMIT 2)`,
      [USER_A],
    );
  }

  // --- 3. "build my idea as written" (no suggestion) --------------------------
  const ideaW = (await store.createOrReopenIdea(USER_A, "an idea built as written")).idea;
  const kickedW = await builder.enqueueBuilds(USER_A, ideaW.id, { asWritten: true });
  check("as-written: accepted with no suggestion", kickedW.ok === true);
  await drain();
  const buildW = await memberOf(USER_A, kickedW.ok ? kickedW.members[0]?.memberRef : undefined);
  check("as-written: suggestionId is null", buildW?.suggestionId === null);
  check("as-written: build completed", buildW?.status === "ready");

  // The canonical-URL rule: BOTH refs must agree — the right member under the
  // WRONG idea is the same null as an unknown ref, never a redirect (a redirect
  // would leak that the member exists under some other idea).
  check(
    "resolve: the canonical (ideaRef, memberRef) pair resolves",
    (await store.resolveCastMember(USER_A, ideaA.shortId, b1.shortId))?.id === b1.id,
  );
  check(
    "resolve: the right member ref under the WRONG idea ref is null",
    (await store.resolveCastMember(USER_A, ideaW.shortId, b1.shortId)) === null,
  );

  // --- 4. failure isolation + free retry through dependents -------------------
  failEnv("story");
  const ideaF = (await store.createOrReopenIdea(USER_A, "a build that stumbles on story")).idea;
  const beforeF = await wallet.getBalance(USER_A);
  const kickedF = await builder.enqueueBuilds(USER_A, ideaF.id, { asWritten: true });
  const bF = await memberOf(USER_A, kickedF.ok ? kickedF.members[0]?.memberRef : undefined);
  if (!bF) throw new Error("failure-isolation build failed to enqueue");
  await drain();
  const sF = (await store.getMember(USER_A, bF.id))?.sections ?? {};
  check("failure: the failed stage is marked", sF.story?.state === "failed", JSON.stringify(sF.story));
  check(
    "failure: everything landed stays",
    sF.identity?.state === "done" && sF.description?.state === "done" && sF.personality?.state === "done",
  );
  check(
    "failure: SIBLINGS complete anyway (no section depends on another)",
    sF.lore?.state === "done" && sF.voice?.state === "done",
    JSON.stringify({ lore: sF.lore, voice: sF.voice }),
  );
  check("failure: the portrait still rendered (never blocks)", sF.portrait?.state === "done");
  const movedF = beforeF.balanceMicro - (await wallet.getBalance(USER_A)).balanceMicro;
  const debitF = (await debitsOf(USER_A)).find((d) => d.meta?.memberId === bF.id);
  // Not "less than a full build" any more (audit F3): every priced attempt is
  // COGS, and the failed story's attempts were all billed by the provider.
  check(
    "failure: partial delivery charges cost-plus for every priced leg — once",
    typeof debitF?.meta?.baseCostMicro === "number" &&
      movedF === chargeOf(debitF.meta.baseCostMicro) &&
      movedF > 0,
    `moved ${movedF} (full build moved ${moved1}), meta ${JSON.stringify(debitF?.meta)}`,
  );
  check(
    "failure: not READY with a failed section (full-card gate)",
    (await store.getMember(USER_A, bF.id))?.status === "draft",
  );
  check(
    "reroll: a section that hasn't landed can't be rerolled",
    (await builder.rerollSection(USER_A, bF.id, "story")).ok === false,
  );

  failEnv("");
  // Phase 4: a single-section retry must NOT re-buy the blueprint — it reads
  // the stored one. Counted via the fake path's usage rows.
  const bpCalls = async (): Promise<number> =>
    Number(
      (
        await pgPool.query<{ n: string }>(
          `SELECT count(*) AS n FROM usage_event WHERE user_id = $1 AND task = 'creator_build_blueprint'`,
          [USER_A],
        )
      ).rows[0]?.n ?? 0,
    );
  const bpCallsBefore = await bpCalls();
  const retried = await builder.retryBuildSection(USER_A, bF.id, "story");
  check("retry: accepted on the failed section", retried.ok === true);
  await drain();
  const sF2 = (await store.getMember(USER_A, bF.id))?.sections ?? {};
  check(
    "retry: re-runs ONLY the failed section; everything is done after",
    sF2.story?.state === "done" && sF2.lore?.state === "done" && sF2.voice?.state === "done",
    JSON.stringify(sF2),
  );
  check("retry: build is ready now", (await store.getMember(USER_A, bF.id))?.status === "ready");
  check(
    "retry: free — no second debit (the settled build covers it; the retried stage's COGS is platform risk)",
    beforeF.balanceMicro - (await wallet.getBalance(USER_A)).balanceMicro === movedF,
  );
  check("retry: the blueprint was NOT re-bought (stored one reused)", (await bpCalls()) === bpCallsBefore);

  // --- 4b. the fallback model rescues a stage in the same pass -----------------
  // The 2026-08-18 repin's reliability half: attempt 1 runs the pin
  // (char-concept), attempt ≥2 walks fallbackModels (char-flash since
  // 2026-09-07 — aion-2.0 measured 0/8 on the real blueprint, see tasks.ts).
  // A stage that fails ONLY on the pin must land via the fallback with no
  // human retry.
  {
    const activeStory = await prompts.getActivePrompt("creator_build_story");
    check(
      "sync: the repinned code seed is the ACTIVE row (model flipped)",
      activeStory.model === "char-concept" &&
        activeStory.fallbackModels.length === 1 &&
        activeStory.fallbackModels[0] === "char-flash",
      JSON.stringify({ model: activeStory.model, fallbacks: activeStory.fallbackModels }),
    );
    const storyRows = async (): Promise<Record<string, number>> =>
      Object.fromEntries(
        (
          await pgPool.query<{ model: string; n: number }>(
            `SELECT model, count(*)::int AS n FROM usage_event
             WHERE user_id = $1 AND task = 'creator_build_opening' GROUP BY model`,
            [USER_A],
          )
        ).rows.map((r) => [r.model, r.n]),
      );
    const rowsBefore = await storyRows();
    failEnv("story@char-concept");
    const ideaFb = (await store.createOrReopenIdea(USER_A, "a build the fallback rescues")).idea;
    const kickedFb = await builder.enqueueBuilds(USER_A, ideaFb.id, { asWritten: true });
    const bFb = await memberOf(USER_A, kickedFb.ok ? kickedFb.members[0]?.memberRef : undefined);
    if (!bFb) throw new Error("fallback build failed to enqueue");
    await drain();
    failEnv("");
    const sFb = (await store.getMember(USER_A, bFb.id))?.sections ?? {};
    check(
      "fallback: a pin-only failure still lands the stage (no human retry)",
      sFb.story?.state === "done" && sFb.voice?.state === "done",
      JSON.stringify(sFb.story),
    );
    check(
      "fallback: build is ready",
      (await store.getMember(USER_A, bFb.id))?.status === "ready",
    );
    // F3: the pin's failed attempt was priced by the provider, so it is in the
    // COGS — exactly one fake stage on top of a clean build's.
    const baseFb = (await debitsOf(USER_A)).find((d) => d.meta?.memberId === bFb.id)?.meta?.baseCostMicro;
    check(
      "F3 failed attempt: a priced miss is summed into the debit's COGS",
      typeof base1 === "number" && baseFb === base1 + FAKE_STAGE_MICRO,
      `base ${baseFb}, clean build ${base1}`,
    );
    const rowsAfter = await storyRows();
    check(
      "fallback: usage shows one pin miss + one fallback serve",
      (rowsAfter["char-concept"] ?? 0) - (rowsBefore["char-concept"] ?? 0) === 1 &&
        (rowsAfter["char-flash"] ?? 0) - (rowsBefore["char-flash"] ?? 0) === 1,
      JSON.stringify({ before: rowsBefore, after: rowsAfter }),
    );

    // …and the ESCALATION IS QUERYABLE (2026-09-07). Both calls are billed, and
    // until `attempts`/`failure_code` landed the failed one was indistinguishable
    // from the good one in SQL — same `kind`, same task, `finish_reason = stop`
    // on both, because the model finished normally and we just could not use the
    // answer. The reason lived only in a Langfuse trace, and CHAR_PROMPT_PLATFORM
    // is `fake` in staging AND production. This is the check that the two columns
    // are actually written, not merely declared.
    const escalation = (
      await pgPool.query<{ model: string; attempts: number | null; failure_code: string | null }>(
        `SELECT model, attempts, failure_code FROM usage_event
          WHERE user_id = $1 AND task = 'creator_build_opening'
          ORDER BY created_at DESC LIMIT 2`,
        [USER_A],
      )
    ).rows;
    const pinRow = escalation.find((r) => r.model === "char-concept");
    const fbRow = escalation.find((r) => r.model === "char-flash");
    check(
      "telemetry: the failed PIN call records attempt 1 and WHY it produced nothing",
      pinRow?.attempts === 1 && pinRow.failure_code === "no_object",
      JSON.stringify(pinRow),
    );
    check(
      "telemetry: the fallback that DELIVERED records attempt 2 and no failure",
      fbRow?.attempts === 2 && fbRow.failure_code === null,
      JSON.stringify(fbRow),
    );
  }

  // --- 4c. READY needs the portrait SETTLED, not landed (owner ruling 2026-08-23):
  // a failed portrait never strands a finished character as a draft; its retry
  // still works on the ready member and lands the avatar. ---------------------
  {
    failEnv("identity"); // first pass lands nothing → visual/look columns stay NULL...
    // The FAKE_IMAGE_FAIL marker rides the IDEA into the fake blueprint's pinned
    // outfit (the look line is derived from the visual now, not typed).
    const ideaP = (await store.createOrReopenIdea(USER_A, "a build whose portrait breaks FAKE_IMAGE_FAIL")).idea;
    const kickedP = await builder.enqueueBuilds(USER_A, ideaP.id, { asWritten: true });
    const bP = await memberOf(USER_A, kickedP.ok ? kickedP.members[0]?.memberRef : undefined);
    if (!bP) throw new Error("portrait-gate build failed to enqueue");
    await drain();
    check("portrait-gate: nothing landed → no pinned visual yet", (await store.getMember(USER_A, bP.id))?.visual === null);
    failEnv("");
    const retriedP = await builder.retryBuildSection(USER_A, bP.id, "identity");
    check("portrait-gate: retry accepted", retriedP.ok === true);
    await drain();
    const sP = (await store.getMember(USER_A, bP.id))?.sections ?? {};
    check(
      "portrait-gate: every text section landed, portrait failed",
      (["identity", "description", "personality", "story", "lore", "voice"] as const).every(
        (k) => sP[k]?.state === "done",
      ) && sP.portrait?.state === "failed",
      JSON.stringify(sP.portrait),
    );
    check(
      "portrait-gate: READY despite the failed portrait (settled, not landed)",
      (await store.getMember(USER_A, bP.id))?.status === "ready",
    );
    check(
      "portrait-gate: no avatar yet",
      !(await chars.getCharacterById(USER_A, bP.lineageId))?.avatarHash,
    );
    await setVisualOutfit(bP.id, "a fixed oilskin coat");
    const retriedPP = await builder.retryBuildSection(USER_A, bP.id, "portrait");
    check("portrait-gate: portrait retry accepted on a READY member", retriedPP.ok === true);
    await drain();
    check(
      "portrait-gate: portrait lands on retry",
      (await store.getMember(USER_A, bP.id))?.sections.portrait?.state === "done",
      JSON.stringify((await store.getMember(USER_A, bP.id))?.sections.portrait),
    );
    check(
      "portrait-gate: avatar applied by the retried render",
      Boolean((await chars.getCharacterById(USER_A, bP.lineageId))?.avatarHash),
    );
  }

  // --- 4f. A retry on a RETIRED model / an oversize legacy seed (audit B1/B2/B12)
  // A member frozen to a model that was later disabled used to fail its retry
  // in <10 ms forever, silently; a seed minted under the old 2**31-1 ceiling
  // 400s on Venice forever. Both must now render — and ops must hear about it.
  {
    const blockStart = (await pgPool.query<{ now: string }>(`SELECT now()::text AS now`)).rows[0]?.now;
    const idea4f = (await store.createOrReopenIdea(USER_A, "a build that outlives its image model")).idea;
    const kicked4f = await builder.enqueueBuilds(USER_A, idea4f.id, { asWritten: true });
    const m4f = await memberOf(USER_A, kicked4f.ok ? kicked4f.members[0]?.memberRef : undefined);
    if (!m4f) throw new Error("§4f build failed to enqueue");
    await drain();
    check("4f: baseline member is ready with a portrait", (await store.getMember(USER_A, m4f.id))?.sections.portrait?.state === "done");

    const rowOf = async (id: string) =>
      (
        await pgPool.query<{ model: string | null; seed: number | null; sections: string; next: string | null; status: string }>(
          `SELECT portrait_model_id AS model, portrait_seed AS seed, sections::text AS sections,
                  next_attempt_at::text AS next, status FROM creator_cast_member WHERE id = $1`,
          [id],
        )
      ).rows[0];
    /** Seed a failed portrait the way a legacy row carries it (FULL section
     *  object, `at` included — omitting it is audit B7's malformed row). */
    const freeze = async (model: string, seed: number | null, error = "model_unavailable") =>
      pgPool.query(
        `UPDATE creator_cast_member
            SET portrait_model_id = $2, portrait_seed = $3,
                sections = jsonb_set(sections, '{portrait}', $4::jsonb)
          WHERE id = $1`,
        [m4f.id, model, seed, JSON.stringify({ state: "failed", error, at: Date.now() })],
      );
    const buildTaps = async (userId: string) =>
      Number(
        (await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM chat_rate_hit WHERE bucket = 'creator_build' AND user_id = $1`, [userId])).rows[0]?.n,
      );
    const rendersOf4f = async () =>
      (await imageLib.listUserImages(USER_A, { kind: "character", characterLineageId: m4f.lineageId })).length;
    const scope = "creator.build/portrait-model";

    // (a) frozen to a disabled model → falls back, re-freezes, renders, reports ONCE as a warning.
    await freeze("buildtest-retired", 12345);
    const renders0 = await rendersOf4f();
    const spy0 = spied(scope).length;
    check("4f(a): retry on a retired model is accepted", (await builder.retryBuildSection(USER_A, m4f.id, "portrait")).ok === true);
    await drain();
    const a = await rowOf(m4f.id);
    const aPortrait = (await store.getMember(USER_A, m4f.id))?.sections.portrait;
    check("4f(a): the portrait lands on the fallback model", aPortrait?.state === "done", JSON.stringify(aPortrait));
    check("4f(a): the fallback is RE-FROZEN on the row", a?.model === "buildtest", a?.model ?? "null");
    check("4f(a): exactly one new render", (await rendersOf4f()) === renders0 + 1);
    // A seed inside the ceiling is the character's LOOK — a model fallback must
    // not re-mint it (only B12's oversize seed is re-minted).
    check("4f(a): a valid frozen seed survives the fallback", Number(a?.seed) === 12345, String(a?.seed));
    const aReports = spied(scope).slice(spy0);
    check(
      "4f(a): one warning-level report naming the retired model",
      aReports.length === 1 && aReports[0]?.level === "warning" && aReports[0]?.extra?.modelId === "buildtest-retired" &&
        aReports[0]?.extra?.memberId === m4f.id && aReports[0]?.extra?.fallbackModelId === "buildtest",
      JSON.stringify(aReports.map((r) => ({ level: r.level, extra: r.extra }))),
    );

    // (b) a legacy seed above SEED_MAX on a Venice model → re-minted, renders.
    // (The fake Venice arm refuses it exactly like the real one — dispatch.ts.)
    await freeze("buildtest-venice", 2 ** 31 - 2, "generation_failed");
    check("4f(b): retry with an oversize seed is accepted", (await builder.retryBuildSection(USER_A, m4f.id, "portrait")).ok === true);
    await drain();
    const b = await rowOf(m4f.id);
    const bPortrait = (await store.getMember(USER_A, m4f.id))?.sections.portrait;
    check("4f(b): the Venice render lands", bPortrait?.state === "done", JSON.stringify(bPortrait));
    check("4f(b): the model stays frozen (it is enabled)", b?.model === "buildtest-venice");
    check("4f(b): the seed was re-minted inside the ceiling", b?.seed !== null && b?.seed !== undefined && b.seed <= SEED_MAX, String(b?.seed));
    const lastParams = (
      await pgPool.query<{ seed: string | null }>(
        `SELECT params->>'seed' AS seed FROM generated_image WHERE character_lineage_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [m4f.lineageId],
      )
    ).rows[0];
    check("4f(b): the render was SENT the re-minted seed", Number(lastParams?.seed) === b?.seed, JSON.stringify(lastParams));

    // (c) isolation: B cannot retry A's member, and A's row does not move.
    await freeze("buildtest-retired", 777);
    const beforeC = await rowOf(m4f.id);
    const crossUser = await builder.retryBuildSection(USER_B, m4f.id, "portrait");
    check("4f(c): another user's retry is not_found", crossUser.ok === false && crossUser.code === "not_found", JSON.stringify(crossUser));
    check("4f(c): A's row is untouched by B's attempt", JSON.stringify(await rowOf(m4f.id)) === JSON.stringify(beforeC));

    // (d) NO model at all: the retry refuses honestly up front (and reports);
    // a pass that finds none marks the section and reports; the batch too.
    // The catalog reads its seed path ONCE at load, so the fixture file itself
    // is rewritten (and put back in `finally`).
    const fixtureYaml = readFileSync(IMG_YAML, "utf8");
    writeFileSync(IMG_YAML, fixtureYaml.replace(/enabled: true/g, "enabled: false"));
    try {
      await catalog.reimportImageCatalogFromFile();
      const spy1 = spied(scope).length;
      const refused = await builder.retryBuildSection(USER_A, m4f.id, "portrait");
      check("4f(d): with no enabled model the retry is refused model_unavailable", refused.ok === false && refused.code === "model_unavailable", JSON.stringify(refused));
      check("4f(d): the refused retry changed nothing", JSON.stringify(await rowOf(m4f.id)) === JSON.stringify(beforeC));
      const dReports = spied(scope).slice(spy1);
      check("4f(d): the refusal is reported with the frozen model id", dReports.length === 1 && dReports[0]?.extra?.modelId === "buildtest-retired" && dReports[0]?.level === undefined, JSON.stringify(dReports.map((r) => r.extra)));

      // The report is throttled per member (a Retry loop during a catalog
      // outage must not be one event per tap) — and the brake is NOT spent.
      const tapsBefore = await buildTaps(USER_A);
      const again = await builder.retryBuildSection(USER_A, m4f.id, "portrait");
      check("4f(d): a second refused tap is NOT reported again (throttled)", again.ok === false && spied(scope).length === spy1 + 1);
      check("4f(d): refused taps spend none of the build brake", (await buildTaps(USER_A)) === tapsBefore, `${tapsBefore} → ${await buildTaps(USER_A)}`);
      builder.__resetModelReportThrottleForTest();

      // A pass already owed the portrait (e.g. queued before the catalog edit).
      await pgPool.query(
        `UPDATE creator_cast_member SET sections = jsonb_set(sections, '{portrait}', $2::jsonb), next_attempt_at = $3, attempts = 0 WHERE id = $1`,
        [m4f.id, JSON.stringify({ state: "pending", at: Date.now() }), Date.now()],
      );
      const spy2 = spied(scope).length;
      await drain();
      const dPortrait = (await store.getMember(USER_A, m4f.id))?.sections.portrait;
      check("4f(d): the pass marks the portrait failed model_unavailable (not a spinner)", dPortrait?.state === "failed" && dPortrait.error === "model_unavailable", JSON.stringify(dPortrait));
      const passReports = spied(scope).slice(spy2);
      check("4f(d): the pass reports it once, with the model id", passReports.length === 1 && passReports[0]?.extra?.modelId === "buildtest-retired", JSON.stringify(passReports.map((r) => r.extra)));

      await pgPool.query(`UPDATE creator_cast_member SET sections = jsonb_set(sections, '{portrait}', $2::jsonb) WHERE id = $1`, [
        m4f.id,
        JSON.stringify({ state: "done", at: Date.now() }),
      ]);
      builder.__resetModelReportThrottleForTest();
      const spy3 = spied(scope).length;
      const batch = await builder.enqueuePortraitBatch(USER_A, m4f.id);
      check("4f(d): a batch is refused model_unavailable", batch.ok === false && batch.code === "model_unavailable", JSON.stringify(batch));
      check("4f(d): …and reported once", spied(scope).length === spy3 + 1);
    } finally {
      writeFileSync(IMG_YAML, fixtureYaml);
      await catalog.reimportImageCatalogFromFile();
    }
    // Hand back this block's build + retry taps (USER_A's day budget is sized
    // to the rest of the file — see the C-M1 block below).
    await pgPool.query(`DELETE FROM chat_rate_hit WHERE bucket = 'creator_build' AND user_id = $1 AND created_at >= $2::timestamptz`, [
      USER_A,
      blockStart,
    ]);
  }

  // --- 4c-bis. The first portrait is DURABLE: handed off, never cancelled -----
  // 2026-09-07. `runFirstPortrait` used to let its deadline CANCEL the provider
  // job. On a scale-to-zero serverless endpoint the deadline is spent almost
  // entirely on a worker cold start, so the cancel threw the boot away and the
  // free retry paid for a second one from zero — measured 352 s and no image on
  // a real build. It now hands the job to the render-task sweeper instead. The
  // two things that have to hold: the section STAYS `running` (the pass's
  // interrupted-sweep must not demote a handed-off render into a lie), and the
  // sweeper's late verdict is what settles the portrait and flips the member.
  {
    const { sweepImageRenderTasks } = await import("../src/lib/images/render-tasks.ts");
    /** Put a member back where a handoff leaves it: text landed, portrait
     *  failed and retryable, still a DRAFT waiting on a verdict. */
    const armPortraitRetry = async (memberId: string, outfit: string): Promise<void> => {
      const m = await store.getMember(USER_A, memberId);
      if (!m) throw new Error("fixture: member vanished");
      await store.setBuildState(USER_A, memberId, {
        status: "draft",
        sections: { ...m.sections, portrait: { state: "failed", error: "test", at: Date.now() } },
      });
      await setVisualOutfit(memberId, outfit);
    };
    const taskRowOf = async (memberId: string) =>
      (
        await pgPool.query<{ status: string; origin: string; task_id: string; reserve_id: string | null }>(
          `SELECT status, origin, task_id, reserve_id FROM image_render_task WHERE origin_ref = $1 ORDER BY submitted_at DESC LIMIT 1`,
          [memberId],
        )
      ).rows[0];

    failEnv("");
    const ideaD = (await store.createOrReopenIdea(USER_A, "a build whose portrait outlives its pass")).idea;
    const kickedD = await builder.enqueueBuilds(USER_A, ideaD.id, { asWritten: true });
    const bD = await memberOf(USER_A, kickedD.ok ? kickedD.members[0]?.memberRef : undefined);
    if (!bD) throw new Error("durable-portrait build failed to enqueue");
    await drain();
    const avatarBefore = (await chars.getCharacterById(USER_A, bD.lineageId))?.avatarHash;
    check("durable: the baseline build landed a portrait", Boolean(avatarBefore));

    // 1. Handoff — the render outlives the request.
    await armPortraitRetry(bD.id, "FAKE_IMAGE_PENDING oilskin coat");
    check("durable: portrait retry accepted", (await builder.retryBuildSection(USER_A, bD.id, "portrait")).ok === true);
    await drain();
    const afterHandoff = await store.getMember(USER_A, bD.id);
    check(
      "durable: the handed-off section survives the pass as `running`, NOT `interrupted`",
      afterHandoff?.sections.portrait?.state === "running" &&
        afterHandoff.sections.portrait.error !== "interrupted",
      JSON.stringify(afterHandoff?.sections.portrait),
    );
    check("durable: the member waits as a DRAFT for the real verdict", afterHandoff?.status === "draft");
    const taskD = await taskRowOf(bD.id);
    check(
      "durable: a `pending` creator_build task owns the job id",
      taskD?.status === "pending" && taskD.origin === "creator_build" && String(taskD.task_id).startsWith("fake-task-"),
      JSON.stringify(taskD),
    );
    check("durable: platform-paid, so the task carries no wallet hold", taskD?.reserve_id === null);

    // 1b. Audit C-M1: the handoff lives in the TASK TABLE, not a process's
    //     memory. Six minutes in (past RUNNING_STALE_MS) a text retry wakes a
    //     fresh pass; it must read the live task and leave the portrait alone —
    //     no second platform render, the section still `running`.
    const tasksOf = async (memberId: string) =>
      Number((await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM image_render_task WHERE origin_ref = $1`, [memberId])).rows[0]?.n ?? 0);
    const tasksBeforeStale = await tasksOf(bD.id);
    await pgPool.query(
      `UPDATE creator_cast_member SET sections = jsonb_set(sections, '{portrait,at}', to_jsonb(((sections->'portrait'->>'at')::bigint - 400000))) WHERE id = $1`,
      [bD.id],
    );
    const mStale = await store.getMember(USER_A, bD.id);
    if (!mStale) throw new Error("fixture: member vanished");
    await store.setBuildState(USER_A, bD.id, { sections: { ...mStale.sections, story: { state: "failed", error: "test", at: Date.now() } } });
    check("C-M1: a text retry is accepted with the portrait stale-running", (await builder.retryBuildSection(USER_A, bD.id, "story")).ok === true);
    await drain();
    const afterStale = await store.getMember(USER_A, bD.id);
    check("C-M1: the text section landed", afterStale?.sections.story?.state === "done");
    check(
      "C-M1: the handed-off portrait stays `running` (not reset, not interrupted)",
      afterStale?.sections.portrait?.state === "running" && afterStale.sections.portrait.error !== "interrupted",
      JSON.stringify(afterStale?.sections.portrait),
    );
    check("C-M1: no second render task was opened for the member", (await tasksOf(bD.id)) === tasksBeforeStale, `${tasksBeforeStale} → ${await tasksOf(bD.id)}`);
    // Hand back the one build tap this block spent: USER_A's day budget
    // (CHAR_CREATOR_BUILD_RATE_PER_DAY above) is sized to the rest of the file.
    await pgPool.query(
      `DELETE FROM chat_rate_hit WHERE ctid = (SELECT ctid FROM chat_rate_hit WHERE bucket = 'creator_build' AND user_id = $1 ORDER BY created_at DESC LIMIT 1)`,
      [USER_A],
    );

    // 2. The sweeper's late delivery finishes what the pass could not.
    const sweptD = await sweepImageRenderTasks();
    check("durable: the sweep delivers the late render", sweptD.delivered === 1, JSON.stringify(sweptD));
    const doneD = await store.getMember(USER_A, bD.id);
    check("durable: the portrait lands `done` after the pass ended", doneD?.sections.portrait?.state === "done");
    check("durable: the late delivery flips the member READY", doneD?.status === "ready");
    const avatarAfter = (await chars.getCharacterById(USER_A, bD.lineageId))?.avatarHash;
    check(
      "durable: the late render is applied as the avatar",
      Boolean(avatarAfter) && avatarAfter !== avatarBefore,
    );

    // 3. A job the sweeper cannot deliver settles as a normal failed section —
    //    a portrait never holds a finished character hostage.
    await armPortraitRetry(bD.id, "FAKE_IMAGE_PENDING_FAIL oilskin coat");
    check("durable-fail: portrait retry accepted", (await builder.retryBuildSection(USER_A, bD.id, "portrait")).ok === true);
    await drain();
    check(
      "durable-fail: still handed off, still waiting",
      (await store.getMember(USER_A, bD.id))?.sections.portrait?.state === "running",
    );
    const sweptF = await sweepImageRenderTasks();
    check("durable-fail: the sweep marks the job failed", sweptF.failed === 1, JSON.stringify(sweptF));
    const failedD = await store.getMember(USER_A, bD.id);
    check("durable-fail: the portrait is a normal failed section", failedD?.sections.portrait?.state === "failed");
    check("durable-fail: the member is READY anyway (a failed portrait settles)", failedD?.status === "ready");
    check("durable: a second sweep finds nothing left open", (await sweepImageRenderTasks()).polled === 0);

    // A handoff is NEUTRAL to the breaker (audit S2), but the swept failure
    // above is one real strike; put the streak back so nothing later in this
    // file rides on it.
    const { __resetFailureWatchForTest } = await import("../src/lib/images/failure-watch.ts");
    __resetFailureWatchForTest();

    // 4. Platform-paid retry economics (audit C-H2 / C-H3). A refused portrait
    //    is deterministic on its frozen seed, so (a) the seed is re-minted on
    //    `screen_refused` and (b) the portrait re-fires ONLY from its own retry
    //    — a text sibling's retry must not buy another platform render.
    const seedOf = async (memberId: string) =>
      (await pgPool.query<{ portrait_seed: number | null }>(`SELECT portrait_seed FROM creator_cast_member WHERE id = $1`, [memberId]))
        .rows[0]?.portrait_seed ?? null;
    const rendersOf = async (lineageId: string) =>
      Number((await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM generated_image WHERE character_lineage_id = $1`, [lineageId])).rows[0]?.n ?? 0);
    const seedBefore = await seedOf(bD.id);
    check("refusal: the member carries a frozen seed going in", seedBefore !== null);
    // This file runs with the screen OFF (every render allowed, no classifier
    // call); the refusal needs it ON — the fake screen (screen.ts FAKE_MARKERS)
    // is gated on the CHAR_FAKE_INFERENCE this suite already sets.
    process.env.CHAR_IMAGE_SCREEN = "1"; // mandatory var: set, never deleted
    await armPortraitRetry(bD.id, "FAKE_SCREEN_MINOR oilskin coat");
    check("refusal: portrait retry accepted", (await builder.retryBuildSection(USER_A, bD.id, "portrait")).ok === true);
    await drain();
    process.env.CHAR_IMAGE_SCREEN = "off"; // back to this suite's posture (never unset — it is mandatory)
    const refused = await store.getMember(USER_A, bD.id);
    check(
      "refusal: the portrait fails `screen_refused` and the member stays READY",
      refused?.sections.portrait?.state === "failed" && refused.sections.portrait.error === "screen_refused" && refused.status === "ready",
      JSON.stringify(refused?.sections.portrait),
    );
    check("C-H3: a refused portrait DROPS its frozen seed (the retry will not repeat the same pixels)", (await seedOf(bD.id)) === null);

    const rendersBefore = await rendersOf(bD.lineageId);
    const mD = await store.getMember(USER_A, bD.id);
    if (!mD) throw new Error("fixture: member vanished");
    await store.setBuildState(USER_A, bD.id, { sections: { ...mD.sections, story: { state: "failed", error: "test", at: Date.now() } } });
    check("C-H2: a TEXT retry is accepted with the portrait still failed", (await builder.retryBuildSection(USER_A, bD.id, "story")).ok === true);
    await drain();
    const afterText = await store.getMember(USER_A, bD.id);
    check("C-H2: the text section landed", afterText?.sections.story?.state === "done");
    check(
      "C-H2: the failed portrait was NOT re-rendered by a sibling's retry (no new platform render)",
      afterText?.sections.portrait?.state === "failed" && (await rendersOf(bD.lineageId)) === rendersBefore,
      JSON.stringify({ portrait: afterText?.sections.portrait, renders: await rendersOf(bD.lineageId), rendersBefore }),
    );

    await setVisualOutfit(bD.id, "a clean oilskin coat");
    check("C-H3: the portrait's OWN retry is accepted", (await builder.retryBuildSection(USER_A, bD.id, "portrait")).ok === true);
    await drain();
    const seedAfter = await seedOf(bD.id);
    check(
      "C-H3: its own retry mints a FRESH seed and lands",
      (await store.getMember(USER_A, bD.id))?.sections.portrait?.state === "done" && seedAfter !== null && seedAfter !== seedBefore,
      JSON.stringify({ seedBefore, seedAfter }),
    );
    __resetFailureWatchForTest();
  }

  // --- 4d. Provider TIMEOUT → one free retry inside the same pass -------------
  // The 2026-08-23 incident shape: the fake times out ONCE per prompt, then
  // answers — the build must land the portrait with no human tap.
  {
    failEnv("identity");
    const ideaT = (await store.createOrReopenIdea(USER_A, "a build whose portrait is slow FAKE_IMAGE_TIMEOUT_ONCE")).idea;
    const kickedT = await builder.enqueueBuilds(USER_A, ideaT.id, { asWritten: true });
    const bT = await memberOf(USER_A, kickedT.ok ? kickedT.members[0]?.memberRef : undefined);
    if (!bT) throw new Error("timeout build failed to enqueue");
    await drain();
    failEnv("");
    check("timeout: retry accepted", (await builder.retryBuildSection(USER_A, bT.id, "identity")).ok === true);
    await drain();
    const mT = await store.getMember(USER_A, bT.id);
    check("timeout: portrait done after the in-pass retry", mT?.sections.portrait?.state === "done", JSON.stringify(mT?.sections.portrait));
    check("timeout: ready", mT?.status === "ready");
    const imagesT = await imageLib.listUserImages(USER_A, { kind: "character", characterLineageId: bT.lineageId });
    check("timeout: exactly one render delivered (the timed-out attempt left no row)", imagesT.length === 1);
    const failedEv = await pgPool.query<{ n: string }>(
      `SELECT count(*) AS n FROM analytics_event WHERE user_id = $1 AND name = 'image_generation_failed' AND props->>'code' = 'timeout'`,
      [USER_A],
    );
    check("timeout: the timed-out attempt was recorded for the failure watch", Number(failedEv.rows[0]?.n) === 1, failedEv.rows[0]?.n);
  }

  // --- 4e. Burst brake: first portraits render at most 2 at a time ------------
  {
    process.env.CHAR_FAKE_IMAGE_DELAY_MS = "150";
    // Three builds leased by three concurrent runners (BUILD_MAX_CONCURRENT=3),
    // so without the gate three portraits would overlap.
    for (const n of ["one", "two", "three"]) {
      const ideaB = (await store.createOrReopenIdea(USER_A, `burst idea ${n}`)).idea;
      const kickedB = await builder.enqueueBuilds(USER_A, ideaB.id, { asWritten: true });
      check(`burst: enqueued ${n}`, kickedB.ok === true, JSON.stringify(kickedB));
    }
    let peak = 0;
    const sampler = setInterval(() => {
      peak = Math.max(peak, builder.portraitRendersInFlight());
    }, 10);
    await Promise.all([drain(), drain(), drain()]);
    clearInterval(sampler);
    delete process.env.CHAR_FAKE_IMAGE_DELAY_MS;
    check("burst: a render actually went through the gate", peak >= 1, String(peak));
    check("burst: never more than 2 first portraits in flight", peak <= 2, String(peak));
  }

  // --- 5. TOTAL failure → refunded; retry re-charges ---------------------------
  failEnv("identity");
  const ideaT = (await store.createOrReopenIdea(USER_A, "a build that dies at identity")).idea;
  const beforeT = await wallet.getBalance(USER_A);
  const kickedT = await builder.enqueueBuilds(USER_A, ideaT.id, { asWritten: true });
  const bT = await memberOf(USER_A, kickedT.ok ? kickedT.members[0]?.memberRef : undefined);
  if (!bT) throw new Error("total-failure build failed to enqueue");
  await drain();
  const afterT = await wallet.getBalance(USER_A);
  check("refund: nothing landed → ledger nets zero", beforeT.balanceMicro === afterT.balanceMicro);
  check("refund: no stranded hold", afterT.heldMicro === 0);
  const detailT = await builder.getMemberDetail(USER_A, bT.id);
  check("refund: the API says so (charge='refunded')", detailT?.charge === "refunded");
  check(
    "refund: portrait never ran (no look to render)",
    detailT?.portraitBatch === null && detailT?.sections.portrait?.state === "pending",
  );
  const early = await builder.enqueuePortraitBatch(USER_A, bT.id);
  check(
    "batch: refused before the first portrait lands",
    early.ok === false && early.code === "portrait_not_ready",
  );

  failEnv("");
  const retriedT = await builder.retryBuildSection(USER_A, bT.id, "identity");
  check("refund-retry: accepted", retriedT.ok === true);
  await drain();
  {
    const movedT = beforeT.balanceMicro - (await wallet.getBalance(USER_A)).balanceMicro;
    const debitT = (await debitsOf(USER_A)).find((d) => d.meta?.memberId === bT.id);
    check(
      "refund-retry: a refunded build re-holds and is charged cost-plus on retry",
      typeof debitT?.meta?.baseCostMicro === "number" && movedT === chargeOf(debitT.meta.baseCostMicro) && movedT > 0,
      `moved ${movedT}, meta ${JSON.stringify(debitT?.meta)}`,
    );
  }
  check("refund-retry: completes", (await store.getMember(USER_A, bT.id))?.status === "ready");

  // --- 5a. the cap binds: an expensive build settles at the hold, never above --
  // settleTurn does NOT clamp to the reserve (it debits and alerts), so the
  // ceiling has to be the seam's — this is the case that proves a runaway host
  // can never overdraw a wallet through a build.
  {
    process.env.CHAR_FAKE_INFERENCE = "cost=0.05"; // 50,000 µ a stage × 6 ≫ HOLD / MARGIN_TARGET
    const ideaCap = (await store.createOrReopenIdea(USER_A, "a build whose stages cost a fortune")).idea;
    const beforeCap = await wallet.getBalance(USER_A);
    const kickedCap = await builder.enqueueBuilds(USER_A, ideaCap.id, { asWritten: true });
    const bCap = await memberOf(USER_A, kickedCap.ok ? kickedCap.members[0]?.memberRef : undefined);
    if (!bCap) throw new Error("cap build failed to enqueue");
    await drain();
    process.env.CHAR_FAKE_INFERENCE = FAKE_BASE;
    const afterCap = await wallet.getBalance(USER_A);
    const debitCap = (await debitsOf(USER_A)).find((d) => d.meta?.memberId === bCap.id);
    check(
      "cap: charged EXACTLY the frozen hold, recorded as a ceiling charge",
      beforeCap.balanceMicro - afterCap.balanceMicro === HOLD && debitCap?.meta?.chargeBasis === "ceiling",
      `moved ${beforeCap.balanceMicro - afterCap.balanceMicro}, meta ${JSON.stringify(debitCap?.meta)}`,
    );
    check(
      "cap: the real COGS is still on the row (the clamp is a signal, not a lie)",
      typeof debitCap?.meta?.baseCostMicro === "number" && debitCap.meta.baseCostMicro * MARGIN_TARGET > HOLD,
    );
    check("cap: nothing held, nothing overdrawn", afterCap.heldMicro === 0 && afterCap.balanceMicro >= 0);
    check("cap: the build still completed", (await store.getMember(USER_A, bCap.id))?.status === "ready");
  }

  // --- 5b. a total failure hands the PICKED CARD back --------------------------
  // The pick is claimed when the build starts, and nothing used to hand it back:
  // a build that delivered nothing ate its suggestion permanently. The deck is
  // `status = 'dealt'` only, so an idea whose every card had been picked — some
  // for builds that failed — showed an empty deck under a disabled Build button,
  // escapable only by paying for a fresh hand. The money already said the build
  // never happened; the deck has to say it too.
  failEnv("identity");
  const ideaR = (await store.createOrReopenIdea(USER_A, "a picked card whose build dies")).idea;
  const sugR = await store.recordSuggestion(USER_A, ideaR.id, {
    name: "Released Renata",
    hook: "h",
    blurb: "b",
    gender: "female",
    age: 34,
    tags: ["t"],
    status: "dealt",
  });
  const kickedR = await builder.enqueueBuilds(USER_A, ideaR.id, { suggestionRefs: [sugR ?? ""] });
  const firstMemberRef = kickedR.ok ? kickedR.members[0]?.memberRef : undefined;
  check("release: build accepted", kickedR.ok === true, JSON.stringify(kickedR));
  check(
    "release: the card is claimed while the build runs",
    (await store.listSuggestions(USER_A, ideaR.id, { statuses: ["dealt"] })).length === 0,
  );
  await drain();
  const bR = await memberOf(USER_A, firstMemberRef);
  check(
    "release: nothing landed → refunded",
    bR ? (await builder.getMemberDetail(USER_A, bR.id))?.charge === "refunded" : false,
  );
  check(
    "release: the card is back in the deck, buildable again",
    (await store.listSuggestions(USER_A, ideaR.id, { statuses: ["dealt"] })).some(
      (x) => x.id === sugR,
    ),
  );

  // …and re-picking it RESUMES the same character. A fresh lineage here would
  // leave the failed one orphaned on the cast page and in `castCount` forever.
  failEnv("");
  const rebuilt = await builder.enqueueBuilds(USER_A, ideaR.id, { suggestionRefs: [sugR ?? ""] });
  check(
    "release: a re-pick re-enters the SAME member, never a twin",
    rebuilt.ok === true && rebuilt.members[0]?.memberRef === firstMemberRef,
    JSON.stringify(rebuilt),
  );
  await drain();
  check("release: the cast still holds exactly one member", (await store.listCast(USER_A, ideaR.id)).length === 1);
  check("release: the resumed build completes", (await memberOf(USER_A, firstMemberRef))?.status === "ready");

  // --- 5c. a RESUMED build charges what the dead pass spent (audit F3) --------
  // The harness cannot kill a pass mid-flight (see §6a), so the dead pass is
  // built from the real writers: the runner's own hold, and the settle anchor
  // `mark()` writes on every landing — X stands for the legs pass 1 landed.
  {
    const X = 7 * FAKE_STAGE_MICRO;
    await fund(USER_G, HOLD * 4);
    const crashed = async (label: string, sql: string) => {
      const idea = (await store.createOrReopenIdea(USER_G, label)).idea;
      const k = await builder.enqueueBuilds(USER_G, idea.id, { asWritten: true });
      const m = await memberOf(USER_G, k.ok ? k.members[0]?.memberRef : undefined);
      if (!m) throw new Error(`${label}: failed to enqueue`);
      const r = await wallet.reserveForTurn({
        userId: USER_G,
        maxCostMicro: HOLD,
        priceKnown: true,
        model: builder.CREATOR_BUILD_RESERVE_MODEL,
      });
      if (!r.ok) throw new Error(`${label}: hold refused`);
      await wallet.recordSettleInputs({
        userId: USER_G,
        reserveId: r.reserveId,
        actualCostMicro: chargeOf(X),
        cogs: wallet.cogsFromQuote(X, true),
        meta: { kind: builder.CREATOR_BUILD_LEDGER_META_KIND, memberId: m.id },
      });
      await pgPool.query(
        `UPDATE creator_cast_member SET charge = 'held', reserve_id = $2, updated_at = $3 ${sql} WHERE id = $1`,
        [m.id, r.reserveId, Date.now()],
      );
      return { m, reserveId: r.reserveId };
    };
    const reserveStatus = async (id: string) =>
      (await pgPool.query<{ status: string }>(`SELECT status FROM wallet_reserve WHERE id = $1`, [id])).rows[0]?.status;

    // Stalled: identity landed, then the pass kept dying. Before F3 the stall
    // settled 0 → reserve `settled`, NO debit, the hold simply gone.
    const stall = await crashed(
      "a build whose resume stalls",
      `, attempts = 99, sections = sections || jsonb_build_object('identity', jsonb_build_object('state', 'done', 'error', null, 'at', $3::bigint))`,
    );
    const beforeS = await wallet.getBalance(USER_G);
    await drain();
    const afterS = await wallet.getBalance(USER_G);
    const debitS = (await debitsOf(USER_G)).filter((d) => d.meta?.memberId === stall.m.id);
    check(
      "F3 stall: the stalled resume debits the dead pass's COGS × MARGIN_TARGET — once, not $0",
      debitS.length === 1 &&
        debitS[0]?.meta?.baseCostMicro === X &&
        beforeS.balanceMicro - afterS.balanceMicro === chargeOf(X) &&
        chargeOf(X) === Math.round(X * MARGIN_TARGET) &&
        debitS[0]?.meta?.chargeBasis === "provider_cost",
      `debits ${JSON.stringify(debitS.map((d) => d.meta))}, moved ${beforeS.balanceMicro - afterS.balanceMicro}`,
    );
    check(
      "F3 stall: reserve settled, nothing held",
      (await reserveStatus(stall.reserveId)) === "settled" && afterS.heldMicro === 0,
    );
    check(
      "F3 stall: the blocking sections went failed/stalled",
      (await store.getMember(USER_G, stall.m.id))?.sections.lore?.error === "stalled",
    );

    // Resumed and finished: the debit covers BOTH passes — the anchor plus a
    // whole clean pass (base1), not the second pass alone.
    const resumed = await crashed("a build whose resume finishes", "");
    const beforeR = await wallet.getBalance(USER_G);
    await drain();
    const afterR = await wallet.getBalance(USER_G);
    const debitR = (await debitsOf(USER_G)).filter((d) => d.meta?.memberId === resumed.m.id);
    const baseR = debitR[0]?.meta?.baseCostMicro;
    check("F3 resume: the resumed build completes", (await store.getMember(USER_G, resumed.m.id))?.status === "ready");
    check(
      "F3 resume: one debit for both passes' legs (anchor + this pass)",
      debitR.length === 1 && typeof base1 === "number" && baseR === X + base1,
      `base ${baseR}, expected ${X} + ${base1}`,
    );
    check(
      "F3 resume: charged COGS × MARGIN_TARGET through the seam, under the cap, nothing held",
      typeof baseR === "number" &&
        beforeR.balanceMicro - afterR.balanceMicro === Math.round(baseR * MARGIN_TARGET) &&
        debitR[0]?.meta?.chargeBasis === "provider_cost" &&
        (await reserveStatus(resumed.reserveId)) === "settled" &&
        afterR.heldMicro === 0,
      `moved ${beforeR.balanceMicro - afterR.balanceMicro}, meta ${JSON.stringify(debitR[0]?.meta)}`,
    );
  }

  // --- 6. the balance gate is all-or-nothing ----------------------------------
  const ideaB = (await store.createOrReopenIdea(USER_B, IDEA)).idea;
  const sb1 = await store.recordSuggestion(USER_B, ideaB.id, {
    name: "One",
    hook: "h",
    blurb: "b",
    gender: "female",
    age: 34,
    tags: ["t1"],
    status: "dealt",
  });
  const sb2 = await store.recordSuggestion(USER_B, ideaB.id, {
    name: "Two",
    hook: "h",
    blurb: "b",
    gender: "female",
    age: 34,
    tags: ["t2"],
    status: "dealt",
  });
  const broke = await builder.enqueueBuilds(USER_B, ideaB.id, { suggestionRefs: [sb1 ?? ""] });
  check(
    "402: a zero wallet is refused with both figures",
    broke.ok === false &&
      broke.code === "insufficient_balance" &&
      broke.requiredMicro === HOLD &&
      broke.availableMicro === 0,
  );
  await fund(USER_B, HOLD); // covers ONE build's hold, not two
  const half = await builder.enqueueBuilds(USER_B, ideaB.id, {
    suggestionRefs: [sb1 ?? "", sb2 ?? ""],
  });
  check(
    "402: N picks with balance for N-1 refuses ALL (never silently fewer)",
    half.ok === false && half.code === "insufficient_balance" && half.requiredMicro === HOLD * 2,
  );
  check(
    "402: the refused picks stay dealt (claim rolled back)",
    (await store.listSuggestions(USER_B, ideaB.id, { statuses: ["dealt"] })).length === 2,
  );
  check(
    "402: no character row was created",
    (await store.listCast(USER_B, ideaB.id)).length === 0,
  );

  // --- 6a. a wallet drained BETWEEN enqueue and run parks the build -----------
  // The enqueue gate above refuses before a runner exists; this is the other
  // door — funds gone by the time the runner reserves. The build must go IDLE
  // (next_attempt_at NULL) and wait for a human, not spin on the lease.
  // NOTE: this does NOT cover the sibling `setCharge` id fix in that branch —
  // that one only shows after a process death mid-pass, which this harness has
  // no seam to inject.
  {
    await fund(USER_E, HOLD);
    const ideaE = (await store.createOrReopenIdea(USER_E, "drained idea")).idea;
    const kickedE = await builder.enqueueBuilds(USER_E, ideaE.id, { asWritten: true });
    check("drained: enqueued while funded", kickedE.ok === true, JSON.stringify(kickedE));
    const refE = (await store.listCast(USER_E, ideaE.id))[0]?.memberRef;
    const memberE = refE ? await store.resolveMemberRef(USER_E, refE) : null;
    if (!memberE) throw new Error("drained build failed to enqueue");
    // Spend the balance out from under the queued build.
    await pgPool.query(`UPDATE wallet SET balance_micro = 0 WHERE user_id = $1`, [USER_E]);
    await drain();
    const parked = await pgPool.query<{ next_attempt_at: string | null; attempts: number }>(
      `SELECT next_attempt_at, attempts FROM creator_cast_member WHERE id = $1`,
      [memberE.id],
    );
    check(
      "drained: the build is parked, not spinning",
      parked.rows[0]?.next_attempt_at === null && Number(parked.rows[0]?.attempts) <= 2,
      JSON.stringify(parked.rows[0]),
    );
    const mE = await store.getMember(USER_E, memberE.id);
    check(
      "drained: the blocking section says insufficient_balance",
      Object.values(mE?.sections ?? {}).some((x) => typeof x === "object" && x.error === "insufficient_balance"),
      JSON.stringify(mE?.sections),
    );
  }

  // --- 6b. the CLAIM is all-or-nothing, and preserves pick order ---------------
  // §6 never reaches the claim — it refuses on balance first. Fund USER_B
  // properly so a MIXED selection gets past the wallet and into the claim
  // itself: the good id flips dealt → picked, the bad one can't match, and the
  // whole statement must revert. A suggestion stranded in `picked` is owned by
  // no build and can never satisfy the `status = 'dealt'` claim predicate
  // again — unrecoverable without manual SQL, which is why the claim is ONE
  // statement in ONE transaction rather than a loop with a JS unwind.
  await fund(USER_B, HOLD); // 2 × HOLD total — covers the two picks below
  const mixed = await builder.enqueueBuilds(USER_B, ideaB.id, {
    suggestionRefs: [sb1 ?? "", "nope"],
  });
  check(
    "claim: one unclaimable id refuses the WHOLE selection",
    mixed.ok === false && mixed.code === "invalid_selection",
    JSON.stringify(mixed),
  );
  check(
    "claim: the good pick reverted to dealt, not stranded in picked",
    (await store.listSuggestions(USER_B, ideaB.id, { statuses: ["dealt"] })).length === 2,
  );
  check(
    "claim: a refused claim builds nothing",
    (await store.listCast(USER_B, ideaB.id)).length === 0,
  );

  // RETURNING has NO ordering guarantee, so the claim re-keys by the user's pick
  // order — the order the build tab strip, the cast grid and the library's
  // newest-first sort all render by. Picked REVERSED here, so a DB-natural
  // (insertion) order fails this.
  const inOrder = await builder.enqueueBuilds(USER_B, ideaB.id, {
    suggestionRefs: [sb2 ?? "", sb1 ?? ""],
  });
  check("claim: a fully claimable selection is accepted", inOrder.ok === true, JSON.stringify(inOrder));
  if (inOrder.ok) {
    const names: (string | undefined)[] = [];
    for (const m of inOrder.members) {
      const member = await memberOf(USER_B, m.memberRef);
      names.push(member ? (await chars.getCharacterById(USER_B, member.lineageId))?.name : undefined);
    }
    check(
      "claim: builds come back in the user's pick order, not the database's",
      names.join(",") === "Two,One",
      names.join(","),
    );
  }
  // Drop the queued builds so the global drain()s below stay USER_A's.
  await pgPool.query(`DELETE FROM creator_cast_member WHERE user_id = $1`, [USER_B]);

  // --- 7. reroll: one section, wand-priced, restorable -------------------------
  const beforeR = await wallet.getBalance(USER_A);
  const buildDebitsBeforeR = (await debitsOf(USER_A)).filter((d) => d.meta?.kind === builder.CREATOR_BUILD_LEDGER_META_KIND).length;
  const beforeCard = await chars.getCharacterById(USER_A, b1.lineageId);
  process.env.CHAR_FAKE_INFERENCE = `reply={"personality":"rerolled personality (fake)"};${FAKE_BASE}`;
  const rerolled = await builder.rerollSection(USER_A, b1.id, "personality");
  check("reroll: accepted on a landed section", rerolled.ok === true, JSON.stringify(rerolled));
  const afterCard = await chars.getCharacterById(USER_A, b1.lineageId);
  check(
    "reroll: the section changed",
    afterCard?.personality === "rerolled personality (fake)",
    afterCard?.personality,
  );
  check(
    "reroll: siblings byte-identical",
    afterCard?.description === beforeCard?.description &&
      afterCard?.scenario === beforeCard?.scenario &&
      afterCard?.firstMessage === beforeCard?.firstMessage &&
      afterCard?.name === beforeCard?.name,
  );
  const afterR = await wallet.getBalance(USER_A);
  const buildDebits = (await debitsOf(USER_A)).filter((d) => d.meta?.kind === builder.CREATOR_BUILD_LEDGER_META_KIND);
  check(
    "reroll: charged separately (the wand's per-token debit, not a build debit)",
    beforeR.balanceMicro > afterR.balanceMicro &&
      buildDebits.length === buildDebitsBeforeR,
    `moved ${beforeR.balanceMicro - afterR.balanceMicro}, build debits ${buildDebitsBeforeR} → ${buildDebits.length}`,
  );
  const rerollRun = await pgPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM llm_task_run WHERE user_id = $1 AND task = 'creator_build_personality'`,
    [USER_A],
  );
  check("reroll: traceable as an llm_task_run row (the wand machinery)", Number(rerollRun.rows[0]?.n) === 1);

  // Old version restorable: the pre-reroll snapshot is in the history.
  const history = await chars.listCharacterHistory(USER_A, b1.lineageId);
  check("reroll: history kept the old version", history.length >= 2);
  const prevEntry = history.find((h) => h.cardId === beforeCard?.cardId);
  check("reroll: the exact pre-reroll snapshot is addressable", Boolean(prevEntry));
  if (prevEntry) {
    await chars.revertCharacter(USER_A, b1.lineageId, prevEntry.cardId);
    const reverted = await chars.getCharacterById(USER_A, b1.lineageId);
    check(
      "reroll: restore-previous brings the old text back",
      reverted?.personality === beforeCard?.personality,
    );
  }

  // Lore reroll: replaces only the build's own entries; stashes the previous.
  const manual = book1
    ? await lorebooks.addEntry(USER_A, book1.id, {
        title: "User-added entry",
        keys: ["user-added"],
        content: "The user wrote this by hand.",
      })
    : null;
  const rerolledLore = [1, 2, 3, 4].map(
    (n) => `{"title":"Rerolled lore ${n}","keys":["reroll-${n}"],"content":"Rerolled fact ${n}."}`,
  );
  process.env.CHAR_FAKE_INFERENCE = `reply={"entries":[${rerolledLore.join(",")}]};${FAKE_BASE}`;
  const loreReroll = await builder.rerollSection(USER_A, b1.id, "lore");
  process.env.CHAR_FAKE_INFERENCE = FAKE_BASE;
  check("reroll(lore): accepted", loreReroll.ok === true, JSON.stringify(loreReroll));
  const book2 = book1 ? await lorebooks.getLorebook(USER_A, book1.id) : null;
  check(
    "reroll(lore): the user's own entry survives",
    Boolean(book2?.entries.some((e) => e.id === manual?.id)),
  );
  check(
    "reroll(lore): build entries were replaced (4 fresh + 1 manual)",
    book2?.entries.length === 5 &&
      book2.entries.filter((e) => e.title.startsWith("Rerolled lore")).length === 4 &&
      !book2.entries.some((e) => e.title.startsWith("Fake lore")),
    `${book2?.entries.length}`,
  );
  const prevLore = await pgPool.query<{ prev_lore: unknown }>(
    `SELECT prev_lore FROM creator_cast_member WHERE id = $1`,
    [b1.id],
  );
  check(
    "reroll(lore): the replaced entries are stashed for restore",
    Array.isArray(prevLore.rows[0]?.prev_lore) && (prevLore.rows[0]?.prev_lore as unknown[]).length === 4,
  );

  // ...and the stash is REACHABLE: §03's ⋯ "restore previous" for the one
  // section outside the card snapshot chain. The assertion above only proves
  // the column; this proves the contract.
  const restorableWire = await builder.getMemberDetail(USER_A, b1.id);
  check("restore(lore): the sheet is told a previous version exists", restorableWire?.loreRestorable === true);
  const restored = await builder.restoreLore(USER_A, b1.id);
  check("restore(lore): accepted", restored.ok === true, JSON.stringify(restored));
  const book3 = book1 ? await lorebooks.getLorebook(USER_A, book1.id) : null;
  check(
    "restore(lore): the pre-reroll entries are back",
    book3?.entries.filter((e) => e.title.startsWith("Fake lore")).length === 4 &&
      !book3.entries.some((e) => e.title.startsWith("Rerolled lore")),
    `${book3?.entries.map((e) => e.title).join("|")}`,
  );
  check(
    "restore(lore): the user's own entry is still untouchable",
    Boolean(book3?.entries.some((e) => e.id === manual?.id)) && book3?.entries.length === 5,
  );
  // Symmetric: restoring stashes what it replaced, so the door swings both ways.
  const restoredBack = await builder.restoreLore(USER_A, b1.id);
  const book4 = book1 ? await lorebooks.getLorebook(USER_A, book1.id) : null;
  check(
    "restore(lore): undoes itself (the rerolled hand comes back)",
    restoredBack.ok === true &&
      book4?.entries.filter((e) => e.title.startsWith("Rerolled lore")).length === 4,
  );
  // A build that never rerolled its lore has nothing to restore — the ⋯ item
  // must not offer a door to nowhere.
  const neverRerolled = await builder.restoreLore(USER_A, b2.id);
  check(
    "restore(lore): refused when nothing is stashed",
    neverRerolled.ok === false && neverRerolled.code === "nothing_to_restore",
    JSON.stringify(neverRerolled),
  );
  check(
    "restore(lore): the sheet doesn't offer it either",
    (await builder.getMemberDetail(USER_A, b2.id))?.loreRestorable === false,
  );
  check(
    "isolation: B cannot restore A's lore",
    (await builder.restoreLore(USER_B, b1.id)).ok === false,
  );

  // Busy guard: a queued pass blocks rerolls (the double-writer hazard).
  await pgPool.query(`UPDATE creator_cast_member SET next_attempt_at = 1 WHERE id = $1`, [
    b1.id,
  ]);
  const busy = await builder.rerollSection(USER_A, b1.id, "personality");
  check("reroll: refused while the pipeline owns the card", busy.ok === false && busy.code === "build_busy");
  check(
    "exclusive-write: guard agrees while a pass is queued",
    (await builder.buildHasExclusiveWrite(USER_A, b1.lineageId)) === true,
  );
  await pgPool.query(`UPDATE creator_cast_member SET next_attempt_at = NULL WHERE id = $1`, [
    b1.id,
  ]);

  // --- 8. portrait batches: exactly 2, one in flight, gallery-kept -------------
  const beforeP = await wallet.getBalance(USER_A);
  const batch1 = await builder.enqueuePortraitBatch(USER_A, b1.id);
  check("batch: accepted with the disclosed price", batch1.ok === true && batch1.priceMicro === IMG_PRICE * 2);
  const dup = await builder.enqueuePortraitBatch(USER_A, b1.id);
  check("batch: ONE in flight per character (second tap 409s)", dup.ok === false && dup.code === "batch_in_flight");
  await drain();
  const afterP = await wallet.getBalance(USER_A);
  check(
    "batch: exactly 2 renders, charged separately at the image price",
    beforeP.balanceMicro - afterP.balanceMicro === IMG_PRICE * 2,
    `moved ${beforeP.balanceMicro - afterP.balanceMicro}`,
  );
  const gallery = await imageLib.listUserImages(USER_A, {
    kind: "character",
    characterLineageId: b1.lineageId,
  });
  check("batch: every render kept in the gallery (1 + 2)", gallery.length === 3, `${gallery.length}`);
  const cAfterBatch = await chars.getCharacterById(USER_A, b1.lineageId);
  check(
    "batch: never overwrites the avatar (tap = the only switch)",
    cAfterBatch?.avatarHash === images1[0]?.hash,
  );
  const batchRow = await pgPool.query<{ status: string; image_ids: string[] }>(
    `SELECT status, image_ids FROM creator_portrait_batch WHERE member_id = $1`,
    [b1.id],
  );
  check(
    "batch: terminal row records both deliveries",
    batchRow.rows[0]?.status === "done" && batchRow.rows[0]?.image_ids.length === 2,
  );
  const rearm = await builder.enqueuePortraitBatch(USER_A, b1.id);
  check("batch: re-arms after the last one lands", rearm.ok === true);
  if (rearm.ok) {
    // A failing look → both renders fail → nothing charged, batch failed.
    const beforeFailBatch = await wallet.getBalance(USER_A);
    await setVisualOutfit(b1.id, "FAKE_IMAGE_FAIL broken coat");
    await drain();
    const afterFailBatch = await wallet.getBalance(USER_A);
    check(
      "batch: failed renders are refunded by construction",
      beforeFailBatch.balanceMicro === afterFailBatch.balanceMicro && afterFailBatch.heldMicro === 0,
    );
    const failedRow = await pgPool.query<{ status: string }>(
      `SELECT status FROM creator_portrait_batch WHERE id = $1`,
      [rearm.batchId],
    );
    check("batch: the failed batch is terminal (slot freed)", failedRow.rows[0]?.status === "failed");
    // C-M6: ONE of two fails (the fake times out once per PROMPT; the two
    // candidates share it) → `done` but SHORT, `failure` on the wire, and only
    // the delivered candidate charged. The outfit must differ from the fake
    // blueprint's own `<marker> oilskin coat` (§4d already spent that prompt's
    // once in this process).
    await setVisualOutfit(b1.id, "FAKE_IMAGE_TIMEOUT_ONCE short-batch coat");
    const shortBatch = await builder.enqueuePortraitBatch(USER_A, b1.id);
    check("batch: re-arms after a failed batch", shortBatch.ok === true);
    if (shortBatch.ok) {
      const beforeShort = await wallet.getBalance(USER_A);
      await drain();
      const afterShort = await wallet.getBalance(USER_A);
      const shortRow = await pgPool.query<{ status: string; image_ids: string[]; failure: string | null }>(
        `SELECT status, image_ids, failure FROM creator_portrait_batch WHERE id = $1`,
        [shortBatch.batchId],
      );
      check(
        "batch: a 1-of-2 delivery lands done + short with the failure recorded",
        shortRow.rows[0]?.status === "done" &&
          shortRow.rows[0]?.image_ids.length === 1 &&
          shortRow.rows[0]?.failure === "generation_failed",
        JSON.stringify(shortRow.rows[0]),
      );
      const shortDetail = await builder.getMemberDetail(USER_A, b1.id);
      check(
        "wire: the short batch says delivered < requested and carries failure",
        shortDetail?.portraitBatch?.status === "done" &&
          shortDetail.portraitBatch.delivered === 1 &&
          shortDetail.portraitBatch.requested === 2 &&
          shortDetail.portraitBatch.failure === "generation_failed",
        JSON.stringify(shortDetail?.portraitBatch),
      );
      check(
        "batch: only the delivered candidate is charged",
        beforeShort.balanceMicro - afterShort.balanceMicro === IMG_PRICE && afterShort.heldMicro === 0,
        `moved ${beforeShort.balanceMicro - afterShort.balanceMicro}`,
      );
    }
    // --- 8b. PARKED behind the tap bucket (2026-09-17) -----------------------
    // The reported defect: a "+2" tap took 8 s of rendering and 70-92 s of wall
    // clock, and the card looked identical either way. `CHAR_IMAGE_RATE_PER_MIN`
    // was 5 and one tap is TWO renders, so the third tap put the batch in a
    // penalty box for the rest of the minute while the strip pulsed "rendering".
    // Three things have to hold: only what was BLOCKED comes back (the sibling
    // that landed is neither re-rendered nor re-charged), the row says WHY it is
    // waiting so the wire can, and a wait does not spend a `stalled` attempt.
    //
    // The bucket is tripped for real (perMin() is read per call) rather than
    // faked, so this exercises the same code path a user hits.
    await setVisualOutfit(b1.id, "parked coat");
    const clearImageBucket = () =>
      pgPool.query(`DELETE FROM chat_rate_hit WHERE bucket = 'image_generate' AND user_id = $1`, [
        USER_A,
      ]);
    const parkRow = async (id: string) =>
      (
        await pgPool.query<{
          status: string;
          image_ids: string[];
          attempts: number;
          waiting: string | null;
          next_attempt_at: string | null;
        }>(
          `SELECT status, image_ids, attempts, waiting, next_attempt_at
             FROM creator_portrait_batch WHERE id = $1`,
          [id],
        )
      ).rows[0];
    await clearImageBucket();
    process.env.CHAR_IMAGE_RATE_PER_MIN = "1";
    const parked = await builder.enqueuePortraitBatch(USER_A, b1.id);
    check("batch-parked: re-arms after the short batch", parked.ok === true);
    if (parked.ok) {
      const beforePark = await wallet.getBalance(USER_A);
      // ONE pass only — `drain()` would loop until the batch is terminal, and a
      // parked batch is due again immediately in a fake clock's eyes.
      await builder.runDuePortraitBatches();
      const p1 = await parkRow(parked.batchId);
      check(
        "batch-parked: one candidate lands, the blocked one leaves the batch queued",
        p1?.status === "queued" && p1.image_ids.length === 1,
        JSON.stringify(p1),
      );
      check(
        "batch-parked: the row records WHY it is waiting (not silence)",
        p1?.waiting === "rate_limited" && Number(p1.next_attempt_at) > Date.now(),
        JSON.stringify(p1),
      );
      check(
        "batch-parked: waiting behind the brake costs no `stalled` attempt",
        p1?.attempts === 0,
        `attempts=${p1?.attempts}`,
      );
      const parkedDetail = await builder.getMemberDetail(USER_A, b1.id);
      check(
        "wire: the parked batch says waiting + why + for how long (not 'rendering')",
        parkedDetail?.portraitBatch?.status === "queued" &&
          parkedDetail.portraitBatch.waiting?.reason === "rate_limited" &&
          (parkedDetail.portraitBatch.waiting?.sec ?? 0) > 0,
        JSON.stringify(parkedDetail?.portraitBatch),
      );
      const midPark = await wallet.getBalance(USER_A);
      check(
        "batch-parked: exactly ONE render charged so far (the blocked one cost nothing)",
        beforePark.balanceMicro - midPark.balanceMicro === IMG_PRICE && midPark.heldMicro === 0,
        `moved ${beforePark.balanceMicro - midPark.balanceMicro}`,
      );
      // The window rolls: the outstanding candidate — and ONLY it — re-renders.
      await clearImageBucket();
      process.env.CHAR_IMAGE_RATE_PER_MIN = "0";
      await pgPool.query(`UPDATE creator_portrait_batch SET next_attempt_at = 0 WHERE id = $1`, [
        parked.batchId,
      ]);
      await drain();
      const p2 = await parkRow(parked.batchId);
      check(
        "batch-parked: the resumed pass renders the outstanding candidate only (2, never 3)",
        p2?.status === "done" && p2.image_ids.length === 2 && p2.waiting === null,
        JSON.stringify(p2),
      );
      const afterPark = await wallet.getBalance(USER_A);
      check(
        "batch-parked: the delivered candidate is never re-charged (2 renders, 2 debits)",
        afterPark.balanceMicro === beforePark.balanceMicro - IMG_PRICE * 2 && afterPark.heldMicro === 0,
        `moved ${beforePark.balanceMicro - afterPark.balanceMicro}`,
      );
    }
    process.env.CHAR_IMAGE_RATE_PER_MIN = "0";
    await clearImageBucket();

    // C-M7 (2026-09-10): the BATCH is durable too. It used to run on the
    // interactive 90 s budget with a deadline that CANCELLED the job, so a
    // scale-to-zero endpoint ate the whole budget on a cold start and both
    // candidates died mid-boot — a `failed` batch, nothing rendered, and a rail
    // that rendered NOTHING because its only notice was gated on `done`.
    await setVisualOutfit(b1.id, "FAKE_IMAGE_PENDING handoff coat");
    const pending = await builder.enqueuePortraitBatch(USER_A, b1.id);
    check("batch-durable: re-arms after the parked batch", pending.ok === true);
    if (pending.ok) {
      const { sweepImageRenderTasks } = await import("../src/lib/images/render-tasks.ts");
      const batchRowOf = async (id: string) =>
        (
          await pgPool.query<{ status: string; image_ids: string[]; failure: string | null }>(
            `SELECT status, image_ids, failure FROM creator_portrait_batch WHERE id = $1`,
            [id],
          )
        ).rows[0];
      const beforePending = await wallet.getBalance(USER_A);
      await drain();
      const handedOff = await batchRowOf(pending.batchId);
      check(
        "batch-durable: the pass leaves the batch QUEUED, nothing delivered yet",
        handedOff?.status === "queued" && handedOff.image_ids.length === 0,
        JSON.stringify(handedOff),
      );
      const openTasks = await pgPool.query<{ status: string; reserve_id: string | null }>(
        `SELECT status, reserve_id FROM image_render_task WHERE origin = 'portrait_batch' AND origin_ref = $1`,
        [pending.batchId],
      );
      check(
        "batch-durable: BOTH candidates own a portrait_batch task id",
        openTasks.rows.length === 2 && openTasks.rows.every((r) => r.status === "pending"),
        JSON.stringify(openTasks.rows),
      );
      check(
        "batch-durable: a handed-off render KEEPS its hold (never refunded early)",
        openTasks.rows.every((r) => r.reserve_id !== null) &&
          (await wallet.getBalance(USER_A)).heldMicro === IMG_PRICE * 2,
        `held ${(await wallet.getBalance(USER_A)).heldMicro}`,
      );
      const midDetail = await builder.getMemberDetail(USER_A, b1.id);
      check(
        "batch-durable: the wire still says queued, so the tap stays busy (no double-spend)",
        midDetail?.portraitBatch?.status === "queued",
      );
      // A re-lease while the sweeper still owns both renders must be a NO-OP:
      // it must not re-render, and it must not call a live batch `stalled`.
      await pgPool.query(`UPDATE creator_portrait_batch SET next_attempt_at = 0, attempts = 99 WHERE id = $1`, [
        pending.batchId,
      ]);
      await drain();
      const stillOpen = await batchRowOf(pending.batchId);
      check(
        "batch-durable: a re-lease with everything in flight neither re-renders nor stalls it",
        stillOpen?.status === "queued" &&
          Number(
            (
              await pgPool.query<{ n: string }>(
                `SELECT count(*) AS n FROM image_render_task WHERE origin_ref = $1`,
                [pending.batchId],
              )
            ).rows[0]?.n ?? 0,
          ) === 2,
        JSON.stringify(stillOpen),
      );
      const swept = await sweepImageRenderTasks();
      check("batch-durable: the sweep delivers both late renders", swept.delivered === 2, JSON.stringify(swept));
      const settled = await batchRowOf(pending.batchId);
      check(
        "batch-durable: the LAST delivery closes the batch done with both images",
        settled?.status === "done" && settled.image_ids.length === 2 && settled.failure === null,
        JSON.stringify(settled),
      );
      const afterPending = await wallet.getBalance(USER_A);
      check(
        "batch-durable: both late renders settle at the image price, nothing left held",
        beforePending.balanceMicro - afterPending.balanceMicro === IMG_PRICE * 2 &&
          afterPending.heldMicro === 0,
        `moved ${beforePending.balanceMicro - afterPending.balanceMicro}`,
      );

      // The failure twin: every candidate handed off, every one lost. The batch
      // must settle `failed` (not hang queued) and refund both holds — this is
      // the exact shape the 2026-09-10 cold start produced.
      await setVisualOutfit(b1.id, "FAKE_IMAGE_PENDING_FAIL handoff coat");
      const lost = await builder.enqueuePortraitBatch(USER_A, b1.id);
      check("batch-durable: re-arms after a delivered batch", lost.ok === true);
      if (lost.ok) {
        const beforeLost = await wallet.getBalance(USER_A);
        await drain();
        check(
          "batch-durable-fail: still handed off, still queued",
          (await batchRowOf(lost.batchId))?.status === "queued",
        );
        const sweptLost = await sweepImageRenderTasks();
        check("batch-durable-fail: the sweep marks both jobs failed", sweptLost.failed === 2, JSON.stringify(sweptLost));
        const failedBatch = await batchRowOf(lost.batchId);
        check(
          "batch-durable-fail: nothing landed → the batch is terminal `failed`, slot freed",
          failedBatch?.status === "failed" && failedBatch.image_ids.length === 0,
          JSON.stringify(failedBatch),
        );
        const afterLost = await wallet.getBalance(USER_A);
        check(
          "batch-durable-fail: both holds refunded by construction",
          beforeLost.balanceMicro === afterLost.balanceMicro && afterLost.heldMicro === 0,
        );
        const lostDetail = await builder.getMemberDetail(USER_A, b1.id);
        check(
          "wire: a fully-failed batch reaches the rail as failed + 0 of 2 (it used to render nothing)",
          lostDetail?.portraitBatch?.status === "failed" &&
            lostDetail.portraitBatch.delivered === 0 &&
            lostDetail.portraitBatch.requested === 2,
          JSON.stringify(lostDetail?.portraitBatch),
        );
        check("batch-durable: no render task is left open", (await sweepImageRenderTasks()).polled === 0);
        const { __resetFailureWatchForTest } = await import("../src/lib/images/failure-watch.ts");
        __resetFailureWatchForTest();
      }
    }
    await setVisualOutfit(b1.id, "patched oilskin coat");
  }
  // --- 9. isolation ------------------------------------------------------------
  check("isolation: B cannot read A's build", (await builder.getMemberDetail(USER_B, b1.id)) === null);
  check(
    "isolation: B cannot retry A's sections",
    (await builder.retryBuildSection(USER_B, b1.id, "story")).ok === false,
  );
  check(
    "isolation: B cannot reroll A's sections",
    (await builder.rerollSection(USER_B, b1.id, "personality")).ok === false,
  );
  check(
    "isolation: B cannot batch A's portraits",
    (await builder.enqueuePortraitBatch(USER_B, b1.id)).ok === false,
  );
  check(
    "isolation: B cannot build on A's idea",
    (await builder.enqueueBuilds(USER_B, ideaA.id, { asWritten: true })).ok === false,
  );

  // --- 9b. the per-user brake on platform-paid taps ----------------------------
  // Not an annotation contract — the abuse guard the wallet cannot be: the
  // stages and the included first portrait are PLATFORM-paid, a build that
  // lands nothing is refunded, and `retry` is free by design. USER_C has NO
  // balance, so exhausting the budget costs nothing, which also proves the
  // ordering: the brake runs before the money gate.
  const ideaC = (await store.createOrReopenIdea(USER_C, "a build farm")).idea;
  const brakeCodes: string[] = [];
  for (let i = 0; i <= BUILD_DAY_BUDGET; i++) {
    const attempt = await builder.enqueueBuilds(USER_C, ideaC.id, { asWritten: true });
    brakeCodes.push(attempt.ok ? "ok" : attempt.code);
  }
  check(
    "brake: a normal session is never refused (the money gate is what stops C)",
    brakeCodes.slice(0, BUILD_DAY_BUDGET).every((c) => c !== "rate_limited"),
    brakeCodes.join(","),
  );
  check("brake: past the day's budget it refuses", brakeCodes[BUILD_DAY_BUDGET] === "rate_limited", brakeCodes[BUILD_DAY_BUDGET]);
  const brakeRefusal = await builder.enqueueBuilds(USER_C, ideaC.id, { asWritten: true });
  check(
    "brake: the refusal says when to come back",
    brakeRefusal.ok === false && (brakeRefusal.retryAfterSec ?? 0) > 0,
  );
  check("brake: nothing was charged", (await wallet.getBalance(USER_C)).balanceMicro === 0);
  const mintedC = await pgPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM character_lineage WHERE user_id = $1`,
    [USER_C],
  );
  check("brake: no character rows were minted", Number(mintedC.rows[0]?.n) === 0);

  // The FREE retry shares the bucket — it is the tap that most needs it, since
  // nothing about it touches the wallet. Burn USER_A's remaining budget with
  // refused taps (a refusal still costs a tap, by design), then retry.
  for (let i = 0; i < 25; i++) {
    const r = await builder.enqueueBuilds(USER_A, ideaA.id, { suggestionRefs: ["nope"] });
    if (!r.ok && r.code === "rate_limited") break;
  }
  // A genuinely failed section to retry (§6's retry repaired the real one), so
  // the refusal below is the BRAKE and not the state guard in front of it.
  await pgPool.query(
    `UPDATE creator_cast_member SET sections = sections || $2::jsonb WHERE id = $1`,
    [bF.id, JSON.stringify({ lore: { state: "failed", error: "forced", at: Date.now() } })],
  );
  const brakeRetry = await builder.retryBuildSection(USER_A, bF.id, "lore");
  check(
    "brake: the free retry is bounded by the same budget",
    brakeRetry.ok === false && brakeRetry.code === "rate_limited",
    JSON.stringify(brakeRetry),
  );

  // --- 10. erasure sweeps the batch table too ----------------------------------
  await store.deleteCreatorDataForUser(USER_A);
  const residue = await pgPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM creator_portrait_batch WHERE user_id = $1`,
    [USER_A],
  );
  check("erasure: no portrait batches survive the creator wipe", Number(residue.rows[0]?.n) === 0);

  // --- 10. per-user concurrency cap (picks past 3 stay queued, none is lost) ---
  {
    await drain(); // clear any earlier section's due rows — the leases below must be D's
    await fund(USER_D, HOLD * 10 + IMG_PRICE * 10);
    await fund(USER_E, HOLD * 5 + IMG_PRICE * 5);
    const ideaD = (await store.createOrReopenIdea(USER_D, "a five-pick cast under the cap")).idea;
    const ids: string[] = [];
    for (const n of ["One", "Two", "Three", "Four", "Five"]) {
      ids.push(
        (await store.recordSuggestion(USER_D, ideaD.id, {
          name: n,
          hook: "h",
          blurb: "b",
          gender: "female",
          age: 34,
          tags: ["t"],
          status: "dealt",
        })) ?? "",
      );
    }
    const kickedD = await builder.enqueueBuilds(USER_D, ideaD.id, { suggestionRefs: ids });
    check("cap: a 5-pick is accepted whole", kickedD.ok === true);

    // Deterministic: lease WITHOUT running. The cap admits 3, then refuses.
    const l1 = await builder.leaseDueBuild();
    const l2 = await builder.leaseDueBuild();
    const l3 = await builder.leaseDueBuild();
    check(
      "cap: three leases granted, all D's",
      [l1, l2, l3].every((b) => b?.userId === USER_D),
      JSON.stringify([l1, l2, l3].map((b) => b?.userId ?? null)),
    );
    check("cap: the 4th pick stays queued while 3 run", (await builder.leaseDueBuild()) === null);

    // Cross-user isolation: D at cap must not starve a neighbour.
    const ideaE = (await store.createOrReopenIdea(USER_E, "a solo build beside a capped user")).idea;
    const kickedE = await builder.enqueueBuilds(USER_E, ideaE.id, { asWritten: true });
    check("cap(isolation): E enqueues beside capped D", kickedE.ok === true);
    const lE = await builder.leaseDueBuild();
    check("cap(isolation): E's build leases while D is capped", lE?.userId === USER_E);
    check("cap: D's 4th is still refused with E running", (await builder.leaseDueBuild()) === null);

    // Run the leased builds; finishing runners + the drain loop clear the queue.
    for (const b of [l1, l2, l3, lE]) if (b) await builder.runBuild(b);
    await drain();
    const castD = await store.listCast(USER_D, ideaD.id);
    check(
      "cap: the 5-pick completes ALL 5 (queued picks are never lost)",
      castD.filter((m) => m.status === "ready").length === 5,
      JSON.stringify(castD.map((m) => m.status)),
    );
    const bE = await memberOf(USER_E, kickedE.ok ? kickedE.members[0]?.memberRef : undefined);
    check("cap(isolation): E's build completed", bE?.status === "ready");
  }

  // --- 11. blueprint-drift detector (pure; §12 guard (a)) ----------------------
  {
    const bp = {
      identity: { name: "Maddalena Roze", age: "34", pronouns: "she/her", hook: "h", tags: ["t"] },
      logline: "l",
      canon_facts: ["Stole the Tessera Diamond from the Hessler estate"],
      voice: { register: "r", tics: ["t"], calibration_line: "c" },
      visual: null, // a pre-visual stored blueprint — the lenient read shape
      scenario_seed: "The Tessera sits in a velvet case.",
      opening_angles: ["a", "b", "c"],
      tone: ["noir"],
      register: "wholesome" as const,
      frame: { relationship: "r", reader_role: "r", taboo: null },
      desire: { want: "w", dynamic: "d", pace: "p", kinks: [], turn_ons: [], turn_offs: [], cost: "c", breaking_point: "b", aftercare: "a" },
      presence: { body: "b", flirt_style: "f", heat_voice: null },
    };
    const drifted = blueprintDriftWarnings(
      bp,
      "She polished the Tessara Diamond while thinking of Hessler.",
    );
    check(
      "drift: a one-character mutation of a pinned noun is flagged",
      drifted.length === 1 && drifted[0]?.includes("Tessara") === true,
      JSON.stringify(drifted),
    );
    check(
      "drift: exact matches and unrelated words are silent",
      blueprintDriftWarnings(bp, "The Tessera Diamond gleamed beside a Lantern.").length === 0,
    );
  }

  // --- sweep. The ops repair for the B1/B12/B5 populations (audit §2, §6) -----
  // `runCastSweep` is the ONE repair path for staging/prod rows: a retired
  // frozen model, a seed over SEED_MAX, a draft that already satisfies the
  // ready gate. Report-only by default; --apply retries through the product's
  // own retryBuildSection and flips leftovers via flipReadyIfSettled. Run on a
  // fresh user (USER_F) so the population is exactly the three seeded rows;
  // USER_B holds a matching row a user-scoped run must never touch.
  {
    const sweep = await import("../src/lib/characters/creator-cast-sweep.ts");
    // Late in the file: hand the brake its day budget back for both users.
    await pgPool.query(`DELETE FROM chat_rate_hit WHERE bucket = 'creator_build' AND user_id = ANY($1::text[])`, [
      [USER_F, USER_B],
    ]);
    await fund(USER_F, HOLD * 6 + IMG_PRICE * 6);
    await fund(USER_B, HOLD * 2);

    const built = async (userId: string, idea: string) => {
      const i = (await store.createOrReopenIdea(userId, idea)).idea;
      const k = await builder.enqueueBuilds(userId, i.id, { asWritten: true });
      const m = await memberOf(userId, k.ok ? k.members[0]?.memberRef : undefined);
      if (!m) throw new Error(`§sweep build failed to enqueue: ${JSON.stringify(k)}`);
      return m;
    };
    const retired = await built(USER_F, "a sweep row frozen to a retired image model");
    const oversize = await built(USER_F, "a sweep row with a legacy oversize seed");
    const b5 = await built(USER_F, "a sweep row stuck as a written draft");
    const unit = await built(USER_F, "a sweep row for the ready-gate helper");
    const other = await built(USER_B, "another user's row frozen to a retired model");
    await drain();
    for (const [uid, m] of [[USER_F, retired], [USER_F, oversize], [USER_F, b5], [USER_F, unit], [USER_B, other]] as const) {
      const row = await store.getMember(uid, m.id);
      const charge = (await builder.getMemberDetail(uid, m.id))?.charge;
      check(`sweep setup: ${m.shortId} built ready, charge settled`, row?.status === "ready" && charge === "settled", `${row?.status}/${charge}`);
    }

    /** Seed the legacy shape: portrait failed (full section object), frozen model/seed. */
    const seedRow = async (id: string, set: { model: string; seed: number; error: string; draft?: boolean }) =>
      pgPool.query(
        `UPDATE creator_cast_member
            SET portrait_model_id = $2, portrait_seed = $3, watched_at = NULL,
                sections = jsonb_set(sections, '{portrait}', $4::jsonb)
                ${set.draft ? ", status = 'draft', ready_at = NULL" : ""}
          WHERE id = $1`,
        [id, set.model, set.seed, JSON.stringify({ state: "failed", error: set.error, at: Date.now() })],
      );
    await seedRow(retired.id, { model: "buildtest-retired", seed: 12345, error: "model_unavailable" });
    await seedRow(oversize.id, { model: "buildtest-venice", seed: 2 ** 31 - 2, error: "generation_failed" });
    await seedRow(b5.id, { model: "buildtest", seed: 4242, error: "generation_failed", draft: true });
    await seedRow(other.id, { model: "buildtest-retired", seed: 999, error: "model_unavailable" });
    // Only the B5 row keeps failing: its pinned outfit carries the fake
    // provider's failure marker, so its retried portrait fails again and the
    // row must STILL end ready (portrait left failed).
    await setVisualOutfit(b5.id, "a coat that breaks FAKE_IMAGE_FAIL");

    const snapshotOf = async (userId: string) =>
      (
        await pgPool.query<{ row: string }>(
          `SELECT m::text AS row FROM creator_cast_member m WHERE user_id = $1 ORDER BY id`,
          [userId],
        )
      ).rows.map((r) => r.row);
    const b5LineageShort = (await cstore.getLineage(USER_F, b5.lineageId))?.shortId ?? "";
    const b5NotifBefore = await notifCount(USER_F, b5LineageShort);
    const otherBefore = await snapshotOf(USER_B);
    const fBefore = await snapshotOf(USER_F);

    // (1) report-only: nothing moves, the outcomes say what WOULD happen.
    const dry = await sweep.runCastSweep({ apply: false, userId: USER_F });
    const outcome = (rows: typeof dry, id: string) => rows.find((r) => r.memberId === id);
    check("sweep(dry): no database change", JSON.stringify(await snapshotOf(USER_F)) === JSON.stringify(fBefore));
    check("sweep(dry): only the scoped user's rows", dry.length > 0 && dry.every((r) => r.userId === USER_F), JSON.stringify(dry));
    check("sweep(dry): the unit row (ready, portrait done) is not in the population", !outcome(dry, unit.id));
    check(
      "sweep(dry): retired-model row → would_retry (retired_model)",
      outcome(dry, retired.id)?.outcome === "would_retry" && outcome(dry, retired.id)?.reasons.includes("retired_model") === true,
      JSON.stringify(outcome(dry, retired.id)),
    );
    check(
      "sweep(dry): oversize-seed row → would_retry (oversize_seed)",
      outcome(dry, oversize.id)?.outcome === "would_retry" && outcome(dry, oversize.id)?.reasons.includes("oversize_seed") === true,
      JSON.stringify(outcome(dry, oversize.id)),
    );
    const dryB5 = outcome(dry, b5.id);
    check(
      "sweep(dry): B5 draft row (paid, portrait failed) is flagged ready_gate → would_retry",
      dryB5?.reasons.includes("ready_gate") === true && dryB5.outcome === "would_retry",
      JSON.stringify(dryB5),
    );

    // (2) apply — with NO worker beside it: on a host the sweep runs in a
    // one-off container, so it must drive the build queue and the render-task
    // sweeper ITSELF. (A pump used to run alongside here, which kept this green
    // even with the sweep's own drive deleted.)
    const applied = await sweep.runCastSweep({ apply: true, userId: USER_F, pollMs: 50, waitMs: 20_000 });

    check("sweep(apply): only the scoped user's rows", applied.every((r) => r.userId === USER_F), JSON.stringify(applied));
    check("sweep(apply): user B's row is not reported", !applied.some((r) => r.memberId === other.id));
    const rowOf = async (id: string) =>
      (
        await pgPool.query<{ status: string; model: string | null; seed: number | null; portrait: string | null; ready_at: string | null }>(
          `SELECT status, portrait_model_id AS model, portrait_seed AS seed,
                  sections->'portrait'->>'state' AS portrait, ready_at::text AS ready_at
             FROM creator_cast_member WHERE id = $1`,
          [id],
        )
      ).rows[0];
    const r = await rowOf(retired.id);
    check("sweep(apply): retired row ready, portrait done", r?.status === "ready" && r.portrait === "done", JSON.stringify(r));
    check("sweep(apply): retired row re-frozen onto an ENABLED model", r?.model === "buildtest", r?.model ?? "null");
    check("sweep(apply): retired row outcome repaired", outcome(applied, retired.id)?.outcome === "repaired", JSON.stringify(outcome(applied, retired.id)));
    const o = await rowOf(oversize.id);
    check("sweep(apply): oversize row ready, portrait done", o?.status === "ready" && o.portrait === "done", JSON.stringify(o));
    check("sweep(apply): oversize seed re-minted inside SEED_MAX", o?.seed !== null && o?.seed !== undefined && o.seed <= SEED_MAX, String(o?.seed));
    check("sweep(apply): oversize row outcome repaired", outcome(applied, oversize.id)?.outcome === "repaired", JSON.stringify(outcome(applied, oversize.id)));
    const d = await rowOf(b5.id);
    check("sweep(apply): B5 row flipped to ready with its portrait left failed", d?.status === "ready" && d.portrait === "failed", JSON.stringify(d));
    check("sweep(apply): B5 flip stamped ready_at", d?.ready_at !== null && d?.ready_at !== undefined);
    // The flip went through flipReadyAndNotify: an unwatched build gets its inbox row.
    check("sweep(apply): B5 flip notified the owner once (flipReadyAndNotify)", (await notifCount(USER_F, b5LineageShort)) === b5NotifBefore + 1);
    // Ends ready = repaired, even though its portrait stays failed (audit B5
    // "fix shape": the gate already allows a failed portrait).
    check("sweep(apply): B5 row outcome repaired", outcome(applied, b5.id)?.outcome === "repaired", JSON.stringify(outcome(applied, b5.id)));
    check(
      "sweep(apply): user B's matching row is byte-for-byte untouched",
      JSON.stringify(await snapshotOf(USER_B)) === JSON.stringify(otherBefore),
    );

    // (3) flipReadyIfSettled, directly: a settled draft flips; a draft with an
    // unwritten section and an already-ready row do not.
    await seedRow(unit.id, { model: "buildtest", seed: 1, error: "generation_failed", draft: true });
    check("flipReadyIfSettled: another user's settled draft → false", (await builder.flipReadyIfSettled(USER_B, unit.id)) === false);
    check("flipReadyIfSettled: …and it stays draft", (await rowOf(unit.id))?.status === "draft");
    check("flipReadyIfSettled: a settled draft flips", (await builder.flipReadyIfSettled(USER_F, unit.id)) === true);
    check("flipReadyIfSettled: …and is ready with ready_at", (await rowOf(unit.id))?.status === "ready" && (await rowOf(unit.id))?.ready_at !== null);
    check("flipReadyIfSettled: a ready row → false", (await builder.flipReadyIfSettled(USER_F, unit.id)) === false);
    await pgPool.query(
      `UPDATE creator_cast_member SET status = 'draft', ready_at = NULL,
              sections = jsonb_set(sections, '{voice}', $2::jsonb) WHERE id = $1`,
      [unit.id, JSON.stringify({ state: "pending", at: Date.now() })],
    );
    check("flipReadyIfSettled: a draft with a text section not done → false", (await builder.flipReadyIfSettled(USER_F, unit.id)) === false);
    check("flipReadyIfSettled: …and it stays draft", (await rowOf(unit.id))?.status === "draft");

    // (4) an UNPAID build (charge refunded): a retry would re-reserve the build
    // price from the user's wallet, so the sweep never fires it — dry or apply.
    await pgPool.query(
      `UPDATE creator_cast_member SET status = 'ready', charge = 'refunded',
              sections = jsonb_set(sections, '{voice}', $2::jsonb) WHERE id = $1`,
      [unit.id, JSON.stringify({ state: "done", at: Date.now() })],
    );
    await seedRow(unit.id, { model: "buildtest-retired", seed: 7, error: "model_unavailable" });
    const unpaidDry = await sweep.runCastSweep({ apply: false, userId: USER_F });
    check("sweep(dry): unpaid build is not a would_retry", outcome(unpaidDry, unit.id)?.outcome === "no_action", JSON.stringify(outcome(unpaidDry, unit.id)));
    const unpaid = await sweep.runCastSweep({ apply: true, userId: USER_F, pollMs: 50, waitMs: 2_000 });
    // Same verdict as the dry run — "unrepaired" here made every --apply exit 1
    // forever on a row the sweep is forbidden to touch.
    check(
      "sweep(apply): unpaid build is no_action, left for the user's retry",
      outcome(unpaid, unit.id)?.outcome === "no_action" && outcome(unpaid, unit.id)?.detail.includes("user's retry") === true,
      JSON.stringify(outcome(unpaid, unit.id)),
    );
    check("sweep(apply): …so the run has nothing unrepaired", !unpaid.some((r) => r.outcome === "unrepaired"), JSON.stringify(unpaid));
    const u = await rowOf(unit.id);
    check("sweep(apply): unpaid build's portrait left failed (no retry fired)", u?.portrait === "failed", JSON.stringify(u));

    // (5) the sweep's OWN flip: a written draft whose portrait is DONE has no
    // retry to ride on — only step 3 (`flipReadyIfSettled`) can birth it.
    await pgPool.query(
      `UPDATE creator_cast_member SET status = 'draft', ready_at = NULL, charge = 'settled',
              sections = jsonb_set(sections, '{portrait}', $2::jsonb) WHERE id = $1`,
      [unit.id, JSON.stringify({ state: "done", at: Date.now() })],
    );
    const flipDry = outcome(await sweep.runCastSweep({ apply: false, userId: USER_F }), unit.id);
    check("sweep(dry): a written draft with a done portrait → would_flip", flipDry?.outcome === "would_flip", JSON.stringify(flipDry));
    const flipped = outcome(await sweep.runCastSweep({ apply: true, userId: USER_F, pollMs: 50, waitMs: 2_000 }), unit.id);
    check(
      "sweep(apply): …is flipped ready BY THE SWEEP and reported repaired",
      flipped?.outcome === "repaired" && flipped.detail.includes("flipped ready") && (await rowOf(unit.id))?.status === "ready",
      JSON.stringify(flipped),
    );
  }

  // --- cleanup -----------------------------------------------------------------
  // Blobs + avatar copies this run minted (fake bytes are unique per render).
  const hashes = await pgPool.query<{ hash: string }>(
    `SELECT DISTINCT hash FROM generated_image WHERE user_id IN ($1, $2, $3, $4, $5, $6)`,
    [USER_A, USER_B, USER_D, USER_E, USER_F, USER_G],
  );
  // Every object a render + its avatar copy own: PNG, tile, view (ONE list,
  // imageObjectKeys) and the avatar master + both WebP derivatives.
  const { AVATAR_SIZES, avatarKey, deleteBlob, imageObjectKeys } = await import("../src/lib/images/blobs.ts");
  for (const row of hashes.rows) {
    for (const k of [...imageObjectKeys(row.hash), avatarKey(row.hash), ...AVATAR_SIZES.map((s) => avatarKey(row.hash, s))]) {
      await deleteBlob(k).catch(() => {});
    }
  }
  await pgPool.query(`DELETE FROM generated_image WHERE user_id IN ($1, $2, $3, $4, $5, $6)`, [USER_A, USER_B, USER_D, USER_E, USER_F, USER_G]);
  } finally {
    // Restore the dev database's real image roster — on success AND on a throw.
    await restoreCatalogOnce();
  }
  await wipeUsers(pgPool, [USER_A, USER_B, USER_C, USER_D, USER_E, USER_F, USER_G]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
