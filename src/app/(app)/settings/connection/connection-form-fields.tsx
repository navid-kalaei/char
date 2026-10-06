import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ProviderField } from "@/lib/connection/providers";
import type { TestState } from "@/lib/connection/connection-types";

/** The test/probe status chip shown next to the "Test connection" button. */
export function StatusPill({ test }: { test: TestState }) {
  if (test.kind === "idle") return null;
  if (test.kind === "testing") {
    return <span className="text-sm text-muted-foreground">Reaching the provider…</span>;
  }
  if (test.kind === "ok") {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-success/40 bg-success/10 px-3 py-1 text-sm text-success">
        ✓ Connected{test.listed ? ` — ${test.count} models` : " — credentials valid"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-destructive/40 bg-destructive/10 px-3 py-1 text-sm text-destructive">
      ✕ {test.message}
    </span>
  );
}

export function ProviderFieldInput({
  field,
  value,
  onChange,
  placeholderOverride,
}: {
  field: ProviderField;
  value: string;
  onChange: (v: string) => void;
  placeholderOverride?: string;
}) {
  return (
    <Field label={field.label}>
      {field.type === "textarea" ? (
        <Textarea
          value={value}
          rows={3}
          placeholder={placeholderOverride ?? field.placeholder}
          // YAML, keys and ids: never capitalise or "correct" them.
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input
          type={field.type === "password" ? "password" : "text"}
          value={value}
          placeholder={placeholderOverride ?? field.placeholder}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          inputMode={field.inputMode}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {field.help ? <span className="text-xs text-muted-foreground">{field.help}</span> : null}
    </Field>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <Label>{label}</Label>
      {children}
    </label>
  );
}

export function NumberField({
  label,
  value,
  onChange,
  step,
  min,
  max,
  hint,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  hint?: string;
}) {
  return (
    <Field label={label}>
      <Input
        type="number"
        // A whole, non-negative number gets the plain number pad. Decimals and
        // negatives keep type="number"'s own keyboard: the iOS pads have no
        // minus key, and in a comma locale the decimal pad types "," which a
        // number field throws away.
        inputMode={min !== undefined && min >= 0 && Number.isInteger(step ?? 1) ? "numeric" : undefined}
        step={step}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </Field>
  );
}
