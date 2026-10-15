import { apiSend } from "@/lib/api-client";
import { momentActionApi } from "@/lib/api-urls";
import type { MomentAction, MomentKey } from "@/lib/moments/keys";

/**
 * The client's ONE way to report an ask's fate to the server
 * (docs/features/celebrations.md §Server-owned moments): "shown" when the card
 * actually shows, "dismissed" on No thanks, "clicked" on Join — and "clicked"
 * from EVERY other signed-in Discord surface (nav icon, footer, nudge,
 * showcase), because any click on the invite answers the ask.
 *
 * Fire-and-forget, never awaited: a stamp is never an error surface and must
 * never delay the click it rides on. `keys.test.ts` lets a key literal appear
 * only inside a `stampMoment(…)` call.
 */
export function stampMoment(key: MomentKey, action: MomentAction): void {
  if (!signedIn) return;
  void apiSend("POST", momentActionApi(key), { action }).catch(() => undefined);
}

// Guest surfaces (Discover's showcase, the /start attribution, the guest nav)
// mount the same Discord links; the one <Moments/> mount reports whether a
// session exists so they never fire a 401 POST.
let signedIn = false;
export function setMomentsSignedIn(value: boolean): void {
  signedIn = value;
}
