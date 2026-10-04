import { IdeasIndex } from "./ideas-index";
import { accountDisplayName, requireUserId } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { readSettings } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";

// Auth/18+/onboarding inherited from the (app) layout — no new gating decision.
//
// /ideas — the "Your ideas" shelf as a real page, so every trim of
// a creator URL resolves (…/ideas/<ideaRef>/cast/<memberRef> → …/cast →
// …/<ideaRef> → HERE).
export default async function IdeasIndexPage() {
  const userId = await requireUserId();
  const [personas, accountName, settings] = await Promise.all([
    listPersonas(userId),
    accountDisplayName(userId),
    readSettings(userId),
  ]);
  // {{user}} for each row's sentence — resolved like every other creator page.
  const userName = resolveUserName(
    personas.personas.find((p) => p.id === personas.activeId)?.name,
    accountName,
  );
  // A LIST page (like /chats and /characters), not a creator screen: it wears
  // the list container, not the 760px creator card.
  return (
    <main className="container mx-auto max-w-list py-8">
      <IdeasIndex userName={userName} autoBuild={settings.creatorAutoBuild} />
    </main>
  );
}
