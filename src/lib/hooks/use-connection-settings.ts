"use client";

import { useApiQuery } from "@/lib/hooks/use-api-query";
import { BalanceResponseSchema, CharModelsResponseSchema } from "@/lib/validators";
import { resolveCharPanel, type CharPanelView, type InitialCharPanel } from "@/lib/connection/connection-types";
import { BILLING_BALANCE_API, CHAR_MODELS_API } from "@/lib/api-urls";

export interface CharPanelState extends CharPanelView {
  /** Revalidate a section after a load error (the Retry affordance). */
  retryCatalog: () => void;
  retryBalance: () => void;
  /** A retry (or background revalidation) is in flight — disable the button. */
  retryingCatalog: boolean;
  retryingBalance: boolean;
}

/**
 * The Char (managed) provider's data: the branded model catalog and the
 * viewer's spendable balance, loaded only when the managed provider is
 * selected. SWR (keyed, conditional on `isChar`) replaces the two hand-rolled
 * mount effects + their cancel-flags and the race between them. Load-once
 * semantics preserved via `revalidateOnFocus: false`.
 *
 * The seed carries a per-source success/failure discriminant (audit #26); a
 * failed load is NEVER seeded as empty, and `resolveCharPanel` surfaces it as an
 * error (with Retry) rather than a fake "$0 / no models" product state.
 */
export function useConnectionSettings(
  isChar: boolean,
  /** Server-prefetched seed (FE-12): renders the catalog/balance on first paint
   *  with no client mount fetch; SWR still revalidates in the background. */
  initial?: InitialCharPanel,
): CharPanelState {
  const catalog = useApiQuery(isChar ? CHAR_MODELS_API : null, CharModelsResponseSchema, {
    revalidateOnFocus: false,
    // Seed ONLY a successful load — a failed load must fall through to a live
    // fetch (and, failing that, an error state), never masquerade as empty.
    fallbackData: initial?.models.ok ? { models: initial.models.value } : undefined,
  });
  const balance = useApiQuery(isChar ? BILLING_BALANCE_API : null, BalanceResponseSchema, {
    revalidateOnFocus: false,
    fallbackData:
      initial?.balanceUsd.ok && initial.balanceUsd.value != null
        ? { availableUsd: initial.balanceUsd.value }
        : undefined,
  });

  // The /api/char-models route swallows a catalog LOAD failure into a 200 with
  // `{ models: [], error: "catalog_unavailable" }` (so it can't leak a parse
  // error). Treat that as "no data loaded" — otherwise the empty array would read
  // as a valid empty catalog and hide the outage (audit #26). A genuinely empty
  // catalog omits `error` and stays "empty". The balance route has no such swallow
  // — it throws → 500 → SWR error — so `balance.error` is enough there.
  const catalogFailed = Boolean(catalog.error) || catalog.data?.error === "catalog_unavailable";

  const view = resolveCharPanel(initial, {
    models: catalogFailed ? undefined : catalog.data?.models,
    balanceUsd: balance.data?.availableUsd,
    modelsFetchError: catalogFailed,
    balanceFetchError: Boolean(balance.error),
    modelsLoading: isChar && catalog.isLoading,
    balanceLoading: isChar && balance.isLoading,
  });

  return {
    ...view,
    retryCatalog: () => void catalog.mutate(),
    retryBalance: () => void balance.mutate(),
    retryingCatalog: catalog.isValidating,
    retryingBalance: balance.isValidating,
  };
}
