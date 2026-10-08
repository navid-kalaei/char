// The CSAM upload screen (L19) against the REAL database — the rows the
// decision table (src/lib/images/csam-screen.test.ts) only mocks:
//
//   1. a clear upload passes the validator (bytes are our PNG) and leaves no
//      quarantine or report row;
//   2. a MATCH: the uploader gets a generic 422 that never says why; nothing
//      with those bytes reaches a serving store; exactly ONE upload_quarantine
//      row (sha256 of the bytes, provider, the report back-link) and ONE
//      content_report (target_kind=upload → that row, reason=csam_hash_match,
//      reporter=the uploader); every admin was emailed (fake sink);
//   3. provider down → 503, ZERO quarantine/report rows;
//   4. rejected credential → 503, ZERO rows (the report-error call is pinned
//      by the vitest decision table — Sentry has no in-process spy here);
//   5. the card-import door: a PNG card carrying the marker is refused the
//      same way and quarantined — the sanitizer re-encodes it, so this is the
//      second door onto the one screen (scripts/upload-seam-guard.mjs);
//   6. screen OFF → the match fixture passes (the boot-time ⚠/breadcrumb is in
//      moderation-config.test.ts);
//   7. isolation: user B sees none of user A's quarantine.
//
// Provider: the fake (magic-marker) adapter — no fixture holds real material.
//
//   npm run test:csam-screen   (needs DATABASE_URL / .env.local + migrated DB)

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { ensureDatabaseUrl, setTestModerationConfig, wipeUsers } from "./test-support.ts";

ensureDatabaseUrl();
setTestModerationConfig(); // csam screen ON, provider = fake
const EMAIL_LOG = path.join(mkdtempSync(path.join(tmpdir(), "csam-screen-")), "email.log");
process.env.CHAR_FAKE_EMAIL_LOG = EMAIL_LOG;

const USER_A = "csam-test-a";
const USER_B = "csam-test-b";
const ADMIN = "csam-test-admin";
const ADMIN_EMAIL = "csam-test-admin@example.test";
const CAP = 5 * 1024 * 1024;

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
const fileOf = (bytes: Buffer) => new File([new Uint8Array(bytes)], "a.png", { type: "image/png" });
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBytes = Buffer.from(type, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])) >>> 0);
  return Buffer.concat([len, typeBytes, data, crc]);
}
/** A character card PNG: the fixture's pixels + one `chara` tEXt chunk. */
function cardPng(base: Buffer, card: unknown): Buffer {
  const iend = base.length - 12;
  const payload = Buffer.from(JSON.stringify(card), "utf8").toString("base64");
  return Buffer.concat([
    base.subarray(0, iend),
    pngChunk("tEXt", Buffer.concat([Buffer.from("chara", "latin1"), Buffer.from([0]), Buffer.from(payload, "latin1")])),
    base.subarray(iend),
  ]);
}

async function main(): Promise<void> {
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { readValidatedImage } = await import("../src/lib/image-validation.ts");
  const { fakeCsamFixturePng } = await import("../src/lib/images/csam-provider.ts");
  const { CSAM_REJECTION, CSAM_UNAVAILABLE } = await import("../src/lib/images/csam-screen.ts");
  const { importCardFile } = await import("../src/lib/characters/import.ts");

  const users = [USER_A, USER_B, ADMIN];
  await wipeUsers(pgPool, users);
  for (const u of users) {
    await pgPool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", short_id, role) VALUES ($1, $1, $2, true, $3, $4)
       ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, email = EXCLUDED.email`,
      [u, u === ADMIN ? ADMIN_EMAIL : `${u}@example.test`, u.slice(0, 12), u === ADMIN ? "admin" : "user"],
    );
  }

  const quarantineRows = async (userId: string) =>
    (await pgPool.query(`SELECT * FROM upload_quarantine WHERE user_id = $1`, [userId])).rows as Array<{
      id: string;
      sha256: string;
      bytes: Buffer;
      provider: string;
      provider_ref: string | null;
      report_id: string | null;
    }>;
  const reportRows = async (userId: string) =>
    (await pgPool.query(`SELECT * FROM content_report WHERE reporter_user_id = $1`, [userId])).rows as Array<{
      id: string;
      target_kind: string;
      target_id: string;
      reason: string;
    }>;
  const servedCount = async (hash: string) =>
    Number(
      (
        await pgPool.query(
          `SELECT (SELECT count(*) FROM character_avatar WHERE hash = $1)
                + (SELECT count(*) FROM persona WHERE avatar_blob IS NOT NULL AND encode(sha256(avatar_blob), 'hex') = $1) AS n`,
          [hash],
        )
      ).rows[0].n,
    );

  try {
    // ── 1. clear ──────────────────────────────────────────────────────────
    console.log("\n1. a clear upload");
    {
      const out = await readValidatedImage(fileOf(await fakeCsamFixturePng(null)), CAP, USER_A);
      check("passes the validator", out.ok, JSON.stringify(out));
      check("bytes are our PNG", out.ok && out.bytes.subarray(1, 4).toString("latin1") === "PNG");
      check("zero quarantine rows", (await quarantineRows(USER_A)).length === 0);
      check("zero report rows", (await reportRows(USER_A)).length === 0);
    }

    // ── 2. match ──────────────────────────────────────────────────────────
    console.log("\n2. a hash MATCH");
    {
      const out = await readValidatedImage(fileOf(await fakeCsamFixturePng("match")), CAP, USER_A);
      check("uploader gets the generic 422", !out.ok && out.status === 422, JSON.stringify(out));
      check(
        "the message never says why",
        !out.ok && out.message === CSAM_REJECTION.message && !/csam|hash|match|report/i.test(out.message),
      );
      const q = await quarantineRows(USER_A);
      check("exactly ONE upload_quarantine row", q.length === 1, `${q.length}`);
      const row = q[0];
      check("row sha256 is sha256(bytes)", !!row && row.sha256 === sha256(row.bytes));
      check("row names the provider + its ref", row?.provider === "fake" && row?.provider_ref === "fake-track-id");
      check("the quarantined bytes are our PNG (post re-encode)", !!row && row.bytes.subarray(1, 4).toString("latin1") === "PNG");
      check("nothing with those bytes in a serving store", !!row && (await servedCount(row.sha256)) === 0);
      const r = await reportRows(USER_A);
      check("exactly ONE content_report", r.length === 1, `${r.length}`);
      check(
        "report: target_kind=upload → the quarantine row, reason=csam_hash_match",
        r[0]?.target_kind === "upload" && r[0]?.target_id === row?.id && r[0]?.reason === "csam_hash_match",
      );
      check("quarantine row links back to the report", !!row && row.report_id === r[0]?.id);
      let mailed: Array<{ to: string; subject: string }> = [];
      try {
        mailed = readFileSync(EMAIL_LOG, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { to: string; subject: string });
      } catch {
        /* no mail at all */
      }
      const hit = mailed.find((m) => m.to === ADMIN_EMAIL);
      check("every admin was emailed (24 h SLA path)", !!hit, JSON.stringify(mailed));
      check("the subject names the reserved reason", !!hit && /CSAM hash match/.test(hit.subject), hit?.subject);
    }

    // ── 3. provider down ──────────────────────────────────────────────────
    console.log("\n3. provider down (timeout / 5xx)");
    {
      const before = (await quarantineRows(USER_A)).length;
      const out = await readValidatedImage(fileOf(await fakeCsamFixturePng("infra")), CAP, USER_A);
      check("refused with the 503 'try again later'", !out.ok && out.status === 503 && out.message === CSAM_UNAVAILABLE.message, JSON.stringify(out));
      check("ZERO new quarantine rows", (await quarantineRows(USER_A)).length === before);
      check("ZERO new report rows", (await reportRows(USER_A)).length === 1);
    }

    // ── 4. rejected credential ────────────────────────────────────────────
    console.log("\n4. rejected credential (misconfig)");
    {
      const out = await readValidatedImage(fileOf(await fakeCsamFixturePng("misconfig")), CAP, USER_A);
      check("refused with 503 — never 'allowed'", !out.ok && out.status === 503, JSON.stringify(out));
      check("ZERO new quarantine rows", (await quarantineRows(USER_A)).length === 1);
      check("ZERO new report rows", (await reportRows(USER_A)).length === 1);
    }

    // ── 5. the card-import door ───────────────────────────────────────────
    console.log("\n5. card import (PNG card) — the second door");
    {
      const card = { spec: "chara_card_v2", data: { name: "Marker", description: "x", first_mes: "hi" } };
      const bad = await importCardFile(USER_A, cardPng(await fakeCsamFixturePng("match"), card), "marker.png", {
        moderate: false,
      });
      check("a marked card is refused with the generic 422", !bad.ok && bad.status === 422, JSON.stringify(bad));
      check("…and quarantined (now TWO rows for the uploader)", (await quarantineRows(USER_A)).length === 2);
      check("…with its own report", (await reportRows(USER_A)).length === 2);
      const ok = await importCardFile(USER_A, cardPng(await fakeCsamFixturePng(null), card), "clear.png", {
        moderate: false,
      });
      check("a clear card still imports", ok.ok, JSON.stringify(ok));
    }

    // ── 6. screen off ─────────────────────────────────────────────────────
    console.log("\n6. CHAR_CSAM_SCREEN=off");
    {
      setTestModerationConfig({ csamScreen: "off" });
      const out = await readValidatedImage(fileOf(await fakeCsamFixturePng("match")), CAP, USER_B);
      check("the provider is not consulted — the match fixture passes", out.ok, JSON.stringify(out));
      check("ZERO rows written", (await quarantineRows(USER_B)).length === 0 && (await reportRows(USER_B)).length === 0);
      setTestModerationConfig();
    }

    // ── 7. isolation ──────────────────────────────────────────────────────
    console.log("\n7. isolation");
    {
      const b = await pgPool.query(`SELECT count(*)::int AS n FROM upload_quarantine WHERE user_id = $1`, [USER_B]);
      check("user B has none of user A's quarantine rows", b.rows[0].n === 0);
      const a = await pgPool.query(`SELECT count(*)::int AS n FROM upload_quarantine WHERE user_id = $1`, [USER_A]);
      check("user A's rows are scoped to user A", a.rows[0].n === 2);
    }
  } finally {
    await wipeUsers(pgPool, users);
    await pgPool.query(`DELETE FROM "user" WHERE id = ANY($1)`, [users]);
    await pgPool.end();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
