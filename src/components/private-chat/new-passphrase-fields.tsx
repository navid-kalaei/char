"use client";

// New passphrase + confirmation with the strength meter — shared by the setup
// page and the change form so the rule (minimum enforced, mismatch inline)
// cannot drift. `useNewPassphrase` owns the derived validity; the fields are
// controlled by the caller.

import { scorePassphrase } from "@/lib/private-chat/passphrase-strength";
import { SecretField } from "@/components/private-chat/secret-field";
import { cn } from "@/lib/utils";

const METER_LABEL = ["Too weak", "Weak", "Fair", "Good", "Strong"] as const;
const SEGMENTS = 4;

export function newPassphraseState(passphrase: string, confirm: string) {
  const strength = scorePassphrase(passphrase);
  const mismatch = confirm.length > 0 && confirm !== passphrase;
  return { strength, mismatch, valid: strength.acceptable && confirm === passphrase };
}

export function NewPassphraseFields({
  passphrase,
  confirm,
  onPassphrase,
  onConfirm,
  passphraseLabel = "Passphrase",
}: {
  passphrase: string;
  confirm: string;
  onPassphrase: (v: string) => void;
  onConfirm: (v: string) => void;
  passphraseLabel?: string;
}) {
  const { strength, mismatch } = newPassphraseState(passphrase, confirm);
  const filled = passphrase ? Math.min(strength.score, SEGMENTS) : 0;
  return (
    <>
      <SecretField
        label={passphraseLabel}
        value={passphrase}
        onChange={onPassphrase}
        autoComplete="new-password"
        hint={
          passphrase ? (
            <div aria-live="polite" className="space-y-1">
              <div className="flex gap-1" aria-hidden>
                {Array.from({ length: SEGMENTS }, (_, i) => (
                  <span
                    key={i}
                    className={cn(
                      "h-1.5 flex-1 rounded-full",
                      i < filled
                        ? strength.acceptable
                          ? "bg-primary"
                          : "bg-warning"
                        : "bg-muted",
                    )}
                  />
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{METER_LABEL[strength.score]}.</span>{" "}
                {strength.hint}
              </p>
            </div>
          ) : null
        }
      />
      <SecretField
        label="Confirm passphrase"
        value={confirm}
        onChange={onConfirm}
        autoComplete="new-password"
        error={mismatch ? "The two passphrases don’t match." : null}
      />
    </>
  );
}
