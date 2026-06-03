import Link from "next/link";
import { Check } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { CharacterPortrait } from "@/components/character-portrait";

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

function SavedBadge({ saved }: { saved: boolean }) {
  return saved ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
      <Check className="h-3 w-3" />
      Saved
    </span>
  ) : (
    <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
      Public
    </span>
  );
}

/** Poster-style character card. Fills its parent — the parent sets the width
 *  (a fixed track in a row, a grid cell in the full catalog). */
export function DiscoverCard({
  name,
  avatarPath,
  blurb,
  traits,
  saved,
  href,
}: DiscoverCardData) {
  return (
    <Link href={href} className="group block h-full focus-visible:outline-none">
      <Card className="flex h-full flex-col overflow-hidden transition-all group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
        <CharacterPortrait
          src={avatarPath}
          name={name}
          fallback={name.slice(0, 2).toUpperCase()}
          className="aspect-[3/4] w-full"
        />
        <CardHeader className="gap-0.5 pb-2 pt-3">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="truncate text-base">{name}</CardTitle>
            <SavedBadge saved={saved} />
          </div>
          <CardDescription className="text-xs">
            {saved ? "In your library — open to chat" : "From the public library"}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex-1 space-y-2 pt-0">
          {blurb ? (
            <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
              {blurb}
            </p>
          ) : null}
          {traits.length ? (
            <div className="flex flex-wrap gap-1">
              {traits.slice(0, 3).map((t) => (
                <span
                  key={t}
                  className="rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-[11px] font-medium leading-4 text-primary"
                >
                  {t}
                </span>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </Link>
  );
}
