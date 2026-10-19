"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { FadeInImage } from "@/components/fade-in-image";
import { CHATS_PATH } from "@/lib/app-urls";
import { avatarSized } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";

export interface ResumeCardData {
  /** The viewer's own lineage id — stable React key. */
  id: string;
  name: string;
  avatarPath: string;
  /** Straight into the resumable chat. */
  href: string;
  /** Last thing said in that chat; "" when the chat has no messages. */
  snippet: string;
}

/**
 * "Jump back in" — the row that leads Discover for a signed-in viewer with
 * conversations in flight. Re-engagement beats discovery: the snippet is the
 * cliffhanger, and the whole card resumes the chat in one tap. Rendered only
 * when there is something to resume (never an empty shelf), so a logged-out or
 * brand-new viewer just gets the toolbar + grid.
 *
 * Mobile scrolls horizontally with the next card deliberately cut off (the
 * clipped edge is what invites the swipe); sm+ it becomes a plain 2/4-up grid.
 */
export function DiscoverResumeRow({ items }: { items: ResumeCardData[] }) {
  if (!items.length) return null;

  return (
    <section className="space-y-2">
      <div className="flex items-baseline gap-3">
        <h2 className="text-sm font-medium text-muted-foreground">Jump back in</h2>
        <Link
          href={CHATS_PATH}
          className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          See all
          <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      {/* -mx-4/px-4 lets the scroll track bleed to the viewport edge on mobile so
          the cut card reads as "more over here", not as a clipped layout. */}
      <ul className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-4">
        {items.map((it) => (
          <li key={it.id} className="w-[72%] shrink-0 snap-start sm:w-auto">
            <Link
              href={it.href}
              className="group flex items-center gap-3 rounded-xl border bg-card/60 p-2 transition-colors hover:border-primary/50 hover:bg-card focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ResumeThumb name={it.name} avatarPath={it.avatarPath} />
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold group-hover:text-primary">
                  {it.name}
                </div>
                {it.snippet ? (
                  <div className="truncate text-xs text-muted-foreground">
                    “{it.snippet}”
                  </div>
                ) : (
                  <div className="truncate text-xs text-muted-foreground">
                    Pick up where you left off
                  </div>
                )}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The card's thumbnail. Characters imported without art have an avatarPath
 *  that 404s, so fall back to initials rather than a broken-image icon (same
 *  rule the poster card follows). */
function ResumeThumb({ name, avatarPath }: { name: string; avatarPath: string }) {
  const [errored, setErrored] = React.useState(false);
  const box = "h-14 w-11 shrink-0 rounded-md bg-muted";

  if (errored) {
    return (
      <div
        className={`${box} flex items-center justify-center text-xs font-semibold text-muted-foreground`}
      >
        {name.slice(0, 2).toUpperCase()}
      </div>
    );
  }
  return (
    <span className={`${box} relative block overflow-hidden`}>
      <FadeInImage
        src={avatarSized(avatarPath, AVATAR_PEEK_WIDTH)}
        alt=""
        loading="lazy"
        onError={() => setErrored(true)}
        className="h-full w-full object-cover object-top"
      />
    </span>
  );
}
