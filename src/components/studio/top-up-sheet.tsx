"use client";

// The in-studio top-up sheet — a bottom sheet over the dimmed thread, never a
// checkout page. Payment happens IN the sheet: the card Payment Element for a
// new card, one-tap tiles for saved cards, and a quiet "pay with crypto" line
// (the hosted NOWPayments invoice redirect — that rail stays hosted). Which of
// the two show comes from `activeProviders` (CHAR_PAYMENT_RAILS ∩ keyed); with
// card switched off, crypto becomes the primary CTA. Rails are
// Stripe + NOWPayments ONLY: no Apple/Google Pay (no wallet merchant setup
// exists), so wallets are pinned off on the Element. When the publishable key
// is absent the sheet falls back to the hosted Stripe Checkout redirect.
//
// Money policy: the wallet is credited ONLY by the webhook — on client-side
// success we show a quiet confirming state and POLL the shared balance key
// until the credit lands (the billing-form pattern), never crediting locally.

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { loadStripe, type Stripe as StripeJs } from "@stripe/stripe-js";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { TopupOffers } from "@/app/(app)/settings/billing/topup-offers";
import { apiSend, ApiError } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  BalanceResponseSchema,
  SavedCardsResponseSchema,
  TopupCheckoutResponseSchema,
  TopupIntentResponseSchema,
  type SavedCard,
} from "@/lib/validators";
import { cn, uuid } from "@/lib/utils";
import { PAYMENT_PROVIDERS } from "@/lib/billing/payment-providers";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { BILLING_BALANCE_API, BILLING_PAYMENT_METHODS_API, BILLING_TOPUPS_API, BILLING_TOPUP_INTENT_API } from "@/lib/api-urls";

// Card packs, and crypto-only packs above that rail's fee floor ($15) — so
// every pack is payable on whichever rail is primary.
const CARD_PACKS = { packs: [5, 12, 30], preselected: 12 } as const;
const CRYPTO_PACKS = { packs: [15, 30, 60], preselected: 30 } as const;
const MIN_USD = PAYMENT_PROVIDERS.stripe.minTopupMicro / MICRO_PER_USD;
const CRYPTO_MIN_USD = PAYMENT_PROVIDERS.nowpayments.minTopupMicro / MICRO_PER_USD;
const GENERIC_ERROR = "Couldn't start the payment.";

// Build-time inlined; absent (dev without the key, old builds) → hosted
// Checkout fallback. loadStripe is called once, lazily, so merely rendering
// the sheet never fetches Stripe.js.
const PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "";
let stripeJsPromise: Promise<StripeJs | null> | null = null;
function getStripeJs(): Promise<StripeJs | null> {
  stripeJsPromise ??= loadStripe(PUBLISHABLE_KEY);
  return stripeJsPromise;
}

type Phase =
  | { kind: "pick" }
  | { kind: "card"; clientSecret: string }
  | { kind: "confirming" }
  | { kind: "slow" }; // poll exhausted — credit is coming, webhook is just slow

export function TopUpSheet({
  open,
  onClose,
  /** µUSD per image at the user's current quality tier (yield estimates). */
  tierPriceMicro,
  /** True when a queued prompt is waiting — the CTA says "generate now". */
  hasQueuedTurn,
  /** Fired once the webhook credit lands (or the poll gives up) — the studio
   *  nudges its thread/library; the queued turn itself fires server-side. */
  onPaid,
}: {
  open: boolean;
  onClose: () => void;
  tierPriceMicro: number | null;
  hasQueuedTurn: boolean;
  onPaid?: () => void;
}) {
  const pathname = usePathname();
  // null = the primary rail's preselected pack (derived — the rails load async).
  const [selected, setSelected] = useState<number | null>(null);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [payingCard, setPayingCard] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "pick" });
  // Balance before payment — the poll's "has the credit landed?" baseline.
  const baselineRef = useRef<number | null>(null);

  // ONE id per top-up attempt, resent on every retry of that attempt, so a
  // double-tap or a retry after a network timeout confirms ONE PaymentIntent
  // instead of charging the card twice. It must be minted here: a retry is a
  // fresh request, so a server-side per-call uuid would be a new key every time
  // and collapse nothing. Cleared on close (the only close path), so the next
  // open is a genuinely new attempt and a repeat purchase is never swallowed.
  const attemptKeyRef = useRef<string | null>(null);
  const attemptKey = () => (attemptKeyRef.current ??= uuid());

  // The SAME schema every consumer of this SWR key parses with (see
  // balance-schema.test.ts) — a narrower schema would poison the shared cache.
  const { data: balance, mutate: mutateBalance } = useApiQuery(
    BILLING_BALANCE_API,
    BalanceResponseSchema,
    { revalidateOnFocus: false },
  );
  const rails = balance?.activeProviders;
  // Not loaded / failed keeps the card path (rule 13: an unknown never hides
  // the only way forward; the server re-gates every checkout).
  const cardOn = rails ? rails.includes("stripe") : true;
  const cryptoOn = rails?.includes("nowpayments") ?? false;
  const { packs, preselected } = cardOn ? CARD_PACKS : CRYPTO_PACKS;
  const minUsd = cardOn ? MIN_USD : CRYPTO_MIN_USD;

  // Saved cards load at sheet-open; [] (fresh user, outage) is the day-one
  // normal and renders the plain new-card path.
  const { data: cardsData } = useApiQuery(
    open && PUBLISHABLE_KEY && cardOn ? BILLING_PAYMENT_METHODS_API : null,
    SavedCardsResponseSchema,
    { revalidateOnFocus: false },
  );
  const savedCards: SavedCard[] = cardOn ? (cardsData?.cards ?? []) : [];

  // Every close goes through here, so re-opening always starts at the amount
  // step (no reset-on-open effect needed — the sheet stays mounted while shut).
  function resetAndClose() {
    attemptKeyRef.current = null; // next open is a new attempt, not a retry
    setPhase({ kind: "pick" });
    setError(null);
    setBusy(false);
    setPayingCard(null);
    onClose();
  }

  const customUsd = custom.trim() === "" ? null : Number(custom);
  const amountUsd =
    customUsd != null && Number.isFinite(customUsd) && customUsd > 0 ? customUsd : (selected ?? preselected);
  const amountValid = amountUsd >= minUsd;

  const estimate = useMemo(() => {
    if (tierPriceMicro == null || tierPriceMicro <= 0) return null;
    return Math.floor((amountUsd * 1_000_000) / tierPriceMicro);
  }, [amountUsd, tierPriceMicro]);

  const yieldFor = (usd: number) =>
    tierPriceMicro != null && tierPriceMicro > 0
      ? `~${Math.floor((usd * 1_000_000) / tierPriceMicro)} images`
      : null;

  // ── the webhook-credit poll (rule 12: torn down on phase change/unmount) ──
  useEffect(() => {
    if (!open || phase.kind !== "confirming") return;
    // The attempt is over the moment it reaches `confirming` — every path into
    // this phase is a payment that went through. Retiring the key HERE (the one
    // choke point all three entries share) means the NEXT payment is a new
    // attempt even if the sheet is never formally closed. Without it, a stale
    // key plus the same amount and card would replay the succeeded intent and
    // silently swallow a genuine second purchase.
    attemptKeyRef.current = null;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const tick = async () => {
      if (cancelled) return;
      const next = await mutateBalance();
      if (cancelled) return;
      const avail = next?.availableMicro ?? null;
      const baseline = baselineRef.current;
      if (avail != null && (baseline == null || avail > baseline)) {
        onPaid?.();
        resetAndClose();
        return;
      }
      if (++tries < 8) timer = setTimeout(() => void tick(), 1500);
      else {
        // Credit not visible yet — it WILL land (webhook retries); don't trap
        // the user in a spinner.
        onPaid?.();
        setPhase({ kind: "slow" });
      }
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // onPaid/onClose/mutateBalance are stable enough for this one-shot loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot per confirming entry
  }, [open, phase.kind]);

  // ── payment starters ──────────────────────────────────────────────────────

  /** Hosted-checkout redirect: the crypto rail always, and the card rail's
   *  fallback when no publishable key is baked in. */
  async function payViaCheckout(provider: "stripe" | "nowpayments") {
    if (!amountValid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = await apiSend(
        "POST",
        BILLING_TOPUPS_API,
        { amountUsd, provider, returnPath: pathname ?? "/studio" },
        TopupCheckoutResponseSchema,
      );
      window.location.href = data.url; // hosted checkout; returns here
    } catch (err) {
      setError(err instanceof ApiError ? err.message : GENERIC_ERROR);
      setBusy(false);
    }
  }

  /** New-card path: create the PaymentIntent, then swap to the Element step. */
  async function startCardPayment() {
    if (!PUBLISHABLE_KEY) return payViaCheckout("stripe");
    if (!amountValid || busy) return;
    setBusy(true);
    setError(null);
    baselineRef.current = balance?.availableMicro ?? null;
    try {
      const data = await apiSend(
        "POST",
        BILLING_TOPUP_INTENT_API,
        { amountUsd, idempotencyKey: attemptKey() },
        TopupIntentResponseSchema,
      );
      if (!data.clientSecret) {
        setError(GENERIC_ERROR);
        return;
      }
      setPhase({ kind: "card", clientSecret: data.clientSecret });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : GENERIC_ERROR);
    } finally {
      setBusy(false);
    }
  }

  /** One-tap saved-card path: the server confirms the intent with that card;
   *  3DS (requires_action) finishes client-side via handleNextAction. */
  async function payWithSavedCard(cardId: string) {
    if (!amountValid || busy || payingCard) return;
    setPayingCard(cardId);
    setError(null);
    baselineRef.current = balance?.availableMicro ?? null;
    try {
      const data = await apiSend(
        "POST",
        BILLING_TOPUP_INTENT_API,
        { amountUsd, paymentMethodId: cardId, idempotencyKey: attemptKey() },
        TopupIntentResponseSchema,
      );
      if (data.status === "succeeded" || data.status === "processing") {
        setPhase({ kind: "confirming" });
      } else if (data.status === "requires_action" && data.clientSecret) {
        const stripe = await getStripeJs();
        if (!stripe) throw new Error("stripe.js failed to load");
        const result = await stripe.handleNextAction({ clientSecret: data.clientSecret });
        if (result.error) setError(result.error.message ?? GENERIC_ERROR);
        else setPhase({ kind: "confirming" });
      } else {
        setError("Your card couldn't be charged — try another payment method.");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : GENERIC_ERROR);
    } finally {
      setPayingCard(null);
    }
  }

  const ctaLabel = `Pay $${amountUsd}${hasQueuedTurn ? " — generate now" : ""}`;

  return (
    <Modal open={open} onClose={resetAndClose} title="Add credit">
      {phase.kind === "confirming" ? (
        <div className="flex flex-col items-center gap-2 py-8" role="status">
          <p className="text-sm font-medium">Confirming your payment…</p>
          <p className="text-xs text-muted-foreground">
            {hasQueuedTurn ? "Your image starts the moment it lands." : "This usually takes a few seconds."}
          </p>
        </div>
      ) : phase.kind === "slow" ? (
        <div className="flex flex-col items-center gap-3 py-8" role="status">
          <p className="text-sm">Payment received — your balance will update momentarily.</p>
          <Button type="button" variant="outline" onClick={resetAndClose}>
            Close
          </Button>
        </div>
      ) : phase.kind === "card" ? (
        <CardStep
          clientSecret={phase.clientSecret}
          ctaLabel={ctaLabel}
          returnPath={pathname ?? "/studio"}
          onBack={() => setPhase({ kind: "pick" })}
          onSuccess={() => setPhase({ kind: "confirming" })}
        />
      ) : (
        <div className="flex flex-col gap-2.5">
          <div className="grid grid-cols-3 gap-2">
            {packs.map((usd) => {
              const active = custom.trim() === "" && (selected ?? preselected) === usd;
              return (
                <button
                  key={usd}
                  type="button"
                  onClick={() => {
                    setSelected(usd);
                    setCustom("");
                  }}
                  aria-pressed={active}
                  className={cn(
                    "flex min-h-16 flex-col items-center justify-center gap-0.5 rounded-xl border py-2 transition-colors",
                    active ? "border-primary/70 bg-primary/10" : "hover:bg-accent/50",
                  )}
                >
                  <span className="text-base font-bold">${usd}</span>
                  {yieldFor(usd) ? (
                    <span className="text-[11px] text-muted-foreground">{yieldFor(usd)}</span>
                  ) : null}
                  {usd === preselected ? (
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-primary">
                      most popular
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <label className="flex min-h-11 items-center gap-2 rounded-xl border border-dashed px-3">
            <span className="text-sm text-muted-foreground">Custom $</span>
            <input
              type="number"
              min={minUsd}
              step="1"
              inputMode="decimal"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder={`${minUsd} or more`}
              aria-label="Custom amount in dollars"
              className="min-w-0 flex-1 bg-transparent py-2 text-base outline-none sm:text-sm"
            />
            {customUsd != null && estimate != null && amountValid ? (
              <span className="text-[11px] text-muted-foreground">~{estimate} images</span>
            ) : null}
          </label>

          {/* Live promo offers only — never a hardcoded bonus. Renders nothing
              when no campaign is running or the fetch fails. */}
          <TopupOffers />

          {!amountValid ? (
            <p className="text-xs text-warning">Minimum top-up is ${minUsd}.</p>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          {savedCards.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {savedCards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => void payWithSavedCard(card.id)}
                  disabled={!amountValid || busy || payingCard !== null}
                  className={cn(
                    "flex min-h-11 items-center justify-between rounded-xl border px-3 text-sm transition-colors",
                    "hover:bg-accent/50 disabled:opacity-60",
                  )}
                >
                  <span className="font-medium capitalize">
                    {card.brand} ·· {card.last4}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {payingCard === card.id
                      ? "Paying…"
                      : `${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}`}
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          {cardOn ? (
            <Button
              type="button"
              onClick={() => void startCardPayment()}
              disabled={!amountValid || busy || payingCard !== null}
              className="min-h-11 w-full"
            >
              {busy
                ? PUBLISHABLE_KEY
                  ? "Starting…"
                  : "Opening checkout…"
                : savedCards.length > 0
                  ? `${ctaLabel} with a new card`
                  : ctaLabel}
            </Button>
          ) : cryptoOn ? (
            <Button
              type="button"
              onClick={() => void payViaCheckout("nowpayments")}
              disabled={!amountValid || busy}
              className="min-h-11 w-full"
            >
              {busy ? "Opening checkout…" : `${ctaLabel} with crypto`}
            </Button>
          ) : (
            <p role="status" className="text-center text-sm text-muted-foreground">
              Top-ups aren’t available right now.
            </p>
          )}
          {cardOn && cryptoOn ? (
            <button
              type="button"
              onClick={() => void payViaCheckout("nowpayments")}
              disabled={busy || payingCard !== null || amountUsd < CRYPTO_MIN_USD}
              className="text-center text-xs text-muted-foreground underline-offset-2 hover:underline disabled:opacity-60"
            >
              {amountUsd < CRYPTO_MIN_USD
                ? `Pay with crypto (min $${CRYPTO_MIN_USD})`
                : "Pay with crypto"}
            </button>
          ) : null}
          <p className="text-center text-[11px] text-success">
            Failed generations are never charged.
          </p>
        </div>
      )}
    </Modal>
  );
}

// ── the new-card step (Payment Element) ─────────────────────────────────────

/** The Element inherits the app's look via CSS-variable reads at mount: the
 * sheet sits on --card, so we probe the live `.dark` state rather than
 * hardcoding a Stripe theme. */
function elementsAppearance() {
  const dark =
    typeof document !== "undefined" && document.querySelector(".dark") !== null;
  return { theme: dark ? ("night" as const) : ("stripe" as const) };
}

function CardStep({
  clientSecret,
  ctaLabel,
  returnPath,
  onBack,
  onSuccess,
}: {
  clientSecret: string;
  ctaLabel: string;
  returnPath: string;
  onBack: () => void;
  onSuccess: () => void;
}) {
  return (
    <Elements
      stripe={getStripeJs()}
      options={{ clientSecret, appearance: elementsAppearance() }}
    >
      <CardForm ctaLabel={ctaLabel} returnPath={returnPath} onBack={onBack} onSuccess={onSuccess} />
    </Elements>
  );
}

function CardForm({
  ctaLabel,
  returnPath,
  onBack,
  onSuccess,
}: {
  ctaLabel: string;
  returnPath: string;
  onBack: () => void;
  onSuccess: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!stripe || !elements || submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await stripe.confirmPayment({
      elements,
      confirmParams: {
        // Cards confirm in place (redirect: "if_required"); the return_url only
        // fires for a redirect-based method and lands back on this page, where
        // the existing ?topup=success poll takes over.
        return_url: `${window.location.origin}${returnPath}?topup=success`,
      },
      redirect: "if_required",
    });
    if (result.error) {
      // stripe.js error messages are written for end users — safe to show.
      setError(result.error.message ?? GENERIC_ERROR);
      setSubmitting(false);
      return;
    }
    onSuccess();
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Card only in practice (Dashboard config); wallets pinned OFF — no
          Apple/Google Pay merchant setup exists on this account. */}
      {/* data-visual: the visual crawl masks Stripe's iframe, never the sheet. */}
      <div data-visual="volatile">
        <PaymentElement
          options={{ wallets: { applePay: "never", googlePay: "never" } }}
        />
      </div>
      {/* The Element's height is Stripe's (Dashboard-configured methods), and
          at most viewports it filled the sheet and pushed Pay below the fold
          with no cue that the body scrolls (VT-127). The action block sticks to
          the bottom of the Modal's scroll body instead: Pay is always on
          screen, and the Element sliding under the border says "scroll". It
          can't be the Modal's `footer` — that sits outside <Elements>, and
          submit needs useStripe(). The -mx-5/-mb-4 bleed matches the body's
          px-5/py-4 so the bar spans the sheet edge to edge, and -bottom-4
          pins it over the body's bottom padding: at bottom-0 a 16px strip of
          the live Element showed scrolling past under the bar (the harness
          stub's empty Element hid it). */}
      <div
        data-testid="topup-card-actions"
        className="sticky -bottom-4 -mx-5 -mb-4 flex flex-col gap-3 border-t bg-card px-5 pb-4 pt-3"
      >
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <Button
          type="button"
          onClick={() => void submit()}
          disabled={!stripe || !elements || submitting}
          className="min-h-11 w-full"
        >
          {submitting ? "Paying…" : ctaLabel}
        </Button>
        <button
          type="button"
          onClick={onBack}
          disabled={submitting}
          className="text-center text-xs text-muted-foreground underline-offset-2 hover:underline touch-zone"
        >
          Back
        </button>
        <p className="text-center text-[11px] text-success">
          Failed generations are never charged.
        </p>
      </div>
    </div>
  );
}
