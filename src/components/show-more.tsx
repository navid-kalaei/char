import { Button } from "@/components/ui/button";

/**
 * The foot of a server-paged list (`usePagedQuery`): "Show more" plus an
 * "N of M" caption. A failed page is said inline and the button stays the
 * retry (rule 13). Renders nothing once everything shows.
 */
export function ShowMore({
  shown,
  total,
  onMore,
  loading = false,
  failed = false,
}: {
  shown: number;
  total: number;
  onMore: () => void;
  loading?: boolean;
  failed?: boolean;
}) {
  if (shown >= total) return null;
  return (
    <div className="mt-8 flex flex-col items-center gap-2">
      <Button
        variant="outline"
        className="max-sm:w-full pointer-coarse:h-11"
        onClick={onMore}
        disabled={loading}
      >
        {loading ? "Loading…" : failed ? "Try again" : "Show more"}
      </Button>
      {failed && !loading ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t load more. Check your connection and try again.
        </p>
      ) : null}
      <p className="text-xs tabular-nums text-muted-foreground">
        {shown} of {total}
      </p>
    </div>
  );
}
