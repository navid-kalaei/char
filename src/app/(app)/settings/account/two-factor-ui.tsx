"use client";

import * as React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";

/** Shared card chrome for the 2FA section, matching the other settings sections. */
export const TWO_FACTOR_SECTION = "space-y-3 rounded-xl border bg-card p-6";

/** Re-auth password field. Rendered only for accounts that have a password. */
export function PasswordField({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="twofa-password">Your password</Label>
      <Input
        id="twofa-password"
        name="current-password"
        type="password"
        autoComplete="current-password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/**
 * The one-time backup codes, shown immediately after they're generated (enroll
 * or regenerate). Owns only its transient "Copied" UI state.
 */
export function BackupCodesPanel({ codes }: { codes: string[] }) {
  const [copied, setCopied] = React.useState(false);
  if (codes.length === 0) return null;
  return (
    <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
      <p className="text-sm font-medium">Save your backup codes</p>
      <p className="text-xs text-muted-foreground">
        Each code works once if you lose access to your authenticator and email.
        Store them somewhere safe — they won&apos;t be shown again.
      </p>
      <ul className="grid grid-cols-2 gap-1 font-mono text-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-live="polite"
        onClick={() => {
          const clip = navigator.clipboard?.writeText(codes.join("\n"));
          if (!clip) return; // clipboard unavailable (insecure context) — codes are still visible
          void clip.then(
            () => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            },
            () => {},
          );
        }}
      >
        {copied ? "Copied ✓" : "Copy codes"}
      </Button>
    </div>
  );
}

/** Inline form-level error line. */
export function ErrorLine({ children }: { children: string | null }) {
  return children ? <p className="text-sm text-destructive">{children}</p> : null;
}
