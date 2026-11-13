// L1 — the legal hold (docs/roadmap/engineering/legal-resilience-plan.md §4.1).
//
// A hold placed on an account (or one image hash) survives every destructive
// path in the repo until an admin releases it or `until` passes. This is the
// ONLY module that knows the `legal_hold` table. The doors import it:
//   1. the deleted-account erasure sweep      → heldUserIdsSubquery()
//      (+ the llm_task_run raw-body prune)
//   2. Better Auth deleteUser                  → beforeDelete hook, activeHoldForUser()
//   5. deleteUserImage                         → assertNotHeld() + activeHoldForHash()
//   6. deleteLineage                           → assertNotHeld()
//   7. deletePersona                           → assertNotHeld()
//   8. truncateMessages / clearChat / deleteChatsForCharacter / hardDeleteChat
//      ("Make private" deletes the readable original) → assertNotHeld()
//   9. deleteBlobIfUnreferenced (every byte-loss path converges) → activeHoldForHash()
// Deliberately NOT gated: tombstoning (banUser, moderationRemove — "remove
// first" destroys nothing) and the CDN purge (removing public access is what
// the duty requires). A ban DOES delete sessions, the only IP records there
// are, so both ban paths call preserveSessionsIfHeld() first.
//
// Durations are single-sourced here (HOLD_DAYS_*); legal-hold.test.ts fails if
// either value is re-typed next to the word "hold" anywhere else in src/.

import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, generatedImage, legalHold, moderationAction, publishedImage } from "@/db/index";
import { session } from "@/db/schema/auth";
import { LEGAL_HOLD_ACTION_REASON, LEGAL_HOLD_REASONS, type LegalHoldReason } from "@/lib/community/types";
import { newPublicId } from "@/lib/short-id";
import { MS_PER_DAY, nowMs } from "@/lib/now";
import { reportError } from "@/lib/report-error";

/** Canada, Mandatory Reporting Act s.4 (C-16 raises it to 12 months once in force). */
export const HOLD_DAYS_CA = 21;
/** US, 18 U.S.C. § 2258A(h) as amended by the REPORT Act. */
export const HOLD_DAYS_US = 365;

/** `until` for a hold of `days` days from `from`. */
export function holdUntil(days: number, from = nowMs()): number {
  return from + days * MS_PER_DAY;
}

/** The `placed_by` of the hold the CSAM upload screen places on a match. */
export const SYSTEM_CSAM_SCREEN = "system:csam-screen";

export const HeldSessionSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  /** When this snapshot entry was taken, and why (placement / ban / revoke). */
  capturedAt: z.string(),
  capturedBy: z.string(),
});
export type HeldSession = z.infer<typeof HeldSessionSchema>;

export type LegalHoldRow = typeof legalHold.$inferSelect;

/** Thrown by a gated door. Routes map it to a generic 409 (`legalHoldResponse`). */
export class LegalHoldError extends Error {
  readonly door: string;
  constructor(door: string) {
    super("This action isn't available for this account right now.");
    this.name = "LegalHoldError";
    this.door = door;
  }
}

/** The ONE response a route returns for a held account. Deliberately generic:
 *  it never says "legal hold" (Canada's MRA forbids tipping the user off). */
export function legalHoldResponse(): Response {
  return Response.json(
    { error: "This action isn't available for this account right now.", code: "conflict" },
    { status: 409 },
  );
}

/** An account-wide hold is active: not released, not expired, no hash narrowing. */
function activeAccountHold(at: number): SQL | undefined {
  return and(isNull(legalHold.releasedAt), gt(legalHold.until, at), isNull(legalHold.imageHash));
}

export async function activeHoldForUser(userId: string, at = nowMs()): Promise<LegalHoldRow | null> {
  const [row] = await db
    .select()
    .from(legalHold)
    .where(and(eq(legalHold.userId, userId), activeAccountHold(at)))
    .orderBy(desc(legalHold.until))
    .limit(1);
  return row ?? null;
}

/**
 * A hold protecting these bytes: a hold narrowed to this hash, OR an account
 * hold on anyone who generated or published it (the bytes are shared by
 * content address, so ANY held owner keeps them).
 */
export async function activeHoldForHash(hash: string, at = nowMs()): Promise<LegalHoldRow | null> {
  const [row] = await db
    .select()
    .from(legalHold)
    .where(
      and(
        isNull(legalHold.releasedAt),
        gt(legalHold.until, at),
        or(
          eq(legalHold.imageHash, hash),
          and(
            isNull(legalHold.imageHash),
            or(
              sql`${legalHold.userId} IN (SELECT ${generatedImage.userId} FROM ${generatedImage} WHERE ${generatedImage.hash} = ${hash})`,
              sql`${legalHold.userId} IN (SELECT ${publishedImage.publisherUserId} FROM ${publishedImage} WHERE ${publishedImage.hash} = ${hash})`,
            ),
          ),
        ),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** For a sweep's `… NOT IN (<this>)`: user ids under an active account hold. */
export function heldUserIdsSubquery(at = nowMs()): SQL {
  return sql`SELECT ${legalHold.userId} FROM ${legalHold} WHERE ${legalHold.releasedAt} IS NULL AND ${legalHold.imageHash} IS NULL AND ${legalHold.until} > ${at}`;
}

/** First line of every gated user-action door. Throws `LegalHoldError`; the
 *  refusal is breadcrumbed (warning — expected, but always worth seeing). */
export async function assertNotHeld(userId: string, door: string): Promise<void> {
  const hold = await activeHoldForUser(userId);
  if (!hold) return;
  const err = new LegalHoldError(door);
  reportError("legal-hold/gate", err, { door, userId, holdId: hold.id }, "warning");
  throw err;
}

async function currentSessions(userId: string, capturedBy: string): Promise<HeldSession[]> {
  const rows = await db
    .select({
      id: session.id,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
    })
    .from(session)
    .where(eq(session.userId, userId));
  const capturedAt = new Date(nowMs()).toISOString();
  return rows.map((s) => ({
    id: s.id,
    createdAt: new Date(s.createdAt).toISOString(),
    updatedAt: new Date(s.updatedAt).toISOString(),
    ipAddress: s.ipAddress ?? null,
    userAgent: s.userAgent ?? null,
    capturedAt,
    capturedBy,
  }));
}

/**
 * Call BEFORE deleting a user's sessions (ban, revoke). Under an active hold,
 * appends the sessions about to vanish to the hold's snapshot — one atomic
 * jsonb append, no read-modify-write. A no-op for everyone else.
 */
export async function preserveSessionsIfHeld(userId: string, capturedBy: string): Promise<void> {
  const hold = await activeHoldForUser(userId);
  if (!hold) return;
  const sessions = await currentSessions(userId, capturedBy);
  if (sessions.length === 0) return;
  await db
    .update(legalHold)
    .set({ sessionSnapshot: sql`${legalHold.sessionSnapshot} || ${JSON.stringify(sessions)}::jsonb` })
    .where(eq(legalHold.id, hold.id));
}

export interface PlaceHoldInput {
  userId: string;
  /** Admin user id, or `SYSTEM_CSAM_SCREEN`. */
  placedBy: string;
  reason: LegalHoldReason;
  until: number;
  reference?: string | null;
  imageHash?: string | null;
}

/** Place a hold and write its `moderation_action` audit row, atomically. */
export async function placeHold(input: PlaceHoldInput): Promise<LegalHoldRow> {
  const at = nowMs();
  const sessions = input.imageHash ? [] : await currentSessions(input.userId, `hold:${input.placedBy}`);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(legalHold)
      .values({
        id: newPublicId(),
        userId: input.userId,
        imageHash: input.imageHash ?? null,
        reason: input.reason,
        reference: input.reference?.trim() || null,
        placedBy: input.placedBy,
        placedAt: at,
        until: input.until,
        sessionSnapshot: sessions,
      })
      .returning();
    if (!row) throw new Error("legal_hold insert returned no row");
    await tx.insert(moderationAction).values({
      id: randomUUID(),
      adminUserId: input.placedBy,
      action: "hold",
      targetKind: "account",
      targetId: input.userId,
      reason: LEGAL_HOLD_ACTION_REASON[input.reason],
      cascade: {
        removed: [],
        scrubbed: [],
        flagged: [],
        purgedUrls: [],
        resolvedReports: [],
        hold: { id: row.id, until: row.until, imageHash: row.imageHash },
      },
      at,
    });
    return row;
  });
}

export type ReleaseHoldResult =
  | { ok: true; hold: LegalHoldRow }
  | { ok: false; code: "not_found" | "already_released" };

/** Release a hold (a write, never a delete) and audit it. */
export async function releaseHold(holdId: string, adminUserId: string): Promise<ReleaseHoldResult> {
  const at = nowMs();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(legalHold)
      .set({ releasedAt: at, releasedBy: adminUserId })
      .where(and(eq(legalHold.id, holdId), isNull(legalHold.releasedAt)))
      .returning();
    if (!row) {
      const [exists] = await tx.select({ id: legalHold.id }).from(legalHold).where(eq(legalHold.id, holdId)).limit(1);
      return { ok: false, code: exists ? "already_released" : "not_found" };
    }
    // The release names the reason the hold was placed for (a closed set).
    const parsedReason = z.enum(LEGAL_HOLD_REASONS).safeParse(row.reason);
    await tx.insert(moderationAction).values({
      id: randomUUID(),
      adminUserId,
      action: "release_hold",
      targetKind: "account",
      targetId: row.userId,
      reason: LEGAL_HOLD_ACTION_REASON[parsedReason.success ? parsedReason.data : "other"],
      cascade: {
        removed: [],
        scrubbed: [],
        flagged: [],
        purgedUrls: [],
        resolvedReports: [],
        hold: { id: row.id, until: row.until, imageHash: row.imageHash },
      },
      at,
    });
    return { ok: true, hold: row };
  });
}

/** Every hold ever placed on this account, newest first (the admin page). */
export async function listHoldsForUser(userId: string): Promise<LegalHoldRow[]> {
  return db.select().from(legalHold).where(eq(legalHold.userId, userId)).orderBy(desc(legalHold.placedAt));
}
