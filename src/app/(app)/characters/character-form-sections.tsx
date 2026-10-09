"use client";

import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { TokenBadge } from "@/components/token-count";
import { cn, uuid } from "@/lib/utils";
import type { CharacterSampling } from "@/lib/characters/character-card";

/** A labelled form row with an optional live token count and hint. */
export function Field({
  label,
  hint,
  tokens,
  exact = false,
  children,
}: {
  label: string;
  hint?: string;
  /** Optional live token count shown next to the label. */
  tokens?: number | null;
  exact?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="flex items-baseline justify-between gap-2">
        <Label>{label}</Label>
        <TokenBadge tokens={tokens} exact={exact} />
      </span>
      {children}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    // The label is the hit area (it toggles the box): 44px on touch (S6).
    <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-11">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-input bg-background accent-primary"
      />
      <span>{label}</span>
    </label>
  );
}

// Plain-language "creativity" presets → the sampling bundles they map to. Most
// users pick one of these; the Advanced fields below expose the raw values.
const CREATIVITY_PRESETS: Record<
  "focused" | "balanced" | "chaotic",
  { label: string; blurb: string; values: CharacterSampling }
> = {
  focused: {
    label: "Focused",
    blurb: "Stays consistent and in-character. Predictable and coherent.",
    values: { temperature: 0.6, topP: 0.9 },
  },
  balanced: {
    label: "Balanced",
    blurb: "A natural mix of consistency and spontaneity. Good for most characters.",
    values: { temperature: 0.9, topP: 1.0 },
  },
  chaotic: {
    label: "Chaotic",
    blurb: "Wild, surprising, spontaneous — great for eccentric characters; can occasionally wander.",
    values: { temperature: 1.25, topP: 1.0, presencePenalty: 0.2 },
  },
};

/**
 * Per-character creativity (sampling). `sampling` undefined = inherit the user's
 * connection. Toggling on seeds the Balanced preset; toggling off clears. Owns
 * its own advanced-fields disclosure; reports every change via `onChange`.
 */
export function SamplingSection({
  sampling,
  onChange,
}: {
  sampling: CharacterSampling | undefined;
  onChange: (sampling: CharacterSampling | undefined) => void;
}) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const samplingOn = sampling != null;

  function toggle(on: boolean) {
    setShowAdvanced(false);
    onChange(on ? { ...CREATIVITY_PRESETS.balanced.values } : undefined);
  }
  function updateSampling<K extends keyof CharacterSampling>(key: K, value: number) {
    const next: CharacterSampling = { ...(sampling ?? {}) };
    if (Number.isNaN(value)) delete next[key];
    else next[key] = value;
    onChange(next);
  }

  // Which preset (if any) the current values exactly match — for chip highlight.
  const activePreset = (Object.keys(CREATIVITY_PRESETS) as Array<keyof typeof CREATIVITY_PRESETS>).find(
    (k) => {
      const v = CREATIVITY_PRESETS[k].values;
      if (!sampling) return false;
      const keys = Object.keys(v) as Array<keyof CharacterSampling>;
      return keys.length === Object.keys(sampling).length && keys.every((f) => sampling[f] === v[f]);
    }
  );

  return (
    <section className="space-y-4 rounded-xl border bg-card p-6">
      <h2 className="text-lg font-semibold">Creativity & style</h2>
      <p className="text-sm text-muted-foreground">
        How predictable or wild this character’s replies feel. Leave this off to use your own
        default settings for every character.
      </p>

      <Checkbox
        label="Give this character its own creativity settings"
        checked={samplingOn}
        onChange={toggle}
      />

      {samplingOn ? (
        <div className="space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            {(Object.keys(CREATIVITY_PRESETS) as Array<keyof typeof CREATIVITY_PRESETS>).map((k) => {
              const p = CREATIVITY_PRESETS[k];
              const active = activePreset === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => onChange({ ...CREATIVITY_PRESETS[k].values })}
                  aria-pressed={active}
                  className={cn(
                    "flex-1 rounded-lg border px-3 py-2 text-left transition",
                    active ? "border-primary bg-primary/10" : "hover:bg-accent"
                  )}
                >
                  <span className="text-sm font-medium">{p.label}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{p.blurb}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowAdvanced((s) => !s)}
            aria-expanded={showAdvanced}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-2 hover:underline"
          >
            {showAdvanced ? (
              <ChevronDown aria-hidden className="h-4 w-4" />
            ) : (
              <ChevronRight aria-hidden className="h-4 w-4" />
            )}
            {showAdvanced ? "Hide advanced" : "Advanced (fine-tune the exact values)"}
          </button>

          {showAdvanced ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field
                label="Creativity (temperature)"
                hint="0–2. ~0.5 = focused & predictable · ~0.9 = balanced · 1.3+ = wild & surprising (can lose coherence)."
              >
                <Input
                  type="number"
                  step={0.05}
                  min={0}
                  max={2}
                  value={sampling?.temperature ?? ""}
                  onChange={(e) =>
                    updateSampling("temperature", e.target.value === "" ? NaN : Number(e.target.value))
                  }
                  placeholder="e.g. 0.9"
                />
              </Field>
              <Field
                label="Word variety (top_p)"
                hint="0–1. Lower sticks to safe, common words; 1 uses the full vocabulary."
              >
                <Input
                  type="number"
                  step={0.01}
                  min={0}
                  max={1}
                  value={sampling?.topP ?? ""}
                  onChange={(e) =>
                    updateSampling("topP", e.target.value === "" ? NaN : Number(e.target.value))
                  }
                  placeholder="e.g. 1.0"
                />
              </Field>
              <Field
                label="Repetition control (frequency penalty)"
                hint="−2 to 2. Higher discourages repeating the same words and phrases."
              >
                <Input
                  type="number"
                  step={0.05}
                  min={-2}
                  max={2}
                  value={sampling?.frequencyPenalty ?? ""}
                  onChange={(e) =>
                    updateSampling("frequencyPenalty", e.target.value === "" ? NaN : Number(e.target.value))
                  }
                  placeholder="0"
                />
              </Field>
              <Field
                label="Topic freshness (presence penalty)"
                hint="−2 to 2. Higher nudges the character toward new topics and words."
              >
                <Input
                  type="number"
                  step={0.05}
                  min={-2}
                  max={2}
                  value={sampling?.presencePenalty ?? ""}
                  onChange={(e) =>
                    updateSampling("presencePenalty", e.target.value === "" ? NaN : Number(e.target.value))
                  }
                  placeholder="0"
                />
              </Field>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** The optional swipe-able alternate greetings — a dynamic add/remove list. */
export function GreetingsSection({
  greetings,
  onChange,
}: {
  greetings: string[];
  onChange: (greetings: string[]) => void;
}) {
  // Row identity. The wire shape is a bare `string[]` (that's what the card
  // stores), so the keys live here instead: with `key={i}`, removing greeting #1
  // of 3 re-binds every surviving textarea to a DIFFERENT DOM node — focus,
  // cursor position, scroll offset and IME composition all jump a row. Values
  // stay correct (they're controlled), which is why it looks fine until you type.
  const [ids, setIds] = useState<string[]>(() => greetings.map(() => uuid()));
  // Realign when `greetings` is replaced from OUTSIDE (form load, revert) or
  // grown by Add — new rows get fresh ids, surviving rows keep theirs. Removal
  // does NOT come through here: dropping the trailing id would hand the removed
  // row's key to a survivor, which is the exact bug above.
  if (ids.length !== greetings.length) {
    setIds(greetings.map((_, i) => ids[i] ?? uuid()));
  }
  const removeAt = (i: number) => {
    setIds(ids.filter((_, idx) => idx !== i));
    onChange(greetings.filter((_, idx) => idx !== i));
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <Label>Alternate greetings</Label>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Optional swipe-able alternatives to the first message.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onChange([...greetings, ""])}
        >
          + Add greeting
        </Button>
      </div>
      {greetings.length === 0 ? (
        <p className="rounded-md border border-dashed px-4 py-3 text-sm text-muted-foreground">
          No alternate greetings yet.
        </p>
      ) : (
        <div className="space-y-3">
          {greetings.map((greeting, i) => (
            <div key={ids[i] ?? i} className="flex gap-2">
              <Textarea
                value={greeting}
                onChange={(e) => onChange(greetings.map((g, idx) => (idx === i ? e.target.value : g)))}
                placeholder={`Alternate greeting #${i + 1}`}
                rows={3}
                className="flex-1"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => removeAt(i)}
                aria-label={`Remove greeting ${i + 1}`}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
