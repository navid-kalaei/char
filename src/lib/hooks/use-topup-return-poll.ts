"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { BalanceResponseSchema } from "@/lib/validators";
import { BILLING_BALANCE_API } from "@/lib/api-urls";

/** Fast ticks while the webhook usually lands, then slower ones until the cap.
 *  A Stripe webhook can trail the redirect by tens of seconds (a real one took
 *  ~30 s); past the cap the credit still lands, it just needs a reload. */
export const TOPUP_POLL_FAST_MS = 1500;
export const TOPUP_POLL_FAST_TICKS = 10;
export const TOPUP_POLL_SLOW_MS = 5000;
export const TOPUP_POLL_MAX_MS = 120_000;

/**
 * Back from a hosted checkout (`?topup=success`): re-read the SHARED balance
 * key until it rises above the first read, so every consumer of that key — the
 * sidebar Wallet row included — shows the credit once the webhook lands.
 *
 * The return is read ONCE, at mount: arriving from Checkout is a full page
 * load, and a page that strips the param afterwards (router.replace) must not
 * restart — or cancel — the poll. That is exactly how the studio's old poll
 * died after its first read, before the webhook had credited anything. Torn
 * down only on unmount (rule 12).
 *
 * `onTick` runs beside every balance read (ledger, thread, library …).
 */
export function useTopupReturnPoll(onTick?: () => unknown): void {
  const params = useSearchParams();
  const [returning] = useState(() => params.get("topup") === "success");
  const { mutate } = useApiQuery(BILLING_BALANCE_API, BalanceResponseSchema, {
    revalidateOnFocus: false,
  });
  const tickExtras = useEffectEvent(() => onTick?.());
  const readBalance = useEffectEvent(() => mutate());

  useEffect(() => {
    if (!returning) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let baseline: number | null = null;
    let ticks = 0;
    const started = Date.now();
    const tick = async () => {
      if (cancelled) return;
      ticks++;
      const [next] = await Promise.all([
        readBalance().catch(() => undefined),
        Promise.resolve(tickExtras()).catch(() => undefined),
      ]);
      if (cancelled) return;
      const avail = next?.availableMicro ?? null;
      if (avail != null) {
        // ponytail: baseline is the first read, so a webhook that beat it just
        // polls to the cap (harmless reads); the pre-redirect balance isn't kept.
        if (baseline == null) baseline = avail;
        else if (avail > baseline) return; // credit landed
      }
      if (Date.now() - started >= TOPUP_POLL_MAX_MS) return;
      timer = setTimeout(
        () => void tick(),
        ticks < TOPUP_POLL_FAST_TICKS ? TOPUP_POLL_FAST_MS : TOPUP_POLL_SLOW_MS,
      );
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [returning]);
}
