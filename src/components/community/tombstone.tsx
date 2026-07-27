import { cn } from "@/lib/utils";

/**
 * The shared tombstone primitive (community §6, wireframe "Community library"
 * §04 / persona wireframe §05): what renders at a public URL whose content was
 * removed. One component, N mounts — the persona page today; published chats,
 * character pages and image lightboxes as they ship. Server-compatible.
 *
 * The mount owns the copy (per-type titles differ) and passes the pieces that
 * survive removal — the attribution chip for an author delete, frozen stat rows
 * once reactions exist. A moderation removal passes no chip (§5: scrubbed).
 */
export function Tombstone({
  title,
  detail,
  children,
  className,
}: {
  title: string;
  detail?: string;
  /** What survives the removal (attribution chip, frozen stats). */
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-4 rounded-xl border border-border bg-muted/30 px-6 py-12 text-center",
        className,
      )}
    >
      <span
        aria-hidden
        className="flex h-14 w-14 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border bg-muted/50 text-2xl text-muted-foreground/60"
      >
        ⌀
      </span>
      <div className="flex flex-col items-center gap-1.5">
        <p className="text-base font-semibold text-muted-foreground">{title}</p>
        {detail ? (
          <p className="max-w-sm text-xs leading-relaxed text-muted-foreground/70">{detail}</p>
        ) : null}
      </div>
      {children}
    </div>
  );
}
