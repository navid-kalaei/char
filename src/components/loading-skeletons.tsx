// Shared navigation skeletons. The app has two page shapes, so a single
// loading fallback can't fit both: the library/archive are full-width card
// grids, while chats/personas/lorebooks/connection/settings are a narrow
// stacked column (lists and forms). Each route's loading.tsx picks the matching
// one so the skeleton reflows into the real page instead of jumping layout.
import { cn } from "@/lib/utils";

/** Full-width poster grid — matches the home library and the archive. */
export function GridSkeleton() {
  return (
    <main className="container mx-auto py-8" aria-busy="true" aria-label="Loading">
      <div className="mb-8 space-y-2">
        <div className="h-8 w-48 animate-pulse rounded-md bg-muted" />
        <div className="h-4 w-72 animate-pulse rounded bg-muted/70" />
      </div>
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {Array.from({ length: 10 }).map((_, i) => (
          <li key={i} className="overflow-hidden rounded-xl border bg-card/40">
            <div className="aspect-[3/4] w-full animate-pulse bg-muted" />
            <div className="space-y-2 p-4">
              <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-muted/70" />
            </div>
          </li>
        ))}
      </ul>
    </main>
  );
}

/** One horizontal shelf of poster placeholders — matches a DiscoverRow. */
function RowSkeleton() {
  return (
    <div className="space-y-3">
      <div className="h-5 w-40 animate-pulse rounded bg-muted" />
      <div className="flex gap-4 overflow-hidden">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="w-40 shrink-0 sm:w-44">
            <div className="overflow-hidden rounded-xl border bg-card/40">
              <div className="aspect-[3/4] w-full animate-pulse bg-muted" />
              <div className="space-y-2 p-3">
                <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
                <div className="h-3 w-1/2 animate-pulse rounded bg-muted/70" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Discover landing — a hero spotlight over themed rows. Mirrors the real
 * `/` layout so the skeleton reflows into the page instead of jumping.
 */
export function DiscoverSkeleton() {
  return (
    <main className="container mx-auto space-y-10 py-8" aria-busy="true" aria-label="Loading">
      <div className="space-y-2">
        <div className="h-8 w-48 animate-pulse rounded-md bg-muted" />
        <div className="h-4 w-72 animate-pulse rounded bg-muted/70" />
      </div>
      <div className="aspect-[16/10] w-full animate-pulse rounded-2xl border bg-muted md:aspect-[5/2]" />
      <RowSkeleton />
      <RowSkeleton />
    </main>
  );
}

/**
 * Narrow stacked column — matches the list and form pages. `width` mirrors the
 * page's own max-width (3xl for chats/settings/connection, 4xl for the rest)
 * and `rows` the number of placeholder blocks.
 */
export function ColumnSkeleton({
  width = "max-w-3xl",
  rows = 5,
}: {
  width?: "max-w-3xl" | "max-w-4xl";
  rows?: number;
}) {
  return (
    <main
      className={cn("container mx-auto py-10", width)}
      aria-busy="true"
      aria-label="Loading"
    >
      <div className="mb-8 space-y-2 border-b pb-6">
        <div className="h-8 w-56 animate-pulse rounded-md bg-muted" />
        <div className="h-4 w-80 max-w-full animate-pulse rounded bg-muted/70" />
      </div>
      <div className="space-y-4">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="h-20 w-full animate-pulse rounded-xl border bg-card/40"
          />
        ))}
      </div>
    </main>
  );
}
