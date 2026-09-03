import Link from "next/link";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatRelativeTime } from "@/lib/relative-time";
import { getPromptsListView } from "@/lib/prompts/admin-prompts";

export const dynamic = "force-dynamic";

// /admin/prompts — the "which version is winning" scan (prompt-store.md §5). One
// row per managed task: active version + acceptance rate + last-edited, linking to
// the detail page (edit / version history / diff / stats / raw runs). Behind
// requireAdmin (admin + 2FA) here and in admin/layout.tsx; the mutation routes
// re-check via withAdmin.
export default async function AdminPromptsPage() {
  await requireAdmin();
  const rows = await getPromptsListView();

  return (
    <main className="container mx-auto max-w-list py-10">
      <header className="mb-8 space-y-1">
        <div className="flex items-center justify-between">
          <h1 className="text-3xl font-semibold tracking-tight">Prompts</h1>
          <Link href="/admin/prompts/flows">
            <Button variant="outline" size="sm">
              Flow playground →
            </Button>
          </Link>
        </div>
        <p className="text-sm text-muted-foreground">
          Managed LLM task prompts — edit, version, and roll back live, no deploy.
          Each task’s active version drives the feature within seconds of a change.
        </p>
      </header>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No task prompts seeded yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2 font-medium">Task</th>
                <th className="px-4 py-2 font-medium">Active version</th>
                <th className="px-4 py-2 font-medium">Acceptance</th>
                <th className="px-4 py-2 font-medium">Invalid output</th>
                <th className="px-4 py-2 font-medium">Last edited</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.task} className="border-b last:border-0 hover:bg-muted/30">
                  <td className="px-4 py-3">
                    <Link href={`/admin/prompts/${r.task}`} className="font-medium hover:underline">
                      {r.task}
                    </Link>
                    <p className="mt-0.5 max-w-md text-xs text-muted-foreground">{r.description}</p>
                  </td>
                  <td className="px-4 py-3">
                    {r.activeVersion != null ? (
                      <StatusBadge variant="active" size="xs">
                        v{r.activeVersion}
                      </StatusBadge>
                    ) : (
                      <StatusBadge variant="error" size="xs">
                        none active
                      </StatusBadge>
                    )}
                    {r.activeModel && (
                      <span className="ml-2 text-xs text-muted-foreground">{r.activeModel}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 tabular-nums">
                    {r.acceptanceRate != null ? (
                      `${Math.round(r.acceptanceRate * 100)}%`
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 tabular-nums">
                    {r.invalidOutputRate != null ? (
                      <span className={r.invalidOutputRate > 0.05 ? "text-destructive" : undefined}>
                        {Math.round(r.invalidOutputRate * 100)}%
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {r.lastEditedAt ? formatRelativeTime(new Date(r.lastEditedAt).getTime()) : "—"}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Link href={`/admin/prompts/${r.task}`}>
                      <Button variant="ghost" size="sm">
                        Manage →
                      </Button>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-4 text-xs text-muted-foreground">
        Acceptance is the active version’s accepted-outcome rate; “—” means no scored
        runs yet. Full per-version stats and the raw run log live on each task’s page.
      </p>
    </main>
  );
}
