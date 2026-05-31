"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ZoomableAvatar } from "@/components/ui/zoomable-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MessageContent } from "@/components/message-content";
import { applyTemplating } from "@/lib/templating";
import { cn } from "@/lib/utils";

export interface SiblingChatRef {
  id: string;
  title: string;
  messageCount: number;
  updatedAt: number;
  isActive: boolean;
}

interface Message {
  role: "user" | "character";
  content: string;
}

interface ChatPanelProps {
  characterId: string;
  chatId: string;
  characterName: string;
  avatarPath: string;
  firstMessage: string | null;
  personaName: string | null;
  personaAvatarPath: string | null;
  initialMessages: Message[];
  summary: string;
  siblingChats: SiblingChatRef[];
}

export function ChatPanel({
  characterId,
  chatId,
  characterName,
  avatarPath,
  firstMessage,
  personaName,
  personaAvatarPath,
  initialMessages,
  summary,
  siblingChats,
}: ChatPanelProps) {
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>(() =>
    initialMessages.length > 0
      ? initialMessages
      : firstMessage
        ? [{ role: "character", content: firstMessage }]
        : []
  );
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const hasScrolledOnce = useRef(false);

  // When the parent re-renders with a different chat session — e.g. after the
  // user picks "+ New chat" or switches sibling chats — replace local message
  // state with the freshly hydrated history instead of stranding the old turns.
  useEffect(() => {
    setMessages(
      initialMessages.length > 0
        ? initialMessages
        : firstMessage
          ? [{ role: "character", content: firstMessage }]
          : []
    );
    setDraft("");
    setError(null);
    setPending(false);
    hasScrolledOnce.current = false;
    inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: hasScrolledOnce.current ? "smooth" : "auto",
    });
    hasScrolledOnce.current = true;
  }, [messages, pending]);

  async function send() {
    const text = draft.trim();
    if (!text || pending) return;
    setError(null);
    const userMsg: Message = { role: "user", content: text };
    const nextHistory = [...messages, userMsg];
    setMessages([...nextHistory, { role: "character", content: "" }]);
    setDraft("");
    // Keep the composer focused so the user can fire off the next message
    // without reaching for the mouse. The textarea stays enabled while the
    // reply streams, so focus is never torn away by a disabled state.
    inputRef.current?.focus();
    setPending(true);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          characterId,
          chatId,
          message: text,
        }),
      });
      if (!res.ok) {
        const errBody = await res
          .json()
          .catch(() => ({}) as { error?: string });
        setError(errBody.error ?? `Request failed (${res.status})`);
        // Drop the empty placeholder reply.
        setMessages((m) => m.slice(0, -1));
        return;
      }
      if (!res.body) {
        setError("Empty response stream");
        setMessages((m) => m.slice(0, -1));
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      let gotChunk = false;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (!chunk) continue;
        gotChunk = true;
        acc += chunk;
        const next = acc;
        setMessages((m) => {
          const copy = [...m];
          copy[copy.length - 1] = { role: "character", content: next };
          return copy;
        });
      }
      if (!gotChunk) {
        setError("No response from model");
        setMessages((m) => m.slice(0, -1));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
      setMessages((m) =>
        m.length && m[m.length - 1].content === "" ? m.slice(0, -1) : m
      );
    } finally {
      setPending(false);
      // Re-fetch the server components (history rail, sibling list) so the
      // chat's new activity bumps it to the top in the correct order. The
      // message view keeps its optimistic state (the effect is keyed on
      // chatId, which hasn't changed), so this doesn't disturb the thread.
      router.refresh();
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  return (
    <section className="flex min-h-[60vh] flex-col rounded-xl border bg-card">
      <header className="flex items-center gap-3 border-b px-4 py-3">
        <ZoomableAvatar
          src={avatarPath}
          name={characterName}
          fallback={characterName.slice(0, 2).toUpperCase()}
          className="h-9 w-9"
        />
        <div className="flex flex-col">
          <span className="text-sm font-semibold leading-none">
            {characterName}
          </span>
          <span className="text-xs text-muted-foreground">
            chat auto-saves · {messages.length} message{messages.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <ChatMenu
            characterId={characterId}
            chatId={chatId}
            siblings={siblingChats}
            onChanged={() => router.refresh()}
          />
        </div>
      </header>
      {summary ? (
        <details className="border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer font-medium">
            Story so far (auto-summary)
          </summary>
          <p className="mt-2 whitespace-pre-wrap leading-relaxed">{summary}</p>
        </details>
      ) : null}

      <div
        ref={scrollRef}
        className="flex-1 space-y-4 overflow-y-auto px-4 py-6"
      >
        {messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Say hi to {characterName} to start the conversation.
          </p>
        ) : (
          messages.map((m, i) => {
            const isStreamingPlaceholder =
              pending && i === messages.length - 1 && m.role === "character" && m.content === "";
            if (isStreamingPlaceholder) {
              return (
                <div key={i} className="flex items-center gap-3">
                  <Avatar className="h-8 w-8">
                    <AvatarImage src={avatarPath} alt={characterName} />
                    <AvatarFallback>
                      {characterName.slice(0, 2).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex items-center gap-1 rounded-2xl border border-border/60 bg-chat-char-bg px-4 py-2.5 text-sm text-muted-foreground shadow-sm">
                    <span className="sr-only">{characterName} is typing</span>
                    <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em [animation-delay:-200ms]" />
                    <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em [animation-delay:-100ms]" />
                    <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em" />
                  </div>
                </div>
              );
            }
            return (
              <MessageRow
                key={i}
                message={{
                  ...m,
                  content: applyTemplating(
                    m.content,
                    characterName,
                    personaName ?? "You"
                  ),
                }}
                avatarPath={avatarPath}
                characterName={characterName}
                personaName={personaName}
                personaAvatarPath={personaAvatarPath}
              />
            );
          })
        )}
      </div>

      {error ? (
        <div className="border-t border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      <div className="border-t p-3">
        <div className="flex items-end gap-2">
          <Textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={`Message ${characterName}…`}
            rows={2}
            className="resize-none"
            autoFocus
          />
          <Button onClick={send} disabled={!draft.trim() || pending}>
            {pending ? "…" : "Send"}
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Enter to send, Shift+Enter for newline.
          {personaName ? (
            <>
              {" · "}Speaking as <span className="font-medium">{personaName}</span>
            </>
          ) : null}
        </p>
      </div>
    </section>
  );
}

function ChatMenu({
  characterId,
  chatId,
  siblings,
  onChanged,
}: {
  characterId: string;
  chatId: string;
  siblings: SiblingChatRef[];
  onChanged: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const currentTitle = siblings.find((s) => s.id === chatId)?.title ?? "";
  const [titleDraft, setTitleDraft] = useState(currentTitle);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  function startRename() {
    setTitleDraft(currentTitle);
    setRenaming(true);
    // Focus + select on the next tick, once the input is mounted, so the
    // user can immediately overwrite or edit the existing title.
    requestAnimationFrame(() => renameInputRef.current?.select());
  }

  async function commitRename() {
    const title = titleDraft.trim();
    if (!title || title === currentTitle) {
      setRenaming(false);
      return;
    }
    setBusy(true);
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      setRenaming(false);
      setOpen(false);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  function closeMenu() {
    setOpen(false);
    setRenaming(false);
  }

  async function clearCurrent() {
    if (!confirm("Clear messages in this chat? The chat session itself stays.")) return;
    setBusy(true);
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clear: true }),
      });
      setOpen(false);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function deleteCurrent() {
    if (!confirm("Delete this chat entirely?")) return;
    setBusy(true);
    try {
      await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "DELETE",
      });
      setOpen(false);
      // Route back to character; getOrCreateActiveChat picks the next session
      // or seeds a fresh one with the opener.
      router.push(`/chat/${encodeURIComponent(characterId)}`);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => (open ? closeMenu() : setOpen(true))}
        disabled={busy}
      >
        ⋯
      </Button>
      {open ? (
        <>
          <div
            className="fixed inset-0 z-10"
            onClick={closeMenu}
            aria-hidden
          />
          <div className="absolute right-0 z-20 mt-1 w-64 overflow-hidden rounded-md border bg-card text-card-foreground shadow-lg">
            {renaming ? (
              <form
                className="flex flex-col gap-2 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  commitRename();
                }}
              >
                <label className="text-xs font-medium text-muted-foreground">
                  Rename chat
                </label>
                <Input
                  ref={renameInputRef}
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setRenaming(false);
                    }
                  }}
                  placeholder="Chat title"
                  className="h-9"
                  disabled={busy}
                />
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setRenaming(false)}
                    disabled={busy}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy || !titleDraft.trim()}
                  >
                    {busy ? "…" : "Save"}
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <button
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={startRename}
                  disabled={busy}
                >
                  Rename
                </button>
                <button
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={clearCurrent}
                  disabled={busy}
                >
                  Clear messages
                </button>
                <div className="border-t" />
                <button
                  className="block w-full px-3 py-2 text-left text-sm text-destructive hover:bg-destructive/10"
                  onClick={deleteCurrent}
                  disabled={busy}
                >
                  Delete chat
                </button>
              </>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

function MessageRow({
  message,
  avatarPath,
  characterName,
  personaName,
  personaAvatarPath,
}: {
  message: Message;
  avatarPath: string;
  characterName: string;
  personaName: string | null;
  personaAvatarPath: string | null;
}) {
  const isUser = message.role === "user";
  const userInitials = (personaName ?? "You").slice(0, 2).toUpperCase();
  return (
    <div
      className={cn("flex items-start gap-3", isUser && "flex-row-reverse")}
    >
      <Avatar className="h-8 w-8">
        {isUser ? (
          <>
            {personaAvatarPath ? (
              <AvatarImage src={personaAvatarPath} alt={personaName ?? "You"} />
            ) : null}
            <AvatarFallback>{userInitials}</AvatarFallback>
          </>
        ) : (
          <>
            <AvatarImage src={avatarPath} alt={characterName} />
            <AvatarFallback>
              {characterName.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </>
        )}
      </Avatar>
      <div
        className={cn(
          "max-w-[75%] rounded-2xl border px-4 py-2 shadow-sm",
          isUser
            ? "border-chat-user-border bg-chat-user-bg text-chat-user-fg"
            : "border-chat-char-border bg-chat-char-bg text-chat-char-fg"
        )}
      >
        <MessageContent text={message.content} variant={isUser ? "user" : "character"} />
      </div>
    </div>
  );
}
