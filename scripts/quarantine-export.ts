// Export ONE sealed CSAM quarantine row for a CyberTipline / Cybertip.ca upload.
//
//   npm run quarantine:export -- <quarantine-id> <absolute output dir>
//
// This is the only way the evidence leaves the database in clear. It needs the
// database AND the environment's CHAR_QUARANTINE_KEY, so it runs where an
// operator already holds both (the prod host, after `npm run env:edit` /
// deploy.sh decrypted the env). It writes two files and a manifest, prints the
// fingerprints to quote in the report, and nothing else: no image bytes on
// stdout, no logging service.
//
// Refuses an output directory inside the repository (a stray `git add` must
// never be able to commit evidence). Delete the files once the upload is done —
// the sealed row stays the preserved copy (moderation-runbook.md §3).

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ensureDatabaseUrl, loadEnvFile } from "./test-support.ts";

ensureDatabaseUrl();
loadEnvFile(".env.local"); // dev only; on a host the key comes from the process env

const [id, outDirArg] = process.argv.slice(2);
if (!id || !outDirArg || !path.isAbsolute(outDirArg)) {
  console.error("usage: npm run quarantine:export -- <quarantine-id> <absolute output dir>");
  process.exit(2);
}
const outDir = path.resolve(outDirArg);
const repo = path.resolve(process.cwd());
if (outDir === repo || outDir.startsWith(repo + path.sep)) {
  console.error(`refusing to write evidence inside the repository (${repo}) — pick a directory outside it`);
  process.exit(2);
}

const { pgPool } = await import("../src/lib/auth/db.ts");
const { evidenceKeyId, openEvidence } = await import("../src/lib/crypto/evidence-box.ts");
try {
  const row = (
    await pgPool.query(
      `SELECT id, user_id, bytes, original_bytes, original_sha256, original_md5, original_filename,
              original_mime, key_id, client_ip, upload_route, created_at, report_id, provider_ref
         FROM upload_quarantine WHERE id = $1`,
      [id],
    )
  ).rows[0] as
    | {
        id: string;
        user_id: string;
        bytes: Buffer;
        original_bytes: Buffer;
        original_sha256: string;
        original_md5: string;
        original_filename: string | null;
        original_mime: string | null;
        key_id: string;
        client_ip: string | null;
        upload_route: string;
        created_at: string;
        report_id: string | null;
        provider_ref: string | null;
      }
    | undefined;
  if (!row) {
    console.error(`no quarantine row ${id}`);
    process.exit(1);
  }
  if (row.key_id !== evidenceKeyId()) {
    console.error(`row was sealed with key ${row.key_id}, this environment's key is ${evidenceKeyId()} — wrong CHAR_QUARANTINE_KEY`);
    process.exit(1);
  }
  const original = openEvidence(row.original_bytes);
  const stored = openEvidence(row.bytes);
  if (createHash("sha256").update(original).digest("hex") !== row.original_sha256) {
    console.error("decrypted original does not match its recorded sha256 — do not use; report this");
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });
  const ext = (row.original_filename?.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? "bin").toLowerCase();
  const originalPath = path.join(outDir, `${row.id}.original.${ext}`);
  const storedPath = path.join(outDir, `${row.id}.reencoded.png`);
  writeFileSync(originalPath, original, { mode: 0o600 });
  writeFileSync(storedPath, stored, { mode: 0o600 });
  const manifest = {
    quarantineId: row.id,
    reportId: row.report_id,
    uploaderUserId: row.user_id,
    matchedAtUtc: new Date(Number(row.created_at)).toISOString(),
    uploadIp: row.client_ip,
    uploadRoute: row.upload_route,
    originalFilename: row.original_filename,
    originalMime: row.original_mime,
    originalSha256: row.original_sha256,
    originalMd5: row.original_md5,
    providerRef: row.provider_ref,
  };
  writeFileSync(path.join(outDir, `${row.id}.manifest.json`), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(manifest, null, 2));
  console.log(`\nwrote ${originalPath}\n      ${storedPath}\nDelete them after the upload — the sealed row is the preserved copy.`);
} finally {
  await pgPool.end();
}
