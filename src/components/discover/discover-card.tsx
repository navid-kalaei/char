"use client";

// The Discover browse card (2026-09-13 flow rework).
//
// ONE rule: tapping a card opens the CHARACTER SHEET (the /c/ page — rendered as
// an overlay over the grid via the (public) `@modal` intercepting route), and the
// sheet's Start chat is the commitment. A tap into a new character used to go
// straight to /start, which CLONES the card into the viewer's library, bumps the
// creator's `chat_started` stat (Trending's lead signal), and lands them in a
// room whose first reply costs wallet money — so a curiosity tap was an
// irreversible one, and Trending was rewarding the best portrait. On an adult
// RP platform the deciding facts are the premise, the tags and the greeting;
// the sheet shows all three, and the sheet button's intent is unambiguous.
//
// The card carries the browse facts — portrait carousel, name, hook, up to
// CARD_TAGS tags, creator byline — and exactly ONE secondary control: the
// Chat / Continue pill, an explicit intent for the viewer who has already
// decided from the art (always visible on touch; hover-revealed on a pointer).
// Tag chips filter the grid in place through the SAME context the toolbar
// chips use. The gallery's whole footprint is the dots + count pill, a deep
// link into the sheet's gallery section.
//
// Gone with this rework, deliberately: the split target (name → /c/, everything
// else → chat — nobody discovered it, and one card with two silent destinations
// was a mis-tap generator), the long-press / right-click menu (custom long-press
// on the web fights iOS image-save and text selection, and everything it held
// is a button on the sheet), and the gallery + profile peek overlays (partial
// copies of the /c/ page that had to be kept in sync with it).

import * as React from "react";
import Link from "next/link";
import { Check, MessageCircle, ScrollText } from "lucide-react";
import { cn, initialsFrom } from "@/lib/utils";
import { FadeInImage, InitialsArt } from "@/components/fade-in-image";
import { characterGalleryUrl, profileUrl } from "@/lib/community/urls";
import { formatPriceUsd, type PriceView } from "@/lib/community/character-pricing";
import { type Attribution } from "@/components/community/attribution-chip";
import { RemixGlyph, type RemixBadgeSource } from "@/components/community/remix-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ScrollRow } from "@/components/ui/scroll-row";
import { avatarSized } from "@/lib/api-urls";
import { AVATAR_TILE_WIDTH, AVATAR_VIEW_WIDTH } from "@/lib/images/avatar-sizes";
import { useDiscoverFilter } from "./discover-filter-context";

/** Dots cap at four; past that the count carries the rest (3a's pill). */
const MAX_DOTS = 4;
/** Tag chips on the card — one line; the sheet shows the rest. */
const CARD_TAGS = 3;
/** Desktop hover-cycle: ms between carousel frames. */
const CYCLE_MS = 900;
/** Touch: a horizontal drag shorter than this is a tap, not a swipe. */
const SWIPE_PX = 40;

/** A character's newest published shots, as far as the card's carousel needs. */
export interface CardGallery {
  /** Newest first, already capped for the wire. A frame renders the 400 px
   *  tile; the 2×2 spotlight outgrows it and takes the 1200 px view. */
  images: { publicId: string; tileUrl: string; viewUrl: string }[];
  /** The TRUE live total — what the pill says. */
  total: number;
}

// Everything a card needs, pre-resolved on the server (blurb already run
// through applyTemplating, hrefs already routed). Kept flat and serializable so
// it crosses the server→client boundary cleanly.
export interface DiscoverCardData {
  /** The catalog PUBLIC id. */
  id: string;
  name: string;
  avatarPath: string;
  /** Templated prose preview — the card's one-line hook. May be "". */
  blurb: string;
  /** Curated card tags (stoplist already applied) — the first CARD_TAGS render
   *  as in-place filter chips; the browser also searches on them. */
  tags: string[];
  /** Already in the viewer's library — the pill reads "Continue". */
  saved: boolean;
  /** Where the Chat pill goes: the viewer's own chat for an owned clone, /start
   *  (clone-then-chat, every gate included) otherwise. */
  href: string;
  /** The /c/ character sheet — the card's own destination. */
  characterHref: string;
  /** The carousel's frames + the true gallery total for the pill. */
  gallery: CardGallery;
  /** Live published stories with this character — 0 (or absent) hides the badge. */
  stories?: number;
  /** Creator credit (community §3.1); null/absent → no byline (e.g. a stale
   *  cache entry that just left the live catalog). */
  attribution?: Attribution | null;
  /** Remix provenance (H3). Present ⇒ the corner glyph is NOT optional — the
   *  badge shrinks on a dense grid, it never disappears. */
  remixOf?: RemixBadgeSource;
  /** Present ⇒ a PAID character this viewer has not unlocked: the pill shows
   *  the price and `href` is the character page with the unlock dialog open.
   *  Absent for a free character, a buyer, the owner and a holder of a copy. */
  price?: PriceView;
}

export function DiscoverCard({
  id,
  name,
  avatarPath,
  blurb,
  tags,
  saved,
  href,
  characterHref,
  gallery,
  stories = 0,
  attribution,
  remixOf,
  price,
  spotlight = false,
  variants = 0,
  variantsExpanded = false,
  onToggleVariants,
}: DiscoverCardData & {
  /** Today's spotlight — the 2×2 lead cell of the grid. No badge (a browse card
   *  carries a few facts); the cell is simply bigger. */
  spotlight?: boolean;
  /** How many family members this card is standing in for (H3 stacking). 0 =
   *  an ordinary card. */
  variants?: number;
  variantsExpanded?: boolean;
  onToggleVariants?: () => void;
}) {
  // The carousel: the character's own art leads, then the newest gallery shots.
  // One list, so "no gallery yet" is simply a one-frame carousel with no pill.
  // Every frame is a TILE — the card only cycles, it never opens a viewer (the
  // /c/ page it links to owns the open view). The 2×2 spotlight outgrows the
  // 400 px band, so it takes the VIEW tier — the image view for gallery frames,
  // the 1200 px avatar derivative for the portrait (§3.3 "ambiguous → larger").
  const portrait = avatarSized(avatarPath, spotlight ? AVATAR_VIEW_WIDTH : AVATAR_TILE_WIDTH);
  const frames = React.useMemo(
    () => [portrait, ...gallery.images.map((i) => (spotlight ? i.viewUrl : i.tileUrl))],
    [portrait, gallery.images, spotlight],
  );
  const [frame, setFrame] = React.useState(0);
  const shown = frames[Math.min(frame, frames.length - 1)] ?? portrait;

  // Desktop hover-cycle: entering the card advances through the shots and stops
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
    }, CYCLE_MS);
  };

  // Touch: swipe the art to cycle. A short horizontal drag only — a vertical
  // move is the page scrolling and must never be stolen. A swipe travels past
  // the browser's tap slop, so it never fires the card link's click.
  const touchX = React.useRef<number | null>(null);
  const touchY = React.useRef<number | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    // The tag row scrolls sideways itself: a swipe that starts on it must not
    // also flip the picture.
    if (e.target instanceof Element && e.target.closest("[data-card-tags]")) return;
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
    if (Math.abs(dx) < SWIPE_PX || Math.abs(t.clientY - startY) > Math.abs(dx)) return;
    setFrame((f) => Math.min(frames.length - 1, Math.max(0, f + (dx < 0 ? 1 : -1))));
  };

  const dots = Math.min(frames.length, MAX_DOTS);
  const chips = tags.slice(0, CARD_TAGS);

  return (
    <div
      onMouseEnter={startCycle}
      onMouseLeave={() => {
        stopCycle();
        setFrame(0);
      }}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-xl border bg-card transition-all duration-300 ease-out",
        "hover:border-primary/50 hover:shadow-2xl hover:shadow-black/45 focus-within:border-primary/50",
        spotlight && "h-full",
      )}
    >
      {/* THE card link — stretched over everything. Every other control on the
          card is a SIBLING above it (z-20), never a descendant: nested
          interactives are invalid HTML and unreachable to assistive tech. */}
      <Link
        href={characterHref}
        aria-label={`${name} — view character`}
        data-attr="discover:card"
        className="absolute inset-0 z-10 rounded-xl focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />

      {/* ── the art: 3:4 carousel ─────────────────────────────────────────── */}
      {/* The spotlight's art grows (`flex-1`) to fill its 2×2 cell, and 3:4 is
          its FLOOR, not just the plain card's shape: the cell's rows are sized
          by the cards beside it, so a spotlight with no neighbours (a new
          instance's one-card catalog) collapsed its art to 0px (VT-005). */}
      {/* Below sm the spotlight spans the whole row (two columns), where 3:4
          would be a ~500px wall: 4:3 (top-anchored, so the face stays) is
          its floor there. */}
      <div
        className={cn(
          "relative aspect-3/4 w-full overflow-hidden bg-muted",
          spotlight && "flex-1 max-sm:aspect-[4/3]",
        )}
      >
        <FadeInImage
          key={shown}
          src={shown}
          alt={name}
          loading="lazy"
          fallback={<InitialsArt name={name} className="text-3xl" />}
          className="absolute inset-0 h-full w-full object-cover object-top"
        />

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

        {/* The gallery's whole footprint on the card: dots + count, a deep link
            into the sheet's gallery section. */}
        {gallery.total > 0 ? (
          <Link
            href={characterGalleryUrl(id, name)}
            aria-label={`${gallery.total} ${gallery.total === 1 ? "image" : "images"} of ${name} — view gallery`}
            data-attr="discover:card-gallery"
            className="absolute bottom-2 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full bg-background/55 px-2 py-1 backdrop-blur-xs transition-colors hover:bg-background/80 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:before:absolute pointer-coarse:before:-inset-2.5 pointer-coarse:before:content-['']"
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
          </Link>
        ) : null}

        {/* Published-story count, bottom-right (clear of the centered gallery
            pill). Display-only — the sheet's stories shelf is the destination. */}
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
        <div className="flex items-center gap-2">
          <span
            className={cn(
              // Two lines, not truncate: a name is the one thing a card must
              // show whole.
              "line-clamp-2 min-w-0 flex-1 break-words text-[12.5px] font-semibold leading-tight text-foreground transition-colors group-hover:text-primary",
              spotlight && "text-base",
            )}
          >
            {name}
          </span>
          {/* The card's ONE secondary control — an explicit way into the chat
              for a viewer who has decided from the art.
              Below lg it is a round ICON: at two-to-four cards per row a text
              pill ("Continue" is ~70px) either squeezed the name to two letters
              or had to drop to a row of its own (M-8). A fixed 28px keeps name
              and button on one row at every width; "Saved" on the art already
              says which characters are a Continue, and the label carries it for
              assistive tech. From lg (cards ≥200px) it is the text pill.
              Fades in on hover; always visible on touch, where the 44px target
              is an invisible zone around it (`before:`), not a bigger button. */}
          <Link
            href={href}
            aria-label={
              price
                ? `Unlock ${name} for ${formatPriceUsd(price.priceMicro)}`
                : `${saved ? "Continue chatting with" : "Start chatting with"} ${name}`
            }
            data-attr={price ? "discover:card-unlock" : "discover:card-chat"}
            className={cn(
              "relative z-20 flex flex-none items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground",
              // A price is always words: an icon cannot say what it costs.
              price ? "h-[26px] gap-1 px-2.5 tabular-nums" : "size-7",
              "lg:h-[26px] lg:w-auto lg:rounded-7 lg:px-3",
              // The Chat pill fades in on hover; a PRICE never hides — a paid
              // card must not read as free until someone happens to point at it.
              !price && "opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100",
              "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
              "pointer-coarse:opacity-100 pointer-coarse:before:absolute pointer-coarse:before:-inset-2 pointer-coarse:before:content-['']",
            )}
          >
            {price ? (
              <>
                {price.saleEndsAt !== null ? (
                  <s className="font-normal opacity-70">{formatPriceUsd(price.listPriceMicro)}</s>
                ) : null}
                {formatPriceUsd(price.priceMicro)}
              </>
            ) : (
              <>
                <MessageCircle aria-hidden className="size-3.5 lg:hidden" strokeWidth={2.4} />
                <span className="hidden lg:inline">{saved ? "Continue" : "Chat"}</span>
              </>
            )}
          </Link>
        </div>

        {blurb ? (
          <p
            className={cn(
              "line-clamp-1 text-[10.5px] leading-snug text-muted-foreground",
              spotlight && "line-clamp-2 text-xs",
            )}
          >
            {blurb}
          </p>
        ) : null}

        {chips.length ? <TagRow tags={chips} /> : null}

        {/* The creator byline — always visible, never a hover reveal. */}
        {attribution ? <CreatorByline attribution={attribution} /> : null}

        {/* H3 stacking: this card stands in for its whole family, so the family
            is one tap away instead of flooding the row with lookalikes. */}
        {variants > 0 ? (
          <button
            type="button"
            aria-expanded={variantsExpanded}
            data-attr="discover:card-variants"
            onClick={onToggleVariants}
            className="relative z-20 mt-1 inline-flex w-fit items-center gap-1 rounded-full border bg-background px-2 py-[3px] text-[10px] font-semibold text-foreground transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span aria-hidden>▤</span>
            {variantsExpanded
              ? "− hide variants"
              : `+${variants} variant${variants === 1 ? "" : "s"}`}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** One line of tag chips. Each filters the grid IN PLACE through the Discover
 *  filter context (the same one the toolbar chips drive), so a tag on a card is
 *  the same doorway as a tag in the toolbar; outside a provider it degrades to a
 *  static label rather than a dead button. Chips that do not fit SCROLL (the
 *  shared `ScrollRow`, which fades the edge still hiding some): a chip sliced
 *  at the card's edge with nothing to swipe read as a broken scroller (M-9).
 *  `data-card-tags` exempts the row from the card's picture-swipe. */
function TagRow({ tags }: { tags: string[] }) {
  const filter = useDiscoverFilter();
  const active = filter?.activeTag?.toLowerCase() ?? null;
  return (
    <ScrollRow role="list" data-card-tags className="relative z-20 mt-1 w-fit max-w-full gap-1 whitespace-nowrap">
      {tags.map((t) => {
        const on = active === t.toLowerCase();
        const look = cn(
          "inline-flex min-h-6 items-center rounded-full border px-1.5 font-mono text-[9.5px] leading-none transition-colors",
          on
            ? "border-primary/40 bg-primary/15 text-primary"
            : "border-border bg-card text-muted-foreground",
        );
        return (
          <div role="listitem" key={t}>
            {filter ? (
              <button
                type="button"
                aria-pressed={on}
                data-attr="discover:card-tag"
                onClick={() => filter.toggleTag(t)}
                className={cn(look, "hover:border-primary/40 hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring")}
              >
                {t}
              </button>
            ) : (
              <span className={look}>{t}</span>
            )}
          </div>
        );
      })}
    </ScrollRow>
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
      <span className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
        {face}
        <span className="truncate">{`by ${name}`}</span>
      </span>
    );
  }
  return (
    <Link
      href={profileUrl(attribution.handle)}
      data-attr="discover:card-byline"
      className="relative z-20 mt-1.5 flex w-fit max-w-full items-center gap-1.5 text-[10.5px] text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring touch-zone"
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
