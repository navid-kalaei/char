import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { requireAdmin } from "@/lib/auth/current-user";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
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
  // `?user=` names an account by its ADMIN ref (§10 A2), so the option values
  // are refs — Better Auth doesn't project `short_id`, hence the map. A row
  // without one can't be filtered on, so it is dropped rather than offered.
  const refById = new Map(
    (await db.select({ id: user.id, ref: user.shortId }).from(user)).map((r) => [r.id, r.ref]),
  );
  const users: AdminUserOption[] = result.users.flatMap((u) => {
    const ref = refById.get(u.id);
    return ref
      ? [{
          id: ref,
          email: u.email,
          name: u.name ?? null,
          banned: Boolean((u as { banned?: boolean | null }).banned),
        }]
      : [];
  });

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
