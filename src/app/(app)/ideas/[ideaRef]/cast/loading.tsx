import { ColumnSkeleton } from "@/components/loading-skeletons";

// The cast + sheet surfaces are the wide (1000px) creator screens.
export default function CastLoading() {
  return <ColumnSkeleton width="max-w-4xl" rows={6} />;
}
