"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TabCount, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ListPageHeader } from "@/components/list-page-header";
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
  arrangeChats,
  chatViewCounts,
  parseChatSort,
  parseChatView,
  type ChatSort,
  type ChatView,
} from "@/lib/chat/chat-list-arrange";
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
import { chatSessionApi } from "@/lib/api-urls";
import { ChatListRow, type ChatRow } from "./chat-list-row";

interface Props {
  rows: ChatRow[];
  /** The server's request time (epoch ms) — the clock the "Active" window is
   *  measured against, passed down so SSR and hydration filter identically
   *  (a client `Date.now()` here would drift at a window's edge). */
  now: number;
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
 * Archived, with counts), the shared search + sort + "Active" toolbar, and the
 * rows. Owns only state and arithmetic — the row is `ChatListRow`, the pure
 * ordering/filtering is `arrangeChats`.
 */
export function ChatsView({ rows, now }: Props) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);

  // View, sort and "Active" window live in the URL (`?view=`/`?sort=`/`?time=`,
  // defaults omitted) so a view survives a reload — the my-images convention:
  // the params SEED state and `replaceState` writes them, with no server
  // re-render for a list the browser already holds. The search text stays OUT
  // of the URL on purpose: it is the user's own content, and a private history
  // list is where it should not land in browser history.
  const params = useSearchParams();
  const [view, setView] = useState<ChatView>(() => parseChatView(params.get(CHAT_VIEW_PARAM)));
  const [sort, setSort] = useState<ChatSort>(() => parseChatSort(params.get(CHAT_SORT_PARAM)));
  const [time, setTime] = useState<Timeframe>(() => parseTimeframe(params.get(TIMEFRAME_PARAM)));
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

  // Derived during render — a view/search/sort/window is arithmetic over rows we
  // hold, so there is no state to keep in sync and no effect.
  const counts = useMemo(() => chatViewCounts(rows), [rows]);
  const filtered = useMemo(
    () => arrangeChats(rows, { q, sort, time, view }, now),
    [rows, q, sort, time, view, now],
  );
  // What the view alone holds — the denominator of "N of M" while a search or
  // window is narrowing it.
  const viewTotal = counts[view];
  const query = q.trim();
  const narrowedByTime = time !== DEFAULT_TIMEFRAME;
  const narrowed = query !== "" || narrowedByTime;
  const clearNarrowing = () => {
    setQ("");
    pickTime(DEFAULT_TIMEFRAME);
  };

  // Drafts the bulk action will really delete: the character's ACTIVE chat is
  // never touched, so it must not be in the count the confirm dialog promises.
  const clearableDrafts = useMemo(
    () => rows.filter((r) => r.isEmpty && !r.isActive && !r.archived),
    [rows],
  );
  const clearDrafts = async () => {
    setBusy(true);
    try {
      await Promise.all(
        clearableDrafts.map((r) => apiSend("DELETE", chatSessionApi(r.chatRef)).catch(() => {})),
      );
      router.refresh();
    } finally {
      setBusy(false);
      setConfirmingClear(false);
    }
  };

  const summary = narrowed ? (
    <>
      {filtered.length} of {viewTotal} {viewNoun(view, viewTotal)}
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
            placeholder="Search chats by character, title, or message…"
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
              {clearableDrafts.length === 0
                ? " Each one here is the chat its character opens to, so none can be cleared in bulk."
                : ""}
            </p>
            {clearableDrafts.length > 0 ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmingClear(true)}
                disabled={busy}
                data-attr="chats:clear-drafts"
              >
                Clear {clearableDrafts.length} {clearableDrafts.length === 1 ? "draft" : "drafts"}
              </Button>
            ) : null}
          </div>
        ) : null}

        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
            {emptyMessage(view, query, narrowedByTime)}
          </div>
        ) : (
          <ul className="ph-no-capture divide-y divide-border overflow-hidden rounded-xl border bg-card">
            {filtered.map((row) => (
              <ChatListRow key={row.chatRef} row={row} sort={sort} />
            ))}
          </ul>
        )}
      </TabsContent>

      <ConfirmDialog
        open={confirmingClear}
        title={`Delete ${clearableDrafts.length} empty ${clearableDrafts.length === 1 ? "draft" : "drafts"}?`}
        description="Real conversations are untouched."
        confirmLabel="Delete drafts"
        destructive
        busy={busy}
        onConfirm={clearDrafts}
        onCancel={() => setConfirmingClear(false)}
      />
    </Tabs>
  );
}
