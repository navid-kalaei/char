"use client";

// The ⚙ pill — the ONLY settings surface in the studio. Quality tier +
// images-per-turn, persisted per user via PUT /api/settings (the server reads
// them on every turn; the client never sends them per-send). Never a price,
// never a model name; the footer link is where money lives. Amber tint = the
// low-balance signal (the pill, not a number).

import { useState } from "react";
import { Settings } from "lucide-react";
import { apiSend } from "@/lib/api-client";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { SETTINGS_API } from "@/lib/api-urls";

const QUALITIES = [
  { value: "standard", label: "Standard", hint: "fast drafts" },
  { value: "ultra", label: "Ultra", hint: "best detail · slower" },
] as const;
const COUNTS = [1, 2, 4] as const;

export function StudioSettingsPill({
  quality,
  imagesPerTurn,
  onChange,
  low,
}: {
  quality: "standard" | "ultra";
  imagesPerTurn: number;
  onChange: (next: { quality: "standard" | "ultra"; imagesPerTurn: 1 | 2 | 4 }) => void;
  /** ~2 images left at the current tier — tint the pill amber. */
  low: boolean;
}) {
  const [open, setOpen] = useState(false);
  useEscapeToClose(open, () => setOpen(false));

  function apply(next: { quality?: "standard" | "ultra"; imagesPerTurn?: 1 | 2 | 4 }) {
    const merged = {
      quality: next.quality ?? quality,
      imagesPerTurn: (next.imagesPerTurn ?? imagesPerTurn) as 1 | 2 | 4,
    };
    onChange(merged); // optimistic — the server re-reads on every turn anyway
    void apiSend("PUT", SETTINGS_API, {
      studioQuality: merged.quality,
      studioImagesPerTurn: merged.imagesPerTurn,
    }).catch(() => {
      // A failed save self-heals on the next page load (server is the truth).
    });
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Studio settings"
        className={cn(
          "flex min-h-9 min-w-9 items-center justify-center rounded-lg border bg-card p-2 transition-colors hover:bg-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11",
          low && "border-warning/60 text-warning",
        )}
      >
        <Settings className="h-4 w-4" aria-hidden />
      </button>
      {open ? (
        <>
          <div className="fixed inset-0 z-40 max-lg:bg-black/60" onClick={() => setOpen(false)} aria-hidden />
          <div
            className={cn(
              "z-50 bg-card p-3 text-sm shadow-lg",
              "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:rounded-t-2xl max-lg:border-t max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
              "lg:absolute lg:right-0 lg:top-full lg:mt-1 lg:w-72 lg:rounded-xl lg:border",
            )}
          >
            <fieldset>
              <legend className="mb-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                Quality
              </legend>
              <div className="flex flex-col gap-1">
                {QUALITIES.map((q) => (
                  <label
                    key={q.value}
                    className={cn(
                      "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2",
                      quality === q.value ? "border-primary/60 bg-primary/10" : "hover:bg-accent/50",
                    )}
                  >
                    <input
                      type="radio"
                      name="studio-quality"
                      checked={quality === q.value}
                      onChange={() => apply({ quality: q.value })}
                    />
                    <span className="text-[13px] font-medium">{q.label}</span>
                    <span className="text-xs text-muted-foreground">— {q.hint}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="mt-3">
              <legend className="mb-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                Images per turn
              </legend>
              <div className="flex gap-1.5" role="radiogroup" aria-label="Images per turn">
                {COUNTS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    role="radio"
                    aria-checked={imagesPerTurn === n}
                    onClick={() => apply({ imagesPerTurn: n })}
                    className={cn(
                      "min-h-11 flex-1 rounded-lg border text-sm font-semibold transition-colors",
                      imagesPerTurn === n ? "border-primary/60 bg-primary/10" : "hover:bg-accent/50",
                    )}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </fieldset>
            <p className="mt-3 border-t pt-2.5 text-[11px] text-muted-foreground">
              cost per image depends on quality ·{" "}
              <Link href="/settings/billing" className="text-primary hover:underline">
                wallet &amp; top up
              </Link>
            </p>
          </div>
        </>
      ) : null}
    </div>
  );
}
