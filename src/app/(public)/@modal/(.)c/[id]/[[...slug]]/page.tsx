import { RouteModal } from "@/components/community/route-modal";
import {
  CharacterProfile,
  type PageProps,
} from "@/app/(public)/c/[id]/[[...slug]]/character-profile";

/**
 * The character sheet as an OVERLAY over the browse grid (Discover, `/t/[tag]`,
 * `/u/[handle]` — everything in the (public) group). Next's intercepting-route
 * convention: a SOFT navigation to `/c/[id]/…` from inside (public) renders this
 * in the layout's `modal` slot instead of swapping the page, so the grid keeps
 * its scroll position and Esc / back / backdrop return to it. A hard load of the
 * same URL is the real page (`c/[id]/[[...slug]]/page.tsx`) — same component,
 * shell around it.
 *
 * Gates: this renders INSIDE `(public)/layout.tsx`, so the 18+ lockout and the
 * onboarding gate apply exactly as they do to the page (route-group trap).
 */

export const dynamic = "force-dynamic";

export default function CharacterOverlay(props: PageProps) {
  return (
    <RouteModal label="Character">
      <CharacterProfile {...props} presentation="overlay" />
    </RouteModal>
  );
}
