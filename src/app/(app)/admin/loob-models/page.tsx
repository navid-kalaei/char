import Link from "next/link";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { AdminTabs } from "../admin-tabs";
import { getAdminCatalogView } from "@/lib/billing/loob-catalog";
import { LoobModelsView } from "./loob-models-view";

export const dynamic = "force-dynamic";

// Admin view of the Loob managed-inference catalog. The config is the source of
// truth (data/loob-models.yaml, edited on the server) — this surface is
// read-only plus a "reload" action. API keys are never sent to the browser
// (getAdminCatalogView strips them). Guarded by requireAdmin in admin/layout.tsx;
// re-checked here for defence in depth.
export default async function AdminLoobModelsPage() {
  await requireAdmin();
  const view = await getAdminCatalogView();
  return (
    <main className="container mx-auto max-w-5xl py-10">
      <div className="mb-6">
        <Link href="/">
          <Button variant="ghost" size="sm">
            ← All characters
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Loob models</h1>
        <p className="text-sm text-muted-foreground">
          The managed-inference catalog. Branded models, all-in prices, and the
          ordered backends they route through. Edit{" "}
          <code className="rounded bg-muted px-1 py-0.5 text-xs">data/loob-models.yaml</code>{" "}
          on the server, then reload. API keys live server-side and never appear here.
        </p>
      </header>
      <AdminTabs />
      <LoobModelsView initial={view} />
    </main>
  );
}
