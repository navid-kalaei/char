import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import {
  campaignStats,
  listAudit,
  listCampaigns,
  listCodes,
  listRedemptions,
} from "@/lib/billing/promo/promo-admin";
import { REDEMPTIONS_PAGE_SIZE } from "../constants";
import { CampaignDetail } from "./campaign-detail";

export const dynamic = "force-dynamic";

// Guarded by admin/layout.tsx's requireAdmin; re-checked for defence in depth.
export default async function AdminPromoCampaignPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const campaigns = await listCampaigns();
  const campaign = campaigns.find((c) => c.id === id);
  if (!campaign) notFound();
  const [stats, codes, audit, firstRedemptions] = await Promise.all([
    campaignStats(id),
    listCodes(id),
    listAudit(id),
    listRedemptions(id, { limit: REDEMPTIONS_PAGE_SIZE, offset: 0 }),
  ]);
  // Live bonus siblings for the stacking warning (server snapshot — advisory).
  const activeBonusSiblings = campaigns
    .filter((c) => c.kind === "topup_bonus" && c.status === "active" && c.id !== id)
    .map((c) => c.name);

  return (
    <main className="container mx-auto max-w-list py-10">
      <Link
        href="/admin/promo"
        className="text-sm text-muted-foreground hover:text-foreground"
      >
        ← Promo
      </Link>
      <CampaignDetail
        initial={{ campaign, stats, codes, audit }}
        activeBonusSiblings={activeBonusSiblings}
        firstRedemptions={firstRedemptions}
      />
    </main>
  );
}
