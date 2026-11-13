"use client";

import * as React from "react";
import { signOut } from "@/lib/auth/client";
import { clearOnSignOut } from "@/lib/private-chat/key-session";
import { Button } from "@/components/ui/button";

/**
 * The exit page's actions. "Leave" also signs the blocked account out (best
 * effort) so the browser doesn't keep a locked-out session around, then
 * navigates to the configurable safe-exit URL.
 */
export function ExitActions({ safeExitUrl }: { safeExitUrl: string }) {
  const [busy, setBusy] = React.useState(false);

  async function leave() {
    if (busy) return;
    setBusy(true);
    try {
      await clearOnSignOut().catch(() => {});
      await signOut();
    } catch {
      // Best effort — leaving matters more than the sign-out round-trip.
    }
    window.location.replace(safeExitUrl);
  }

  async function signOutOnly() {
    if (busy) return;
    setBusy(true);
    try {
      await clearOnSignOut().catch(() => {});
      await signOut();
      window.location.assign("/login");
    } catch {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Button type="button" variant="outline" onClick={signOutOnly} disabled={busy}>
        Sign out
      </Button>
      <Button type="button" onClick={leave} disabled={busy}>
        Leave
      </Button>
    </div>
  );
}
