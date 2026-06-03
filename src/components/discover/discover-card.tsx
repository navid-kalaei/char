"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { TraitChip } from "./trait-chip";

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
  /** Already in the viewer's library — links straight to chat. */
  saved: boolean;
  href: string;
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
  saved,
  href,
}: DiscoverCardData) {
  const [errored, setErrored] = React.useState(false);

  return (
    <div className="group relative aspect-[3/4] overflow-hidden rounded-xl bg-muted shadow-md ring-1 ring-white/10 transition-all duration-300 ease-out hover:-translate-y-1.5 hover:shadow-2xl hover:shadow-primary/30 hover:ring-2 hover:ring-primary/60 focus-within:-translate-y-1.5 focus-within:ring-2 focus-within:ring-primary/60">
      {/* Artwork — zooms and warms on hover so the card reads as "live". */}
      {errored ? (
        <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-muted to-accent text-3xl font-semibold text-muted-foreground">
          {name.slice(0, 2).toUpperCase()}
        </div>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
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
        className="pointer-events-none absolute inset-0 z-[1] -translate-x-full -skew-x-12 bg-gradient-to-r from-transparent via-white/20 to-transparent transition-transform duration-700 ease-out group-hover:translate-x-full motion-reduce:hidden"
      />

      {/* Saved state, top-right (the common unsaved case shows nothing). */}
      {saved ? (
        <span className="absolute right-2 top-2 z-20 inline-flex items-center gap-1 rounded-full bg-primary/90 px-2 py-0.5 text-[11px] font-medium text-primary-foreground shadow-sm backdrop-blur">
          <Check className="h-3 w-3" />
          Saved
        </span>
      ) : null}

      {/* Trait filters: reveal on hover/focus, above the link so they filter.
          pointer-events gated so the invisible resting state never eats a
          click meant for the card. */}
      {traits.length ? (
        <div className="absolute left-2 top-2 z-20 flex max-w-[88%] flex-wrap gap-1 opacity-0 transition-opacity duration-200 [pointer-events:none] group-hover:opacity-100 group-hover:[pointer-events:auto] group-focus-within:opacity-100 group-focus-within:[pointer-events:auto]">
          {traits.slice(0, 2).map((t) => (
            <TraitChip key={t} label={t} />
          ))}
        </div>
      ) : null}

      {/* Stretched click target + the copy it carries. */}
      <Link
        href={href}
        className="absolute inset-0 z-10 flex flex-col justify-end gap-0.5 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <h3 className="line-clamp-2 text-[15px] font-bold leading-tight text-white drop-shadow-md">
          {name}
        </h3>
        {blurb ? (
          <p className="line-clamp-1 text-xs leading-snug text-white/75 drop-shadow">
            {blurb}
          </p>
        ) : null}
        <span
          className={cn(
            "mt-1.5 inline-flex w-fit items-center gap-1 rounded-full bg-primary px-2.5 py-1",
            "text-xs font-semibold text-primary-foreground shadow-lg shadow-primary/40",
            "translate-y-1 opacity-0 transition-all duration-300 ease-out",
            "group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100"
          )}
        >
          {saved ? "Continue" : "Start chatting"}
          <ArrowRight className="h-3.5 w-3.5" />
        </span>
      </Link>
    </div>
  );
}
