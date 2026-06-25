"use client";

import { useApiQuery } from "@/lib/hooks/use-api-query";
import { BalanceResponseSchema, CharModelsResponseSchema } from "@/lib/validators";
import type { PublicCharModel } from "@/lib/connection-types";

/**
 * The Char (managed) provider's data: the branded model catalog and the
 * viewer's spendable balance, loaded only when the managed provider is
 * selected. SWR (keyed, conditional on `isChar`) replaces the two hand-rolled
 * mount effects + their cancel-flags and the race between them. Load-once
 * semantics preserved via `revalidateOnFocus: false`.
 */
export function useConnectionSettings(
  isChar: boolean,
  /** Server-prefetched seed (FE-12): renders the catalog/balance on first paint
   *  with no client mount fetch; SWR still revalidates in the background. */
  initial?: { models: PublicCharModel[]; availableUsd: number | null },
): {
  charModels: PublicCharModel[];
  loadingChar: boolean;
  balanceUsd: number | null;
} {
  const catalog = useApiQuery(
    isChar ? "/api/char-models" : null,
    CharModelsResponseSchema,
    { revalidateOnFocus: false, fallbackData: initial ? { models: initial.models } : undefined },
  );
  const balance = useApiQuery(
    isChar ? "/api/billing/balance" : null,
    BalanceResponseSchema,
    {
      revalidateOnFocus: false,
      fallbackData:
        initial && initial.availableUsd != null ? { availableUsd: initial.availableUsd } : undefined,
    },
  );

  return {
    charModels: catalog.data?.models ?? [],
    loadingChar: isChar && catalog.isLoading,
    balanceUsd: balance.data?.availableUsd ?? null,
  };
}
