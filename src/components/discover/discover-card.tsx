"use client";

// The Discover browse card — image entry points 3a + 5a.
//
// REDESIGN: this replaced the full-bleed poster card (art with the copy on a
// scrim, tag pills, spotlight badge, reaction count, sheen sweep, hover "Start
// chatting" pill, ⓘ peek button). The frames' argument is that a browse card
// carries THREE pieces of information — portrait, name, hook — and exactly TWO
// actions: the card (and its Chat chip) go to chat, the name goes to the /c/
// page. A browse card is not a control panel, so generate / gallery / save live
// one level deep, in the right-click / long-press menu and the gallery peek.
//
// The art is a CAROUSEL of the character's newest published gallery shots: the
// dots + count pill at the bottom is the gallery's whole footprint on the card,
// and tapping it opens the peek. That turns a gallery into merchandising rather
// than a surprise waiting behind a click.
//
// The third row is the creator byline, ALWAYS visible — creators are the supply
// side, and attribution on the browse surface is their reward.

import * as React from "react";
import Link from "next/link";
import { Check, ScrollText } from "lucide-react";
import { cn, initialsFrom } from "@/lib/utils";
import { FadeInImage } from "@/components/fade-in-image";
import { profileUrl } from "@/lib/community/urls";
import { type Attribution } from "@/components/community/attribution-chip";
import { RemixGlyph, type RemixBadgeSource } from "@/components/community/remix-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { CardContextMenu, useCardContextMenu } from "./discover-card-menu";
import { GalleryPeek, type GalleryPeekData } from "./gallery-peek";

/** Dots cap at four; past that the count carries the rest (3a's pill). */
const MAX_DOTS = 4;

// Everything a card needs, pre-resolved on the server (blurb already run
// through applyTemplating, href already routed to /chat or /start). Kept flat
// and serializable so it crosses the server→client boundary cleanly and powers
// both the themed rows and the "All characters" grid.
export interface DiscoverCardData {
  /** The catalog PUBLIC id — also the favorite/gallery target id. */
  id: string;
  name: string;
  avatarPath: string;
  /** Templated prose preview — the card's one-line hook. May be "". */
  blurb: string;
  /** Trait chips (personality keywords) — no longer rendered on the card
   *  itself; kept because the browser still filters and searches on them. */
  traits: string[];
  /** Curated card tags (stoplist already applied). Same story as `traits`. */
  tags?: string[];
  /** Already in the viewer's library — links straight to chat. */
  saved: boolean;
  /** Where the card (and the Chat chip) go: /chat for an owned clone, /start
   *  otherwise. */
  href: string;
  /** The /c/ character page — the name's own destination (5a). */
  characterHref: string;
  /** The gallery peek's payload: newest published shots + the true total. */
  gallery: GalleryPeekData;
  /** Where ✨ Generate images goes — the studio when the viewer owns a clone,
   *  otherwise the clone-then-studio entry. */
  generateHref: string;
  /** In the viewer's private favorites already (the menu's Save for later). */
  favorited?: boolean;
  /** Live published stories with this character — 0 (or absent) hides the badge. */
  stories?: number;
  /** Creator credit (community §3.1); null/absent → no byline (e.g. a stale
   *  cache entry that just left the live catalog). */
  attribution?: Attribution | null;
  /** Remix provenance (H3). Present ⇒ the corner glyph is NOT optional — the
   *  badge shrinks on a dense grid, it never disappears. */
  remixOf?: RemixBadgeSource;
}

export function DiscoverCard({
  id,
  name,
  avatarPath,
  blurb,
  saved,
  href,
  characterHref,
  gallery,
  generateHref,
  favorited = false,
  stories = 0,
  attribution,
  remixOf,
  spotlight = false,
  variants = 0,
  variantsExpanded = false,
  onToggleVariants,
}: DiscoverCardData & {
  /** Today's spotlight — the 2×2 lead cell of the grid. The badge is gone (a
   *  browse card carries three facts); the cell is simply bigger. */
  spotlight?: boolean;
  /** How many family members this card is standing in for (H3 stacking). 0 =
   *  an ordinary card. */
  variants?: number;
  variantsExpanded?: boolean;
  onToggleVariants?: () => void;
}) {
  const [errored, setErrored] = React.useState(false);
  const [peekOpen, setPeekOpen] = React.useState(false);
  const menu = useCardContextMenu();

  // The carousel: the character's own art leads, then the newest gallery shots.
  // One list, so "no gallery yet" is simply a one-frame carousel with no pill.
  const frames = React.useMemo(
    () => [avatarPath, ...gallery.images.map((i) => i.url)],
    [avatarPath, gallery.images],
  );
  const [frame, setFrame] = React.useState(0);
  const shown = frames[Math.min(frame, frames.length - 1)] ?? avatarPath;

  // Desktop hover-cycle: entering the art advances through the shots and stops
  // at the end (it is a preview, not a slideshow); leaving resets to the card's
  // own portrait so the grid reads consistently at rest. Rule 12 — the interval
  // is torn down on unmount, not just on mouse-leave.
  const timerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const stopCycle = React.useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);
  React.useEffect(() => () => stopCycle(), [stopCycle]);
  const startCycle = () => {
    if (frames.length < 2 || timerRef.current) return;
    timerRef.current = setInterval(() => {
      setFrame((f) => {
        const next = f + 1;
        if (next >= frames.length) {
          stopCycle();
          return f;
        }
        return next;
      });
    }, 900);
  };

  // Touch: swipe the art to cycle. A short horizontal drag only — a vertical
  // move is the page scrolling and must never be stolen.
  const touchX = React.useRef<number | null>(null);
  const touchY = React.useRef<number | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    touchX.current = t?.clientX ?? null;
    touchY.current = t?.clientY ?? null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const startX = touchX.current;
    const startY = touchY.current;
    touchX.current = null;
    touchY.current = null;
    const t = e.changedTouches[0];
    if (startX == null || startY == null || !t) return;
    const dx = t.clientX - startX;
    if (Math.abs(dx) < 40 || Math.abs(t.clientY - startY) > Math.abs(dx)) return;
    setFrame((f) => Math.min(frames.length - 1, Math.max(0, f + (dx < 0 ? 1 : -1))));
  };

  const dots = Math.min(frames.length, MAX_DOTS);

  return (
    <div
      onContextMenu={menu.onContextMenu}
      onTouchStart={menu.onTouchStart}
      onTouchEnd={menu.onTouchEnd}
      onTouchMove={menu.onTouchMove}
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-xl border bg-card transition-all duration-300 ease-out",
        "hover:border-primary/50 hover:shadow-2xl hover:shadow-black/45 focus-within:border-primary/50",
        spotlight && "h-full",
      )}
    >
      {/* ── the art: 3:4 carousel ─────────────────────────────────────────── */}
      <div
        onMouseEnter={startCycle}
        onMouseLeave={() => {
          stopCycle();
          setFrame(0);
        }}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        className={cn("relative w-full overflow-hidden bg-muted", spotlight ? "flex-1" : "aspect-3/4")}
      >
        {errored ? (
          <div className="flex h-full w-full items-center justify-center bg-linear-to-br from-muted to-accent text-3xl font-semibold text-muted-foreground">
            {name.slice(0, 2).toUpperCase()}
          </div>
        ) : (
          <FadeInImage
            key={shown}
            src={shown}
            alt={name}
            loading="lazy"
            onError={() => setErrored(true)}
            className="absolute inset-0 h-full w-full object-cover object-top"
          />
        )}

        {/* The portrait is chat too — the same destination as the text block's
            stretched link, so the card's biggest surface is never a dead tap.
            Pointer convenience only (aria-hidden, unfocusable): keyboard/AT
            users already have the labelled link below. Sits UNDER the z-20
            dots pill / remix glyph; a carousel swipe moves past the tap slop,
            so it never fires a click. */}
        <Link href={href} aria-hidden tabIndex={-1} data-attr="discover:card-portrait" className="absolute inset-0 z-10" />

        {/* Saved state, top-right (the common unsaved case shows nothing). */}
        {saved ? (
          <span className="absolute right-2 top-2 z-20 inline-flex items-center gap-1 rounded-full bg-primary/90 px-2 py-0.5 text-[11px] font-medium text-primary-foreground shadow-xs backdrop-blur-sm">
            <Check className="h-3 w-3" />
            Saved
          </span>
        ) : null}

        {/* H3 corner glyph — expands to "remix of …" on hover/tap. */}
        {remixOf ? (
          <span className="absolute left-2 top-2 z-20 max-w-[85%]">
            <RemixGlyph source={remixOf} />
          </span>
        ) : null}

        {/* The gallery's whole footprint on the card: dots + count. Tapping it
            opens the peek — so it is a real button ABOVE the stretched link. */}
        {gallery.total > 0 ? (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setPeekOpen(true);
            }}
            aria-label={`${gallery.total} ${gallery.total === 1 ? "image" : "images"} of ${name} — view gallery`}
            data-attr="discover:card-gallery-peek"
            className="absolute bottom-2 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full bg-background/55 px-2 py-1 backdrop-blur-xs transition-colors hover:bg-background/80 pointer-coarse:min-h-11 pointer-coarse:px-3"
          >
            {Array.from({ length: dots }, (_, i) => (
              <span
                key={i}
                aria-hidden
                className={cn(
                  "h-[5px] w-[5px] rounded-full transition-colors",
                  i === Math.min(frame, MAX_DOTS - 1) ? "bg-white" : "bg-white/45",
                )}
              />
            ))}
            <span className="ml-0.5 text-[8.5px] font-semibold tabular-nums text-white/85">
              {gallery.total}
            </span>
          </button>
        ) : null}

        {/* Published-story count, bottom-right (clear of the centered gallery
            pill). Display-only — the card's links already lead to the /c page,
            whose stories shelf is the real destination. */}
        {stories > 0 ? (
          <span
            aria-label={`${stories} published ${stories === 1 ? "story" : "stories"} with ${name}`}
            className="absolute bottom-2 right-2 z-20 inline-flex items-center gap-1 rounded-full bg-background/55 px-2 py-1 text-[8.5px] font-semibold tabular-nums text-white/85 backdrop-blur-xs"
          >
            <ScrollText aria-hidden className="h-3 w-3" />
            {stories}
          </span>
        ) : null}
      </div>

      {/* ── the text block ────────────────────────────────────────────────── */}
      <div className="relative flex flex-col gap-0.5 px-3 py-2.5">
        {/* Stretched click target — chat. Sits UNDER the name link and the
            byline, both of which re-enable their own pointer events. */}
        <Link
          href={href}
          aria-label={`${saved ? "Continue chatting with" : "Start chatting with"} ${name}`}
          data-attr="discover:card-chat"
          className="absolute inset-0 z-0 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />

        <div className="relative z-10 flex items-center gap-2">
          {/* The split target (5a): the NAME is the door to the /c/ page and
              takes link treatment on hover; everything else is chat. */}
          <Link
            href={characterHref}
            onClick={(e) => e.stopPropagation()}
            data-attr="discover:card-name"
            className={cn(
              "min-w-0 truncate text-[12.5px] font-semibold leading-tight text-foreground transition-colors",
              "group-hover:text-primary group-hover:underline group-hover:decoration-primary/50 group-hover:underline-offset-[3px]",
              "hover:text-primary! focus-visible:text-primary focus-visible:outline-hidden focus-visible:underline",
              spotlight && "text-base",
            )}
          >
            {name}
            <span
              aria-hidden
              className="ml-1 font-normal text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
            >
              →
            </span>
          </Link>
          {/* The card's ONLY button. Fades in on hover; always visible on touch,
              where there is no hover to reveal it. */}
          <Link
            href={href}
            onClick={(e) => e.stopPropagation()}
            data-attr="discover:card-chat-pill"
            className={cn(
              "ml-auto flex h-[26px] flex-none items-center rounded-7 bg-primary px-3 text-[11px] font-semibold text-primary-foreground",
              "opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100",
              "pointer-coarse:min-h-11 pointer-coarse:opacity-100",
            )}
          >
            {saved ? "Continue" : "Chat"}
          </Link>
        </div>

        {blurb ? (
          <p
            className={cn(
              "relative z-0 line-clamp-1 text-[10.5px] leading-snug text-muted-foreground",
              spotlight && "line-clamp-2 text-xs",
            )}
          >
            {blurb}
          </p>
        ) : null}

        {/* The creator byline — always visible, never a hover reveal. */}
        {attribution ? <CreatorByline attribution={attribution} /> : null}

        {/* H3 stacking: this card stands in for its whole family, so the family
            is one tap away instead of flooding the row with lookalikes. */}
        {variants > 0 ? (
          <button
            type="button"
            aria-expanded={variantsExpanded}
            data-attr="discover:card-variants"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onToggleVariants?.();
            }}
            className="relative z-10 mt-1 inline-flex w-fit items-center gap-1 rounded-full border bg-background px-2 py-[3px] text-[10px] font-semibold text-foreground transition-colors hover:bg-accent"
          >
            <span aria-hidden>▤</span>
            {variantsExpanded
              ? "− hide variants"
              : `+${variants} variant${variants === 1 ? "" : "s"}`}
          </button>
        ) : null}
      </div>

      <CardContextMenu
        state={menu.state}
        onClose={menu.close}
        name={name}
        targetId={id}
        chatHref={href}
        characterHref={characterHref}
        generateHref={generateHref}
        galleryCount={gallery.total}
        onViewGallery={() => setPeekOpen(true)}
        creatorHref={
          attribution?.kind === "user" ? profileUrl(attribution.handle) : null
        }
        favorited={favorited}
      />

      {peekOpen ? (
        <GalleryPeek
          data={gallery}
          name={name}
          avatarPath={avatarPath}
          characterHref={characterHref}
          chatHref={href}
          generateHref={generateHref}
          attribution={attribution ?? null}
          onClose={() => setPeekOpen(false)}
        />
      ) : null}
    </div>
  );
}

/** 16px avatar + "by @handle" — the handle underlines on hover and is the link;
 *  a creator without a handle (legacy / deleted / anonymous) is named but not
 *  linked, because there is no profile to land on. */
function CreatorByline({ attribution }: { attribution: Attribution }) {
  if (attribution.kind === "anonymous") return null;
  const name = attribution.kind === "deleted" ? "a former creator" : attribution.name;
  const avatarUrl = attribution.kind === "user" ? attribution.avatarUrl : null;

  const face = (
    <Avatar className="size-4 flex-none">
      {avatarUrl ? <AvatarImage src={avatarUrl} alt="" /> : null}
      <AvatarFallback className="text-[7px]">{initialsFrom(name)}</AvatarFallback>
    </Avatar>
  );

  if (attribution.kind !== "user") {
    return (
      <span className="relative z-0 mt-1.5 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
        {face}
        <span className="truncate">{`by ${name}`}</span>
      </span>
    );
  }
  return (
    <Link
      href={profileUrl(attribution.handle)}
      onClick={(e) => e.stopPropagation()}
      data-attr="discover:card-byline"
      className="relative z-10 mt-1.5 flex w-fit max-w-full items-center gap-1.5 text-[10.5px] text-muted-foreground pointer-coarse:min-h-11"
    >
      {face}
      {/* ONE expression per label: `@{handle}` would be split by React's SSR
          text separator (the slice-1b trap). */}
      <span className="truncate">
        by{" "}
        <span className="font-medium text-foreground/75 underline-offset-2 hover:underline">
          {`@${attribution.handle}`}
        </span>
      </span>
    </Link>
  );
}
