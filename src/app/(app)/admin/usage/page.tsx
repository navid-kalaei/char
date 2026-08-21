import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { requireAdmin } from "@/lib/auth/current-user";
import { usageFacets } from "@/lib/billing/usage-log";
import { UsageTable } from "@/components/usage/usage-table";
import { parseUsageUrlState } from "@/components/usage/usage-filters";
import type { AdminUserOption } from "../billing/page";
import { ADMIN_USAGE_API } from "@/lib/api-urls";

export const dynamic = "force-dynamic";

// Cross-user usage & audit log. The table fetches /api/admin/usage (admin
// guarded server-side); the /admin subtree is already guarded by requireAdmin
// in admin/layout.tsx — re-checked here for defence in depth.
export default async function AdminUsagePage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await requireAdmin();
  // §11.12: the filters live in the URL (`?user=` included), so "this account's
  // spend last week" is a link an admin can paste into an incident thread.
  const initial = parseUsageUrlState(await props.searchParams);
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
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Usage</h1>
        <p className="text-sm text-muted-foreground">
          LLM usage across all accounts. Token counts and costs are estimates.
        </p>
      </header>
      <UsageTable
        mode="admin"
        endpoint={ADMIN_USAGE_API}
        basePath="/admin/usage"
        initial={initial}
        providers={facets.providers}
        models={facets.models}
        users={users}
      />
    </main>
  );
}
