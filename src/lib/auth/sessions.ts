// The caller's own active sessions, for /settings/account (VT-118).
//
// Better Auth's `GET /api/auth/list-sessions` sits behind its
// freshSessionMiddleware: it 403s "Session is not fresh" once the session's
// `createdAt` is older than `session.freshAge` (1 day), and `updateAge` only
// ever moves `expiresAt` — so from day 2 of every session the list never
// loaded. LISTING your own sessions is a read; REVOKING one stays on Better
// Auth's fresh-gated endpoint, so `freshAge` still guards the sensitive half.
//
// Scoped by `userId` at the data layer (hygiene rule 6), never by a caller-
// supplied id. The shape mirrors Better Auth's list so the revoke call (which
// takes the token) is unchanged.

import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "@/db/index";
import { session } from "@/db/schema/auth";
import { nowMs } from "@/lib/now";
import type { AccountSession } from "@/lib/validators";

/** `userId`'s unexpired sessions, newest first. */
export async function listActiveSessions(userId: string): Promise<AccountSession[]> {
  const rows = await db
    .select({
      id: session.id,
      token: session.token,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
    })
    .from(session)
    .where(and(eq(session.userId, userId), gt(session.expiresAt, new Date(nowMs()).toISOString())))
    .orderBy(desc(session.createdAt), desc(session.id));
  // Postgres' text form ("… 13:55:11.425+00") isn't ISO 8601, which not every
  // browser's Date parses; the wire carries ISO.
  const iso = (t: string) => new Date(t).toISOString();
  return rows.map((r) => ({ ...r, createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt) }));
}
