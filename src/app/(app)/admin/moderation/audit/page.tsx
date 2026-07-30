import Link from "next/link";
import { requireAdmin } from "@/lib/auth/current-user";
import { AdminTabs } from "../../admin-tabs";
import {
  AUDIT_LIMIT,
  AUDIT_WINDOWS,
  auditAdmins,
  listAuditLog,
  type AuditWindow,
} from "@/lib/community/moderation-queue";
import { MODERATION_ACTIONS, type ModerationActionKind } from "@/lib/community/types";
import { AuditEntryRow, Chip, ColHead } from "../ui";
import { ModerationNav } from "../moderation-nav";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

/**
 * The audit log (hi-fi "Moderation Queue" §5): every moderation action as one
 * immutable entry — who · what · when · which reports it resolved · reason,
 * plus the cascade it triggered. It mirrors the blast radius the admin
 * confirmed, so the log reads back exactly what happened.
 *
 * Read-only and append-only: `moderation_action` rows are written by the 7a
 * engine and never updated or deleted (not even by an account deletion — the
 * `admin_user_id` deliberately carries no FK). This page adds no way to change
 * one; it is the same entries the detail view quotes, unscoped.
 */

const ACTION_LABELS: Record<ModerationActionKind, string> = {
  dismiss: "Dismissed",
  remove: "Removed",
  ban: "Banned",
};

const WINDOW_LABELS: Record<AuditWindow, string> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  all: "All time",
};

interface SearchParams {
  action?: string;
  admin?: string;
  window?: string;
}

function href(current: SearchParams, key: keyof SearchParams, value: string | null): string {
  const next = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...current, [key]: value })) {
    if (v) next.set(k, v);
  }
  const qs = next.toString();
  return qs ? `/admin/moderation/audit?${qs}` : "/admin/moderation/audit";
}

function FilterRow({
  label,
  current,
  paramKey,
  options,
  selected,
}: {
  label: string;
  current: SearchParams;
  paramKey: keyof SearchParams;
  options: { value: string | null; label: string }[];
  selected: string | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <ColHead className="mr-0.5">{label}</ColHead>
      {options.map((o) => {
        const active = (o.value ?? undefined) === selected;
        return (
          <Link
            key={o.label}
            href={href(current, paramKey, o.value)}
            aria-current={active ? "true" : undefined}
            className="rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Chip tone={active ? "active" : "neutral"} className={active ? "" : "hover:bg-secondary"}>
              {o.label}
            </Chip>
          </Link>
        );
      })}
    </div>
  );
}

export default async function ModerationAuditPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireAdmin();
  const sp = await searchParams;
  const action = (MODERATION_ACTIONS as readonly string[]).includes(sp.action ?? "")
    ? (sp.action as ModerationActionKind)
    : undefined;
  const window = (AUDIT_WINDOWS as readonly string[]).includes(sp.window ?? "")
    ? (sp.window as AuditWindow)
    : "7d";
  const admins = await auditAdmins();
  const adminUserId = admins.some((a) => a.userId === sp.admin) ? sp.admin : undefined;
  const current: SearchParams = { action, admin: adminUserId, window };
  const entries = await listAuditLog({ action, adminUserId, window });

  return (
    <main className="container mx-auto max-w-list py-10">
      <AdminTabs />
      <ModerationNav current="audit" />

      <div className="overflow-hidden rounded-xl border">
        <div className="flex flex-col gap-3 border-b px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-base font-bold tracking-tight">Audit log</h1>
            <div className="ml-auto">
              <FilterRow
                label="Window"
                current={current}
                paramKey="window"
                selected={window}
                options={AUDIT_WINDOWS.map((w) => ({ value: w, label: WINDOW_LABELS[w] }))}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <FilterRow
              label="Action"
              current={current}
              paramKey="action"
              selected={action}
              options={[
                { value: null, label: "All actions" },
                ...MODERATION_ACTIONS.map((a) => ({ value: a, label: ACTION_LABELS[a] })),
              ]}
            />
            {admins.length > 1 ? (
              <>
                <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
                <FilterRow
                  label="Admin"
                  current={current}
                  paramKey="admin"
                  selected={adminUserId}
                  options={[
                    { value: null, label: "All admins" },
                    ...admins.map((a) => ({ value: a.userId, label: a.label })),
                  ]}
                />
              </>
            ) : null}
          </div>
        </div>

        {entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <p className="text-base font-semibold">No actions in this window</p>
            <p className="mt-2 max-w-xs text-xs leading-relaxed text-muted-foreground">
              Every dismiss, removal and ban writes one immutable entry here. Widen the window or
              clear the filters to see older decisions.
            </p>
          </div>
        ) : (
          <div className="px-5">
            {entries.map((e) => (
              <div key={e.id} className={cn("border-b last:border-0")}>
                <AuditEntryRow entry={e} />
              </div>
            ))}
          </div>
        )}
      </div>

      <p className="mt-3 font-mono text-[10.5px] text-muted-foreground">
        {entries.length} entr{entries.length === 1 ? "y" : "ies"}
        {entries.length === AUDIT_LIMIT ? ` · first ${AUDIT_LIMIT} shown` : ""} · append-only, one
        entry per action, timestamps UTC
      </p>
    </main>
  );
}
