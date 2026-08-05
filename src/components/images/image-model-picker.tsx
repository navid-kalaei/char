"use client";

// The studio's model picker (Prompt 8 §01) — display NAME + hint tag + price, and
// nothing else. No provider names, no checkpoints, no render params: the roster
// the client receives (`PublicImageModel`) physically cannot leak them, so this
// component can't accidentally start showing one.
//
// ponytail: one responsive radio-card list instead of the wireframe's separate
// desktop list + mobile bottom sheet — now capped in height and scrolled inside
// itself, because an 18-model roster otherwise pushes the modal's own chrome off
// screen. Build the bottom sheet / search field if the roster outgrows a scroll.

import { cn } from "@/lib/utils";
import { usdFromMicro } from "@/components/images/price";
import type { PublicImageModel } from "@/lib/validators";

/** §01's uppercase field label (the doc's `.lbl`), shared with the studio so the
 *  two columns' labels can't drift apart. */
export const FIELD_LABEL = "text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground";

export function ImageModelPicker({
  models,
  value,
  onChange,
  disabled = false,
}: {
  models: PublicImageModel[];
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className={cn("mb-2.5", FIELD_LABEL)}>Model</legend>
      <div className="flex max-h-[min(52vh,24rem)] flex-col gap-2.5 overflow-y-auto overscroll-contain pr-1">
        {models.map((m) => {
          const selected = m.id === value;
          return (
            <button
              key={m.id}
              type="button"
              // A radio group in every way that matters to assistive tech, without
              // hand-rolling roving tabindex over native inputs.
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(m.id)}
              className={cn(
                // shrink-0: rows are flex items in the scrolling column — without
                // it a long roster COMPRESSES every row to min-h and the hint-tag
                // line collapses to 0px instead of the list scrolling.
                "flex min-h-11 shrink-0 flex-col gap-1 rounded-md border px-3 py-2.5 text-left transition-colors",
                "disabled:cursor-not-allowed disabled:opacity-60",
                selected
                  ? "border-primary/55 bg-primary/[0.08]"
                  : "border-border bg-card/60 hover:border-primary/30 hover:bg-muted/40",
              )}
            >
              <span className="flex items-center gap-2">
                {/* The doc's filled radio dot: a thick ring collapses the centre,
                    so one element is both the ring and the mark. */}
                <span
                  aria-hidden
                  className={cn(
                    "size-3.5 shrink-0 rounded-full border-[1.5px] border-muted-foreground/50",
                    selected && "border-[4.5px] border-primary",
                  )}
                />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-[13.5px] font-semibold",
                    selected ? "text-foreground" : "text-foreground/85",
                  )}
                >
                  {m.name}
                </span>
                {/* Money is green (README §Color semantics) — but only on the model
                    you are actually about to be charged for. "/ image" because a
                    bare figure beside a name doesn't say what it buys. */}
                <span
                  className={cn(
                    "shrink-0 font-mono text-[11px] tabular-nums",
                    selected ? "text-success" : "text-muted-foreground",
                  )}
                >
                  {usdFromMicro(m.priceMicroPerImage)}
                  <span className="opacity-70"> / image</span>
                </span>
              </span>
              <span className="truncate pl-[22px] font-mono text-[10.5px] text-muted-foreground">
                {m.hintTag}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * The modal's collapsed form (§04): the default model as one line, with "Change"
 * re-opening the full picker. Same data, same component file — the modal is "the
 * studio's components at modal scale, not a separate design".
 */
export function CollapsedImageModel({
  model,
  onChange,
  disabled = false,
}: {
  model: PublicImageModel;
  onChange: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-3 py-2.5 text-sm">
      <span className={cn("shrink-0", FIELD_LABEL)}>Model</span>
      <span className="min-w-0 flex-1 truncate">
        <span className="text-xs font-semibold">{model.name}</span>
        <span className="font-mono text-[10px] text-muted-foreground">
          {" · "}
          <span className="text-success">{usdFromMicro(model.priceMicroPerImage)}</span>
        </span>
      </span>
      <button
        type="button"
        onClick={onChange}
        disabled={disabled}
        className="shrink-0 text-[10.5px] font-medium text-primary underline-offset-4 hover:underline disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:px-2"
      >
        Change
      </button>
    </div>
  );
}
