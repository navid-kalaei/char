"use client";

// "Your ideas" — the shelf, now a page of its own (/ideas): every
// idea the user has typed, newest first, each with its rollups and two doors —
// the idea (nominees) and its cast. Moved here from Spark so the URL tree is
// hackable top to bottom; Spark keeps a link.
//
// It is a LIST page and wears the list-page chrome (`ListPageHeader` + the
// bordered, divided `<ul>` that /chats and /s use), not the creator's 760px
// card: a shelf boxed inside a card inside a card, set in 10px mono, read as
// a debug panel next to its siblings (owner report 2026-09-26).

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, Plus, Sparkles } from "lucide-react";
import { usePagedQuery } from "@/lib/hooks/use-paged-query";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { normalizeQuery } from "@/lib/search-terms";
import { ShowMore } from "@/components/show-more";
import { IDEA_NEW_PATH, creatorIdeaCastUrl, creatorIdeaUrl } from "@/lib/app-urls";
import {
  creatorIdeaPageWireSchema,
  type CreatorIdeaWire,
} from "@/lib/characters/creator-schema";
import { cn, TOUCH_ZONE } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";
import { filterChipClass } from "@/components/community/filter-chip";
import { ListPageHeader } from "@/components/list-page-header";
import { MyCharactersTabs } from "@/components/my-characters-tabs";
import {
  SearchClearIcon,
  SearchField,
  ToolbarRow,
  searchClearClass,
} from "@/components/list-toolbar";
import {
  DEFAULT_IDEA_SORT,
  IDEA_SORTS,
  IDEA_SORT_LABELS,
  IDEA_SORT_PARAM,
  parseIdeaSort,
  type IdeaSort,
} from "@/lib/characters/idea-list-arrange";
import { withParam } from "@/lib/url-params";
import {
  CreateMoreLabel,
  CreatorNoticeView,
  DealModeMenu,
  DealMoreLabel,
  creatorNotice,
  dealIdea,
  type CreatorNotice,
  requiredMicroOf,
  IdeaSentence,
} from "./creator-states";
import { CastAvatars } from "@/components/creator/cast-avatars";
import { apiSend } from "@/lib/api-client";
import { IDEAS_LIBRARY_API, SETTINGS_API } from "@/lib/api-urls";

/** Typing settles for this long before the list asks the server (/characters'). */
const SEARCH_DEBOUNCE_MS = 300;

/** Same live-update cadence as every creator surface. */
const POLL_MS = 3_000;
/** `draft` means "building" OR "abandoned" (slice 1's contract), so a poll
 *  keyed on it alone would spin forever on a dead build. Bound it to a window
 *  after arrival: a live build moves within that, an abandoned one never will. */
const BUILD_TAIL_MS = 3 * 60_000;

/** The chat row's status pill, in the ideas row's three colours. */
const pill = "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide";

export function IdeasIndex({
  userName,
  autoBuild: savedAutoBuild,
}: {
  /** Every row's deal button's remembered mode (settings `creatorAutoBuild`),
   *  server-read — the idea page's, cast page's and Spark's same setting. */
  autoBuild: boolean;
  /** The resolved {{user}} (`resolveUserName`, on the server page) for each
   *  row's sentence — REQUIRED so no surface prints the placeholder. */
  userName: string;
}) {
  const router = useRouter();
  // ONE mode for every row: switching it on any row relabels them all. A lost
  // save only forgets a default — every press sends its mode explicitly.
  const [autoBuild, setAutoBuild] = useState(savedAutoBuild);
  const chooseMode = (next: boolean) => {
    setAutoBuild(next);
    void apiSend("PUT", SETTINGS_API, { creatorAutoBuild: next }).catch(() => {});
  };
  const [busyRef, setBusyRef] = useState<string | null>(null);
  const [notice, setNotice] = useState<CreatorNotice | null>(null);

  // The sort lives in the URL (`?sort=`, defaults omitted) so a
  // view survives a reload — the /chats convention: the params SEED state and
  // `replaceState` writes them, no server re-render for a list the browser
  // already holds. The search text stays OUT of the URL (it is the user's own
  // sentence fragments; see idea-list-arrange.ts).
  const params = useSearchParams();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<IdeaSort>(() => parseIdeaSort(params.get(IDEA_SORT_PARAM)));
  const writeParam = (key: string, value: string | null) => {
    const here = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, "", withParam(here, key, value));
  };
  const pickSort = (next: IdeaSort) => {
    setSort(next);
    writeParam(IDEA_SORT_PARAM, next === DEFAULT_IDEA_SORT ? null : next);
  };

  const mountedAt = useRef(0);
  useEffect(() => {
    mountedAt.current = Date.now();
  }, []);
  // Rule 12: every request this screen starts dies with it.
  const aborts = useRef(new Set<AbortController>());
  useEffect(() => {
    const set = aborts.current;
    return () => set.forEach((c) => c.abort());
  }, []);

  // Searched, sorted and paged on the SERVER, 48 at a time (mobile M-24) —
  // the /characters grid's shape. Client-seeded: the page renders no rows.
  const query = normalizeQuery(useDebouncedValue(q, SEARCH_DEBOUNCE_MS));
  let url = withParam(IDEAS_LIBRARY_API, "sort", sort === DEFAULT_IDEA_SORT ? null : sort);
  url = withParam(url, "q", query || null);
  const list = usePagedQuery(url, creatorIdeaPageWireSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (idea) => idea.ref,
  });
  const { rows: ideas, head: data, error, refresh } = list;

  // Live updates re-read every page held. `buildingCount`, never a DRAFT tally:
  // a stalled build is DRAFT forever and polling for it never ends (fix
  // 2026-09-07).
  const dealing = ideas.some((i) => i.dealing);
  const building = ideas.some((i) => i.buildingCount > 0);
  useEffect(() => {
    if (!dealing && !building) return;
    const t = setInterval(() => {
      if (dealing || Date.now() - mountedAt.current < BUILD_TAIL_MS) refresh();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [dealing, building, refresh]);

  const dealMicro =
    data?.estimate != null ? data.estimate.priceMicro * data.estimate.cap : null;

  /** "More" straight off a row — deal a hand and open the idea (to pick) or,
   *  Create directly, its cast (where every card is built). In Suggest mode a
   *  deal already in flight (409) is a SUCCESS: cards are on their way. */
  const dealMore = useCallback(
    async (idea: CreatorIdeaWire) => {
      if (busyRef !== null) return;
      const mode = autoBuild;
      setBusyRef(idea.ref);
      setNotice(null);
      const controller = new AbortController();
      aborts.current.add(controller);
      const n = data?.estimate.cap ?? 1;
      try {
        if (mode) await dealIdea(idea.ref, controller.signal, undefined, true);
        else if (!idea.dealing) await dealIdea(idea.ref, controller.signal);
        refresh();
        router.push(mode ? creatorIdeaCastUrl(idea.ref) : creatorIdeaUrl(idea.ref));
      } catch (err) {
        setNotice(
          mode
            ? // All-or-nothing: requiredMicro is the TOTAL, shared out per
              // character (the cast page's same mapping).
              creatorNotice(err, { count: n, priceMicro: Math.ceil(requiredMicroOf(err, 0) / n), noun: "character" })
            : creatorNotice(err, {
                count: 1,
                priceMicro: requiredMicroOf(err, data?.estimate.priceMicro ?? 0),
                noun: "suggestion",
              }),
        );
      } finally {
        aborts.current.delete(controller);
        setBusyRef(null);
      }
    },
    [autoBuild, busyRef, data?.estimate.cap, data?.estimate.priceMicro, refresh, router],
  );

  const total = data?.all;
  const narrowed = query !== "";
  const noun = (n: number) => (n === 1 ? "idea" : "ideas");

  return (
    <>
      <ListPageHeader
        title="Your ideas"
        summary={
          total == null ? (
            "Every sentence you’ve typed."
          ) : narrowed ? (
            // The count only: clearing lives in the field's ⨉ and the no-match
            // state's button, as on /characters — a third "Clear search" in the
            // summary doubled the one below it.
            `${list.total} of ${total} ${noun(total)}`
          ) : (
            `${total} ${noun(total)} · an idea is a shelf you can keep growing.`
          )
        }
        action={
          // Desktop only, as on /characters: below lg the tab bar's centre "+"
          // opens this same page (M-30).
          <Link href={IDEA_NEW_PATH} className={cn(buttonVariants({ size: "sm" }), "hidden gap-1.5 lg:inline-flex")}>
            <Plus className="size-4" aria-hidden />
            New idea
          </Link>
        }
        // The other half of the My characters section is one tap away; the
        // strip renders in every state, so "Couldn't load" never strands you.
        tabs={<MyCharactersTabs active="ideas" />}
      />

      {/* "Couldn't load" is its own state, never "you have no ideas" (rule 13). */}
      {!data ? (
        <p role="status" className="text-sm text-muted-foreground">
          {error ? "Couldn’t load your ideas — they’re still there. Reload to try again." : "Loading…"}
        </p>
      ) : data.all === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
          No ideas yet.{" "}
          <Link href={IDEA_NEW_PATH} className={cn("font-medium text-primary hover:underline", TOUCH_ZONE)}>
            Type your first one
          </Link>
          .
        </div>
      ) : (
        <div className="space-y-4">
          <ToolbarRow>
            <SearchField
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search your ideas…"
              aria-label="Search ideas"
              data-attr="ideas:search"
              clear={
                q ? (
                  <button
                    type="button"
                    onClick={() => setQ("")}
                    aria-label="Clear search"
                    data-attr="ideas:clear-search"
                    className={searchClearClass}
                  >
                    <SearchClearIcon />
                  </button>
                ) : null
              }
            />
          </ToolbarRow>

          {/* The /characters shape, chip for chip: a section label on the left,
              the sort as a pressed-chip group on the right. The two tabs of one
              section must not sort differently (a <select> here read as a
              different product beside the chips next door, owner 2026-10-11). */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              All ideas
            </h2>
            <div role="group" aria-label="Sort ideas" className="flex flex-wrap gap-2">
              {IDEA_SORTS.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={s === sort}
                  onClick={() => pickSort(s)}
                  data-attr="ideas:sort"
                  className={filterChipClass(s === sort)}
                >
                  {IDEA_SORT_LABELS[s]}
                </button>
              ))}
            </div>
          </div>

          {/* "Your search found none" is never the same sentence as "you have none". */}
          {narrowed && list.total === 0 ? (
            <div className="flex flex-col items-center gap-2.5 py-16 text-center">
              <p className="text-sm font-bold">No ideas match “{query}”</p>
              <Button type="button" variant="outline" size="sm" onClick={() => setQ("")}>
                Clear search
              </Button>
            </div>
          ) : (
            <>
              <ul className="ph-no-capture divide-y divide-border overflow-hidden rounded-xl border bg-card">
                {ideas.map((idea) => {
                  const { buildingCount: building, stalledCount: stalled, readyCount: ready } = idea;
                  const busy = busyRef === idea.ref;
                  return (
                    <li
                      key={idea.ref}
                      className="flex flex-col gap-3 px-4 py-3 transition-colors hover:bg-accent/40 focus-within:bg-accent/40 sm:flex-row sm:items-center sm:gap-4"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <CastAvatars paths={idea.castAvatars} />
                        <div className="min-w-0 flex-1">
                          <Link
                            href={creatorIdeaUrl(idea.ref)}
                            className="line-clamp-2 rounded-sm text-sm font-medium text-foreground/90 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {idea.text ? (
                              <IdeaSentence text={idea.text} userName={userName} />
                            ) : (
                              <span className="italic text-muted-foreground">pure inspiration — no words</span>
                            )}
                          </Link>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            {idea.castCount > 0 ? (
                              <span className="tabular-nums">
                                Cast of {idea.castCount} · {ready} ready
                              </span>
                            ) : (
                              /* No cast, no cast door (audit B10): the way to a cast is
                                 the idea page, where suggestions are dealt and built. */
                              <Link
                                href={creatorIdeaUrl(idea.ref)}
                                className="touch-zone rounded-sm underline decoration-border underline-offset-[3px] hover:text-foreground"
                              >
                                No cast yet — see suggestions
                              </Link>
                            )}
                            {idea.dealing ? (
                              <span className={cn(pill, "bg-warning/15 text-warning")}>
                                <Loader2 className="size-3 animate-spin" aria-hidden />
                                Writing suggestions
                              </span>
                            ) : null}
                            {building > 0 ? (
                              <span className={cn(pill, "bg-warning/15 text-warning")}>
                                <Loader2 className="size-3 animate-spin" aria-hidden />
                                {building} building
                              </span>
                            ) : null}
                            {stalled > 0 ? (
                              <Link
                                href={creatorIdeaCastUrl(idea.ref)}
                                className={cn(pill, "touch-zone bg-destructive/15 text-destructive hover:bg-destructive/25")}
                              >
                                {stalled} stalled · retry
                              </Link>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {/* flex-wrap: at 360 the deal button's nowrap label + price
                          can't sit beside Cast, so it takes its own line (S2). */}
                      <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                        {idea.castCount > 0 ? (
                          <Link
                            href={creatorIdeaCastUrl(idea.ref)}
                            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "pointer-coarse:h-11")}
                          >
                            Cast
                          </Link>
                        ) : null}
                        {/* Violet = AI generation, the same colour law as the deal
                            control on the idea page. A split button: the chevron
                            is the idea page's same mode menu. min-w-fit: overflow-hidden
                            would otherwise let it SHRINK beside Cast at 360 (clipping
                            the price and the chevron) instead of wrapping. */}
                        <div className="flex min-w-fit flex-1 items-stretch overflow-hidden rounded-md border border-remix/40 bg-remix/10 sm:flex-none">
                          <button
                            type="button"
                            // A Create press while a hand is still landing would
                            // 409 — the row waits for the cards it already asked for.
                            disabled={busyRef !== null || (autoBuild && idea.dealing)}
                            onClick={() => void dealMore(idea)}
                            className={cn(
                              buttonVariants({ variant: "ghost", size: "sm" }),
                              "h-auto min-h-9 flex-1 gap-1.5 whitespace-normal rounded-none px-2.5 py-1.5 text-remix hover:bg-remix/15 hover:text-remix pointer-coarse:min-h-11",
                            )}
                          >
                            {busy ? (
                              <Loader2 className="size-4 animate-spin" aria-hidden />
                            ) : (
                              <Sparkles className="size-4" aria-hidden />
                            )}
                            <span>
                              {busy ? (
                                autoBuild ? "Starting…" : "Writing…"
                              ) : autoBuild ? (
                                <CreateMoreLabel estimate={data.estimate} count={data.estimate.cap} />
                              ) : (
                                <DealMoreLabel micro={dealMicro} count={data.estimate.cap} />
                              )}
                            </span>
                          </button>
                          <DealModeMenu autoBuild={autoBuild} onChange={chooseMode} disabled={busyRef !== null} />
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <ShowMore
                shown={ideas.length}
                total={list.total}
                onMore={list.more}
                loading={list.loadingMore}
                failed={!!error}
              />
            </>
          )}
        </div>
      )}

      {notice ? (
        <div className="mt-4">
          <CreatorNoticeView
            notice={notice}
            onRetry={() => setNotice(null)}
            onDismiss={() => setNotice(null)}
          />
        </div>
      ) : null}
    </>
  );
}
