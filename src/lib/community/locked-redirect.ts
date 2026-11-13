// Client half of the paid-character paywall: what a door's caller does with a
// 402 `character_locked`. Every locked door (clone, remix, fork) answers with
// the same body (`characterLockedResponse`, character-unlocks.ts), so every
// caller resolves it the same way — the character page with the unlock dialog
// open, the ONE purchase surface. Pure and client-safe.

import { z } from "zod";
import { ApiError } from "@/lib/api-client";
import { CHARACTER_LOCKED_CODE } from "@/lib/community/character-pricing";

// The body is a wire boundary (rule 4). A same-origin PATH only: the server
// builds it, but a redirect target is never trusted by shape alone.
const LockedBodySchema = z.object({ unlockUrl: z.string().regex(/^\/(?!\/)/) });

/** If `err` is the locked refusal, navigate to the unlock dialog and return
 *  true (the caller stops — the page is leaving). Otherwise false. */
export function goUnlockIfLocked(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.code !== CHARACTER_LOCKED_CODE) return false;
  const parsed = LockedBodySchema.safeParse(err.body);
  if (!parsed.success) return false;
  window.location.assign(parsed.data.unlockUrl);
  return true;
}
