import { CreatorSpark } from "../../creator-spark";
import { CreatorCard, CreatorChrome } from "@/app/(app)/characters/creator-chrome";
import { requireUserId } from "@/lib/auth/current-user";
import { readSettings } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";

// SPARK, re-opened on an existing idea's sentence — the "edit idea" door
// (UI URL scheme §14). It was `/characters/new?from=<ideaRef>`: the idea's
// identity riding a query param on a different resource's page, which §11.1
// forbids. As a child of the idea it names, the hierarchy says what it is and
// the delete-segment chain still lands on /ideas/<ideaRef>.
//
// The ref is NOT resolved here: CreatorSpark seeds the box from the ideas shelf
// it already reads, and an unknown ref simply seeds empty — the same forgiving
// posture the query param had. Gates are the (app) group's, unchanged.
export default async function EditIdeaSparkPage(props: {
  params: Promise<{ ideaRef: string }>;
}) {
  const { ideaRef } = await props.params;
  const settings = await readSettings(await requireUserId());
  return (
    <CreatorChrome>
      <CreatorCard>
        <CreatorSpark editRef={decodeURIComponent(ideaRef)} autoBuild={settings.creatorAutoBuild} />
      </CreatorCard>
    </CreatorChrome>
  );
}
