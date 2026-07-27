import { DiscoverSkeleton } from "@/components/loading-skeletons";

// Home-only loading, scoped to the nested (discover) group so the skeleton
// applies to the public landing at `/` and nowhere else. Load-bearing scoping:
// a loading.tsx at the (public) level would wrap /u/[handle] too, and ANY
// Suspense boundary above that page makes Next stream — flushing HTTP 200
// before the page's notFound() can turn an unknown handle into a real 404
// (streaming metadata means even generateMetadata can't fix the status).
// Public content pages must stay boundary-free above the lookup.
export default function HomeLoading() {
  return <DiscoverSkeleton />;
}
