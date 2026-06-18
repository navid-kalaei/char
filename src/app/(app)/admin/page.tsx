import Link from "next/link";
import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { pgPool } from "@/lib/auth/db";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { AdminUsersTable, type AdminUser } from "./admin-users-table";
import { AdminTabs } from "./admin-tabs";

export const dynamic = "force-dynamic";

/** Latest session per user — last-seen time, origin IP, device, live session count. */
async function fetchSessionInfo(): Promise<
  Map<string, { lastSeenAt: Date; ipAddress: string | null; userAgent: string | null; activeSessions: number }>
> {
  // DISTINCT ON keeps the newest session row per user; the window count (which
  // Postgres computes before DISTINCT collapses rows) tallies unexpired ones.
  const { rows } = await pgPool.query<{
    userId: string;
    ipAddress: string | null;
    userAgent: string | null;
    updatedAt: Date;
    activeSessions: string;
  }>(
    `SELECT DISTINCT ON ("userId")
       "userId", "ipAddress", "userAgent", "updatedAt",
       count(*) FILTER (WHERE "expiresAt" > now())
         OVER (PARTITION BY "userId") AS "activeSessions"
     FROM "session"
     ORDER BY "userId", "updatedAt" DESC`
  );
  return new Map(
    rows.map((r) => [
      r.userId,
      {
        lastSeenAt: r.updatedAt,
        ipAddress: r.ipAddress,
        userAgent: r.userAgent,
        activeSessions: Number(r.activeSessions),
      },
    ])
  );
}

export default async function AdminPage() {
  const adminId = await requireAdmin();
  const [result, sessionInfo] = await Promise.all([
    auth.api.listUsers({
      query: { limit: 500, sortBy: "createdAt", sortDirection: "desc" },
      headers: headers(),
    }),
    fetchSessionInfo(),
  ]);
  const users: AdminUser[] = result.users.map((u) => {
    const s = sessionInfo.get(u.id);
    return {
      id: u.id,
      name: u.name ?? null,
      email: u.email,
      emailVerified: u.emailVerified ?? false,
      role: (u as { role?: string }).role ?? null,
      banned: (u as { banned?: boolean | null }).banned ?? null,
      banReason: (u as { banReason?: string | null }).banReason ?? null,
      banExpires: (u as { banExpires?: string | Date | null }).banExpires ?? null,
      birthdate: (u as { birthdate?: string | null }).birthdate ?? null,
      gender: (u as { gender?: string | null }).gender ?? null,
      createdAt: u.createdAt,
      lastSeenAt: s?.lastSeenAt ?? null,
      ipAddress: s?.ipAddress ?? null,
      userAgent: s?.userAgent ?? null,
      activeSessions: s?.activeSessions ?? 0,
    };
  });

  return (
    <main className="container mx-auto max-w-5xl py-10">
      <div className="mb-6">
        <Link href="/">
          <Button variant="ghost" size="sm">← All characters</Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Users</h1>
        <p className="text-sm text-muted-foreground">
          {users.length} account{users.length === 1 ? "" : "s"}. Banning a user logs them
          out immediately, blocks future logins, and disables their SillyTavern account;
          their data is retained.
        </p>
      </header>
      <AdminTabs />
      <AdminUsersTable users={users} currentAdminId={adminId} />
    </main>
  );
}
