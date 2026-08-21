// Drift guards for the /api/billing/balance shared SWR key.
//
// Every client consumer caches under the ONE key "/api/billing/balance", and
// zod .parse STRIPS unknown keys — so a consumer parsing with a narrower
// schema poisons the shared cache for the others. That was a live bug: the
// wallet chip's fetcher won the race and the billing page lost topupEnabled /
// managedEnabled, rendering "Top-ups aren't configured" with Stripe live.
// Guard both halves: (1) the schema keeps the route's full payload, (2) every
// call site on that key parses with the SAME schema.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BalanceResponseSchema } from "@/lib/validators";
import { BILLING_BALANCE_API } from "@/lib/api-urls";

describe("BalanceResponseSchema", () => {
  it("preserves every field the billing form renders (no stripping)", () => {
    const routePayload = {
      currency: "USD",
      balanceMicro: 12_400_000,
      availableMicro: 12_000_000,
      heldMicro: 400_000,
      balanceUsd: 12.4,
      availableUsd: 12,
      managedEnabled: true,
      topupEnabled: true,
      configuredProviders: ["stripe", "nowpayments"],
    };
    const parsed = BalanceResponseSchema.parse(routePayload);
    expect(parsed).toEqual(routePayload);
  });
});

describe("shared SWR key discipline", () => {
  it("every useApiQuery on /api/billing/balance passes BalanceResponseSchema", () => {
    const root = join(__dirname, "..", "..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name === "node_modules" || name.startsWith(".")) continue;
          walk(p);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
        const src = readFileSync(p, "utf8");
        if (!src.includes('BILLING_BALANCE_API')) continue;
        if (!src.includes("useApiQuery")) continue;
        // Each call site that keys on the balance URL must name the schema in
        // the same file — a bare fetcher would repoison the shared cache.
        if (!src.includes("BalanceResponseSchema")) offenders.push(p);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
