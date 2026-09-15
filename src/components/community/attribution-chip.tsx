import Link from "next/link";
import { assertNever, cn, initialsFrom } from "@/lib/utils";
import { profileUrl } from "@/lib/community/urls";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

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
  | {
      kind: "user";
      name: string;
      handle: string;
      /**
       * The creator's profile avatar as an `/img/[hash]` path, or null for the
       * initials fallback — `attributionUsers()` (lib/community/profiles.ts) is
       * the ONE place that reads it, provenance-verified, for every surface.
       * Required, not optional: a mount that forgets it is a compile error rather
       * than a chip that silently falls back to initials.
       */
      avatarUrl: string | null;
    }
  | { kind: "legacy"; name: string }
  | { kind: "anonymous" }
  | { kind: "deleted" };

type Size = "full" | "compact";

/**
 * Avatar + display name + @handle, per the hi-fi doc (Community Hi-Fi §01):
 * 42px on desktop `full`, 34px on mobile (same primitive, one step down), 26px
 * for the one-row `compact` grid form.
 */
const AVATAR_SIZE: Record<Size, string> = {
  full: "size-9 text-sm sm:size-10",
  compact: "size-7 text-[10px]",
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
  handleOnly = false,
  className,
}: {
  attribution: Attribution;
  size?: Size;
  /** Byline form (lightbox hi-fi 1b: "published by @mika · 2d"): avatar +
   *  @handle, no display name — for one-line credits where name + handle
   *  reads as a duplicate. Only changes the `user` variant; legacy/deleted/
   *  anonymous have no handle to prefer. */
  handleOnly?: boolean;
  className?: string;
}) {
  const base = cn("flex min-w-0 items-center", size === "full" ? "gap-3" : "gap-2", className);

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
          <Avatar
            className={cn(
              "shrink-0 border border-border",
              // Byline form: a 20px dot so the line reads as one quiet unit —
              // the 28px compact avatar shouts over 10px mono text.
              handleOnly ? "size-5 text-[8px]" : AVATAR_SIZE[size],
            )}
          >
            {/* The fallback stays MOUNTED under the image: /img/[hash] can 404
                (the object was purged between render and paint) and an <img> with
                a broken src leaves a hole, whereas an underlying initials layer
                just shows through. */}
            <AvatarFallback className="bg-primary/15 font-semibold text-primary">
              {initialsFrom(attribution.name || attribution.handle)}
            </AvatarFallback>
            {attribution.avatarUrl ? (
              <AvatarImage
                src={attribution.avatarUrl}
                alt=""
                loading="lazy"
                decoding="async"
                className="absolute inset-0"
              />
            ) : null}
          </Avatar>
          {handleOnly ? (
            <span className="truncate font-mono text-[10px] font-semibold text-primary/90 group-hover/attr:underline">
              {`@${attribution.handle}`}
            </span>
          ) : (
          <span
            className={cn(
              "min-w-0",
              stacked ? "flex flex-col gap-1" : "flex items-baseline gap-1.5 overflow-hidden"
            )}
          >
            {/* Link blue, per the doc — the name IS the link, and the whole chip
                is its hit area. `text-primary` rather than a fixed blue so the
                gender-accent themes stay cohesive. */}
            <span
              className={cn(
                "truncate font-semibold text-primary group-hover/attr:underline",
                stacked ? "text-sm" : "text-xs"
              )}
            >
              {attribution.name}
            </span>
            <span
              className={cn(
                "whitespace-nowrap font-mono text-muted-foreground",
                stacked ? "truncate text-xs" : "text-[11px]"
              )}
            >
              {/* One template string, not "@"+{expr}: adjacent text nodes SSR
                  with a <!-- --> separator, breaking naive "@handle" matching
                  (tests, crawlers, copy-paste). */}
              {`@${attribution.handle}`}
            </span>
          </span>
          )}
        </Link>
      );
    }
    case "legacy":
      // No handle yet → no profile to link, no @-row to show (§3.1). The
      // tooltip says so, so a click that opens nothing reads as intended
      // (overlay audit F4) — never a fabricated link.
      return (
        <span className={base} title="No public profile yet">
          <Avatar className={cn("shrink-0 border border-border", AVATAR_SIZE[size])}>
            <AvatarFallback className="bg-muted font-semibold text-muted-foreground">
              {initialsFrom(attribution.name)}
            </AvatarFallback>
          </Avatar>
          <span
            className={cn(
              "truncate font-semibold text-foreground",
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
              "flex shrink-0 items-center justify-center rounded-full border border-dashed border-muted-foreground/30 bg-muted/50 text-muted-foreground",
              AVATAR_SIZE[size]
            )}
          >
            ?
          </span>
          <span
            className={cn(
              "font-semibold text-muted-foreground",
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
              size === "full" ? "flex-col gap-1 text-sm" : "items-baseline gap-1.5 text-xs"
            )}
          >
            <span className="italic text-muted-foreground">deleted user</span>
            {size === "full" ? (
              <span className="truncate font-mono text-xs text-muted-foreground/60">
                — no profile —
              </span>
            ) : null}
          </span>
        </span>
      );
    default:
      return assertNever(attribution);
  }
}
