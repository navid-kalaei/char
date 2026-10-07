import { Page } from "@/components/page";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth/current-user";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { Button, buttonVariants } from "@/components/ui/button";
import { buildUserChatExport, type ExportedUser } from "@/lib/chat/chat-export";
import { chatModelTimelines } from "@/lib/analytics/admin-analytics";
import { AdminChatViewer } from "./admin-chat-viewer";
import { adminUserUrl } from "@/lib/app-urls";
import { adminChatsExportApi } from "@/lib/api-urls";

export const dynamic = "force-dynamic";

/**
 * Read-only admin viewer for one user's chats. Same isolation guarantees as the
 * export route: the /admin layout + this page's requireAdmin() gate it to
 * admins, the target userId comes from the path only behind that gate, and the
 * read goes through the same buildUserChatExport path (per-user directory only).
 * Nothing here is mutable — an admin can read, never edit, another user's chats.
 */
export default async function AdminUserChatsPage(
  props: {
    /** `chatId` is the chat's SHORT ref (§10 A2), present only on the
     *  `/chats/[chatId]` child route, which
     *  renders this same page (§14) — the selected conversation is a path
     *  segment now, not `?chat=` (§11.1). */
    params: Promise<{ userId: string; chatId?: string }>;
  }
) {
  const params = await props.params;
  const adminId = await requireAdmin();

  // `[userId]` is `user.short_id` (§10 A2). Resolve it against the identity
  // store (404 on unknown so the path can't be used to probe the filesystem);
  // the export path below keys on the uuid, the links back key on the ref.
  const rows = await db
    .select({ id: user.id, ref: user.shortId, email: user.email, name: user.name })
    .from(user)
    .where(eq(user.shortId, params.userId))
    .limit(1);
  const row = rows[0];
  if (!row) notFound();
  const target: ExportedUser = { id: row.id, email: row.email, name: row.name };
  const targetRef = row.ref;

  const admin: ExportedUser = { id: adminId, email: null, name: null };
  const [doc, modelTimelines] = await Promise.all([
    buildUserChatExport(target, admin, new Date().toISOString()),
    chatModelTimelines(target.id),
  ]);

  const label = target.name || target.email || target.id;

  return (
    <Page>
      <div className="mb-6 flex items-center justify-between gap-3">
        <Link href={adminUserUrl(targetRef)} className={buttonVariants({ variant: "ghost", size: "sm" })}>← {label}</Link>
        {/* Same-origin GET to the attachment endpoint — the cookie rides along. */}
        <a href={adminChatsExportApi(targetRef)} download>
          <Button variant="outline" size="sm">Export JSON</Button>
        </a>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          Chats — <span className="text-muted-foreground">{label}</span>
        </h1>
        <p className="text-sm text-muted-foreground">
          {doc.chatCount} chat{doc.chatCount === 1 ? "" : "s"}, read-only. Includes archived and
          deleted chats (flagged). This is another user’s private data — handle accordingly.
        </p>
      </header>

      {doc.chatCount === 0 ? (
        <p className="rounded-xl border bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground">
          This user has no chats.
        </p>
      ) : (
        <AdminChatViewer
          chats={doc.chats}
          userRef={targetRef}
          modelTimelines={modelTimelines}
          {...(params.chatId ? { openChatId: decodeURIComponent(params.chatId) } : {})}
        />
      )}
    </Page>
  );
}
