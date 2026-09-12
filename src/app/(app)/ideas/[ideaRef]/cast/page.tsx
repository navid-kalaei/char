import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import { redirect } from "next/navigation";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { resolveIdeaRef } from "@/lib/characters/creator-store";
import { CreatorCast } from "../../creator-cast";
import { CreatorChrome } from "@/app/(app)/characters/creator-chrome";

export const dynamic = "force-dynamic";

// Auth/18+/onboarding inherited from the (app) layout — no new gating decision.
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
  if (!session?.user) redirect("/login");
  const resolved = await resolveIdeaRef(session.user.id, ideaRef);
  if (!resolved) notFound();
  const personas = await listPersonas(session.user.id);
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
      <CreatorCast ideaRef={resolved.shortId} viewer={viewer} />
    </CreatorChrome>
  );
}
