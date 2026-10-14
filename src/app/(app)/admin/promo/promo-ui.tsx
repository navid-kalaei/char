"use client";

// Small shared display pieces for the /admin/promo pages (list + detail) —
// one status→variant map, one money formatter, one budget bar.

import { cn } from "@/lib/utils";
import type {
  PromoCampaignKind,
  PromoCampaignStatus,
} from "@/lib/billing/promo/promo-config";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

/** Exhaustive: a new campaign status/kind becomes a compile error here. */
export const STATUS_VARIANT: Record<
  PromoCampaignStatus,
  "active" | "warning" | "error" | "info"
> = {
  draft: "info",
  active: "active",
  paused: "warning",
  ended: "error",
};

export const CAMPAIGN_KIND_LABEL: Record<PromoCampaignKind, string> = {
  redemption_code: "Codes",
  topup_bonus: "Top-up bonus",
  studio_first_free: "Studio free first image",
  signup_grant: "Welcome credit",
};

/** 4 decimals under a cent (risk-review's variant), `−` minus sign. */
export function usdFromMicro(micro: number): string {
  const n = micro / MICRO_PER_USD;
  const sign = n < 0 ? "−" : "";
  const abs = Math.abs(n);
  const digits = abs > 0 && abs < 0.01 ? 4 : 2;
  return `${sign}$${abs.toFixed(digits)}`;
}

export function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return iso;
  }
}

/** The admin stat card (risk-review's local variant, shared across promo pages). */
export function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "bad";
}) {
  return (
    <div className="rounded-lg border bg-background/40 p-4">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div
        className={cn(
          "text-2xl font-semibold tabular-nums",
          tone === "bad" && "text-destructive"
        )}
      >
        {value}
      </div>
      {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

/** Granted-vs-budget: compact bar + figures; a budgetless campaign reads as
 *  the advisory it is (amber "no cap"), never as 0%. */
export function BudgetBar({
  grantedMicro,
  budgetMicro,
}: {
  grantedMicro: number;
  budgetMicro: number | null;
}) {
  if (budgetMicro === null || budgetMicro <= 0) {
    return (
      <div className="text-xs tabular-nums">
        {usdFromMicro(grantedMicro)}{" "}
        <span className="text-warning">· no cap</span>
      </div>
    );
  }
  const pct = Math.min(100, Math.round((grantedMicro / budgetMicro) * 100));
  return (
    <div className="w-36 space-y-1">
      <div className="flex justify-between gap-2 text-xs tabular-nums">
        <span>{usdFromMicro(grantedMicro)}</span>
        <span className="text-muted-foreground">/ {usdFromMicro(budgetMicro)}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full",
            pct >= 90 ? "bg-warning" : "bg-primary/60"
          )}
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </div>
    </div>
  );
}
