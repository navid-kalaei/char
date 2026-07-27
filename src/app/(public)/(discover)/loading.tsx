import { DiscoverSkeleton } from "@/components/loading-skeletons";

// Home-only loading. Scoped to the (public) route group so the Discover
// skeleton (hero + themed rows) applies to the public landing at `/` and
// nowhere else — the (app) group is a sibling with its own loading.tsx.
export default function HomeLoading() {
  return <DiscoverSkeleton />;
}
