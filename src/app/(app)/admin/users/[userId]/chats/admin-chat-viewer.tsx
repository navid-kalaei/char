"use client";

import { Fragment, useMemo, useState } from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ShowMore } from "@/components/show-more";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/ui/status-badge";
import { adminUserChatApi, adminUserChatsApi } from "@/lib/api-urls";
import {
  AdminChatListPageSchema,
  AdminChatTranscriptSchema,
  type AdminChatListPage,
  type AdminChatTranscript,
} from "@/lib/chat/admin-chat-wire";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { usePagedQuery } from "@/lib/hooks/use-paged-query";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { normalizeQuery, SEARCH_DEBOUNCE_MS } from "@/lib/search-terms";

type Messages = AdminChatTranscript["chat"]["messages"];

function fmtDur(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** The model active at a timestamp (last chat-inference at-or-before it). */
function modelAt(timeline: { model: string; atMs: number }[], ms: number): string | null {
  let m: string | null = timeline[0]?.model ?? null;
  for (const t of timeline) {
    if (t.atMs <= ms) m = t.model;
    else break;
  }
  return m;
}

interface Segment {
  beforeIndex: number; // separator renders before this message index
  from: string;
  to: string;
  durationMs: number; // time the previous model was in use
  messages: number; // messages during the previous model
}

/** Walk a chat's messages against its model timeline; find switch points. */
function computeSwitches(
  messages: Messages,
  timeline: { model: string; atMs: number }[]
): { startModel: string | null; switches: Segment[]; end: { model: string; durationMs: number; messages: number } | null } {
  if (timeline.length === 0) return { startModel: null, switches: [], end: null };
  const switches: Segment[] = [];
  let curModel: string | null = null;
  let segStart = 0;
  let segCount = 0;
  let startModel: string | null = null;
  messages.forEach((msg, i) => {
    const m = modelAt(timeline, msg.at);
    if (curModel === null) {
      curModel = m;
      startModel = m;
      segStart = msg.at;
      segCount = 1;
      return;
    }
    if (m && m !== curModel) {
      switches.push({ beforeIndex: i, from: curModel, to: m, durationMs: msg.at - segStart, messages: segCount });
      curModel = m;
      segStart = msg.at;
      segCount = 1;
    } else {
      segCount += 1;
    }
  });
  const last = messages[messages.length - 1];
  const end =
    curModel && last ? { model: curModel, durationMs: last.at - segStart, messages: segCount } : null;
  return { startModel, switches, end };
}

function SwitchSeparator({ from, to, durationMs, messages }: Omit<Segment, "beforeIndex">) {
  return (
    <div className="my-2 flex items-center gap-2" role="separator">
      <div className="h-px flex-1 bg-warning/30" />
      <span className="rounded-full border border-warning/30 bg-warning/10 px-2.5 py-0.5 text-[11px] font-medium text-warning">
        model: {from} → {to}
        <span className="font-normal text-warning/70">
          {" "}· {from} ran {fmtDur(durationMs)}, {messages} msg{messages === 1 ? "" : "s"}
        </span>
      </span>
      <div className="h-px flex-1 bg-warning/30" />
    </div>
  );
}

/**
 * Returns a `suppressHydrationWarning` span, not a string, so all three call
 * sites are guarded by construction: the first page and transcript come
 * straight from the server page, so `undefined` as a locale resolves to the CONTAINER on the server pass
 * and the BROWSER on hydration. Same call as `ago()` in
 * admin/billing/payment-rails.tsx.
 */
function fmtDateTime(ms: number) {
  return <span suppressHydrationWarning>{dateTimeText(ms)}</span>;
}

function dateTimeText(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(ms);
  }
}

/** The one statement an admin gets for a private chat — in the list row and in
 *  the pane, never a transcript (there is none to show). */
const PRIVATE_NOT_AVAILABLE = "Private — content not available";

function StateBadge({ chat }: { chat: { archived: boolean; deleted: boolean } }) {
  if (chat.deleted) {
    return (
      <StatusBadge variant="error" size="xs">
        deleted
      </StatusBadge>
    );
  }
  if (chat.archived) {
    return (
      <StatusBadge variant="warning" size="xs">
        archived
      </StatusBadge>
    );
  }
  return null;
}

/**
 * Read-only two-pane reader for an admin to browse another user's chats. The
 * list is paged and searched on the SERVER (`GET /api/admin/users/[id]/chats`
 * — titles, character names and every message body); a conversation's
 * messages load only when it is opened. It has no mutation affordances by
 * design.
 */
export function AdminChatViewer({
  userRef,
  first,
  initial,
}: {
  /** The account's ADMIN-surface ref (§10 A2), for the API reads. */
  userRef: string;
  /** Page 0 of the unsearched list, rendered by the server. */
  first: AdminChatListPage;
  /** The conversation the URL names (`/chats/<chatRef>`) — else the most
   *  recent — read on the SERVER so the open chat never costs a client fetch. */
  initial: AdminChatTranscript | null;
}) {
  const initialRef = initial?.chat.chatRef ?? null;
  const [selectedRef, setSelectedRef] = useState<string | null>(initialRef);
  // Follow the deep link if it changes after mount (client nav from the
  // Activity table). Adjusted during render — the prop→state alternative to a
  // sync effect.
  const [prevInitial, setPrevInitial] = useState(initialRef);
  if (prevInitial !== initialRef) {
    setPrevInitial(initialRef);
    if (initialRef) setSelectedRef(initialRef);
  }

  const [q, setQ] = useState("");
  const query = normalizeQuery(useDebouncedValue(q, SEARCH_DEBOUNCE_MS));
  // q is part of the KEY: a new search restarts at offset 0, and SWR keys by
  // URL, so a slow older response can never land over a newer one.
  const list = usePagedQuery(adminUserChatsApi(userRef, query), AdminChatListPageSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (row) => row.chatRef,
    // The server's page answers only the unsearched list.
    first: query === "" ? first : undefined,
  });
  // The current search's first page failed: nothing held answers it.
  const listFailed = !!list.error && (list.rows.length === 0 || list.stale);

  const transcript = useApiQuery(
    selectedRef ? adminUserChatApi(userRef, selectedRef) : null,
    AdminChatTranscriptSchema,
    {
      fallbackData: initial && initial.chat.chatRef === selectedRef ? initial : undefined,
      revalidateOnMount: !initial,
      revalidateOnFocus: false,
    },
  );
  const selected = transcript.data?.chat ?? null;
  const timeline = transcript.data?.timeline;

  // Admin-only model-switch markers: reconstruct which model was active per
  // message from the chat's inference timeline, and find the switch points.
  const modelInfo = useMemo(
    () =>
      selected && timeline
        ? computeSwitches(selected.messages, timeline)
        : { startModel: null as string | null, switches: [] as Segment[], end: null },
    [selected, timeline]
  );
  const sepByIndex = useMemo(() => {
    const m = new Map<number, Segment>();
    for (const s of modelInfo.switches) m.set(s.beforeIndex, s);
    return m;
  }, [modelInfo]);

  return (
    // Real tracks (S2): a bare `1fr` is `minmax(auto, 1fr)`, so a long chat
    // title's nowrap width set the column's minimum and pushed the page wide.
    <div className="grid grid-cols-1 gap-4 md:grid-cols-[300px_minmax(0,1fr)]">
      {/* Chat list */}
      <aside className="flex flex-col rounded-xl border">
        <div className="border-b p-2">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search titles, characters, messages…"
            aria-label="Search this user’s chats"
            className="w-full rounded-md border bg-background px-3 py-1.5 text-base sm:text-sm"
          />
        </div>
        <div className="ph-no-capture max-h-[70vh] overflow-y-auto">
          {listFailed ? (
            // A failed page is its own state (rule 13), never "No matches.".
            <div role="alert" className="flex flex-col items-center gap-2 px-3 py-6 text-center text-xs text-muted-foreground">
              <p>Couldn’t load the chats.</p>
              <Button type="button" variant="outline" size="sm" onClick={list.refresh}>
                Try again
              </Button>
            </div>
          ) : list.isLoading ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">Loading…</p>
          ) : list.rows.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">No matches.</p>
          ) : (
            <ul className="divide-y">
              {list.rows.map((chat) => {
                const active = chat.chatRef === selectedRef;
                return (
                  <li key={chat.chatRef}>
                    <button
                      type="button"
                      onClick={() => setSelectedRef(chat.chatRef)}
                      aria-current={active ? "true" : undefined}
                      className={cn(
                        "w-full px-3 py-2.5 text-left transition-colors hover:bg-muted/40",
                        active && "bg-muted/60"
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                          {chat.private ? (
                            <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                          ) : null}
                          <span className="truncate">{chat.title}</span>
                        </span>
                        <StateBadge chat={chat} />
                      </div>
                      {chat.private ? (
                        <p className="text-xs text-muted-foreground">{PRIVATE_NOT_AVAILABLE}</p>
                      ) : null}
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="truncate">{chat.characterName ?? chat.characterId}</span>
                        <span className="shrink-0">{chat.messageCount} msg</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground/70">
                        <span className="shrink-0">{fmtDateTime(chat.lastActivityAt)}</span>
                        {chat.modelSummary.length > 0 && (
                          <span className="truncate">{chat.modelSummary.join(" → ")}</span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {listFailed ? null : (
            <div className="px-3 pb-4">
              <ShowMore
                shown={list.rows.length}
                total={list.total}
                onMore={list.more}
                loading={list.loadingMore}
                failed={!!list.error}
              />
            </div>
          )}
        </div>
      </aside>

      {/* Conversation */}
      <section className="ph-no-capture rounded-xl border">
        {transcript.error ? (
          // Inline, with the retry — a failed read must not look like "No messages".
          <div role="alert" className="flex flex-col items-center gap-3 p-8 text-center text-sm text-muted-foreground">
            <p>Couldn’t load this chat.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void transcript.mutate()}>
              Try again
            </Button>
          </div>
        ) : selected ? (
          <>
            <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  {selected.private ? (
                    <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  ) : null}
                  <h2 className="truncate text-base font-semibold">{selected.title}</h2>
                  <StateBadge chat={selected} />
                </div>
                <p className="text-xs text-muted-foreground">
                  {selected.characterName ?? selected.characterId} · created{" "}
                  {fmtDateTime(selected.createdAt)}
                </p>
              </div>
            </header>
            {selected.private ? (
              <p
                data-testid="admin-private-chat"
                className="p-8 text-center text-sm text-muted-foreground"
              >
                {PRIVATE_NOT_AVAILABLE}
              </p>
            ) : (
              <>
            {selected.summary.trim() && (
              <div className="border-b bg-muted/20 px-4 py-3">
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Summary
                </p>
                <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                  {selected.summary}
                </p>
              </div>
            )}
            <div className="max-h-[70vh] space-y-3 overflow-y-auto p-4">
              {modelInfo.startModel && (
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />
                  <span>▸ started on model: {modelInfo.startModel}</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              {selected.messages.length === 0 ? (
                <p className="text-center text-sm text-muted-foreground">No messages.</p>
              ) : (
                selected.messages.map((m, i) => (
                  <Fragment key={i}>
                    {(() => {
                      const sep = sepByIndex.get(i);
                      return sep ? <SwitchSeparator {...sep} /> : null;
                    })()}
                    <div
                      className={cn(
                        "flex flex-col",
                        m.role === "user" ? "items-end" : "items-start"
                      )}
                    >
                      <div
                        className={cn(
                          "max-w-[85%] rounded-2xl px-4 py-2 text-sm",
                          m.role === "user"
                            ? "bg-primary/10 text-foreground"
                            : "bg-muted text-foreground",
                          m.hidden && "opacity-50"
                        )}
                      >
                        <div className="mb-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                          <span>{m.role === "user" ? "User" : "Character"}</span>
                          <span>·</span>
                          <span>{fmtDateTime(m.at)}</span>
                          {m.hidden && <span className="italic">· hidden from prompt</span>}
                          {m.swipes && m.swipes.length > 1 && (
                            <span>· {m.swipes.length} swipes</span>
                          )}
                        </div>
                        <div className="whitespace-pre-wrap wrap-break-word">{m.content}</div>
                      </div>
                    </div>
                  </Fragment>
                ))
              )}
              {modelInfo.end && modelInfo.switches.length > 0 && (
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />
                  <span>
                    ▸ {modelInfo.end.model} ran {fmtDur(modelInfo.end.durationMs)},{" "}
                    {modelInfo.end.messages} msg{modelInfo.end.messages === 1 ? "" : "s"}
                  </span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
            </div>
              </>
            )}
          </>
        ) : transcript.isLoading ? (
          <p className="p-8 text-center text-sm text-muted-foreground">Loading…</p>
        ) : (
          <p className="p-8 text-center text-sm text-muted-foreground">Select a chat to read it.</p>
        )}
      </section>
    </div>
  );
}
