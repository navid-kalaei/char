// Server-side prefetch for the Connection page's Char (managed) panel.
//
// Fragility audit #26: the page used to load the catalog + balance with
// `.catch(() => [])` / `.catch(() => null)`, so a transient Postgres outage
// rendered as "$0 balance / no models available" — indistinguishable from a
// genuinely empty wallet and an unconfigured catalog. On a paid product that
// reads as "my money vanished." We load each source independently with
// `Promise.allSettled` and return a `Loaded<T>` discriminant per source, so the
// client can render success / empty / error independently — a failure in one
// source never blanks the other.

import { getProvider } from "@/lib/connection/providers";
import { getPublicCatalog } from "@/lib/billing/char-catalog";
import { getBalance } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import type { InitialCharPanel, PublicCharModel } from "@/lib/connection/connection-types";

/** The data sources, injected so the failure path is testable without a live DB
 *  outage (see scripts/connection-panel-tests.ts). */
export interface CharPanelDeps {
  isManaged: (source: string) => boolean;
  getModels: () => Promise<PublicCharModel[]>;
  getBalanceUsd: (userId: string) => Promise<number | null>;
}

const realDeps: CharPanelDeps = {
  isManaged: (source) => getProvider(source)?.managed === true,
  getModels: () => getPublicCatalog(),
  getBalanceUsd: async (userId) => {
    const balance = await getBalance(userId);
    return balance.availableMicro / MICRO_PER_USD;
  },
};

/**
 * Prefetch the Char catalog + this user's spendable balance when the active
 * source is the managed provider. Returns `undefined` for a non-managed source
 * (the panel isn't shown), otherwise a per-source `Loaded` discriminant.
 */
export async function loadInitialChar(
  userId: string,
  source: string,
  deps: CharPanelDeps = realDeps,
): Promise<InitialCharPanel | undefined> {
  if (!deps.isManaged(source)) return undefined;

  const [models, balance] = await Promise.allSettled([
    deps.getModels(),
    deps.getBalanceUsd(userId),
  ]);

  return {
    models: models.status === "fulfilled" ? { ok: true, value: models.value } : { ok: false },
    balanceUsd:
      balance.status === "fulfilled" ? { ok: true, value: balance.value } : { ok: false },
  };
}
