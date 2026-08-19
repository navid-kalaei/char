import { CreatorSpark } from "./creator-spark";
import { CreatorCard, CreatorChrome } from "../creator-chrome";

export const dynamic = "force-dynamic";

// Auth, the 18+ lockout and the onboarding gate are all inherited from the (app)
// route group's layout — this page adds no route group, so it introduces no new
// gating decision. See docs/architecture/auth.md §13.
//
// SPARK — the creation entry. One box, one priced button; submitting navigates
// to the idea's own page (/characters/ideas/<ideaRef>). `?from=<ideaRef>`
// prefills the box with an existing idea's sentence ("edit idea" — a modifier
// of Spark, so a query param is the right shape). The blank full editor lives
// at /characters/new/blank; the shelf lives at /characters/ideas.
export default async function NewCharacterPage(props: {
  searchParams: Promise<{ from?: string }>;
}) {
  const { from } = await props.searchParams;
  return (
    <CreatorChrome>
      <CreatorCard>
        <CreatorSpark editRef={from ?? null} />
      </CreatorCard>
    </CreatorChrome>
  );
}
