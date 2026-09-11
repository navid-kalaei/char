// GATED LIVE-PROVIDER PROBE — one REAL studio turn, end to end.
//
//   npm run probe:studio-e2e
//
// Everything in test:studio runs behind CHAR_FAKE_IMAGE + CHAR_FAKE_INFERENCE
// — which proves the code paths but not the payloads (a lesson this repo has
// already paid for). This probe runs ONE genuine turn through the exact domain
// pipeline the studio uses:
//
//   real studio_turn task (pinned catalog model) → real Novita render →
//   real image_screen (vision model on the real bytes) → delivered row
//
// and deliberately asks for LANDSCAPE — the orientation dim-swap
// (renderDims: 832×1216 → 1216×832) is new provider-facing behavior that had
// never touched the real API. Asserts the delivered image's recorded params
// are actually wider than tall and leaves the PNG at
// /tmp/studio-e2e-probe.png for a human look.
//
// Slice 3 added a SECOND turn: the first delivered image as the ↪ Reference —
// one REAL img2img render (`/v3/async/img2img`, base64 init + strength), the
// payload shape no fake can prove. Asserts params.referenceImageId + strength
// and that the output dims FOLLOW the reference; PNG at
// /tmp/studio-e2e-probe-ref.png.
//
// SPENDS REAL MONEY (two LLM turns + two image COGS + two screen calls — a few
// cents, metered to a temp admin-credited user). NOT part of `npm test`; needs
// the dev DB + the real image/char catalogs with credentials. Skips loudly
// when the roster is unconfigured. Cleans up its rows AND the image blobs.

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdSql } from "./lib/test-ids.mjs";

// Real providers are the point: kill every fake seam before any import.
delete process.env.CHAR_FAKE_INFERENCE;
delete process.env.CHAR_FAKE_IMAGE;
// …and ARM the screen: it defaults off in the product, and "real screen" in this
// probe's own title is a lie if the classifier never gets called.
process.env.CHAR_IMAGE_SCREEN = "on";

const { pgPool } = await import("../src/lib/auth/db.ts");
// short_id went NOT NULL after these probes were written — mint one the way the app does.
const { newPublicId } = await import("../src/lib/short-id.ts");
const { credit, getBalance } = await import("../src/lib/billing/wallet.ts");
const { seedPromptsIfAbsent } = await import("../src/lib/prompts/prompt-store.ts");
const { writeSettings } = await import("../src/lib/settings/settings.ts");
const { MANAGED_SOURCE } = await import("../src/lib/connection/providers.ts");
const { loadImageCatalog } = await import("../src/lib/images/image-catalog.ts");
const { createStudioSession } = await import("../src/lib/studio/sessions.ts");
const { createStudioTurn, generateStudioTurnImage } = await import("../src/lib/studio/turns.ts");
const { getBlob, deleteBlob } = await import("../src/lib/images/blobs.ts");
// Direct render: the reference SOURCE must land on a specific (img2img-capable)
// row, and the studio's own pick is the tier default — see step 3.
const { generateImage } = await import("../src/lib/images/generate.ts");

const RUN = Date.now();
const EMAIL = `studio-e2e-${RUN}@local.dev`;
const USER_ID = `studio-e2e-${RUN}`;
const OUT_PNG = "/tmp/studio-e2e-probe.png";
const OUT_REF_PNG = "/tmp/studio-e2e-probe-ref.png";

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

const imageHashes: string[] = [];

async function main(): Promise<void> {
  console.log("\n=== studio end-to-end live probe (real LLM + real render + real screen) ===\n");
  if (!process.env.DATABASE_URL) bail("DATABASE_URL not set");
  const cfg = await loadImageCatalog();
  const credentialed = cfg && Object.keys(cfg.credentials).length > 0;
  if (!credentialed) bail("image catalog has no credentials — real render impossible");
  await seedPromptsIfAbsent();

  await pgPool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", birthdate, gender, handle, short_id, "createdAt", "updatedAt")
     VALUES ($1, 'E2E', $2, true, '1995-06-15', 'female', $3, $4, now(), now())`,
    [USER_ID, EMAIL, `se${RUN.toString(36)}`, newPublicId()],
  );
  await credit({ userId: USER_ID, amountMicro: 200_000, source: "admin", refId: `studio-e2e-${RUN}` });
  // The task entitlement needs the managed tier; images per turn 1 — one real render.
  await writeSettings(USER_ID, {
    connection: { source: MANAGED_SOURCE },
    studioImagesPerTurn: 1,
  });

  const cardId = `studioe2e${RUN}`;
  const lineageId = `studio-e2e-${RUN}-lin`;
  const now = Date.now();
  await pgPool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1,$2,NULL,$3)`,
    [
      cardId,
      JSON.stringify({
        name: "Mirelle",
        spec: "chara_card_v3",
        description:
          "A tall alchemist with copper hair and sharp green eyes, usually found in a cluttered lab of glowing vials and star charts.",
      }),
      now,
    ],
  );
  await pgPool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, 'created', NULL, $4)`,
    [lineageId, USER_ID, cardId, now],
  );
  await pgPool.query(
    `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at) VALUES ($1,$2,1,$3)`,
    [lineageId, cardId, now],
  );

  const session = await createStudioSession(USER_ID, lineageId);
  const before = (await getBalance(USER_ID)).balanceMicro;

  console.log("1. Real assistant turn (asks for LANDSCAPE)");
  const turn = await createStudioTurn(
    USER_ID,
    session,
    "A wide landscape shot of her standing on a sea cliff at golden hour, wind in her hair",
  );
  check("turn derives on the real model", turn.ok && turn.turn.status === "ready", turn.ok ? "" : `${turn.code}: ${turn.message}`);
  if (!turn.ok || turn.turn.status !== "ready") return;
  console.log(`    reply: ${turn.turn.assistant?.reply?.slice(0, 140)}`);
  const row = await pgPool.query<{ image_prompt: string; model_id: string; orientation: string | null }>(
    `SELECT image_prompt, model_id, orientation FROM studio_turn WHERE short_id = $1`,
    [turn.turn.id],
  );
  const derived = row.rows[0];
  console.log(`    model: ${derived?.model_id} · orientation: ${derived?.orientation ?? "—"}`);
  console.log(`    prompt: ${derived?.image_prompt?.slice(0, 140)}`);
  soft("assistant chose landscape", derived?.orientation === "landscape", `got ${derived?.orientation}`);

  console.log("\n2. Real render + real screen (60–90s)");
  const img = await generateStudioTurnImage(USER_ID, turn.turn.id);
  check("image delivered through the REAL pipeline", img.ok, img.ok ? "" : `${img.code}: ${img.message}`);
  if (!img.ok) return;

  const rec = await pgPool.query<{ id: string; hash: string; params: { width?: number; height?: number }; screen_verdict: string }>(
    `SELECT id, hash, params, screen_verdict FROM generated_image WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [USER_ID],
  );
  const image = rec.rows[0];
  if (image?.hash) imageHashes.push(image.hash);
  check("screen verdict recorded on the real bytes", image?.screen_verdict === "allow" || image?.screen_verdict === "flag", `verdict=${image?.screen_verdict}`);
  if (derived?.orientation === "landscape") {
    check(
      "recorded render dims are LANDSCAPE (the dim-swap hit the real API)",
      (image?.params?.width ?? 0) > (image?.params?.height ?? 0),
      JSON.stringify({ w: image?.params?.width, h: image?.params?.height }),
    );
  }
  const bytes = image?.hash ? await getBlob(image.hash) : null;
  check("real bytes stored (not the fake 1×1)", !!bytes && bytes.length > 10_000, `bytes=${bytes?.length ?? 0}`);
  if (bytes) {
    writeFileSync(OUT_PNG, bytes);
    console.log(`    saved: ${OUT_PNG} (${Math.round(bytes.length / 1024)} KiB)`);
  }

  const after = (await getBalance(USER_ID)).balanceMicro;
  const spent = before - after;
  console.log(`\n    spent this turn: ${spent}µ ($${(spent / 1_000_000).toFixed(4)})`);
  check("the turn settled real charges (task + image)", spent > 0 && spent < 100_000, `${spent}µ`);

  // ── Slice 3: ↪ Reference turn — one REAL img2img render ────────────────────
  if (!image?.id) return;
  // Since Venice became the primary txt2img provider (2026-09-11) the studio's
  // own pick is a `capabilities: []` row, so image 1 above cannot be img2img'd —
  // an explicit ↪ Reference renders on the REFERENCE'S OWN model (studio/turns.ts),
  // so the source has to come from an img2img-capable row to exercise the real
  // img2img payload at all. Prove BOTH halves on real providers: image 1 is
  // refused honestly (and never reaches the provider, which would burn the
  // breaker), then a purpose-rendered source goes all the way through.
  const i2iRow = (await loadImageCatalog())?.catalog.find(
    (m) => m.enabled && m.capabilities.includes("img2img"),
  );
  if (!i2iRow) {
    console.log("\n⊘ no enabled img2img-capable row — skipping the reference half");
    return;
  }
  const refusedShortId = (
    await pgPool.query<{ short_id: string }>(`SELECT short_id FROM generated_image WHERE id = $1`, [image.id])
  ).rows[0]?.short_id;
  const refusedTurn = refusedShortId
    ? // Must read as an IMAGE request, not small talk: a conversational reply
      // derives no generation and the check below would have nothing to refuse.
      await createStudioTurn(USER_ID, session, "Same cliff, but at night — moonlight instead of golden hour", refusedShortId)
    : null;
  // Never pass by omission: a turn that fails to derive is itself a failure of
  // this check, not a reason to skip it.
  const refused =
    refusedTurn?.ok && refusedTurn.turn.status === "ready"
      ? await generateStudioTurnImage(USER_ID, refusedTurn.turn.id)
      : null;
  check(
    `🔒 a reference on the non-img2img default (${derived?.model_id ?? "?"}) is refused, not sent upstream`,
    refused !== null && !refused.ok && refused.code === "generation_failed",
    refused === null
      ? `the probe turn never derived (${refusedTurn === null ? "no short_id for image 1" : refusedTurn.ok ? refusedTurn.turn.status : refusedTurn.code})`
      : refused.ok
        ? "it RENDERED — the capability guard is gone, and a provider throw would burn the breaker"
        : `${refused.code}: ${refused.message}`,
  );

  console.log(`\n3. Real REFERENCE turn (img2img) — source rendered on ${i2iRow.id} (a cold Runpod worker can take 200–275 s)`);
  const i2iSource = await generateImage(USER_ID, {
    modelId: i2iRow.id,
    characterLineageId: lineageId,
    prompt: "a portrait on the sea cliff, golden hour",
    orientation: "portrait",
  });
  check("img2img source rendered on the capable row", i2iSource.ok, i2iSource.ok ? "" : `${i2iSource.code}: ${i2iSource.message}`);
  if (!i2iSource.ok) return;
  const refTurn = await createStudioTurn(
    USER_ID,
    session,
    "Keep this exact scene, but make it night — moonlight instead of golden hour",
    i2iSource.ref,
  );
  check("reference turn derives on the real model", refTurn.ok && refTurn.turn.status === "ready", refTurn.ok ? "" : `${refTurn.code}: ${refTurn.message}`);
  if (!refTurn.ok || refTurn.turn.status !== "ready") return;
  console.log(`    reply: ${refTurn.turn.assistant?.reply?.slice(0, 140)}`);
  check("…the wire echoes the reference {id,url}", refTurn.turn.reference?.id === i2iSource.ref);
  const refDerived = (
    await pgPool.query<{ image_prompt: string; reference_image_id: string | null }>(
      `SELECT image_prompt, reference_image_id FROM studio_turn WHERE short_id = $1`,
      [refTurn.turn.id],
    )
  ).rows[0];
  console.log(`    prompt: ${refDerived?.image_prompt?.slice(0, 140)}`);
  // The COLUMN holds the internal id; `ref` is the humane wire id (§10 A2).
  check("…the reference persisted on the turn row", refDerived?.reference_image_id === i2iSource.id);
  const srcRec = (
    await pgPool.query<{ hash: string; params: { width?: number; height?: number } }>(
      `SELECT hash, params FROM generated_image WHERE id = $1`,
      [i2iSource.id],
    )
  ).rows[0];
  if (srcRec?.hash) imageHashes.push(srcRec.hash);

  console.log("\n4. Real img2img render + screen (60–90s)");
  const refImg = await generateStudioTurnImage(USER_ID, refTurn.turn.id);
  check("img2img image delivered through the REAL pipeline", refImg.ok, refImg.ok ? "" : `${refImg.code}: ${refImg.message}`);
  if (!refImg.ok) return;
  const refRec = (
    await pgPool.query<{
      hash: string;
      params: { width?: number; height?: number; referenceImageId?: string; strength?: number };
      screen_verdict: string;
    }>(
      // By SHORT_ID: `image.id` on the wire is the humane ref, not the uuid
      // (§10 A2 — this lookup had been silently returning no row since the URL
      // redesign, which is why every assertion below read `undefined`).
      `SELECT hash, params, screen_verdict FROM generated_image WHERE short_id = $1`,
      [refImg.image.id],
    )
  ).rows[0];
  if (refRec?.hash) imageHashes.push(refRec.hash);
  check(
    "params record referenceImageId + strength (provenance)",
    refRec?.params?.referenceImageId === i2iSource.id && typeof refRec?.params?.strength === "number",
    JSON.stringify(refRec?.params),
  );
  check(
    "output dims FOLLOW the reference (orientation moot under img2img)",
    refRec?.params?.width === srcRec?.params?.width && refRec?.params?.height === srcRec?.params?.height,
    `ref ${String(srcRec?.params?.width)}×${String(srcRec?.params?.height)} vs out ${String(refRec?.params?.width)}×${String(refRec?.params?.height)}`,
  );
  const refBytes = refRec?.hash ? await getBlob(refRec.hash) : null;
  check(
    "distinct real bytes stored for the img2img output",
    !!refBytes && refBytes.length > 10_000 && refRec?.hash !== srcRec?.hash,
    `bytes=${refBytes?.length ?? 0}`,
  );
  if (refBytes) {
    writeFileSync(OUT_REF_PNG, refBytes);
    console.log(`    saved: ${OUT_REF_PNG} (${Math.round(refBytes.length / 1024)} KiB)`);
  }
  const afterRef = (await getBalance(USER_ID)).balanceMicro;
  const spentRef = after - afterRef;
  console.log(`\n    spent on the reference turn: ${spentRef}µ ($${(spentRef / 1_000_000).toFixed(4)})`);
  check("the reference turn settled real charges", spentRef > 0 && spentRef < 100_000, `${spentRef}µ`);
}

try {
  await main();
} catch (err) {
  fail++;
  console.error("\x1b[31mFATAL\x1b[0m", err);
} finally {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  await wipeTestFootprint(pool, {
    emailLike: `studio-e2e-${RUN}%@local.dev`,
    cardIdLike: `studioe2e${RUN}%`,
  }).catch((e) => console.error("cleanup failed:", e));
  await pool.end().catch(() => {});
  for (const h of imageHashes) await deleteBlob(h).catch(() => {});
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${warn} warned, ${fail} failed ===`);
  process.exit(fail > 0 ? 1 : 0);
}
