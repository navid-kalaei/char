import { notFound } from "next/navigation";
import { characterEditorUrl } from "@/lib/app-urls";
import { requireUserId, getSession } from "@/lib/auth/current-user";
import {
  isCharacterCardPublic,
  publishedStateForChat,
} from "@/lib/community/published-chats";
import { publishedStateForPersona } from "@/lib/community/published-personas";
import { forkProvenanceForChat } from "@/lib/community/forks";
import { publishedChatUrl } from "@/lib/community/urls";
import { getCharacter, getCharacterSnapshot, getVersionInfo } from "@/lib/characters/characters";
import { listPersonas } from "@/lib/personas/personas";
import {
  getOrCreateActiveChat,
  getResumeChatId,
  lastActivityAt,
  listChatsForCharacter,
  readChatById,
  setActiveChat,
  type ChatSession,
} from "@/lib/chat/chats";
import { isChatDeleted } from "@/lib/chat/chat-trash";
import {
  lorebookByRef,
  lorebooksForCharacter,
  mergePersonaLorebook,
} from "@/lib/lorebooks/lorebooks";
import { readEffectiveSettings } from "@/lib/settings/settings";
import { getProvider } from "@/lib/connection/providers";
import { resolveChatCreditGate } from "@/lib/billing/chat-billing";
import { applyTemplating } from "@/lib/prompts/templating";
import { upstreamCharacterUpdate } from "@/lib/community/published-characters";
import { ChatPanel } from "./[id]/chat-panel";
import { TrackCharacterOpen } from "@/components/track-character-open";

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
  // The humane URL ref every link/push in this tree emits (§7.1 inward —
  // UUID URLs no longer resolve, so this must be the short id).
  const characterRef = current.shortId ?? lineageId;

  // No NSFW age gate here anymore: Char is 18+-only, every account that gets
  // past requireUserId (which locks out stored minors) is an adult by invariant.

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
  // so an edit never changes a running chat. The passive "use latest" banner shows
  // when the lineage's current snapshot has moved past what this chat is pinned to.
  const character =
    (await getCharacterSnapshot(userId, lineageId, chat.characterId)) ?? current;
  const newerSnapshotAvailable = chat.characterId !== current.cardId;

  // Which version this chat is pinned to (and, when stale, what's now current) —
  // so the banner can name it rather than show an opaque "newer version" chip.
  const [pinnedVersion, currentVersion, upstreamUpdate] = await Promise.all([
    getVersionInfo(userId, lineageId, chat.characterId),
    newerSnapshotAvailable ? getVersionInfo(userId, lineageId, current.cardId) : Promise.resolve(null),
    // §10.4 (slice 5c): "the CREATOR published a newer version". Only asked when
    // the local banner isn't already up — one of the two is the right sentence,
    // never both, and this one costs three reads so it stays behind that check.
    newerSnapshotAvailable
      ? Promise.resolve(null)
      : upstreamCharacterUpdate(userId, lineageId, chat.characterId),
  ]);

  const [{ personas, activeId }, allSiblingChats, lorebooks, settings] =
    await Promise.all([
      listPersonas(userId),
      listChatsForCharacter(userId, lineageId),
      lorebooksForCharacter(userId, lineageId),
      readEffectiveSettings(userId),
    ]);
  // Archived chats are hidden from the history dropdown; they're managed
  // (restored/deleted) from the chat history page.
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
  // so the sheet's "World" section must show it too — otherwise a persona-only
  // book silently shapes the chat while the UI reports none. Same helper as
  // api/chat so the two never drift apart again.
  const personaBook = await lorebookByRef(userId, activePersona?.lorebook);
  const { lorebooks: effectiveLorebooks } = mergePersonaLorebook(lorebooks, personaBook);
  const tmpl = (s: string | null | undefined) =>
    applyTemplating(s, character.name, userName);

  // ── Chat publishing state (slice 4a) — all server-derived; the client only
  // displays it and the publish route re-derives every gate. ──
  const [session, chatPublication, characterPublic, personaPublication, forkedFrom] =
    await Promise.all([
      getSession(),
      publishedStateForChat(userId, chat.id),
      isCharacterCardPublic(chat.characterId),
      activePersona ? publishedStateForPersona(userId, activePersona.id) : Promise.resolve(null),
      // Slice 4b: the persistent "Forked from …" provenance link. Null for every
      // chat that isn't a fork (which is almost all of them).
      forkProvenanceForChat(userId, chat.id),
    ]);
  const visibleMessages = chat.messages.filter((m) => !m.hidden);
  const publishInfo = {
    chatId: chat.id,
    characterName: character.name,
    characterAvatar: character.avatarPath,
    // The publish modal's "what becomes visible" card shows the real opening
    // turns (§01), macros already resolved — clipped, because the card is a
    // taste of the transcript, not the transcript.
    previewMessages: visibleMessages.slice(0, 2).map((m) => ({
      role: m.role,
      content: clipPreview(tmpl(m.content)),
    })),
    visibleMessageCount: visibleMessages.length,
    characterPublic,
    persona: activePersona
      ? {
          id: activePersona.id,
          ref: activePersona.shortId ?? activePersona.id,
          name: activePersona.name,
          description: activePersona.description ?? "",
          avatarPath: activePersona.avatarPath ?? null,
          publishedSeq:
            personaPublication && !personaPublication.removed ? personaPublication.currentSeq : null,
          publishedRemoved: personaPublication?.removed ?? false,
        }
      : null,
    publisher: {
      name: session?.user?.name ?? "You",
      handle: session?.user?.handle ?? null,
    },
    published: chatPublication
      ? {
          publicId: chatPublication.publicId,
          url: publishedChatUrl(chatPublication.publicId, chatPublication.title),
          title: chatPublication.title,
          description: chatPublication.description,
          anonymous: chatPublication.anonymous,
          removed: chatPublication.removed,
        }
      : null,
  };

  const initialMessages = chat.messages.map((m) => ({
    role: m.role,
    content: tmpl(m.content),
    // ST-style swipes: alternatives travel with the message so the panel can
    // cycle them. Single-version messages (all pre-swipe chats) omit them.
    swipes: m.swipes?.map((s) => tmpl(s)),
    swipeId: m.swipe_id,
    // Hidden-from-prompt flag (greyed in the UI, excluded from composition).
    hidden: m.hidden,
    at: m.at,
  }));

  const firstMessageRendered = tmpl(character.firstMessage);

  // The curated character sheet — a WHITELIST by design. Prompt-side fields
  // (first message, greetings, example dialogs, system prompt, post-history
  // instructions, notes) never cross to the chat client; they live in the editor.
  const sheet = {
    name: character.name,
    avatarPath: character.avatarPath,
    tags: character.tags,
    description: tmpl(character.description),
    personality: tmpl(character.personality),
    scenario: tmpl(character.scenario),
    lorebooks: effectiveLorebooks.map((b) => ({
      id: b.id,
      name: b.name,
      enabledEntryCount: b.entries.filter((e) => e.enabled).length,
    })),
    editHref: characterEditorUrl(characterRef),
  };

  return (
    <main className="h-dvh min-h-0">
      <TrackCharacterOpen
        characterId={character.cardId}
        characterName={character.name}
        chatId={chat.id}
      />
      <ChatPanel
        characterId={character.id}
        characterRef={characterRef}
        cardId={character.cardId}
        newerSnapshotAvailable={newerSnapshotAvailable}
        upstreamUpdate={upstreamUpdate}
        pinnedVersion={pinnedVersion}
        currentVersion={currentVersion}
        chatId={chat.id}
        chatRef={chat.shortId ?? chat.id}
        characterName={character.name}
        avatarPath={character.avatarPath}
        shortDescription={tmpl(character.shortDescription)}
        tags={character.tags}
        sheet={sheet}
        firstMessage={firstMessageRendered || null}
        alternateGreetings={(character.alternateGreetings ?? [])
          .map((g) => tmpl(g))
          .filter((g) => g.trim().length > 0)}
        personas={personas.map((p) => ({
          id: p.id,
          name: p.name,
          title: p.title,
          avatarPath: p.avatarPath,
        }))}
        activePersonaId={activeId}
        personaName={activePersona?.name ?? null}
        initialMessages={initialMessages}
        summary={chat.summary}
        siblingChats={siblingChats.map((c) => ({
          id: c.id,
          shortId: c.shortId ?? c.id,
          // Raw title: the rename dialog prefers an empty input with its
          // placeholder over a pre-filled "New chat" to overwrite.
          title: c.title,
          updatedAt: lastActivityAt(c),
          isActive: c.id === chat.id,
          isEmpty: !c.messages.some((m) => m.role === "user"),
        }))}
        // Everything the switcher dialog needs, as one plain object. No secrets
        // cross to the client — saved connections are a slim view
        // (id/name/source/model) and the quick-access lists are bare refs.
        connection={{
          profiles: settings.connectionProfiles.map((p) => ({
            id: p.id,
            name: p.name,
            source: p.connection.source,
            model: p.connection.model,
          })),
          activeProfileId: settings.activeProfileId,
          activeSource: settings.connection.source,
          activeSourceLabel:
            getProvider(settings.connection.source)?.label ?? settings.connection.source,
          activeModel: settings.connection.model,
          favorites: settings.favoriteModels,
          recents: settings.recentModels.map((r) => ({ source: r.source, model: r.model })),
        }}
        insufficientCreditNoByok={creditGate.blocked}
        publish={publishInfo}
        forkedFrom={
          forkedFrom
            ? { title: forkedFrom.title, url: forkedFrom.url, handle: forkedFrom.handle, removed: forkedFrom.removed }
            : null
        }
      />
    </main>
  );
}

/** One line's worth of a message for the publish preview card. */
function clipPreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat;
}
