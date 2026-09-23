import { IdeasIndex } from "./ideas-index";
import { CreatorCard, CreatorChrome } from "@/app/(app)/characters/creator-chrome";
import { accountDisplayName, requireUserId } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";

export const dynamic = "force-dynamic";

// Auth/18+/onboarding inherited from the (app) layout — no new gating decision.
//
// /ideas — the "Your ideas" shelf as a real page, so every trim of
// a creator URL resolves (…/ideas/<ideaRef>/cast/<memberRef> → …/cast →
// …/<ideaRef> → HERE).
export default async function IdeasIndexPage() {
  const userId = await requireUserId();
  const [personas, accountName] = await Promise.all([listPersonas(userId), accountDisplayName(userId)]);
  // {{user}} for each row's sentence — resolved like every other creator page.
  const userName = resolveUserName(
    personas.personas.find((p) => p.id === personas.activeId)?.name,
    accountName,
  );
  return (
    <CreatorChrome>
      <CreatorCard>
        <IdeasIndex userName={userName} />
      </CreatorCard>
    </CreatorChrome>
  );
}
