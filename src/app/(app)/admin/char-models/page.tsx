import Link from "next/link";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { AdminTabs } from "../admin-tabs";
import { getAdminCatalogView, getCatalogBackendLimits } from "@/lib/billing/char-catalog";
import { CharModelsView } from "./char-models-view";

export const dynamic = "force-dynamic";

// Admin view + editor of the Char managed-inference catalog. Source of truth is
// Postgres (item #17); this surface edits it live (fields, models, backends) with
// server-side validation, and the YAML is seed-only. API keys are never sent to
// the browser (getAdminCatalogView strips them). Guarded by requireAdmin in
// admin/layout.tsx; re-checked here for defence in depth.
export default async function AdminCharModelsPage() {
  await requireAdmin();
  // The view is pure/DB-only; the backend limits do a cached OpenRouter lookup and
  // feed only the advisory contextWindow warning (§11.18) — so fetch them alongside
  // and pass them down, keeping getAdminCatalogView network-free.
  const [view, backendLimits] = await Promise.all([getAdminCatalogView(), getCatalogBackendLimits()]);
  return (
    <main className="container mx-auto max-w-list py-10">
      <div className="mb-6">
        <Link href="/">
          <Button variant="ghost" size="sm">
            ← Discover
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Char models</h1>
        <p className="text-sm text-muted-foreground">
          The managed-inference catalog (stored in Postgres — edits apply to every
          replica). Branded models, all-in prices, and the ordered backends they
          route through, editable here with live server-side validation. API keys
          live server-side and never appear here.
        </p>
      </header>
      <AdminTabs />
      <CharModelsView initial={view} backendLimits={backendLimits} />
    </main>
  );
}
