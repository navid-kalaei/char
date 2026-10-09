"use client";

import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CharacterActions } from "@/components/character-actions";
import { CharacterPeekButton } from "@/components/discover/character-peek";
import { CharacterPortrait } from "@/components/character-portrait";
import { ShowMore } from "@/components/show-more";
import { CHARACTERS_API } from "@/lib/api-urls";
import { type LibraryCard, LibraryCardSchema } from "@/lib/characters/library-card";
import { DEFAULT_LIBRARY_SORT, type LibrarySort } from "@/lib/characters/library-sort";
import { usePagedQuery, type Page } from "@/lib/hooks/use-paged-query";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { withParam } from "@/lib/url-params";
import { pagedSchema } from "@/lib/validators";

const PageSchema = pagedSchema(LibraryCardSchema);

/** Tags shown on a card before "+N more"; matches the card/hero/peek caps. */
const CARD_TAG_CAP = 12;

/**
 * The /characters grid (mobile M-24): the server renders the first page
 * (`first`), "Show more" appends the next from `GET /api/characters`, sorted
 * and paged in SQL. `stamp` changes on every server render, so an archive or
 * delete (`router.refresh()`) starts the list clean instead of keeping a card
 * that is gone.
 */
export function LibraryGrid({
  first,
  sort,
  stamp,
}: {
  first: Page<LibraryCard>;
  sort: LibrarySort;
  stamp: number;
}) {
  const url = withParam(
    withParam(CHARACTERS_API, "sort", sort === DEFAULT_LIBRARY_SORT ? null : sort),
    "v",
    String(stamp),
  );
  const list = usePagedQuery(url, PageSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (card) => card.characterRef,
    first,
  });
  return (
    <>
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
