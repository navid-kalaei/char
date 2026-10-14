"use client";

// Create-campaign form. Kind-specific fields come from campaign-config-fields
// (shared with the detail page's editor); validation is the backend's own zod
// schemas. Campaigns are always created as DRAFT — the detail page is wizard
// steps 2–3 (generate codes → activate).

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import {
  ADMIN_CAMPAIGN_KINDS,
  type AdminCampaignKind,
} from "@/lib/billing/promo/promo-config";
import { adminPromoErrorMessage } from "./admin-error-messages";
import { CAMPAIGN_KIND_LABEL } from "./promo-ui";
import { ADMIN_PROMO_CAMPAIGNS_API } from "@/lib/api-urls";
import { AdminPromoCampaignCreatedSchema } from "@/lib/validators";
import {
  RedemptionCodeFields,
  TopupBonusFields,
  buildRedemptionConfig,
  buildTopupConfig,
  redemptionFormState,
  topupFormState,
  usdToMicro,
  validateRedemptionConfig,
  validateTopupConfig,
  type RedemptionCodeFormState,
  type TopupBonusFormState,
} from "./campaign-config-fields";

function AdvisoryBanner({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning">
      {children}
    </div>
  );
}

export function CreateCampaignForm({
  activeBonusNames,
  onCreated,
}: {
  /** Names of currently ACTIVE topup_bonus campaigns — the stacking warning. */
  activeBonusNames: string[];
  onCreated: (id: string) => void;
}) {
  const [name, setName] = React.useState("");
  const [kind, setKind] = React.useState<AdminCampaignKind>("redemption_code");
  const [budgetUsd, setBudgetUsd] = React.useState("");
  const [startsAt, setStartsAt] = React.useState("");
  const [endsAt, setEndsAt] = React.useState("");
  const [redemption, setRedemption] = React.useState<RedemptionCodeFormState>(() =>
    redemptionFormState()
  );
  const [topup, setTopup] = React.useState<TopupBonusFormState>(() => topupFormState());
  const [issues, setIssues] = React.useState<Record<string, string>>({});

  const budgetless = budgetUsd.trim() === "";
  const stacking = kind === "topup_bonus" && activeBonusNames.length > 0;

  const create = useAsyncAction(async () => {
    const fieldIssues: Record<string, string> = {};
    if (name.trim() === "") fieldIssues.name = "Name the campaign.";
    const budgetMicro = usdToMicro(budgetUsd);
    if (budgetMicro !== undefined && (!Number.isInteger(budgetMicro) || budgetMicro <= 0)) {
      fieldIssues.budget = "Budget must be a positive dollar amount.";
    }
    const configIssues =
      kind === "redemption_code"
        ? validateRedemptionConfig(redemption)
        : validateTopupConfig(topup);
    Object.assign(fieldIssues, configIssues ?? {});
    setIssues(fieldIssues);
    if (Object.keys(fieldIssues).length > 0) return;

    const config =
      kind === "redemption_code" ? buildRedemptionConfig(redemption) : buildTopupConfig(topup);
    try {
      const data = await apiSend(
        "POST",
        ADMIN_PROMO_CAMPAIGNS_API,
        {
          name: name.trim(),
          kind,
          config,
          ...(budgetMicro !== undefined ? { budgetMicro } : {}),
          ...(startsAt !== "" ? { startsAt: new Date(startsAt).toISOString() } : {}),
          ...(endsAt !== "" ? { endsAt: new Date(endsAt).toISOString() } : {}),
        },
        AdminPromoCampaignCreatedSchema,
      );
      onCreated(data.id);
    } catch (err) {
      throw new Error(adminPromoErrorMessage(err));
    }
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void create.run();
      }}
      className="space-y-4 rounded-xl border bg-card p-6"
    >
      <h2 className="text-lg font-semibold">New campaign</h2>
      <div className="flex flex-wrap gap-4">
        <div className="space-y-1">
          <Label htmlFor="camp-name">Name</Label>
          <Input
            id="camp-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Launch week codes…"
            maxLength={200}
            className="w-64"
          />
          {issues.name ? <p className="text-xs text-destructive">✗ {issues.name}</p> : null}
        </div>
        <div className="space-y-1">
          <Label htmlFor="camp-kind">Kind</Label>
          <Select
            id="camp-kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as AdminCampaignKind)}
            className="w-44"
          >
            {ADMIN_CAMPAIGN_KINDS.map((k) => (
              <option key={k} value={k}>
                {CAMPAIGN_KIND_LABEL[k]}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="camp-budget">Budget cap (USD, optional)</Label>
          <Input
            id="camp-budget"
            type="number"
            min="0"
            step="0.01"
            value={budgetUsd}
            onChange={(e) => setBudgetUsd(e.target.value)}
            placeholder="uncapped"
            className="w-40"
          />
          {issues.budget ? <p className="text-xs text-destructive">✗ {issues.budget}</p> : null}
          {budgetless ? (
            <p className="max-w-56 text-xs text-warning">
              No budget cap — this campaign can grant without limit.
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-4">
        <div className="space-y-1">
          <Label htmlFor="camp-starts">Starts (optional, your local time)</Label>
          <Input
            id="camp-starts"
            type="datetime-local"
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
            className="w-56"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="camp-ends">Ends (optional, your local time)</Label>
          <Input
            id="camp-ends"
            type="datetime-local"
            value={endsAt}
            onChange={(e) => setEndsAt(e.target.value)}
            className="w-56"
          />
        </div>
      </div>

      {kind === "redemption_code" ? (
        <RedemptionCodeFields state={redemption} onChange={setRedemption} issues={issues} />
      ) : (
        <TopupBonusFields state={topup} onChange={setTopup} issues={issues} />
      )}
      {issues._root ? <p className="text-sm text-destructive">✗ {issues._root}</p> : null}

      {stacking ? (
        <AdvisoryBanner>
          Already live: <strong>{activeBonusNames.join(", ")}</strong>. Bonus
          campaigns STACK — a qualifying top-up earns every active bonus (two
          live 20% campaigns pay 40%).
        </AdvisoryBanner>
      ) : null}

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={create.busy}>
          {create.busy ? "Creating…" : "Create draft"}
        </Button>
        {budgetless ? (
          <span className="text-xs text-warning">Creating without a budget cap.</span>
        ) : null}
      </div>
      {create.error ? <p className="text-sm text-destructive">✗ {create.error}</p> : null}
      <p className="text-xs text-muted-foreground">
        Campaigns start as drafts — generate codes and activate from the
        campaign page.
      </p>
    </form>
  );
}
