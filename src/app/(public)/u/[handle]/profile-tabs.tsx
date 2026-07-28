"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import type { ProfileCounts } from "@/lib/community/profiles";
// `import type` is erased at build — the server module never enters the bundle.
import type { PublishedPersonaCard } from "@/lib/community/published-personas";
import type { PublishedChatCard } from "@/lib/community/published-chats";
import type { PublishedCharacterCard } from "@/lib/characters/published-cards";
import type { GalleryImage } from "@/lib/community/published-images";
import { characterImageUrl, personaUrl, publishedChatUrl } from "@/lib/community/urls";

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

export function ProfileTabs({
  displayName,
  isOwn,
  counts,
  personas,
  chats,
  characters,
  images,
}: {
  displayName: string;
  isOwn: boolean;
  counts: ProfileCounts;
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
          {tab.key === "characters" && characters.length > 0 ? (
            <ul className="grid grid-cols-2 gap-4 py-6 sm:grid-cols-3 lg:grid-cols-4">
              {characters.map((c) => (
                <li key={c.publicId}>
                  <Link
                    href={c.url}
                    className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 transition-colors hover:bg-secondary/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {/* Content-addressed card bytes — immutable, no cache-buster.
                        eslint-disable-next-line @next/next/no-img-element */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/public-avatar/${encodeURIComponent(c.cardId)}`}
                      alt=""
                      width={150}
                      height={200}
                      loading="lazy"
                      className="aspect-3/4 w-full rounded-lg border border-border object-cover"
                    />
                    <span className="w-full truncate text-sm font-medium">{c.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : tab.key === "chats" && chats.length > 0 ? (
            <ul className="flex flex-col gap-2.5 py-6">
              {chats.map((c) => (
                <li key={c.publicId}>
                  <Link
                    href={publishedChatUrl(c.publicId, c.title)}
                    className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 transition-colors hover:bg-secondary/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{c.title}</p>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        with {c.characterName} · {c.messageCount}{" "}
                        {c.messageCount === 1 ? "message" : "messages"}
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
            <ul className="grid grid-cols-3 gap-3 py-6 sm:grid-cols-4">
              {images.map((img) => (
                <li key={img.publicId}>
                  <Link
                    href={characterImageUrl(img.characterPublicId, img.publicId)}
                    className="block overflow-hidden rounded-xl border border-border focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={img.url}
                      alt=""
                      width={200}
                      height={200}
                      loading="lazy"
                      className="aspect-square w-full object-cover"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          ) : tab.key === "personas" && personas.length > 0 ? (
            <ul className="grid grid-cols-2 gap-4 py-6 sm:grid-cols-3 lg:grid-cols-4">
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
              className="flex h-12 w-12 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-xl text-muted-foreground/50"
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
