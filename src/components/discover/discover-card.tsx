"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Check, Heart, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { FadeInImage } from "@/components/fade-in-image";
import {
  AttributionChip,
  type Attribution,
} from "@/components/community/attribution-chip";
import { RemixGlyph, type RemixBadgeSource } from "@/components/community/remix-badge";
import { useDiscoverFilter } from "./discover-filter-context";
import {
  CharacterPeekButton,
  type CharacterPeekData,
} from "./character-peek";

// Everything a poster card needs, pre-resolved on the server (blurb already
// run through applyTemplating, href already routed to /chat or /start). Kept
// flat and serializable so it crosses the server→client boundary cleanly and
// powers both the themed rows and the "All characters" grid.
export interface DiscoverCardData {
  id: string;
  name: string;
  avatarPath: string;
  /** Templated prose preview; may be "". */
  blurb: string;
  /** Trait chips (personality keywords). */
  traits: string[];
  /** Curated card tags (stoplist already applied) — the strongest filter
   *  doorways, shown ahead of traits. */
  tags?: string[];
  /** Already in the viewer's library — links straight to chat. */
  saved: boolean;
  href: string;
  /** Full-profile payload for the ⓘ peek dialog (full description etc.). */
  peek?: CharacterPeekData;
  /** Creator credit (community §3.1); null/absent → no chip (e.g. a stale
   *  cache entry that just left the live catalog). */
  attribution?: Attribution | null;
  /** Community reactions on the character. ABSENT when zero — a "♥ 0" on every
   *  un-reacted card is noise, and it makes a young catalog look dead. */
  reactions?: number;
  /** Remix provenance (H3). Present ⇒ the corner glyph is NOT optional — the
   *  badge shrinks on a dense grid, it never disappears. */
  remixOf?: RemixBadgeSource;
}

/**
 * Full-bleed poster card. The artwork *is* the card — name and hook ride a
 * scrim baked onto just the bottom of the image so the art itself stays vivid.
 * The card is built to feel alive: on hover it lifts, the art zooms and warms
 * up, a glowing ring lights the edge, a sheen sweeps across, the "Start
 * chatting" cue slides up, and the trait chips (each a catalog filter) fade in.
 *
 * The whole tile is one stretched Link; the trait chips sit ABOVE it with their
 * own pointer-events so they filter instead of navigating (a <button> can't
 * live inside an <a>). Fills its parent — the parent sets the width (a fixed
 * track in a row, a grid cell in the catalog); the 3:4 ratio sets the height.
 */
export function DiscoverCard({
  name,
  avatarPath,
  blurb,
  traits,
  tags = [],
  saved,
  href,
  peek,
  attribution,
  reactions,
  remixOf,
  spotlight = false,
  variants = 0,
  variantsExpanded = false,
  onToggleVariants,
}: DiscoverCardData & {
  /** Today's spotlight — the 2×2 lead cell of the grid. Fills its cell (the
   *  span sets the shape) and scales the copy up to match the extra canvas. */
  spotlight?: boolean;
  /** How many family members this card is standing in for (H3 stacking). 0 =
   *  an ordinary card. */
  variants?: number;
  variantsExpanded?: boolean;
  onToggleVariants?: () => void;
}) {
  const [errored, setErrored] = React.useState(false);
  // Two chips max so the art keeps the stage: tags lead (category doorways
  // that match whole rows), traits fill any remaining slot.
  const chips = [...new Set([...tags, ...traits])].slice(0, 2);

  return (
    <div
      className={cn(
        "group relative overflow-hidden rounded-xl bg-muted shadow-md ring-1 ring-white/10 transition-all duration-300 ease-out hover:-translate-y-1.5 hover:shadow-2xl hover:shadow-primary/30 hover:ring-2 hover:ring-primary/60 focus-within:-translate-y-1.5 focus-within:ring-2 focus-within:ring-primary/60",
        // The spotlight keeps aspect-3/4 too: its row-span-2 cell only gets its
        // height from NEIGHBORS, and with a near-empty catalog the second
        // spanned row has no other cards, collapses, and the cell goes
        // wide-and-short — the scaled-up copy then overflows the art. The
        // aspect is the cell's intrinsic height in that case; in a full grid
        // the stretched h-full wins and it lines up with two rows exactly.
        "aspect-3/4",
        spotlight && "h-full"
      )}
    >
      {/* Artwork — zooms and warms on hover so the card reads as "live". */}
      {errored ? (
        <div className="flex h-full w-full items-center justify-center bg-linear-to-br from-muted to-accent text-3xl font-semibold text-muted-foreground">
          {name.slice(0, 2).toUpperCase()}
        </div>
      ) : (
        <FadeInImage
          src={avatarPath}
          alt={name}
          loading="lazy"
          onError={() => setErrored(true)}
          className="absolute inset-0 h-full w-full object-cover object-top transition-all duration-500 ease-out group-hover:scale-[1.12] group-hover:saturate-[1.18] group-focus-within:scale-[1.12]"
        />
      )}

      {/* Scrim: concentrated at the bottom only — the top two-thirds of the art
          stays fully vivid, the copy below stays legible. */}
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_top,rgba(0,0,0,0.92),rgba(0,0,0,0.5)_26%,transparent_60%)]" />

      {/* Sheen: a light streak that sweeps across once on hover-in. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-1 -translate-x-full -skew-x-12 bg-linear-to-r from-transparent via-white/20 to-transparent transition-transform duration-700 ease-out group-hover:translate-x-full motion-reduce:hidden"
      />

      {/* The daily editorial moment, top-left — the spotlight is a grid cell,
          not a banner, so this badge is what says "we picked this one today". */}
      {spotlight ? (
        <span className="absolute left-2 top-2 z-20 inline-flex items-center gap-1 rounded-full bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground shadow-lg shadow-primary/40">
          <Star className="h-3 w-3 fill-current" />
          Today’s spotlight
        </span>
      ) : null}

      {/* Saved state, top-right (the common unsaved case shows nothing) — and
          under it the reaction count, so "Most loved" is a visible ordering
          rather than an invisible one. Rendered only when someone has actually
          reacted (see DiscoverCardData.reactions). */}
      {saved ? (
        <span className="absolute right-2 top-2 z-20 inline-flex items-center gap-1 rounded-full bg-primary/90 px-2 py-0.5 text-[11px] font-medium text-primary-foreground shadow-xs backdrop-blur-sm">
          <Check className="h-3 w-3" />
          Saved
        </span>
      ) : null}
      {reactions ? (
        <span
          className={cn(
            "absolute right-2 z-20 inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium tabular-nums text-white shadow-xs backdrop-blur-sm",
            saved ? "top-9" : "top-2",
          )}
          title={`${reactions} ${reactions === 1 ? "reaction" : "reactions"}`}
        >
          <Heart className="h-3 w-3 fill-current" />
          {reactions}
        </span>
      ) : null}

      {/* H3 corner glyph, top-left — expands to "remix of …" on hover/tap. Sits
          under the spotlight badge when this card is also today's spotlight. */}
      {remixOf ? (
        <span className={cn("absolute left-2 z-20 max-w-[85%]", spotlight ? "top-11" : "top-2")}>
          <RemixGlyph source={remixOf} />
        </span>
      ) : null}

      {/* Full-profile peek, bottom-right above the link — the card itself
          stays a one-click doorway into chat. */}
      {peek ? (
        <div className="absolute bottom-2 right-2 z-20">
          <CharacterPeekButton peek={peek} />
        </div>
      ) : null}

      {/* Stretched click target. Empty — the copy rides its own
          pointer-transparent overlay above, so the tag chips inside it can be
          real buttons (a <button> can't live inside an <a>). */}
      <Link
        href={href}
        aria-label={`${saved ? "Continue chatting with" : "Start chatting with"} ${name}`}
        className="absolute inset-0 z-10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />

      {/* Copy stack on the bottom scrim. pointer-events-none lets every click
          fall through to the link below; only the chip row re-enables its own
          pointer events. */}
      <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-end gap-0.5 p-3">
        <h3
          className={cn(
            "line-clamp-2 font-bold leading-tight text-white drop-shadow-md",
            spotlight ? "text-2xl md:text-3xl" : "text-[15px]"
          )}
        >
          {name}
        </h3>
        {attribution ? (
          // Creator credit (community §3.1). Only the linked variant re-enables
          // pointer events — an unlinked chip must stay click-transparent so it
          // doesn't punch a dead zone into the card's stretched link. Sibling of
          // that link (never nested), same trick as the tag pills below.
          <div
            className={cn(
              "max-w-full drop-shadow-sm",
              attribution.kind === "user" && "pointer-events-auto w-fit",
              peek && "pr-9"
            )}
          >
            <AttributionChip attribution={attribution} size="compact" />
          </div>
        ) : null}
        {blurb ? (
          // pr clears the ⓘ circle in the corner so the clamp ellipsis never
          // hides under it. At 3-up mobile a grid tile is ~110px wide — the
          // blurb is unreadable there, so it only joins from sm up (the
          // spotlight spans 2×2 and always has the room).
          <p
            className={cn(
              "leading-snug text-white/75 drop-shadow-sm",
              // max-sm:hidden, NOT `hidden sm:block` — line-clamp-* works by
              // setting `display:-webkit-box`, so any `display` utility that
              // wins the cascade silently un-clamps the text.
              spotlight ? "line-clamp-2 text-sm" : "line-clamp-1 text-xs max-sm:hidden",
              peek && "pr-9"
            )}
          >
            {blurb}
          </p>
        ) : null}
        {/* Rabbit-hole anchors: mini tag pills on one strict row. max-h +
            overflow-hidden means a pill either fits whole or wraps out of
            sight — never a stack burying the art, never a half-clipped pill.
            Each one filters the catalog to "everything like this". */}
        {chips.length ? (
          <div
            className={cn(
              "pointer-events-auto mt-1 flex max-h-5 flex-wrap gap-1 overflow-hidden",
              peek && "pr-9"
            )}
          >
            {chips.map((t) => (
              <TagAnchor key={t} label={t} />
            ))}
          </div>
        ) : null}
        {/* H3 stacking: this card stands in for its whole family, so the family
            is one tap away instead of flooding the row with lookalikes. A real
            button, so it re-enables its own pointer events (the copy stack is
            click-transparent) and never nests inside the stretched link. */}
        {variants > 0 ? (
          <button
            type="button"
            aria-expanded={variantsExpanded}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onToggleVariants?.();
            }}
            className="pointer-events-auto mt-1.5 inline-flex w-fit items-center gap-1 rounded-full border border-border bg-background/90 px-2 py-[3px] text-[10px] font-semibold text-foreground backdrop-blur-xs transition-colors hover:bg-background"
          >
            <span aria-hidden>▤</span>
            {variantsExpanded
              ? "− hide variants"
              : `+${variants} variant${variants === 1 ? "" : "s"}`}
          </button>
        ) : null}
        <span
          className={cn(
            "mt-1.5 inline-flex w-fit items-center gap-1 rounded-full bg-primary px-2.5 py-1",
            "text-xs font-semibold text-primary-foreground shadow-lg shadow-primary/40",
            "translate-y-1 opacity-0 transition-all duration-300 ease-out",
            "group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100",
            // Touch devices have no hover — show the CTA at rest so the
            // affordance isn't invisible on phones.
            "pointer-coarse:translate-y-0 pointer-coarse:opacity-100"
          )}
        >
          {saved ? "Continue" : "Start chatting"}
          <ArrowRight className="h-3.5 w-3.5" />
        </span>
      </div>
    </div>
  );
}

// Compact enough that two ride one row on a shelf card; glass at rest so the
// art leads, lighting up brand-primary on hover/when active.
const TAG_PILL =
  "rounded-full border px-2 py-[2px] text-[10px] font-semibold leading-4 backdrop-blur-xs transition-colors";
const TAG_IDLE = "border-white/20 bg-black/50 text-white/90";

/**
 * One mini tag pill on the card. Inside a <DiscoverBrowser> it filters the
 * catalog (the rabbit hole); elsewhere it's plain metadata. The active filter
 * term glows solid primary so result cards show why they matched.
 */
function TagAnchor({ label }: { label: string }) {
  const filter = useDiscoverFilter();

  if (!filter) {
    return <span className={cn(TAG_PILL, TAG_IDLE)}>{label}</span>;
  }

  const active = filter.activeTag?.toLowerCase() === label.toLowerCase();
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        filter.toggleTag(label);
      }}
      className={cn(
        TAG_PILL,
        active
          ? "border-primary bg-primary text-primary-foreground shadow-xs shadow-primary/40"
          : cn(TAG_IDLE, "hover:border-primary/70 hover:bg-primary/85 hover:text-primary-foreground")
      )}
    >
      {label}
    </button>
  );
}
