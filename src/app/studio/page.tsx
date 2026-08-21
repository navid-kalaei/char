// /studio — the entry point, and it ALWAYS renders (hi-fi v3 §04): "Who are we
// creating today?" + search + the 3-recents cast row + the generable community
// grid, with a "jump back in" card on top for a returning user.
//
// It used to redirect a returning user straight into their last session, which
// made the only browse surface in the studio unreachable for exactly the people
// with the most characters, and broke "a URL renders the same page" — the same
// address showed the home to one visitor and a chat room to another (UI URL
// scheme §15.9). Resume is now an affordance, not routing.

import { requireUserId } from "@/lib/auth/current-user";
import { getLastStudioPointer } from "@/lib/studio/sessions";
import {
  loadCommunityCharacters,
  loadPickerCharacters,
} from "@/app/studio/[characterRef]/load-studio";
import { StudioHome } from "@/components/studio/studio-home";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudioHomePage() {
  const userId = await requireUserId();
  const [last, characters, community] = await Promise.all([
    getLastStudioPointer(userId),
    loadPickerCharacters(userId),
    loadCommunityCharacters(userId),
  ]);

  // The resume card's face comes from the picker list this page already loads —
  // the pointer carries only refs, and a second query for one name would be a
  // second thing to keep in sync. A pointer whose character is no longer in the
  // list (deleted, archived) simply yields no card rather than a broken one.
  const resumeCharacter = last
    ? (characters.find((c) => c.ref === last.characterShortId) ?? null)
    : null;
  const resume =
    last && resumeCharacter
      ? {
          characterRef: last.characterShortId,
          sessionRef: last.sessionShortId,
          name: resumeCharacter.name,
          avatarPath: resumeCharacter.avatarPath,
        }
      : null;

  return <StudioHome characters={characters} community={community} resume={resume} />;
}
