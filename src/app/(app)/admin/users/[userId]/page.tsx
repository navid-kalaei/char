import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth/current-user";
import { db } from "@/db/index";
import { user, session } from "@/db/schema/auth";
import { buildUserChatExport, type ExportedUser } from "@/lib/chat-export";
import { chatModelTimelines } from "@/lib/admin-analytics";
import { ageFromBirthdate, genderLabel } from "@/lib/auth/demographics";
import { ONLINE_WINDOW_MS } from "@/lib/presence";
import { Button } from "@/components/ui/button";
import { AdminUserActions } from "./admin-user-actions";
import { AdminUserDetail, type DetailTab } from "./admin-user-detail";
import { AdminChatViewer } from "./chats/admin-chat-viewer";
import { UserActivitySection } from "./user-activity";

export const dynamic = "force-dynamic";

// `type` (not `interface`) so it satisfies db.execute's Record<string, unknown>
// row-type constraint via the implicit index signature.
type UserRow = {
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
  tokensSent: string;
  tokensReceived: string;
}

interface SessionRow {
  lastSeenAt: Date | null;
  ipAddress: string | null;
  userAgent: string | null;
  activeSessions: number;
}

function fmtDate(d: string | Date | null): string {
  if (!d) return "—";
  try {
    return new Date(d).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return String(d);
  }
}

/** Coarse "x ago" for last-active; falls back to a date past a day. */
function fmtRelative(d: Date | null): string {
  if (!d) return "Never";
  const ms = Date.now() - new Date(d).getTime();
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

async function fetchUser(id: string): Promise<UserRow | null> {
  const rows = await db
    .select({
      id: user.id,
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
    .where(eq(user.id, id))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  // Normalize to the page's view model: timestamp columns are string-mode in the
  // schema, the bigint stat columns number-mode — map back to the Date/string
  // shape the render expects so nothing downstream changes.
  return {
    ...r,
    createdAt: new Date(r.createdAt),
    lastActiveAt: r.lastActiveAt ? new Date(r.lastActiveAt) : null,
    banExpires: r.banExpires ? new Date(r.banExpires) : null,
    tokensSent: String(r.tokensSent),
    tokensReceived: String(r.tokensReceived),
  };
}

async function fetchSession(id: string): Promise<SessionRow> {
  // Latest session's device info + a count of still-active sessions, reduced in
  // JS (replaces a DISTINCT ON + windowed FILTER the query builder can't express).
  const nowMs = Date.now();
  const rows = await db
    .select({
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      updatedAt: session.updatedAt,
      expiresAt: session.expiresAt,
    })
    .from(session)
    .where(eq(session.userId, id));
  if (rows.length === 0) {
    return { lastSeenAt: null, ipAddress: null, userAgent: null, activeSessions: 0 };
  }
  let latest = rows[0];
  let activeSessions = 0;
  for (const r of rows) {
    if (new Date(r.expiresAt).getTime() > nowMs) activeSessions += 1;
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

  const [user, session] = await Promise.all([fetchUser(params.userId), fetchSession(params.userId)]);
  if (!user) notFound();

  const target: ExportedUser = { id: user.id, email: user.email, name: user.name };
  const [doc, modelTimelines] = await Promise.all([
    buildUserChatExport(target, { id: adminId, email: null, name: null }, new Date().toISOString()),
    chatModelTimelines(user.id),
  ]);

  const isSelf = user.id === adminId;
  const age = ageFromBirthdate(user.birthdate);
  const gender = genderLabel(user.gender);
  const online = user.lastActiveAt != null && Date.now() - new Date(user.lastActiveAt).getTime() < ONLINE_WINDOW_MS;

  const accountTab = (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <Field label="Role">{user.role === "admin" ? "Admin" : "User"}</Field>
        <Field label="Email verified">{user.emailVerified ? "Yes" : "No"}</Field>
        <Field label="Joined">{fmtDate(user.createdAt)}</Field>
        <Field label="Age">{age != null ? `${age}` : "Not provided"}</Field>
        <Field label="Gender">{gender ?? "Not provided"}</Field>
        <Field label="Chats">{doc.chatCount}</Field>
        <Field label="Tokens sent">{Number(user.tokensSent).toLocaleString()}</Field>
        <Field label="Tokens received">{Number(user.tokensReceived).toLocaleString()}</Field>
      </dl>

      <div className="rounded-xl border p-4">
        <h3 className="mb-3 text-sm font-medium">Sessions</h3>
        {session.lastSeenAt ? (
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Field label="Last active">
              {online ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
                  Online now
                </span>
              ) : (
                fmtRelative(user.lastActiveAt)
              )}
            </Field>
            <Field label="Last seen">{fmtDate(session.lastSeenAt)}</Field>
            <Field label="Device">{describeAgent(session.userAgent)}</Field>
            <Field label="IP">{session.ipAddress ?? "—"}</Field>
            <Field label="Active sessions">{session.activeSessions}</Field>
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">Never signed in.</p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Link href={`/admin/usage?user=${encodeURIComponent(user.id)}`}>
          <Button variant="outline" size="sm">View usage →</Button>
        </Link>
        <Link href={`/admin/users/${encodeURIComponent(user.id)}/chats`}>
          <Button variant="outline" size="sm">Open chats full-screen →</Button>
        </Link>
      </div>

      {user.banned && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
          <h3 className="text-sm font-medium text-destructive">Banned</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {user.banReason || "No reason recorded"} ·{" "}
            {user.banExpires ? `until ${fmtDate(user.banExpires)}` : "permanent"}
          </p>
        </div>
      )}
    </div>
  );

  const chatsTab =
    doc.chatCount === 0 ? (
      <p className="rounded-xl border bg-muted/20 px-4 py-10 text-center text-sm text-muted-foreground">
        This user has no chats.
      </p>
    ) : (
      <AdminChatViewer chats={doc.chats} userId={user.id} modelTimelines={modelTimelines} />
    );

  const tabs: DetailTab[] = [
    { key: "chats", label: `Chats (${doc.chatCount})`, content: chatsTab },
    {
      key: "activity",
      label: "Activity",
      content: <UserActivitySection userId={user.id} createdAt={user.createdAt} />,
    },
    { key: "account", label: "Account", content: accountTab },
  ];

  return (
    <main className="container mx-auto max-w-6xl py-10">
      <div className="mb-6">
        <Link href="/admin">
          <Button variant="ghost" size="sm">← Users</Button>
        </Link>
      </div>

      <header className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <span className="truncate">{user.name || user.email}</span>
            {user.role === "admin" && (
              <span className="rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                admin
              </span>
            )}
            {user.banned ? (
              <span className="rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                banned
              </span>
            ) : (
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                active
              </span>
            )}
            {online && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                online
              </span>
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
    </main>
  );
}
