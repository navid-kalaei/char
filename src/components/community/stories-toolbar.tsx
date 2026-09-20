"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  SearchClearIcon,
  SearchField,
  ToolbarRow,
  ToolbarSelect,
  searchClearClass,
} from "@/components/list-toolbar";
import { STORIES_PATH, storiesIndexUrl } from "@/lib/community/urls";
import {
  STORY_INDEX_SORTS,
  STORY_INDEX_SORT_LABELS,
  type StoryIndexSort,
} from "@/lib/community/types";
import { parseStoryIndexSort } from "@/lib/community/validators";
import { normalizeQuery } from "@/lib/search-terms";
import { TIMEFRAMES, TIMEFRAME_LABELS, parseTimeframe, type Timeframe } from "@/lib/timeframe";

/**
 * The `/s` search + sort + time bar. The URL is the ONE source of truth
 * (`?q=` `?sort=` `?time=`, defaults omitted), so a view is shareable and Back
 * works; the server page parses it and re-queries. Nothing is mirrored into
 * state: the inputs are UNCONTROLLED and re-keyed by the server value, so a
 * navigation (Back, "Clear filters", a pasted link) always repaints them.
 *
 * ONE path for every change: a pick auto-submits the form, Enter submits it,
 * and `onSubmit` reads all three fields and builds the URL through
 * `storiesIndexUrl` — so typed-but-unsent search text survives a sort change and
 * a default can never leak into the address bar. The `action`/`method` +
 * field names are the no-JS fallback (Enter still searches). A sort/filter is a
 * VIEW state, not a destination: `replace`, like the shelf's SortSwitch, so
 * Back leaves the page instead of stepping through every pick.
 */
export function StoriesToolbar({
  q,
  sort,
  time,
}: {
  q: string;
  sort: StoryIndexSort;
  time: Timeframe;
}) {
  const router = useRouter();

  function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const field = (name: string) => (typeof data.get(name) === "string" ? String(data.get(name)) : "");
    router.replace(
      storiesIndexUrl({
        q: normalizeQuery(field("q")),
        sort: parseStoryIndexSort(field("sort")),
        time: parseTimeframe(field("time")),
      }),
      { scroll: false },
    );
  }

  return (
    <form
      action={STORIES_PATH}
      method="get"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        submit(e.currentTarget);
      }}
    >
      <ToolbarRow>
        <SearchField
          key={`q-${q}`}
          name="q"
          defaultValue={q}
          placeholder="Search stories by title, description or character…"
          aria-label="Search stories"
          data-attr="stories:search"
          clear={
            q ? (
              <Link
                href={storiesIndexUrl({ sort, time })}
                replace
                scroll={false}
                aria-label="Clear search"
                data-attr="stories:clear-search"
                className={searchClearClass}
              >
                <SearchClearIcon />
              </Link>
            ) : null
          }
        />
        <ToolbarSelect
          key={`sort-${sort}`}
          label="Sort"
          name="sort"
          values={STORY_INDEX_SORTS}
          labels={STORY_INDEX_SORT_LABELS}
          defaultValue={sort}
          onChange={(e) => e.currentTarget.form?.requestSubmit()}
          data-attr="stories:sort"
        />
        <ToolbarSelect
          key={`time-${time}`}
          label="Published"
          name="time"
          values={TIMEFRAMES}
          labels={TIMEFRAME_LABELS}
          defaultValue={time}
          onChange={(e) => e.currentTarget.form?.requestSubmit()}
          data-attr="stories:timeframe"
        />
      </ToolbarRow>
    </form>
  );
}
