"use client";

// Campaign detail (prompts detail-view pattern): state seeded from the server,
// every mutation re-fetches and replaces the view. Status buttons derive from
// canTransition — the status machine has ONE encoding, in promo-config.

import { PageTitle } from "@/components/page";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiGet, apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { formatRelativeTime } from "@/lib/relative-time";
import {
  canTransition,
  parseCampaignConfig,
  type PromoCampaignKind,
  type PromoCampaignStatus,
  type PromoConfig,
} from "@/lib/billing/promo/promo-config";
import type { AuditRow } from "@/lib/billing/promo/promo-admin";
import { assertNever } from "@/lib/utils";
import type { CampaignDetailResponse } from "@/app/api/admin/promo/campaigns/[id]/route";
import type { RedemptionsResponse } from "@/app/api/admin/promo/campaigns/[id]/redemptions/route";
import { adminPromoErrorMessage } from "../admin-error-messages";
import {
  BudgetBar,
  CAMPAIGN_KIND_LABEL,
  STATUS_VARIANT,
  Stat,
  usdFromMicro,
} from "../promo-ui";
import {
  RedemptionCodeFields,
  SignupGrantFields,
  TopupBonusFields,
  buildRedemptionConfig,
  buildTopupConfig,
  isoToLocalInput,
  microToUsdInput,
  redemptionFormState,
  topupFormState,
  usdToMicro,
  validateRedemptionConfig,
  validateSignupGrantConfig,
  validateTopupConfig,
  type RedemptionCodeFormState,
  type TopupBonusFormState,
} from "../campaign-config-fields";
import { CodesPanel } from "./codes-panel";
import { RedemptionsPanel } from "./redemptions-panel";
import { adminPromoCampaignApi } from "@/lib/api-urls";

interface EditorState {
  name: string;
  budgetUsd: string;
  startsAt: string;
  endsAt: string;
  redemption: RedemptionCodeFormState;
  topup: TopupBonusFormState;
}

/** The editor's config for this kind: client-side issues (the backend's own
 *  schema) + the body to PATCH. Exhaustive, so a new kind is a compile error. */
function editorConfig(
  kind: PromoCampaignKind,
  e: EditorState
): { issues: Record<string, string> | null; config: Record<string, unknown> } {
  switch (kind) {
    case "redemption_code":
      return { issues: validateRedemptionConfig(e.redemption), config: buildRedemptionConfig(e.redemption) };
    case "signup_grant":
      // Same two fields as a code campaign, under the welcome credit's caps.
      return { issues: validateSignupGrantConfig(e.redemption), config: buildRedemptionConfig(e.redemption) };
    case "topup_bonus":
      return { issues: validateTopupConfig(e.topup), config: buildTopupConfig(e.topup) };
    case "studio_first_free":
      return { issues: null, config: {} }; // never reached: not `editable`
    default:
      return assertNever(kind);
  }
}

export function CampaignDetail({
  initial,
  activeBonusSiblings,
  firstRedemptions,
}: {
  initial: CampaignDetailResponse;
  /** Names of OTHER active topup_bonus campaigns (server snapshot, advisory). */
  activeBonusSiblings: string[];
  firstRedemptions: RedemptionsResponse;
}) {
  const [view, setView] = React.useState<CampaignDetailResponse>(initial);
  const campaign = view.campaign;
  const detailUrl = adminPromoCampaignApi(campaign.id);

  const refresh = React.useCallback(async () => {
    setView(await apiGet<CampaignDetailResponse>(detailUrl));
  }, [detailUrl]);

  // Stored config through the SAME exhaustive per-kind parse the backend uses
  // (`parseCampaignConfig`). A stored config that no longer parses renders a
  // fail-loud panel, never a broken form. A hand-rolled two-way ternary here
  // parsed every non-code kind as a top-up bonus, so the studio free-image
  // campaign's `{}` raised a false "bug or tamper" alarm (VT-073).
  const parsedConfig = React.useMemo((): PromoConfig | null => {
    try {
      return parseCampaignConfig(campaign.kind, campaign.config);
    } catch {
      return null;
    }
  }, [campaign.kind, campaign.config]);
  // The studio grant is system-triggered and its config is empty: there is
  // nothing to edit, so it gets no editor (docs/architecture/studio.md).
  const editable = parsedConfig !== null && parsedConfig.kind !== "studio_first_free";

  // ── status transitions ────────────────────────────────────────────────────
  const [confirmTarget, setConfirmTarget] = React.useState<"active" | "ended" | null>(null);
  const transition = useAsyncAction(async (status: PromoCampaignStatus) => {
    try {
      await apiSend("PATCH", detailUrl, { status });
    } catch (err) {
      throw new Error(adminPromoErrorMessage(err));
    }
    setConfirmTarget(null);
    await refresh();
  });

  const activateWarnings: string[] = [
    ...(campaign.kind === "topup_bonus" && activeBonusSiblings.length > 0
      ? [
          `Also live: ${activeBonusSiblings.join(", ")}. Bonus campaigns STACK — a qualifying top-up earns every active bonus (two live 20% campaigns pay 40%).`,
        ]
      : []),
    ...(campaign.budgetMicro === null
      ? ["No budget cap — this campaign can grant without limit."]
      : []),
    ...(campaign.kind === "redemption_code" && view.codes.length === 0
      ? ["No codes exist yet — nothing can be redeemed until you generate some."]
      : []),
  ];

  // ── config / schedule editor ──────────────────────────────────────────────
  const [editor, setEditor] = React.useState<EditorState | null>(null);
  const [issues, setIssues] = React.useState<Record<string, string>>({});
  const openEditor = () => {
    if (!parsedConfig) return;
    setIssues({});
    setEditor({
      name: campaign.name,
      budgetUsd: microToUsdInput(campaign.budgetMicro),
      startsAt: isoToLocalInput(campaign.startsAt),
      endsAt: isoToLocalInput(campaign.endsAt),
      redemption:
        parsedConfig.kind === "redemption_code" || parsedConfig.kind === "signup_grant"
          ? redemptionFormState(parsedConfig.config)
          : redemptionFormState(),
      topup: parsedConfig.kind === "topup_bonus" ? topupFormState(parsedConfig.config) : topupFormState(),
    });
  };

  const save = useAsyncAction(async () => {
    if (!editor) return;
    const fieldIssues: Record<string, string> = {};
    if (editor.name.trim() === "") fieldIssues.name = "Name the campaign.";
    const { issues: configIssues, config } = editorConfig(campaign.kind, editor);
    Object.assign(fieldIssues, configIssues ?? {});
    setIssues(fieldIssues);
    if (Object.keys(fieldIssues).length > 0) return;

    const budgetMicro = usdToMicro(editor.budgetUsd);
    try {
      await apiSend("PATCH", detailUrl, {
        name: editor.name.trim(),
        config,
        // Emptied field on a campaign that HAD a value → explicit null (clear);
        // empty either way → omit (no change).
        ...(budgetMicro !== undefined
          ? { budgetMicro }
          : campaign.budgetMicro !== null
            ? { budgetMicro: null }
            : {}),
        ...(editor.startsAt !== ""
          ? { startsAt: new Date(editor.startsAt).toISOString() }
          : campaign.startsAt !== null
            ? { startsAt: null }
            : {}),
        ...(editor.endsAt !== ""
          ? { endsAt: new Date(editor.endsAt).toISOString() }
          : campaign.endsAt !== null
            ? { endsAt: null }
            : {}),
      });
    } catch (err) {
      throw new Error(adminPromoErrorMessage(err));
    }
    setEditor(null);
    await refresh();
  });

  return (
    <div className="mt-4 space-y-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <PageTitle>{campaign.name}</PageTitle>
          <StatusBadge variant={STATUS_VARIANT[campaign.status]}>{campaign.status}</StatusBadge>
        </div>
        <p className="text-sm text-muted-foreground">
          {CAMPAIGN_KIND_LABEL[campaign.kind]} · created{" "}
          <span suppressHydrationWarning>
            {formatRelativeTime(new Date(campaign.createdAt).getTime())}
          </span>{" "}
          · updated{" "}
          <span suppressHydrationWarning>
            {formatRelativeTime(new Date(campaign.updatedAt).getTime())}
          </span>
        </p>
      </header>

      {campaign.status === "draft" &&
      campaign.kind === "redemption_code" &&
      view.codes.length === 0 ? (
        <div className="rounded-lg border border-primary/40 bg-primary/5 px-4 py-3 text-sm">
          Draft — generate codes below, then activate.
        </div>
      ) : null}

      {/* Status transitions, derived from the ONE status machine. */}
      <div className="flex flex-wrap items-center gap-3">
        {canTransition(campaign.status, "active") ? (
          <Button type="button" onClick={() => setConfirmTarget("active")} disabled={transition.busy}>
            Activate
          </Button>
        ) : null}
        {canTransition(campaign.status, "paused") ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => void transition.run("paused")}
            disabled={transition.busy}
          >
            {transition.busy ? "Pausing…" : "Pause"}
          </Button>
        ) : null}
        {canTransition(campaign.status, "ended") ? (
          <Button
            type="button"
            variant="outline"
            className="border-destructive/40 text-destructive hover:bg-destructive/10"
            onClick={() => setConfirmTarget("ended")}
            disabled={transition.busy}
          >
            End campaign
          </Button>
        ) : null}
        {campaign.status === "ended" ? (
          <span className="text-sm text-muted-foreground">
            Ended — permanent; this campaign can never be reactivated.
          </span>
        ) : null}
      </div>
      {transition.error ? (
        <p className="text-sm text-destructive" role="alert">
          ✗ {transition.error}
        </p>
      ) : null}

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Redemptions" value={String(view.stats.redemptions)} />
        <Stat label="Unique users" value={String(view.stats.uniqueUsers)} />
        <Stat label="Granted" value={usdFromMicro(view.stats.grantedMicro)} />
        <Stat
          label="Reversed"
          value={usdFromMicro(view.stats.reversedMicro)}
          hint="expiries + clawbacks"
        />
        <Stat
          label="Outstanding"
          value={usdFromMicro(view.stats.outstandingMicro)}
          hint="unspent, unexpired"
        />
      </div>
      <div className="max-w-sm">
        <BudgetBar grantedMicro={campaign.grantedMicro} budgetMicro={campaign.budgetMicro} />
      </div>

      {/* Config & schedule */}
      <section className="space-y-3 rounded-xl border bg-card p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Configuration</h2>
          {!editor && editable ? (
            <Button type="button" variant="outline" size="sm" onClick={openEditor}>
              Edit
            </Button>
          ) : null}
        </div>
        {!parsedConfig ? (
          <p className="text-sm text-destructive" role="alert">
            This campaign’s stored configuration no longer parses — a bug or
            tamper signal. Redemptions fail closed; fix the stored config in the
            database before editing here.
          </p>
        ) : editor ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save.run();
            }}
            className="space-y-4"
          >
            <div className="flex flex-wrap gap-4">
              <div className="space-y-1">
                <Label htmlFor="edit-name">Name</Label>
                <Input
                  id="edit-name"
                  value={editor.name}
                  onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                  maxLength={200}
                  className="w-64"
                />
                {issues.name ? <p className="text-xs text-destructive">✗ {issues.name}</p> : null}
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-budget">Budget cap (USD, empty = none)</Label>
                <Input
                  id="edit-budget"
                  type="number"
                  min="0"
                  step="0.01"
                  value={editor.budgetUsd}
                  onChange={(e) => setEditor({ ...editor, budgetUsd: e.target.value })}
                  placeholder="uncapped"
                  className="w-40"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-starts">Starts (local time)</Label>
                <Input
                  id="edit-starts"
                  type="datetime-local"
                  value={editor.startsAt}
                  onChange={(e) => setEditor({ ...editor, startsAt: e.target.value })}
                  className="w-56"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-ends">Ends (local time)</Label>
                <Input
                  id="edit-ends"
                  type="datetime-local"
                  value={editor.endsAt}
                  onChange={(e) => setEditor({ ...editor, endsAt: e.target.value })}
                  className="w-56"
                />
              </div>
            </div>
            {campaign.kind === "redemption_code" ? (
              <RedemptionCodeFields
                state={editor.redemption}
                onChange={(redemption) => setEditor({ ...editor, redemption })}
                issues={issues}
              />
            ) : campaign.kind === "signup_grant" ? (
              <SignupGrantFields
                state={editor.redemption}
                onChange={(redemption) => setEditor({ ...editor, redemption })}
                issues={issues}
              />
            ) : (
              <TopupBonusFields
                state={editor.topup}
                onChange={(topup) => setEditor({ ...editor, topup })}
                issues={issues}
              />
            )}
            {issues._root ? <p className="text-sm text-destructive">✗ {issues._root}</p> : null}
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={save.busy}>
                {save.busy ? "Saving…" : "Save changes"}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setEditor(null)} disabled={save.busy}>
                Cancel
              </Button>
            </div>
            {save.error ? <p className="text-sm text-destructive">✗ {save.error}</p> : null}
          </form>
        ) : (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-3">
            {Object.entries(campaign.config).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-2">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="tabular-nums">
                  {k.endsWith("Micro") && typeof v === "number" ? usdFromMicro(v) : String(v)}
                </dd>
              </div>
            ))}
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">window</dt>
              <dd>
                {campaign.startsAt || campaign.endsAt
                  ? `${campaign.startsAt ? new Date(campaign.startsAt).toLocaleString() : "now"} → ${campaign.endsAt ? new Date(campaign.endsAt).toLocaleString() : "open"}`
                  : "always"}
              </dd>
            </div>
          </dl>
        )}
      </section>

      {campaign.kind === "redemption_code" ? (
        <CodesPanel
          campaignId={campaign.id}
          amountMicro={
            parsedConfig?.kind === "redemption_code" ? parsedConfig.config.amountMicro : null
          }
          codes={view.codes}
          onChanged={() => void refresh()}
        />
      ) : null}

      <RedemptionsPanel campaignId={campaign.id} kind={campaign.kind} first={firstRedemptions} />

      <AuditTrail audit={view.audit} />

      <ConfirmDialog
        open={confirmTarget === "active"}
        title="Activate this campaign?"
        description={
          <div className="space-y-2">
            <p>It goes live immediately.</p>
            {activateWarnings.map((w, i) => (
              <p key={i} className="text-warning">
                ⚠ {w}
              </p>
            ))}
          </div>
        }
        confirmLabel="Activate"
        busy={transition.busy}
        onConfirm={() => void transition.run("active")}
        onCancel={() => setConfirmTarget(null)}
      />
      <ConfirmDialog
        open={confirmTarget === "ended"}
        title="End this campaign permanently?"
        description="Ending is TERMINAL — an ended campaign can never be reactivated, and its codes stop redeeming forever. Pause instead if you might resume."
        confirmLabel="End forever"
        destructive
        busy={transition.busy}
        onConfirm={() => void transition.run("ended")}
        onCancel={() => setConfirmTarget(null)}
      />
    </div>
  );
}

function AuditTrail({ audit }: { audit: AuditRow[] }) {
  if (audit.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Audit trail</h2>
      <ul className="space-y-1 text-xs text-muted-foreground">
        {audit.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">{a.action.replace("_", " ")}</span>
            <span>· {a.actor}</span>
            <span suppressHydrationWarning>
              · {formatRelativeTime(new Date(a.createdAt).getTime())}
            </span>
            {a.detail ? (
              <span className="truncate text-muted-foreground/70">
                {JSON.stringify(a.detail)}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
