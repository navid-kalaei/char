import Link from "next/link";
import { formatRelativeTime } from "@/lib/relative-time";
import { ZoomableAvatar } from "@/components/ui/zoomable-avatar";
import { ChatActions } from "@/components/chat-actions";
import { ChatHistoryRailActions } from "./chat-history-rail-actions";
import {
  CharacterDetails,
  type CharacterDetailsData,
} from "./character-details";

export interface RailChatRef {
  id: string;
  title: string;
  /** Last activity timestamp — last message's `at`, falls back to updatedAt. */
  updatedAt: number;
  messageCount: number;
  lastPreview: string;
  isEmpty: boolean;
}

interface Props {
  characterId: string;
  characterName: string;
  characterAvatar: string;
  chats: RailChatRef[];
  activeChatId: string;
  shortDescription: string;
  details: CharacterDetailsData;
}

export function ChatHistoryRail(props: Props) {
  const {
    characterId,
    characterName,
    characterAvatar,
    chats,
    activeChatId,
    shortDescription,
    details,
  } = props;

  // Show real conversations and whichever empty draft is currently open;
  // hide any other empty drafts so the rail reads as your history rather
  // than a pile of placeholder files. Within the visible set, sort by
  // most-recent activity (real chats first by virtue of the empty filter).
  const sorted = chats
    .filter((c) => !c.isEmpty || c.id === activeChatId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const hiddenDrafts = chats.length - sorted.length;
  // Count real conversations only, matching the library cards — "1 chat"
  // above a list saying "No chats yet" (a lone draft) reads contradictory.
  const realCount = chats.filter((c) => !c.isEmpty).length;

  return (
    // flex-1 stretches the rail to its container (drawer or grid column) so
    // the Chats card below extends to the bottom instead of leaving a void.
    <aside className="flex min-h-0 flex-1 flex-col gap-4">
      <section className="rounded-xl border bg-card p-4">
        <div className="flex items-start gap-3">
          <ZoomableAvatar
            src={characterAvatar}
            name={characterName}
            fallback={characterName.slice(0, 2).toUpperCase()}
            className="h-12 w-12"
          />
          <div className="min-w-0">
            <div className="truncate text-base font-semibold">{characterName}</div>
            <div className="text-xs text-muted-foreground">
              {realCount === 0
                ? "No chats yet"
                : `${realCount} chat${realCount === 1 ? "" : "s"}`}
            </div>
          </div>
        </div>
        {shortDescription ? (
          <p className="mt-3 line-clamp-4 text-xs leading-relaxed text-muted-foreground">
            {shortDescription}
          </p>
        ) : null}
        {/* Full description, scenario, lorebooks, author's note, etc. — the
            preview above is clamped, so everything lives in the dialog. */}
        <CharacterDetails details={details} />
      </section>

      <section className="flex min-h-0 flex-1 flex-col rounded-xl border bg-card">
        <header className="flex items-center justify-between gap-2 border-b px-3 py-2.5">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Chats
          </span>
          <ChatHistoryRailActions characterId={characterId} />
        </header>
        {/* A list whose only row is the current empty draft reads broken —
            collapse it to the same friendly empty state as no chats at all. */}
        {sorted.length === 0 || sorted.every((c) => c.isEmpty) ? (
          <p className="px-3 py-4 text-xs text-muted-foreground">
            No chats yet — say hi to start one.
          </p>
        ) : (
          <ul className="overflow-y-auto">
            {sorted.map((c) => {
              const isActive = c.id === activeChatId;
              return (
                <li
                  key={c.id}
                  className={
                    "group flex items-stretch border-l-2 transition-colors " +
                    (isActive
                      ? "border-primary bg-accent/50"
                      : "border-transparent hover:bg-accent/30 focus-within:bg-accent/30") +
                    (c.isEmpty && !isActive ? " opacity-60" : "")
                  }
                >
                  <Link
                    href={`/chat/${encodeURIComponent(characterId)}/${encodeURIComponent(c.id)}`}
                    className="flex min-w-0 flex-1 flex-col justify-center py-2.5 pl-3 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span
                      className={
                        "truncate text-sm " +
                        (isActive ? "font-semibold" : "font-medium")
                      }
                    >
                      {c.title || (c.isEmpty ? "Draft" : "New chat")}
                    </span>
                    <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                      {c.isEmpty ? "No messages yet" : c.lastPreview || "—"}
                    </p>
                  </Link>
                  {/* Fixed right slot: the timestamp at rest swaps to the action
                      buttons on hover/focus — same spot, no overlap, no shift.
                      Touch screens can't hover, so they always see the actions. */}
                  <div className="relative flex w-[68px] shrink-0 items-center justify-end pr-1.5">
                    <span className="text-[10px] uppercase tracking-wide text-muted-foreground transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 [@media(pointer:coarse)]:hidden">
                      {formatRelativeTime(c.updatedAt, { suffix: false })}
                    </span>
                    <div className="absolute inset-y-0 right-1 flex items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100">
                      <ChatActions
                        chatId={c.id}
                        title={c.title || (c.isEmpty ? "Draft" : "New chat")}
                        archived={false}
                        layout="icons"
                        compact
                      />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {hiddenDrafts > 0 ? (
          <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">
            {hiddenDrafts} unused draft{hiddenDrafts === 1 ? "" : "s"} hidden ·{" "}
            <Link
              href="/chats"
              className="rounded underline hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            >
              manage in chat history
            </Link>
          </p>
        ) : null}
      </section>
    </aside>
  );
}
