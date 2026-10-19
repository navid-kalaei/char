"use client";

// The header identity chip (avatar + name ▾) and its picker dropdown/sheet.
// Search auto-focuses on open; the unsearched sections come from the pure
// builder over the bounded rows the room rendered, and a search or "view all"
// is a server request over the WHOLE library (`useStudioMine`). Picking an
// OWN character routes to their studio — sessions/library/canvas swap in
// place. Community rows (slice 4) are buttons, not links: picking one clones
// it into the library first, then lands in the clone's studio.

import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { IDEA_NEW_PATH, studioUrl } from "@/lib/app-urls";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { PillMenu } from "@/components/studio/pill-menu";
import {
  buildCommunitySection,
  buildStudioSections,
} from "@/components/studio/studio-picker-sections";
import {
  StudioCommunityBrowseModal,
  useCloneAndGo,
} from "@/components/studio/studio-community-browse";
import { useStudioMine, type StudioMineList } from "@/components/studio/use-studio-mine";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { SEARCH_DEBOUNCE_MS, normalizeQuery } from "@/lib/search-terms";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { avatarSized } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";
import type {
  StudioCommunityList,
  StudioPickerCharacter,
  StudioPickerSectionsData,
} from "@/lib/studio/studio-schema";

export function StudioCharacterPicker({
  current,
  characters,
  community,
  bare = false,
}: {
  current: { name: string; avatarPath: string };
  /** The bounded own-library sections the room rendered with. */
  characters: StudioPickerSectionsData;
  /** The first community rows the room rendered with (null = that read
   *  failed); the full, searchable set is the browse modal's. */
  community: StudioCommunityList | null;
  /** Rail identity (5a): 36×44 avatar + name ▾ with no pill chrome. */
  bare?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [query, setQuery] = useState("");
  // "view all" on MY CHARACTERS: page the whole library from the server.
  const [mineAll, setMineAll] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const { pick, busyId, error } = useCloneAndGo();
  const coarse = useCoarsePointer();

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      setQuery("");
      setMineAll(false);
      // Auto-focus after the dropdown paints — with a mouse only: on a phone
      // the keyboard would rise over half the list before anyone asked to
      // type (M-22).
      if (!coarse) requestAnimationFrame(() => searchRef.current?.focus());
    }
  }

  // The list switches to results when the query SETTLES, so the sections
  // never read as results for the debounce window.
  const settled = normalizeQuery(useDebouncedValue(query, SEARCH_DEBOUNCE_MS));
  const searching = settled !== "";
  const mine = useStudioMine({ active: open && (searching || mineAll), q: settled, first: characters.mine });
  const sections = searching ? [] : buildStudioSections(characters);
  // Community section only outside a search: the picker's search is the OWN
  // library; the browse modal has its own community-wide search.
  const communitySection = searching ? null : buildCommunitySection(community);
  const row = (c: StudioPickerCharacter, key: string) => (
    <Link
      key={`${key}-${c.ref}`}
      href={studioUrl(c.ref)}
      onClick={() => setOpen(false)}
      // Same prefetch-race reasoning as the studio home
      // shelf (app/studio/(index)/page.tsx) — switching to a
      // character you've never opened in studio before
      // triggers the same free-grant/opener writes.
      prefetch={false}
      className="flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 py-2 text-muted-foreground hover:bg-accent/50 hover:text-foreground"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
      <img src={avatarSized(c.avatarPath, AVATAR_PEEK_WIDTH)} alt="" loading="lazy" className="h-7 w-7 flex-none rounded-full border object-cover" />
      <span className="min-w-0 flex-1 truncate">{c.name}</span>
    </Link>
  );

  return (
    <div className="relative min-w-0">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={`Choose character — current: ${current.name}`}
        className={cn(
          "flex max-w-full min-w-0 items-center gap-2 font-semibold transition-colors",
          bare
            ? // Phone (M-28): one line of the app bar's two-line title; the
              // room draws the avatar beside BOTH lines, so it's hidden here.
              "min-h-6 gap-2.5 text-sm hover:text-foreground lg:min-h-11"
            : "min-h-9 rounded-lg border bg-card px-2.5 py-1.5 text-[13px] hover:bg-accent pointer-coarse:min-h-11",
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
        <img
          src={avatarSized(current.avatarPath, AVATAR_PEEK_WIDTH)}
          alt=""
          className={cn(
            "flex-none border object-cover object-top",
            bare ? "h-11 w-9 rounded-lg max-lg:hidden" : "h-6 w-6 rounded-full",
          )}
        />
        <span className="truncate">{current.name}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      <PillMenu
        open={open}
        onClose={() => setOpen(false)}
        label="Choose character"
        className="flex flex-col overflow-hidden p-1.5 max-lg:max-h-[80dvh] lg:left-0 lg:max-h-[70vh] lg:w-80"
      >
            <Input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search characters…"
              aria-label="Search characters"
              enterKeyHint="search"
              autoComplete="off"
              spellCheck={false}
              className="m-1 w-auto"
            />
            <div className="min-h-0 overflow-y-auto">
              {searching ? (
                <ServerSection
                  label={mine.pending || mine.failed ? "Results" : `Results · ${mine.total}`}
                  list={mine}
                  empty="No matches."
                  failure="Couldn’t search your characters."
                >
                  {mine.rows.map((c) => row(c, "results"))}
                </ServerSection>
              ) : null}
              {sections.map((section) =>
                section.key === "mine" && mineAll ? (
                  <ServerSection
                    key="mine"
                    label={section.label}
                    list={mine}
                    empty="You don’t have any characters yet."
                    failure="Couldn’t load your characters."
                  >
                    {mine.rows.map((c) => row(c, "mine"))}
                  </ServerSection>
                ) : (
                  <div key={section.key} className="py-1">
                    <div className={SECTION_LABEL}>{section.label}</div>
                    {section.rows.length === 0 ? (
                      <p className="px-2.5 py-2 text-xs text-muted-foreground">No characters yet.</p>
                    ) : (
                      section.rows.map((c) => row(c, section.key))
                    )}
                    {section.more > 0 ? (
                      <button
                        type="button"
                        onClick={() => setMineAll(true)}
                        className={MORE_BUTTON}
                      >
                        view all ({section.more} more)
                      </button>
                    ) : null}
                  </div>
                ),
              )}
              {communitySection ? (
                <div className="py-1">
                  <div className={SECTION_LABEL}>
                    {communitySection.label}
                  </div>
                  {error ? (
                    <p role="alert" className="px-2.5 py-1 text-xs text-destructive">
                      {error}
                    </p>
                  ) : null}
                  {communitySection.rows.map((c) => (
                    <button
                      key={`community-${c.publicId}`}
                      type="button"
                      onClick={() => void pick(c.publicId)}
                      disabled={busyId !== null}
                      aria-busy={busyId === c.publicId}
                      className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-muted-foreground hover:bg-accent/50 hover:text-foreground disabled:opacity-60"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- public-avatar route */}
                      <img src={avatarSized(c.avatarPath, AVATAR_PEEK_WIDTH)} alt="" className="h-7 w-7 flex-none rounded-full border object-cover" />
                      <span className="min-w-0 flex-1 truncate">{c.name}</span>
                      {busyId === c.publicId ? (
                        <span className="shrink-0 text-[11px]">Opening…</span>
                      ) : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => {
                // The modal is portaled; close the dropdown under it so the
                // mobile sheet doesn't stack on the picker sheet.
                setOpen(false);
                setBrowse(true);
              }}
              className="flex min-h-11 w-full items-center rounded-lg border-t px-2.5 py-2 text-left text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            >
              Browse all community characters →
            </button>
            <Link
              href={IDEA_NEW_PATH}
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center rounded-lg px-2.5 py-2 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            >
              + New character
            </Link>
      </PillMenu>
      <StudioCommunityBrowseModal open={browse} onClose={() => setBrowse(false)} />
    </div>
  );
}

const SECTION_LABEL = "px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground";
const MORE_BUTTON =
  "flex min-h-9 w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs text-primary hover:bg-accent/50 disabled:opacity-60";

/** An own-character list read from the server (a search, or MY CHARACTERS'
 *  "view all"): its rows, a "Show more" that pages, and — rule 13 — a failed
 *  first page as its own state with a retry, never "No matches". */
function ServerSection({
  label,
  list,
  empty,
  failure,
  children,
}: {
  label: string;
  list: StudioMineList;
  empty: string;
  failure: string;
  children: ReactNode;
}) {
  return (
    <div className="py-1">
      <div className={SECTION_LABEL}>{label}</div>
      {list.failed ? (
        <div role="alert" className="px-2.5 py-2 text-xs text-destructive">
          {failure}{" "}
          <button type="button" onClick={list.refresh} className="font-medium underline underline-offset-2">
            Try again
          </button>
        </div>
      ) : list.pending ? (
        <p className="px-2.5 py-2 text-xs text-muted-foreground">Searching…</p>
      ) : list.rows.length === 0 ? (
        <p className="px-2.5 py-2 text-xs text-muted-foreground">{empty}</p>
      ) : (
        children
      )}
      {!list.failed && list.rows.length < list.total ? (
        <button type="button" onClick={list.more} disabled={list.loadingMore} className={MORE_BUTTON}>
          {list.loadingMore
            ? "Loading…"
            : list.moreFailed
              ? "Couldn’t load more — try again"
              : `Show more (${list.total - list.rows.length} more)`}
        </button>
      ) : null}
    </div>
  );
}
