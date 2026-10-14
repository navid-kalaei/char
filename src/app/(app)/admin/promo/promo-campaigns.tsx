"use client";

// Campaigns list: stat row, desktop table + mobile cards (risk-review's
// template), the create form, and the runbook's "pause all active" emergency
// affordance (there is deliberately no server-side kill switch — this is the
// one-click version of "PATCH every active campaign to paused").

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiGet, apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import type { CampaignRow } from "@/lib/billing/promo/promo-admin";
import type { CampaignsResponse } from "@/app/api/admin/promo/campaigns/route";
import { adminPromoErrorMessage } from "./admin-error-messages";
import { CreateCampaignForm } from "./create-campaign-form";
import { BudgetBar, CAMPAIGN_KIND_LABEL, STATUS_VARIANT, Stat, usdFromMicro } from "./promo-ui";
import { ADMIN_PROMO_CAMPAIGNS_API, adminPromoCampaignApi } from "@/lib/api-urls";
import { adminPromoCampaignUrl } from "@/lib/app-urls";

export function PromoCampaigns({ initial }: { initial: CampaignRow[] }) {
  const router = useRouter();
  const [campaigns, setCampaigns] = React.useState<CampaignRow[]>(initial);
  const [showCreate, setShowCreate] = React.useState(false);
  const [confirmPauseAll, setConfirmPauseAll] = React.useState(false);

  const refresh = React.useCallback(async () => {
    const data = await apiGet<CampaignsResponse>(ADMIN_PROMO_CAMPAIGNS_API);
    setCampaigns(data.campaigns);
  }, []);

  const active = campaigns.filter((c) => c.status === "active");
  const activeBonusNames = active
    .filter((c) => c.kind === "topup_bonus")
    .map((c) => c.name);

  const pauseAll = useAsyncAction(async () => {
    const failures: string[] = [];
    // Sequential on purpose: dozens at most, and per-campaign failures stay
    // attributable instead of racing one shared error line.
    for (const c of active) {
      try {
        await apiSend("PATCH", adminPromoCampaignApi(c.id), { status: "paused" });
      } catch (err) {
        failures.push(`${c.name}: ${adminPromoErrorMessage(err)}`);
      }
    }
    setConfirmPauseAll(false);
    await refresh();
    if (failures.length > 0) {
      throw new Error(`Couldn't pause ${failures.length}: ${failures.join("; ")}`);
    }
  });

  const totals = campaigns.reduce(
    (acc, c) => ({
      granted: acc.granted + c.grantedMicro,
      outstanding: acc.outstanding + c.outstandingMicro,
    }),
    { granted: 0, outstanding: 0 }
  );

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Live campaigns" value={String(active.length)} />
        <Stat label="Campaigns" value={String(campaigns.length)} />
        <Stat label="Granted (all time)" value={usdFromMicro(totals.granted)} />
        <Stat
          label="Outstanding"
          value={usdFromMicro(totals.outstanding)}
          hint="unspent, unexpired promo credit"
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => setShowCreate((v) => !v)}>
          {showCreate ? "Close" : "New campaign"}
        </Button>
        {active.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            className="border-destructive/40 text-destructive hover:bg-destructive/10"
            onClick={() => setConfirmPauseAll(true)}
            disabled={pauseAll.busy}
          >
            {pauseAll.busy ? "Pausing…" : `Pause all active (${active.length})`}
          </Button>
        ) : null}
      </div>
      {pauseAll.error ? (
        <p className="text-sm text-destructive" role="alert">
          ✗ {pauseAll.error}
        </p>
      ) : null}

      {showCreate ? (
        <CreateCampaignForm
          activeBonusNames={activeBonusNames}
          onCreated={(id) => router.push(adminPromoCampaignUrl(id))}
        />
      ) : null}

      {campaigns.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No campaigns yet — create one to start granting promo credit.
        </p>
      ) : (
        <>
          {/* Mobile cards */}
          <ul className="space-y-2 lg:hidden">
            {campaigns.map((c) => (
              <li key={c.id} className="rounded-lg border p-4">
                <div className="flex items-center justify-between gap-2">
                  <Link href={adminPromoCampaignUrl(c.id)} className="font-medium hover:underline">
                    {c.name}
                  </Link>
                  <StatusBadge variant={STATUS_VARIANT[c.status]} size="xs">
                    {c.status}
                  </StatusBadge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {CAMPAIGN_KIND_LABEL[c.kind]}
                  {c.kind === "redemption_code" ? ` · ${c.codes} codes` : ""} ·{" "}
                  {c.redemptions} redemptions · {c.uniqueUsers} users
                </p>
                <div className="mt-3">
                  <BudgetBar grantedMicro={c.grantedMicro} budgetMicro={c.budgetMicro} />
                </div>
              </li>
            ))}
          </ul>

          {/* Desktop table */}
          <div className="hidden overflow-x-auto rounded-lg border lg:block">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Campaign</th>
                  <th className="px-4 py-2 font-medium">Kind</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Granted / budget</th>
                  <th className="px-4 py-2 text-right font-medium">Redemptions</th>
                  <th className="px-4 py-2 text-right font-medium">Users</th>
                  <th className="px-4 py-2 text-right font-medium">Outstanding</th>
                  <th className="px-4 py-2 text-right font-medium">Codes</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {campaigns.map((c) => (
                  <tr key={c.id} className="hover:bg-muted/20">
                    <td className="px-4 py-2">
                      <Link href={adminPromoCampaignUrl(c.id)} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">
                      {CAMPAIGN_KIND_LABEL[c.kind]}
                    </td>
                    <td className="px-4 py-2">
                      <StatusBadge variant={STATUS_VARIANT[c.status]} size="xs">
                        {c.status}
                      </StatusBadge>
                    </td>
                    <td className="px-4 py-2">
                      <BudgetBar grantedMicro={c.grantedMicro} budgetMicro={c.budgetMicro} />
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{c.redemptions}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{c.uniqueUsers}</td>
                    <td className="px-4 py-2 text-right tabular-nums">
                      {usdFromMicro(c.outstandingMicro)}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">
                      {c.kind === "redemption_code" ? c.codes : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmPauseAll}
        title={`Pause all ${active.length} active campaign${active.length === 1 ? "" : "s"}?`}
        description="Nothing will grant — codes stop redeeming and top-up bonuses stop applying — until you reactivate them one by one. In-flight redemptions re-check status inside the transaction, so pausing is immediate."
        confirmLabel="Pause all"
        destructive
        busy={pauseAll.busy}
        onConfirm={() => void pauseAll.run()}
        onCancel={() => setConfirmPauseAll(false)}
      />
    </div>
  );
}
