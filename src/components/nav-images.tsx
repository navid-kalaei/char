"use client";

// The sidebar's image surfaces — entry point 1a. Lives beside AppNav rather
// than inside it because AppNav is the SHELL (three mounts, ~900 lines) and this
// is one self-contained concern: the ✨ My images row with its unseen dot, and
// the "Your latest" strip above the profile row.
//
// Freshness, not ads (the frame's own words): the strip shows what you last
// made and whether something is rendering right now. It never advertises, never
// counts, and it disappears entirely when there is nothing to show.

import * as React from "react";
import { studioUrl } from "@/lib/app-urls";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { imageListKey } from "@/components/images/image-library";
import { usdFromMicro } from "@/components/images/price";
import { useImagesInFlight } from "@/lib/images/generation-activity";
import { recordNewLabelFollowed, useImagesSeenAt, useShowNewLabel } from "@/lib/images/unseen";
import {
  BalanceResponseSchema,
  ImageListResponseSchema,
  type GeneratedImageView,
} from "@/lib/validators";
import { formatRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { CHARACTERS_PATH } from "@/lib/app-urls";
import { BILLING_BALANCE_API } from "@/lib/api-urls";

/** The library page this nav entry owns. */
export const MY_IMAGES_PATH = "/images";
/** Always the tooltip, at every rung of the dot's teach-then-collapse ladder. */
const DOT_TOOLTIP = "New images since your last visit";
/** How many thumbs the strip shows beside the live spinner slot. */
const STRIP_THUMBS = 2;

/** Everything both sidebar pieces read, fetched once per shell mount. */
export function useNavImages(enabled: boolean): {
  images: GeneratedImageView[];
  unseen: number;
  inflight: number;
  balanceMicro: number | null;
} {
  const { data } = useApiQuery(
    enabled ? imageListKey({ kind: "all" }) : null,
    ImageListResponseSchema,
    { revalidateOnFocus: false },
  );
  const { data: balance } = useApiQuery(
    enabled ? BILLING_BALANCE_API : null,
    BalanceResponseSchema,
    { revalidateOnFocus: false },
  );
  const seenAt = useImagesSeenAt();
  const images = React.useMemo(() => data?.images ?? [], [data]);
  return {
    images,
    // A finished render the user hasn't looked at yet. A failed LIST read means
    // zero unseen, which shows no dot — the safe direction: this is an ambient
    // hint, and inventing a dot from an outage would send the user nowhere.
    unseen: images.filter((i) => i.createdAt > seenAt).length,
    inflight: useImagesInFlight(),
    balanceMicro: balance?.availableMicro ?? null,
  };
}

/**
 * The ✨ My images row. Violet, because generation has one identity everywhere;
 * the dot follows the same teach-then-collapse ladder as the composer's ✨ —
 * a tiny NEW label rides beside it until the user has followed it twice, then
 * the bare dot carries the meaning on its own.
 */
export function MyImagesRow({
  active,
  collapsed,
  unseen,
  rowClass,
  railClass,
  idleClass,
  activeClass,
}: {
  active: boolean;
  collapsed: boolean;
  unseen: number;
  rowClass: string;
  railClass: string;
  idleClass: string;
  activeClass: string;
}) {
  const showNewLabel = useShowNewLabel();
  const label = unseen > 0 ? `My images — ${DOT_TOOLTIP.toLowerCase()}` : "My images";
  return (
    <Link
      href={MY_IMAGES_PATH}
      aria-current={active ? "page" : undefined}
      aria-label={label}
      title={unseen > 0 ? DOT_TOOLTIP : collapsed ? "My images" : undefined}
      onClick={() => {
        // Following the dot is what teaches the ladder — only count a follow
        // when there was actually something to follow.
        if (unseen > 0 && showNewLabel) recordNewLabelFollowed();
      }}
      className={cn(
        collapsed ? `${railClass} relative` : rowClass,
        active ? activeClass : idleClass,
        // Violet is this row's resting colour, not a hover state.
        !active && "text-remix hover:text-remix",
      )}
    >
      <Sparkles className={collapsed ? "h-[17px] w-[17px]" : "h-4 w-4"} strokeWidth={2} />
      {collapsed ? (
        unseen > 0 ? (
          // The rail has no room for a label — the dot alone says "something
          // finished". Same dot, same clock.
          <span
            aria-hidden
            className="absolute right-1 top-1 h-2 w-2 rounded-full bg-remix ring-[1.5px] ring-sidebar"
          />
        ) : null
      ) : (
        <>
          <span className="truncate font-semibold">My images</span>
          {unseen > 0 ? (
            <span className="ml-auto flex items-center gap-1.5">
              {showNewLabel ? (
                <span className="font-mono text-[8.5px] font-bold tracking-[0.05em] text-remix">
                  NEW
                </span>
              ) : null}
              <span aria-hidden className="h-2 w-2 rounded-full bg-remix" />
            </span>
          ) : null}
        </>
      )}
    </Link>
  );
}

/**
 * "Your latest" — the newest two thumbs plus a live spinner slot while a batch
 * renders, the ✨ Generate more door, and the quiet green wallet balance (one of
 * exactly two places money speaks in this product).
 *
 * Renders nothing at all when there is nothing to show: an empty strip above the
 * profile row is chrome, and the nav item above already teaches the surface.
 */
export function YourLatestCard({
  images,
  inflight,
  balanceMicro,
}: {
  images: GeneratedImageView[];
  inflight: number;
  balanceMicro: number | null;
}) {
  const thumbs = images.slice(0, STRIP_THUMBS);
  if (thumbs.length === 0 && inflight === 0) return null;

  // "Generate more" means more of what you were just making, so it lands in the
  // studio of the newest image's own subject. A persona-rooted image has no
  // character studio, so it falls through to the library rather than a 404.
  const newest = images[0];
  const generateHref = newest?.characterLineageShortId
    ? studioUrl(newest.characterLineageShortId)
    : CHARACTERS_PATH;

  return (
    <div className="mt-2 flex flex-col gap-2 rounded-11 border border-sidebar-border bg-card p-2.5">
      <div className="flex items-baseline gap-1.5">
        <span className="font-mono text-[9px] font-bold tracking-[0.07em] text-muted-foreground">
          YOUR LATEST
        </span>
        {newest ? (
          <span
            suppressHydrationWarning
            className="ml-auto font-mono text-[9px] text-muted-foreground/70"
          >
            {formatRelativeTime(newest.createdAt)}
          </span>
        ) : null}
      </div>
      <div className="flex gap-1.5">
        {thumbs.map((img) => (
          <Link
            key={img.id}
            href={MY_IMAGES_PATH}
            aria-label="Open your latest images"
            className="flex-1 overflow-hidden rounded-sm border border-transparent transition-colors hover:border-remix/50"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash>
                is an authorizing route, not an optimizable static asset. */}
            <img
              src={img.url}
              alt=""
              loading="lazy"
              className="aspect-[3/4] w-full object-cover"
            />
          </Link>
        ))}
        {inflight > 0 ? (
          <span
            role="status"
            aria-label="An image is rendering"
            className="flex flex-1 items-center justify-center rounded-sm border-[1.5px] border-dashed border-border bg-background"
            style={{ aspectRatio: "3 / 4" }}
          >
            <span
              aria-hidden
              className="size-3 animate-spin rounded-full border-2 border-accent border-t-remix"
            />
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
        <Link
          href={generateHref}
          className="flex items-center gap-1 text-[11.5px] font-semibold text-remix transition-opacity hover:opacity-80"
        >
          <Sparkles className="size-3" aria-hidden />
          Generate more
        </Link>
        {balanceMicro != null ? (
          <span className="ml-auto font-mono text-[9.5px] text-success">
            {usdFromMicro(balanceMicro)}
          </span>
        ) : null}
      </div>
    </div>
  );
}
