"use client";

// The nominee screen: N generated concepts, pick one to expand into the full form.
// Mocked end to end (`creator-mock.ts`).

import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NOMINEE_BATCH, type Nominee } from "@/lib/characters/creator-mock";
import { Stepper } from "./stepper";

export function CreatorNominees({
  nominees,
  loadingCount,
  tags,
  count,
  onCountChange,
  onUse,
  onGenerateMore,
  onEditTags,
  error,
}: {
  nominees: Nominee[];
  /** How many placeholder cards to show while a batch is in flight. */
  loadingCount: number;
  tags: string[];
  count: number;
  onCountChange: (n: number) => void;
  onUse: (nominee: Nominee) => void;
  onGenerateMore: () => void;
  onEditTags: () => void;
  error: string;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-l-4 border-primary/30 border-l-primary bg-primary/[0.06] px-4 py-3">
        <Wand2 className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            {loadingCount
              ? `Generating ${loadingCount} nominees…`
              : `${nominees.length} nominees — pick one, or refine and regenerate`}
          </p>
          <p className="truncate text-sm italic text-muted-foreground">
            {tags.join(" · ") || "no ingredients"}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onEditTags}>
          Edit tags
        </Button>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {nominees.map((n) => (
          <li
            key={n.id}
            className="flex flex-col gap-3 rounded-xl border bg-background/40 p-5 transition hover:border-primary/40"
          >
            <div>
              <p className="text-lg font-semibold leading-tight">{n.name}</p>
              <p className="mt-1 text-sm italic text-muted-foreground">{n.tagline}</p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {tags.slice(0, 3).map((t) => (
                <span
                  key={t}
                  className="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground"
                >
                  {t}
                </span>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => onUse(n)}
              className="mt-auto gap-1.5 border-primary/40 bg-primary/5 text-primary hover:bg-primary/15 hover:text-primary"
            >
              <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
              Use this
            </Button>
          </li>
        ))}
        {Array.from({ length: loadingCount }, (_, i) => (
          <li
            key={`pending-${i}`}
            className="flex min-h-[130px] flex-col justify-center gap-2.5 rounded-xl border border-dashed bg-muted/30 p-5"
            aria-label="Generating a nominee"
          >
            <span className="h-3.5 w-[55%] animate-pulse rounded bg-muted-foreground/25" />
            <span className="h-2 w-[85%] animate-pulse rounded bg-muted-foreground/20 [animation-delay:150ms]" />
            <span className="h-2 w-[70%] animate-pulse rounded bg-muted-foreground/20 [animation-delay:300ms]" />
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loadingCount > 0}
          onClick={onGenerateMore}
        >
          ↻ Generate {count} more
        </Button>
        <Stepper
          value={count}
          min={NOMINEE_BATCH.min}
          max={NOMINEE_BATCH.max}
          onChange={onCountChange}
          label="nominees"
        />
        <span className="text-xs text-muted-foreground">
          {NOMINEE_BATCH.min}–{NOMINEE_BATCH.max} per batch · placeholder concepts, nothing is
          charged
        </span>
      </div>
    </div>
  );
}
