"use client";

// The studio home (/studio, hi-fi v3 §04 "Standalone home") — a CAST PICKER,
// not a second Discover: centered hero + search, ONE row of the 3 most
// recently used characters + a dashed "+ New character" card, and the
// generable community grid with filter chips. Only a user with no studio
// session ever sees this (the page redirects everyone else); picking any
// character goes straight into its studio session.

import * as React from "react";
import Link from "next/link";
import { studioUrl } from "@/lib/app-urls";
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

const SECTION_LABEL =
  "font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground";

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
}: {
  characters: StudioPickerCharacter[];
  community: StudioCommunityCharacter[] | null;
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
        <h1 className="text-[27px] font-bold leading-tight">Who are we creating today?</h1>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="⌕ Search characters…"
          aria-label="Search characters"
          spellCheck={false}
          className="min-h-11 w-full max-w-[460px] rounded-xl border bg-card px-4 text-[13px] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      {/* My characters — one row: 3 most recently used + New character. */}
      <section className="mt-9">
        <div className="flex items-baseline">
          <h2 className={SECTION_LABEL}>My characters · {characters.length}</h2>
          {!needle && !showAll && mineMatches.length > RECENT_ROW ? (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="ml-auto font-mono text-[10px] font-semibold text-primary hover:underline"
            >
              view all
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
              <span className="max-w-full truncate text-xs font-bold">{c.name}</span>
              <span className="max-w-full truncate font-mono text-[10px] text-muted-foreground">
                {c.imageCount > 0
                  ? `${c.imageCount} ${c.imageCount === 1 ? "image" : "images"}${
                      c.lastUsedAt > 0 ? ` · ${formatRelativeTime(c.lastUsedAt)}` : ""
                    }`
                  : "no images yet"}
              </span>
            </Link>
          ))}
          <Link
            href="/characters/new"
            className="flex min-h-[104px] flex-col items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed px-2 text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
          >
            <span className="text-lg leading-none" aria-hidden>
              +
            </span>
            <span className="font-mono text-[10px] font-semibold">New character</span>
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
            <div className="ml-auto flex gap-1.5">
              {COMMUNITY_CHIPS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setChip(c.key)}
                  aria-pressed={chip === c.key}
                  className={cn(
                    "shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-semibold transition-colors",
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
                  <span className="max-w-full truncate text-[11px] font-bold">{c.name}</span>
                  <span className="max-w-full truncate font-mono text-[10px] text-muted-foreground">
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
                className="flex min-h-[88px] items-center justify-center rounded-xl border-[1.5px] border-dashed px-2 font-mono text-[10px] font-semibold text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
              >
                browse all →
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
