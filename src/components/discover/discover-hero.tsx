import Link from "next/link";
import { Check, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";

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
}

/**
 * The cinematic featured-character spotlight at the top of Discover. A grid
 * says "database"; a hero says "look at *this* one" — the card art is the
 * product's best visual asset, so it gets the largest stage with a single,
 * obvious next step. Rotates daily (see the page's hero selection).
 */
export function DiscoverHero({
  name,
  hook,
  traits,
  avatarPath,
  saved,
  href,
  cta,
}: DiscoverHeroData) {
  return (
    <section className="relative overflow-hidden rounded-2xl border bg-card shadow-sm">
      <div className="grid md:grid-cols-2">
        <div className="relative aspect-[16/10] md:aspect-auto md:min-h-[24rem]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={avatarPath}
            alt={name}
            className="absolute inset-0 h-full w-full object-cover object-top"
          />
          {/* Blend the art into the copy panel: upward on mobile (stacked),
              rightward on desktop (side-by-side). */}
          <div className="absolute inset-0 bg-gradient-to-t from-card via-card/30 to-transparent md:bg-gradient-to-r md:from-transparent md:via-transparent md:to-card" />
        </div>

        <div className="relative flex flex-col justify-center gap-4 p-6 md:p-10">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-primary">
            <Sparkles className="h-3.5 w-3.5" />
            Featured today
          </div>
          <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">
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
                <span
                  key={t}
                  className="rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium leading-5 text-primary"
                >
                  {t}
                </span>
              ))}
            </div>
          ) : null}
          <div className="mt-1 flex items-center gap-3">
            <Link href={href}>
              <Button size="lg">{cta}</Button>
            </Link>
            {saved ? (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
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
