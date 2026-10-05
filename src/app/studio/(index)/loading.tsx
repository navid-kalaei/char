// The studio HOME only — the `(index)` group keeps this boundary off
// `/studio/<characterRef>`, which redirects (see characters/(index)/loading.tsx).
import { GridSkeleton } from "@/components/loading-skeletons";

export default function StudioHomeLoading() {
  return <GridSkeleton />;
}
