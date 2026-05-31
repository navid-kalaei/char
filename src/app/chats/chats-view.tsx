"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface ChatRow {
  chatId: string;
  characterId: string;
  characterName: string;
  characterAvatar: string;
  title: string;
  preview: string;
  messageCount: number;
  updatedAt: number;
  activityAt: number;
  isActive: boolean;
  isEmpty: boolean;
}

interface Props {
  rows: ChatRow[];
}

export function ChatsView({ rows }: Props) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows
      .filter((r) => (showEmpty ? true : !r.isEmpty))
      .filter((r) => {
        if (!needle) return true;
        return (
          r.characterName.toLowerCase().includes(needle) ||
          r.title.toLowerCase().includes(needle) ||
          r.preview.toLowerCase().includes(needle)
        );
      });
  }, [rows, q, showEmpty]);

  const emptyCount = rows.filter((r) => r.isEmpty).length;

  async function remove(chatId: string) {
    if (!confirm("Delete this chat?")) return;
    setBusy(chatId);
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "DELETE",
      });
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search chats by character, title, or message…"
          className="flex-1 min-w-[220px]"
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
                      .filter((r) => r.isEmpty && !r.isActive)
                      .map((r) =>
                        fetch(
                          `/api/chat-sessions/${encodeURIComponent(r.chatId)}`,
                          { method: "DELETE" }
                        )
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
            <li key={row.chatId} className="group relative">
              <Link
                href={`/chat/${encodeURIComponent(row.characterId)}/${encodeURIComponent(row.chatId)}`}
                className="flex items-start gap-4 px-4 py-3 transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
                      {formatTime(row.activityAt)}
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
                      <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-300">
                        active
                      </span>
                    ) : null}
                    {row.isEmpty ? (
                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                        empty
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
                    {row.preview || "No messages yet."}
                  </p>
                </div>
              </Link>
              <div className="absolute right-3 top-1/2 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-100">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void remove(row.chatId);
                  }}
                  disabled={busy === row.chatId}
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  {busy === row.chatId ? "…" : "Delete"}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function formatTime(ts: number): string {
  const diff = Date.now() - ts;
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  const date = new Date(ts);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
