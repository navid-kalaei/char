"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { apiSend } from "@/lib/api-client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChatActions } from "@/components/chat-actions";
import { cn } from "@/lib/utils";
import { chatUrl } from "@/lib/app-urls";
import { chatSessionApi } from "@/lib/api-urls";

/**
 * One row of the chats list. Owned here (the renderer) and imported by
 * chats/page.tsx, which builds the array — one declaration for the pair.
 */
export interface ChatRow {
  chatId: string;
  characterId: string;
  /** URL refs (humane short ids). Since §10 A2 these address the API too, not
   *  just `chatUrl()` — `chatId`/`characterId` stay for React keys and the
   *  published-state joins. */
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
}

export function ChatsView({ rows }: Props) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows
      // Archived chats are hidden behind their own toggle so the list reads as
      // your live history; flip it on to restore or permanently delete them.
      .filter((r) => (showArchived ? true : !r.archived))
      .filter((r) => (showEmpty ? true : !r.isEmpty))
      .filter((r) => {
        if (!needle) return true;
        return (
          r.characterName.toLowerCase().includes(needle) ||
          r.title.toLowerCase().includes(needle) ||
          r.preview.toLowerCase().includes(needle)
        );
      });
  }, [rows, q, showEmpty, showArchived]);

  const emptyCount = rows.filter((r) => r.isEmpty && !r.archived).length;
  const archivedCount = rows.filter((r) => r.archived).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search chats by character, title, or message…"
          className="min-w-0 flex-1 sm:min-w-[220px]"
        />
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
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
          {q.trim()
            ? "No chats match that search."
            : "Nothing here — try checking the empty drafts toggle above."}
        </div>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
          {filtered.map((row) => (
            <li
              key={row.chatId}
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
