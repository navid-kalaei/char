import { CreatorSpark } from "../creator-spark";
import { CreatorCard, CreatorChrome } from "@/app/(app)/characters/creator-chrome";
import { accountDisplayName, requireUserId } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";

export const dynamic = "force-dynamic";

// Auth, the 18+ lockout and the onboarding gate are all inherited from the (app)
// route group's layout — this page adds no route group, so it introduces no new
// gating decision. See docs/architecture/auth.md §13.
//
// SPARK — the creation entry. One box, one priced button; submitting navigates
// to the idea's own page (/ideas/<ideaRef>). It lived at `/characters/new` until
// the URL redesign, which was the wrong collection: the spark creates an IDEA,
// not a character (§13). Re-opening an EXISTING idea's sentence is the sibling
// route /ideas/<ideaRef>/spark — it used to be `?from=<ideaRef>` here, which put
// identity in a query (§11.1). The blank full editor lives at /characters/new;
// the shelf lives at /ideas.
export default async function NewIdeaPage() {
  // {{user}} for the "Try:" chips (other accounts' sentences carry it) —
  // resolved like every other creator page.
  const userId = await requireUserId();
  const [personas, accountName] = await Promise.all([listPersonas(userId), accountDisplayName(userId)]);
  const userName = resolveUserName(
    personas.personas.find((p) => p.id === personas.activeId)?.name,
    accountName,
  );
  return (
    <CreatorChrome>
      <CreatorCard>
        <CreatorSpark editRef={null} userName={userName} />
      </CreatorCard>
    </CreatorChrome>
  );
}
