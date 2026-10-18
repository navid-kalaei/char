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
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { ensureDatabaseUrl, setTestModerationConfig, wipeUsers, testUploadContext, TEST_UPLOAD_IP } from "./test-support.ts";

ensureDatabaseUrl();
setTestModerationConfig(); // csam screen ON, provider = fake
const EMAIL_LOG = path.join(mkdtempSync(path.join(tmpdir(), "csam-screen-")), "email.log");
process.env.CHAR_FAKE_EMAIL_LOG = EMAIL_LOG;

const USER_A = "csam-test-a";
/** A LOGIN session IP for user A — distinct from the upload IP, so the
 *  snapshot assertion proves the session table was read. */
const SESSION_IP = "198.51.100.77";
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
  const { avatarKey, blobSize } = await import("../src/lib/images/blobs.ts");
  const { evidenceKeyId, openEvidence } = await import("../src/lib/crypto/evidence-box.ts");

  const users = [USER_A, USER_B, ADMIN];
  await wipeUsers(pgPool, users);
  for (const u of users) {
    await pgPool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", short_id, role) VALUES ($1, $1, $2, true, $3, $4)
       ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, email = EXCLUDED.email`,
      [u, u === ADMIN ? ADMIN_EMAIL : `${u}@example.test`, u.slice(0, 12), u === ADMIN ? "admin" : "user"],
    );
  }
  await pgPool.query(
    `INSERT INTO session (id, "expiresAt", token, "createdAt", "updatedAt", "ipAddress", "userAgent", "userId")
     VALUES ($1, now() + interval '7 days', $1, now(), now(), $2, 'login-ua', $3)`,
    [`csam-test-session-${Date.now()}`, SESSION_IP, USER_A],
  );

  const quarantineRows = async (userId: string) =>
    (await pgPool.query(`SELECT * FROM upload_quarantine WHERE user_id = $1`, [userId])).rows as Array<{
      id: string;
      sha256: string;
      bytes: Buffer;
      original_bytes: Buffer;
      original_sha256: string;
      original_md5: string;
      original_filename: string | null;
      original_mime: string | null;
      key_id: string;
      client_ip: string | null;
      user_agent: string | null;
      upload_route: string;
      uploader_snapshot: { email: string | null; found: boolean; sessions: Array<{ ipAddress: string | null }> };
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
  // Every store an image could be served from: the avatar blob (character
  // avatars live there since avatars-to-r2), the legacy bytea table, personas.
  const servedCount = async (hash: string) =>
    ((await blobSize(avatarKey(hash))) !== null ? 1 : 0) +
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
      const out = await readValidatedImage(fileOf(await fakeCsamFixturePng(null)), CAP, USER_A, testUploadContext());
      check("passes the validator", out.ok, JSON.stringify(out));
      check("bytes are our PNG", out.ok && out.bytes.subarray(1, 4).toString("latin1") === "PNG");
      check("zero quarantine rows", (await quarantineRows(USER_A)).length === 0);
      check("zero report rows", (await reportRows(USER_A)).length === 0);
    }

    // ── 2. match ──────────────────────────────────────────────────────────
    console.log("\n2. a hash MATCH");
    {
      // The upload carries bytes AFTER IEND: the re-encode drops them, the
      // preserved ORIGINAL must keep them — proof it is the file as sent.
      const upload = Buffer.concat([await fakeCsamFixturePng("match"), Buffer.from("TRAILING-EVIDENCE")]);
      const out = await readValidatedImage(fileOf(upload), CAP, USER_A, testUploadContext());
      check("uploader gets the generic 422", !out.ok && out.status === 422, JSON.stringify(out));
      check(
        "the message never says why",
        !out.ok && out.message === CSAM_REJECTION.message && !/csam|hash|match|report/i.test(out.message),
      );
      const q = await quarantineRows(USER_A);
      check("exactly ONE upload_quarantine row", q.length === 1, `${q.length}`);
      const row = q[0];
      check("row names the provider + its ref", row?.provider === "fake" && row?.provider_ref === "fake-track-id");
      // Encrypted at rest: neither column is the plaintext; both open with the key.
      check("stored copy is CIPHERTEXT at rest (no PNG signature)", !!row && row.bytes.subarray(1, 4).toString("latin1") !== "PNG");
      check("original is CIPHERTEXT at rest (trailer not visible)", !!row && !row.original_bytes.includes(Buffer.from("TRAILING-EVIDENCE")));
      check("rows record the key that sealed them", row?.key_id === evidenceKeyId());
      const storedPlain = row ? openEvidence(row.bytes) : Buffer.alloc(0);
      const originalPlain = row ? openEvidence(row.original_bytes) : Buffer.alloc(0);
      check("stored copy opens to our re-encoded PNG", storedPlain.subarray(1, 4).toString("latin1") === "PNG" && !storedPlain.includes(Buffer.from("TRAILING-EVIDENCE")));
      check("row sha256 is sha256 of the stored copy", !!row && row.sha256 === sha256(storedPlain));
      check("the ORIGINAL opens to the exact uploaded bytes (trailer intact)", originalPlain.equals(upload));
      check(
        "original sha256 + md5 are of the bytes as uploaded",
        row?.original_sha256 === sha256(upload) && row?.original_md5 === createHash("md5").update(upload).digest("hex"),
      );
      check(
        "request context recorded: IP, user agent, door, filename, mime",
        row?.client_ip === TEST_UPLOAD_IP && row?.user_agent === "char-test-suite" && row?.upload_route === "persona_avatar" &&
          row?.original_filename === "a.png" && row?.original_mime === "image/png",
        JSON.stringify({ ip: row?.client_ip, route: row?.upload_route, fn: row?.original_filename }),
      );
      const snap = row?.uploader_snapshot;
      check("uploader snapshot: email + the login IP a ban would delete", snap?.found === true && snap.email === `${USER_A}@example.test` && snap.sessions.some((x) => x.ipAddress === SESSION_IP), JSON.stringify(snap));
      // The one export path (scripts/quarantine-export.ts) gives back the exact
      // original, and refuses to write inside the repository.
      if (row) {
        const outDir = mkdtempSync(path.join(tmpdir(), "csam-export-"));
        const run = (dir: string) =>
          spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/ts-register.mjs", "scripts/quarantine-export.ts", row.id, dir], {
            env: process.env,
            encoding: "utf8",
          });
        const ok = run(outDir);
        const exported = readdirSync(outDir).find((f) => f.includes(".original."));
        check(
          "quarantine:export writes the exact original + a manifest with its fingerprints",
          ok.status === 0 && !!exported && readFileSync(path.join(outDir, exported)).equals(upload) && ok.stdout.includes(sha256(upload)),
          ok.stderr.slice(0, 200),
        );
        rmSync(outDir, { recursive: true, force: true });
        const inRepo = run(path.join(process.cwd(), "tmp-evidence-should-not-exist"));
        check("quarantine:export refuses a directory inside the repo", inRepo.status === 2 && !existsSync(path.join(process.cwd(), "tmp-evidence-should-not-exist")), inRepo.stderr.slice(0, 200));
      }
      check("nothing with those bytes in a serving store", (await servedCount(sha256(storedPlain))) === 0 && (await servedCount(sha256(upload))) === 0);
      const r = await reportRows(USER_A);
      check("exactly ONE content_report", r.length === 1, `${r.length}`);
      check(
        "report: target_kind=upload → the quarantine row, reason=csam_hash_match",
        r[0]?.target_kind === "upload" && r[0]?.target_id === row?.id && r[0]?.reason === "csam_hash_match",
      );
      check("quarantine row links back to the report", !!row && row.report_id === r[0]?.id);
      // L1: the match put the uploader on a csam_report hold, linked to the row.
      const holds = (
        await pgPool.query(
          `SELECT reason, placed_by, reference, until, session_snapshot FROM legal_hold WHERE user_id = $1 AND released_at IS NULL`,
          [USER_A],
        )
      ).rows as Array<{ reason: string; placed_by: string; reference: string; until: string; session_snapshot: Array<{ ipAddress: string | null }> }>;
      const h = holds[0];
      check("the uploader is on an active csam_report legal hold", holds.length === 1 && h?.reason === "csam_report", JSON.stringify(holds));
      check("…placed by the system, referencing the quarantine row", h?.placed_by === "system:csam-screen" && h?.reference === `quarantine:${row?.id}`);
      check("…for one year from the match", !!h && Math.abs(Number(h.until) - (Date.now() + 365 * 86_400_000)) < 120_000);
      check("…with the login sessions preserved in it", !!h && h.session_snapshot.some((x) => x.ipAddress === SESSION_IP));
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
      const out = await readValidatedImage(fileOf(await fakeCsamFixturePng("infra")), CAP, USER_A, testUploadContext());
      check("refused with the 503 'try again later'", !out.ok && out.status === 503 && out.message === CSAM_UNAVAILABLE.message, JSON.stringify(out));
      check("ZERO new quarantine rows", (await quarantineRows(USER_A)).length === before);
      check("ZERO new report rows", (await reportRows(USER_A)).length === 1);
    }

    // ── 4. rejected credential ────────────────────────────────────────────
    console.log("\n4. rejected credential (misconfig)");
    {
      const out = await readValidatedImage(fileOf(await fakeCsamFixturePng("misconfig")), CAP, USER_A, testUploadContext());
      check("refused with 503 — never 'allowed'", !out.ok && out.status === 503, JSON.stringify(out));
      check("ZERO new quarantine rows", (await quarantineRows(USER_A)).length === 1);
      check("ZERO new report rows", (await reportRows(USER_A)).length === 1);
    }

    // ── 5. the card-import door ───────────────────────────────────────────
    console.log("\n5. card import (PNG card) — the second door");
    {
      const card = { spec: "chara_card_v2", data: { name: "Marker", description: "x", first_mes: "hi" } };
      const markedCard = cardPng(await fakeCsamFixturePng("match"), card);
      const bad = await importCardFile(USER_A, markedCard, "marker.png", {
        moderate: false,
        upload: testUploadContext("card_import"),
      });
      check("a marked card is refused with the generic 422", !bad.ok && bad.status === 422, JSON.stringify(bad));
      check("…and quarantined (now TWO rows for the uploader)", (await quarantineRows(USER_A)).length === 2);
      check("…with its own report", (await reportRows(USER_A)).length === 2);
      const cardRow = (await quarantineRows(USER_A)).find((x) => x.upload_route === "card_import");
      check(
        "…recording the card-import door, its filename and the ORIGINAL card (chara chunk intact)",
        !!cardRow && cardRow.original_filename === "marker.png" && openEvidence(cardRow.original_bytes).equals(markedCard),
      );
      const ok = await importCardFile(USER_A, cardPng(await fakeCsamFixturePng(null), card), "clear.png", {
        moderate: false,
        upload: testUploadContext("card_import"),
      });
      check("a clear card still imports", ok.ok, JSON.stringify(ok));
    }

    // ── 6. screen off ─────────────────────────────────────────────────────
    console.log("\n6. CHAR_CSAM_SCREEN=off");
    {
      setTestModerationConfig({ csamScreen: "off" });
      const out = await readValidatedImage(fileOf(await fakeCsamFixturePng("match")), CAP, USER_B, testUploadContext());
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
