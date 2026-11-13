"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, apiSend } from "@/lib/api-client";
import { track } from "@/lib/analytics/analytics-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { useTopupReturnPoll } from "@/lib/hooks/use-topup-return-poll";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { BalanceResponseSchema, LedgerResponseSchema, TopupCheckoutResponseSchema } from "@/lib/validators";
import { ledgerEntryLabel } from "@/lib/billing/ledger-labels";
import {
  PAYMENT_PROVIDERS,
  type PaymentProviderId,
} from "@/lib/billing/payment-providers";
import Link from "next/link";
import { BILLING_PAYMENTS_PATH, BILLING_USAGE_PATH } from "@/lib/app-urls";
import { PrivatePassLine } from "./private-pass-line";
import { RedeemCard } from "./redeem-card";
import { Section, SignedAmount, usd } from "./billing-ui";
import { SpendOverview } from "./spend-overview";
import { TopupOffers } from "./topup-offers";
import type { PromoMineResponse } from "@/app/api/promo/grants/route";
import { BILLING_BALANCE_API, BILLING_LEDGER_API, BILLING_TOPUPS_API, PROMO_GRANTS_API } from "@/lib/api-urls";

/**
 * Funding surface. Balance + ledger are read from /api/billing/*; top-ups go
 * through server-created Stripe Checkout (the client never names an amount the
 * server doesn't re-validate, and never sees a card number). Credit is applied
 * by the webhook, so after a redirect-back we POLL the balance rather than
 * trusting the redirect.
 */

const PRESETS = [10, 25, 50, 100];
// Limits derive from the ONE declaration (the payment-provider registry, pure
// and client-safe) — the server re-validates; these only shape the UX. Buttons
// render from `activeProviders` on the balance payload (CHAR_PAYMENT_RAILS ∩
// keyed): card first when on, crypto primary when card is switched off.
const limitUsd = (p: PaymentProviderId) => ({
  min: PAYMENT_PROVIDERS[p].minTopupMicro / MICRO_PER_USD,
  max: PAYMENT_PROVIDERS[p].maxTopupMicro / MICRO_PER_USD,
});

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
  const { data: balance, error: balanceError, mutate: mutateBalance } = useApiQuery(
    BILLING_BALANCE_API,
    BalanceResponseSchema,
    { revalidateOnFocus: false },
  );
  const { data: ledgerData, error: ledgerError, mutate: mutateLedger } = useApiQuery(
    `${BILLING_LEDGER_API}?limit=10`,
    LedgerResponseSchema,
    { revalidateOnFocus: false },
  );
  const { data: promo, mutate: mutatePromo } = useApiQuery<PromoMineResponse>(
    PROMO_GRANTS_API,
    undefined,
    { revalidateOnFocus: false },
  );
  const [amount, setAmount] = React.useState<string>("25");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  // Returning from Checkout: the webhook may lag the redirect, so the shared
  // hook polls the balance (and the ledger beside it) until the credit lands.
  useTopupReturnPoll(mutateLedger);
  // The post-checkout banner. Reads the latest track/setBanner (effect event)
  // so it triggers only on the URL params.
  const onTopupReturn = React.useEffectEvent((status: "success" | "cancelled") => {
    // Inside an async boundary so the banner setState lands after the effect
    // commits (avoids a synchronous setState in the effect path).
    void (async () => {
      if (status === "success") {
        track("topup_succeeded");
        setBanner("Payment received — your balance will update momentarily.");
      } else {
        setBanner("Top-up cancelled — no charge was made.");
      }
    })();
  });
  React.useEffect(() => {
    const status = params.get("topup");
    if (status !== "success" && status !== "cancelled") return;
    onTopupReturn(status);
  }, [params]);

  async function startTopup(provider: PaymentProviderId) {
    setError(null);
    const value = Number(amount);
    const { min, max } = limitUsd(provider);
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
      const data = await apiSend(
        "POST",
        BILLING_TOPUPS_API,
        { amountUsd: value, provider },
        TopupCheckoutResponseSchema,
      );
      window.location.href = data.url; // hosted Checkout
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't start the payment.");
      setBusy(false);
    }
  }

  const held = (balance?.heldMicro ?? 0) / MICRO_PER_USD;
  const rails = balance?.activeProviders;
  // Not loaded (or a failed load) keeps the card button — rule 13: never hide
  // the only way forward on an unknown; the server re-gates every checkout.
  const cardOn = rails ? rails.includes("stripe") : true;
  const cryptoOn = rails?.includes("nowpayments") ?? false;
  const primary = limitUsd(cardOn ? "stripe" : "nowpayments");
  const crypto = limitUsd("nowpayments");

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
        {/* Rule 13: a failed balance is its own state, not a silent "—". */}
        {balanceError && !balance ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-destructive">Couldn't load your balance.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void mutateBalance()}>
              Retry
            </Button>
          </div>
        ) : null}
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

      <SpendOverview />

      <Section
        title="Add funds"
        description={`Minimum ${usd(primary.min)}${cardOn && cryptoOn ? ` (${usd(crypto.min)} for crypto)` : ""}, maximum ${usd(primary.max)} per top-up.`}
      >
        {balance?.topupEnabled === false ? (
          <p className="text-sm text-muted-foreground">
            Top-ups aren't configured on this instance yet.
          </p>
        ) : (
          <>
            <TopupOffers />
            <div className="flex flex-wrap gap-2">
              {PRESETS.filter((p) => p >= primary.min).map((p) => (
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
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="topup-amount">Custom amount (USD)</Label>
                <Input
                  id="topup-amount"
                  type="number"
                  min={primary.min}
                  max={primary.max}
                  step="1"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-32"
                />
              </div>
              {cardOn ? (
                <Button type="button" onClick={() => startTopup("stripe")} disabled={busy}>
                  {busy ? "Starting…" : "Add funds"}
                </Button>
              ) : null}
              {cryptoOn ? (
                <Button
                  type="button"
                  variant={cardOn ? "outline" : "default"}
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

      <PrivatePassLine />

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

      <Section
        title="Recent activity"
        action={
          <Link href={BILLING_PAYMENTS_PATH} className="text-sm text-primary hover:underline">
            Payments
          </Link>
        }
      >
        {/* Rule 13: error → loading → empty, so an outage never reads as
            "No transactions yet." */}
        {ledgerError && !ledgerData ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-destructive">Couldn't load your recent activity.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void mutateLedger()}>
              Retry
            </Button>
          </div>
        ) : !ledgerData ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : ledgerData.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">No transactions yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {ledgerData.entries.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 text-muted-foreground">
                  {new Date(e.createdAt).toLocaleString()} ·{" "}
                  <span>{ledgerEntryLabel(e)}</span>
                </span>
                <SignedAmount amountUsd={e.amountUsd} />
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          Full records:{" "}
          <Link href={BILLING_PAYMENTS_PATH} className="text-primary hover:underline">
            payments
          </Link>{" "}
          ·{" "}
          <Link href={BILLING_USAGE_PATH} className="text-primary hover:underline">
            spending
          </Link>
        </p>
      </Section>
    </div>
  );
}
