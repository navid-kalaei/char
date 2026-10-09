"use client";

// "My images" — the viewer's cross-character library (entry point 1a).
//
// Distinct from the community `/i` gallery by design and by name: Gallery is
// everyone's PUBLISHED images, My images is yours, published or not. It is the
// studio's own grid at page scale, so it reuses `ImageGridView` rather than
// growing a third way to render a thumb — every tile is a real link to the
// image's own page (`/images/<ref>`, the private viewer), and the only other
// thing this page adds is the unseen-dot clock it clears.

import * as React from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { filterChipClass } from "@/components/community/filter-chip";
import { ImageGridView } from "@/components/images/image-library";
import { ShowMore } from "@/components/show-more";
import { ToolbarRow, ToolbarSelect } from "@/components/list-toolbar";
import { MarkImagesSeen } from "@/components/images/mark-images-seen";
import { IMAGES_LIBRARY_API } from "@/lib/api-urls";
import { usePagedQuery } from "@/lib/hooks/use-paged-query";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { useImagesInFlight } from "@/lib/images/generation-activity";
import {
  parseImageSort,
  parsePublishedFilter,
  DEFAULT_IMAGE_SORT,
  DEFAULT_PUBLISHED_FILTER,
  IMAGE_SORTS,
  IMAGE_SORT_LABELS,
  IMAGE_SORT_PARAM,
  IMAGE_STATUS_PARAM,
  IMAGE_SUBJECT_PARAM,
  PUBLISHED_FILTERS,
  type ImageSort,
  type PublishedFilter,
} from "@/lib/images/arrange";
import { withParam } from "@/lib/url-params";
import { ImageLibraryPageSchema } from "@/lib/validators";
import { CHARACTERS_PATH, myImageUrl } from "@/lib/app-urls";

const PUBLISHED_LABELS: Record<PublishedFilter, string> = {
  all: "All",
  published: "Published",
  unpublished: "Not published",
};

/**
 * One labelled GROUP of the toolbar — three of them sit side by side on one
 * line. Stacking them (a row each) spent three lines of the fold on controls
 * and left a ragged label column; a group is self-contained, so the row wraps
 * group-by-group as the viewport narrows instead of never fitting at all.
 */
function ChipRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} data-attr="my-images:chip" className={filterChipClass(active)}>
      {children}
    </button>
  );
}

export function MyImages() {
  const inflight = useImagesInFlight();

  // The view state lives in the URL (`?sort=`/`?subject=`/`?status=`), the same
  // as /characters' `?sort=`, so it survives a reload and can be linked into.
  // The params SEED component state rather than being read every render: the
  // writer below is `history.replaceState`, and treating the query as the render
  // source would make every chip depend on Next re-publishing a manual history
  // entry. Seed once, write both.
  const params = useSearchParams();
  const [sort, setSort] = React.useState<ImageSort>(() =>
    parseImageSort(params.get(IMAGE_SORT_PARAM)),
  );
  const [subject, setSubject] = React.useState<string | null>(
    () => params.get(IMAGE_SUBJECT_PARAM),
  );
  const [published, setPublished] = React.useState<PublishedFilter>(() =>
    parsePublishedFilter(params.get(IMAGE_STATUS_PARAM)),
  );

  // The view runs in SQL (mobile M-24): `GET /api/images/library` sorts,
  // filters and pages, "Show more" appends the next page. It used to fetch the
  // newest 200 and arrange them here, so anything older was out of reach.
  // Page 0 also carries every subject and the unfiltered library summary.
  const [knownSubjects, setKnownSubjects] = React.useState<{ ref: string; name: string }[] | null>(null);
  // A filter whose subject is gone (deleted character, an unknown ref typed into
  // the URL, or its last image just deleted) falls back to "All" — DERIVED
  // during render, not repaired by an effect.
  const activeSubject =
    subject !== null && (knownSubjects === null || knownSubjects.some((s) => s.ref === subject))
      ? subject
      : null;
  let url = withParam(IMAGES_LIBRARY_API, IMAGE_SORT_PARAM, sort === DEFAULT_IMAGE_SORT ? null : sort);
  url = withParam(url, IMAGE_SUBJECT_PARAM, activeSubject);
  url = withParam(url, IMAGE_STATUS_PARAM, published === DEFAULT_PUBLISHED_FILTER ? null : published);
  const list = usePagedQuery(url, ImageLibraryPageSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (img) => img.id,
  });
  const head = list.head;
  const subjects = head?.subjects ?? knownSubjects ?? [];
  // Remember the last subject list, so a view still loading keeps its select.
  if (head?.subjects && head.subjects !== knownSubjects) setKnownSubjects(head.subjects);
  const libraryTotal = head?.libraryTotal ?? 0;
  const shown = list.rows;

  // A render this tab started has landed: re-read, so it shows without a reload.
  const wasInFlight = React.useRef(false);
  React.useEffect(() => {
    if (inflight > 0) wasInFlight.current = true;
    else if (wasInFlight.current) {
      wasInFlight.current = false;
      list.refresh();
    }
  }, [inflight, list]);

  // ONE writer for all three params. `replaceState` over `router.replace`: the
  // page is force-dynamic, so a real navigation would re-run the server render
  // to hand back a list the browser already holds. It also keeps Back meaning
  // "leave the page" instead of unwinding six chip clicks.
  const write = React.useCallback((key: string, value: string | null) => {
    const here = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, "", withParam(here, key, value));
  }, []);
  const pickSort = (next: ImageSort) => {
    setSort(next);
    write(IMAGE_SORT_PARAM, next === DEFAULT_IMAGE_SORT ? null : next);
  };
  const pickSubject = (next: string | null) => {
    setSubject(next);
    write(IMAGE_SUBJECT_PARAM, next);
  };
  const pickPublished = (next: PublishedFilter) => {
    setPublished(next);
    write(IMAGE_STATUS_PARAM, next === DEFAULT_PUBLISHED_FILTER ? null : next);
  };
  const clearFilters = () => {
    pickSubject(null);
    pickPublished(DEFAULT_PUBLISHED_FILTER);
  };

  if (list.error && head === undefined) {
    // Rule 13: a failed load is its own state — never "you have no images",
    // which would invite the user to pay for one they already own.
    return (
      <div role="alert" className="flex flex-col items-center gap-3 py-16 text-sm">
        <span className="text-destructive">Couldn’t load your images.</span>
        <Button type="button" variant="outline" size="sm" onClick={list.refresh}>
          Retry
        </Button>
      </div>
    );
  }

  if (head !== undefined && libraryTotal === 0 && inflight === 0) {
    return (
      <div className="flex flex-col items-center gap-2.5 py-16 text-center">
        <span
          aria-hidden
          className="flex h-12 w-12 items-center justify-center rounded-xl border-2 border-dashed border-border text-lg text-remix"
        >
          ✦
        </span>
        <p className="text-sm font-bold">No images yet</p>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-foreground">
          Images you generate for your characters and personas collect here. Open a character and
          use ✨ Image in the chat bar, or the studio.
        </p>
        <Link href={CHARACTERS_PATH} className={cn(buttonVariants({ size: "sm" }), "mt-1")}>Pick a character</Link>
      </div>
    );
  }

  return (
    <>
      {/* Opening this page IS looking at them — the sidebar dot clears here,
          keyed to the newest image so a render that finishes WHILE you read
          stays unseen. */}
      <MarkImagesSeen at={head?.newestAt ?? 0} />

      {/* Phone: the app's list toolbar (/chats, /s, /ideas) — native selects
          that open the platform picker, one aligned grid (M-25). The chip
          rows below are the pointer UI, from `sm`. */}
      {libraryTotal > 0 ? (
        <ToolbarRow className="pb-4 sm:hidden">
          {subjects.length > 1 ? (
            // Its own row: a character name needs the width; Sort and Status
            // split the next one.
            <div className="basis-full">
              <ToolbarSelect
                label="Character"
                values={["", ...subjects.map((s) => s.ref)]}
                labels={{ "": "All characters", ...Object.fromEntries(subjects.map((s) => [s.ref, s.name] as const)) }}
                value={activeSubject ?? ""}
                onChange={(e) => pickSubject(e.target.value === "" ? null : e.target.value)}
                data-attr="my-images:subject"
              />
            </div>
          ) : null}
          <ToolbarSelect
            label="Sort"
            values={IMAGE_SORTS}
            labels={IMAGE_SORT_LABELS}
            value={sort}
            onChange={(e) => pickSort(parseImageSort(e.target.value))}
            data-attr="my-images:sort"
          />
          <ToolbarSelect
            label="Status"
            values={PUBLISHED_FILTERS}
            labels={PUBLISHED_LABELS}
            value={published}
            onChange={(e) => pickPublished(parsePublishedFilter(e.target.value))}
            data-attr="my-images:status"
          />
        </ToolbarRow>
      ) : null}

      {/* Nothing to arrange while the first generation is still in flight. */}
      <div
        className={
          libraryTotal === 0
            ? "hidden"
            : "flex flex-wrap items-center gap-x-5 gap-y-2.5 pb-4 max-sm:hidden"
        }
      >
        {/* A SELECT, not chips: the browse pass hit an account with 37
            characters, and 37 pills is a wall, not a filter. A native select is
            the one control that works at two subjects and at forty — and it
            comes with keyboard nav and a searchable list for free. Hidden at one
            subject, where it could only ever say "everything". */}
        {subjects.length > 1 ? (
          <ChipRow label="Character">
            {/* `appearance-none` + our own chevron: the native control renders at
                its own height and with its own arrow, which is what made this row
                sit taller than the two chip rows around it. Same pill metrics as
                `filterChipClass` so all three rows read as one toolbar. */}
            <div className="relative inline-flex">
              <select
                value={activeSubject ?? ""}
                onChange={(e) => pickSubject(e.target.value === "" ? null : e.target.value)}
                aria-label="Filter by character"
                data-attr="my-images:subject"
                className={`h-8 max-w-[240px] cursor-pointer appearance-none truncate rounded-full border py-0 pl-[11px] pr-7 text-base transition-colors sm:text-xs pointer-coarse:h-11 pointer-coarse:pl-4 ${
                  activeSubject === null
                    ? "border-border bg-card text-foreground/85 hover:bg-secondary hover:text-foreground"
                    : "border-primary/45 bg-primary/15 font-medium text-primary"
                }`}
              >
                <option value="">All characters</option>
                {/* Value is the REF, label is the name: two characters can share a
                    name, and it is the ref that goes in the URL. */}
                {subjects.map((s) => (
                  <option key={s.ref} value={s.ref}>
                    {s.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                aria-hidden
                className="pointer-events-none absolute right-[9px] top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground"
              />
            </div>
          </ChipRow>
        ) : null}
        {/* Sort and Status ride the right edge; the character filter — the one
            that changes WHICH images you are looking at — leads on the left.
            `ml-auto` only once there is something to its left, or a row with no
            character filter would sit right-aligned against nothing. */}
        <div
          className={`flex flex-wrap items-center gap-x-5 gap-y-2.5 ${
            subjects.length > 1 ? "ml-auto" : ""
          }`}
        >
          <ChipRow label="Sort">
            {IMAGE_SORTS.map((option) => (
              <Chip key={option} active={sort === option} onClick={() => pickSort(option)}>
                {IMAGE_SORT_LABELS[option]}
              </Chip>
            ))}
          </ChipRow>
          <ChipRow label="Status">
            {PUBLISHED_FILTERS.map((option) => (
              <Chip key={option} active={published === option} onClick={() => pickPublished(option)}>
                {PUBLISHED_LABELS[option]}
              </Chip>
            ))}
          </ChipRow>
        </div>
      </div>

      {/* Filtered down to nothing is NOT the "no images yet" state above — that
          one sells a generation the viewer has already paid for. */}
      {head !== undefined && shown.length === 0 && libraryTotal > 0 ? (
        <div className="flex flex-col items-center gap-2.5 py-16 text-center">
          <p className="text-sm font-bold">Nothing matches these filters</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={clearFilters}
            data-attr="my-images:clear-filters"
          >
            Clear filters
          </Button>
        </div>
      ) : (
        /* Selection is the STUDIO's batch-action mode (publish, set avatar,
           delete against one subject). This page is a library view — no batch
           bar here, so no `selected`/`onToggleSelect`: the thumbs render as
           plain links, and a tap opens the image's page. */
        <>
          <ImageGridView
            images={shown}
            /* A skeleton tile leads the grid, so it only tells the truth in the
               default view — under a filter or another order, the arriving image
               may not land there at all. */
            pending={sort === "newest" && activeSubject === null && published === "all" ? inflight : 0}
            /* No count/order strip: the h1 and the Sort chips already say both. */
            header={false}
            href={(img) => myImageUrl(img.id)}
            /* A page, not the studio's bordered panel: the panel padding would
               indent the count strip and the tiles past the filter toolbar. */
            flush
          />
          <ShowMore
            shown={shown.length}
            total={list.total}
            onMore={list.more}
            loading={list.loadingMore}
            failed={!!list.error}
          />
        </>
      )}
    </>
  );
}
