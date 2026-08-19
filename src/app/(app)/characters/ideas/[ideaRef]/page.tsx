import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { resolveIdeaRef } from "@/lib/characters/creator-store";
import { CreatorSuggestions } from "../../new/creator-suggestions";
import { CreatorCard, CreatorChrome } from "../../creator-chrome";

export const dynamic = "force-dynamic";

// Auth/18+/onboarding inherited from the (app) layout — no new gating decision.
//
// /characters/ideas/[ideaRef] — ONE idea: its nominees, deal / pick / build.
// The ref is the humane short id, resolved server-side and userId-scoped, so a
// foreign or unknown ref is a REAL 404, not a client error state.
export default async function IdeaPage(props: { params: Promise<{ ideaRef: string }> }) {
  const ideaRef = decodeURIComponent((await props.params).ideaRef);
  const userId = await requireUserId();
  const resolved = await resolveIdeaRef(userId, ideaRef);
  if (!resolved) notFound();
  return (
    <CreatorChrome>
      <CreatorCard>
        <CreatorSuggestions ideaRef={resolved.shortId} />
      </CreatorCard>
    </CreatorChrome>
  );
}
