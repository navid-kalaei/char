"use client";

// A centred in-page panel (not a dialog) shown where private content needs the
// keys: lock icon, one line, the unlock form. No props — it loads the record
// itself. The parent decides what replaces it once key-session reports unlocked.

import { Lock } from "lucide-react";
import { UnlockForm } from "@/components/private-chat/unlock-form";

export function PrivateLockPanel() {
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col items-center gap-4 py-10 text-center">
      <Lock className="size-8 text-muted-foreground" aria-hidden />
      <p className="text-sm text-muted-foreground">
        Enter your passphrase to open your private chats on this device.
      </p>
      <div className="ph-no-capture w-full text-left">
        <UnlockForm />
      </div>
    </div>
  );
}
