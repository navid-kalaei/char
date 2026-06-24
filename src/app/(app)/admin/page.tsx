import Link from "next/link";
import { pgPool } from "@/lib/auth/db";
import { requireAdmin } from "@/lib/auth/current-user";
import { ONLINE_WINDOW_MS } from "@/lib/presence";
import { Button } from "@/components/ui/button";
import { AdminUsersTable, type AdminUser } from "./admin-users-table";
import { AdminTabs } from "./admin-tabs";

export const dynamic = "force-dynamic";

const PAGE_SIZES = [10, 25, 50, 100];
const DEFAULT_PAGE_SIZE = 25;

// Sort key -> fixed SQL ORDER BY expression. Whitelisted (never interpolate the
// raw param) so the sort dropdown can't inject SQL. Keys are the values the
// client sends in ?sort=.
const SORT_SQL: Record<string, string> = {
  joined: `"createdAt"`,
  name: `lower(coalesce("name", "email"))`,
  chats: `"chatCount"`,
  messages: `"messageCount"`,
  tokens: `("tokensSent" + "tokensReceived")`,
  active: `"lastActiveAt"`,
};
const DEFAULT_SORT = "joined";

interface UserRow {
  id: string;
  name: string | null;
  email: string;
  emailVerified: boolean | null;
  role: string | null;
  banned: boolean | null;
  banReason: string | null;
  banExpires: Date | null;
  birthdate: string | null;
  gender: string | null;
  createdAt: Date;
  lastActiveAt: Date | null;
  chatCount: number;
  messageCount: number;
  tokensSent: string; // int8 → string from pg
  tokensReceived: string;
  total: string;
}

/** Escape LIKE wildcards so a literal % or _ in the query isn't a wildcard. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * One page of users straight from Postgres — search (name/email/id), the
 * "has chats" and "online" filters, and sort all happen in SQL. chatCount /
 * messageCount are denormalized columns (kept fresh by lib/chats.ts), so paging
 * and sorting by them is a plain ORDER BY with no filesystem access. The total
 * match count rides along via a window function (one query for page + count).
 */
async function fetchUsersPage(opts: {
  q: string;
  hasChats: boolean;
  onlineSince: Date | null;
  sort: string;
  dir: "asc" | "desc";
  limit: number;
  offset: number;
}): Promise<{ rows: UserRow[]; total: number }> {
  const search = opts.q ? likePattern(opts.q) : null;
  const col = SORT_SQL[opts.sort] ?? SORT_SQL[DEFAULT_SORT];
  const dir = opts.dir === "asc" ? "ASC" : "DESC";
  // NULLS LAST keeps never-active / zero rows out of the way when sorting desc
  // or asc; "id" is the final stable tiebreak so equal rows never reshuffle.
  const orderBy = `${col} ${dir} NULLS LAST, "id" ASC`;

  const { rows } = await pgPool.query<UserRow>(
    `SELECT "id","name","email","emailVerified","role","banned","banReason",
            "banExpires","birthdate","gender","createdAt","lastActiveAt",
            "chatCount","messageCount","tokensSent","tokensReceived",
            count(*) OVER() AS "total"
     FROM "user"
     WHERE ($1::text IS NULL OR "email" ILIKE $1 OR "name" ILIKE $1 OR "id" ILIKE $1)
       AND ($2::boolean IS NOT TRUE OR "chatCount" > 0)
       AND ($3::timestamptz IS NULL OR "lastActiveAt" > $3)
     ORDER BY ${orderBy}
     LIMIT $4 OFFSET $5`,
    [search, opts.hasChats, opts.onlineSince, opts.limit, opts.offset]
  );
  return { rows, total: rows.length > 0 ? Number(rows[0].total) : 0 };
}

/** How many users are online right now (active within ONLINE_WINDOW_MS). */
async function countOnline(since: Date): Promise<number> {
  const { rows } = await pgPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM "user" WHERE "lastActiveAt" > $1`,
    [since]
  );
  return Number(rows[0]?.n ?? 0);
}

/** Latest session per user, scoped to the page's user ids. */
async function fetchSessionInfo(
  userIds: string[]
): Promise<Map<string, { lastSeenAt: Date; ipAddress: string | null; userAgent: string | null; activeSessions: number }>> {
  if (userIds.length === 0) return new Map();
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
     WHERE "userId" = ANY($1::text[])
     ORDER BY "userId", "updatedAt" DESC`,
    [userIds]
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

function firstParam(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

export default async function AdminPage(
  props: {
    searchParams: Promise<{
      page?: string | string[];
      q?: string | string[];
      chats?: string | string[];
      online?: string | string[];
      size?: string | string[];
      sort?: string | string[];
      dir?: string | string[];
    }>;
  }
) {
  const searchParams = await props.searchParams;
  const adminId = await requireAdmin();

  const q = firstParam(searchParams.q).trim();
  const hasChatsFilter = firstParam(searchParams.chats) === "1";
  const onlineFilter = firstParam(searchParams.online) === "1";
  const page = Math.max(1, parseInt(firstParam(searchParams.page), 10) || 1);
  const sizeParam = parseInt(firstParam(searchParams.size), 10);
  const pageSize = PAGE_SIZES.includes(sizeParam) ? sizeParam : DEFAULT_PAGE_SIZE;
  const sort = SORT_SQL[firstParam(searchParams.sort)] ? firstParam(searchParams.sort) : DEFAULT_SORT;
  const dir: "asc" | "desc" = firstParam(searchParams.dir) === "asc" ? "asc" : "desc";

  // Single "now" reference for this render so the count, the row badges, and the
  // online filter all agree on the same cutoff.
  const onlineSince = new Date(Date.now() - ONLINE_WINDOW_MS);

  const [{ rows, total }, onlineCount] = await Promise.all([
    fetchUsersPage({
      q,
      hasChats: hasChatsFilter,
      onlineSince: onlineFilter ? onlineSince : null,
      sort,
      dir,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
    countOnline(onlineSince),
  ]);

  const sessionInfo = await fetchSessionInfo(rows.map((u) => u.id));

  const users: AdminUser[] = rows.map((u) => {
    const s = sessionInfo.get(u.id);
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      emailVerified: u.emailVerified ?? false,
      role: u.role,
      banned: u.banned,
      banReason: u.banReason,
      banExpires: u.banExpires,
      birthdate: u.birthdate,
      gender: u.gender,
      createdAt: u.createdAt,
      lastSeenAt: s?.lastSeenAt ?? null,
      lastActiveAt: u.lastActiveAt,
      ipAddress: s?.ipAddress ?? null,
      userAgent: s?.userAgent ?? null,
      activeSessions: s?.activeSessions ?? 0,
      chatCount: u.chatCount,
      messageCount: u.messageCount,
      tokensSent: Number(u.tokensSent),
      tokensReceived: Number(u.tokensReceived),
      online: u.lastActiveAt != null && u.lastActiveAt > onlineSince,
    };
  });

  return (
    <main className="container mx-auto max-w-5xl py-10">
      <div className="mb-6">
        <Link href="/">
          <Button variant="ghost" size="sm">← Discover</Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="flex items-center gap-3 text-3xl font-semibold tracking-tight">
          Users
          {onlineCount > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-sm font-medium text-emerald-600 dark:text-emerald-400">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
              {onlineCount} online
            </span>
          )}
        </h1>
        <p className="text-sm text-muted-foreground">
          {total} account{total === 1 ? "" : "s"}. Click a user to see their profile, chats,
          and account actions.
        </p>
      </header>
      <AdminTabs />
      <AdminUsersTable
        users={users}
        currentAdminId={adminId}
        page={page}
        pageSize={pageSize}
        pageSizes={PAGE_SIZES}
        total={total}
        query={q}
        hasChats={hasChatsFilter}
        online={onlineFilter}
        sort={sort}
        dir={dir}
      />
    </main>
  );
}
