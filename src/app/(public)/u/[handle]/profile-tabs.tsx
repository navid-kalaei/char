"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { SortSwitch } from "@/components/community/sort-switch";
import { ImageTile } from "@/components/community/image-tile";
import type { ProfileCounts } from "@/lib/community/profiles";
// `import type` is erased at build — the server module never enters the bundle.
import type { PublishedPersonaCard } from "@/lib/community/published-personas";
import type { PublishedChatCard } from "@/lib/community/published-chats";
import type { PublishedCharacterCard } from "@/lib/characters/published-cards";
import type { GalleryImage } from "@/lib/community/published-images";
import { personaUrl, publishedChatUrl } from "@/lib/community/urls";

/**
 * The profile's four content tabs (wireframe §03). Local-state switching over
 * FOUR server-rendered panels — every panel is in the SSR HTML (hidden, not
 * conditionally rendered), so crawlers read all of it and switching costs no
 * fetch. Personas went live in slice 3a and chats in slice 4a; the rest are
 * intentional empty states until their content types ship (images/characters
 * activate with the character page in slice 5 — owner call 2026-07-26).
 */

const TABS = [
  {
    key: "characters",
    label: "Characters",
    noun: "characters",
    ownHref: "/library",
    ownCta: "Go to your characters",
  },
  { key: "chats", label: "Chats", noun: "chats", ownHref: "/chats", ownCta: "Go to your chats" },
  {
    key: "images",
    label: "Images",
    noun: "images",
    ownHref: "/library",
    ownCta: "Go to your characters",
  },
  {
    key: "personas",
    label: "Personas",
    noun: "personas",
    ownHref: "/personas",
    ownCta: "Go to your personas",
  },
] as const;

type TabKey = (typeof TABS)[number]["key"];

/**
 * §03's Top / New switch — "the same sort vocabulary as the rest of the
 * community layer". Client-side on purpose: every panel is already in the SSR
 * HTML in full, so the sort is an array reorder rather than a round trip, and
 * the tab state it lives beside is client state too.
 */
const SORTS = ["top", "new"] as const;
type Sort = (typeof SORTS)[number];
const SORT_LABELS: Record<Sort, string> = { top: "Top", new: "New" };

/** Reorder by a popularity key, or leave the list as the query returned it —
 *  every list read is already newest-first, so "New" is a no-op, not a re-sort
 *  that could disagree with the server's ordering. */
function ranked<T>(items: T[], sort: Sort, score: (t: T) => number): T[] {
  return sort === "new" ? items : [...items].sort((a, b) => score(b) - score(a));
}

export function ProfileTabs({
  displayName,
  isOwn,
  counts,
  personas,
  chats,
  characters,
  images,
  imageReactions,
}: {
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
  const [active, setActive] = React.useState<TabKey>("characters");
  // ONE preference across the tabs: "show me the best of it" is a reading mode,
  // not a per-tab setting, and a switch that reset on every tab change would
  // read as broken.
  const [sort, setSort] = React.useState<Sort>("top");
  const tabRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  // Roving tabindex + arrow keys — the ARIA tabs contract, so role="tab" isn't
  // a semantic lie to screen readers.
  function onKeyDown(e: React.KeyboardEvent, index: number) {
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    if (next === null) return;
    e.preventDefault();
    const tab = TABS[next];
    if (!tab) return;
    setActive(tab.key);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="mt-10">
      <div
        role="tablist"
        aria-label="Published content"
        className="flex gap-1 overflow-x-auto border-b"
      >
        {TABS.map((tab, i) => {
          const selected = active === tab.key;
          return (
            <button
              key={tab.key}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`profile-tab-${tab.key}`}
              aria-selected={selected}
              aria-controls={`profile-panel-${tab.key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(tab.key)}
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
                {counts[tab.key]}
              </span>
            </button>
          );
        })}
      </div>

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
          {tab.key !== "personas" && counts[tab.key] > 0 ? (
            <div className="flex w-fit pt-3">
              <SortSwitch
                ariaLabel={`Sort ${tab.noun}`}
                options={SORTS}
                labels={SORT_LABELS}
                current={sort}
                onSelect={setSort}
              />
            </div>
          ) : null}

          {tab.key === "characters" && characters.length > 0 ? (
            <ul className="grid grid-cols-2 gap-3.5 py-4 sm:grid-cols-3 lg:grid-cols-4">
              {ranked(characters, sort, (c) => c.chatStartedCount).map((c) => (
                <li key={c.publicId}>
                  <Link
                    href={c.url}
                    className="flex h-full flex-col overflow-hidden rounded-[11px] border border-border bg-card transition-colors hover:bg-secondary/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {/* Content-addressed card bytes — immutable, no cache-buster.
                        eslint-disable-next-line @next/next/no-img-element */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/public-avatar/${encodeURIComponent(c.cardId)}`}
                      alt=""
                      width={200}
                      height={150}
                      loading="lazy"
                      className="h-[120px] w-full object-cover object-top sm:h-[150px]"
                    />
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
          ) : tab.key === "chats" && chats.length > 0 ? (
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
            // the gallery's own tile (♥ count, 18+ badge, lightbox link), never
            // a second copy of it.
            <div className="columns-2 gap-3 py-4 sm:columns-3 lg:columns-4">
              {ranked(images, sort, (i) => imageReactions[i.publicId] ?? 0).map((img) => (
                <ImageTile
                  key={img.publicId}
                  tile={{
                    publicId: img.publicId,
                    characterPublicId: img.characterPublicId,
                    url: img.url,
                    explicit: img.explicit,
                    publishedAt: img.publishedAt,
                    reactionCount: imageReactions[img.publicId] ?? 0,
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
                        src={`/api/public-avatar/persona/${encodeURIComponent(p.publicId)}/${p.currentSeq}`}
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
