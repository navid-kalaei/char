"use client";

// The studio's model picker (Prompt 8) — display NAME + hint tag + price, and
// nothing else. No provider names, no checkpoints, no render params: the roster
// the client receives (`PublicImageModel`) physically cannot leak them, so this
// component can't accidentally start showing one.
//
// ponytail: one responsive radio-card list instead of the wireframe's separate
// desktop list + mobile bottom sheet. The roster is ONE model today and the cards
// stack fine on a phone; build the sheet when the roster is long enough that
// scrolling it costs something.

import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { usdFromMicro } from "@/components/images/price";
import type { PublicImageModel } from "@/lib/validators";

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
      <legend className="mb-2 text-sm font-medium">Model</legend>
      <div className="grid gap-2 sm:grid-cols-2">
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
                "flex min-h-11 items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors",
                "disabled:cursor-not-allowed disabled:opacity-60",
                selected
                  ? "border-primary/60 bg-primary/[0.06]"
                  : "border-border hover:border-primary/30 hover:bg-muted/40",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{m.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{m.hintTag}</span>
              </span>
              <span className="shrink-0 text-sm font-medium tabular-nums">
                {usdFromMicro(m.priceMicroPerImage)}
              </span>
              <Check
                className={cn("h-4 w-4 shrink-0 text-primary", selected ? "" : "invisible")}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * The modal's collapsed form (wireframe §04): the default model as one line, with
 * "Change" re-opening the full picker. Same data, same component file — the
 * modal is "the studio's components at modal scale, not a separate design".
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
    <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
      <span className="min-w-0 flex-1 truncate">
        <span className="font-semibold">{model.name}</span>
        <span className="text-muted-foreground"> · {usdFromMicro(model.priceMicroPerImage)}</span>
      </span>
      <Button type="button" variant="ghost" size="sm" onClick={onChange} disabled={disabled}>
        Change
      </Button>
    </div>
  );
}
