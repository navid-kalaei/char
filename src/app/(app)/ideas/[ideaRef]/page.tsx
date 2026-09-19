import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { resolveIdeaRef } from "@/lib/characters/creator-store";
import { CreatorSuggestions } from "../creator-suggestions";
import { CreatorChrome } from "@/app/(app)/characters/creator-chrome";

export const dynamic = "force-dynamic";

// Auth/18+/onboarding inherited from the (app) layout — no new gating decision.
//
// /ideas/[ideaRef] — ONE idea: its nominees, deal / pick / build.
// The ref is the humane short id, resolved server-side and userId-scoped, so a
// foreign or unknown ref is a REAL 404, not a client error state.
//
// The WIDE surface (like the cast page): a hand of 4–8 cards, each a
// paragraph, needs three columns and its own sticky bar — a 760px card boxed
// the deck into a two-column wall.
export default async function IdeaPage(props: { params: Promise<{ ideaRef: string }> }) {
  const ideaRef = decodeURIComponent((await props.params).ideaRef);
  const userId = await requireUserId();
  const resolved = await resolveIdeaRef(userId, ideaRef);
  if (!resolved) notFound();
  return (
    <CreatorChrome wide>
      <CreatorSuggestions ideaRef={resolved.shortId} />
    </CreatorChrome>
  );
}
