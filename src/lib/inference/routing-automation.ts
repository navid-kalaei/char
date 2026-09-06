// The two automation tables that feed the catalog loader — host quarantines
// (Phase 3) and the market-tracking cost basis (Phase 4) — read as ONE version
// token and ONE inputs bundle, so `loadCharConfig` pays a single probe per
// TTL tick and re-derives routing/prices the moment either changes. Own tables
// on purpose (an operator `catalog:seed --force` clobbers the catalog doc, never
// these); a failure here degrades to "no automation" and is logged once — the
// catalog itself must never go down because a sweep's table is unreadable.

import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import type { RoutingInputs } from "@/lib/billing/char-catalog";
import { autoCostByBackend, readAutoCosts } from "@/lib/inference/cost-auto";
import { listActiveQuarantines, quarantinedByBackend, quarantineKey } from "@/lib/inference/host-quarantine";

/**
 * `<active-quarantine hash>:<auto-cost count@max updated_at>` in one round
 * trip. The quarantine half is recomputed against now() so EXPIRY moves it
 * too; the auto-cost half carries the row COUNT so a `--reset` (a DELETE, which
 * moves no updated_at) invalidates the cache as well — caught by the DB suite.
 */
export async function automationVersion(): Promise<string> {
  const { rows } = await db.execute<{ q: string | null; c: string | null }>(
    sql`SELECT (SELECT md5(string_agg(id::text, ',' ORDER BY id))
                  FROM host_quarantine WHERE released_at IS NULL AND expires_at > now()) AS q,
               (SELECT count(*)::text || '@' || coalesce(max(updated_at)::text, '') FROM catalog_cost_auto) AS c`
  );
  return `${rows[0]?.q ?? ""}:${rows[0]?.c ?? ""}`;
}

/** The lookups the catalog derivation takes (quarantined hosts + applied auto costs). */
export async function automationInputs(): Promise<Pick<RoutingInputs, "quarantined" | "autoCost">> {
  const [quarantines, costs] = await Promise.all([listActiveQuarantines(), readAutoCosts()]);
  const byQ = quarantinedByBackend(quarantines);
  const byC = autoCostByBackend(costs);
  return {
    quarantined: (modelId, backendModel) => byQ.get(quarantineKey(modelId, backendModel)) ?? [],
    autoCost: (modelId, backendModel) => byC.get(quarantineKey(modelId, backendModel)),
  };
}
