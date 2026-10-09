// Live R2 preflight — proves an env file's image-store credential WORKS against
// the real bucket before a deploy ships it. check-env.mjs proves the FILE is
// well-formed (all-or-nothing set, https, not a public r2.dev URL); this proves
// the four values open the bucket with exactly the operations the app needs
// (src/lib/images/blobs.ts): a random probe object is PUT, read back
// byte-for-byte, and DELETEd. The probe key is not a content hash, so
// /img/[hash] can never serve it.
//
// Also enforces deployment.md's "staging and prod never share an R2 bucket":
// under CHAR_ENV=production it decrypts the repo's .env.staging.enc and fails
// if the two point at the same bucket or use the same access key — and, since
// it already holds both files, if they share a RESTIC_REPOSITORY.
//
// Failure semantics (vendor doctrine, same as stripe-/photodna-preflight.mjs):
//   PROVEN misconfig → exit 1, blocks the deploy: any 4xx from R2 (bad key,
//     bad signature, no such bucket, access denied), an endpoint host that
//     does not resolve or refuses TLS (a typo'd account id), a read-back mismatch, a shared
//     staging bucket. With R2 broken every render burns provider COGS and
//     then fails at store.
//   CANNOT verify → warn, exit 0: timeout, 5xx/429, connection reset. An R2
//     outage must not block deploying unrelated fixes.
//   ⊘ skipped when all four vars are blank outside production (check:env
//     judges that posture; in production blank is fatal there and here).
//
// Usage: node scripts/r2-preflight.mjs [envfile]   (default .env.production;
// a *.enc path is decrypted via sops). Run by deploy.sh step 2/8; also
// `npm run check:r2 -- .env.production.enc` to prove a fresh credential.
// Not checkable from an S3 credential: whether the bucket's public r2.dev URL
// is enabled — that is a dashboard check (deployment.md §8 R2).

import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { readEnvFile } from "./lib/env-file.mjs";

const path = process.argv[2] ?? ".env.production";
const STAGING_ENV = fileURLToPath(new URL("../.env.staging.enc", import.meta.url));
const R2 = ["CHAR_R2_ENDPOINT", "CHAR_R2_BUCKET", "CHAR_R2_ACCESS_KEY_ID", "CHAR_R2_SECRET_ACCESS_KEY"];
const TIMEOUT_MS = 20_000;
// Network-level codes that mean "couldn't reach it", not "it's misconfigured".
const TRANSIENT = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "EPIPE", "UND_ERR_SOCKET"]);

let env;
try {
  env = readEnvFile(path);
} catch (e) {
  console.error(`✗ cannot read/decrypt ${path}: ${e.message}`);
  process.exit(1);
}

let failed = false;
const OK = (m) => console.log(`  ✓ ${m}`);
const WARN = (m) => console.log(`  ⚠ ${m}`);
const FAIL = (m) => { failed = true; console.log(`  ✗ ${m}`); };
const done = () => {
  if (failed) {
    console.log("\nR2 preflight FAILED — fix the image-store credential/bucket before deploying.\n");
    process.exit(1);
  }
  console.log("");
  process.exit(0);
};

const v = (k) => (env[k] ?? "").trim();
const charEnv = v("CHAR_ENV");
console.log(`\nR2 preflight — ${path} (CHAR_ENV=${charEnv || "unset"})`);

const present = R2.filter((k) => v(k));
if (present.length === 0) {
  if (charEnv === "production") FAIL("CHAR_R2_* blank under CHAR_ENV=production — image generation has no store");
  else console.log("  ⊘ CHAR_R2_* blank — nothing to verify (check:env judges the posture)");
  done();
}
if (present.length < R2.length) {
  FAIL(`R2 partially configured — missing ${R2.filter((k) => !v(k)).join(", ")}`);
  done();
}

// ── Isolation: prod never shares staging's bucket or key ────────────────────
if (charEnv === "production") {
  let staging = null;
  try {
    staging = readEnvFile(STAGING_ENV);
  } catch {
    WARN(`could not decrypt ${STAGING_ENV} — staging/prod bucket isolation not checked`);
  }
  if (staging) {
    const s = (k) => (staging[k] ?? "").trim();
    if (s("CHAR_R2_ENDPOINT") === v("CHAR_R2_ENDPOINT") && s("CHAR_R2_BUCKET") === v("CHAR_R2_BUCKET"))
      FAIL(`production uses the STAGING bucket (${v("CHAR_R2_BUCKET")}) — staging test images and prod user images would mix`);
    else if (s("CHAR_R2_ACCESS_KEY_ID") && s("CHAR_R2_ACCESS_KEY_ID") === v("CHAR_R2_ACCESS_KEY_ID"))
      FAIL("production reuses the STAGING R2 access key — one leaked staging credential would open prod images");
    else OK("isolated from staging (different bucket and access key)");
    // Same isolation for the off-host backup repo (riding here because this is
    // the one preflight that already decrypts staging): offsite-backup.sh runs
    // `restic forget --tag char --prune` with no env in the tag, so a shared
    // repo lets staging's churn evict prod's snapshots.
    if (v("RESTIC_REPOSITORY") && s("RESTIC_REPOSITORY") === v("RESTIC_REPOSITORY"))
      FAIL(`production and staging share RESTIC_REPOSITORY (${v("RESTIC_REPOSITORY")}) — the nightly prune would evict prod snapshots; give prod its own path (e.g. b2:<bucket>:prod)`);
  }
}

// ── Live probe: put → get → compare → delete ────────────────────────────────
const client = new S3Client({
  region: "auto", // R2 has no regions; the SDK still requires the field
  endpoint: v("CHAR_R2_ENDPOINT"),
  credentials: { accessKeyId: v("CHAR_R2_ACCESS_KEY_ID"), secretAccessKey: v("CHAR_R2_SECRET_ACCESS_KEY") },
  maxAttempts: 1, // a preflight reports; the app's own client does the retrying
});
const Bucket = v("CHAR_R2_BUCKET");
const Key = `__preflight/${randomUUID()}`;
const probe = randomBytes(32);

/** Run one S3 command under the timeout. */
async function send(cmd) {
  return client.send(cmd, { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
}

/** Turn an SDK error into a verdict: 4xx / unresolvable host = misconfig; the rest = unreachable. */
function judge(stage, e) {
  const status = e?.$metadata?.httpStatusCode;
  const code = [e?.code, e?.cause?.code].find((c) => typeof c === "string"); // not the DOMException number
  const msg = String(e?.message ?? e).replace(/\.+$/, "");
  const what = `${e?.name ?? "Error"}${status ? ` (HTTP ${status})` : ""}${code ? ` [${code}]` : ""}: ${msg}`;
  if (status && status >= 400 && status < 500 && status !== 429)
    FAIL(`${stage} rejected — ${what}. Check the access key/secret, bucket name and that the token has Object Read & Write on this bucket`);
  // ENOTFOUND = the host doesn't exist; a TLS handshake refusal (EPROTO, measured
  // on a typo'd account id) = Cloudflare doesn't serve that hostname. Both are
  // deterministic, so both are misconfig, not an outage.
  else if (code === "ENOTFOUND" || code === "EPROTO" || /^ERR_TLS|CERT/.test(code ?? ""))
    FAIL(`${stage}: endpoint is not a reachable R2 host — ${what}. CHAR_R2_ENDPOINT should be https://<accountid>.r2.cloudflarestorage.com`);
  else if (!status && !TRANSIENT.has(code) && e?.name !== "TimeoutError" && e?.name !== "AbortError")
    WARN(`${stage}: unexpected error — ${what} (not blocking; verify by hand)`);
  else WARN(`${stage}: R2 unreachable — ${what} (not blocking)`);
}

let wrote = false;
try {
  await send(new PutObjectCommand({ Bucket, Key, Body: probe, ContentType: "application/octet-stream" }));
  wrote = true;
  const out = await send(new GetObjectCommand({ Bucket, Key }));
  const back = Buffer.from(await out.Body.transformToByteArray());
  if (!back.equals(probe)) FAIL(`read-back mismatch — wrote ${probe.length} bytes, read ${back.length} different bytes`);
  else OK(`bucket ${Bucket} accepts put/get with this credential (probe read back byte-for-byte)`);
} catch (e) {
  judge(wrote ? "GET" : "PUT", e);
} finally {
  if (wrote) {
    try {
      await send(new DeleteObjectCommand({ Bucket, Key }));
      OK("delete works (probe removed — image takedowns can erase bytes)");
    } catch (e) {
      judge("DELETE", e);
    }
  }
}

done();
