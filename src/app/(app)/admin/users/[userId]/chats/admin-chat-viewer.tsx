"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/ui/status-badge";
import type { ExportedChat } from "@/lib/chat/chat-export";
import type { ModelTimeline } from "@/lib/analytics/admin-analytics";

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
  messages: ExportedChat["messages"],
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
 * sites are guarded by construction: `chats` comes straight from the server
 * page, so `undefined` as a locale resolves to the CONTAINER on the server pass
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

function lastActivity(chat: ExportedChat): number {
  const last = chat.messages[chat.messages.length - 1];
  return last?.at ?? chat.createdAt;
}

function chatLabel(chat: ExportedChat): string {
  if (chat.title.trim()) return chat.title;
  const firstUser = chat.messages.find((m) => m.role === "user");
  if (firstUser) {
    const clean = firstUser.content.replace(/\s+/g, " ").trim();
    return clean.length > 50 ? clean.slice(0, 47) + "…" : clean || "Untitled chat";
  }
  return "Untitled chat";
}

function StateBadge({ chat }: { chat: ExportedChat }) {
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
 * Read-only two-pane reader for an admin to browse another user's chats. All
 * data is already loaded server-side (same path as export); this component only
 * navigates and renders — it has no mutation affordances by design.
 */
export function AdminChatViewer({
  chats,
  modelTimelines = {},
  openChatId,
}: {
  chats: ExportedChat[];
  /** The account's ADMIN-surface ref (§10 A2), for the links out. */
  userRef: string;
  modelTimelines?: ModelTimeline;
  /** The conversation the URL names (`/chats/<chatRef>`), read on the SERVER.
   *  It used to be a client-read `?chat=`; a param that selects a resource is
   *  identity, so it became a path segment (§11.1) and arrives as a prop. */
  openChatId?: string;
}) {
  const sorted = useMemo(
    () => [...chats].sort((a, b) => lastActivity(b) - lastActivity(a)),
    [chats]
  );
  // Deep-link: /chats/<chatRef> (e.g. from the per-user Activity "Models by chat
  // session" table) preselects that conversation; otherwise the most recent.
  const wantedChat = openChatId ?? null;
  const initialId =
    wantedChat && sorted.some((c) => c.id === wantedChat) ? wantedChat : sorted[0]?.id ?? "";
  const [selectedId, setSelectedId] = useState<string>(initialId);
  // Follow the deep-link if it changes after mount (client nav from the
  // Activity table). Adjusted during render — the prop→state alternative to a
  // sync effect — so there's no synchronous setState in an effect.
  const [prevWanted, setPrevWanted] = useState(wantedChat);
  if (prevWanted !== wantedChat) {
    setPrevWanted(wantedChat);
    if (wantedChat && sorted.some((c) => c.id === wantedChat)) setSelectedId(wantedChat);
  }
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(
      (c) =>
        chatLabel(c).toLowerCase().includes(q) ||
        (c.characterName ?? "").toLowerCase().includes(q) ||
        c.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  }, [sorted, query]);

  const selected = sorted.find((c) => c.id === selectedId) ?? null;

  // Admin-only model-switch markers: reconstruct which model was active per
  // message from the chat's inference timeline, and find the switch points.
  const timeline = useMemo(
    () => (selected ? modelTimelines[selected.id] ?? [] : []),
    [selected, modelTimelines]
  );
  const modelInfo = useMemo(
    () =>
      selected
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
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats…"
            className="w-full rounded-md border bg-background px-3 py-1.5 text-base sm:text-sm"
          />
        </div>
        <ul className="max-h-[70vh] divide-y overflow-y-auto">
          {filtered.map((chat) => {
            const active = chat.id === selectedId;
            return (
              <li key={chat.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(chat.id)}
                  className={cn(
                    "w-full px-3 py-2.5 text-left transition-colors hover:bg-muted/40",
                    active && "bg-muted/60"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{chatLabel(chat)}</span>
                    <StateBadge chat={chat} />
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="truncate">{chat.characterName ?? chat.characterId}</span>
                    <span className="shrink-0">{chat.messageCount} msg</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground/70">
                    {fmtDateTime(lastActivity(chat))}
                  </div>
                </button>
              </li>
            );
          })}
          {filtered.length === 0 && (
            <li className="px-3 py-6 text-center text-xs text-muted-foreground">No matches.</li>
          )}
        </ul>
      </aside>

      {/* Conversation */}
      <section className="rounded-xl border">
        {selected ? (
          <>
            <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-base font-semibold">{chatLabel(selected)}</h2>
                  <StateBadge chat={selected} />
                </div>
                <p className="text-xs text-muted-foreground">
                  {selected.characterName ?? selected.characterId} · created{" "}
                  {fmtDateTime(selected.createdAt)}
                </p>
              </div>
            </header>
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
        ) : (
          <p className="p-8 text-center text-sm text-muted-foreground">Select a chat to read it.</p>
        )}
      </section>
    </div>
  );
}
