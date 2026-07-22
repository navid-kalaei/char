"use client";

// The design's "Build with AI" panel — the new entry point to the create flow.
//
// Two paths out of one button, exactly as designed: with a description it generates
// ONE character straight into the review form; with only ingredient tags it
// generates N nominees to choose between. Both are MOCKED (`creator-mock.ts`).
//
// The panel sits ABOVE the blank form, which stays reachable — "or start from the
// blank form ↓" is the design's own escape hatch, and it's what a user who doesn't
// want AI involved needs.

import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { NOMINEE_BATCH } from "@/lib/characters/creator-mock";
import { TagChipEditor } from "./tag-chips";
import { Stepper } from "./stepper";

export function CreatorLanding({
  description,
  onDescriptionChange,
  tags,
  onTagsChange,
  nomineeCount,
  onNomineeCountChange,
  busy,
  error,
  onGenerate,
}: {
  description: string;
  onDescriptionChange: (v: string) => void;
  tags: string[];
  onTagsChange: (t: string[]) => void;
  nomineeCount: number;
  onNomineeCountChange: (n: number) => void;
  busy: boolean;
  error: string;
  onGenerate: () => void;
}) {
  const hasDescription = description.trim().length > 0;

  return (
    <section className="mb-6 rounded-2xl border border-primary/30 bg-primary/[0.04] p-5 sm:p-6">
      <h2 className="mb-3 flex items-center gap-2 text-lg font-bold">
        <Wand2 className="h-4 w-4 text-primary" aria-hidden="true" />
        Build with AI
      </h2>

      <Textarea
        value={description}
        onChange={(e) => onDescriptionChange(e.target.value)}
        placeholder="Describe the character you want… e.g. “a cynical noir detective in 1940s LA who secretly writes poetry”"
        rows={3}
        aria-label="Describe the character you want"
        className="mb-4"
      />

      <div className="mb-2 flex flex-wrap items-baseline gap-2">
        <span className="text-sm font-semibold">Add ingredients</span>
        <span className="text-xs text-muted-foreground">
          optional — works with or without a description · doubles as the character&apos;s tags
        </span>
      </div>
      <TagChipEditor tags={tags} onChange={onTagsChange} compact />

      <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4">
        <Button type="button" onClick={onGenerate} disabled={busy} className="gap-2">
          <Wand2 className="h-4 w-4" aria-hidden="true" />
          {busy
            ? "Generating…"
            : hasDescription
              ? "Generate character"
              : `Generate ${nomineeCount} nominees`}
        </Button>

        {/* The stepper only applies to the nominee path — with a description there is
            exactly one character to generate. */}
        {!hasDescription ? (
          <Stepper
            value={nomineeCount}
            min={NOMINEE_BATCH.min}
            max={NOMINEE_BATCH.max}
            onChange={onNomineeCountChange}
            label="nominees"
          />
        ) : null}

        <span className="text-xs text-muted-foreground">
          {hasDescription
            ? "fills the form below — nothing is saved until you create"
            : `${NOMINEE_BATCH.min}–${NOMINEE_BATCH.max} concepts to choose from`}
        </span>

        <span className="ml-auto text-xs text-muted-foreground">
          or start from the blank form ↓
        </span>
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
