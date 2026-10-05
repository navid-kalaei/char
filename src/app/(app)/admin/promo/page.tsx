import { Page, PageTitle } from "@/components/page";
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
    <Page>
      <header className="mb-8 space-y-1">
        <PageTitle>Promo</PageTitle>
        <p className="text-sm text-muted-foreground">
          Redemption-code and top-up-bonus campaigns. Every grant lands in the
          wallet ledger with source “promo”; every admin action is
          audited.
        </p>
      </header>
      <PromoCampaigns initial={campaigns} />
    </Page>
  );
}
