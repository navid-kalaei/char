// Iteration-6 Phase-3 tests: cascade-delete + retention on the DERIVED Langfuse copy
// (docs/archive/prompt-management/langfuse-integration-plan.md §0/§3, R15b/R15c).
//
//   1. FAKE-PATH (always runs) — FakePlatform.pruneTracesOlderThan filters its ring by
//      the window, so the retention contract is covered even with no Langfuse up.
//   2. CASCADE-DELETE reaches Langfuse — the REAL account-delete hook (retireDeletedUser
//      → deleteUserTaskRuns → platform.deleteTraces) erases the authoritative Postgres
//      llm_task_run rows AND the derived Langfuse trace.
//   3. RETENTION prune on the SINGLE-SOURCED window — prunePlatformTraces() erases a
//      trace aged RD+1 days but KEEPS one aged RD-1 days (boundary keyed off
//      RAW_BODY_RETENTION_DAYS, so a second hardcoded window would flip it).
//   4. BLOB-DELETION gate (#8834) + residency — deleteTraces(user) removes the probe
//      user's ClickHouse rows (API 404) AND their MinIO blobs, while a second user's
//      trace + blob survive. If a probe blob is observed present then survives the
//      delete, the test FAILS LOUD (leaving intimate bodies in blob storage is an
//      R15b breach).
//
// Skips cleanly (like the DB-backed + Langfuse-backed suites) when DATABASE_URL or
// LANGFUSE_HOST is unset, so CI without either still passes. The MinIO blob assertion
// additionally skips (not fails) if the bucket can't be introspected — it only asserts
// blob-gone when it could first observe blob-present.
//
//   Run: npm run langfuse:up && npm run test:langfuse:retention
//   (needs DATABASE_URL + LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY [+ MINIO_ROOT_* for blobs])

import { readFileSync } from "fs";
import { newPublicId } from "../src/lib/short-id.ts";
import { createHash, createHmac } from "node:crypto";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

// Route the real executor at the real sink BEFORE the platform module is imported, so
// its lazy selector resolves to LangfusePlatform on first use.
process.env.CHAR_PROMPT_PLATFORM = "langfuse";

/** Load `key` from an env file into process.env if absent (mirrors ensureDatabaseUrl). */
function loadFrom(file: string, keys: string[]): void {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const key of keys) {
    if (process.env[key]) continue;
    const m = text.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, "m"));
    if (m?.[1]) process.env[key] = m[1].trim().replace(/^["']|["']$/g, "");
  }
}
loadFrom(".env.local", ["LANGFUSE_HOST", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"]);
loadFrom(".env.langfuse.local", ["MINIO_ROOT_USER", "MINIO_ROOT_PASSWORD"]);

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

const TASK = "enhance_description" as const; // keep the TaskName literal, not `string`
const uuid = () => (globalThis as { crypto: Crypto }).crypto.randomUUID();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function pollUntil(fn: () => Promise<boolean>, tries = 60, delayMs = 1500): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return true;
    await sleep(delayMs);
  }
  return false;
}
// Deletion is processed by the Langfuse worker queue, so confirmation lags the DELETE
// call by the queue's throughput, NOT our code. An adapter-written trace (trace + child
// generation observation) takes ~40s to erase even on an idle worker, and the retention
// prune runs behind the cascade delete's job — so budget generously (~5 min). A trace
// still present after this window means the delete did not take, not that it's slow.
const gonePoll = (fn: () => Promise<boolean>) => pollUntil(fn, 150, 2000);

// ── MinIO S3 introspection (ListObjectsV2, SigV4-signed GET) ────────────────────────
// The deployed compose maps MinIO's S3 API to 127.0.0.1:31491, bucket `langfuse`. We
// list object keys and match on `key.includes(traceId)` — Langfuse names each event
// blob `{projectId}/{type}/{entityId}/{eventId}.json`, and the trace/observation ids
// carry the run id — so this attributes a blob to a trace without knowing the layout.
const MINIO_ENDPOINT = (process.env.CHAR_LANGFUSE_MINIO_ENDPOINT ?? "http://localhost:31491").replace(/\/+$/, "");
const MINIO_BUCKET = process.env.CHAR_LANGFUSE_MINIO_BUCKET ?? "langfuse";
const MINIO_KEY = process.env.MINIO_ROOT_USER ?? "minio";
const MINIO_SECRET = process.env.MINIO_ROOT_PASSWORD ?? "miniosecret";

const sha256hex = (d: string) => createHash("sha256").update(d).digest("hex");
const hmac = (k: Buffer | string, d: string) => createHmac("sha256", k).update(d).digest();
const rfc3986 = (s: string) =>
  encodeURIComponent(s).replace(/[!*'()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/** List up to 1000 object keys (one page) in the bucket. ponytail: single page — a
 *  local test bucket stays small; paginate via NextContinuationToken if it grows.
 *  Returns null when the bucket can't be introspected (so the caller SKIPs, not fails). */
async function listMinioKeys(): Promise<string[] | null> {
  const region = "us-east-1";
  const url = new URL(MINIO_ENDPOINT);
  const { amzDate, dateStamp } = (() => {
    const iso = new Date().toISOString(); // plain node script — Date is allowed here
    const amz = iso.replace(/[:-]/g, "").replace(/\.\d{3}/, "");
    return { amzDate: amz, dateStamp: amz.slice(0, 8) };
  })();
  const canonicalUri = `/${MINIO_BUCKET}`;
  const query = { "list-type": "2", "max-keys": "1000" };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(query[k as keyof typeof query])}`)
    .join("&");
  const payloadHash = sha256hex("");
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalHeaders = `host:${url.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const canonicalRequest = ["GET", canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonicalRequest)].join("\n");
  let key = hmac(`AWS4${MINIO_SECRET}`, dateStamp);
  key = hmac(key, region);
  key = hmac(key, "s3");
  key = hmac(key, "aws4_request");
  const signature = createHmac("sha256", key).update(stringToSign).digest("hex");
  const auth = `AWS4-HMAC-SHA256 Credential=${MINIO_KEY}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  try {
    const res = await fetch(`${url.origin}${canonicalUri}?${canonicalQuery}`, {
      headers: { Authorization: auth, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate },
    });
    if (!res.ok) return null;
    const xml = await res.text();
    return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1] ?? "");
  } catch {
    return null;
  }
}

async function main() {
  const platformMod = await import("../src/lib/prompts/platform.ts");

  // ── 1. Fake-path retention contract (always runs — no DB, no Langfuse) ──────────
  console.log("\n  fake-path retention (FakePlatform.pruneTracesOlderThan):");
  {
    const fake = new platformMod.FakePlatform();
    const base = {
      userId: "u", task: TASK, promptId: "p", model: "m", groupId: "g",
      attempt: 1, input: "i", output: "o", costMicro: null, durationMs: null,
      outcome: null, finalText: null,
    };
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const fresh = new Date().toISOString();
    await fake.writeTrace({ ...base, id: "old", createdAt: old });
    await fake.writeTrace({ ...base, id: "fresh", createdAt: fresh });
    await fake.pruneTracesOlderThan(new Date(Date.now() - 30 * 86_400_000).toISOString());
    const ids = fake.recordedTraces().map((t) => t.id);
    check("prune erases the aged trace, keeps the fresh one", ids.length === 1 && ids[0] === "fresh", ids.join(","));
  }

  const host = (process.env.LANGFUSE_HOST ?? "").trim().replace(/\/+$/, "");
  const pk = (process.env.LANGFUSE_PUBLIC_KEY ?? "").trim();
  const sk = (process.env.LANGFUSE_SECRET_KEY ?? "").trim();
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set — live cascade/retention/blob tests skipped");
    return finish();
  }
  if (!host || !pk || !sk) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY not set (no local Langfuse)");
    return finish();
  }
  const authHeader = `Basic ${Buffer.from(`${pk}:${sk}`).toString("base64")}`;

  const store = await import("../src/lib/prompts/prompt-store.ts");
  const lifecycle = await import("../src/lib/prompts/run-lifecycle.ts");
  const cleanup = await import("../src/lib/auth/account-cleanup.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const lf = platformMod.getPromptPlatform();
  check("env selector routes at the REAL Langfuse sink", lf instanceof platformMod.LangfusePlatform);

  // A trace's owning end-user is its `userId` tag; the public list/delete filter by it.
  async function traceIdsFor(userId: string): Promise<string[]> {
    const res = await fetch(`${host}/api/public/traces?userId=${encodeURIComponent(userId)}&limit=50`, {
      headers: { Authorization: authHeader },
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { data?: { id: string }[] };
    return Array.isArray(body.data) ? body.data.map((t) => t.id) : [];
  }

  await store.seedPromptsIfAbsent();
  const { rows: pr } = await pgPool.query<{ id: string }>(
    `SELECT id FROM llm_prompt WHERE task = $1 AND active = true LIMIT 1`,
    [TASK],
  );
  // Bind as `string` up front: narrowing from the guard below is NOT carried
  // into the nested writeTraceFor closure.
  const promptId: string = pr[0]?.id ?? "";
  if (!promptId) throw new Error("no active prompt seeded — cannot seed a run row");

  async function writeTraceFor(userId: string, runId: string, createdAt: string): Promise<void> {
    await lf.writeTrace({
      id: runId, userId, task: TASK, promptId, model: "char-prime", groupId: uuid(),
      attempt: 1, input: `intimate input ${runId}`, output: `intimate output ${runId}`,
      costMicro: 1234, durationMs: 250, outcome: null, finalText: null, createdAt,
    });
  }

  const cascadeUser = `lf-cascade-${Date.now()}`;
  const retUser = `lf-retention-${Date.now()}`;
  const probeUser = `lf-probe-${Date.now()}`;
  const keepUser = `lf-keep-${Date.now()}`;
  const RD = lifecycle.RAW_BODY_RETENTION_DAYS;

  async function wipe(): Promise<void> {
    await pgPool.query(`DELETE FROM llm_task_run WHERE user_id = ANY($1)`, [
      [cascadeUser, retUser, probeUser, keepUser],
    ]);
  }

  try {
    // ── 2. Cascade-delete reaches Langfuse AND the authoritative PG rows ──────────
    console.log("\n  cascade-delete (retireDeletedUser → PG rows gone + Langfuse trace gone):");
    await wipe();
    const cascadeRun = uuid();
    await pgPool.query(
      `INSERT INTO llm_task_run
         (id, short_id, user_id, task, prompt_id, model, group_id, attempt, input, output,
          cost_micro, duration_ms, outcome, final_text, created_at)
       VALUES ($1,$6,$2,$3,$4,'char-prime',$5,1,'raw in','raw out',1234,250,NULL,NULL,now())`,
      [cascadeRun, cascadeUser, TASK, promptId, uuid(), newPublicId()],
    );
    await writeTraceFor(cascadeUser, cascadeRun, new Date().toISOString());
    const appeared = await pollUntil(async () => (await traceIdsFor(cascadeUser)).length > 0, 15);
    check("trace lands in Langfuse before the account delete", appeared);

    // Score-cascade proof (R15b): outcome scores ride on traces; per-user erasure
    // enumerates TRACES only, so this is the empirical check that Langfuse OSS
    // cascades a trace's scores on trace delete. If this ever fails, deleteByFilter
    // must also sweep score ids — do not build that until this proves the need.
    await lf.writeScore({ traceId: cascadeRun, name: "outcome", value: "accepted" });
    const scoresFor = async (traceId: string): Promise<number> => {
      const res = await fetch(
        `${host}/api/public/v2/scores?traceId=${encodeURIComponent(traceId)}&limit=10`,
        { headers: { Authorization: authHeader } },
      );
      if (!res.ok) return -1;
      const body = (await res.json()) as { data?: unknown[] };
      return Array.isArray(body.data) ? body.data.length : -1;
    };
    const scoreAppeared = await pollUntil(async () => (await scoresFor(cascadeRun)) > 0, 15);
    check("outcome score lands on the trace before the account delete", scoreAppeared);

    // The REAL account-delete hook — same path Better Auth's afterDelete runs.
    await cleanup.retireDeletedUser({ id: cascadeUser, email: "c@x.test", name: "C" });

    const { rows: leftover } = await pgPool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM llm_task_run WHERE user_id = $1`,
      [cascadeUser],
    );
    check("AUTHORITATIVE Postgres rows are gone (this is what counts)", leftover[0]?.n === "0", leftover[0]?.n);
    const traceGone = await gonePoll(async () => (await traceIdsFor(cascadeUser)).length === 0);
    check("derived Langfuse trace erased by the cascade (best-effort reached it)", traceGone);
    const scoresGone = await gonePoll(async () => (await scoresFor(cascadeRun)) === 0);
    check("trace's scores cascade with the trace delete (no score-sweep needed)", scoresGone);

    // ── 2b. Erasure obligation is durable and self-completing (sweep #11) ─────────
    // Against the REAL sink, deletion is worker-queued (~40s+), so the delete pass
    // enumerates traces it cannot yet prove gone. The obligation therefore persists
    // in pending_trace_erasure and only a later drain — one that lists ZERO traces —
    // clears it. This is the assertion that the re-drive works end-to-end on real
    // asynchronous deletion, not just against a stub.
    console.log("\n  erasure re-drive against the real sink (#11):");
    const pendingFor = async (u: string): Promise<number | null> => {
      const { rows } = await pgPool.query<{ attempts: number }>(
        `SELECT attempts FROM pending_trace_erasure WHERE user_id = $1`,
        [u],
      );
      return rows[0]?.attempts ?? null;
    };
    // The account-delete hook above recorded the obligation. It is either already
    // verified (the pass happened to list zero) or still on the books — never lost.
    const drained = await pollUntil(async () => {
      if ((await pendingFor(cascadeUser)) === null) return true;
      await lifecycle.drivePendingErasures();
      return (await pendingFor(cascadeUser)) === null;
    }, 20);
    check("pending erasure drains to VERIFIED complete against real Langfuse", drained);
    check("…and the traces really are gone", (await traceIdsFor(cascadeUser)).length === 0);

    // ── 3. Retention prune on the SINGLE-SOURCED window ──────────────────────────
    console.log("\n  retention prune (single-sourced RAW_BODY_RETENTION_DAYS window):");
    const insideRun = uuid(); // aged RD-1 → INSIDE window → must survive
    const outsideRun = uuid(); // aged RD+1 → past window → must be pruned
    await writeTraceFor(retUser, insideRun, new Date(Date.now() - (RD - 1) * 86_400_000).toISOString());
    await writeTraceFor(retUser, outsideRun, new Date(Date.now() - (RD + 1) * 86_400_000).toISOString());
    const bothIn = await pollUntil(async () => (await traceIdsFor(retUser)).length >= 2, 20);
    check("both retention traces ingested (inside + outside the window)", bothIn);

    // Drives the SAME window as the PG scrub via RAW_BODY_RETENTION_DAYS. A second
    // hardcoded window would flip one of the two boundary assertions below.
    await lifecycle.prunePlatformTraces();
    const outsideGone = await gonePoll(async () => !(await traceIdsFor(retUser)).includes(outsideRun));
    check("trace aged RD+1 days is pruned", outsideGone);
    const insideKept = (await traceIdsFor(retUser)).includes(insideRun);
    check("trace aged RD-1 days SURVIVES (window not over-broad / not a second literal)", insideKept);

    // ── 4. Blob-deletion gate (#8834) + residency ────────────────────────────────
    console.log("\n  blob deletion (ClickHouse rows + MinIO blobs) + residency:");
    const probeRun = uuid();
    const keepRun = uuid();
    await writeTraceFor(probeUser, probeRun, new Date().toISOString());
    await writeTraceFor(keepUser, keepRun, new Date().toISOString());
    const probeUp = await pollUntil(async () => (await traceIdsFor(probeUser)).length > 0, 20);
    const keepUp = await pollUntil(async () => (await traceIdsFor(keepUser)).length > 0, 20);
    check("probe + keep traces both ingested", probeUp && keepUp);

    // Observe the MinIO blobs for each run BEFORE deleting (blob upload lags ingestion).
    const hasBlob = async (runId: string): Promise<boolean> => {
      const keys = await listMinioKeys();
      return keys === null ? false : keys.some((k) => k.includes(runId));
    };
    const minioReachable = (await listMinioKeys()) !== null;
    const probeBlobPresent = minioReachable && (await pollUntil(() => hasBlob(probeRun), 20));
    const keepBlobPresent = minioReachable && (await hasBlob(keepRun));
    if (!minioReachable) {
      console.log("  \x1b[33m⊘ SKIP\x1b[0m MinIO not introspectable (endpoint/creds) — blob-gone assertion skipped");
    } else {
      check("probe trace has a MinIO blob before deletion (something to erase)", probeBlobPresent);
    }

    // The erasure under test.
    await lf.deleteTraces(probeUser);

    // ClickHouse rows gone == the public API (which reads ClickHouse) no longer returns
    // the trace. Residency: the keep user's trace is untouched.
    const probeChGone = await gonePoll(async () => (await traceIdsFor(probeUser)).length === 0);
    check("probe ClickHouse rows gone (public API no longer returns the trace)", probeChGone);
    check("residency: keep user's trace SURVIVES (erase was scoped, not a wipe)", (await traceIdsFor(keepUser)).includes(keepRun));

    // The #8834 gate: if we saw the probe blob, it MUST be gone now — a surviving blob
    // is intimate content left in storage after erasure (R15b breach), so FAIL LOUD.
    if (minioReachable && probeBlobPresent) {
      const probeBlobGone = await gonePoll(async () => !(await hasBlob(probeRun)));
      check("#8834 GATE: probe MinIO blob is ERASED (no intimate body left in blob storage)", probeBlobGone);
      if (keepBlobPresent) {
        check("residency: keep user's MinIO blob SURVIVES", await hasBlob(keepRun));
      }
    }
  } finally {
    await wipe();
    for (const u of [cascadeUser, retUser, probeUser, keepUser]) await lf.deleteTraces(u);
    await pgPool.query(`DELETE FROM deleted_account_audit WHERE id = $1`, [cascadeUser]).catch(() => {});
    await pgPool
      .query(`DELETE FROM pending_trace_erasure WHERE user_id = ANY($1)`, [
        [cascadeUser, retUser, probeUser, keepUser],
      ])
      .catch(() => {});
    // Restore the fake double for any downstream suite; drop the memoized langfuse instance.
    platformMod.setPromptPlatform(new platformMod.FakePlatform());
    await pgPool.end();
  }

  return finish();
}

function finish(): void {
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
