"use client";

// Buying (or renewing) the Private pass: a `ui/confirm-dialog`. One of four
// bodies — no 2FA (links to enrolment, back here), normal (price, balance,
// balance after, the UNTICKED consent), short on paid balance (the confirm
// becomes "Add funds", opening the existing top-up sheet; when it lands the
// purchase resumes with the SAME attemptKey if the box is ticked), and any
// failure inline, the confirm button staying the retry. Copy: docs/roadmap/
// engineering/private-encrypted-chats.md §7.4/§11.2/§11.7, paid-characters §6.1.

import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TopUpSheet } from "@/components/studio/top-up-sheet";
import { ApiError } from "@/lib/api-client";
import { BILLING_BALANCE_API } from "@/lib/api-urls";
import { twoFactorEnrolUrl } from "@/lib/app-urls";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { PASS_PERIOD_DAYS } from "@/lib/privacy/pass-config";
import {
  INSUFFICIENT_CREDIT_CODE,
  PRIVATE_UNAVAILABLE_CODE,
  TWO_FACTOR_REQUIRED_CODE,
  type PassView,
} from "@/lib/privacy/pass-schema";
import { BalanceResponseSchema } from "@/lib/validators";
import { uuid } from "@/lib/utils";
import { buyPass, formatPrice } from "./pass-client";

export const PRIVACY_SENTENCE =
  "Your private chats are stored encrypted with a key only you hold. We cannot read them, recover them, or hand them over. While a reply is being generated, the model and its host see that conversation’s text in memory and nothing is written. We keep only billing metadata.";
export const CONSENT_LABEL =
  "I request immediate access to Private chats and acknowledge that I thereby lose my 14-day right of withdrawal.";
export const LAPSE_LINE =
  "When the pass ends, your private chats stay readable, exportable and deletable, but you can’t continue them.";
export const UNRECOVERABLE_LINE = "A lost passphrase and recovery key cannot be recovered.";
export const REFUND_LINE =
  "Cancelling stops the next renewal; there is no partial refund. Any refund goes back to your Char balance.";
export const PROMO_NOTE = "Promotional credit can’t be used for Private.";

export interface PassPurchaseDialogProps {
  open: boolean;
  view: PassView;
  onClose: () => void;
  /** The new view after a successful (or already-active) purchase. */
  onPurchased: (view: PassView) => void;
  /** Re-read the pass/balance after a top-up landed. */
  onRefresh?: () => void;
}

/** Mount-per-open: every open is a fresh attempt (new key, box unticked). */
export function PassPurchaseDialog(props: PassPurchaseDialogProps) {
  return props.open ? <Open {...props} /> : null;
}

function Open({ view, onClose, onPurchased, onRefresh }: PassPurchaseDialogProps) {
  const [attemptKey] = useState(() => uuid());
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [twoFactorBlocked, setTwoFactorBlocked] = useState(false);
  const [refused402, setRefused402] = useState(false);
  const [topUp, setTopUp] = useState(false);

  const { data: balance } = useApiQuery(BILLING_BALANCE_API, BalanceResponseSchema, { revalidateOnFocus: false });
  const totalMicro = balance?.availableMicro;

  const needs2fa = !view.twoFactorEnabled || twoFactorBlocked;
  const short = refused402 || view.paidAvailableMicro < view.priceMicro;
  const promoOnly = short && totalMicro !== undefined && totalMicro >= view.priceMicro;
  const price = formatPrice(view.priceMicro);

  async function purchase() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await buyPass(attemptKey, consent);
      onPurchased(next);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.code === TWO_FACTOR_REQUIRED_CODE) {
        setTwoFactorBlocked(true);
      } else if (err instanceof ApiError && err.status === 403 && err.code === PRIVATE_UNAVAILABLE_CODE) {
        setError("Private chats aren’t available right now.");
      } else if (err instanceof ApiError && err.status === 402 && err.code === INSUFFICIENT_CREDIT_CODE) {
        setRefused402(true);
      } else {
        setError(err instanceof Error ? err.message : "Couldn’t complete the purchase. Try again.");
      }
      setBusy(false);
    }
  }

  function onConfirm() {
    if (needs2fa) {
      window.location.assign(twoFactorEnrolUrl(`${window.location.pathname}${window.location.search}`));
    } else if (short) {
      setTopUp(true);
    } else {
      void purchase();
    }
  }

  const confirmLabel = needs2fa ? "Set up two-factor" : short ? "Add funds" : `Get Private for ${price}`;
  const after = view.paidAvailableMicro - view.priceMicro;

  return (
    <>
      <ConfirmDialog
        open
        size="lg"
        title={needs2fa ? "Two-factor is required for Private" : "Get Private"}
        confirmLabel={confirmLabel}
        confirmDisabled={!needs2fa && !short && !consent}
        busy={busy}
        onConfirm={onConfirm}
        onCancel={onClose}
        description={
          needs2fa
            ? "Private chats need two-factor authentication on your account. Set it up, then come back here to finish."
            : `${price} for ${PASS_PERIOD_DAYS} days, taken from your paid Char balance.`
        }
      >
        {needs2fa ? null : (
          <div className="space-y-3 text-sm">
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              <dt className="text-muted-foreground">Price</dt>
              <dd className="tabular-nums">{price}</dd>
              <dt className="text-muted-foreground">Paid balance</dt>
              <dd className="tabular-nums">{formatPrice(view.paidAvailableMicro)}</dd>
              {short ? null : (
                <>
                  <dt className="text-muted-foreground">Balance after</dt>
                  <dd className="tabular-nums">{formatPrice(after)}</dd>
                </>
              )}
            </dl>
            {short ? (
              <p role="status" className="text-warning">
                {promoOnly ? PROMO_NOTE : `Your paid balance doesn’t cover ${price}.`} Add funds to continue.
              </p>
            ) : null}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="mt-0.5 size-4 shrink-0"
              />
              <span>{CONSENT_LABEL}</span>
            </label>
            <p className="text-xs text-muted-foreground">{PRIVACY_SENTENCE}</p>
            <p className="text-xs text-muted-foreground">{LAPSE_LINE}</p>
            <p className="text-xs text-muted-foreground">{UNRECOVERABLE_LINE}</p>
            <p className="text-xs text-muted-foreground">{REFUND_LINE}</p>
          </div>
        )}
        {error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </ConfirmDialog>
      <TopUpSheet
        open={topUp}
        tierPriceMicro={null}
        hasQueuedTurn={false}
        onClose={() => setTopUp(false)}
        onPaid={() => {
          setTopUp(false);
          setRefused402(false);
          onRefresh?.();
          // The credit landed; the consent is still ticked → resume, same key.
          if (consent) void purchase();
        }}
      />
    </>
  );
}
