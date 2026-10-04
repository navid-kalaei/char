import { notFound } from "next/navigation";
import { accountDisplayName, requireUserId } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { resolveIdeaRef } from "@/lib/characters/creator-store";
import { readSettings } from "@/lib/settings/settings";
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
  const [resolved, personas, accountName, settings] = await Promise.all([
    resolveIdeaRef(userId, ideaRef),
    listPersonas(userId),
    accountDisplayName(userId),
    readSettings(userId),
  ]);
  if (!resolved) notFound();
  // {{user}} for the idea's sentence — resolved HERE like every other creator
  // page (persona → account name), never defaulted on the client.
  const userName = resolveUserName(
    personas.personas.find((p) => p.id === personas.activeId)?.name,
    accountName,
  );
  return (
    <CreatorChrome wide>
      <CreatorSuggestions ideaRef={resolved.shortId} userName={userName} autoBuild={settings.creatorAutoBuild} />
    </CreatorChrome>
  );
}
