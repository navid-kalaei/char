import { getSession } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";
import { readSettings } from "@/lib/settings/settings";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { resolveIdeaRef } from "@/lib/characters/creator-store";
import { CreatorCast } from "@/app/(app)/ideas/creator-cast";
import { CreatorChrome } from "@/app/(app)/characters/creator-chrome";

export const dynamic = "force-dynamic";

// Auth/18+/onboarding inherited from the (app) layout — no new gating decision.
// The unknown-idea 404 and the signed-out backstop live in ./layout.tsx, above
// the loading.tsx skeleton (a navigation thrown under it would stream a 200).
//
// /ideas/[ideaRef]/cast — the idea's whole cast, and the creator's
// FINISH LINE: every member is one card that grows in place from writing to
// the full Ready card. Landing here is always a CLICK (the Build tap, a link);
// nothing navigates to or from this page on a poll.
export default async function CastPage(props: { params: Promise<{ ideaRef: string }> }) {
  const ideaRef = decodeURIComponent((await props.params).ideaRef);
  // Who is looking — resolved HERE, on the server, the way every other mount of
  // the publish flow does it. The Ready cards need two facts about them: the
  // identity a publish is attributed to, and the ACTIVE PERSONA's name, because
  // the first message is shown in real chat treatment and the chat room
  // substitutes {{user}} with exactly that (chat-room.tsx).
  const session = await getSession();
  // The layout already proved both; these guards only narrow the types.
  // ponytail: resolveIdeaRef runs twice (layout + page) — one indexed lookup;
  // React.cache it if it ever shows up in a trace.
  if (!session?.user) return null;
  const [resolved, personas, settings] = await Promise.all([
    resolveIdeaRef(session.user.id, ideaRef),
    listPersonas(session.user.id),
    readSettings(session.user.id),
  ]);
  if (!resolved) return null;
  const viewer = {
    name: session.user.name || "You",
    handle: session.user.handle ?? null,
    personaName: resolveUserName(
      personas.personas.find((p) => p.id === personas.activeId)?.name,
      session.user.name,
    ),
  };
  return (
    <CreatorChrome wide>
      <CreatorCast ideaRef={resolved.shortId} viewer={viewer} autoBuild={settings.creatorAutoBuild} />
    </CreatorChrome>
  );
}
