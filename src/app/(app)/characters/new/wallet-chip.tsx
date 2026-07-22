"use client";

// The design's header wallet readout. This one is REAL — it reads the existing
// `GET /api/billing/balance` through the same `useApiQuery` + zod wiring
// `use-connection-settings.ts` uses.
//
// It renders nothing at all until a balance actually loads: a wallet chip that
// shows "$0.00" because the request failed would be the "outage reads as empty
// product state" bug (fragility rule 7), and this is decoration, not a control —
// so absence is the honest degraded state.

import { useApiQuery } from "@/lib/hooks/use-api-query";
import { BalanceResponseSchema } from "@/lib/validators";

export function WalletChip() {
  const { data, error } = useApiQuery("/api/billing/balance", BalanceResponseSchema, {
    revalidateOnFocus: false,
  });
  const usd = data?.availableUsd;
  if (error || usd == null) return null;

  return (
    <span className="ml-auto text-xs text-muted-foreground">
      Wallet <span className="font-bold text-primary">${usd.toFixed(2)}</span>
    </span>
  );
}
