"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { ScrollRow } from "@/components/ui/scroll-row";
import { SortSwitch } from "@/components/community/sort-switch";
import { ImageTile } from "@/components/community/image-tile";
import type { ProfileCounts } from "@/lib/community/profiles";
// `import type` is erased at build — the server module never enters the bundle.
import type { PublishedPersonaCard } from "@/lib/community/published-personas";
import type { PublishedChatCard } from "@/lib/community/published-chats";
import type { PublishedCharacterCard } from "@/lib/characters/published-cards";
import { PriceTag } from "@/components/community/price-tag";
import type { GalleryImage } from "@/lib/community/published-images";
import { personaUrl, publishedChatUrl } from "@/lib/community/urls";
import { PROFILE_IMAGE_SORTS, type ProfileImageSort } from "@/lib/community/types";
import {
  profileViewUrl,
  PROFILE_SORT_LABELS,
  PROFILE_TABS as TABS,
  type ProfileTab,
} from "./tabs";
import { publicAvatarApi, publicPersonaAvatarApi } from "@/lib/api-urls";
import { AVATAR_TILE_WIDTH } from "@/lib/images/avatar-sizes";

/**
 * The profile's four content tabs (wireframe §03). Every panel is in the SSR
 * HTML (hidden, not conditionally rendered), so crawlers read all of it — and
 * the ACTIVE one is now `?tab=` (§11.12), server state, so a tab is shareable
 * and back-button-able exactly like `/favorites`'s. It used to be `useState`,
 * which made a profile's most-linkable views unlinkable (§8.5/§8.6).
 *
 * The Top | New sort is `?sort=` for the same reason (it was the last piece of
 * this page's view state left in `useState`). Both vocabularies live in
 * `./tabs` so the server page parses them from the same lists.
 */

/** Reorder by a popularity key, or leave the list as the query returned it —
 *  every list read is already newest-first, so "New" is a no-op, not a re-sort
 *  that could disagree with the server's ordering. */
function ranked<T>(items: T[], sort: ProfileImageSort, score: (t: T) => number): T[] {
  return sort === "new" ? items : [...items].sort((a, b) => score(b) - score(a));
}

export function ProfileTabs({
  active,
  sort,
  basePath,
  handle,
  displayName,
  isOwn,
  counts,
  personas,
  chats,
  characters,
  images,
  imageReactions,
}: {
  /** The `?tab=` the server resolved — this component no longer owns tab state. */
  active: ProfileTab;
  /** The `?sort=` the server resolved. Owned by the URL for the same reason the
   *  tab is: it is one of a profile's linkable views, and it already had to be
   *  URL-serializable — a tapped image carries it in its `origin` so the image
   *  page pages the order the reader saw. */
  sort: ProfileImageSort;
  /** The profile's canonical path; the tab links hang `?tab=` off it. */
  basePath: string;
  /** The normalized handle — the images tab's `origin`, so an image opened from
   *  here pages this profile rather than the character's gallery. */
  handle: string;
  displayName: string;
  isOwn: boolean;
  counts: ProfileCounts;
  /** Public ♥ totals per published image id — absent means zero, never faked. */
  imageReactions: Record<string, number>;
  /** LIVE published characters (slice 5b) — archived and tombstoned excluded. */
  characters: PublishedCharacterCard[];
  personas: PublishedPersonaCard[];
  /** LIVE, non-anonymous published chats (the query excludes anonymous — an
   *  anonymous story must never join a profile, decision 1). */
  chats: PublishedChatCard[];
  /** LIVE published images, INCLUDING ones a character's creator hid from their
   *  page — that hide is page-only curation and never reaches a profile. */
  images: GalleryImage[];
}) {
  // ONE preference across the tabs: "show me the best of it" is a reading mode,
  // not a per-tab setting, and a switch that reset on every tab change would
  // read as broken. `profileViewUrl` is what guarantees it: every link on this
  // page emits BOTH params, so switching either one keeps the other.
  const tabRefs = React.useRef<(HTMLAnchorElement | null)[]>([]);

  // Roving tabindex + arrow keys move FOCUS; Enter/Space follows the link. This
  // is the ARIA tabs contract's manual-activation variant, which is what a
  // URL-backed tab has to be — arrow-to-activate would fire a navigation per
  // keypress.
  function onKeyDown(e: React.KeyboardEvent, index: number) {
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    if (next === null) return;
    e.preventDefault();
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="mt-10">
      <ScrollRow role="tablist" aria-label="Published content" underline className="gap-1">
        {TABS.map((tab, i) => {
          const selected = active === tab.key;
          return (
            <Link
              key={tab.key}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              href={profileViewUrl(basePath, tab.key, sort)}
              scroll={false}
              role="tab"
              id={`profile-tab-${tab.key}`}
              aria-selected={selected}
              aria-controls={`profile-panel-${tab.key}`}
              tabIndex={selected ? 0 : -1}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={cn(
                "-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                selected
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              {tab.label}
              <span className="text-xs tabular-nums text-muted-foreground/70">
                {counts[tab.countKey]}
              </span>
            </Link>
          );
        })}
      </ScrollRow>

      {TABS.map((tab) => (
        <div
          key={tab.key}
          role="tabpanel"
          id={`profile-panel-${tab.key}`}
          aria-labelledby={`profile-tab-${tab.key}`}
          hidden={active !== tab.key}
        >
          {/* §03: the sort chips sit above the grid on every populated tab that
              HAS a popularity signal. Personas have none (no reactions, no view
              count of their own), so they stay newest-first with no switch
              rather than wearing a "Top" that would order by nothing. */}
          {tab.key !== "personas" && counts[tab.countKey] > 0 ? (
            <div className="flex w-fit pt-3">
              <SortSwitch
                ariaLabel={`Sort ${tab.noun}`}
                options={PROFILE_IMAGE_SORTS}
                labels={PROFILE_SORT_LABELS}
                current={sort}
                hrefFor={(s) => profileViewUrl(basePath, tab.key, s)}
              />
            </div>
          ) : null}

          {tab.key === "characters" && characters.length > 0 ? (
            <ul className="grid grid-cols-2 gap-3.5 py-4 sm:grid-cols-3 lg:grid-cols-4">
              {ranked(characters, sort, (c) => c.chatStartedCount).map((c) => (
                <li key={c.publicId}>
                  <Link
                    href={c.url}
                    className="relative flex h-full flex-col overflow-hidden rounded-11 border border-border bg-card transition-colors hover:bg-secondary/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {/* Content-addressed card bytes — immutable, no cache-buster.
                        eslint-disable-next-line @next/next/no-img-element */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={publicAvatarApi(c.cardId, AVATAR_TILE_WIDTH)}
                      alt=""
                      width={200}
                      height={150}
                      loading="lazy"
                      className="h-[120px] w-full object-cover object-top sm:h-[150px]"
                    />
                    {c.price ? <PriceTag price={c.price} className="absolute right-2 top-2" /> : null}
                    <span className="flex flex-col gap-1.5 px-2.5 py-2.5">
                      <span className="w-full truncate text-[12.5px] font-semibold">{c.name}</span>
                      {/* DESIGN-DEVIATION: §03's card draws "♥ 512 ◔ 4.1k". A
                          published character has no reaction count (§4 — it
                          isn't a reaction target), so chats-started is the one
                          honest number the catalog row carries. */}
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {c.chatStartedCount > 0
                          ? `◔ ${c.chatStartedCount} ${c.chatStartedCount === 1 ? "chat" : "chats"}`
                          : "new"}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : tab.key === "stories" && chats.length > 0 ? (
            <ul className="flex flex-col gap-2.5 py-4">
              {ranked(chats, sort, (c) => c.forkCount * 1000 + c.messageCount).map((c) => (
                <li key={c.publicId}>
                  <Link
                    href={publishedChatUrl(c.publicId, c.title)}
                    className="flex items-center gap-3 rounded-xl border border-border bg-card/60 px-4 py-3 transition-colors hover:bg-secondary/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{c.title}</p>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                        {`w/ ${c.characterName} · ${c.messageCount} ${
                          c.messageCount === 1 ? "message" : "messages"
                        }${c.forkCount > 0 ? ` · ⑂ ${c.forkCount}` : ""}`}
                      </p>
                    </div>
                    <span aria-hidden className="text-muted-foreground/50">
                      ›
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : tab.key === "images" && images.length > 0 ? (
            // §03 draws the masonry the gallery already renders — so it renders
            // the gallery's own tile (♥ count, 18+ badge, /i link), never
            // a second copy of it.
            <div className="columns-2 gap-3 py-4 sm:columns-3 lg:columns-4">
              {ranked(images, sort, (i) => imageReactions[i.publicId] ?? 0).map((img) => (
                <ImageTile
                  key={img.publicId}
                  // The shelf: THIS profile, in the order the switch is showing.
                  // Same value as the page's own `?sort=` now — the origin was
                  // already carrying it before the profile URL did.
                  origin={{ kind: "user", handle, sort }}
                  tile={{
                    publicId: img.publicId,
                    characterPublicId: img.characterPublicId,
                    url: img.url,
                    tileUrl: img.tileUrl,
                    viewUrl: img.viewUrl,
                    explicit: img.explicit,
                    publishedAt: img.publishedAt,
                    reactionCount: imageReactions[img.publicId] ?? 0,
                    // ponytail: GalleryImage carries no dims, so this shelf
                    // still lays out on arrival; join generated_image.params in
                    // published-images.ts if the profile masonry jump matters.
                    width: null,
                    height: null,
                  }}
                />
              ))}
            </div>
          ) : tab.key === "personas" && personas.length > 0 ? (
            <ul className="grid grid-cols-2 gap-4 py-4 sm:grid-cols-3 lg:grid-cols-4">
              {personas.map((p) => (
                <li key={p.publicId}>
                  <Link
                    href={personaUrl(p.publicId, p.name)}
                    className="flex flex-col items-center gap-2.5 rounded-xl border border-border bg-card p-4 text-center transition-colors hover:bg-secondary/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {p.hasAvatar ? (
                      // Version-avatar bytes are immutable, so no cache-buster.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={publicPersonaAvatarApi(p.publicId, p.currentSeq)}
                        alt=""
                        width={64}
                        height={64}
                        loading="lazy"
                        className="h-16 w-16 rounded-full border border-border object-cover"
                      />
                    ) : (
                      <span
                        aria-hidden
                        className="flex h-16 w-16 items-center justify-center rounded-full border border-border bg-primary/15 text-lg font-semibold text-primary"
                      >
                        {(p.name || "?").slice(0, 2).toUpperCase()}
                      </span>
                    )}
                    <span className="w-full truncate text-sm font-medium">{p.name}</span>
                    <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                      v{p.currentSeq}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
          <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
            <span
              aria-hidden
              className="flex h-[52px] w-[52px] items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-[22px] text-muted-foreground/50"
            >
              ◇
            </span>
            <div className="flex flex-col items-center gap-1">
              <p className="text-sm font-semibold text-muted-foreground">
                {isOwn ? "Nothing published here yet" : `No public ${tab.noun} yet`}
              </p>
              <p className="max-w-xs text-xs leading-relaxed text-muted-foreground/70">
                {isOwn
                  ? "What you publish lands on your profile automatically. Content is managed where you made it — not here."
                  : `${displayName} hasn't published any ${tab.noun}. Published ${tab.noun} would appear here.`}
              </p>
            </div>
            {isOwn && tab.ownHref ? (
              <Link
                href={tab.ownHref}
                className="mt-1 rounded-lg border border-border bg-secondary/50 px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                {tab.ownCta} →
              </Link>
            ) : null}
          </div>
          )}
        </div>
      ))}
    </div>
  );
}
