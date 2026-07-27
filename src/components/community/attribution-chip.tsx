import Link from "next/link";
import { assertNever, cn, initialsFrom } from "@/lib/utils";
import { profileUrl } from "@/lib/community/urls";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";

/**
 * Who made a piece of public content — the data the attribution chip branches
 * on, and the ONLY creator fields that ever cross to the client (no user id).
 * Discriminated union (rule 5): a later slice adding a variant turns the render
 * switch below into a compile error, not a silently missing chip.
 *
 *  - `user`      — live creator with a handle → links to their profile.
 *  - `legacy`    — a creator who hasn't claimed a handle yet (§3.1): display
 *                  name only, no @-row, NOT linked (there is no profile URL
 *                  without a handle).
 *  - `anonymous` — published anonymously (chats, slice 4): no identity, no link.
 *  - `deleted`   — account gone or banned (§5): chains stay intact, attribution
 *                  neutralised, no link.
 */
export type Attribution =
  | { kind: "user"; name: string; handle: string }
  | { kind: "legacy"; name: string }
  | { kind: "anonymous" }
  | { kind: "deleted" };

type Size = "full" | "compact";

/** Avatar + display name + @handle, per wireframe (Community library §01). */
const AVATAR_SIZE: Record<Size, string> = {
  full: "h-10 w-10 text-sm",
  compact: "h-5 w-5 text-[9px]",
};

/**
 * The shared attribution primitive: one component, N mounts (§6) — Discover
 * cards today; character/chat/persona pages and comments as they ship. Server-
 * compatible (no hooks); surface-agnostic (no border/background — the mount
 * styles its own frame via className).
 *
 * `full` stacks name over @handle (page headers); `compact` is one row for grid
 * cards — the name truncates first, the handle survives whole (it's the
 * permanent identity).
 */
export function AttributionChip({
  attribution,
  size = "full",
  className,
}: {
  attribution: Attribution;
  size?: Size;
  className?: string;
}) {
  const base = cn("flex min-w-0 items-center", size === "full" ? "gap-3" : "gap-1.5", className);

  switch (attribution.kind) {
    case "user": {
      const stacked = size === "full";
      return (
        <Link
          href={profileUrl(attribution.handle)}
          className={cn(
            base,
            "group/attr rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          )}
        >
          <Avatar className={cn("shrink-0 border border-border", AVATAR_SIZE[size])}>
            <AvatarFallback className="bg-primary/15 font-semibold text-primary">
              {initialsFrom(attribution.name || attribution.handle)}
            </AvatarFallback>
          </Avatar>
          <span
            className={cn(
              "min-w-0",
              stacked ? "flex flex-col" : "flex items-baseline gap-1.5 overflow-hidden"
            )}
          >
            <span
              className={cn(
                "truncate font-medium text-foreground group-hover/attr:underline",
                stacked ? "text-sm" : "text-xs"
              )}
            >
              {attribution.name}
            </span>
            <span
              className={cn(
                "whitespace-nowrap text-muted-foreground",
                stacked ? "truncate text-xs" : "text-[11px]"
              )}
            >
              {/* One template string, not "@"+{expr}: adjacent text nodes SSR
                  with a <!-- --> separator, breaking naive "@handle" matching
                  (tests, crawlers, copy-paste). */}
              {`@${attribution.handle}`}
            </span>
          </span>
        </Link>
      );
    }
    case "legacy":
      // No handle yet → no profile to link, no @-row to show (§3.1).
      return (
        <span className={base}>
          <Avatar className={cn("shrink-0 border border-border", AVATAR_SIZE[size])}>
            <AvatarFallback className="bg-muted font-semibold text-muted-foreground">
              {initialsFrom(attribution.name)}
            </AvatarFallback>
          </Avatar>
          <span
            className={cn(
              "truncate font-medium text-foreground",
              size === "full" ? "text-sm" : "text-xs"
            )}
          >
            {attribution.name}
          </span>
        </span>
      );
    case "anonymous":
      return (
        <span className={base}>
          <span
            aria-hidden
            className={cn(
              "flex shrink-0 items-center justify-center rounded-full border border-dashed border-border bg-muted/50 text-muted-foreground",
              AVATAR_SIZE[size]
            )}
          >
            ?
          </span>
          <span
            className={cn(
              "font-medium text-muted-foreground",
              size === "full" ? "text-sm" : "text-xs"
            )}
          >
            Anonymous
          </span>
        </span>
      );
    case "deleted":
      return (
        <span className={cn(base, "opacity-85")}>
          <span
            aria-hidden
            className={cn("shrink-0 rounded-full border border-border bg-muted", AVATAR_SIZE[size])}
          />
          <span
            className={cn(
              "flex min-w-0",
              size === "full" ? "flex-col text-sm" : "items-baseline gap-1.5 text-xs"
            )}
          >
            <span className="italic text-muted-foreground">deleted user</span>
            {size === "full" ? (
              <span className="truncate text-xs text-muted-foreground/60">— no profile —</span>
            ) : null}
          </span>
        </span>
      );
    default:
      return assertNever(attribution);
  }
}
