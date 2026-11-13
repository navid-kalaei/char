"use client";

import { useEffect } from "react";
import { bindOwner } from "@/lib/private-chat/key-session";

/**
 * THE one owner bind of the private-chat key session (key-session.ts header):
 * mounted once by `AppShell`, which every signed-in AND guest page renders, with
 * the server session's user id (null for a guest). Until it runs, the key
 * session stays "unknown" and never reads as unlocked; a bind to a different
 * user — or to nobody — drops any key held for someone else.
 */
export function BindKeyOwner({ userId }: { userId: string | null }) {
  useEffect(() => bindOwner(userId), [userId]);
  return null;
}
