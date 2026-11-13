"use client";

// One user's paid-character unlocks, with the admin's "Refund & revoke": the
// price PAID goes back to their Char balance (wallet credit — a card refund
// stays a Stripe-dashboard action on the top-up) and the unlock stops counting.
// Sits beside the comp form on the admin billing page.

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiSend } from "@/lib/api-client";
import { adminUserUnlockRefundApi, adminUserUnlocksApi } from "@/lib/api-urls";
import { AdminUserUnlocksSchema, formatPriceUsd, type AdminUserUnlocks } from "@/lib/community/character-pricing";
import { characterUrl } from "@/lib/community/urls";
import { useApiQuery } from "@/lib/hooks/use-api-query";

type Unlock = AdminUserUnlocks["unlocks"][number];

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function AdminUnlocks({ userRef, onRefunded }: { userRef: string; onRefunded: () => void }) {
  const { data, error, mutate } = useApiQuery(adminUserUnlocksApi(userRef), AdminUserUnlocksSchema, {
    revalidateOnFocus: false,
  });
  const [target, setTarget] = React.useState<Unlock | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);

  async function refund(unlock: Unlock) {
    setBusy(true);
    setFailure(null);
    try {
      await apiSend("POST", adminUserUnlockRefundApi(userRef, unlock.id));
      setTarget(null);
      void mutate();
      onRefunded();
    } catch (err) {
      // The dialog stays open with the reason; its confirm is the retry.
      setFailure(err instanceof Error ? err.message : "The refund failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  // A failed load is its own state — never "no unlocks".
  if (error) return <p className="text-sm text-destructive">Couldn’t load this user’s unlocks.</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (data.unlocks.length === 0) return <p className="text-sm text-muted-foreground">No unlocks.</p>;

  return (
    <>
      <ul className="divide-y rounded-lg border text-sm">
        {data.unlocks.map((u) => (
          <li key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
            <Link href={characterUrl(u.publicId)} className="font-mono text-xs text-primary underline-offset-2 hover:underline">
              {u.publicId}
            </Link>
            <span className="tabular-nums">{formatPriceUsd(u.priceMicro)}</span>
            <span className="text-muted-foreground">{day(u.createdAt)}</span>
            <span className="ml-auto">
              {u.revokedAt === null ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setFailure(null);
                    setTarget(u);
                  }}
                >
                  Refund & revoke
                </Button>
              ) : (
                <span className="text-muted-foreground">
                  Revoked ({u.revokedReason ?? "unknown"}) {day(u.revokedAt)}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={target !== null}
        destructive
        title="Refund & revoke this unlock?"
        description={
          target
            ? `${formatPriceUsd(target.priceMicro)} goes back to this user’s Char balance and the unlock is revoked. A copy they already made keeps working.`
            : undefined
        }
        confirmLabel="Refund & revoke"
        busy={busy}
        onConfirm={() => {
          if (target) void refund(target);
        }}
        onCancel={() => setTarget(null)}
      >
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
