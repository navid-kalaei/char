import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { isImageHash } from "@/lib/images/urls";

/**
 * Generated-image bytes (community architecture §3.3). Content-addressed: the
 * key is the sha256 of the bytes, so storing the same image twice is free and a
 * key can never name someone else's object by guessing (a 256-bit hash is not
 * enumerable) — but the KEY IS NOT THE AUTHORIZATION. `/img/[hash]` authorizes
 * every read against the `generated_image` row; this module is a dumb store.
 *
 * Prod = Cloudflare R2 (S3 API). Dev/test = `data/blobs/<hash>` on disk when the
 * four CHAR_R2_* vars are absent, so local work and `npm run test:images` need no
 * bucket. The fallback REFUSES to run under NODE_ENV=production (and `check:env`
 * fails a prod env file missing the R2 vars), so it can never become the prod path.
 *
 * Avatars stay in the Postgres `bytea` store — see §3.3; the two stores'
 * guarantees are deliberately independent.
 */

// CHAR_BLOB_DIR re-roots the dev fallback — the visual-regression server
// (scripts/lib/visual-server.ts) points it at `.visual/blobs`, because its
// database is separate and a content-addressed dir shared with the dev DB lets
// one database's purge delete bytes the other still serves. Dev-only like the
// fallback itself; check:env refuses it in a prod env file.
const LOCAL_DIR = process.env.CHAR_BLOB_DIR?.trim()
  ? path.resolve(process.env.CHAR_BLOB_DIR.trim())
  : path.join(process.cwd(), "data", "blobs");

type R2Config = {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

function r2Config(): R2Config | null {
  const endpoint = process.env.CHAR_R2_ENDPOINT;
  const bucket = process.env.CHAR_R2_BUCKET;
  const accessKeyId = process.env.CHAR_R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.CHAR_R2_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return { endpoint, bucket, accessKeyId, secretAccessKey };
}

/** True when bytes go to R2 (prod). False = the dev/test filesystem fallback. */
export function usingR2(): boolean {
  return r2Config() !== null;
}

let cached: { cfg: R2Config; client: S3Client } | null = null;

function clientFor(cfg: R2Config): S3Client {
  if (cached && cached.cfg.endpoint === cfg.endpoint && cached.cfg.bucket === cfg.bucket) {
    return cached.client;
  }
  const client = new S3Client({
    region: "auto", // R2 has no regions; the SDK still requires the field
    endpoint: cfg.endpoint,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });
  cached = { cfg, client };
  return client;
}

/** The one derived object this store knows: the ~40 KB WebP tile beside a
 *  hash's PNG (`lib/images/tiles.ts` writes it, `/img/[hash]?tile=1` reads it).
 *  A suffix, not a prefix, so the dev fallback's flat `data/blobs/` dir and an
 *  R2 listing keep an image's objects adjacent. */
const TILE_SUFFIX = ".tile";
export const TILE_CONTENT_TYPE = "image/webp";
export function tileKey(hash: string): string {
  if (!isImageHash(hash)) throw new Error("Invalid blob hash");
  return `${hash}${TILE_SUFFIX}`;
}

// Validated on every call — it is also what keeps the local fallback's path join
// inside data/blobs (no traversal is reachable from a well-formed key: 64 hex
// chars, optionally followed by the tile suffix — nothing else).
const BLOB_KEY_RE = /^[a-f0-9]{64}(\.tile)?$/;
function assertHash(key: string): string {
  if (!BLOB_KEY_RE.test(key)) throw new Error("Invalid blob hash");
  return key;
}

function localPath(hash: string): string {
  return path.join(LOCAL_DIR, assertHash(hash));
}

/** The dev fallback must never be the production path — fail loudly instead. */
function requireLocalAllowed(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Image storage is not configured: set CHAR_R2_ENDPOINT / CHAR_R2_BUCKET / " +
        "CHAR_R2_ACCESS_KEY_ID / CHAR_R2_SECRET_ACCESS_KEY (the on-disk fallback is dev-only)"
    );
  }
}

/** Store bytes under their hash. Idempotent — same hash, same bytes. */
export async function putBlob(hash: string, bytes: Uint8Array, contentType = "image/png"): Promise<void> {
  assertHash(hash);
  const cfg = r2Config();
  if (!cfg) {
    requireLocalAllowed();
    await mkdir(LOCAL_DIR, { recursive: true });
    await writeFile(localPath(hash), bytes);
    return;
  }
  await clientFor(cfg).send(
    new PutObjectCommand({ Bucket: cfg.bucket, Key: hash, Body: bytes, ContentType: contentType })
  );
}

/**
 * Read the bytes back, or null when the object is gone. Buffered, not streamed:
 * a generated portrait is ~1 MB and buffering keeps the route a two-liner.
 * <!-- ponytail: buffered read; switch to transformToWebStream() if images grow -->
 */
export async function getBlob(hash: string): Promise<Uint8Array | null> {
  assertHash(hash);
  const cfg = r2Config();
  if (!cfg) {
    requireLocalAllowed();
    try {
      return await readFile(localPath(hash));
    } catch {
      return null;
    }
  }
  try {
    const out = await clientFor(cfg).send(new GetObjectCommand({ Bucket: cfg.bucket, Key: hash }));
    if (!out.Body) return null;
    return await out.Body.transformToByteArray();
  } catch {
    // NoSuchKey and every other read failure surface the same way: the caller
    // (the serving route) 404s and reports the inconsistency itself.
    return null;
  }
}

/** A streamed read: the serving route's memory stays O(1) instead of
 *  O(concurrent views × blob size) — image-pipeline-concurrency-and-memory.md
 *  §3.2, the upgrade path getBlob's own note names. `size` rides along when
 *  the store knows it (Content-Length). Null = object gone, same as getBlob. */
export interface BlobStream {
  stream: ReadableStream<Uint8Array>;
  size: number | null;
}

export async function getBlobStream(hash: string): Promise<BlobStream | null> {
  assertHash(hash);
  const cfg = r2Config();
  if (!cfg) {
    requireLocalAllowed();
    try {
      const p = localPath(hash);
      const { size } = await stat(p);
      // Readable.toWeb's generic yields ReadableStream<any>; the file stream's
      // chunks are Buffers (Uint8Array) by construction.
      const stream = Readable.toWeb(createReadStream(p)) as ReadableStream<Uint8Array>;
      return { stream, size };
    } catch {
      return null;
    }
  }
  try {
    const out = await clientFor(cfg).send(new GetObjectCommand({ Bucket: cfg.bucket, Key: hash }));
    if (!out.Body) return null;
    return {
      stream: out.Body.transformToWebStream() as ReadableStream<Uint8Array>,
      size: out.ContentLength ?? null,
    };
  } catch {
    // NoSuchKey and every other read failure surface the same way: the caller
    // 404s and reports the inconsistency itself (getBlob's contract).
    return null;
  }
}

/** Delete the object. Missing = success (deleting twice must not throw). */
export async function deleteBlob(hash: string): Promise<void> {
  assertHash(hash);
  const cfg = r2Config();
  if (!cfg) {
    requireLocalAllowed();
    await unlink(localPath(hash)).catch(() => {});
    return;
  }
  await clientFor(cfg).send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: hash }));
}

/** Whether the object exists — used by tests and the future orphan sweep. */
export async function blobExists(hash: string): Promise<boolean> {
  assertHash(hash);
  const cfg = r2Config();
  if (!cfg) {
    requireLocalAllowed();
    return await readFile(localPath(hash)).then(
      () => true,
      () => false
    );
  }
  try {
    await clientFor(cfg).send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: hash }));
    return true;
  } catch {
    return false;
  }
}
