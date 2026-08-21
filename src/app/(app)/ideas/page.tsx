import { IdeasIndex } from "./ideas-index";
import { CreatorCard, CreatorChrome } from "@/app/(app)/characters/creator-chrome";

export const dynamic = "force-dynamic";

// Auth/18+/onboarding inherited from the (app) layout — no new gating decision.
//
// /ideas — the "Your ideas" shelf as a real page, so every trim of
// a creator URL resolves (…/ideas/<ideaRef>/cast/<memberRef> → …/cast →
// …/<ideaRef> → HERE).
export default function IdeasIndexPage() {
  return (
    <CreatorChrome>
      <CreatorCard>
        <IdeasIndex />
      </CreatorCard>
    </CreatorChrome>
  );
}
