import { GridSkeleton } from "@/components/loading-skeletons";

// Home-only loading. Scoped to the (public) route group so the full-width grid
// skeleton applies to the public landing at `/` and nowhere else — the (app)
// group is a sibling with its own loading.tsx, so this grid never leaks onto a
// list/form page.
export default function HomeLoading() {
  return <GridSkeleton />;
}
