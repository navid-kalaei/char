import { ACCOUNT_SETTINGS_PATH, BILLING_PATH, isChatRoom, isMyImagePage, isStudioSession } from "@/lib/app-urls";
import { isCharacterPage } from "@/lib/community/urls";

/**
 * A FOCUSED route: the user is inside something that owns their attention — a
 * chat room, a studio session, the private image viewer, a character page or
 * overlay, the account page (its delete-account dialog) or the wallet (its
 * in-sheet checkout). The attention slot (`components/moments/moments-store.ts`)
 * holds every moment while the pathname is focused and shows it on the next
 * calm page. Pure; one predicate per surface, each pinned by `routes.test.ts`.
 *
 * ponytail: route-based. A dialog that opens on a calm page (Remix, report) is
 * not covered; the by-construction version is "hold while a MODAL layer is
 * registered in lib/hooks/dialog-stack" — add it the day a card lands over one.
 */
export function isFocusedRoute(pathname: string | null | undefined): boolean {
  return (
    isChatRoom(pathname) ||
    isStudioSession(pathname) ||
    isMyImagePage(pathname) ||
    isCharacterPage(pathname) ||
    pathname === ACCOUNT_SETTINGS_PATH ||
    pathname === BILLING_PATH
  );
}
