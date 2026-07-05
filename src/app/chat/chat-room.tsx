import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { viewerIsAdult } from "@/lib/auth/nsfw-gate";
import { getCharacter, getCharacterSnapshot, getVersionInfo, characterIsNsfw } from "@/lib/characters";
import { listPersonas } from "@/lib/personas";
import {
  getOrCreateActiveChat,
  getResumeChatId,
  lastActivityAt,
  listChatsForCharacter,
  readChatById,
  setActiveChat,
  type ChatSession,
} from "@/lib/chats";
import { isChatDeleted } from "@/lib/chat-trash";
import {
  lorebookByRef,
  lorebooksForCharacter,
  mergePersonaLorebook,
} from "@/lib/lorebooks";
import { readEffectiveSettings } from "@/lib/settings";
import { getProvider } from "@/lib/providers";
import { resolveChatCreditGate } from "@/lib/chat-billing";
import { applyTemplating } from "@/lib/templating";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ChatBackButton } from "./chat-back-button";
import { ChatPanel } from "../chat/[id]/chat-panel";
import { PersonaPicker } from "../chat/[id]/persona-picker";
import { ChatHistoryRail } from "./chat-history-rail";
import { ChatMobileShell } from "./chat-mobile-shell";
import { TrackCharacterOpen } from "@/components/track-character-open";
import { NsfwRestricted } from "@/components/nsfw-restricted";

interface ChatRoomProps {
  /** A lineageId (the character identity). Tolerant of legacy cardId values. */
  characterId: string;
  /** When given, that exact chat session is loaded and marked active. */
  requestedChatId?: string;
}

export async function ChatRoom({ characterId, requestedChatId }: ChatRoomProps) {
  const userId = await requireUserId();
  // `current` resolves the lineage's live snapshot; `lineageId` is its identity.
  const current = await getCharacter(userId, characterId);
  if (!current) notFound();
  const lineageId = current.id;

  // NSFW age gate: an 18+ character won't open for a non-adult session. The chat
  // API enforces the same rule, so this is the matching UI — a clear message
  // rather than a broken/empty room (or a notFound that looks like a bug).
  if (characterIsNsfw(current) && !(await viewerIsAdult())) {
    return <NsfwRestricted />;
  }

  let chat: ChatSession | null = null;
  if (requestedChatId) {
    // A soft-deleted chat keeps its file but is permanently hidden — a stale
    // or hand-typed URL must 404 rather than resurrect the conversation.
    if (await isChatDeleted(userId, requestedChatId)) notFound();
    chat = await readChatById(userId, requestedChatId);
    if (!chat || chat.lineageId !== lineageId) notFound();
    // Promote the explicitly-opened chat to be the active one so the
    // bare /chat/[id] URL also lands here next time.
    try {
      await setActiveChat(userId, lineageId, chat.id);
    } catch {
      // race-safe: ignore if chat was deleted between read and activate
    }
  } else {
    // Bare /chat/[id]: resume the latest conversation by activity rather than
    // the "active" pointer, which tracks last-opened and goes stale the moment
    // you view an older chat. Falls back to get-or-create (seeds the opener)
    // only when the character has no chats yet. A new chat pins to the CURRENT
    // snapshot.
    const resumeId = await getResumeChatId(userId, lineageId);
    const resumed = resumeId ? await readChatById(userId, resumeId) : null;
    if (resumed) {
      chat = resumed;
      // Keep the pointer in sync so the "active" badge on /chats agrees.
      await setActiveChat(userId, lineageId, resumed.id).catch(() => {});
    } else {
      chat = await getOrCreateActiveChat(userId, lineageId, current.cardId, {
        seedFirstMessage: current.firstMessage ?? null,
        seedGreetings: current.alternateGreetings ?? [],
        // Seed the card's built-in canon into memory on first creation (idempotent).
        seedCanon: {
          name: current.name,
          description: current.description,
          personality: current.personality,
          scenario: current.scenario,
        },
      });
    }
  }

  // The chat composes/displays against its PINNED snapshot, not the current one,
  // so an edit never changes a running chat. The passive "use latest" chip shows
  // when the lineage's current snapshot has moved past what this chat is pinned to.
  const character =
    (await getCharacterSnapshot(userId, lineageId, chat.characterId)) ?? current;
  const newerSnapshotAvailable = chat.characterId !== current.cardId;

  // Which version this chat is pinned to (and, when stale, what's now current) —
  // so the header can name it rather than show an opaque "newer version" chip.
  const [pinnedVersion, currentVersion] = await Promise.all([
    getVersionInfo(userId, lineageId, chat.characterId),
    newerSnapshotAvailable ? getVersionInfo(userId, lineageId, current.cardId) : Promise.resolve(null),
  ]);

  const [{ personas, activeId }, allSiblingChats, lorebooks, settings] =
    await Promise.all([
      listPersonas(userId),
      listChatsForCharacter(userId, lineageId),
      lorebooksForCharacter(userId, lineageId),
      readEffectiveSettings(userId),
    ]);
  // Archived chats are hidden from the rail and the in-chat switcher; they're
  // managed (restored/deleted) from the chat history page.
  const siblingChats = allSiblingChats.filter((c) => !c.archived);

  // Proactive credit notice only makes sense before the first turn — an
  // established chat that's since run low is covered by the reactive 402
  // banner on next send, and this check isn't free (wallet + catalog reads).
  const isFreshChat = !chat.messages.some((m) => m.role === "user");
  const creditGate = isFreshChat
    ? await resolveChatCreditGate(userId, settings)
    : ({ blocked: false } as const);
  const activePersona = personas.find((p) => p.id === activeId) ?? null;
  const userName = activePersona?.name ?? "User";

  // The active persona may bind a lorebook by name/id (ST's persona→world
  // link). The inference path (api/chat) merges that book into the scan set,
  // so the "World / lorebooks" panel must show it too — otherwise a
  // persona-only book silently shapes the chat while the UI reports none.
  // Same helper as api/chat so the two never drift apart again.
  const personaBook = await lorebookByRef(userId, activePersona?.lorebook);
  const { lorebooks: effectiveLorebooks, personaOnlyId: personaOnlyBookId } =
    mergePersonaLorebook(lorebooks, personaBook);
  const tmpl = (s: string | null | undefined) =>
    applyTemplating(s, character.name, userName);

  const initialMessages = chat.messages.map((m) => ({
    role: m.role,
    content: tmpl(m.content),
    // ST-style swipes: alternatives travel with the message so the panel can
    // cycle them. Single-version messages (all pre-swipe chats) omit them.
    swipes: m.swipes?.map((s) => tmpl(s)),
    swipeId: m.swipe_id,
    // Hidden-from-prompt flag (greyed in the UI, excluded from composition).
    hidden: m.hidden,
  }));

  const firstMessageRendered = tmpl(character.firstMessage);
  const renderedShortDescription = tmpl(character.shortDescription);

  // Everything the "View full profile" dialog shows, templated for display.
  // Only summaries of lorebooks cross to the client — not the entry bodies.
  const characterDetails = {
    name: character.name,
    description: tmpl(character.description),
    personality: tmpl(character.personality),
    scenario: tmpl(character.scenario),
    firstMessage: firstMessageRendered,
    alternateGreetings: (character.alternateGreetings ?? [])
      .map((g) => tmpl(g))
      .filter((g) => g.trim().length > 0),
    messageExample: tmpl(character.messageExample),
    creatorNotes: tmpl(character.creatorNotes),
    creator: character.creator ?? "",
    characterVersion: character.characterVersion ?? "",
    tags: character.tags,
    world: character.world ?? "",
    systemPrompt: tmpl(character.systemPrompt),
    postHistoryInstructions: tmpl(character.postHistoryInstructions),
    characterNote: character.characterNote
      ? { ...character.characterNote, prompt: tmpl(character.characterNote.prompt) }
      : null,
    lorebooks: effectiveLorebooks.map((b) => ({
      id: b.id,
      name: b.name,
      description: b.description,
      globallyEnabled: b.globallyEnabled,
      entryCount: b.entries.length,
      enabledEntryCount: b.entries.filter((e) => e.enabled).length,
      viaPersona: b.id === personaOnlyBookId,
    })),
    authorsNote: tmpl(settings.authorsNote),
    chatId: chat.id,
    // Raw (untemplated) so editing round-trips {{char}}/{{user}} intact.
    chatAuthorsNote: chat.authorsNote,
  };

  return (
    // Mobile: h-dvh bounds the page so the chat panel (not the page) scrolls
    // and the composer stays pinned. Desktop keeps the original grow-with-
    // content behavior via lg: overrides.
    <main className="container mx-auto flex h-dvh flex-col py-3 max-lg:pt-[max(0.75rem,env(safe-area-inset-top))] lg:h-auto lg:min-h-dvh lg:py-6">
      <TrackCharacterOpen
        characterId={character.cardId}
        characterName={character.name}
        chatId={chat.id}
      />
      <ChatMobileShell
        topRow={
          <>
            <ChatBackButton />
            <PersonaPicker personas={personas} activeId={activeId} />
          </>
        }
        rail={
          <ChatHistoryRail
            characterId={character.id}
            characterName={character.name}
            characterAvatar={character.avatarPath}
            chats={siblingChats.map((c) => {
              return {
                id: c.id,
                // Raw title — the rail's own fallback distinguishes empty
                // drafts ("Draft") from untitled real chats ("New chat").
                title: c.title,
                updatedAt: lastActivityAt(c),
                messageCount: c.messages.length,
                lastPreview: previewOf(c, tmpl),
                isEmpty: !c.messages.some((m) => m.role === "user"),
              };
            })}
            activeChatId={chat.id}
            shortDescription={renderedShortDescription}
            details={characterDetails}
          />
        }
        panel={
          <ChatPanel
            characterId={character.id}
            cardId={character.cardId}
            newerSnapshotAvailable={newerSnapshotAvailable}
            pinnedVersion={pinnedVersion?.version ?? null}
            pinnedVersionLabel={pinnedVersion?.label ?? null}
            currentVersion={currentVersion?.version ?? null}
            currentVersionLabel={currentVersion?.label ?? null}
            chatId={chat.id}
            characterName={character.name}
            avatarPath={character.avatarPath}
            firstMessage={firstMessageRendered || null}
            alternateGreetings={characterDetails.alternateGreetings}
            personaName={activePersona?.name ?? null}
            personaAvatarPath={activePersona?.avatarPath ?? null}
            initialMessages={initialMessages}
            summary={chat.summary}
            siblingChats={siblingChats.map((c) => ({
              id: c.id,
              // Raw title: the rename dialog prefers an empty input with its
              // placeholder over a pre-filled "New chat" to overwrite.
              title: c.title,
              messageCount: c.messages.length,
              updatedAt: c.updatedAt,
              isActive: c.id === chat.id,
            }))}
            // Slim view of saved connections for the chat-header switcher — no
            // secrets cross to the client, only id/name/source/model.
            connectionProfiles={settings.connectionProfiles.map((p) => ({
              id: p.id,
              name: p.name,
              source: p.connection.source,
              model: p.connection.model,
            }))}
            activeProfileId={settings.activeProfileId}
            activeSource={settings.connection.source}
            activeSourceLabel={
              getProvider(settings.connection.source)?.label ?? settings.connection.source
            }
            activeModel={settings.connection.model}
            // Quick-access lists for the model picker (no secrets — just refs).
            favorites={settings.favoriteModels}
            recents={settings.recentModels.map((r) => ({ source: r.source, model: r.model }))}
            insufficientCreditNoByok={creditGate.blocked}
          />
        }
      />
    </main>
  );
}

function previewOf(
  chat: ChatSession,
  tmpl: (s: string | null | undefined) => string
): string {
  const last = chat.messages[chat.messages.length - 1];
  if (!last) return "";
  const prefix = last.role === "user" ? "You: " : "";
  return `${prefix}${tmpl(last.content)}`;
}
