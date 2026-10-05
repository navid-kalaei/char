// A leaf page with no notFound()/redirect() under it, so a route-level
// skeleton is safe here (see characters/(index)/loading.tsx for when it isn't).
import { ColumnSkeleton } from "@/components/loading-skeletons";

export default function InboxLoading() {
  return <ColumnSkeleton width="max-w-list" rows={6} />;
}
