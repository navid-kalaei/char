"use client";

// The design's header wallet readout (character creator + image studio §01).
// This one is REAL — it reads the existing `GET /api/billing/balance` through the
// same `useApiQuery` + zod wiring `use-connection-settings.ts` uses.
//
// It renders nothing at all until a balance actually loads: a wallet chip that
// shows "$0.00" because the request failed would be the "outage reads as empty
// product state" bug (fragility rule 7), and this is decoration, not a control —
// so absence is the honest degraded state.

import { useApiQuery } from "@/lib/hooks/use-api-query";
import { BalanceResponseSchema } from "@/lib/validators";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { cn } from "@/lib/utils";

export function WalletChip({
  className,
  /** Turn the figure AMBER when the balance can't cover this much (§01's
   *  insufficient-balance frame). Absent ⇒ money green, always. */
  lowBelowMicro,
}: {
  className?: string;
  lowBelowMicro?: number;
}) {
  const { data, error } = useApiQuery("/api/billing/balance", BalanceResponseSchema, {
    revalidateOnFocus: false,
  });
  const usd = data?.availableUsd;
  if (error || usd == null) return null;

  // Amber is the "you can't do the thing yet" semantic, not a failure — the same
  // colour the inline nudge under the prompt uses, so the two read as one fact.
  const low = lowBelowMicro != null && usd * MICRO_PER_USD < lowBelowMicro;

  return (
    <span className={cn("ml-auto text-xs text-muted-foreground", className)}>
      Wallet{" "}
      <span className={cn("font-bold", low ? "text-warning" : "text-success")}>
        ${usd.toFixed(2)}
      </span>
    </span>
  );
}
