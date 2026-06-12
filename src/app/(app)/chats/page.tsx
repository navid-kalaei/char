import Link from "next/link";
import { getActiveChatMap, lastActivityAt, listChats } from "@/lib/chats";
import { requireUserId } from "@/lib/auth/current-user";
import { listCharacters } from "@/lib/characters";
import { previewFor } from "@/lib/chat-preview";
import { listPersonas } from "@/lib/personas";
import { Button } from "@/components/ui/button";
import { DiscordNudge } from "@/components/discord-nudge";
import { ChatsView } from "./chats-view";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

interface ChatRow {
  chatId: string;
  characterId: string;
  characterName: string;
  characterAvatar: string;
  title: string;
  preview: string;
  messageCount: number;
  updatedAt: number;
  /** Real activity time — last message timestamp, falls back to updatedAt. */
  activityAt: number;
  isActive: boolean;
  isEmpty: boolean;
  archived: boolean;
}

export default async function ChatsPage() {
  const userId = await requireUserId();
  const [chats, characters, personaStore, activeMap] = await Promise.all([
    listChats(userId),
    listCharacters(userId),
    listPersonas(userId),
    getActiveChatMap(userId),
  ]);
  const charById = new Map(characters.map((c) => [c.id, c]));
  const activePersona =
    personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = activePersona?.name ?? "User";

  const rows: ChatRow[] = chats.map((chat) => {
    const char = charById.get(chat.characterId);
    const characterName = char?.name ?? chat.characterId;
    const { preview, isEmpty } = previewFor(chat, characterName, userName);
    return {
      chatId: chat.id,
      characterId: chat.characterId,
      characterName,
      characterAvatar: char?.avatarPath ?? "",
      title: chat.title || (isEmpty ? "Draft" : "New chat"),
      preview,
      messageCount: chat.messages.length,
      updatedAt: chat.updatedAt,
      activityAt: lastActivityAt(chat),
      isActive: activeMap[chat.characterId] === chat.id,
      isEmpty,
      archived: chat.archived,
    };
  });

  // Most-recent activity first.
  rows.sort((a, b) => b.activityAt - a.activityAt);

  // Header counts describe the live history; archived chats are summarised by
  // the "Show N archived" toggle in ChatsView instead.
  const nonEmpty = rows.filter((r) => !r.isEmpty && !r.archived);
  const draftCount = rows.filter((r) => r.isEmpty && !r.archived).length;

  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
      </div>
      <header className="mb-6 space-y-1 border-b pb-6">
        <h1 className="text-3xl font-semibold tracking-tight">Chat history</h1>
        <p className="text-sm text-muted-foreground">
          {nonEmpty.length === 0
            ? "You haven't started a real conversation yet. Pick a character and say hello."
            : `${nonEmpty.length} conversation${nonEmpty.length === 1 ? "" : "s"} · ${draftCount} unused draft${draftCount === 1 ? "" : "s"}`}
        </p>
      </header>

      {rows.length === 0 ? (
        <EmptyState />
      ) : (
        <ChatsView rows={rows} />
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
