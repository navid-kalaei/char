"use client";

// The studio home (/studio, hi-fi v3 §04 "Standalone home") — a CAST PICKER,
// not a second Discover: centered hero + search, "Try with <name>" prompt
// starters, ONE row of the 3 most recently used characters + a dashed "+ New
// character" card, a "Recent work" row of the viewer's newest images, and the
// generable community grid with filter chips. Everyone sees it (the page never
// redirects); picking any character goes straight into its studio session, and
// the first card of the row is the resume door.

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Plus, Search } from "lucide-react";
import {
  IDEA_NEW_PATH,
  MY_IMAGES_PATH,
  myImageUrl,
  studioUrl,
} from "@/lib/app-urls";
import { withParam } from "@/lib/url-params";
import { formatRelativeTime } from "@/lib/relative-time";
import { hasTagKey } from "@/lib/community/tags";
import { tagKey } from "@/lib/community/types";
import {
  compactCount,
  StudioCommunityBrowseModal,
  useCloneAndGo,
} from "@/components/studio/studio-community-browse";
import { Modal, MODAL_SEARCH } from "@/components/ui/modal";
import { StudioTile } from "@/components/studio/studio-tile";
import { cn } from "@/lib/utils";
import type {
  StudioCommunityCharacter,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";
import type { GeneratedImageView } from "@/lib/validators";

/** The design's one-row cast strip: 3 recents + the "+ New character" card. */
const RECENT_ROW = 3;
/** Inline search shows at most two rows of matches (the 8th cell is "+ New");
 *  more than that spills into the same modal "View all" opens. */
const INLINE_MATCH_CAP = 7;
/** Community grid cap: 2 six-wide rows, the last cell being "browse all →". */
const GRID_CAP = 11;
/** Below one full six-wide row the filter chips have nothing to filter: four
 *  chips over one or two cards read as a broken page, not a browse surface. */
const COMMUNITY_CHIPS_MIN = 6;
/** The composer's chip look (studio-composer.tsx), so a starter on the home
 *  reads as the same thing it becomes in the room. */
const CHIP =
  "min-h-8 rounded-full border px-3 py-1.5 text-left text-xs leading-snug text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11";

// The app-wide section-label convention (sans, xs, tracked caps) — the mockup's
// 10px mono microtype read as "off" next to every other surface.
const SECTION_LABEL =
  "text-xs font-semibold uppercase tracking-wide text-muted-foreground";

/** The cast tile's meta line: "3 images · Aug 27" / "no images yet". */
function mineMeta(c: StudioPickerCharacter): string {
  const when = c.lastUsedAt > 0 ? ` · ${formatRelativeTime(c.lastUsedAt)}` : "";
  return c.imageCount > 0
    ? `${c.imageCount} ${c.imageCount === 1 ? "image" : "images"}${when}`
    : `no images yet${when}`;
}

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
  recent,
  starters,
}: {
  characters: StudioPickerCharacter[];
  community: StudioCommunityCharacter[] | null;
  /** The viewer's newest images (rule 13 discriminant): `null` = the read
   *  failed and the section says so; `[]` = nothing yet and it hides. */
  recent: GeneratedImageView[] | null;
  /** Server-sampled opener prompts (suggestion-chips.ts). A tap opens the top
   *  character's studio with the prompt SEEDED in the composer — never sent:
   *  a paid generation must not fire off a link click. */
  starters: string[];
}) {
  const [query, setQuery] = React.useState("");
  const [chip, setChip] = React.useState<CommunityChip>("popular");
  const [allOpen, setAllOpen] = React.useState(false);
  const [browse, setBrowse] = React.useState(false);
  const { pick, busyId, error } = useCloneAndGo();

  const needle = query.trim().toLowerCase();

  // Studio recency leads (the first card is the resume door), chat recency
  // breaks ties so a character you only ever chatted with still surfaces.
  const ordered = [...characters].sort(
    (a, b) =>
      b.studioUsedAt - a.studioUsedAt ||
      b.lastUsedAt - a.lastUsedAt ||
      a.name.localeCompare(b.name),
  );
  const mineMatches = needle
    ? ordered.filter((c) => c.name.toLowerCase().includes(needle))
    : ordered;
  // "View all" used to expand the row in place — 39 characters became ten rows
  // of cards on the page. The full roster now lives in a scrolling modal.
  const shownMine = mineMatches.slice(
    0,
    needle ? INLINE_MATCH_CAP : RECENT_ROW,
  );
  const hiddenMine = mineMatches.length - shownMine.length;
  // The starters open the SAME character the row leads with — the resume door —
  // so the label names it and a tap lands where "Continue" would.
  const top = needle ? undefined : ordered[0];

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
        {/* Prompt starters — hidden while searching (the results own the page)
            and for a user with no character yet (nothing to open). */}
        {top && starters.length > 0 ? (
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <span className="mr-1 text-xs text-muted-foreground">
              Try with {top.name}:
            </span>
            {starters.map((text) => (
              <Link
                key={text}
                href={withParam(studioUrl(top.ref), "prompt", text)}
                // Same no-prefetch rule as the cast tiles (StudioTile).
                prefetch={false}
                className={CHIP}
              >
                {text}
              </Link>
            ))}
          </div>
        ) : null}
      </div>

      {/* My characters — one row: 3 most recently used + New character. */}
      <section className="mt-9">
        <div className="flex items-baseline">
          <h2 className={SECTION_LABEL}>My characters · {characters.length}</h2>
          {hiddenMine > 0 ? (
            <button
              type="button"
              onClick={() => setAllOpen(true)}
              className="ml-auto text-xs font-medium text-primary hover:underline"
            >
              {needle ? `${hiddenMine} more` : "View all"}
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
                i === 0 && !needle && c.studioUsedAt > 0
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
        {needle && mineMatches.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">No matches.</p>
        ) : null}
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
              <Link
                href={MY_IMAGES_PATH}
                className="underline underline-offset-2"
              >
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
                  aria-label={
                    img.subjectName
                      ? `Open image of ${img.subjectName}`
                      : "Open image"
                  }
                  className="block aspect-[3/4] overflow-hidden rounded-9 border bg-muted/30 opacity-90 transition-opacity hover:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route */}
                  <img
                    src={img.tileUrl}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                </Link>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {/* From the community — generable characters only; hides when empty
          (launch-empty reality; a failed read hides too — the browse modal is
          where failure explains itself). */}
      {communityItems.length > 0 ? (
        <section className="mt-10">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className={cn(SECTION_LABEL, "mr-2 flex-none")}>
              From the community
            </h2>
            {communityItems.length >= COMMUNITY_CHIPS_MIN ? (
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
            ) : null}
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
                <StudioTile
                  key={c.publicId}
                  onClick={() => void pick(c.publicId)}
                  disabled={busyId !== null}
                  busy={busyId === c.publicId}
                  avatarPath={c.avatarPath}
                  name={c.name}
                  meta={
                    busyId === c.publicId
                      ? "Opening…"
                      : `${c.creatorHandle ? `@${c.creatorHandle} · ` : ""}${compactCount
                          .format(c.popularity)
                          .toLowerCase()}`
                  }
                />
              ))}
              {/* A door only when there is more behind it: with every card
                  already on the page, "Browse all" opened a modal of the same
                  cards. */}
              {communityItems.length > GRID_CAP ? (
                <button
                  type="button"
                  onClick={() => setBrowse(true)}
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

      <StudioCommunityBrowseModal
        open={browse}
        onClose={() => setBrowse(false)}
        community={community}
      />
      {allOpen ? (
        <MyCharactersModal
          characters={ordered}
          initialQuery={query}
          onClose={() => setAllOpen(false)}
        />
      ) : null}
    </main>
  );
}

/** The whole roster as a searchable, scrolling grid of the SAME tile as the
 *  cast row — "view all" is the row continued. Same Modal, width and search as
 *  "Browse all", so the two doors look and behave alike. */
function MyCharactersModal({
  characters,
  initialQuery,
  onClose,
}: {
  characters: StudioPickerCharacter[];
  initialQuery: string;
  onClose: () => void;
}) {
  const [query, setQuery] = React.useState(initialQuery);
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? characters.filter((c) => c.name.toLowerCase().includes(needle))
    : characters;

  return (
    <Modal
      open
      onClose={onClose}
      title={`My characters · ${characters.length}`}
      className="sm:max-w-2xl"
    >
      <div className="space-y-3">
        <input
          type="search"
          name="q"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search characters…"
          aria-label="Search my characters"
          spellCheck={false}
          data-autofocus
          className={MODAL_SEARCH}
        />
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No matches.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {shown.map((c) => (
              <StudioTile
                key={c.ref}
                href={studioUrl(c.ref)}
                avatarPath={c.avatarPath}
                name={c.name}
                meta={mineMeta(c)}
              />
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
