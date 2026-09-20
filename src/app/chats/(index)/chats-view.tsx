"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { apiSend } from "@/lib/api-client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ChatActions } from "@/components/chat-actions";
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
  DEFAULT_CHAT_SORT,
  arrangeChats,
  parseChatSort,
  type ChatSort,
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
import { cn } from "@/lib/utils";
import { chatUrl } from "@/lib/app-urls";
import { chatSessionApi } from "@/lib/api-urls";

/**
 * One row of the chats list. Owned here (the renderer) and imported by
 * chats/page.tsx, which builds the array — one declaration for the pair.
 */
export interface ChatRow {
  /** The humane short refs (§10 A2) — the ONE id currency that reaches a
   *  client. They address the API as well as `chatUrl()`, and `chatRef` is
   *  unique, so it doubles as the React key: no uuid crosses the wire. */
  characterRef: string;
  chatRef: string;
  characterName: string;
  characterAvatar: string;
  title: string;
  preview: string;
  messageCount: number;
  updatedAt: number;
  /** Real activity time — last message timestamp, falls back to updatedAt. */
  activityAt: number;
  /**
   * Relative-time label ("5m ago") preformatted on the server. The list lives in
   * a client component, so computing this in render there would call Date.now()
   * during hydration and drift from the SSR'd HTML — a hydration mismatch. Freeze
   * it server-side instead; it's a timestamp, staleness until refresh is fine.
   */
  activityLabel: string;
  isActive: boolean;
  isEmpty: boolean;
  archived: boolean;
  /** Live publication of this chat (slice 4a) — drives the Published badge +
   *  the public link. `anonymous` is owner-only information (§04), and the
   *  frozen stats ride along on the same row. */
  published: { url: string; anonymous: boolean; viewCount: number; forkCount: number } | null;
}

interface Props {
  rows: ChatRow[];
  /** The server's request time (epoch ms) — the clock the "Active" window is
   *  measured against, passed down so SSR and hydration filter identically
   *  (a client `Date.now()` here would drift at a window's edge). */
  now: number;
}

export function ChatsView({ rows, now }: Props) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  // Sort + "Active" window live in the URL (`?sort=`/`?time=`, defaults
  // omitted) so a view survives a reload — the my-images convention: the params
  // SEED state and `replaceState` writes them, with no server re-render for a
  // list the browser already holds. The search text stays OUT of the URL on
  // purpose: it is the user's own content, and a private history list is where
  // it should not land in browser history.
  const params = useSearchParams();
  const [sort, setSort] = useState<ChatSort>(() => parseChatSort(params.get(CHAT_SORT_PARAM)));
  const [time, setTime] = useState<Timeframe>(() => parseTimeframe(params.get(TIMEFRAME_PARAM)));
  const writeParam = (key: string, value: string | null) => {
    const here = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, "", withParam(here, key, value));
  };
  const pickSort = (next: ChatSort) => {
    setSort(next);
    writeParam(CHAT_SORT_PARAM, next === DEFAULT_CHAT_SORT ? null : next);
  };
  const pickTime = (next: Timeframe) => {
    setTime(next);
    writeParam(TIMEFRAME_PARAM, next === DEFAULT_TIMEFRAME ? null : next);
  };

  // Derived during render — a search/sort/window is arithmetic over rows we
  // hold, so there is no state to keep in sync and no effect.
  const filtered = useMemo(
    () => arrangeChats(rows, { q, sort, time, showEmpty, showArchived }, now),
    [rows, q, sort, time, showEmpty, showArchived, now],
  );
  // What the toggles alone leave — the denominator of "N of M" when a search or
  // window is narrowing it.
  const visibleTotal = useMemo(
    () => arrangeChats(rows, { q: "", sort, time: DEFAULT_TIMEFRAME, showEmpty, showArchived }, now).length,
    [rows, sort, showEmpty, showArchived, now],
  );
  const narrowed = q.trim() !== "" || time !== DEFAULT_TIMEFRAME;
  const clearNarrowing = () => {
    setQ("");
    pickTime(DEFAULT_TIMEFRAME);
  };

  const emptyCount = rows.filter((r) => r.isEmpty && !r.archived).length;
  const archivedCount = rows.filter((r) => r.archived).length;

  return (
    <div className="space-y-4">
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

      {emptyCount > 0 || archivedCount > 0 || narrowed ? (
      <ToolbarRow className="gap-x-5 gap-y-2">
        {emptyCount > 0 ? (
          <>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={showEmpty}
                onChange={(e) => setShowEmpty(e.target.checked)}
                className="h-4 w-4 rounded border-input bg-background accent-primary"
              />
              <span>
                Show {emptyCount} empty draft{emptyCount === 1 ? "" : "s"}
              </span>
            </label>
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                if (
                  !confirm(
                    `Delete ${emptyCount} empty draft${emptyCount === 1 ? "" : "s"}? Real chats are untouched.`
                  )
                )
                  return;
                setBusy("__bulk__");
                try {
                  await Promise.all(
                    rows
                      .filter((r) => r.isEmpty && !r.isActive && !r.archived)
                      .map((r) =>
                        apiSend(
                          "DELETE",
                          chatSessionApi(r.chatRef)
                        ).catch(() => {})
                      )
                  );
                  router.refresh();
                } finally {
                  setBusy(null);
                }
              }}
              disabled={busy !== null}
              className="text-muted-foreground hover:text-foreground"
            >
              {busy === "__bulk__" ? "…" : "Clear empty drafts"}
            </Button>
          </>
        ) : null}
        {archivedCount > 0 ? (
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="h-4 w-4 rounded border-input bg-background accent-primary"
            />
            <span>
              Show {archivedCount} archived
            </span>
          </label>
        ) : null}
        {narrowed ? (
          <p className="ml-auto flex items-center gap-3 text-sm text-muted-foreground" aria-live="polite">
            <span>
              {filtered.length} of {visibleTotal} chat{visibleTotal === 1 ? "" : "s"}
            </span>
            <button
              type="button"
              onClick={clearNarrowing}
              data-attr="chats:clear-filters"
              className="text-foreground/80 underline-offset-4 hover:underline"
            >
              Clear filters
            </button>
          </p>
        ) : null}
      </ToolbarRow>
      ) : null}

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
          {q.trim()
            ? `No chats match “${q.trim()}”${time !== DEFAULT_TIMEFRAME ? " in that time range" : ""}.`
            : time !== DEFAULT_TIMEFRAME
              ? "No chats were active in that time range."
              : "Nothing here — try checking the empty drafts toggle above."}
        </div>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
          {filtered.map((row) => (
            <li
              key={row.chatRef}
              className="group relative flex items-stretch transition-colors hover:bg-accent/40 focus-within:bg-accent/40"
            >
              <Link
                href={chatUrl(row.characterRef, row.chatRef)}
                className="flex min-w-0 flex-1 items-start gap-4 py-3 pl-4 pr-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Avatar className="h-12 w-12 shrink-0">
                  {row.characterAvatar ? (
                    <AvatarImage src={row.characterAvatar} alt={row.characterName} />
                  ) : null}
                  <AvatarFallback>
                    {row.characterName.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-semibold">
                      {row.characterName}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {row.activityLabel}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2">
                    <span
                      className={cn(
                        "truncate text-xs",
                        row.isActive
                          ? "text-foreground/80"
                          : "text-muted-foreground"
                      )}
                    >
                      {row.title}
                    </span>
                    {row.isActive ? (
                      <span className="rounded-full bg-success/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-success">
                        active
                      </span>
                    ) : null}
                    {row.isEmpty ? (
                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                        empty
                      </span>
                    ) : null}
                    {row.archived ? (
                      <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-warning">
                        archived
                      </span>
                    ) : null}
                    {row.published ? (
                      <>
                        {/* §04: primary-tinted "Published" — blue is the token
                            for a published badge, and it is the only chip on
                            this row anyone but you can see the effect of. */}
                        <span className="rounded border border-primary/35 bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-primary">
                          published
                        </span>
                        {row.published.anonymous ? (
                          <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                            anon
                          </span>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                  {/* Frozen stats ride along (§04) — zero-dropped, as everywhere. */}
                  {row.published && (row.published.viewCount > 0 || row.published.forkCount > 0) ? (
                    <p className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
                      {[
                        row.published.viewCount > 0
                          ? `${row.published.viewCount} ${row.published.viewCount === 1 ? "view" : "views"}`
                          : null,
                        row.published.forkCount > 0
                          ? `${row.published.forkCount} ${row.published.forkCount === 1 ? "fork" : "forks"}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  ) : null}
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
                    {row.preview || "No messages yet."}
                  </p>
                </div>
              </Link>
              {/* Actions live in their own column so they never cover the
                  preview, and the ⋯ trigger is always present (tappable on
                  touch, where there is no hover). */}
              <div className="flex shrink-0 items-center pr-2 pl-1">
                {row.published ? (
                  <Link
                    href={row.published.url}
                    className="mr-1 hidden rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:block"
                  >
                    View public ↗
                  </Link>
                ) : null}
                <ChatActions
                  chatRef={row.chatRef}
                  title={row.title}
                  archived={row.archived}
                  layout="icons"
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
