import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { Card } from "@/components/ui/card";
import { CharacterPortrait } from "@/components/character-portrait";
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
 * Poster-style character card. The whole tile is one big Link to chat; on hover
 * it lifts, glows, and floats a "Start chatting" cue over the art so the next
 * step is unmistakable. The card stays a server component — every interaction
 * here is pure CSS (group-hover/focus), so a dense grid of these stays cheap.
 *
 * Fills its parent — the parent sets the width (a fixed track in a row, a grid
 * cell in the full catalog). Trait chips sit OUTSIDE the Link (a chip is its own
 * filter button, and a <button> can't live inside an <a>); focus-within keeps
 * the whole card lit while either is focused.
 */
export function DiscoverCard({
  name,
  avatarPath,
  blurb,
  traits,
  saved,
  href,
}: DiscoverCardData) {
  return (
    <Card className="group relative flex h-full flex-col overflow-hidden border-border/70 transition-all duration-200 hover:-translate-y-1 hover:border-primary/40 hover:shadow-xl hover:shadow-primary/10 focus-within:-translate-y-1 focus-within:border-primary/40 focus-within:shadow-xl">
      <Link
        href={href}
        className="flex flex-1 flex-col rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <div className="relative overflow-hidden">
          <CharacterPortrait
            src={avatarPath}
            name={name}
            fallback={name.slice(0, 2).toUpperCase()}
            className="aspect-[3/4] w-full"
          />

          {/* Saved state lives on the art so it never steals width from the
              name below — the common case (unsaved) shows no badge at all. */}
          {saved ? (
            <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-primary/90 px-2 py-0.5 text-[11px] font-medium text-primary-foreground shadow-sm backdrop-blur">
              <Check className="h-3 w-3" />
              In library
            </span>
          ) : null}

          {/* The tempting cue. Purely decorative (pointer-events-none) — the
              whole card is the link, this just makes the click obvious. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex translate-y-1 justify-center pb-2.5 opacity-0 transition-all duration-200 group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100">
            <span className="inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground shadow-lg shadow-primary/30">
              {saved ? "Continue" : "Start chatting"}
              <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-1 px-3 pb-2 pt-2.5">
          <h3 className="truncate text-sm font-semibold leading-tight">{name}</h3>
          {blurb ? (
            <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
              {blurb}
            </p>
          ) : null}
        </div>
      </Link>

      {traits.length ? (
        <div className="flex flex-wrap gap-1 px-3 pb-3">
          {traits.slice(0, 3).map((t) => (
            <TraitChip key={t} label={t} />
          ))}
        </div>
      ) : null}
    </Card>
  );
}
