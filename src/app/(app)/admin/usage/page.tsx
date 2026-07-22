import Link from "next/link";
import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { requireAdmin } from "@/lib/auth/current-user";
import { usageFacets } from "@/lib/billing/usage-log";
import { Button } from "@/components/ui/button";
import { UsageTable } from "@/components/usage/usage-table";
import { AdminTabs } from "../admin-tabs";
import type { AdminUserOption } from "../billing/page";

export const dynamic = "force-dynamic";

// Cross-user usage & audit log. The table fetches /api/admin/usage (admin
// guarded server-side); the /admin subtree is already guarded by requireAdmin
// in admin/layout.tsx — re-checked here for defence in depth.
export default async function AdminUsagePage() {
  await requireAdmin();
  const [result, facets] = await Promise.all([
    auth.api.listUsers({
      query: { limit: 500, sortBy: "createdAt", sortDirection: "desc" },
      headers: await headers(),
    }),
    usageFacets(),
  ]);
  const users: AdminUserOption[] = result.users.map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name ?? null,
    banned: Boolean((u as { banned?: boolean | null }).banned),
  }));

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
        <h1 className="text-3xl font-semibold tracking-tight">Usage</h1>
        <p className="text-sm text-muted-foreground">
          LLM usage across all accounts. Token counts and costs are estimates.
        </p>
      </header>
      <AdminTabs />
      <UsageTable
        mode="admin"
        endpoint="/api/admin/usage"
        providers={facets.providers}
        models={facets.models}
        users={users}
      />
    </main>
  );
}
