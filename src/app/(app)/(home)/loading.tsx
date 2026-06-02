import { GridSkeleton } from "@/components/loading-skeletons";

// Home-only loading. Scoped to the (home) route group so the full-width grid
// skeleton applies to the library index and nowhere else — sibling routes have
// their own loading.tsx, so this grid can never leak onto a list/form page.
export default function HomeLoading() {
  return <GridSkeleton />;
}
