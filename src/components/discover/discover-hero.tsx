import Link from "next/link";
import { ArrowRight, Check, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TraitChip } from "./trait-chip";
import {
  CharacterPeekButton,
  type CharacterPeekData,
} from "./character-peek";

export interface DiscoverHeroData {
  id: string;
  name: string;
  /** One-line hook (templated prose); may be "". */
  hook: string;
  traits: string[];
  avatarPath: string;
  saved: boolean;
  href: string;
  /** CTA label, e.g. "Start chatting" / "Continue chatting". */
  cta: string;
  /** Full-profile payload for the "Full profile" peek dialog. */
  peek?: CharacterPeekData;
}

/**
 * The cinematic featured-character spotlight at the top of Discover. A grid
 * says "database"; a hero says "look at *this* one" — the card art is the
 * product's best visual asset, so it gets the largest stage with a single,
 * obvious next step.
 *
 * The whole banner is lit by the character: a blurred, color-rich copy of the
 * art fills the full width as a backdrop (so the copy side is never a flat
 * black void), the crisp portrait sits on the leading edge and melts into that
 * backdrop, and the text rides a soft scrim on top. Rotates daily (see the
 * page's hero selection).
 */
export function DiscoverHero({
  name,
  hook,
  traits,
  avatarPath,
  saved,
  href,
  cta,
  peek,
}: DiscoverHeroData) {
  return (
    <section className="relative isolate overflow-hidden rounded-2xl border border-white/10 shadow-2xl shadow-black/40 ring-1 ring-white/5">
      {/* Backdrop: a blurred, darkened wash of the art that fills the entire
          banner — kills the dead space and floods the copy side with the
          character's own colour. Decorative; hidden from AT. */}
      <div aria-hidden className="absolute inset-0 -z-10">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={avatarPath}
          alt=""
          className="animate-aura h-full w-full scale-125 object-cover object-top opacity-70 blur-2xl saturate-[1.7]"
        />
        {/* Keep the character's colour flooding the copy side: a light veil
            unifies the wash, a left→right ramp darkens just enough behind the
            text for legibility, and a bottom vignette adds depth. */}
        <div className="absolute inset-0 bg-gradient-to-r from-background/20 via-background/40 to-background/70" />
        <div className="absolute inset-0 bg-gradient-to-t from-background/60 via-transparent to-background/10" />
      </div>

      <div className="grid md:grid-cols-2">
        <div className="group/art relative aspect-[16/11] overflow-hidden md:aspect-auto md:min-h-[27rem]">
          {/* The crisp portrait, masked at its trailing edge so it melts into
              the blurred backdrop (same art) — a lush dissolve, no hard seam. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={avatarPath}
            alt={name}
            className="hero-portrait-fade absolute inset-0 h-full w-full object-cover object-top transition-transform duration-700 ease-out group-hover/art:scale-105"
          />
        </div>

        <div className="relative flex flex-col justify-center gap-4 p-6 md:p-10">
          <div className="flex w-fit items-center gap-1.5 rounded-full border border-primary/40 bg-primary/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-primary shadow-sm backdrop-blur">
            <Sparkles className="h-3.5 w-3.5" />
            Featured today
          </div>
          <h2 className="text-4xl font-bold tracking-tight drop-shadow-sm md:text-6xl">
            {name}
          </h2>
          {hook ? (
            <p className="line-clamp-3 max-w-prose text-sm leading-relaxed text-muted-foreground md:text-base">
              {hook}
            </p>
          ) : null}
          {traits.length ? (
            <div className="flex flex-wrap gap-1.5">
              {traits.slice(0, 4).map((t) => (
                <TraitChip key={t} label={t} size="md" />
              ))}
            </div>
          ) : null}
          {/* Mobile: both CTAs go full-width and stack (equal width, big tap
              targets) instead of two ragged different-width buttons. sm+:
              back to an inline row (desktop unchanged). */}
          <div className="mt-1 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <Link href={href} className="w-full sm:w-auto">
              <Button
                size="lg"
                className="group/cta w-full gap-2 shadow-lg shadow-primary/30 transition-shadow hover:shadow-xl hover:shadow-primary/40 sm:w-auto"
              >
                {cta}
                <ArrowRight className="h-4 w-4 transition-transform group-hover/cta:translate-x-0.5" />
              </Button>
            </Link>
            {peek ? (
              <CharacterPeekButton
                peek={peek}
                label="Full profile"
                className="w-full border-white/15 bg-white/5 backdrop-blur hover:bg-white/15 sm:w-auto"
              />
            ) : null}
            {saved ? (
              <span className="inline-flex w-full items-center justify-center gap-1 text-xs font-medium text-muted-foreground sm:w-auto sm:justify-start">
                <Check className="h-3.5 w-3.5 text-primary" />
                Already in your library
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
