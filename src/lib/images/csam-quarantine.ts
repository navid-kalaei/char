// The sealed quarantine for a hash-matched upload (L19).
//
// "Store nothing" is the wrong fix: 18 U.S.C. § 2258A (extended by the REPORT
// Act) obliges the provider to report apparent CSAM to NCMEC AND to preserve
// the material — plus "reasonably accessible" files and data that give context
// about it or the person — for one year, in a secure location with limited
// access. So a match is written HERE and never to the serving stores:
//   • both copies SEALED (lib/crypto/evidence-box.ts): the file exactly as
//     uploaded (metadata intact — the context the statute names) and our
//     re-encode (what the provider matched);
//   • the original's sha256 + md5 in clear, for the CyberTipline form;
//   • the REQUEST context — IP, user agent, door, filename, source URL,
//     session — which no other table records;
//   • an uploader snapshot taken NOW, because a ban wipes sessions and an
//     account deletion drops the user row.
// The evidence row and its `content_report` commit together; the legal hold
// and the admin email follow (csam-screen.ts drives the order).
//
// Design + the manual incident procedure:
// docs/roadmap/engineering/csam-evidence-capture-and-preservation.md
// Human runbook (CyberTipline filing, preservation): moderation-runbook.md §3.

import { createHash, randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, uploadQuarantine } from "@/db/index";
import { session, user } from "@/db/schema/auth";
import { fileQuarantineReport } from "@/lib/community/reports";
import { evidenceKeyId, sealEvidence } from "@/lib/crypto/evidence-box";
import type { UploadContext } from "@/lib/images/upload-context";
import { nowMs } from "@/lib/now";

/** The uploader as they were at match time — stored as jsonb, parsed on read. */
export const UploaderSnapshotSchema = z.object({
  id: z.string(),
  /** False when the user row was already gone (deleted mid-upload). */
  found: z.boolean(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  handle: z.string().nullable(),
  birthdate: z.string().nullable(),
  signedUpAt: z.string().nullable(),
  sessions: z.array(
    z.object({
      id: z.string(),
      createdAt: z.string(),
      updatedAt: z.string(),
      expiresAt: z.string(),
      ipAddress: z.string().nullable(),
      userAgent: z.string().nullable(),
    }),
  ),
});
export type UploaderSnapshot = z.infer<typeof UploaderSnapshotSchema>;

/** Every session the account holds right now — the login IPs a ban deletes. */
const SNAPSHOT_SESSION_CAP = 50;

const iso = (d: Date | string | null | undefined): string | null =>
  d == null ? null : new Date(d).toISOString();

export async function snapshotUploader(userId: string): Promise<UploaderSnapshot> {
  const [row] = await db
    .select({
      email: user.email,
      name: user.name,
      handle: user.handle,
      birthdate: user.birthdate,
      createdAt: user.createdAt,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  const sessions = await db
    .select({
      id: session.id,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      expiresAt: session.expiresAt,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
    })
    .from(session)
    .where(eq(session.userId, userId))
    .orderBy(desc(session.updatedAt))
    .limit(SNAPSHOT_SESSION_CAP);
  return {
    id: userId,
    found: row !== undefined,
    email: row?.email ?? null,
    name: row?.name ?? null,
    handle: row?.handle ?? null,
    birthdate: row?.birthdate ?? null, // stored as a date string; kept verbatim
    signedUpAt: iso(row?.createdAt),
    sessions: sessions.map((s) => ({
      id: s.id,
      createdAt: new Date(s.createdAt).toISOString(),
      updatedAt: new Date(s.updatedAt).toISOString(),
      expiresAt: new Date(s.expiresAt).toISOString(),
      ipAddress: s.ipAddress ?? null,
      userAgent: s.userAgent ?? null,
    })),
  };
}

/** The session that made the request, if the cookie still resolves. Looked up
 *  only on a match. Dynamic import: lib/auth/auth pulls in the whole auth
 *  config, which must not load for every module that imports this one. */
async function resolveSessionId(headers: Headers): Promise<string | null> {
  try {
    const { auth } = await import("@/lib/auth/auth");
    const s = await auth.api.getSession({ headers, query: { disableRefresh: true } });
    return s?.session.id ?? null;
  } catch {
    return null; // context, not a gate — the snapshot still lists every session
  }
}

export interface QuarantineInput {
  userId: string;
  /** Our re-encoded copy — what the provider matched. */
  stored: Buffer;
  /** The file exactly as uploaded. */
  original: Buffer;
  provider: string;
  providerRef: string | null;
  ctx: UploadContext;
}

export interface QuarantineRecord {
  quarantineId: string;
  reportId: string;
  matchedAt: number;
  originalSha256: string;
  originalMd5: string;
  snapshot: UploaderSnapshot;
}

/** Seal the evidence and file the report, atomically. */
export async function quarantineUpload(input: QuarantineInput): Promise<QuarantineRecord> {
  const { userId, ctx } = input;
  const [snapshot, sessionId] = await Promise.all([snapshotUploader(userId), resolveSessionId(ctx.headers)]);
  const quarantineId = randomUUID();
  const matchedAt = nowMs();
  const originalSha256 = createHash("sha256").update(input.original).digest("hex");
  const originalMd5 = createHash("md5").update(input.original).digest("hex");
  // Seal BEFORE opening the transaction: a missing/bad key throws here and
  // nothing is written (the screen refuses the upload and reports it).
  const keyId = evidenceKeyId();
  const sealedStored = sealEvidence(input.stored);
  const sealedOriginal = sealEvidence(input.original);

  const reportId = await db.transaction(async (tx) => {
    await tx.insert(uploadQuarantine).values({
      id: quarantineId,
      userId,
      sha256: createHash("sha256").update(input.stored).digest("hex"),
      bytes: sealedStored,
      originalBytes: sealedOriginal,
      originalSha256,
      originalMd5,
      originalFilename: ctx.filename,
      originalMime: ctx.mime,
      keyId,
      clientIp: ctx.ip,
      userAgent: ctx.userAgent,
      uploadRoute: ctx.route,
      sourceUrl: ctx.sourceUrl,
      sessionId,
      uploaderSnapshot: snapshot,
      provider: input.provider,
      providerRef: input.providerRef,
      reportId: null,
      createdAt: matchedAt,
    });
    const id = await fileQuarantineReport(tx, userId, quarantineId);
    await tx.update(uploadQuarantine).set({ reportId: id }).where(eq(uploadQuarantine.id, quarantineId));
    return id;
  });

  return { quarantineId, reportId, matchedAt, originalSha256, originalMd5, snapshot };
}
