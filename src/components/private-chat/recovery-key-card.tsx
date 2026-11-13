"use client";

// The recovery key, shown ONCE (setup step 2 and "issue a new recovery key").
// The key is rendered as text in a `ph-no-capture` container and is never put in
// an attribute; Copy writes it to the clipboard and Download saves a small .txt
// from an in-memory Blob — neither sends it anywhere. The "I saved this"
// checkbox is the caller's gate: nothing is stored on the server until it is on.

import * as React from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/utils";

export const RECOVERY_KEY_FILENAME = "char-recovery-key.txt";

function downloadKey(recoveryKey: string): void {
  const blob = new Blob(
    [
      "Char private chats — recovery key\n\n",
      `${recoveryKey}\n\n`,
      "Char cannot see, reset or recover this key. Keep it somewhere only you can reach.\n",
    ],
    { type: "text/plain" },
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = RECOVERY_KEY_FILENAME;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function RecoveryKeyCard({
  recoveryKey,
  saved,
  onSavedChange,
}: {
  recoveryKey: string;
  saved: boolean;
  onSavedChange: (saved: boolean) => void;
}) {
  const [copied, setCopied] = React.useState<"idle" | "copied" | "blocked">("idle");
  const timer = React.useRef<number | null>(null);
  React.useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const checkboxId = React.useId();
  return (
    <div className="ph-no-capture space-y-4">
      <div className="rounded-lg border border-warning/40 bg-warning/10 p-4">
        <p className="text-sm font-medium">Your recovery key</p>
        <p className="mt-1 text-xs text-muted-foreground">
          This is the only other way to open your private chats if you forget your passphrase. It is
          shown once. Char cannot recover it.
        </p>
        <p
          data-testid="recovery-key"
          // The key is random per run: the visual mask hides it (tests/visual/mask.css).
          data-visual="volatile"
          className="mt-3 flex flex-wrap gap-x-3 gap-y-1 font-mono text-lg tracking-wider"
        >
          {recoveryKey.split("-").map((group, i) => (
            <span key={i}>{group}</span>
          ))}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void copyText(recoveryKey).then((ok) => {
                setCopied(ok ? "copied" : "blocked");
                if (timer.current !== null) window.clearTimeout(timer.current);
                timer.current = window.setTimeout(() => setCopied("idle"), 2000);
              });
            }}
          >
            {copied === "copied" ? "Copied ✓" : "Copy"}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => downloadKey(recoveryKey)}>
            <Download className="mr-1.5 size-4" aria-hidden />
            Download
          </Button>
          <span aria-live="polite" className="text-xs text-muted-foreground">
            {copied === "blocked" ? "Couldn’t copy — select the key and copy it by hand." : ""}
          </span>
        </div>
      </div>
      <label htmlFor={checkboxId} className="flex items-start gap-2 text-sm">
        <input
          id={checkboxId}
          type="checkbox"
          checked={saved}
          onChange={(e) => onSavedChange(e.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-primary"
        />
        <span>I saved this. Char cannot recover it.</span>
      </label>
    </div>
  );
}
