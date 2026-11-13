"use client";

// Settings → Privacy: the Private pass status card. Loading and failed-load are
// their own states (a failed load never reads as "no pass", and no price is
// shown before the view exists). ONE primary button that follows the state.

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TopUpSheet } from "@/components/studio/top-up-sheet";
import { Section } from "@/app/(app)/settings/billing/billing-ui";
import { apiSend } from "@/lib/api-client";
import { PRIVACY_PASSPHRASE_PATH } from "@/lib/app-urls";
import { SETTINGS_API } from "@/lib/api-urls";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { assertNever } from "@/lib/utils";
import { PASS_PERIOD_DAYS } from "@/lib/privacy/pass-config";
import type { PassView } from "@/lib/privacy/pass-schema";
import { formatDate, formatPrice, RemindersSettingsSchema, setAutoRenew, usePass } from "./pass-client";
import { PassPurchaseDialog } from "./pass-purchase-dialog";

function Reminders() {
  const { data, error, mutate } = useApiQuery(SETTINGS_API, RemindersSettingsSchema, { revalidateOnFocus: false });
  const [saveError, setSaveError] = useState<string | null>(null);
  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="alert" className="text-destructive">Couldn’t load your reminder setting.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
          Retry
        </Button>
      </div>
    );
  }
  if (!data) return null;
  const on = data.settings.privacyPassReminders;
  async function toggle(next: boolean) {
    setSaveError(null);
    try {
      await apiSend("PUT", SETTINGS_API, { privacyPassReminders: next });
      await mutate();
    } catch {
      setSaveError("Couldn’t save. Try again.");
    }
  }
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={on} onChange={(e) => void toggle(e.target.checked)} className="size-4" />
        Email me before renewal and if it fails
      </label>
      <p className="text-xs text-muted-foreground">Receipts and security emails are always sent.</p>
      {saveError ? <p role="alert" className="text-xs text-destructive">{saveError}</p> : null}
    </div>
  );
}

function statusLine(v: PassView): string {
  switch (v.state) {
    case "none":
      return "You don’t have Private yet.";
    case "active":
      return v.autoRenew
        ? `Private is active until ${formatDate(v.periodEnd ?? 0)}.`
        : `Ends on ${formatDate(v.periodEnd ?? 0)}.`;
    case "grace":
      return `Your renewal didn’t go through. Private keeps working until ${formatDate(v.graceEnd ?? v.periodEnd ?? 0)}.`;
    case "lapsed":
      return "Private has ended. Your private chats are still readable, but you can’t continue them.";
    default:
      return assertNever(v.state);
  }
}

export function PassCard({ needsPassphrase = false }: { needsPassphrase?: boolean }) {
  const { data: view, error, mutate } = usePass();
  const [buying, setBuying] = useState(false);
  const [topUp, setTopUp] = useState(false);
  const [cancelAsk, setCancelAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function change(autoRenew: boolean) {
    setBusy(true);
    setActionError(null);
    try {
      await mutate(await setAutoRenew(autoRenew), { revalidate: false });
      setCancelAsk(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Couldn’t update the renewal.");
    }
    setBusy(false);
  }

  let body: React.ReactNode;
  if (!view && !error) {
    body = <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  } else if (!view) {
    body = (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          Couldn’t load your Private pass. That doesn’t mean you don’t have one.
        </p>
        <Button type="button" variant="outline" onClick={() => void mutate()}>
          Retry
        </Button>
      </div>
    );
  } else if (!view.available && view.state === "none") {
    body = <p className="text-sm text-muted-foreground">Private chats aren’t available yet.</p>;
  } else {
    const price = formatPrice(view.priceMicro);
    const end = view.periodEnd;
    const renewing = view.state === "active" && view.autoRenew;
    let primary: React.ReactNode;
    if (view.state === "none") {
      primary = <Button type="button" onClick={() => setBuying(true)}>Get Private</Button>;
    } else if (view.state === "grace" || view.state === "lapsed") {
      primary = <Button type="button" onClick={() => setBuying(true)}>Renew</Button>;
    } else if (view.autoRenew) {
      primary = (
        <Button type="button" variant="outline" onClick={() => setCancelAsk(true)}>
          Cancel renewal
        </Button>
      );
    } else {
      primary = (
        <Button type="button" onClick={() => void change(true)} disabled={busy}>
          Turn renewal back on
        </Button>
      );
    }
    body = (
      <div className="space-y-3">
        <p className="text-sm">{statusLine(view)}</p>
        <p className="text-sm text-muted-foreground">{price} for {PASS_PERIOD_DAYS} days, from your paid balance.</p>
        {renewing && end !== null ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span>Next renewal {formatDate(end)}.</span>
            {view.coversRenewal ? (
              <span className="text-success">Your balance covers the next renewal.</span>
            ) : (
              <>
                <span className="text-warning">Add funds before {formatDate(end)} to keep Private.</span>
                <Button type="button" variant="outline" size="sm" onClick={() => setTopUp(true)}>
                  Add funds
                </Button>
              </>
            )}
          </div>
        ) : null}
        {view.state === "grace" && !view.coversRenewal ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setTopUp(true)}>
            Add funds
          </Button>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">{primary}</div>
        {actionError && !cancelAsk ? <p role="alert" className="text-sm text-destructive">{actionError}</p> : null}
        {needsPassphrase && (view.state === "active" || view.state === "grace") ? (
          <p className="text-sm">
            Next step:{" "}
            <Link href={PRIVACY_PASSPHRASE_PATH} className="text-primary underline-offset-2 hover:underline">
              Set your passphrase
            </Link>
          </p>
        ) : null}
        <Reminders />
        <PassPurchaseDialog
          open={buying}
          view={view}
          onClose={() => setBuying(false)}
          onPurchased={(next) => void mutate(next, { revalidate: false })}
          onRefresh={() => void mutate()}
        />
        <ConfirmDialog
          open={cancelAsk}
          title="Cancel renewal?"
          description={
            <>
              Private stays active until {end !== null ? formatDate(end) : "the end of the period"}. There is no
              partial refund.
              {actionError ? <span role="alert" className="mt-2 block text-destructive">{actionError}</span> : null}
            </>
          }
          confirmLabel="Cancel renewal"
          cancelLabel="Keep Private"
          busy={busy}
          onConfirm={() => void change(false)}
          onCancel={() => {
            setCancelAsk(false);
            setActionError(null);
          }}
        />
        <TopUpSheet
          open={topUp}
          tierPriceMicro={null}
          hasQueuedTurn={false}
          onClose={() => setTopUp(false)}
          // A top-up in grace renews by itself; just re-read.
          onPaid={() => {
            setTopUp(false);
            void mutate();
          }}
        />
      </div>
    );
  }

  return (
    <Section
      title="Private"
      description="Private chats are encrypted in your browser. The pass lets you start and continue them."
    >
      {body}
    </Section>
  );
}
