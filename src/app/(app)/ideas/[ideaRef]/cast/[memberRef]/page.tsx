import { notFound } from "next/navigation";
import { accountDisplayName, requireUserId } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { resolveCastMember } from "@/lib/characters/creator-store";
import { CreatorBuildPanel } from "../../../creator-build-panel";
import { CreatorChrome } from "@/app/(app)/characters/creator-chrome";

export const dynamic = "force-dynamic";

// Auth/18+/onboarding inherited from the (app) layout — no new gating decision.
//
// /ideas/[ideaRef]/cast/[memberRef] — one cast member's SHEET (the
// workbench). Both refs are resolved together, userId-scoped: a member that
// doesn't belong to this idea is the SAME 404 as an unknown one (the
// canonical-URL rule — one address per resource, and never a redirect that
// would leak where the member really lives).
export default async function CastMemberPage(props: {
  params: Promise<{ ideaRef: string; memberRef: string }>;
}) {
  const { ideaRef, memberRef } = await props.params;
  const userId = await requireUserId();
  const member = await resolveCastMember(
    userId,
    decodeURIComponent(ideaRef),
    decodeURIComponent(memberRef),
  );
  if (!member) notFound();
  // {{user}} for the sheet's prose (audit B8) — resolved HERE, the same way the
  // cast page and the chat room do it, never defaulted on the client.
  const [personas, accountName] = await Promise.all([
    listPersonas(userId),
    accountDisplayName(userId),
  ]);
  const userName = resolveUserName(
    personas.personas.find((p) => p.id === personas.activeId)?.name,
    accountName,
  );
  return (
    <CreatorChrome wide>
      {/* `key` pins the remount guarantee: use-build-sheet's stashes and abort
          sets must never leak across members when navigating between two refs
          in the same dynamic segment. */}
      <CreatorBuildPanel
        key={member.shortId}
        ideaRef={decodeURIComponent(ideaRef)}
        memberRef={member.shortId}
        userName={userName}
      />
    </CreatorChrome>
  );
}
