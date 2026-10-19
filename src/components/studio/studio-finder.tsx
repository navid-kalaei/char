"use client";

// The studio home's FINDER — the hero search box as a real ARIA combobox: focus
// or type and a listbox opens right under the input with grouped, labelled
// results (My characters · N, From the community · M, and a Create row), so
// what the search covers is visible instead of implied. The page underneath
// never reshapes; picking a row is what leaves.
//
// The community group is a SERVER search (`GET /api/studio/community?q=`, paged
// with a "Show more" row): the page holds only the first community rows, so
// filtering them here would search a sample. The own group is a server list
// too (`GET /api/characters?shape=studio`, `useStudioMine`): the page renders
// only its first rows; a query, the "View all" door or "Show more" asks for
// the rest, ranked in SQL (name prefix → name → card text).
//
// It replaced three searches that each filtered something different: the hero
// input silently filtering the sections below it, the "View all" roster modal
// and the "Browse all" community modal. Those two doors now open THIS list
// pre-scoped (`openWith("mine" | "community")`).
//
// Keyboard: ↑/↓ move, Enter picks, Tab leaves, Escape closes (owned by
// dialog-stack through usePopoverDismiss — never a second document listener).
// Focus never leaves the input: the listbox swallows mousedown so a click on a
// row can't blur-close the list before the click lands.

import * as React from "react";
import { useRouter } from "next/navigation";
import { Plus, Search } from "lucide-react";
import { IDEA_NEW_PATH, studioUrl } from "@/lib/app-urls";
import { avatarSized, studioCommunityApi } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";
import { usePagedQuery } from "@/lib/hooks/use-paged-query";
import { usePopoverDismiss } from "@/lib/hooks/use-popover-dismiss";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { SEARCH_DEBOUNCE_MS, normalizeQuery } from "@/lib/search-terms";
import { useCloneAndGo } from "@/components/studio/studio-community-browse";
import { useStudioMine } from "@/components/studio/use-studio-mine";
import {
  buildFinderGroups,
  type FinderCommunity,
  type FinderRow,
  type FinderScope,
} from "@/components/studio/studio-finder-rows";
import { assertNever, cn } from "@/lib/utils";
import {
  StudioCommunityPageSchema,
  type StudioCommunityList,
  type StudioPickerPage,
} from "@/lib/studio/studio-schema";

/** The finder's state lives in the PAGE (this hook), not the component, so the
 *  page's own "View all" / "Browse all" doors can open the list pre-scoped
 *  without an imperative handle. */
export function useStudioFinder() {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [scope, setScope] = React.useState<FinderScope>("all");
  const inputRef = React.useRef<HTMLInputElement>(null);
  const openWith = React.useCallback((next: FinderScope) => {
    setScope(next);
    setQuery("");
    setOpen(true);
    inputRef.current?.focus();
  }, []);
  // Closing resets the scope: a door's narrowing must not outlive the door.
  const close = React.useCallback(() => {
    setOpen(false);
    setScope("all");
  }, []);
  return {
    open,
    setOpen,
    query,
    setQuery,
    scope,
    setScope,
    inputRef,
    openWith,
    close,
  };
}
export type StudioFinderState = ReturnType<typeof useStudioFinder>;

const SCOPES: ReadonlyArray<{ key: FinderScope; label: string }> = [
  { key: "all", label: "All" },
  { key: "mine", label: "My characters" },
  { key: "community", label: "Community" },
];

export function StudioFinder({
  mine,
  community,
  finder,
}: {
  /** The first own characters in the studio order + the library count; they
   *  stand in until the list's own first page is asked for and lands. */
  mine: StudioPickerPage;
  /** The first community rows the page rendered with (rule 13: null = that
   *  read failed). They stand in until the list's own first page lands. */
  community: StudioCommunityList | null;
  finder: StudioFinderState;
}) {
  const router = useRouter();
  const { open, setOpen, query, setQuery, scope, setScope, inputRef, close } =
    finder;
  const [highlight, setHighlight] = React.useState(0);
  const { pick, busyId, error } = useCloneAndGo();
  // Outside click + Escape (dialog-stack). The ref goes on the wrapper that
  // holds BOTH the input and the list, so a click on either is "inside".
  const wrapRef = usePopoverDismiss<HTMLDivElement>(open, close);
  const uid = React.useId();
  const listId = `${uid}-list`;

  // Each group is ONE server request per settled query, fetched only while
  // the list is open on a scope that shows it. Community: not at all when the
  // page knows nobody has opted in. Own: unsearched, only once more than the
  // page's first rows are wanted (the "mine" scope, or its "Show more").
  const settledQuery = normalizeQuery(useDebouncedValue(query, SEARCH_DEBOUNCE_MS));
  const [mineMore, setMineMore] = React.useState(false);
  const mineList = useStudioMine({
    active: open && scope !== "community" && (settledQuery !== "" || scope === "mine" || mineMore),
    q: settledQuery,
    first: mine,
  });
  const anyCommunity = community === null || community.total > 0;
  const paged = usePagedQuery(
    open && scope !== "mine" && anyCommunity ? studioCommunityApi({ q: settledQuery, chip: "all" }) : null,
    StudioCommunityPageSchema,
    { pageSize: LIST_PAGE_SIZE, keyOf: (row) => row.publicId },
  );
  // A failed FIRST page is its own state (rule 13), never the previous
  // query's rows (`stale`) and never "no match".
  const failed = paged.error !== undefined && (paged.stale || paged.rows.length === 0);
  // A LATER page failed: the rows held stay, the "Show more" row is the retry.
  const moreFailed = paged.error !== undefined && !failed;
  // Until the unqueried list's first page lands, the page's rows stand in —
  // the same ranking, so the same first rows.
  const standIn = settledQuery === "" && paged.rows.length === 0 && !failed ? community : null;
  const communityList: FinderCommunity = {
    rows: standIn?.items ?? paged.rows,
    total: standIn?.total ?? paged.total,
    any: anyCommunity,
    failed,
  };

  const groups = buildFinderGroups({
    query: settledQuery,
    scope,
    mine: { rows: mineList.rows, total: mineList.total, failed: mineList.failed, pending: mineList.pending },
    community: communityList,
  });
  const flat = groups.flatMap((g) => g.rows);
  // Clamped as a derived value (never an effect): the stored index can run past
  // the end after a query narrows the list.
  const clamped = flat.length ? Math.min(highlight, flat.length - 1) : 0;
  const activeRow = open ? flat[clamped] : undefined;
  const needle = settledQuery;
  // The paging state behind a group's "more" row.
  const pager = (group: "mine" | "community") =>
    group === "mine"
      ? { loadingMore: mineList.loadingMore, moreFailed: mineList.moreFailed, held: mineList.rows.length, total: mineList.total }
      : { loadingMore: paged.loadingMore, moreFailed, held: communityList.rows.length, total: communityList.total };

  const select = (row: FinderRow) => {
    if (busyId !== null) return;
    switch (row.kind) {
      case "community":
        void pick(row.publicId); // stays open: the row shows "Opening…" until the route lands
        return;
      case "more":
        if (row.group === "community") paged.more();
        // Unsearched, the first "more" switches from the page's rows to the
        // server list (its page 0 continues them in the same order).
        else if (settledQuery === "" && scope !== "mine" && !mineMore) setMineMore(true);
        else mineList.more();
        return;
      case "retry":
        if (row.group === "community") paged.refresh();
        else mineList.refresh();
        return;
      case "mine":
        close();
        router.push(studioUrl(row.ref));
        return;
      case "create":
        close();
        router.push(IDEA_NEW_PATH);
        return;
      default:
        return assertNever(row);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      else setHighlight(Math.min(flat.length - 1, clamped + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (open) setHighlight(Math.max(0, clamped - 1));
    } else if (e.key === "Enter") {
      if (!open) return;
      e.preventDefault();
      const row = flat[clamped];
      if (row) select(row);
    } else if (e.key === "Tab") {
      close(); // Tab LEAVES a combobox; the list must not linger behind it
    }
  };

  const mineCount = mineList.total;
  const communityCount = failed ? null : communityList.total;
  const showScopes = anyCommunity;

  return (
    <div ref={wrapRef} className="relative w-full max-w-[460px]">
      <Search
        className="pointer-events-none absolute left-3.5 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeRow ? `${uid}-${activeRow.id}` : undefined}
        aria-label="Find a character to create with"
        autoComplete="off"
        spellCheck={false}
        autoCorrect="off"
        // Enter opens the highlighted row, so the key says "go".
        enterKeyHint="go"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setHighlight(0);
          if (!open) setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder="Find a character to create with…"
        className="min-h-11 w-full rounded-xl border bg-card pl-10 pr-4 text-base sm:text-sm placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      />
      {/* What the list covers, for a screen reader — the sighted user reads it
          off the group labels. */}
      <span aria-live="polite" className="sr-only">
        {open
          ? `${mineCount} of your characters${
              communityCount !== null
                ? `, ${communityCount} from the community`
                : ""
            }`
          : ""}
      </span>

      {open ? (
        <div
          // Keep the caret in the input: a mousedown on a row must not blur it
          // (which would dismiss the list before the click arrives).
          onMouseDown={(e) => e.preventDefault()}
          className="absolute inset-x-0 top-full z-10 mt-2 flex max-h-[min(60vh,28rem)] flex-col overflow-hidden rounded-xl border bg-card text-left shadow-2xl animate-in fade-in zoom-in-95 duration-100"
        >
          {showScopes ? (
            <div
              className="flex gap-1.5 border-b px-3 py-2"
              role="group"
              aria-label="Show"
            >
              {SCOPES.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  tabIndex={-1}
                  aria-pressed={scope === s.key}
                  onClick={() => {
                    setScope(s.key);
                    setHighlight(0);
                  }}
                  className={cn(
                    "min-h-7 rounded-full border px-2.5 text-xs transition-colors pointer-coarse:min-h-9",
                    scope === s.key
                      ? "border-primary/60 bg-primary/20 text-primary"
                      : "border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
          ) : null}
          <div
            id={listId}
            role="listbox"
            className="min-h-0 overflow-y-auto py-1"
          >
            {error ? (
              <p role="alert" className="px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            ) : null}
            {groups.map((group) => {
              const labelId = `${uid}-${group.key}-label`;
              const empty = group.rows.length === 0;
              if (group.key === "create") {
                return group.rows.map((row) => (
                  <Row
                    key={row.id}
                    id={`${uid}-${row.id}`}
                    selected={activeRow?.id === row.id}
                    onHover={() => setHighlight(flat.indexOf(row))}
                    onSelect={() => select(row)}
                    className="border-t"
                  >
                    <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full border border-dashed">
                      <Plus className="h-3.5 w-3.5" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      Create a new character
                    </span>
                  </Row>
                ));
              }
              return (
                <div
                  key={group.key}
                  role="group"
                  aria-labelledby={labelId}
                  className="py-1"
                >
                  <div
                    id={labelId}
                    className="px-3 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    {group.label}
                  </div>
                  {group.failed ? (
                    // Rule 13: a failed read is its own state, never "nobody";
                    // the retry row under it is the way forward.
                    <p
                      role="alert"
                      className="px-3 py-2 text-xs text-destructive"
                    >
                      {group.key === "mine"
                        ? "Couldn’t load your characters."
                        : "Couldn’t load community characters."}
                    </p>
                  ) : empty ? (
                    <p className="px-3 py-2 text-xs text-muted-foreground">
                      {group.key === "mine"
                        ? needle
                          ? mineList.pending
                            ? "Searching…"
                            : `No character matches “${needle}”.`
                          : "You don’t have any characters yet."
                        : "No community match."}
                    </p>
                  ) : null}
                  {group.rows.map((row) => {
                    if (row.kind === "create") return null;
                    if (row.kind === "more" || row.kind === "retry") {
                      const p = pager(row.group);
                      return (
                        <Row
                          key={row.id}
                          id={`${uid}-${row.id}`}
                          selected={activeRow?.id === row.id}
                          disabled={busyId !== null || p.loadingMore}
                          onHover={() => setHighlight(flat.indexOf(row))}
                          onSelect={() => select(row)}
                          className="text-primary"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {row.kind === "retry"
                              ? "Try again"
                              : p.loadingMore
                                ? "Loading…"
                                : p.moreFailed
                                  ? "Couldn’t load more — try again"
                                  : "Show more"}
                          </span>
                          {row.kind === "more" ? (
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                              {p.held} of {p.total}
                            </span>
                          ) : null}
                        </Row>
                      );
                    }
                    const busy =
                      row.kind === "community" && busyId === row.publicId;
                    return (
                      <Row
                        key={row.id}
                        id={`${uid}-${row.id}`}
                        selected={activeRow?.id === row.id}
                        disabled={busyId !== null && !busy}
                        onHover={() => setHighlight(flat.indexOf(row))}
                        onSelect={() => select(row)}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- authorizing/public avatar routes */}
                        <img
                          src={avatarSized(row.avatarPath, AVATAR_PEEK_WIDTH)}
                          alt=""
                          loading="lazy"
                          className="h-7 w-7 flex-none rounded-full border object-cover"
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {row.name}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {busy ? "Opening…" : row.meta}
                        </span>
                      </Row>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** One listbox option. Not a button: the input owns the keyboard (combobox),
 *  so the row is a mouse target + an `aria-activedescendant` anchor. */
function Row({
  id,
  selected,
  disabled = false,
  onHover,
  onSelect,
  className,
  children,
}: {
  id: string;
  selected: boolean;
  disabled?: boolean;
  onHover: () => void;
  onSelect: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    // Optional call: jsdom (vitest) has no scrollIntoView.
    if (selected) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  return (
    <div
      ref={ref}
      id={id}
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      onMouseMove={onHover}
      onClick={() => {
        if (!disabled) onSelect();
      }}
      className={cn(
        "flex min-h-10 cursor-pointer items-center gap-2.5 px-3 py-1.5 text-sm pointer-coarse:min-h-11",
        selected ? "bg-accent text-foreground" : "text-muted-foreground",
        disabled && "cursor-default opacity-50",
        className,
      )}
    >
      {children}
    </div>
  );
}
