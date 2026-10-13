import { Page } from "@/components/page";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { displayNowMs, nowMs } from "@/lib/now";
import { eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth/current-user";
import { db } from "@/db/index";
import { user, session } from "@/db/schema/auth";
import { listUserChatsForAdmin, loadAdminChatTranscript } from "@/lib/chat/admin-chat-list";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { ageFromBirthdate, genderLabel } from "@/lib/auth/demographics";
import { ONLINE_WINDOW_MS } from "@/lib/auth/presence";
import { buttonVariants } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { AdminUserActions } from "./admin-user-actions";
import { AdminLegalHold, type HoldPresets, type HoldView } from "./admin-legal-hold";
import { z } from "zod";
import {
  HOLD_DAYS_CA,
  HOLD_DAYS_US,
  HeldSessionSchema,
  holdUntil,
  listHoldsForUser,
} from "@/lib/community/legal-hold";
import { LEGAL_HOLD_REASONS } from "@/lib/community/types";
import { AdminUserDetail, type DetailTab } from "./admin-user-detail";
import { AdminChatViewer } from "./chats/admin-chat-viewer";
import { UserActivitySection } from "./user-activity";
import type { UserRow as AdminUserRow } from "../page";
import { ADMIN_USERS_PATH, adminUserChatsUrl } from "@/lib/app-urls";

export const dynamic = "force-dynamic";

// A strict subset of the admin list's row — one declaration of the `"user"`
// columns, so a column rename can't drift between the two pages.
type UserRow = Pick<
  AdminUserRow,
  | "id"
  | "name"
  | "email"
  | "emailVerified"
  | "role"
  | "banned"
  | "banReason"
  | "banExpires"
  | "birthdate"
  | "gender"
  | "createdAt"
  | "lastActiveAt"
  | "tokensSent"
  | "tokensReceived"
>;

interface SessionRow {
  lastSeenAt: Date | null;
  ipAddress: string | null;
  userAgent: string | null;
  activeSessions: number;
}

/**
 * UTC, pinned and labelled. This is a server component, so there is no second
 * render to mismatch against (that is B1's problem) — an omitted `timeZone`
 * silently resolves to the CONTAINER's, which prod never sets, and the reader
 * has no way to tell the number isn't theirs. Every caller of this either sits
 * under a "(UTC)" field label or spells the zone out inline.
 *
 * ponytail: pinned rather than converted. Rendering the ADMIN's own zone needs a
 * client boundary that formats after mount (the `useIsClient` pattern); worth it
 * if reading these ever gets annoying, but honesty is the actual bug here.
 */
/** "2026-10-08 14:03 UTC" — the hold block's timestamps (epoch ms in). */
function utcStamp(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
/** yyyy-mm-dd (UTC) — the value an <input type="date"> takes. */
function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
const HeldSessionsSchema = z.array(HeldSessionSchema);

function fmtDate(d: string | Date | null): string {
  if (!d) return "—";
  try {
    return new Date(d).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return String(d);
  }
}

/** Coarse "x ago" for last-active; falls back to a date past a day. */
function fmtRelative(d: Date | null): string {
  if (!d) return "Never";
  const ms = displayNowMs() - new Date(d).getTime();
  if (ms < 60_000) return "just now";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return fmtDate(d);
}

function describeAgent(ua?: string | null): string {
  if (!ua) return "Unknown device";
  if (/firefox/i.test(ua)) return "Firefox";
  if (/edg\//i.test(ua)) return "Edge";
  if (/chrome|chromium/i.test(ua)) return "Chrome";
  if (/safari/i.test(ua)) return "Safari";
  if (/curl|wget|node|python/i.test(ua)) return "API client";
  return ua.slice(0, 40);
}

/** `[userId]` is `user.short_id` (§10 A2). Returns the page's view model with
 *  `id` set to that ref, plus the uuid for the server-side reads below — the
 *  export builder, the session lookup and the analytics all key on the PK. */
async function fetchUser(ref: string): Promise<{ row: UserRow; uuid: string } | null> {
  const rows = await db
    .select({
      id: user.shortId,
      uuid: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      role: user.role,
      banned: user.banned,
      banReason: user.banReason,
      banExpires: user.banExpires,
      birthdate: user.birthdate,
      gender: user.gender,
      createdAt: user.createdAt,
      lastActiveAt: user.lastActiveAt,
      tokensSent: user.tokensSent,
      tokensReceived: user.tokensReceived,
    })
    .from(user)
    .where(eq(user.shortId, ref))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  // Normalize to the page's view model: timestamp columns are string-mode in the
  // schema, the bigint stat columns number-mode — map back to the Date/string
  // shape the render expects so nothing downstream changes.
  const { uuid, ...rest } = r;
  return {
    uuid,
    row: {
      ...rest,
      createdAt: new Date(r.createdAt),
      lastActiveAt: r.lastActiveAt ? new Date(r.lastActiveAt) : null,
      banExpires: r.banExpires ? new Date(r.banExpires) : null,
      tokensSent: String(r.tokensSent),
      tokensReceived: String(r.tokensReceived),
    },
  };
}

async function fetchSession(id: string): Promise<SessionRow> {
  // Latest session's device info + a count of still-active sessions, reduced in
  // JS (replaces a DISTINCT ON + windowed FILTER the query builder can't express).
  // The REAL clock, not the display one: `expiresAt` is a real-clock session
  // TTL, and this count drives the revoke-sessions control.
  const now = nowMs();
  const rows = await db
    .select({
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      updatedAt: session.updatedAt,
      expiresAt: session.expiresAt,
    })
    .from(session)
    .where(eq(session.userId, id));
  const first = rows[0];
  if (!first) {
    return { lastSeenAt: null, ipAddress: null, userAgent: null, activeSessions: 0 };
  }
  let latest = first;
  let activeSessions = 0;
  for (const r of rows) {
    if (new Date(r.expiresAt).getTime() > now) activeSessions += 1;
    if (new Date(r.updatedAt).getTime() > new Date(latest.updatedAt).getTime()) latest = r;
  }
  return {
    lastSeenAt: new Date(latest.updatedAt),
    ipAddress: latest.ipAddress,
    userAgent: latest.userAgent,
    activeSessions,
  };
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

export default async function AdminUserPage(props: { params: Promise<{ userId: string }> }) {
  const params = await props.params;
  const adminId = await requireAdmin();

  // One resolve at the top: everything below is either a SERVER read keyed on
  // the uuid, or a client-facing id, which is the ref (§10 A2).
  const found = await fetchUser(params.userId);
  if (!found) notFound();
  const { row: user, uuid } = found;
  const session = await fetchSession(uuid);

  // The Chats tab: page 0 + the most recent transcript; the rest loads on demand.
  const [chats, holdRows] = await Promise.all([
    listUserChatsForAdmin(uuid, { q: "", offset: 0, limit: LIST_PAGE_SIZE }),
    listHoldsForUser(uuid),
  ]);
  const mostRecent = chats.items[0]?.chatRef;
  const initialChat = mostRecent ? await loadAdminChatTranscript(adminId, uuid, mostRecent) : null;
  const holdNow = nowMs();
  const holds: HoldView[] = holdRows.map((h) => ({
    id: h.id,
    reason: LEGAL_HOLD_REASONS.find((r) => r === h.reason) ?? "other",
    reference: h.reference,
    placedBy: h.placedBy,
    placedAt: utcStamp(h.placedAt),
    until: utcStamp(h.until),
    releasedAt: h.releasedAt === null ? null : utcStamp(h.releasedAt),
    imageHash: h.imageHash,
    active: h.releasedAt === null && h.until > holdNow,
    sessionsPreserved: HeldSessionsSchema.safeParse(h.sessionSnapshot).data?.length ?? 0,
  }));
  const holdPresets: HoldPresets = {
    us: utcDate(holdUntil(HOLD_DAYS_US, holdNow)),
    ca: utcDate(holdUntil(HOLD_DAYS_CA, holdNow)),
    min: utcDate(holdUntil(1, holdNow)),
    usDays: HOLD_DAYS_US,
    caDays: HOLD_DAYS_CA,
  };

  const isSelf = uuid === adminId;
  const age = ageFromBirthdate(user.birthdate);
  const gender = genderLabel(user.gender);
  const online = user.lastActiveAt != null && displayNowMs() - new Date(user.lastActiveAt).getTime() < ONLINE_WINDOW_MS;

  const accountTab = (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <Field label="Role">{user.role === "admin" ? "Admin" : "User"}</Field>
        <Field label="Email verified">{user.emailVerified ? "Yes" : "No"}</Field>
        <Field label="Joined (UTC)">{fmtDate(user.createdAt)}</Field>
        <Field label="Age">{age != null ? `${age}` : "Not provided"}</Field>
        <Field label="Gender">{gender ?? "Not provided"}</Field>
        <Field label="Chats">{chats.total}</Field>
        <Field label="Tokens sent">{Number(user.tokensSent).toLocaleString()}</Field>
        <Field label="Tokens received">{Number(user.tokensReceived).toLocaleString()}</Field>
      </dl>

      <div className="rounded-xl border p-4">
        <h3 className="mb-3 text-sm font-medium">Sessions</h3>
        {session.lastSeenAt ? (
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {/* Presence and the session count move on every request: masked in
                visual captures (docs/testing/visual-regression.md §5). */}
            <Field label="Last active">
              <span data-visual="volatile">
                {online ? (
                  <span className="inline-flex items-center gap-1.5 text-online">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-online" />
                    Online now
                  </span>
                ) : (
                  fmtRelative(user.lastActiveAt)
                )}
              </span>
            </Field>
            <Field label="Last seen (UTC)">{fmtDate(session.lastSeenAt)}</Field>
            <Field label="Device">{describeAgent(session.userAgent)}</Field>
            <Field label="IP">{session.ipAddress ?? "—"}</Field>
            <Field label="Active sessions">
              <span data-visual="volatile">{session.activeSessions}</span>
            </Field>
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">Never signed in.</p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Link href={`/admin/usage?user=${encodeURIComponent(user.id)}`} className={buttonVariants({ variant: "outline", size: "sm" })}>View usage →</Link>
        <Link href={adminUserChatsUrl(user.id)} className={buttonVariants({ variant: "outline", size: "sm" })}>Open chats full-screen →</Link>
      </div>

      <AdminLegalHold userRef={user.id} holds={holds} presets={holdPresets} />

      {user.banned && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
          <h3 className="text-sm font-medium text-destructive">Banned</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {user.banReason || "No reason recorded"} ·{" "}
            {user.banExpires ? `until ${fmtDate(user.banExpires)} UTC` : "permanent"}
          </p>
        </div>
      )}
    </div>
  );

  const chatsTab =
    chats.total === 0 ? (
      <p className="rounded-xl border bg-muted/20 px-4 py-10 text-center text-sm text-muted-foreground">
        This user has no chats.
      </p>
    ) : (
      <AdminChatViewer userRef={user.id} first={chats} initial={initialChat} />
    );

  const tabs: DetailTab[] = [
    { key: "chats", label: `Chats (${chats.total})`, content: chatsTab },
    {
      key: "activity",
      label: "Activity",
      content: <UserActivitySection userId={uuid} userRef={user.id} createdAt={user.createdAt} />,
    },
    { key: "account", label: "Account", content: accountTab },
  ];

  return (
    <Page>
      <div className="mb-6">
        <Link href={ADMIN_USERS_PATH} className={buttonVariants({ variant: "ghost", size: "sm" })}>← Users</Link>
      </div>

      <header className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <span className="truncate">{user.name || user.email}</span>
            {user.role === "admin" && <StatusBadge variant="info">admin</StatusBadge>}
            {user.banned ? (
              <StatusBadge variant="error">banned</StatusBadge>
            ) : (
              <StatusBadge variant="active">active</StatusBadge>
            )}
            {online && (
              <StatusBadge variant="active" dot>
                online
              </StatusBadge>
            )}
          </h1>
          <p className="text-sm text-muted-foreground">
            {user.name ? `${user.email} · ` : ""}joined {fmtDate(user.createdAt)}
          </p>
        </div>
        <AdminUserActions
          user={{
            id: user.id,
            email: user.email,
            name: user.name,
            banned: !!user.banned,
            activeSessions: session.activeSessions,
          }}
          isSelf={isSelf}
        />
      </header>

      <AdminUserDetail tabs={tabs} />
    </Page>
  );
}
