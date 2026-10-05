// Shared navigation skeletons. The app has two page shapes, so a single
// loading fallback can't fit both: the library/archive are full-width card
// grids, while chats/personas/lorebooks/connection/settings are a narrow
// stacked column (lists and forms). Each route's loading.tsx picks the matching
// one so the skeleton reflows into the real page instead of jumping layout.
import { Page } from "@/components/page";
import { cn } from "@/lib/utils";

/** Full-width poster grid — matches the home library and the archive. */
export function GridSkeleton() {
  return (
    <Page width="full" aria-busy="true" aria-label="Loading">
      <div className="mb-8 space-y-2">
        <div className="h-8 w-48 animate-pulse rounded-md bg-muted" />
        <div className="h-4 w-72 animate-pulse rounded bg-muted/70" />
      </div>
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {Array.from({ length: 10 }).map((_, i) => (
          <li key={i} className="overflow-hidden rounded-xl border bg-card/40">
            <div className="aspect-3/4 w-full animate-pulse bg-muted" />
            <div className="space-y-2 p-4">
              <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-muted/70" />
            </div>
          </li>
        ))}
      </ul>
    </Page>
  );
}

/**
 * Discover landing — resume row, sticky toolbar, then one grid led by the 2×2
 * spotlight. Mirrors the real `/` layout so the skeleton reflows into the page
 * instead of jumping.
 */
export function DiscoverSkeleton() {
  return (
    <Page width="full" className="space-y-8 sm:py-6" aria-busy="true" aria-label="Loading">
      <div className="space-y-2">
        <div className="h-4 w-28 animate-pulse rounded bg-muted/70" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-[72px] animate-pulse rounded-xl border bg-muted/50" />
          ))}
        </div>
      </div>
      <div className="border-y py-3">
        <div className="h-10 w-full animate-pulse rounded-md bg-muted" />
      </div>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 xl:grid-cols-6">
        {Array.from({ length: 17 }).map((_, i) => (
          <li
            key={i}
            className={cn(
              "animate-pulse rounded-xl bg-muted",
              i === 0 ? "col-span-2 row-span-2 max-sm:aspect-[4/3]" : "aspect-3/4"
            )}
          />
        ))}
      </ul>
    </Page>
  );
}

/**
 * Stacked column — matches the list and form pages. `width` is the page's
 * own `<Page width>` (so the skeleton reflows into the page instead of
 * jumping) and `rows` the number of placeholder blocks.
 */
export function ColumnSkeleton({
  width = "3xl",
  rows = 5,
}: {
  width?: React.ComponentProps<typeof Page>["width"];
  rows?: number;
}) {
  return (
    <Page width={width} aria-busy="true" aria-label="Loading">
      <div className="mb-5 space-y-2 border-b pb-4 sm:mb-8 sm:pb-6">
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
    </Page>
  );
}
