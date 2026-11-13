"use client";

// A passphrase / recovery-key input. The value lives in the caller's state and
// goes nowhere else: type="password" until the user chooses to reveal it, no
// autofill/spellcheck, and nothing here writes it to an attribute, storage,
// analytics or a URL. `ph-no-capture` keeps session replay off the field.

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

export function SecretField({
  label,
  value,
  onChange,
  autoComplete,
  error,
  hint,
  ref,
  describedBy,
  className,
  recovery = false,
  ...rest
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: "new-password" | "current-password" | "off";
  /** Inline error under the field. */
  error?: string | null;
  hint?: React.ReactNode;
  ref?: React.Ref<HTMLInputElement>;
  describedBy?: string;
  className?: string;
  /** A recovery key, not a password: no manager/autofill, uppercase keyboard. */
  recovery?: boolean;
} & Omit<React.ComponentProps<"input">, "value" | "onChange" | "type" | "autoComplete" | "ref" | "className">) {
  const id = React.useId();
  const errorId = `${id}-error`;
  const [shown, setShown] = React.useState(false);
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          {...rest}
          ref={ref}
          id={id}
          type={shown ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={recovery ? "off" : autoComplete}
          autoCapitalize={recovery ? "characters" : "none"}
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={[error ? errorId : null, describedBy].filter(Boolean).join(" ") || undefined}
          className="ph-no-capture pr-11"
        />
        <IconButton
          variant="muted"
          type="button"
          aria-label={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={shown}
          onClick={() => setShown((s) => !s)}
          className="absolute right-1 top-1/2 -translate-y-1/2"
        >
          {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
        </IconButton>
      </div>
      {hint}
      {error ? (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A hidden, read-only username with a FIXED, distinct value, rendered before a
 * passphrase field. Without it a password manager pairs the passphrase with the
 * login's username, overwrites the saved LOGIN password with it, and later
 * autofills the passphrase into the sign-in form (which posts it). With it the
 * manager files the passphrase as a separate credential.
 */
export const PASSPHRASE_USERNAME = "Char private chats";
export function PassphraseUsername() {
  return (
    <input
      type="text"
      name="username"
      autoComplete="username"
      value={PASSPHRASE_USERNAME}
      readOnly
      tabIndex={-1}
      aria-hidden
      className="sr-only"
    />
  );
}
