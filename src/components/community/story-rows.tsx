import Link from "next/link";
import { Eye, GitBranch, Heart, MessageSquare } from "lucide-react";
import { publicAvatarApi } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";
import { publishedChatUrl } from "@/lib/community/urls";
import { cn } from "@/lib/utils";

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

export const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact" });

/** The counters a story carries. `reactions` is the sum over its messages
 *  (`getStoryReactionCountMap`); the rest are the row's own columns. */
export type StoryMetric = "reactions" | "views" | "forks" | "messages";

const STATS: { key: StoryMetric; Icon: typeof Heart; one: string; many: string }[] = [
  { key: "reactions", Icon: Heart, one: "reaction", many: "reactions" },
  { key: "views", Icon: Eye, one: "view", many: "views" },
  { key: "forks", Icon: GitBranch, one: "fork", many: "forks" },
  { key: "messages", Icon: MessageSquare, one: "message", many: "messages" },
];

/**
 * The ONE stat strip every story surface renders (rail rows + the index card),
 * so views, forks, messages and reactions carry the same icon, order and
 * wording everywhere. Zero-dropped, as everywhere in the app — EXCEPT the
 * metric that ordered the list (`emphasis`), which always shows, zero
 * included, in the foreground: a list sorted by views must show the views.
 * Messages always show when given (a published chat has at least one); a
 * surface whose message count lives elsewhere (the chats list's published
 * line) simply omits it. Icons are the shared lucide set with the words for
 * assistive tech, not dingbats.
 */
export function StoryStats({
  viewCount = 0,
  forkCount = 0,
  messageCount,
  reactionCount = 0,
  emphasis = null,
  className,
}: {
  viewCount?: number;
  forkCount?: number;
  messageCount?: number;
  reactionCount?: number;
  emphasis?: StoryMetric | null;
  className?: string;
}) {
  const values: Record<StoryMetric, number | undefined> = {
    reactions: reactionCount,
    views: viewCount,
    forks: forkCount,
    messages: messageCount,
  };
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground",
        className,
      )}
    >
      {STATS.map(({ key, Icon, one, many }) => {
        const n = values[key];
        if (n === undefined) return null;
        if (n === 0 && key !== "messages" && key !== emphasis) return null;
        const label = `${n} ${n === 1 ? one : many}`;
        return (
          <span
            key={key}
            title={label}
            className={cn(
              "flex items-center gap-1",
              key === emphasis && "font-semibold text-foreground",
            )}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden />
            <span aria-hidden>{NUMBER_FORMAT.format(n)}</span>
            <span className="sr-only">{label}</span>
          </span>
        );
      })}
    </div>
  );
}

/**
 * The compact story-row list (wireframe §01) — one definition for the
 * `/c/[id]` shelf and the `/s/[id]` "more stories" rail, both of which sit on
 * a page that IS the character, so the row carries no character link. The
 * global `/s` index uses the richer `StoryCards`. Server component; every row
 * is one link.
 */
export function StoryRows({ rows }: { rows: StoryRowItem[] }) {
  return (
    <ul className="ph-no-capture flex flex-col gap-2.5">
      {rows.map((c) => (
        <li key={c.publicId}>
          <Link
            href={publishedChatUrl(c.publicId, c.title)}
            className="flex items-center gap-3.5 rounded-xl border border-border bg-card/60 px-3.5 py-3 transition-colors hover:border-foreground/20 hover:bg-secondary/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* §01: every story row leads with the character art. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={publicAvatarApi(c.artCardId, AVATAR_PEEK_WIDTH)}
              alt=""
              width={40}
              height={50}
              loading="lazy"
              decoding="async"
              className="h-[50px] w-10 shrink-0 rounded-lg border border-border/60 object-cover object-top"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{c.title}</p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{c.by}</p>
              <StoryStats
                viewCount={c.viewCount}
                forkCount={c.forkCount}
                messageCount={c.messageCount}
                className="mt-1.5 text-[11px]"
              />
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
