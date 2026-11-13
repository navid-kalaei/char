import { notFound } from "next/navigation";
import { characterEditorUrl } from "@/lib/app-urls";
import { accountDisplayName, requireUserId, getSession } from "@/lib/auth/current-user";
import {
  isCharacterCardPublic,
  publishedStateForChat,
} from "@/lib/community/published-chats";
import { publishedStateForPersona } from "@/lib/community/published-personas";
import { forkProvenanceForChat } from "@/lib/community/forks";
import { publishedChatUrl } from "@/lib/community/urls";
import { avatarPathOrNull, getCharacterById, getCharacterSnapshot, getVersionInfo } from "@/lib/characters/characters";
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
import { isPrivateChat, privateChatsEnabled } from "@/lib/chat/private-chat";
import { PRIVATE_CHAT_TITLE } from "@/lib/chat/chat-list-row";
import { isChatDeleted } from "@/lib/chat/chat-trash";
import { previewFor } from "@/lib/chat/chat-preview";
import {
  lorebookByRef,
  lorebooksForCharacter,
  mergePersonaLorebook,
} from "@/lib/lorebooks/lorebooks";
import { readEffectiveSettings } from "@/lib/settings/settings";
import { getProvider } from "@/lib/connection/providers";
import { getPublicCatalog } from "@/lib/billing/char-catalog";
import { resolveChatCreditGate } from "@/lib/billing/chat-billing";
import { applyTemplating } from "@/lib/prompts/templating";
import { originIdeaForLineage } from "@/lib/characters/creator-store";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { avatarIsGenerated, upstreamCharacterUpdate } from "@/lib/community/published-characters";
import { remixSourceForLineage } from "@/lib/community/remix";
import { livePublishedByLineage } from "@/lib/characters/published-catalog";
import { ChatPanel } from "./[id]/chat-panel";
import { TrackCharacterOpen } from "@/components/track-character-open";

interface ChatRoomProps {
  /** The lineage uuid — the character identity. Both callers hand it over
   *  already resolved from the URL ref, so the room never re-resolves it. */
  lineageId: string;
  /** When given, that exact chat session is loaded and marked active. */
  requestedChatId?: string;
}

export async function ChatRoom({ lineageId, requestedChatId }: ChatRoomProps) {
  const userId = await requireUserId();
  // `current` is the lineage's live snapshot. Its `id` is the humane REF (§10
  // A2) — what every link and push in this tree emits, since UUID URLs no
  // longer resolve — while `lineageId` stays the identity every store call and
  // lorebook attachment is keyed by.
  const current = await getCharacterById(userId, lineageId);
  if (!current) notFound();
  const characterRef = current.id;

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

  // The ONE predicate; the room never reads `chat.private` directly.
  const isPrivate = isPrivateChat(chat);

  // The chat composes/displays against its PINNED snapshot, not the current one,
  // so an edit never changes a running chat. The passive "use latest" banner shows
  // when the lineage's current snapshot has moved past what this chat is pinned to.
  const character =
    (await getCharacterSnapshot(userId, lineageId, chat.characterId)) ?? current;
  // A card created without an avatar has no bytes behind `avatarPath` (it 404s),
  // so the room gets null and every portrait surface shows its placeholder
  // instead of a broken image (VT-120).
  const avatarPath = avatarPathOrNull(character);
  // `?keep=chats` tombstoned the character: the conversation stays readable but
  // nothing new can be composed against it. Every "move this chat forward"
  // affordance below is suppressed rather than left to fail — a version banner
  // offering to adopt a newer snapshot of a character that no longer exists is
  // an invitation to an action the server will refuse.
  const characterDeleted = current.deleted;
  const newerSnapshotAvailable = !characterDeleted && chat.characterId !== current.cardId;

  // Which version this chat is pinned to (and, when stale, what's now current) —
  // so the banner can name it rather than show an opaque "newer version" chip.
  const [pinnedVersion, currentVersion, upstreamUpdate] = await Promise.all([
    getVersionInfo(userId, lineageId, chat.characterId),
    newerSnapshotAvailable ? getVersionInfo(userId, lineageId, current.cardId) : Promise.resolve(null),
    // §10.4 (slice 5c): "the CREATOR published a newer version". Only asked when
    // the local banner isn't already up — one of the two is the right sentence,
    // never both, and this one costs three reads so it stays behind that check.
    newerSnapshotAvailable || characterDeleted
      ? Promise.resolve(null)
      : upstreamCharacterUpdate(userId, lineageId, chat.characterId),
  ]);

  const [{ personas, activeId }, allSiblingChats, lorebooks, settings, origin] =
    await Promise.all([
      listPersonas(userId),
      listChatsForCharacter(userId, lineageId),
      lorebooksForCharacter(userId, lineageId),
      readEffectiveSettings(userId),
      // The idea this character was built under — the sheet's "Original idea".
      originIdeaForLineage(userId, lineageId),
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
  // The session is resolved further down (it is needed for publishing state),
  // so read the display name by id here rather than reordering that fetch.
  const userName = resolveUserName(activePersona?.name, await accountDisplayName(userId));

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
  // How the B1 character gate can be resolved FROM the publish modal when the
  // pinned card isn't public. Publishing the lineage makes its CURRENT card a
  // published version, so that unlocks this chat only while the chat is pinned
  // to that card; an older snapshot has to be brought forward first (the
  // version banner), and a deleted character can't be published at all — both
  // are said plainly rather than offered as a door that wouldn't open.
  const [liveCharacter, avatarGenerated] = characterPublic
    ? [null, true]
    : await Promise.all([
        livePublishedByLineage(userId).then((m) => m.get(lineageId) ?? null),
        // The §10.2 gate, answered BEFORE the first request so the modal can
        // show it as a step instead of a refusal (same predicate the server
        // refuses on, so the two can't disagree).
        remixSourceForLineage(userId, lineageId).then((source) =>
          avatarIsGenerated(userId, current.avatarHash ?? null, source),
        ),
      ]);
  const characterPublish = characterPublic
    ? null
    : characterDeleted
      ? {
          kind: "blocked" as const,
          reason: `${character.name} was deleted, so this chat can't be published.`,
        }
      : newerSnapshotAvailable
        ? {
            kind: "blocked" as const,
            reason: `This chat is pinned to an older version of ${character.name}. Switch it to the latest version (the banner above), then publish from here.`,
          }
        : {
            kind: "flow" as const,
            ref: current.id,
            nextSeq: (liveCharacter?.currentSeq ?? 0) + 1,
            allowImageGeneration: liveCharacter?.allowImageGeneration ?? false,
            avatarGenerated,
            target: {
              name: current.name,
              description: current.description,
              personality: current.personality ?? "",
              tags: current.tags,
              avatarPath: avatarPathOrNull(current),
              originIdea: origin ? tmpl(origin.text) : null,
            },
          };
  const publishInfo = {
    chatId: chat.id,
    characterName: character.name,
    characterAvatar: avatarPath,
    // The publish modal's "what becomes visible" card shows the real opening
    // turns (§01), macros already resolved — clipped, because the card is a
    // taste of the transcript, not the transcript.
    // A private chat can't be published (the menu says so), so its text isn't
    // sent into the modal's payload at all.
    previewMessages: (isPrivate ? [] : visibleMessages.slice(0, 2)).map((m) => ({
      role: m.role,
      content: clipPreview(tmpl(m.content)),
    })),
    visibleMessageCount: visibleMessages.length,
    // The label an ATTRIBUTED story freezes for the user's turns — the same
    // resolution the room renders with. The anonymous no-persona case is the
    // modal's to swap (the toggle is live there); the server re-derives both.
    speakerName: userName,
    characterPublic,
    characterPublish,
    persona: activePersona
      ? {
          ref: activePersona.id,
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

  // A PRIVATE chat's text is ciphertext the server cannot read: it is passed
  // through UNTOUCHED, with the ids the browser bound each envelope to, and
  // never as `initialMessages` (nothing renders before the browser has
  // decrypted it). `{{char}}`/`{{user}}` are not resolved here (`tmpl` would
  // run on ciphertext): the opener is resolved in the browser BEFORE it is
  // sealed when the room starts the chat (`createPrivateChat`, `names`), and
  // every message renders through `applyTemplating` in chat-panel.tsx's
  // MessageRow, as a normal chat's do; the composer resolves the transcript.
  const privateData = isPrivate
    ? {
        wrappedDek: chat.wrappedDek ?? "",
        stored: chat.messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          swipes: m.swipes,
          swipeId: m.swipe_id,
          hidden: m.hidden,
          at: m.at,
        })),
        encryptedTitle: chat.title,
        encryptedNote: chat.authorsNote,
        createdAt: chat.createdAt,
      }
    : null;

  const initialMessages = isPrivate ? [] : chat.messages.map((m) => ({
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
    avatarPath,
    tags: character.tags,
    description: tmpl(character.description),
    personality: tmpl(character.personality),
    scenario: tmpl(character.scenario),
    desire: character.desire,
    lorebooks: effectiveLorebooks.map((b) => ({
      id: b.id,
      name: b.name,
      enabledEntryCount: b.entries.filter((e) => e.enabled).length,
    })),
    editHref: characterEditorUrl(characterRef),
    origin: origin ? { ideaRef: origin.ideaRef, text: tmpl(origin.text) } : undefined,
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
        characterDeleted={characterDeleted}
        upstreamUpdate={upstreamUpdate}
        pinnedVersion={pinnedVersion}
        currentVersion={currentVersion}
        chatId={chat.id}
        chatRef={chat.shortId}
        replyTokens={{ override: chat.replyTokensOverride, default: settings.connection.maxTokens }}
        characterName={character.name}
        avatarPath={avatarPath}
        avatarFocalY={character.avatarFocalY ?? null}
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
        userName={userName}
        initialMessages={initialMessages}
        summary={isPrivate ? "" : chat.summary}
        isPrivate={isPrivate}
        privateData={privateData}
        privateChatsEnabled={privateChatsEnabled()}
        siblingChats={siblingChats.map((c) => ({
          id: c.id,
          shortId: c.shortId,
          private: isPrivateChat(c),
          // Raw title: the rename dialog prefers an empty input with its
          // placeholder over a pre-filled "New chat" to overwrite. A private
          // chat's title is the fixed label, never its content.
          title: isPrivateChat(c) ? PRIVATE_CHAT_TITLE : c.title,
          updatedAt: lastActivityAt(c),
          isActive: c.id === chat.id,
          isEmpty: !c.messages.some((m) => m.role === "user"),
          // B4: one line of the last message, so same-titled sessions differ.
          // Clipped here, not by the client — the list carries every sibling.
          // A private chat has no preview line at all.
          preview: isPrivateChat(c)
            ? ""
            : clipPreview(previewFor(c, character.name, userName).preview, HISTORY_PREVIEW_CHARS),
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
          activeModelName: await modelDisplayName(settings.connection.source, settings.connection.model),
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

/** The label the model picker shows for the active model (audit N2): the
 *  managed catalog's display name, else the id. A BYOK id is the provider's own
 *  public id, so it is already what the picker shows when a list has no name.
 *  A catalog outage degrades to the id, never a broken room. */
async function modelDisplayName(source: string, model: string): Promise<string> {
  if (!getProvider(source)?.managed) return model;
  const catalog = await getPublicCatalog().catch(() => []);
  return catalog.find((m) => m.id === model)?.name || model;
}

/** A history-dropdown row's preview: one line in a 18rem menu, CSS truncates
 *  the rest — this only bounds the payload. */
const HISTORY_PREVIEW_CHARS = 90;

/** One line's worth of a message for the publish preview card / history rows. */
function clipPreview(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
