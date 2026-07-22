import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { AdminTabs } from "../../admin-tabs";
import { llmTaskSchema } from "@/lib/prompts/tasks";
import { getPromptDetailView, catalogModelChoices } from "@/lib/prompts/admin-prompts";
import { PromptDetailView } from "./prompt-detail-view";

export const dynamic = "force-dynamic";

// Per-task detail: active template + change note → version history + diff →
// per-version stats → recent runs LAST (prompt-store.md §5 hierarchy). The `task`
// path segment is validated against the closed registry (an unknown task is a 404,
// never a query). Model dropdowns are seeded from the managed catalog server-side.
export default async function AdminPromptDetailPage({
  params,
}: {
  params: Promise<{ task: string }>;
}) {
  await requireAdmin();
  const { task: raw } = await params;
  const parsed = llmTaskSchema.safeParse(raw);
  if (!parsed.success) notFound();
  const task = parsed.data;

  const [view, models] = await Promise.all([getPromptDetailView(task), catalogModelChoices()]);

  return (
    <main className="container mx-auto max-w-list py-10">
      <div className="mb-6">
        <Link href="/admin/prompts">
          <Button variant="ghost" size="sm">
            ← Prompts
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">{task}</h1>
        <p className="text-sm text-muted-foreground">{view.description}</p>
      </header>
      <AdminTabs />
      <PromptDetailView initial={view} models={models} />
    </main>
  );
}
