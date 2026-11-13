"use client";

// Unlocking a PAID character: a `ui/confirm-dialog`, built like the Privacy
// Pass purchase (`private-chat/pass-purchase-dialog.tsx`) because it is the
// same money path — paid balance only, an UNTICKED consent box, and when the
// paid balance is short the confirm becomes "Add funds" and opens the existing
// top-up sheet in place (the purchase resumes with the SAME attempt key when
// the credit lands). Any failure is shown inline; the confirm stays the retry.
//
// The price comes from the server twice: the page renders with it (so a guest
// and the first paint have it), and the dialog re-reads it with the viewer's
// paid balance. It is sent back as `expectedPriceMicro`; if a sale started or
// ended in between, the server charges nothing and the dialog shows the new
// price. Legal copy: docs/roadmap/monetization/paid-characters.md §6.1.

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TopUpSheet } from "@/components/studio/top-up-sheet";
import { track } from "@/lib/analytics/analytics-client";
import { ApiError, apiSend } from "@/lib/api-client";
import { communityCharacterUnlockApi } from "@/lib/api-urls";
import {
  PRICE_CHANGED_CODE,
  UNLOCK_PARAM,
  UnlockDoneSchema,
  UnlockStateSchema,
  formatPriceUsd,
  type PriceView,
} from "@/lib/community/character-pricing";
import { startChatUrl } from "@/lib/community/urls";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { INSUFFICIENT_CREDIT_CODE } from "@/lib/privacy/pass-schema";
import { withParam } from "@/lib/url-params";
import { uuid } from "@/lib/utils";

const LICENCE_LINE =
  "Unlocking gives you a personal, non-transferable licence to use this character on Char. It is not a sale.";
const USAGE_LINE = "You unlock it once, for every version. Messages still cost credits as usual, or use your own key.";
const REFUND_LINE = "A refund goes back to your Char balance and removes the unlock.";

function saleEnds(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

interface UnlockDialogProps {
  publicId: string;
  name: string;
  /** The price the page rendered with. */
  price: PriceView;
  /** Non-null = a guest: where signing in returns to this dialog. */
  loginHref: string | null;
}

/**
 * The character page's mount: open while the URL carries `?unlock=1` — which
 * is where the "Unlock for $X" button and every locked door (`/start`, a 402
 * from clone / remix / fork) send a visitor. Closing drops the param in place.
 */
export function CharacterUnlockGate(props: UnlockDialogProps) {
  const params = useSearchParams();
  const pathname = usePathname();
  if (params.get(UNLOCK_PARAM) !== "1") return null;
  const close = () => {
    const query = params.toString();
    window.history.replaceState(null, "", withParam(query ? `${pathname}?${query}` : pathname, UNLOCK_PARAM, null));
  };
  return props.loginHref !== null ? (
    <GuestDialog {...props} loginHref={props.loginHref} onClose={close} />
  ) : (
    <UnlockDialog {...props} onClose={close} />
  );
}

function PriceRows({ price }: { price: PriceView }) {
  const onSale = price.saleEndsAt !== null;
  return (
    <>
      <dt className="text-muted-foreground">Price</dt>
      <dd className="tabular-nums">
        {onSale ? <s className="mr-1.5 text-muted-foreground">{formatPriceUsd(price.listPriceMicro)}</s> : null}
        {formatPriceUsd(price.priceMicro)}
      </dd>
      {price.saleEndsAt !== null ? (
        <>
          <dt className="text-muted-foreground">Sale ends</dt>
          <dd>{saleEnds(price.saleEndsAt)}</dd>
        </>
      ) : null}
    </>
  );
}

function GuestDialog({ name, price, loginHref, onClose }: UnlockDialogProps & { loginHref: string; onClose: () => void }) {
  return (
    <ConfirmDialog
      open
      title={`Unlock ${name}`}
      description="Sign in to unlock this character and start chatting."
      confirmLabel="Sign in to unlock"
      onConfirm={() => window.location.assign(loginHref)}
      onCancel={onClose}
    >
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        <PriceRows price={price} />
      </dl>
    </ConfirmDialog>
  );
}

function UnlockDialog({ publicId, name, price: initialPrice, onClose }: UnlockDialogProps & { onClose: () => void }) {
  const [attemptKey] = useState(() => uuid());
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [priceMoved, setPriceMoved] = useState(false);
  const [refused402, setRefused402] = useState(false);
  const [topUp, setTopUp] = useState(false);

  const url = communityCharacterUnlockApi(publicId);
  const { data, error: loadError, isLoading, mutate } = useApiQuery(url, UnlockStateSchema, {
    revalidateOnFocus: false,
  });

  useEffect(() => {
    track("character_unlock_viewed", { publicId, priceMicro: initialPrice.priceMicro });
  }, [publicId, initialPrice.priceMicro]);

  // Already theirs (bought in another tab, or made free meanwhile): the dialog
  // has nothing to sell — its one action is the door the unlock opens.
  const owned = data?.unlocked === true;
  const price = data?.price ?? initialPrice;
  const paid = data?.paidAvailableMicro;
  const short = refused402 || (paid !== undefined && paid < price.priceMicro);
  const amount = formatPriceUsd(price.priceMicro);

  const start = () => window.location.assign(startChatUrl(publicId));

  async function purchase() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setPriceMoved(false);
    try {
      await apiSend(
        "POST",
        url,
        { consent, attemptKey, expectedPriceMicro: price.priceMicro },
        UnlockDoneSchema,
      );
      track("character_unlock_succeeded", { publicId, priceMicro: price.priceMicro });
      start(); // stays busy: the page is leaving
    } catch (err) {
      if (err instanceof ApiError && err.status === 402 && err.code === INSUFFICIENT_CREDIT_CODE) {
        setRefused402(true);
      } else if (err instanceof ApiError && err.status === 409 && err.code === PRICE_CHANGED_CODE) {
        // Nothing was charged. Re-read the price; the box stays as the user left it.
        setPriceMoved(true);
        void mutate();
      } else {
        setError(err instanceof Error ? err.message : "Couldn’t unlock. You were not charged — try again.");
      }
      setBusy(false);
    }
  }

  function onConfirm() {
    if (owned) start();
    else if (short) setTopUp(true);
    else void purchase();
  }

  return (
    <>
      <ConfirmDialog
        open
        size="lg"
        title={`Unlock ${name}`}
        description={
          owned ? "You already have this character." : `${amount}, once, taken from your paid Char balance.`
        }
        confirmLabel={owned ? "Start chat" : short ? "Add funds" : `Unlock for ${amount}`}
        // A balance that failed to load must not block the purchase: the
        // server checks it anyway, and answers 402 if it is short.
        confirmDisabled={!owned && !short && (!consent || isLoading)}
        busy={busy}
        onConfirm={onConfirm}
        onCancel={onClose}
      >
        {owned ? null : (
          <div className="space-y-3 text-sm">
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              <PriceRows price={price} />
              {paid !== undefined ? (
                <>
                  <dt className="text-muted-foreground">Paid balance</dt>
                  <dd className="tabular-nums">{formatPriceUsd(Math.max(0, paid))}</dd>
                  {short ? null : (
                    <>
                      <dt className="text-muted-foreground">Balance after</dt>
                      <dd className="tabular-nums">{formatPriceUsd(paid - price.priceMicro)}</dd>
                    </>
                  )}
                </>
              ) : null}
            </dl>
            {loadError ? (
              <p role="status" className="text-warning">
                Couldn’t load your balance. You can still unlock; you won’t be charged more than {amount}.
              </p>
            ) : null}
            {priceMoved ? (
              <p role="status" className="text-warning">
                The price changed while this was open. You were not charged. Check the price above and confirm again.
              </p>
            ) : null}
            {short ? (
              <p role="status" className="text-warning">
                Your paid balance doesn’t cover {amount}. Promotional credit can’t be used for unlocks. Add funds to
                continue.
              </p>
            ) : null}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="mt-0.5 size-4 shrink-0"
              />
              <span>
                I request immediate access to this character and acknowledge that I thereby lose my 14-day right of
                withdrawal.
              </span>
            </label>
            <p className="text-xs text-muted-foreground">
              {LICENCE_LINE}{" "}
              <Link href="/terms" className="underline underline-offset-2 hover:text-foreground">
                Terms
              </Link>
            </p>
            <p className="text-xs text-muted-foreground">{USAGE_LINE}</p>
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
          void mutate();
          // The credit landed; the consent is still ticked → resume, same key.
          if (consent) void purchase();
        }}
      />
    </>
  );
}
