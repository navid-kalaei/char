import Link from "next/link";
import { MessageSquarePlus } from "lucide-react";
import { publicAvatarApi } from "@/lib/api-urls";
import { AVATAR_TILE_WIDTH } from "@/lib/images/avatar-sizes";
import { characterUrl, publishedChatUrl, startChatUrl } from "@/lib/community/urls";
import { formatRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { AttributionChip, type Attribution } from "@/components/community/attribution-chip";
import { ForkRowButton } from "@/components/community/fork-chat";
import { StoryStats, type StoryMetric } from "@/components/community/story-rows";

/** One `/s` index card — everything resolved by the page, nothing re-decided here. */
export interface StoryCardItem {
  publicId: string;
  title: string;
  /** The card's one blurb line: the publisher's own description when they
   *  wrote one, else the story's opening line (its character's first reply,
   *  `storyOpenings` + `plainExcerpt`), else nothing — never a placeholder. A
   *  union rather than one string so the opening can be credited to its
   *  speaker and a new blurb source is a compile error here, not a silent
   *  unlabelled line (rule 5). */
  blurb: { kind: "description"; text: string } | { kind: "opening"; text: string } | null;
  /** Decision-1 anonymity already applied by the caller (an anonymous row
   *  arrives as `{ kind: "anonymous" }`; the chip never sees a user id). */
  attribution: Attribution;
  characterName: string;
  /** The live catalog character — the name link and the Chat door. */
  characterPublicId: string;
  /** The frozen pinned card whose art leads the row. */
  artCardId: string;
  messageCount: number;
  forkCount: number;
  viewCount: number;
  reactionCount: number;
  publishedAt: number;
}

/** What the Continue (fork) confirm needs about the VIEWER — one object for
 *  every row, so the page resolves session + persona once. */
export interface StoryCardViewer {
  signedIn: boolean;
  personaName: string | null;
  /** Where a signed-out fork's sign-in prompt returns to (this view's URL). */
  returnTo: string;
}

/** What the list is ordered by, so the card can put that fact in the
 *  foreground: a counter (always rendered, zero included) or the date. */
export type StoryEmphasis = StoryMetric | "published";

/** Above-the-fold portraits load eagerly; the rest wait for the scroll. */
const EAGER_PORTRAITS = 4;

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

/**
 * The `/s` index list (the rows the user complained about, 2026-09-20). One
 * card = one story, and the WHOLE card opens it: the title link is stretched
 * over the card (`after:absolute after:inset-0`), so Cmd-click, middle-click
 * and the keyboard all work on a real anchor and there is no `<div onClick>`.
 * Every other door on the card is its own real link or button, lifted above
 * the stretched anchor with `relative z-10` (nested anchors are invalid HTML;
 * siblings are not): the creator chip → their profile, the character name →
 * the character sheet, Continue → the fork confirm, Chat → a fresh chat with
 * the character. Server component; only the fork trigger is client.
 */
export function StoryCards({
  rows,
  emphasis,
  viewer,
}: {
  rows: StoryCardItem[];
  emphasis: StoryEmphasis | null;
  viewer: StoryCardViewer;
}) {
  return (
    <ul className="ph-no-capture flex flex-col gap-3">
      {rows.map((c, i) => {
        const storyHref = publishedChatUrl(c.publicId, c.title);
        const published = new Date(c.publishedAt);
        return (
          <li
            key={c.publicId}
            className="group relative flex gap-3.5 rounded-xl border border-border bg-card/60 p-3.5 transition-colors hover:border-foreground/20 hover:bg-secondary/40 sm:gap-4 sm:p-4"
          >
            {/* §01: the character art leads. Part of the story's hit area (the
                stretched title link covers it); the character's own doors are
                the name and Chat, below. */}
            {/* 72×96 css px — past the peek band on its tall side, so the tile. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={publicAvatarApi(c.artCardId, AVATAR_TILE_WIDTH)}
              alt=""
              width={64}
              height={84}
              loading={i < EAGER_PORTRAITS ? "eager" : "lazy"}
              decoding="async"
              className="h-[84px] w-16 shrink-0 rounded-lg border border-border/60 object-cover object-top sm:h-24 sm:w-[72px]"
            />

            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-3">
                {/* line-clamp on the heading, not the anchor: the clamp's
                    overflow:hidden must not sit on the element that owns the
                    stretched ::after. */}
                <h3 className="line-clamp-2 min-w-0 text-[15px] font-semibold leading-snug text-pretty">
                  <Link
                    href={storyHref}
                    className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-ring"
                  >
                    {c.title}
                  </Link>
                </h3>
                <time
                  dateTime={published.toISOString()}
                  title={`Published ${DATE_FORMAT.format(published)}`}
                  className={cn(
                    "shrink-0 text-xs tabular-nums",
                    emphasis === "published"
                      ? "font-semibold text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {formatRelativeTime(c.publishedAt)}
                </time>
              </div>

              {c.blurb ? (
                <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
                  {c.blurb.kind === "opening" ? (
                    // The speaker in the foreground so a quoted line reads as
                    // the character's, not the publisher's summary.
                    <span className="font-medium text-foreground/80">{`${c.characterName}: `}</span>
                  ) : null}
                  {c.blurb.text}
                </p>
              ) : null}

              {/* Who and with whom — both real links, above the stretched anchor. */}
              <div className="relative z-10 mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <AttributionChip attribution={c.attribution} size="compact" />
                <span aria-hidden>·</span>
                <span className="min-w-0 truncate">
                  with{" "}
                  <Link
                    href={characterUrl(c.characterPublicId, c.characterName)}
                    className="rounded-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {c.characterName}
                  </Link>
                </span>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
                <StoryStats
                  viewCount={c.viewCount}
                  forkCount={c.forkCount}
                  messageCount={c.messageCount}
                  reactionCount={c.reactionCount}
                  emphasis={emphasis === "published" ? null : emphasis}
                />
                <div className="relative z-10 flex gap-2 max-sm:w-full">
                  <ForkRowButton
                    publicId={c.publicId}
                    messageCount={c.messageCount}
                    characterName={c.characterName}
                    characterAvatarUrl={publicAvatarApi(c.artCardId)}
                    personaName={viewer.personaName}
                    signedIn={viewer.signedIn}
                    returnTo={viewer.returnTo}
                    className="max-sm:flex-1"
                  />
                  {/* /start/[id] self-gates (login, 18+, onboarding) — the same
                      door the story page and Discover use. */}
                  <Link
                    href={startChatUrl(c.characterPublicId)}
                    aria-label={`Start your own chat with ${c.characterName}`}
                    title={`Start your own chat with ${c.characterName}`}
                    data-attr="stories:start-chat"
                    className={cn(
                      buttonVariants({ variant: "secondary", size: "sm" }),
                      "gap-1.5 px-3 text-xs font-semibold max-sm:flex-1",
                    )}
                  >
                    <MessageSquarePlus className="size-3.5" aria-hidden />
                    Chat
                  </Link>
                </div>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
