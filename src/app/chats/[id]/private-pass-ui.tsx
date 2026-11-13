"use client";

// The pass's presence inside a private room: a grace banner above the
// messages, and — once the pass is lapsed — a panel that REPLACES the composer
// (the credit notice's style). Reading, export and delete are untouched; every
// write control is the caller's to hide via `lapsed`. An ACTIVE pass with an
// empty wallet is not this module's business: that is the existing "out of
// credit" notice, never "expired". No chat text or character name in here.

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TopUpSheet } from "@/components/studio/top-up-sheet";
import { daysLeft, usePass } from "@/components/private-chat/pass-client";
import { PassPurchaseDialog } from "@/components/private-chat/pass-purchase-dialog";
import { PRIVATE_PASS_LAPSED_CODE } from "@/lib/privacy/pass-schema";
import { CopyToNormalDialog } from "./copy-to-normal-dialog";

export const LAPSED_REASON = "Renew Private to continue this chat.";

export function GraceBanner({ graceEnd, onAddFunds }: { graceEnd: number | null; onAddFunds: () => void }) {
  const [now] = useState(() => Date.now());
  const days = graceEnd === null ? null : daysLeft(graceEnd, now);
  return (
    <div
      role="status"
      data-testid="pass-grace-banner"
      className="mx-4 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-xs text-warning"
    >
      <span>
        Your Private renewal didn’t go through
        {days === null ? "." : `. ${days} ${days === 1 ? "day" : "days"} left before this chat becomes read-only.`}
      </span>
      <button
        type="button"
        onClick={onAddFunds}
        className="font-medium text-primary underline-offset-2 hover:underline"
      >
        Add funds
      </button>
    </div>
  );
}

export function LapsedPanel({
  onRenew,
  onCopy,
  readState = "ready",
  onRetry,
}: {
  onRenew: () => void;
  onCopy?: () => void;
  /** The pass read behind Renew: a failed one says so next to the button,
   *  which stays usable (it re-reads). */
  readState?: "ready" | "loading" | "failed";
  onRetry?: () => void;
}) {
  return (
    <div
      data-testid="pass-lapsed-panel"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-3 text-sm"
    >
      <span className="text-warning">Private has ended. You can still read this chat; renew to continue it.</span>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={onRenew}>
          Renew Private
        </Button>
        {onCopy ? (
          <Button type="button" size="sm" variant="outline" onClick={onCopy}>
            Copy to a normal chat
          </Button>
        ) : null}
      </div>
      {readState === "failed" ? (
        <p role="alert" className="basis-full text-xs text-destructive">
          Couldn’t load your pass.{" "}
          <button type="button" onClick={onRetry} className="font-medium underline-offset-2 hover:underline">
            Retry
          </button>
        </p>
      ) : readState === "loading" ? (
        <p role="status" className="basis-full text-xs text-muted-foreground">
          Loading your pass…
        </p>
      ) : null}
    </div>
  );
}

/**
 * `error`: the room's current send error — a 403 `private_pass_lapsed`
 * from any write flips the room to lapsed inline (sticky until the pass reads
 * active again). Inert for a normal chat.
 */
export function usePrivatePass({
  isPrivate,
  error,
  chatRef,
  characterRef,
}: {
  isPrivate: boolean;
  error: { code?: string } | null | undefined;
  chatRef: string;
  characterRef: string;
}) {
  const [buying, setBuying] = useState(false);
  // Read in a private room, or when a purchase was asked for (a NORMAL chat's
  // "Make private" → Renew has no room-level read otherwise).
  const { data: view, error: readError, mutate } = usePass(isPrivate || buying);
  const [lapsedSeen, setLapsedSeen] = useState(false);
  // The refusal a purchase already answered must not re-flip the room.
  const [handled, setHandled] = useState<object | null>(null);
  const [topUp, setTopUp] = useState(false);
  const [copying, setCopying] = useState(false);

  const lapsedError = isPrivate && error?.code === PRIVATE_PASS_LAPSED_CODE ? error : null;
  if (lapsedError && lapsedError !== handled && !lapsedSeen) setLapsedSeen(true);
  // The server's refusal outranks a stale read; a purchase clears it.
  const lapsed = isPrivate && (view?.state === "lapsed" || lapsedSeen);

  const graceBanner =
    isPrivate && view?.state === "grace" ? (
      <GraceBanner graceEnd={view.graceEnd} onAddFunds={() => setTopUp(true)} />
    ) : null;
  const readState = view ? "ready" : readError ? "failed" : "loading";
  const openRenew = () => {
    setBuying(true);
    if (!view) void mutate(); // re-read; the button never dies on a failed load
  };
  const lapsedPanel = lapsed ? (
    <LapsedPanel
      onRenew={openRenew}
      onCopy={() => setCopying(true)}
      readState={buying ? readState : "ready"}
      onRetry={() => void mutate()}
    />
  ) : null;

  const dialogs = (
    <>
      {buying && view ? (
        <PassPurchaseDialog
          open
          view={view}
          onClose={() => setBuying(false)}
          onPurchased={(next) => {
            setLapsedSeen(false);
            setHandled(lapsedError);
            void mutate(next, { revalidate: false });
          }}
          onRefresh={() => void mutate()}
        />
      ) : null}
      {/* No lapsed panel to carry the failure (a normal chat's Make private):
          say it here, the button is the retry. */}
      <ConfirmDialog
        open={buying && !view && Boolean(readError) && !lapsed}
        title="Couldn’t load your pass"
        description="That doesn’t mean you don’t have one."
        confirmLabel="Retry"
        onConfirm={() => void mutate()}
        onCancel={() => setBuying(false)}
      />
      {isPrivate ? (
      <>
      <TopUpSheet
        open={topUp}
        tierPriceMicro={null}
        hasQueuedTurn={false}
        onClose={() => setTopUp(false)}
        // A top-up in grace renews by itself: re-read the pass.
        onPaid={() => {
          setTopUp(false);
          void mutate();
        }}
      />
      <CopyToNormalDialog open={copying} chatRef={chatRef} characterRef={characterRef} onClose={() => setCopying(false)} />
      </>
      ) : null}
    </>
  );

  return { lapsed, graceBanner, lapsedPanel, dialogs, openRenew };
}
