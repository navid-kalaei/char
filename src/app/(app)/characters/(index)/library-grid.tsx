"use client";

import * as React from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CharacterActions } from "@/components/character-actions";
import { CharacterPeekButton } from "@/components/discover/character-peek";
import { CharacterPortrait } from "@/components/character-portrait";
import { ShowMore } from "@/components/show-more";
import { SearchClearIcon, SearchField, ToolbarRow, searchClearClass } from "@/components/list-toolbar";
import { filterChipClass } from "@/components/community/filter-chip";
import { Button } from "@/components/ui/button";
import { CHARACTERS_API } from "@/lib/api-urls";
import { type LibraryCard, LibraryCardSchema } from "@/lib/characters/library-card";
import { DEFAULT_LIBRARY_SORT, LIBRARY_SORTS, type LibrarySort } from "@/lib/characters/library-sort";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { normalizeQuery } from "@/lib/search-terms";
import { usePagedQuery, type Page } from "@/lib/hooks/use-paged-query";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { withParam } from "@/lib/url-params";
import { pagedSchema } from "@/lib/validators";

const PageSchema = pagedSchema(LibraryCardSchema);

/** Typing settles for this long before the grid asks the server. */
const SEARCH_DEBOUNCE_MS = 300;

/** Tags shown on a card before "+N more"; matches the card/hero/peek caps. */
const CARD_TAG_CAP = 12;

/**
 * The /characters grid (mobile M-24): the server renders the first page
 * (`first`, for `initialSort` and no search), "Show more" appends the next from
 * `GET /api/characters`, sorted, searched and paged in SQL. `stamp` changes on
 * every server render, so an archive or delete (`router.refresh()`) starts the
 * list clean instead of keeping a card that is gone.
 *
 * Sort and search are client state (M-26) so one never resets the other: the
 * sort is mirrored into `?sort=` with `replaceState` (the My images
 * convention); the search text stays OUT of the URL — a private list doesn't
 * write the user's own words into browser history (as on /chats).
 */
export function LibraryGrid({
  first,
  initialSort,
  stamp,
  shelf,
}: {
  first: Page<LibraryCard>;
  initialSort: LibrarySort;
  stamp: number;
  /** The casts preview, server-rendered. It sits between the search box and
   *  the grid, and steps aside while a search is on. */
  shelf: React.ReactNode;
}) {
  const [sort, setSort] = React.useState(initialSort);
  const [q, setQ] = React.useState("");
  const query = normalizeQuery(useDebouncedValue(q, SEARCH_DEBOUNCE_MS));
  let url = withParam(CHARACTERS_API, "sort", sort === DEFAULT_LIBRARY_SORT ? null : sort);
  url = withParam(url, "q", query || null);
  url = withParam(url, "v", String(stamp));
  const list = usePagedQuery(url, PageSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (card) => card.characterRef,
    // The server's page answers only the view it rendered.
    first: sort === initialSort && query === "" ? first : undefined,
  });
  const pickSort = (next: LibrarySort) => {
    setSort(next);
    const here = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, "", withParam(here, "sort", next === DEFAULT_LIBRARY_SORT ? null : next));
  };
  const noMatch = query !== "" && list.head !== undefined && list.rows.length === 0;
  return (
    <>
      {/* Top of the page, the platform convention (HIG/M3; /chats, /s): it
          searches the whole library, so it sits above every section. */}
      <ToolbarRow className="mb-5 sm:mb-6">
        <SearchField
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by name, tag or description…"
          aria-label="Search your characters"
          data-attr="characters:search"
          clear={
            q ? (
              <button
                type="button"
                onClick={() => setQ("")}
                aria-label="Clear search"
                data-attr="characters:clear-search"
                className={searchClearClass}
              >
                <SearchClearIcon />
              </button>
            ) : null
          }
        />
      </ToolbarRow>
      {query === "" ? shelf : null}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          All characters
        </h2>
        <div role="group" aria-label="Sort characters" className="flex gap-2">
          {LIBRARY_SORTS.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={s.key === sort}
              onClick={() => pickSort(s.key)}
              data-attr="characters:sort"
              className={filterChipClass(s.key === sort)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
      {noMatch ? (
        <div className="flex flex-col items-center gap-2.5 py-16 text-center">
          <p className="text-sm font-bold">No characters match “{query}”</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setQ("")}>
            Clear search
          </Button>
        </div>
      ) : null}
      {/* Two per row on a phone, as a compact tile (art · name · chat count):
          one per row made every card a 700px poster and a 46-character
          library a 36,000px page (M-17). The blurb and tags a tile drops
          are one tap away in the ⓘ peek and on the card's own page. */}
      <ul className="grid grid-cols-2 gap-3 sm:gap-6 lg:grid-cols-3 xl:grid-cols-4">
        {list.rows.map((c) => (
          <li key={c.characterRef} className="relative">
            <CharacterActions characterRef={c.characterRef} name={c.name} archived={false} {...c.actions} />
            {/* Full-profile peek, top-left (⋯ menu owns top-right) — the
                card itself stays a one-click doorway into chat. */}
            <div className="absolute left-2 top-2 z-10">
              <CharacterPeekButton peek={c.peek} />
            </div>
            <Link href={c.href} className="group block h-full focus-visible:outline-hidden">
              <Card className="flex h-full flex-col overflow-hidden transition-all group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
                <CharacterPortrait
                  src={c.avatarPath}
                  name={c.name}
                  fallback={c.name.slice(0, 2).toUpperCase()}
                  className="aspect-3/4 w-full"
                  reserveActionSlot
                />
                <CardHeader className="gap-0.5 pb-2 pt-4 max-sm:p-3">
                  <CardTitle className="text-sm max-sm:line-clamp-2 sm:truncate sm:text-lg">
                    {c.name || "New character"}
                  </CardTitle>
                  <CardDescription className="text-xs">
                    {c.chatCount === 0
                      ? "No chats yet"
                      : `${c.chatCount} chat${c.chatCount === 1 ? "" : "s"}`}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex-1 space-y-3 pt-0 max-sm:hidden">
                  {c.blurb ? (
                    <p className="line-clamp-3 text-sm leading-relaxed text-muted-foreground">{c.blurb}</p>
                  ) : null}
                  {c.tags.length ? (
                    // Cap the tag wall: tag-heavy characters would otherwise
                    // dump dozens of pills down the card.
                    <div className="flex flex-wrap gap-1.5">
                      {c.tags.slice(0, CARD_TAG_CAP).map((t) => (
                        <span
                          key={t}
                          className="rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium leading-5 text-primary"
                        >
                          {t}
                        </span>
                      ))}
                      {/* Not a disclosure like the public character page's:
                          this whole card is wrapped in a <Link>, so an
                          interactive control here would be swallowed by the
                          navigation (and a <button> inside an <a> is invalid
                          markup). The full list lives behind the ⓘ peek, which
                          sits OUTSIDE the link at top-left; `title` at least
                          makes the rest readable on hover. */}
                      {c.tags.length > CARD_TAG_CAP ? (
                        <span
                          title={c.tags.slice(CARD_TAG_CAP).join(", ")}
                          className="rounded-full px-2.5 py-0.5 text-[11px] font-medium leading-5 text-muted-foreground"
                        >
                          +{c.tags.length - CARD_TAG_CAP} more
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {c.fallbackText ? (
                    <p className="line-clamp-3 text-sm leading-relaxed text-muted-foreground">{c.fallbackText}</p>
                  ) : null}
                </CardContent>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
      <ShowMore
        shown={list.rows.length}
        total={list.total}
        onMore={list.more}
        loading={list.loadingMore}
        failed={!!list.error}
      />
    </>
  );
}
