"use client";

// "Run this once the private keys are open" — the same two doors private-start
// uses (not enrolled → the passphrase setup page; locked → the unlock dialog),
// for actions that are not a chat start (make private, copy out, publish).
// A failed enrolment check goes to `onError`, shown next to the control.

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { privateSetupUrl } from "@/lib/app-urls";
import { usePrivateKeys } from "@/lib/private-chat/key-session";
import { fetchUserCrypto } from "@/lib/private-chat/user-crypto-client";
import { PrivateUnlockDialog } from "@/components/private-chat/unlock-dialog";

export const UNLOCK_CHECK_FAILED = "Couldn’t check your private chat setup. Try again.";

export function useEnsureUnlocked(): {
  run: (action: () => void, onError: (message: string) => void) => Promise<void>;
  dialog: React.ReactNode;
} {
  const router = useRouter();
  const { status } = usePrivateKeys();
  const [asking, setAsking] = useState(false);
  const waiting = useRef<(() => void) | null>(null);

  async function run(action: () => void, onError: (message: string) => void) {
    if (status === "unlocked") return action();
    const load = await fetchUserCrypto();
    if (!load.ok) return onError(UNLOCK_CHECK_FAILED);
    if (!load.record) {
      router.push(privateSetupUrl(`${window.location.pathname}${window.location.search}`));
      return;
    }
    waiting.current = action;
    setAsking(true);
  }

  const dialog = (
    <PrivateUnlockDialog
      open={asking}
      onClose={() => {
        waiting.current = null;
        setAsking(false);
      }}
      onUnlocked={() => {
        const next = waiting.current;
        waiting.current = null;
        setAsking(false);
        next?.();
      }}
    />
  );
  return { run, dialog };
}
