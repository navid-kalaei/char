"use client";

// The in-studio top-up sheet — a bottom sheet over the dimmed thread, never a
// checkout page (the PAY step is still hosted Stripe Checkout in this slice;
// the sheet returns the browser here via returnPath so the queued turn's
// firing is visible the moment the webhook credits). Three dollar packs +
// a custom amount; yield estimates speak in images, not dollars-per-token.

import { useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { apiSend, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const PACKS = [5, 12, 30] as const;
const PRESELECTED = 12;
const MIN_USD = 2;

export function TopUpSheet({
  open,
  onClose,
  /** µUSD per image at the user's current quality tier (yield estimates). */
  tierPriceMicro,
  /** True when a queued prompt is waiting — the CTA says "generate now". */
  hasQueuedTurn,
}: {
  open: boolean;
  onClose: () => void;
  tierPriceMicro: number | null;
  hasQueuedTurn: boolean;
}) {
  const pathname = usePathname();
  const [selected, setSelected] = useState<number>(PRESELECTED);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const customUsd = custom.trim() === "" ? null : Number(custom);
  const amountUsd =
    customUsd != null && Number.isFinite(customUsd) && customUsd > 0 ? customUsd : selected;
  const amountValid = amountUsd >= MIN_USD;

  const estimate = useMemo(() => {
    if (tierPriceMicro == null || tierPriceMicro <= 0) return null;
    return Math.floor((amountUsd * 1_000_000) / tierPriceMicro);
  }, [amountUsd, tierPriceMicro]);

  const yieldFor = (usd: number) =>
    tierPriceMicro != null && tierPriceMicro > 0
      ? `~${Math.floor((usd * 1_000_000) / tierPriceMicro)} images`
      : null;

  async function pay() {
    if (!amountValid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = await apiSend<{ url?: string; error?: string }>(
        "POST",
        "/api/billing/topup/create",
        { amountUsd, provider: "stripe", returnPath: pathname ?? "/studio" },
      );
      if (!data.url) {
        setError(data.error ?? "Couldn't start the payment.");
        setBusy(false);
        return;
      }
      window.location.href = data.url; // hosted Checkout; returns here
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't start the payment.");
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Add credit">
      <div className="flex flex-col gap-2.5">
        <div className="grid grid-cols-3 gap-2">
          {PACKS.map((usd) => {
            const active = custom.trim() === "" && selected === usd;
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
                {usd === PRESELECTED ? (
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
            min={MIN_USD}
            step="1"
            inputMode="decimal"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder={`${MIN_USD} or more`}
            aria-label="Custom amount in dollars"
            className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
          />
          {customUsd != null && estimate != null && amountValid ? (
            <span className="text-[11px] text-muted-foreground">~{estimate} images</span>
          ) : null}
        </label>

        {!amountValid ? (
          <p className="text-xs text-warning">Minimum top-up is ${MIN_USD}.</p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}

        <Button
          type="button"
          onClick={() => void pay()}
          disabled={!amountValid || busy}
          className="min-h-11 w-full"
        >
          {busy
            ? "Opening checkout…"
            : `Pay $${amountUsd}${hasQueuedTurn ? " — generate now" : ""}`}
        </Button>
        <p className="text-center text-[11px] text-success">
          Failed generations are never charged.
        </p>
      </div>
    </Modal>
  );
}
