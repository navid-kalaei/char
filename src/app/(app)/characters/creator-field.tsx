"use client";

// One generated field in the creator's review screen, laid out the way the design
// specifies: label, inline wand pill and status on one row; the wand's result panel
// directly beneath; then the textarea.
//
// The wand keeps our non-destructive contract (the field is untouched until Accept)
// rather than the design's write-straight-into-the-textarea behaviour — that
// preview is what the Accept/Regenerate/Edit outcome instrumentation records, and
// it's the difference between a bad generation being reviewable and it having
// already eaten the user's draft.

import { Textarea } from "@/components/ui/textarea";
import { TokenBadge } from "@/components/token-count";
import { useGenerateWand } from "@/components/generate-wand";
import {
  fieldWandHint,
  type CharacterFieldDef,
} from "@/lib/characters/character-fields";
import type { CharacterCardInput } from "@/lib/characters/character-card";

export function CreatorField({
  field,
  form,
  tokens,
  exact,
  busy,
  pending,
  onChange,
  onGeneratingChange,
}: {
  field: CharacterFieldDef;
  form: CharacterCardInput;
  tokens: number | null;
  exact: boolean;
  /** This field's own wand is generating — hold it non-editable (U5). */
  busy: boolean;
  /** A whole-character generation hasn't reached this field yet — show a skeleton. */
  pending: boolean;
  onChange: (value: string) => void;
  onGeneratingChange: (generating: boolean) => void;
}) {
  const { trigger, panel } = useGenerateWand({
    task: field.task,
    label: field.wandLabel(form),
    variables: field.variables(form),
    onAccept: onChange,
    onGeneratingChange,
    disabledHint: fieldWandHint(field, form),
    variant: "inline",
  });

  const id = `field-${field.key}`;

  return (
    <div className="space-y-1.5" aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <label htmlFor={id} className="text-sm font-medium">
          {field.label}
        </label>
        {pending ? (
          <span className="text-xs text-muted-foreground">writing…</span>
        ) : (
          trigger
        )}
        <span className="ml-auto">
          <TokenBadge tokens={tokens} exact={exact} />
        </span>
      </div>

      {panel}

      {pending ? (
        <div
          className="flex flex-col justify-center gap-2 rounded-lg border border-dashed bg-muted/30 px-4"
          style={{ minHeight: `${field.rows * 1.5 + 1.5}rem` }}
          aria-label={`Generating ${field.label}`}
        >
          <span className="h-2 w-[78%] animate-pulse rounded bg-muted-foreground/25" />
          <span className="h-2 w-[52%] animate-pulse rounded bg-muted-foreground/20 [animation-delay:200ms]" />
        </div>
      ) : (
        <Textarea
          id={id}
          value={form[field.key]}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder}
          rows={field.rows}
          className={field.mono ? "font-mono sm:text-xs" : undefined}
          readOnly={busy}
        />
      )}

      <p className="text-xs text-muted-foreground">{field.hint}</p>
    </div>
  );
}
