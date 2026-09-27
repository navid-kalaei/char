import { count, gt, inArray, sql, type SQL } from "drizzle-orm";
import { displayNowMs, nowMs } from "@/lib/now";
import { db } from "@/db/index";
import { user, session } from "@/db/schema/auth";
import { requireAdmin } from "@/lib/auth/current-user";
import { userRefFor } from "@/lib/auth/user-refs";
import { ONLINE_WINDOW_MS } from "@/lib/auth/presence";
import { AdminUsersTable, type AdminUser, type AdminSortKey } from "./admin-users-table";
import { StatusBadge } from "@/components/ui/status-badge";

export const dynamic = "force-dynamic";

const PAGE_SIZES = [10, 25, 50, 100];
const DEFAULT_PAGE_SIZE = 25;

// Sort key -> fixed SQL ORDER BY expression. Whitelisted (never interpolate the
// raw param) so the sort dropdown can't inject SQL. Keys are the values the
// client sends in ?sort=.
const SORT_SQL: Record<AdminSortKey, SQL> = {
  joined: sql`"createdAt"`,
  name: sql`lower(coalesce("name", "email"))`,
  chats: sql`"chatCount"`,
  messages: sql`"messageCount"`,
  tokens: sql`("tokensSent" + "tokensReceived")`,
  active: sql`"lastActiveAt"`,
};
const DEFAULT_SORT: AdminSortKey = "joined";
const isSortKey = (s: string): s is AdminSortKey => s in SORT_SQL;

// The full `"user"` row this subtree reads. `type` (not `interface`) so it
// satisfies db.execute's Record<string, unknown> row-type constraint via the
// implicit index signature. Exported: the user-detail page Picks from it.
export type UserRow = {
  id: string;
  /** `user.short_id` — the ADMIN-surface ref (§10 A2): every admin page URL and
   *  API path names an account by this, never by the Better Auth uuid. Snake
   *  case because this row comes straight off raw SQL. */
  short_id: string;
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
  sort: AdminSortKey;
  dir: "asc" | "desc";
  limit: number;
  offset: number;
}): Promise<{ rows: UserRow[]; total: number }> {
  const search = opts.q ? likePattern(opts.q) : null;
  const col = SORT_SQL[opts.sort] ?? SORT_SQL[DEFAULT_SORT];
  const dir = opts.dir === "asc" ? sql`ASC` : sql`DESC`;
  // NULLS LAST keeps never-active / zero rows out of the way when sorting desc
  // or asc; "id" is the final stable tiebreak so equal rows never reshuffle.
  const orderBy = sql`${col} ${dir} NULLS LAST, "id" ASC`;

  // `user` is Better-Auth-owned (not in the Drizzle schema barrel) → raw SQL,
  // routed through the Drizzle client.
  const { rows } = await db.execute<UserRow>(
    sql`SELECT "id","short_id","name","email","emailVerified","role","banned","banReason",
               "banExpires","birthdate","gender","createdAt","lastActiveAt",
               "chatCount","messageCount","tokensSent","tokensReceived",
               count(*) OVER() AS "total"
        FROM "user"
        WHERE (${search}::text IS NULL OR "email" ILIKE ${search} OR "name" ILIKE ${search}
               OR "id" ILIKE ${search} OR "short_id" ILIKE ${search})
          AND (${opts.hasChats}::boolean IS NOT TRUE OR "chatCount" > 0)
          AND (${opts.onlineSince}::timestamptz IS NULL OR "lastActiveAt" > ${opts.onlineSince})
        ORDER BY ${orderBy}
        LIMIT ${opts.limit} OFFSET ${opts.offset}`
  );
  const firstRow = rows[0];
  return { rows, total: firstRow ? Number(firstRow.total) : 0 };
}

/** How many users are online right now (active within ONLINE_WINDOW_MS). */
async function countOnline(since: Date): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(user)
    .where(gt(user.lastActiveAt, since.toISOString()));
  return rows[0]?.n ?? 0;
}

/** Latest session per user, scoped to the page's user ids. */
async function fetchSessionInfo(
  userIds: string[]
): Promise<Map<string, { lastSeenAt: Date; ipAddress: string | null; userAgent: string | null; activeSessions: number }>> {
  if (userIds.length === 0) return new Map();
  // Fetch this page's sessions and reduce in JS: per user, the latest session's
  // device info + a count of their still-active sessions. (Replaces a DISTINCT ON
  // + windowed FILTER, neither of which the query builder expresses.)
  // The REAL clock, not the display one: `expiresAt` is a real-clock session
  // TTL, and this count drives the revoke-sessions control.
  const now = nowMs();
  const rows = await db
    .select({
      userId: session.userId,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      updatedAt: session.updatedAt,
      expiresAt: session.expiresAt,
    })
    .from(session)
    .where(inArray(session.userId, userIds));
  const acc = new Map<
    string,
    { lastSeenAt: Date; ipAddress: string | null; userAgent: string | null; activeSessions: number; latestMs: number }
  >();
  for (const r of rows) {
    const updatedMs = new Date(r.updatedAt).getTime();
    const active = new Date(r.expiresAt).getTime() > now;
    const cur = acc.get(r.userId);
    if (!cur) {
      acc.set(r.userId, {
        lastSeenAt: new Date(r.updatedAt),
        ipAddress: r.ipAddress,
        userAgent: r.userAgent,
        activeSessions: active ? 1 : 0,
        latestMs: updatedMs,
      });
    } else {
      if (active) cur.activeSessions += 1;
      if (updatedMs > cur.latestMs) {
        cur.latestMs = updatedMs;
        cur.lastSeenAt = new Date(r.updatedAt);
        cur.ipAddress = r.ipAddress;
        cur.userAgent = r.userAgent;
      }
    }
  }
  return new Map(
    [...acc].map(([id, v]) => [
      id,
      { lastSeenAt: v.lastSeenAt, ipAddress: v.ipAddress, userAgent: v.userAgent, activeSessions: v.activeSessions },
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
      has?: string | string[];
      online?: string | string[];
      size?: string | string[];
      sort?: string | string[];
      dir?: string | string[];
    }>;
  }
) {
  const searchParams = await props.searchParams;
  // The self-check below compares against ids the CLIENT holds, which are
  // `user.short_id` since §10 A2 — `requireAdmin` returns the uuid, so a raw
  // comparison would silently never match and quietly drop the "you" guard.
  const adminId = (await userRefFor(await requireAdmin())) ?? "";

  const q = firstParam(searchParams.q).trim();
  // §11.7: `has` is the boolean-predicate param; `?chats=1` said nothing about
  // what the 1 meant.
  const hasChatsFilter = firstParam(searchParams.has) === "chats";
  const onlineFilter = firstParam(searchParams.online) === "1";
  const page = Math.max(1, parseInt(firstParam(searchParams.page), 10) || 1);
  const sizeParam = parseInt(firstParam(searchParams.size), 10);
  const pageSize = PAGE_SIZES.includes(sizeParam) ? sizeParam : DEFAULT_PAGE_SIZE;
  const sortParam = firstParam(searchParams.sort);
  const sort: AdminSortKey = isSortKey(sortParam) ? sortParam : DEFAULT_SORT;
  const dir: "asc" | "desc" = firstParam(searchParams.dir) === "asc" ? "asc" : "desc";

  // Single "now" reference for this render so the count, the row badges, and the
  // online filter all agree on the same cutoff.
  const onlineSince = new Date(displayNowMs() - ONLINE_WINDOW_MS);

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
      // §10 A2: the wire id IS the ref. The uuid stays server-side — the ban
      // API resolves the ref back to it, since Better Auth owns identity.
      id: u.short_id,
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
    <main className="container mx-auto max-w-list py-10">
      <header className="mb-8 space-y-1">
        <h1 className="flex items-center gap-3 text-3xl font-semibold tracking-tight">
          Users
          {onlineCount > 0 && (
            <StatusBadge variant="active" size="md" dot>
              {onlineCount} online
            </StatusBadge>
          )}
        </h1>
        <p className="text-sm text-muted-foreground">
          {total} account{total === 1 ? "" : "s"}. Click a user to see their profile, chats,
          and account actions.
        </p>
      </header>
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
