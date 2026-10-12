"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TabCount, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ListPageHeader } from "@/components/list-page-header";
import { ShowMore } from "@/components/show-more";
import {
  SearchClearIcon,
  SearchField,
  ToolbarRow,
  ToolbarSelect,
  searchClearClass,
} from "@/components/list-toolbar";
import {
  CHAT_SORTS,
  CHAT_SORT_LABELS,
  CHAT_SORT_PARAM,
  CHAT_VIEWS,
  CHAT_VIEW_LABELS,
  CHAT_VIEW_PARAM,
  DEFAULT_CHAT_SORT,
  DEFAULT_CHAT_VIEW,
  parseChatSort,
  parseChatView,
  type ChatSort,
  type ChatView,
} from "@/lib/chat/chat-list-arrange";
import { ChatListPageSchema, type ChatListPage } from "@/lib/chat/chat-list-row";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { usePagedQuery } from "@/lib/hooks/use-paged-query";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { normalizeQuery } from "@/lib/search-terms";
import {
  DEFAULT_TIMEFRAME,
  TIMEFRAMES,
  TIMEFRAME_LABELS,
  TIMEFRAME_PARAM,
  parseTimeframe,
  type Timeframe,
} from "@/lib/timeframe";
import { withParam } from "@/lib/url-params";
import { assertNever } from "@/lib/utils";
import { CHATS_API, CHAT_DRAFTS_API } from "@/lib/api-urls";
import { ChatListRow } from "./chat-list-row";

/** Typing settles for this long before the list asks the server. */
const SEARCH_DEBOUNCE_MS = 300;

interface Props {
  /** Page 0 of `initial`, rendered by the server — so it costs no client fetch. */
  first: ChatListPage;
  initial: { view: ChatView; sort: ChatSort; time: Timeframe };
  /** Changes on every server render, so a refresh after a delete starts the
   *  list clean instead of keeping a row that is gone. */
  stamp: number;
}

/** "3 conversations" / "1 draft" / "2 archived chats" — one place for the nouns. */
function viewNoun(view: ChatView, n: number): string {
  switch (view) {
    case "conversations":
      return n === 1 ? "conversation" : "conversations";
    case "drafts":
      return n === 1 ? "draft" : "drafts";
    case "archived":
      return n === 1 ? "archived chat" : "archived chats";
    default:
      return assertNever(view);
  }
}

/** What an EMPTY list says, by view — never the same sentence for "you have
 *  none" and "your search found none". */
function emptyMessage(view: ChatView, q: string, narrowedByTime: boolean): string {
  if (q) return `No chats match “${q}”${narrowedByTime ? " in that time range" : ""}.`;
  if (narrowedByTime) return "No chats were active in that time range.";
  switch (view) {
    case "conversations":
      return "No conversations yet — pick a character and say hello.";
    case "drafts":
      return "No unused drafts.";
    case "archived":
      return "Nothing archived.";
    default:
      return assertNever(view);
  }
}

/**
 * The chat-history list: a header, the state TABS (Conversations / Drafts /
 * Archived, with counts), the shared search + sort + "Active" toolbar, the
 * rows and "Show more". Owns only state — the view, window, search and sort
 * are evaluated over the WHOLE history in SQL (`loadChatListPage`), one page
 * at a time; any change restarts at page 0. The row is `ChatListRow`.
 */
export function ChatsView({ first, initial, stamp }: Props) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);

  // View, sort and "Active" window live in the URL (`?view=`/`?sort=`/`?time=`,
  // defaults omitted) so a view survives a reload — the my-images convention:
  // the params SEED state and `replaceState` writes them, with no server
  // re-render. The search text stays OUT of the URL on purpose: it is the
  // user's own content, and a private history list is where it should not
  // land in browser history.
  const [view, setView] = useState<ChatView>(initial.view);
  const [sort, setSort] = useState<ChatSort>(initial.sort);
  const [time, setTime] = useState<Timeframe>(initial.time);
  const writeParam = (key: string, value: string | null) => {
    const here = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, "", withParam(here, key, value));
  };
  const pickView = (next: ChatView) => {
    setView(next);
    writeParam(CHAT_VIEW_PARAM, next === DEFAULT_CHAT_VIEW ? null : next);
  };
  const pickSort = (next: ChatSort) => {
    setSort(next);
    writeParam(CHAT_SORT_PARAM, next === DEFAULT_CHAT_SORT ? null : next);
  };
  const pickTime = (next: Timeframe) => {
    setTime(next);
    writeParam(TIMEFRAME_PARAM, next === DEFAULT_TIMEFRAME ? null : next);
  };

  const query = normalizeQuery(useDebouncedValue(q, SEARCH_DEBOUNCE_MS));
  let url = withParam(CHATS_API, CHAT_VIEW_PARAM, view === DEFAULT_CHAT_VIEW ? null : view);
  url = withParam(url, CHAT_SORT_PARAM, sort === DEFAULT_CHAT_SORT ? null : sort);
  url = withParam(url, TIMEFRAME_PARAM, time === DEFAULT_TIMEFRAME ? null : time);
  url = withParam(url, "q", query || null);
  url = withParam(url, "v", String(stamp));
  const list = usePagedQuery(url, ChatListPageSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (row) => row.chatRef,
    // The server's page answers only the view it rendered.
    first:
      view === initial.view && sort === initial.sort && time === initial.time && query === ""
        ? first
        : undefined,
  });
  // The tab counts and the clearable-draft count ride page 0; until a new
  // filter's first page lands, the previous page's (identical: both are
  // unfiltered) stay up.
  const head = list.head ?? first;
  const counts = head.counts;
  // What the view alone holds — the denominator of "N of M" while a search or
  // window is narrowing it.
  const viewTotal = counts[view];
  const narrowedByTime = time !== DEFAULT_TIMEFRAME;
  const narrowed = query !== "" || narrowedByTime;
  const clearNarrowing = () => {
    setQ("");
    pickTime(DEFAULT_TIMEFRAME);
  };

  // Drafts the bulk action will really delete, counted by the SERVER over the
  // whole history: the character's ACTIVE chat is never touched, so it must
  // not be in the count the confirm dialog promises.
  const clearableDrafts = head.clearableDrafts;
  const clearDrafts = async () => {
    setBusy(true);
    setClearError(null);
    try {
      await apiSend("DELETE", CHAT_DRAFTS_API);
      setConfirmingClear(false);
      router.refresh();
    } catch {
      // The confirm stays open with the reason — it is the retry (rule 13).
      setClearError("Couldn’t delete the drafts. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  // The current filter's first page failed: nothing held answers it.
  const failed = !!list.error && (list.rows.length === 0 || list.stale);

  const summary = narrowed ? (
    <>
      {list.total} of {viewTotal} {viewNoun(view, viewTotal)}
      {" · "}
      <button
        type="button"
        onClick={clearNarrowing}
        data-attr="chats:clear-filters"
        className="text-foreground/80 underline-offset-4 hover:underline"
      >
        Clear filters
      </button>
    </>
  ) : view === "conversations" && viewTotal === 0 ? (
    "You haven't started a real conversation yet. Pick a character and say hello."
  ) : (
    `${viewTotal} ${viewNoun(view, viewTotal)}`
  );

  return (
    <Tabs value={view} onValueChange={(v: unknown) => pickView(parseChatView(typeof v === "string" ? v : null))}>
      <ListPageHeader
        title="Chat history"
        summary={summary}
        tabs={
          <TabsList aria-label="Chat history view">
            {CHAT_VIEWS.map((v) => (
              <TabsTrigger key={v} value={v} data-attr={`chats:view:${v}`}>
                {CHAT_VIEW_LABELS[v]}
                {counts[v] > 0 ? <TabCount>{counts[v]}</TabCount> : null}
              </TabsTrigger>
            ))}
          </TabsList>
        }
      />

      <TabsContent value={view} className="space-y-4">
        <ToolbarRow>
          <SearchField
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Character, title, or latest message…"
            aria-label="Search chats"
            data-attr="chats:search"
            clear={
              q ? (
                <button
                  type="button"
                  onClick={() => setQ("")}
                  aria-label="Clear search"
                  data-attr="chats:clear-search"
                  className={searchClearClass}
                >
                  <SearchClearIcon />
                </button>
              ) : null
            }
          />
          <ToolbarSelect
            label="Sort"
            values={CHAT_SORTS}
            labels={CHAT_SORT_LABELS}
            value={sort}
            onChange={(e) => pickSort(parseChatSort(e.target.value))}
            data-attr="chats:sort"
          />
          <ToolbarSelect
            label="Active"
            values={TIMEFRAMES}
            labels={TIMEFRAME_LABELS}
            value={time}
            onChange={(e) => pickTime(parseTimeframe(e.target.value))}
            data-attr="chats:timeframe"
          />
        </ToolbarRow>

        {/* The bulk delete lives WITH the list it deletes — a destructive action
            belongs next to what it destroys, not beside the search box. The
            explanation stays whenever there are drafts (the old checkbox never
            said what a draft IS); only the button needs something deletable —
            a character's ACTIVE chat is never bulk-deleted. */}
        {view === "drafts" && viewTotal > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card/40 px-4 py-3">
            <p className="text-sm text-muted-foreground">
              Drafts are chats you opened but never wrote in.
              {clearableDrafts === 0
                ? " Each one here is the chat its character opens to, so none can be cleared in bulk."
                : ""}
            </p>
            {clearableDrafts > 0 ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmingClear(true)}
                disabled={busy}
                data-attr="chats:clear-drafts"
              >
                Clear {clearableDrafts} {clearableDrafts === 1 ? "draft" : "drafts"}
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* A failed page is its own state (rule 13): "couldn't load" must never
            read as "no conversations yet", and the control stays the retry. */}
        {failed ? (
          <div
            role="alert"
            className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground"
          >
            <p>Couldn’t load your chats. Check your connection and try again.</p>
            <Button type="button" variant="outline" size="sm" onClick={list.refresh} data-attr="chats:retry">
              Try again
            </Button>
          </div>
        ) : list.isLoading ? (
          <p className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
            Loading…
          </p>
        ) : list.rows.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
            {emptyMessage(view, query, narrowedByTime)}
          </div>
        ) : (
          <ul className="ph-no-capture divide-y divide-border overflow-hidden rounded-xl border bg-card">
            {list.rows.map((row) => (
              <ChatListRow key={row.chatRef} row={row} sort={sort} />
            ))}
          </ul>
        )}
        {/* Under a failed first page the retry above is the ONE control; the
            foot would otherwise count rows that are not shown. */}
        {failed ? null : (
          <ShowMore
            shown={list.rows.length}
            total={list.total}
            onMore={list.more}
            loading={list.loadingMore}
            failed={!!list.error}
          />
        )}
      </TabsContent>

      <ConfirmDialog
        open={confirmingClear}
        title={`Delete ${clearableDrafts} empty ${clearableDrafts === 1 ? "draft" : "drafts"}?`}
        description="Real conversations are untouched."
        confirmLabel="Delete drafts"
        destructive
        busy={busy}
        onConfirm={clearDrafts}
        onCancel={() => {
          setConfirmingClear(false);
          setClearError(null);
        }}
      >
        {clearError ? (
          <p role="alert" className="text-sm text-destructive">
            {clearError}
          </p>
        ) : null}
      </ConfirmDialog>
    </Tabs>
  );
}
