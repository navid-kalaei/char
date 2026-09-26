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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, Plus, Sparkles } from "lucide-react";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { IDEA_NEW_PATH, creatorIdeaCastUrl, creatorIdeaUrl } from "@/lib/app-urls";
import {
  creatorIdeaListWireSchema,
  type CreatorIdeaWire,
} from "@/lib/characters/creator-schema";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { ListPageHeader } from "@/components/list-page-header";
import {
  SearchClearIcon,
  SearchField,
  ToolbarRow,
  ToolbarSelect,
  searchClearClass,
} from "@/components/list-toolbar";
import {
  DEFAULT_IDEA_FILTER,
  DEFAULT_IDEA_SORT,
  IDEA_FILTERS,
  IDEA_FILTER_LABELS,
  IDEA_FILTER_PARAM,
  IDEA_SORTS,
  IDEA_SORT_LABELS,
  IDEA_SORT_PARAM,
  arrangeIdeas,
  parseIdeaFilter,
  parseIdeaSort,
  type IdeaFilter,
  type IdeaSort,
} from "@/lib/characters/idea-list-arrange";
import { withParam } from "@/lib/url-params";
import {
  CREATOR_IDEAS_KEY,
  CreatorNoticeView,
  DealMoreLabel,
  creatorNotice,
  dealIdea,
  type CreatorNotice,
  requiredMicroOf,
  IdeaSentence,
} from "./creator-states";
import { CastAvatars } from "@/components/creator/cast-avatars";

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
}: {
  /** The resolved {{user}} (`resolveUserName`, on the server page) for each
   *  row's sentence — REQUIRED so no surface prints the placeholder. */
  userName: string;
}) {
  const router = useRouter();
  const [busyRef, setBusyRef] = useState<string | null>(null);
  const [notice, setNotice] = useState<CreatorNotice | null>(null);

  // Filter and sort live in the URL (`?show=`/`?sort=`, defaults omitted) so a
  // view survives a reload — the /chats convention: the params SEED state and
  // `replaceState` writes them, no server re-render for a list the browser
  // already holds. The search text stays OUT of the URL (it is the user's own
  // sentence fragments; see idea-list-arrange.ts).
  const params = useSearchParams();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<IdeaSort>(() => parseIdeaSort(params.get(IDEA_SORT_PARAM)));
  const [filter, setFilter] = useState<IdeaFilter>(() =>
    parseIdeaFilter(params.get(IDEA_FILTER_PARAM)),
  );
  const writeParam = (key: string, value: string | null) => {
    const here = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, "", withParam(here, key, value));
  };
  const pickSort = (next: IdeaSort) => {
    setSort(next);
    writeParam(IDEA_SORT_PARAM, next === DEFAULT_IDEA_SORT ? null : next);
  };
  const pickFilter = (next: IdeaFilter) => {
    setFilter(next);
    writeParam(IDEA_FILTER_PARAM, next === DEFAULT_IDEA_FILTER ? null : next);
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

  const { data, error, mutate } = useApiQuery(CREATOR_IDEAS_KEY, creatorIdeaListWireSchema, {
    revalidateOnFocus: false,
    refreshInterval: (latest) => {
      const ideas = latest?.ideas ?? [];
      if (ideas.some((i) => i.dealing)) return POLL_MS;
      // `buildingCount`, never a DRAFT tally: a stalled build is DRAFT forever
      // and polling for it never ends (fix 2026-09-07).
      const building = ideas.some((i) => i.buildingCount > 0);
      return building && Date.now() - mountedAt.current < BUILD_TAIL_MS ? POLL_MS : 0;
    },
  });

  const dealMicro =
    data?.estimate != null ? data.estimate.priceMicro * data.estimate.cap : null;

  /** "More" straight off a row — deal a hand and open the idea. A deal
   *  already in flight (409) is a SUCCESS: cards are on their way. */
  const dealMore = useCallback(
    async (idea: CreatorIdeaWire) => {
      if (busyRef !== null) return;
      setBusyRef(idea.ref);
      setNotice(null);
      const controller = new AbortController();
      aborts.current.add(controller);
      try {
        if (!idea.dealing) await dealIdea(idea.ref, controller.signal);
        void mutate();
        router.push(creatorIdeaUrl(idea.ref));
      } catch (err) {
        setNotice(
          creatorNotice(err, {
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
    [busyRef, data?.estimate.priceMicro, mutate, router],
  );

  // Derived during render — arithmetic over rows we hold, no effect to sync.
  const ideas = data?.ideas;
  const shown = useMemo(
    () => (ideas ? arrangeIdeas(ideas, { q, sort, filter }, userName) : []),
    [ideas, q, sort, filter, userName],
  );
  const total = ideas?.length;
  const query = q.trim();
  const narrowed = query !== "" || filter !== DEFAULT_IDEA_FILTER;
  const clearNarrowing = () => {
    setQ("");
    pickFilter(DEFAULT_IDEA_FILTER);
  };
  const noun = (n: number) => (n === 1 ? "idea" : "ideas");

  return (
    <>
      <ListPageHeader
        title="Your ideas"
        summary={
          total == null ? (
            "Every sentence you’ve typed."
          ) : narrowed ? (
            <>
              {shown.length} of {total} {noun(total)}
              {" · "}
              <button
                type="button"
                onClick={clearNarrowing}
                data-attr="ideas:clear-filters"
                className="text-foreground/80 underline-offset-4 hover:underline"
              >
                Clear filters
              </button>
            </>
          ) : (
            `${total} ${noun(total)} · an idea is a shelf you can keep growing.`
          )
        }
        action={
          <Link href={IDEA_NEW_PATH} className={cn(buttonVariants({ size: "sm" }), "gap-1.5 pointer-coarse:h-11")}>
            <Plus className="size-4" aria-hidden />
            New idea
          </Link>
        }
      />

      {/* "Couldn't load" is its own state, never "you have no ideas" (rule 13). */}
      {!data ? (
        <p role="status" className="text-sm text-muted-foreground">
          {error ? "Couldn’t load your ideas — they’re still there. Reload to try again." : "Loading…"}
        </p>
      ) : data.ideas.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
          No ideas yet.{" "}
          <Link href={IDEA_NEW_PATH} className="font-medium text-primary hover:underline">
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
            <ToolbarSelect
              label="Show"
              values={IDEA_FILTERS}
              labels={IDEA_FILTER_LABELS}
              value={filter}
              onChange={(e) => pickFilter(parseIdeaFilter(e.target.value))}
              data-attr="ideas:filter"
            />
            <ToolbarSelect
              label="Sort"
              values={IDEA_SORTS}
              labels={IDEA_SORT_LABELS}
              value={sort}
              onChange={(e) => pickSort(parseIdeaSort(e.target.value))}
              data-attr="ideas:sort"
            />
          </ToolbarRow>

          {/* "Your search found none" is never the same sentence as "you have none". */}
          {shown.length === 0 ? (
            <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
              {query
                ? `No ideas match “${query}”${filter !== DEFAULT_IDEA_FILTER ? ` under “${IDEA_FILTER_LABELS[filter]}”` : ""}.`
                : filter === "cast"
                  ? "None of your ideas has a cast yet."
                  : "Every idea has a cast."}
            </div>
          ) : (
            <ul className="ph-no-capture divide-y divide-border overflow-hidden rounded-xl border bg-card">
              {shown.map((idea) => {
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
                              className="rounded-sm underline decoration-border underline-offset-[3px] hover:text-foreground"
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
                              className={cn(pill, "bg-destructive/15 text-destructive hover:bg-destructive/25")}
                            >
                              {stalled} stalled · retry
                            </Link>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 sm:justify-end">
                      {idea.castCount > 0 ? (
                        <Link
                          href={creatorIdeaCastUrl(idea.ref)}
                          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "pointer-coarse:h-11")}
                        >
                          Cast
                        </Link>
                      ) : null}
                      {/* Violet = AI generation, the same colour law as the deal
                          control on the idea page. */}
                      <button
                        type="button"
                        disabled={busyRef !== null}
                        onClick={() => void dealMore(idea)}
                        className={cn(
                          buttonVariants({ variant: "outline", size: "sm" }),
                          "flex-1 gap-1.5 border-remix/40 bg-remix/10 text-remix hover:bg-remix/15 hover:text-remix pointer-coarse:h-11 sm:flex-none",
                        )}
                      >
                        {busy ? (
                          <Loader2 className="size-4 animate-spin" aria-hidden />
                        ) : (
                          <Sparkles className="size-4" aria-hidden />
                        )}
                        <span>
                          {busy ? "Writing…" : <DealMoreLabel micro={dealMicro} count={data.estimate.cap} />}
                        </span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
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
