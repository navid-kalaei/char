"use client";

import * as React from "react";
import Link from "next/link";
import { FavoriteStar } from "@/components/community/favorite-star";
import type { FavoriteTargetKind } from "@/lib/community/types";

/**
 * One card on `/favorites` (retention hi-fi §2b/§2d): full-bleed art, the gold
 * ☆ riding its top-right corner, a padded name/meta foot.
 *
 * Client only because of §2b's un-save state: "un-starring leaves the card in
 * place (dimmed, star hollow) until you navigate away, so an accidental un-save
 * is instantly reversible". That needs the card to hear the star's committed
 * state — which is all `onChange` carries. No fetch, no list mutation: the row
 * is still gone on the next load, exactly as before.
 */
export function FavoriteCell({
  href,
  title,
  subtitle,
  imageUrl,
  targetKind,
  targetId,
}: {
  href: string;
  title: string;
  subtitle: string;
  imageUrl: string | null;
  targetKind: FavoriteTargetKind;
  targetId: string;
}) {
  const [saved, setSaved] = React.useState(true);
  const meta = saved ? subtitle : "un-starred · undo in place";

  return (
    <div className={`relative transition-opacity ${saved ? "" : "opacity-45"}`}>
      <Link
        href={href}
        className="flex h-full flex-col overflow-hidden rounded-[10px] border border-border bg-card transition-colors hover:bg-secondary/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        {imageUrl ? (
          // Content-addressed bytes — no cache-buster needed.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl}
            alt=""
            width={200}
            height={150}
            loading="lazy"
            className="h-[110px] w-full object-cover object-top sm:h-[140px]"
          />
        ) : null}
        <span className="flex flex-col gap-1 px-2.5 py-2.5">
          <span className="w-full truncate text-[12.5px] font-semibold">{title}</span>
          {meta ? (
            <span className="w-full truncate font-mono text-[10px] text-muted-foreground">
              {meta}
            </span>
          ) : null}
        </span>
      </Link>
      <FavoriteStar
        className="absolute right-1.5 top-1.5"
        variant="overlay"
        targetKind={targetKind}
        targetId={targetId}
        favorited
        signedIn
        onChange={setSaved}
      />
    </div>
  );
}
