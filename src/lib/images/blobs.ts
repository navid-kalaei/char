import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { randomUUID } from "node:crypto";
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
import type { AvatarSize } from "@/lib/images/avatar-sizes";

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
 * Character-avatar MASTERS live here too, under `avatarKey(hash)` — a COPY of
 * the picked bytes (community §10.3), owned by the character store, not by
 * lib/images — with their WebP derivatives under `avatarKey(hash, width)`.
 * The two stores' guarantees stay independent because nothing in
 * lib/images deletes an avatar key: the one byte deleter,
 * `deleteBlobIfUnreferenced` (store.ts), removes exactly `imageObjectKeys(hash)`
 * — the master, its tile and its view.
 *
 * A KEY IS NEVER RECOMPUTED FROM STORED BYTES. The key is sha256 of the bytes
 * DELIVERED: the stored WebP master for anything written since 2026-10-27,
 * the original PNG for the objects re-encoded in place that day
 * (`scripts/image-masters-to-webp.ts`). A reader that needs the hash takes
 * it from the row (`generated_image.hash`, `character_card.avatar_hash`),
 * and the avatar crossover copies under the image's hash (`putAvatar(bytes,
 * key)`); `card_id` derives from `avatar_hash`, which is why a re-key was
 * never an option.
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

/** The derived objects this store knows sit beside a hash's master as a SUFFIX,
 *  not a prefix, so the dev fallback's flat `data/blobs/` dir and an R2 listing
 *  keep an image's objects adjacent.
 *  - tile: the ~40 KB 400 px WebP (`lib/images/derivatives.ts` writes it,
 *    `/img/[hash]?tile=1` reads it); shares the master's lifecycle.
 *  - view: the 1200 px-long-edge WebP for open views — 55–109 KB measured
 *    for a 1248×1824 master, ≈ 1–2 % of its PNG (same module writes it,
 *    `/img/[hash]?view=1` reads it); shares the master's lifecycle.
 *  - avatar: a character avatar's master copy, keyed by its SOURCE hash
 *    (= `character_card.avatar_hash`); never deleted by lib/images. */
const TILE_SUFFIX = ".tile";
export const TILE_CONTENT_TYPE = "image/webp";
export function tileKey(hash: string): string {
  if (!isImageHash(hash)) throw new Error("Invalid blob hash");
  return `${hash}${TILE_SUFFIX}`;
}

const VIEW_SUFFIX = ".view";
export const VIEW_CONTENT_TYPE = "image/webp";
export function viewKey(hash: string): string {
  if (!isImageHash(hash)) throw new Error("Invalid blob hash");
  return `${hash}${VIEW_SUFFIX}`;
}

/** The ONE list of a generated image's objects — what the byte deleter removes
 *  and what the edge purge mirrors as URLs (`purge.ts`). Avatar keys are
 *  deliberately absent: an avatar is a COPY with its own lifecycle (§10.3). */
export function imageObjectKeys(hash: string): string[] {
  return [hash, tileKey(hash), viewKey(hash)];
}

/** What a MASTER object is: a full-size WebP (`encodeMaster`, derivatives.ts)
 *  for every generated image and avatar — since 2026-10-27, when the local
 *  PNG store was re-encoded in place (no R2 master existed yet). The streamed
 *  routes state this type for a master; code holding the bytes sniffs them
 *  (`imageMimeOf`, mime.ts) because persona bytea avatars may still be PNG. */
export const MASTER_CONTENT_TYPE = "image/webp";

export const AVATAR_SUFFIX = ".avatar";
export const AVATAR_CONTENT_TYPE = MASTER_CONTENT_TYPE;

/** The avatar derivative widths + the `?s=` parser live in the PURE
 *  `avatar-sizes.ts` (a client surface imports the width it displays from
 *  there); the store re-exports them so every server reader keeps one import. */
export {
  AVATAR_PEEK_WIDTH,
  AVATAR_TILE_WIDTH,
  AVATAR_VIEW_WIDTH,
  AVATAR_SIZES,
  AvatarSizeSchema,
  parseAvatarSize,
} from "@/lib/images/avatar-sizes";
export type { AvatarSize } from "@/lib/images/avatar-sizes";
export const AVATAR_DERIVATIVE_CONTENT_TYPE = "image/webp";

/** `<hash>.avatar` (the master) or, with a width, `<hash>.avatar<width>`. */
export function avatarKey(hash: string, width?: AvatarSize): string {
  if (!isImageHash(hash)) throw new Error("Invalid blob hash");
  return `${hash}${AVATAR_SUFFIX}${width ?? ""}`;
}

// Validated on every call — it is also what keeps the local fallback's path join
// inside data/blobs (no traversal is reachable from a well-formed key: 64 hex
// chars, optionally followed by `.tile`, `.view` or `.avatar` + 2–4 digits —
// nothing else). The digits reserve `<hash>.avatar160`-style WebP derivatives
// (design doc image-storage-format-and-avatar-store §5.3) without another regex change.
const BLOB_KEY_RE = /^[a-f0-9]{64}(\.tile|\.view|\.avatar(\d{2,4})?)?$/;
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
export async function putBlob(hash: string, bytes: Uint8Array, contentType: string = MASTER_CONTENT_TYPE): Promise<void> {
  assertHash(hash);
  const cfg = r2Config();
  if (!cfg) {
    requireLocalAllowed();
    await mkdir(LOCAL_DIR, { recursive: true });
    // Write-then-rename so a concurrent reader never streams a half-written
    // file (the avatar backfill copies while the routes serve, and those routes
    // are cached `immutable`). R2 PUTs are atomic already. A crash leaves only a
    // `.tmp-*` file, which no valid key can name.
    const dest = localPath(hash);
    const tmp = `${dest}.tmp-${randomUUID()}`;
    await writeFile(tmp, bytes);
    await rename(tmp, dest);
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

/** The object's byte length without downloading it (HEAD / stat), or null when
 *  absent — the avatar backfill's `--verify` compares it to the source row. */
export async function blobSize(hash: string): Promise<number | null> {
  assertHash(hash);
  const cfg = r2Config();
  if (!cfg) {
    requireLocalAllowed();
    return await stat(localPath(hash)).then(
      (s) => s.size,
      () => null
    );
  }
  try {
    const out = await clientFor(cfg).send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: hash }));
    // A HEAD that succeeds means the object EXISTS; a missing length reads as 0
    // so a size comparison fails safe (mismatch) rather than "absent".
    return out.ContentLength ?? 0;
  } catch {
    return null;
  }
}

/** Whether the object exists — used by tests and the future orphan sweep. */
export async function blobExists(hash: string): Promise<boolean> {
  return (await blobSize(hash)) !== null;
}
