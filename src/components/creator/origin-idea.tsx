import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { creatorIdeaSparkUrl, creatorIdeaUrl } from "@/lib/app-urls";
import { IdeaQuote } from "@/app/(app)/ideas/creator-states";
import type { OriginIdea } from "@/lib/characters/creator-store";
import { cn } from "@/lib/utils";

/**
 * "Where did this character come from?" — the idea it was built under, and the
 * door to build more from it. ONE declaration for every surface that describes
 * an owned character (the library peek, the chat sheet, the editor header);
 * the host supplies its own section heading, this is the body.
 *
 * `text` arrives templated for display by the host's server loader, like the
 * rest of that surface's prose. Owner-only by construction: the read behind it
 * is scoped by userId, and both links land on pages that 404 a foreign ref.
 */
export function OriginIdeaBlock({ origin, className }: { origin: OriginIdea; className?: string }) {
  return (
    // ph-no-capture: the sentence is what the user typed (18+ masking
    // invariant), and one host — the peek dialog — is a portal.
    <div className={cn("ph-no-capture flex flex-col gap-1.5 text-sm leading-relaxed", className)}>
      {origin.text ? (
        <IdeaQuote className="text-pretty">{origin.text}</IdeaQuote>
      ) : (
        <em className="text-muted-foreground">pure inspiration — no words</em>
      )}
      {/* Adjacent text-sized links: 24px rows on touch (S6, like app-footer). */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs pointer-coarse:gap-y-0 pointer-coarse:*:py-1">
        <Link
          href={creatorIdeaUrl(origin.ideaRef)}
          className="touch-zone inline-flex items-center gap-1 font-medium text-primary hover:underline"
        >
          Make more from this idea
          <ArrowRight className="h-3 w-3" aria-hidden />
        </Link>
        <Link href={creatorIdeaSparkUrl(origin.ideaRef)} className="touch-zone text-muted-foreground hover:underline">
          Edit idea
        </Link>
      </div>
    </div>
  );
}
