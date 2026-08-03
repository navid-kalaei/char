"use client";

// The composer's settings pills, shared by the image studio and the chat's image
// mode (entry points 2a: "settings are the studio's pills").
//
// ONE source for all three (fragility rule 3): the remembered count key, the
// stepper, and the priced model chip. The chat bar is meant to BE the studio's
// row at a smaller scale — including the same remembered count — so neither
// surface may keep a private copy of any of it.

import { useCallback } from "react";
import { useLocalStorage } from "usehooks-ts";
import { usdFromMicro } from "@/components/images/price";
import type { PublicImageModel } from "@/lib/validators";

/** The count stepper's last value. Untrusted like every stored value (rule 4)
 *  and validated by RANGE, so a garbage entry falls back to the default instead
 *  of buying 0 or 400 images. */
const LAST_COUNT_KEY = "char.image.count";
export const COUNT_MIN = 1;
export const COUNT_MAX = 10;
const COUNT_DEFAULT = 2;

export function clampCount(raw: unknown): number {
  const n = typeof raw === "number" ? Math.round(raw) : NaN;
  if (!Number.isFinite(n)) return COUNT_DEFAULT;
  return Math.min(COUNT_MAX, Math.max(COUNT_MIN, n));
}

/** "How many images one press buys", remembered across surfaces and sessions. */
export function useImageCount(): [number, (delta: number) => void] {
  const [stored, setStored] = useLocalStorage<number>(LAST_COUNT_KEY, COUNT_DEFAULT, {
    initializeWithValue: false,
  });
  const bump = useCallback(
    (delta: number) => setStored((c) => clampCount(clampCount(c) + delta)),
    [setStored],
  );
  return [clampCount(stored), bump];
}

/** The composer's settings-row chip (model, stepper cells). */
export const SETTINGS_CHIP =
  "inline-flex h-9 flex-none items-center gap-1 rounded-full border bg-card px-4 text-xs font-medium text-foreground/85 transition-colors hover:border-primary/30 max-sm:h-8 max-sm:px-3";

export function ImageCountStepper({
  count,
  onBump,
}: {
  count: number;
  onBump: (delta: number) => void;
}) {
  return (
    <div className="inline-flex h-9 flex-none items-stretch divide-x overflow-hidden rounded-full border bg-card max-sm:h-8">
      <button
        type="button"
        aria-label="Fewer images"
        disabled={count <= COUNT_MIN}
        onClick={() => onBump(-1)}
        className="px-3 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
      >
        −
      </button>
      <span className="flex items-center px-3 text-xs font-semibold">
        {`${count} image${count > 1 ? "s" : ""}`}
      </span>
      <button
        type="button"
        aria-label="More images"
        disabled={count >= COUNT_MAX}
        onClick={() => onBump(1)}
        className="px-3 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
      >
        +
      </button>
    </div>
  );
}

/** The model chip — and one of exactly TWO places money speaks on these
 *  surfaces (the other is the amber shortfall banner). Quiet, green. */
export function ImageModelChip({
  model,
  onClick,
}: {
  model: PublicImageModel;
  onClick: () => void;
}) {
  const price = usdFromMicro(model.priceMicroPerImage);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Model: ${model.name}, ${price} per image — change`}
      className={SETTINGS_CHIP}
    >
      <span className="max-w-[140px] truncate">{model.name}</span>
      <span aria-hidden>·</span>
      <span className="font-mono text-success">{price}</span>
      <span aria-hidden className="text-muted-foreground">
        ▾
      </span>
    </button>
  );
}
