"use client";

// The sidebar's Wallet row. Lives beside AppNav for the same reason nav-images
// does: AppNav is the shell, this is one self-contained concern.
//
// Why it exists: the balance used to ride inside "Your latest", on the same line
// as ✨ Generate more. A bare green figure beside a generate action is the
// studio's PRICE idiom, so users read their balance as the cost of an image.
// Money is account state, not content freshness — it gets its own row in the
// account cluster, and the LABEL is what makes the number unambiguous. The row
// is a door to the wallet page, so the figure is never a dead readout.

import Link from "next/link";
import { Wallet } from "lucide-react";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { BalanceResponseSchema } from "@/lib/validators";
import { BILLING_PATH } from "@/lib/app-urls";
import { LOW_BALANCE_USD } from "@/lib/billing/timing";
import { BILLING_BALANCE_API } from "@/lib/api-urls";
import { cn } from "@/lib/utils";

/** A balance is money-standard two decimals; sub-cent residue from a $0.0025
 *  render is real but not what a wallet readout is for. The product is µUSD
 *  end to end (MICRO_PER_USD), so the currency is fixed. */
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function formatBalance(availableUsd: number): string {
  return usd.format(availableUsd);
}

export interface WalletBalanceView {
  formatted: string;
  /** Below the ONE low-balance threshold (billing/timing.ts — the same figure
   *  that triggers the low-balance email). */
  low: boolean;
}

/**
 * The formatted balance, or `null` while unknown — first paint, a network
 * failure, an outage. The row still renders without a figure in that case:
 * "couldn't load" must never read as "$0.00" (rule 13) — and an unknown
 * balance is never `low` (a fetch failure must not paint a warning). Same SWR
 * key + schema as the studio and the billing page, so a top-up there updates
 * this row.
 */
export function useWalletBalance(enabled: boolean): WalletBalanceView | null {
  const { data } = useApiQuery(enabled ? BILLING_BALANCE_API : null, BalanceResponseSchema, {
    revalidateOnFocus: false,
  });
  if (data?.availableUsd == null) return null;
  return {
    formatted: formatBalance(data.availableUsd),
    low: data.availableUsd < LOW_BALANCE_USD,
  };
}

/**
 * `Wallet ……… $4.24` — label left, quiet tabular figure right, the same shape as
 * the Discord row's online count. Takes the shell's row classes so the sidebar,
 * the collapsed rail and the mobile "More" sheet all render the one row.
 */
export function WalletRow({
  active,
  collapsed,
  balance,
  rowClass,
  railClass,
  idleClass,
  activeClass,
  onNavigate,
}: {
  active: boolean;
  collapsed: boolean;
  balance: WalletBalanceView | null;
  rowClass: string;
  railClass: string;
  idleClass: string;
  activeClass: string;
  onNavigate?: () => void;
}) {
  const title = balance == null ? "Wallet" : `Wallet · ${balance.formatted}`;
  return (
    <Link
      href={BILLING_PATH}
      aria-current={active ? "page" : undefined}
      aria-label={
        balance == null
          ? "Wallet"
          : `Wallet — balance ${balance.formatted}${balance.low ? " (low)" : ""}`
      }
      title={collapsed ? title : undefined}
      onClick={onNavigate}
      className={cn(collapsed ? railClass : rowClass, active ? activeClass : idleClass)}
    >
      <Wallet className={collapsed ? "h-[17px] w-[17px]" : "h-4 w-4"} strokeWidth={2} aria-hidden />
      {collapsed ? null : (
        <>
          <span className="truncate">Wallet</span>
          {balance == null ? null : (
            <span
              className={cn(
                "ml-auto text-[11px] tabular-nums",
                balance.low ? "font-medium text-warning" : "text-muted-foreground"
              )}
            >
              {balance.formatted}
            </span>
          )}
        </>
      )}
    </Link>
  );
}
