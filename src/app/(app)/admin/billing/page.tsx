import Link from "next/link";
import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { AdminTabs } from "../admin-tabs";
import { AdminBilling } from "./admin-billing";
import { PlatformOverview } from "./platform-overview";
import { RiskReview } from "./risk-review";

export const dynamic = "force-dynamic";

/**
 * The user-picker option every admin panel takes. Built here once and fanned out
 * to PlatformOverview / RiskReview / AdminBilling / UsageTable — one declaration,
 * so a panel can't silently narrow it and drop a field it should be showing.
 */
export interface AdminUserOption {
  id: string;
  email: string;
  name: string | null;
  banned: boolean;
}

// Admin billing: look up any user's wallet balance + ledger and comp/correct
// credit. The /admin subtree is guarded by requireAdmin in admin/layout.tsx;
// re-checked here for defence in depth.
export default async function AdminBillingPage() {
  const adminId = await requireAdmin();
  const result = await auth.api.listUsers({
    query: { limit: 500, sortBy: "createdAt", sortDirection: "desc" },
    headers: await headers(),
  });
  const users: AdminUserOption[] = result.users.map((u) => ({
    id: u.id,
    email: u.email ?? u.id,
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
        <h1 className="text-3xl font-semibold tracking-tight">Billing</h1>
        <p className="text-sm text-muted-foreground">
          Inspect a user&apos;s prepaid wallet and grant or correct credit. Every
          adjustment is an immutable ledger entry.
        </p>
      </header>
      <AdminTabs />
      <div className="space-y-6">
        <PlatformOverview users={users} />
        <RiskReview users={users} currentAdminId={adminId} />
        <AdminBilling users={users} />
      </div>
    </main>
  );
}
