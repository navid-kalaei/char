"use client";

// The studio home (/studio, hi-fi v3 §04 "Standalone home") — a CAST PICKER,
// not a second Discover: centered hero + the FINDER (studio-finder.tsx — a
// combobox whose list is the ONE search on the page; "View all" and "Browse
// all" open it pre-scoped), "Try with <name>" prompt starters, ONE row of the
// 3 most recently used characters + a dashed "+ New character" card, a "Recent
// work" row of the viewer's newest images, and the generable community grid
// with filter chips. Everyone sees it (the page never redirects); picking any
// character goes straight into its studio session, and the first card of the
// row is the resume door. The page never reshapes under a query: the finder's
// list does the searching, so the sections below stay put.

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Plus } from "lucide-react";
import { IDEA_NEW_PATH, MY_IMAGES_PATH, myImageUrl, studioUrl } from "@/lib/app-urls";
import { withParam } from "@/lib/url-params";
import { formatRelativeTime } from "@/lib/relative-time";
import { studioCommunityApi } from "@/lib/api-urls";
import { usePagedQuery } from "@/lib/hooks/use-paged-query";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { useCloneAndGo } from "@/components/studio/studio-community-browse";
import { StudioFinder, useStudioFinder } from "@/components/studio/studio-finder";
import { communityMeta, mineMeta } from "@/components/studio/studio-finder-rows";
import { StudioTile } from "@/components/studio/studio-tile";
import { assertNever, cn } from "@/lib/utils";
import {
  StudioCommunityPageSchema,
  type StudioCommunityList,
  type StudioPickerPage,
} from "@/lib/studio/studio-schema";
import type { GeneratedImageView } from "@/lib/validators";

/** The design's one-row cast strip: 3 recents + the "+ New character" card. */
const RECENT_ROW = 3;
/** Community grid cap: 2 six-wide rows, the last cell being "browse all →". */
const GRID_CAP = 11;
/** The community section renders only from this many generable characters —
 *  roughly one phone row. Below it a heading over one card reads as nothing,
 *  and nothing is lost: the finder's Community scope reaches them regardless.
 *  Launch-empty reality, self-healing as creators opt in. */
const COMMUNITY_SECTION_MIN = 4;
/** Below one full six-wide row the filter chips have nothing to filter: four
 *  chips over one or two cards read as a broken page, not a browse surface. */
const COMMUNITY_CHIPS_MIN = 6;

// The app-wide section-label convention (sans, xs, tracked caps) — the mockup's
// 10px mono microtype read as "off" next to every other surface.
const SECTION_LABEL = "text-xs font-semibold uppercase tracking-wide text-muted-foreground";

/** The community filter chips, exactly as designed. Popular is the rows the
 *  page rendered with (the server rank); Trending asks the server for the
 *  chats order (an explicit user-chosen sort, not a surface disagreeing with
 *  the rank); the rest are tag filters — both over the WHOLE opted-in set,
 *  never over the rows this page holds. */
const COMMUNITY_CHIPS = [
  { key: "popular", label: "Popular" },
  { key: "trending", label: "Trending" },
  { key: "fantasy", label: "Fantasy" },
  { key: "anime", label: "Anime" },
] as const;
type CommunityChip = (typeof COMMUNITY_CHIPS)[number]["key"];

/** The community list a chip shows; null = the rows the page rendered with. */
function communityChipUrl(chip: CommunityChip): string | null {
  switch (chip) {
    case "popular":
      return null;
    case "trending":
      return studioCommunityApi({ q: "", chip: "all", sort: "chats" });
    case "fantasy":
    case "anime":
      return studioCommunityApi({ q: "", chip: `tag:${chip}` });
    default:
      return assertNever(chip);
  }
}

export function StudioHome({
  mine,
  community,
  recent,
  starters,
}: {
  /** The first own characters in the studio order (studio recency → chat
   *  recency) + the library count — never the whole library; the finder's
   *  list pages the rest from the server. */
  mine: StudioPickerPage;
  /** The first opted-in community rows by the server rank + how many exist
   *  (rule 13: null = the read failed). */
  community: StudioCommunityList | null;
  /** The viewer's newest images (rule 13 discriminant): `null` = the read
   *  failed and the section says so; `[]` = nothing yet and it hides. */
  recent: GeneratedImageView[] | null;
  /** Server-sampled opener prompts (suggestion-chips.ts). A tap opens the top
   *  character's studio with the prompt SEEDED in the composer — never sent:
   *  a paid generation must not fire off a link click. */
  starters: string[];
}) {
  const [chip, setChip] = React.useState<CommunityChip>("popular");
  const finder = useStudioFinder();
  const { pick, busyId, error } = useCloneAndGo();

  // "View all" used to expand the row in place — 39 characters became ten rows
  // of cards on the page. The full roster lives in the finder's list.
  const shownMine = mine.items.slice(0, RECENT_ROW);
  const hiddenMine = mine.total - shownMine.length;
  // The starters open the SAME character the row leads with — the resume door —
  // so the label names it and a tap lands where "Continue" would.
  const top = mine.items[0];

  const communityTotal = community?.total ?? 0;
  const chipUrl = communityChipUrl(chip);
  const chipped = usePagedQuery(chipUrl, StudioCommunityPageSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (row) => row.publicId,
  });
  // A failed chip is its own state with a retry (rule 13), never "No matches".
  const chipFailed =
    chipUrl !== null && chipped.error !== undefined && (chipped.stale || chipped.rows.length === 0);
  // Until a chip's first page lands, the grid keeps what it showed.
  const chipPending = chipUrl !== null && chipped.isLoading;
  const shownCommunity =
    chipUrl === null || chipPending ? (community?.items ?? []) : chipped.rows;

  return (
    <main className="mx-auto w-full max-w-4xl px-6 pb-16 pt-12">
      {/* Hero: heading + the finder, centered. */}
      <div className="flex flex-col items-center gap-4 text-center">
        <h1 className="text-balance text-2xl font-bold tracking-tight sm:text-3xl">
          Who are we creating today?
        </h1>
        <StudioFinder mine={mine} community={community} finder={finder} />
        {/* Prompt starters — ONE quiet line (pill chips wrapped to three rows
            and outweighed the search box). Hidden for a user with no character
            yet (nothing to open). Plain small text wraps on a phone — a couple
            of short lines, not a cut-off scroller. */}
        {top && starters.length > 0 ? (
          <p className="flex w-full flex-wrap items-baseline justify-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="flex-none">Try with {top.name}:</span>
            {starters.map((text) => (
              <Link
                key={text}
                href={withParam(studioUrl(top.ref), "prompt", text)}
                // Same no-prefetch rule as the cast tiles (StudioTile).
                prefetch={false}
                className="flex-none rounded-sm underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2"
              >
                {text}
              </Link>
            ))}
          </p>
        ) : null}
      </div>

      {/* My characters — one row: 3 most recently used + New character. */}
      <section className="mt-9">
        <div className="flex items-baseline">
          <h2 className={SECTION_LABEL}>My characters · {mine.total}</h2>
          {hiddenMine > 0 ? (
            <button
              type="button"
              onClick={() => finder.openWith("mine")}
              className="ml-auto text-xs font-medium text-primary hover:underline"
            >
              View all
            </button>
          ) : null}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {shownMine.map((c, i) => (
            <StudioTile
              key={c.ref}
              href={studioUrl(c.ref)}
              avatarPath={c.avatarPath}
              name={c.name}
              // The most recently used character leads the row and its door
              // resumes the active session — so the first card IS "jump back
              // in" (a separate banner used to repeat it on its own row).
              meta={
                i === 0 && c.studioUsedAt > 0
                  ? `Continue · ${formatRelativeTime(c.studioUsedAt)}`
                  : mineMeta(c)
              }
            />
          ))}
          <Link
            href={IDEA_NEW_PATH}
            className="flex min-h-[104px] flex-col items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed px-2 text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
          >
            <Plus className="h-5 w-5" aria-hidden />
            <span className="text-xs font-medium">New character</span>
          </Link>
        </div>
      </section>

      {/* Recent work — the studio's OUTPUT, on its own home. One row of the
          newest images across every subject; each tile opens the image's
          private page, "View all" is My images. Hides only when there is
          genuinely nothing yet; a failed read says so (never "no images").
          ph-no-capture: generated art (behavior-tracking.md masking rule). */}
      {recent === null || recent.length > 0 ? (
        <section className="ph-no-capture mt-10">
          <div className="flex items-baseline">
            <h2 className={SECTION_LABEL}>Recent work</h2>
            <Link
              href={MY_IMAGES_PATH}
              className="ml-auto text-xs font-medium text-primary hover:underline"
            >
              View all
            </Link>
          </div>
          {recent === null ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              Couldn’t load your recent images.{" "}
              <Link href={MY_IMAGES_PATH} className="underline underline-offset-2">
                Open My images
              </Link>
            </p>
          ) : (
            <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-6">
              {recent.map((img) => (
                <Link
                  key={img.id}
                  href={myImageUrl(img.id)}
                  // The viewer page has no loading boundary — prefetch buys
                  // nothing (same call as the library thumb).
                  prefetch={false}
                  aria-label={img.subjectName ? `Open image of ${img.subjectName}` : "Open image"}
                  className="block aspect-[3/4] overflow-hidden rounded-9 border bg-muted/30 opacity-90 transition-opacity hover:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route */}
                  <img src={img.tileUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                </Link>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {/* From the community — generable characters only; hides below the
          minimum (launch-empty reality; a failed read hides too — the finder's
          list is where failure explains itself). */}
      {communityTotal >= COMMUNITY_SECTION_MIN ? (
        <section className="mt-10">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className={cn(SECTION_LABEL, "mr-2 flex-none")}>From the community</h2>
            {communityTotal >= COMMUNITY_CHIPS_MIN ? (
              <div className="flex flex-wrap gap-1.5 sm:ml-auto">
                {COMMUNITY_CHIPS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setChip(c.key)}
                    aria-pressed={chip === c.key}
                    className={cn(
                      "min-h-8 shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-9",
                      chip === c.key
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    )}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {error ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {chipFailed ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              Couldn’t load these characters.{" "}
              <button
                type="button"
                onClick={chipped.refresh}
                className="underline underline-offset-2"
              >
                Try again
              </button>
            </p>
          ) : shownCommunity.length === 0 ? (
            <p className="mt-3 text-xs text-muted-foreground">No matches.</p>
          ) : (
            // Two per row on a phone, like the cast grid above (M-8): three
            // cut names to ~65px at 320.
            <div
              aria-busy={chipPending || undefined}
              className={cn(
                "mt-3 grid grid-cols-2 gap-3 transition-opacity sm:grid-cols-4 lg:grid-cols-6",
                chipPending && "opacity-60",
              )}
            >
              {shownCommunity.slice(0, GRID_CAP).map((c) => (
                <StudioTile
                  key={c.publicId}
                  onClick={() => void pick(c.publicId)}
                  disabled={busyId !== null}
                  busy={busyId === c.publicId}
                  avatarPath={c.avatarPath}
                  name={c.name}
                  meta={busyId === c.publicId ? "Opening…" : communityMeta(c)}
                />
              ))}
              {/* A door only when there is more behind it: with every card
                  already on the page, "Browse all" opened a modal of the same
                  cards. */}
              {communityTotal > GRID_CAP ? (
                <button
                  type="button"
                  onClick={() => finder.openWith("community")}
                  className="flex min-h-[88px] items-center justify-center gap-1 rounded-xl border-[1.5px] border-dashed px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
                >
                  Browse all
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
          )}
        </section>
      ) : null}
    </main>
  );
}
