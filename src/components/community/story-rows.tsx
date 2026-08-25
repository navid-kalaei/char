import Link from "next/link";
import { publicAvatarApi } from "@/lib/api-urls";
import { publishedChatUrl } from "@/lib/community/urls";

/**
 * One published-story row, publisher already RESOLVED by the caller: each
 * surface owns its attribution rules (the character shelf renders "Anonymous",
 * a banned publisher's handle is dropped, …), so the component takes the final
 * `by` string rather than re-deciding decision-1 anonymity here.
 */
export interface StoryRowItem {
  publicId: string;
  title: string;
  /** "@handle" or "Anonymous" — final display string. */
  by: string;
  messageCount: number;
  forkCount: number;
  viewCount: number;
  /** The card whose avatar leads the row (§01): the LIVE catalog card on a
   *  single-character shelf, the frozen pinned card on the global index. */
  artCardId: string;
}

const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact" });

/**
 * The story-row list (wireframe §01) — one definition for the `/c/[id]` shelf,
 * the `/s/[id]` "more stories" rail, and the `/s` index. Server component;
 * every row is one link.
 */
export function StoryRows({ rows }: { rows: StoryRowItem[] }) {
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((c) => (
        <li key={c.publicId}>
          <Link
            href={publishedChatUrl(c.publicId, c.title)}
            className="flex items-center gap-3.5 rounded-xl border border-border bg-card/60 px-3.5 py-3 transition-colors hover:bg-secondary/40"
          >
            {/* §01: every story row leads with the character art. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={publicAvatarApi(c.artCardId)}
              alt=""
              width={40}
              height={50}
              className="h-[50px] w-10 shrink-0 rounded-lg border border-border/60 object-cover object-top"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{c.title}</p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                {c.by}
                {` · ${c.messageCount} ${c.messageCount === 1 ? "message" : "messages"}`}
                {c.forkCount > 0
                  ? ` · ⑂ ${c.forkCount} ${c.forkCount === 1 ? "fork" : "forks"}`
                  : ""}
              </p>
            </div>
            <span className="flex shrink-0 items-center gap-3.5 text-[11px] tabular-nums text-muted-foreground">
              {c.viewCount > 0 ? <span>◔ {NUMBER_FORMAT.format(c.viewCount)}</span> : null}
              <span aria-hidden className="text-muted-foreground/50">
                ›
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
