import { RouteModal } from "@/components/community/route-modal";
import {
  CharacterProfile,
  resolveCard,
  resolveCharacter,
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

export default async function CharacterOverlay(props: PageProps) {
  // The dialog is announced by the character's name (audit F15). Both resolvers
  // are `cache()`d, so CharacterProfile's own calls reuse these rows — no extra
  // query. Anything that isn't a live card (archived, tombstoned, missing) keeps
  // the generic label; CharacterProfile owns the 404 / stub for those.
  const { id } = await props.params;
  const row = await resolveCharacter(id);
  const character =
    row && !row.archived && row.removedKind === null ? await resolveCard(row) : null;
  return (
    <RouteModal label={character?.name ?? "Character"}>
      <CharacterProfile {...props} presentation="overlay" />
    </RouteModal>
  );
}
