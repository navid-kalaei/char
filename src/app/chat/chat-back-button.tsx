"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

/**
 * Back affordance for the chat screen. A chat can be opened from Discover, the
 * library, the Chats list, or the history rail, so the old hardcoded
 * "← My characters → /library" lied about both where you came from and where
 * you'd land — Discover is the common entry point, especially for new users.
 *
 * This returns to wherever you actually came from (router.back), and only when
 * the chat was opened cold — a pasted URL or fresh tab with no in-app history —
 * falls back to Discover, the app's home.
 */
export function ChatBackButton() {
  const router = useRouter();

  function handleBack() {
    // history.length > 1 means there's a prior entry to step back to; a cold
    // open (pasted link, new tab) has length 1, so send those home instead.
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      router.push("/");
    }
  }

  return (
    <Button variant="ghost" size="sm" onClick={handleBack}>
      ← Back
    </Button>
  );
}
