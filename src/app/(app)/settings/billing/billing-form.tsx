"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, apiSend } from "@/lib/api-client";
import { track } from "@/lib/analytics/analytics-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { BalanceResponseSchema } from "@/lib/validators";
import { ledgerEntryLabel } from "@/lib/billing/ledger-labels";
import {
  PAYMENT_PROVIDERS,
  type PaymentProviderId,
} from "@/lib/billing/payment-providers";
import { RedeemCard } from "./redeem-card";
import { TopupOffers } from "./topup-offers";
import type { PromoMineResponse } from "@/app/api/promo/mine/route";
import { BILLING_BALANCE_API, BILLING_LEDGER_API, BILLING_TOPUP_CREATE_API, PROMO_MINE_API } from "@/lib/api-urls";

/**
 * Funding surface. Balance + ledger are read from /api/billing/*; top-ups go
 * through server-created Stripe Checkout (the client never names an amount the
 * server doesn't re-validate, and never sees a card number). Credit is applied
 * by the webhook, so after a redirect-back we POLL the balance rather than
 * trusting the redirect.
 */

interface LedgerEntry {
  id: string;
  kind: string;
  amountUsd: number;
  balanceAfterUsd: string | number;
  source: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

const PRESETS = [10, 25, 50, 100];
// Limits derive from the ONE declaration (the payment-provider registry, pure
// and client-safe) — the server re-validates; these only shape the UX. Card
// (Stripe) is the default rail; "Pay with crypto" (NOWPayments) appears when
// the balance endpoint says that rail is configured.
const MIN_TOPUP = PAYMENT_PROVIDERS.stripe.minTopupMicro / MICRO_PER_USD;
const MAX_TOPUP = PAYMENT_PROVIDERS.stripe.maxTopupMicro / MICRO_PER_USD;
const CRYPTO_MIN = PAYMENT_PROVIDERS.nowpayments.minTopupMicro / MICRO_PER_USD;

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-6">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">{title}</h2>
        {description ? (
          <p className="text-sm text-muted-foreground">{description}</p>
        ) : null}
      </header>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function BillingForm({
  email,
  emailVerified,
}: {
  email: string;
  emailVerified: boolean;
}) {
  const params = useSearchParams();
  // The SAME schema every other consumer of this SWR key parses with — a
  // narrower fetcher on a shared key poisons the cache for the others (zod
  // strips), which is exactly how this page once lost topupEnabled.
  const { data: balance, mutate: mutateBalance } = useApiQuery(
    BILLING_BALANCE_API,
    BalanceResponseSchema,
    { revalidateOnFocus: false },
  );
  const { data: ledgerData, mutate: mutateLedger } = useApiQuery<{ entries: LedgerEntry[] }>(
    `${BILLING_LEDGER_API}?limit=20`,
    undefined,
    { revalidateOnFocus: false },
  );
  const { data: promo, mutate: mutatePromo } = useApiQuery<PromoMineResponse>(
    PROMO_MINE_API,
    undefined,
    { revalidateOnFocus: false },
  );
  const ledger = ledgerData?.entries ?? [];
  const [amount, setAmount] = React.useState<string>("25");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  // Returning from Checkout: the webhook may lag the redirect, so poll the
  // balance a few times before settling on what it shows.
  // The post-checkout banner + balance/ledger refetch. Reads the latest
  // track/setBanner/mutate* (effect event) so it triggers only on the URL params.
  // The poll's timer + cancel flag live in a ref so the effect cleanup can stop
  // a pending chain on unmount instead of mutating unmounted SWR state.
  const pollRef = React.useRef<{ timer: ReturnType<typeof setTimeout> | null; cancelled: boolean }>(
    { timer: null, cancelled: false },
  );
  const onTopupReturn = React.useEffectEvent((status: "success" | "cancelled") => {
    // Inside an async boundary so the banner setState lands after the effect
    // commits (avoids a synchronous setState in the effect path).
    void (async () => {
      if (status === "success") {
        track("topup_succeeded");
        setBanner("Payment received — your balance will update momentarily.");
        let tries = 0;
        const poll = pollRef.current;
        const tick = async () => {
          if (poll.cancelled) return;
          await Promise.all([mutateBalance(), mutateLedger()]);
          if (!poll.cancelled && ++tries < 5) poll.timer = setTimeout(tick, 1500);
        };
        await tick();
      } else {
        setBanner("Top-up cancelled — no charge was made.");
      }
    })();
  });
  React.useEffect(() => {
    const status = params.get("topup");
    if (status !== "success" && status !== "cancelled") return;
    const poll = pollRef.current;
    poll.cancelled = false;
    onTopupReturn(status);
    return () => {
      poll.cancelled = true;
      if (poll.timer) clearTimeout(poll.timer);
      poll.timer = null;
    };
  }, [params]);

  async function startTopup(provider: PaymentProviderId) {
    setError(null);
    const value = Number(amount);
    const min = PAYMENT_PROVIDERS[provider].minTopupMicro / MICRO_PER_USD;
    const max = PAYMENT_PROVIDERS[provider].maxTopupMicro / MICRO_PER_USD;
    if (!Number.isFinite(value) || value < min) {
      setError(
        provider === "nowpayments"
          ? `Minimum crypto top-up is ${usd(min)}.`
          : `Minimum top-up is ${usd(min)}.`,
      );
      return;
    }
    if (value > max) {
      setError(`Maximum top-up is ${usd(max)} — split larger amounts across multiple top-ups.`);
      return;
    }
    setBusy(true);
    track("topup_started", { amountUsd: value, provider });
    try {
      const data = await apiSend<{ url?: string; error?: string }>(
        "POST",
        BILLING_TOPUP_CREATE_API,
        { amountUsd: value, provider },
      );
      if (!data.url) {
        setError(data.error ?? "Couldn't start the payment.");
        setBusy(false);
        return;
      }
      window.location.href = data.url; // hosted Checkout
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't start the payment.");
      setBusy(false);
    }
  }

  const held = (balance?.heldMicro ?? 0) / MICRO_PER_USD;
  const cryptoEnabled = balance?.configuredProviders?.includes("nowpayments") ?? false;

  return (
    <div className="space-y-6">
      {banner ? (
        <div className="rounded-lg border border-primary/40 bg-primary/5 px-4 py-3 text-sm">
          {banner}
        </div>
      ) : null}

      <Section title="Balance">
        <div className="flex items-baseline gap-2">
          <span className="text-3xl font-semibold tabular-nums">
            {balance?.availableUsd != null ? usd(balance.availableUsd) : "—"}
          </span>
          <span className="text-sm text-muted-foreground">available</span>
        </div>
        {held > 0 ? (
          <p className="text-xs text-muted-foreground">
            {usd(held)} reserved for in-flight turns (released when they finish).
          </p>
        ) : null}
        {promo && promo.totalRemainingUsd > 0 ? (
          <p className="text-xs text-success">
            Includes {usd(promo.totalRemainingUsd)} promo credit
            {promo.grants[0]?.expiresAt
              ? ` · expires ${new Date(promo.grants[0].expiresAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
              : ""}
          </p>
        ) : null}
        {/* Explicit === false: an absent field must not render the negative state. */}
        {balance?.managedEnabled === false ? (
          <p className="text-xs text-muted-foreground">
            Metered inference isn't enabled on this instance — your balance isn't
            charged for chats.
          </p>
        ) : null}
      </Section>

      <Section
        title="Add funds"
        description={`Minimum ${usd(MIN_TOPUP)}${cryptoEnabled ? ` (${usd(CRYPTO_MIN)} for crypto)` : ""}, maximum ${usd(MAX_TOPUP)} per top-up.`}
      >
        {balance?.topupEnabled === false ? (
          <p className="text-sm text-muted-foreground">
            Top-ups aren't configured on this instance yet.
          </p>
        ) : (
          <>
            <TopupOffers />
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((p) => (
                <Button
                  key={p}
                  type="button"
                  variant={Number(amount) === p ? "default" : "outline"}
                  onClick={() => setAmount(String(p))}
                >
                  {usd(p)}
                </Button>
              ))}
            </div>
            <div className="flex items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="topup-amount">Custom amount (USD)</Label>
                <Input
                  id="topup-amount"
                  type="number"
                  min={MIN_TOPUP}
                  max={MAX_TOPUP}
                  step="1"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-32"
                />
              </div>
              <Button type="button" onClick={() => startTopup("stripe")} disabled={busy}>
                {busy ? "Starting…" : "Add funds"}
              </Button>
              {cryptoEnabled ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => startTopup("nowpayments")}
                  disabled={busy}
                >
                  Pay with crypto
                </Button>
              ) : null}
            </div>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
          </>
        )}
      </Section>

      <Section
        title="Redeem a code"
        description="Promo codes add credit to your balance."
      >
        <RedeemCard
          email={email}
          emailVerified={emailVerified}
          onRedeemed={() => {
            void mutateBalance();
            void mutateLedger();
            void mutatePromo();
          }}
        />
      </Section>

      <Section title="Recent activity">
        {ledger.length === 0 ? (
          <p className="text-sm text-muted-foreground">No transactions yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {ledger.map((e) => (
              <li key={e.id} className="flex items-center justify-between py-2">
                <span className="text-muted-foreground">
                  {new Date(e.createdAt).toLocaleString()} ·{" "}
                  <span>{ledgerEntryLabel(e)}</span>
                </span>
                <span
                  className={`tabular-nums ${e.amountUsd >= 0 ? "text-success" : "text-foreground"}`}
                >
                  {e.amountUsd >= 0 ? "+" : "−"}
                  {usd(Math.abs(e.amountUsd))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
