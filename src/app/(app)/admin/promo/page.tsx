import { requireAdmin } from "@/lib/auth/current-user";
import { listCampaigns } from "@/lib/billing/promo/promo-admin";
import { PromoCampaigns } from "./promo-campaigns";

export const dynamic = "force-dynamic";

// The /admin subtree is guarded by requireAdmin in admin/layout.tsx; re-checked
// here for defence in depth.
export default async function AdminPromoPage() {
  await requireAdmin();
  const campaigns = await listCampaigns();
  return (
    <main className="container mx-auto max-w-list py-10">
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Promo</h1>
        <p className="text-sm text-muted-foreground">
          Redemption-code and top-up-bonus campaigns. Every grant lands in the
          wallet ledger with source &ldquo;promo&rdquo;; every admin action is
          audited.
        </p>
      </header>
      <PromoCampaigns initial={campaigns} />
    </main>
  );
}
