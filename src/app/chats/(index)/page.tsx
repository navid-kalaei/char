import Link from "next/link";
import { getActiveChatMap, lastActivityAt, listChats } from "@/lib/chat/chats";
import { accountDisplayName, requireUserId } from "@/lib/auth/current-user";
import { reportError } from "@/lib/report-error";
import { lineageRefsById } from "@/lib/characters/character-store";
import { listCharacters } from "@/lib/characters/characters";
import { previewFor } from "@/lib/chat/chat-preview";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { formatRelativeTime } from "@/lib/relative-time";
import { displayNowMs } from "@/lib/now";
import { listPersonas } from "@/lib/personas/personas";
import { plainExcerpt } from "@/lib/community/excerpt";
import { livePublishedChatsBySource } from "@/lib/community/published-chats";
import { getStoryReactionCountMap } from "@/lib/community/reactions";
import { publishedChatUrl } from "@/lib/community/urls";
import { Button } from "@/components/ui/button";
import { DiscordNudge } from "@/components/discord-nudge";
import { ListPageHeader } from "@/components/list-page-header";
import type { ChatRow } from "./chat-list-row";
import { ChatsView } from "./chats-view";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const ACTIVITY_DATE = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

export default async function ChatsPage() {
  const userId = await requireUserId();
  const [chats, characters, personaStore, activeMap, publishedBySource, reactions] =
    await Promise.all([
      listChats(userId),
      listCharacters(userId),
      listPersonas(userId),
      getActiveChatMap(userId),
      livePublishedChatsBySource(userId),
      getStoryReactionCountMap(),
    ]);
  const charById = new Map(characters.map((c) => [c.id, c]));
  const activePersona =
    personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = resolveUserName(activePersona?.name, await accountDisplayName(userId));

  // Chats group + navigate by character identity, which the chat row holds as a
  // lineage uuid while every surface id here is a ref (§10 A2). This is the one
  // translation; a chat whose lineage vanished is dropped rather than linked
  // with a uuid that resolves nowhere.
  const refOf = await lineageRefsById(userId);

  const rows: ChatRow[] = chats.flatMap((chat) => {
    const characterRef = refOf.get(chat.lineageId);
    if (!characterRef) {
      // Impossible since 0065 — `chat.lineage_id` is NOT NULL and FK-backed, so
      // Postgres will not let this row exist. Kept as a loud tripwire rather
      // than a silent drop: a real conversation must never vanish from the
      // user's list without a signal (fragility rule 7).
      reportError("chats/list", new Error(`chat ${chat.shortId} has no resolvable lineage`));
      return [];
    }
    // A DELETED character (`?keep=chats`) is absent from `charById` — the
    // library read filters tombstones out — but its conversations were kept on
    // purpose, so they stay listed and openable under an honest label.
    const char = charById.get(characterRef);
    const characterName = char?.name ?? "Deleted character";
    const { preview, isEmpty } = previewFor(chat, characterName, userName);
    const activityAt = lastActivityAt(chat);
    const publication = publishedBySource.get(chat.id) ?? null;
    return [{
      characterRef,
      chatRef: chat.shortId,
      characterName,
      characterAvatar: char?.avatarPath ?? "",
      title: chat.title || (isEmpty ? "Draft" : "New chat"),
      preview: plainExcerpt(preview),
      messageCount: chat.messages.length,
      updatedAt: chat.updatedAt,
      activityAt,
      activityLabel: formatRelativeTime(activityAt),
      activityTitle: `Last active ${ACTIVITY_DATE.format(new Date(activityAt))}`,
      isActive: activeMap.get(characterRef) === chat.shortId,
      isEmpty,
      archived: chat.archived,
      published: publication
        ? {
            url: publishedChatUrl(publication.publicId, publication.title),
            anonymous: publication.anonymous,
            viewCount: publication.viewCount,
            forkCount: publication.forkCount,
            reactionCount: reactions[publication.publicId] ?? 0,
          }
        : null,
    }];
  });

  // Most-recent activity first.
  rows.sort((a, b) => b.activityAt - a.activityAt);

  // With chats, ChatsView owns the header (its summary follows the active tab,
  // search and window); with none there is nothing to be client-side about.
  return (
    <main className="container mx-auto max-w-list py-10">
      {rows.length === 0 ? (
        <>
          <ListPageHeader
            title="Chat history"
            summary="You haven't started a real conversation yet. Pick a character and say hello."
          />
          <EmptyState />
        </>
      ) : (
        <ChatsView rows={rows} now={displayNowMs()} />
      )}
    </main>
  );
}

function EmptyState() {
  return (
    <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-muted-foreground">
      <p className="mb-4">No chats yet — pick a character to start one.</p>
      <Link href="/">
        <Button>Browse characters</Button>
      </Link>
      <DiscordNudge context="empty_state" className="mx-auto mt-6 max-w-md" />
    </div>
  );
}
