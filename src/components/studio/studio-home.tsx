"use client";

// The studio home (/studio, hi-fi v3 §04 "Standalone home") — a CAST PICKER,
// not a second Discover: centered hero + search, ONE row of the 3 most
// recently used characters + a dashed "+ New character" card, and the
// generable community grid with filter chips. Only a user with no studio
// session ever sees this (the page redirects everyone else); picking any
// character goes straight into its studio session.

import * as React from "react";
import Link from "next/link";
import { ArrowRight, ChevronRight, Plus, Search } from "lucide-react";
import { IDEA_NEW_PATH, studioUrl } from "@/lib/app-urls";
import { formatRelativeTime } from "@/lib/relative-time";
import { hasTagKey } from "@/lib/community/tags";
import { tagKey } from "@/lib/community/types";
import {
  StudioCommunityBrowseModal,
  useCloneAndGo,
} from "@/components/studio/studio-community-browse";
import { cn } from "@/lib/utils";
import type {
  StudioCommunityCharacter,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";

/** The design's one-row cast strip: 3 recents + the "+ New character" card. */
const RECENT_ROW = 3;
/** Community grid cap: 2 six-wide rows, the last cell being "browse all →". */
const GRID_CAP = 11;

// The app-wide section-label convention (sans, xs, tracked caps) — the mockup's
// 10px mono microtype read as "off" next to every other surface.
const SECTION_LABEL = "text-xs font-semibold uppercase tracking-wide text-muted-foreground";

/** "12k" — the design's compact likes count. */
const compactCount = new Intl.NumberFormat("en", { notation: "compact" });

/** The community filter chips, exactly as designed. Popular keeps the server
 *  rank; Trending re-sorts by the chats signal (an explicit user-chosen sort,
 *  not a surface disagreeing with the rank); the rest are tag filters. */
const COMMUNITY_CHIPS = [
  { key: "popular", label: "Popular" },
  { key: "trending", label: "Trending" },
  { key: "fantasy", label: "Fantasy" },
  { key: "anime", label: "Anime" },
] as const;
type CommunityChip = (typeof COMMUNITY_CHIPS)[number]["key"];

export function StudioHome({
  characters,
  community,
  resume,
}: {
  characters: StudioPickerCharacter[];
  community: StudioCommunityCharacter[] | null;
  /** The last session, as a CARD. `/studio` used to redirect a returning user
   *  into it, which hid this whole browse surface from exactly the people with
   *  the most characters (§15.9). Null = first visit, or the pointer's
   *  character is no longer in the roster. */
  resume: {
    characterRef: string;
    sessionRef: string;
    name: string;
    avatarPath: string;
  } | null;
}) {
  const [query, setQuery] = React.useState("");
  const [chip, setChip] = React.useState<CommunityChip>("popular");
  const [showAll, setShowAll] = React.useState(false);
  const [browse, setBrowse] = React.useState(false);
  const { pick, busyId, error } = useCloneAndGo();

  const needle = query.trim().toLowerCase();

  const ordered = [...characters].sort(
    (a, b) => b.lastUsedAt - a.lastUsedAt || a.name.localeCompare(b.name),
  );
  const mineMatches = needle
    ? ordered.filter((c) => c.name.toLowerCase().includes(needle))
    : ordered;
  const shownMine = needle || showAll ? mineMatches : mineMatches.slice(0, RECENT_ROW);

  const communityItems = community ?? [];
  let shownCommunity =
    chip === "trending"
      ? [...communityItems].sort(
          (a, b) =>
            b.chatStarted - a.chatStarted ||
            b.popularity - a.popularity ||
            a.name.localeCompare(b.name),
        )
      : chip === "popular"
        ? communityItems
        : communityItems.filter((c) => hasTagKey(c, tagKey(chip)));
  if (needle) {
    shownCommunity = shownCommunity.filter(
      (c) =>
        c.name.toLowerCase().includes(needle) ||
        (c.creatorHandle ?? "").toLowerCase().includes(needle) ||
        c.tags.some((t) => t.toLowerCase().includes(needle)),
    );
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-6 pb-16 pt-12">
      {/* Hero: heading + one search input, centered. */}
      <div className="flex flex-col items-center gap-4 text-center">
        <h1 className="text-balance text-2xl font-bold tracking-tight sm:text-3xl">
          Who are we creating today?
        </h1>
        <div className="relative w-full max-w-[460px]">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <input
            type="search"
            name="q"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search characters…"
            aria-label="Search characters"
            spellCheck={false}
            className="min-h-11 w-full rounded-xl border bg-card pl-10 pr-4 text-sm placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      </div>

      {/* Jump back in — the resume affordance that replaced the auto-redirect.
          Above "My characters" because for a returning user it is the one thing
          they came for; a first-time visitor never sees it and lands on the
          heading + search exactly as before. */}
      {resume ? (
        <section className="mt-8">
          <h2 className={SECTION_LABEL}>Jump back in</h2>
          <Link
            href={studioUrl(resume.characterRef, resume.sessionRef)}
            // Same reasoning as the cast row below: no eager prefetch, because
            // the room's server-side work can race a prefetched RSC payload.
            prefetch={false}
            className="mt-3 flex items-center gap-3.5 rounded-xl border bg-card px-3.5 py-3 transition-colors hover:bg-accent/50"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
            <img
              src={resume.avatarPath}
              alt=""
              className="h-11 w-11 flex-none rounded-full border object-cover"
            />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-semibold">{resume.name}</span>
              <span className="text-xs text-muted-foreground">Continue your last session</span>
            </span>
            <ChevronRight className="ml-auto h-4 w-4 flex-none text-muted-foreground" aria-hidden />
          </Link>
        </section>
      ) : null}

      {/* My characters — one row: 3 most recently used + New character. */}
      <section className="mt-9">
        <div className="flex items-baseline">
          <h2 className={SECTION_LABEL}>My characters · {characters.length}</h2>
          {!needle && !showAll && mineMatches.length > RECENT_ROW ? (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="ml-auto text-xs font-medium text-primary hover:underline"
            >
              View all
            </button>
          ) : null}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {shownMine.map((c) => (
            <Link
              key={c.ref}
              href={studioUrl(c.ref)}
              // No eager prefetch: this is a first-time visitor's FIRST-EVER
              // click into studio — a prefetched RSC payload can race the
              // server-side free-grant claim / opener generation that
              // `loadStudioRoom` triggers, briefly showing stale copy even
              // though the underlying data is already correct. Fetching at
              // click time removes the race for exactly the visit that
              // matters most for this feature.
              prefetch={false}
              className="flex flex-col items-center gap-1.5 rounded-xl border bg-card px-2 pb-3 pt-4 transition-colors hover:bg-accent/50"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
              <img
                src={c.avatarPath}
                alt=""
                className="h-13 w-13 flex-none rounded-full border object-cover"
              />
              <span className="max-w-full truncate text-sm font-semibold">{c.name}</span>
              <span className="max-w-full truncate text-xs text-muted-foreground">
                {c.imageCount > 0
                  ? `${c.imageCount} ${c.imageCount === 1 ? "image" : "images"}${
                      c.lastUsedAt > 0 ? ` · ${formatRelativeTime(c.lastUsedAt)}` : ""
                    }`
                  : "no images yet"}
              </span>
            </Link>
          ))}
          <Link
            href={IDEA_NEW_PATH}
            className="flex min-h-[104px] flex-col items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed px-2 text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
          >
            <Plus className="h-5 w-5" aria-hidden />
            <span className="text-xs font-medium">New character</span>
          </Link>
        </div>
        {needle && mineMatches.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">No matches.</p>
        ) : null}
      </section>

      {/* From the community — generable characters only; hides when empty
          (launch-empty reality; a failed read hides too — the browse modal is
          where failure explains itself). */}
      {communityItems.length > 0 ? (
        <section className="mt-10">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className={cn(SECTION_LABEL, "mr-2 flex-none")}>From the community</h2>
            <div className="flex flex-wrap gap-1.5 sm:ml-auto">
              {COMMUNITY_CHIPS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setChip(c.key)}
                  aria-pressed={chip === c.key}
                  className={cn(
                    "min-h-8 shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-11",
                    chip === c.key
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          {error ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {shownCommunity.length === 0 ? (
            <p className="mt-3 text-xs text-muted-foreground">No matches.</p>
          ) : (
            <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              {shownCommunity.slice(0, GRID_CAP).map((c) => (
                <button
                  key={c.publicId}
                  type="button"
                  onClick={() => void pick(c.publicId)}
                  disabled={busyId !== null}
                  aria-busy={busyId === c.publicId}
                  className={cn(
                    "flex flex-col items-center gap-1 rounded-xl border bg-card px-1.5 pb-2.5 pt-3 transition-colors",
                    "hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                    busyId !== null && busyId !== c.publicId && "opacity-50",
                  )}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- public-avatar route */}
                  <img
                    src={c.avatarPath}
                    alt=""
                    className="h-[42px] w-[42px] flex-none rounded-full border object-cover"
                  />
                  <span className="max-w-full truncate text-xs font-semibold">{c.name}</span>
                  <span className="max-w-full truncate text-xs text-muted-foreground">
                    {busyId === c.publicId
                      ? "Opening…"
                      : `${c.creatorHandle ? `@${c.creatorHandle} · ` : ""}${compactCount
                          .format(c.popularity)
                          .toLowerCase()}`}
                  </span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => setBrowse(true)}
                className="flex min-h-[88px] items-center justify-center gap-1 rounded-xl border-[1.5px] border-dashed px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
              >
                Browse all
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
          )}
        </section>
      ) : null}

      <StudioCommunityBrowseModal
        open={browse}
        onClose={() => setBrowse(false)}
        community={community}
      />
    </main>
  );
}
