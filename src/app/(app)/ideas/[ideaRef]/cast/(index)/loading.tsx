import { CreatorChrome } from "@/app/(app)/characters/creator-chrome";
import { CastPageSkeleton } from "@/app/(app)/ideas/portrait-painting";

// The cast page's first paint (audit §3.5) — the same header + Ready-card
// geometry the page lands in, never a bare "Loading…".
export default function CastLoading() {
  return (
    <CreatorChrome wide>
      <CastPageSkeleton />
    </CreatorChrome>
  );
}
