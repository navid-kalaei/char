import Link from "next/link";
import { redirect } from "next/navigation";
import { Archive, ArrowRight } from "lucide-react";
import { accountDisplayName, getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { listCharacters, type Character } from "@/lib/characters/characters";
import { lineageRefsById } from "@/lib/characters/character-store";
import { listPublishedSourceIds } from "@/lib/characters/public-library";
import { livePublishedByLineage } from "@/lib/characters/published-catalog";
import { avatarProvenanceByLineage } from "@/lib/community/published-characters";
import { listPersonas } from "@/lib/personas/personas";
import { getResumeChatMap, lastActivityAt, listChats } from "@/lib/chat/chats";
import { listIdeas, originIdeasByLineage } from "@/lib/characters/creator-store";
import { pickShelfIdeas, type ShelfPreview } from "@/lib/characters/idea-shelf";
import {
  CHARACTERS_PATH,
  IDEA_NEW_PATH,
  CHAT_IMPORT_PATH,
  chatUrl,
  creatorIdeaCastUrl,
  creatorIdeasUrl,
} from "@/lib/app-urls";
import { firstValue, withParam } from "@/lib/url-params";
import { previewFor } from "@/lib/chat/chat-preview";
import { applyTemplating } from "@/lib/prompts/templating";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { ContinueStrip, type ContinueRow } from "./continue-strip";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FilterChip } from "@/components/community/filter-chip";
import { CharacterPortrait } from "@/components/character-portrait";
import { CastAvatars } from "@/components/creator/cast-avatars";
import { CharacterActions } from "@/components/character-actions";
import { CharacterPeekButton } from "@/components/discover/character-peek";
import { buildCharacterPeek } from "@/components/discover/peek-data";
import { Button } from "@/components/ui/button";
import { DiscordNudge } from "@/components/discord-nudge";

export const dynamic = "force-dynamic";

// Grid sorts, as plain `?sort=` LINKS (the FilterChip pattern from /i):
// server state, so a sort survives reloads and shared URLs, nothing hydrates.
// Ordered by engagement, newest first. The default (Newest) stays sort-less so
// /characters remains the canonical URL.
const LIBRARY_SORTS = [
  { key: "newest", label: "Newest" },
  { key: "chatted", label: "Last chatted" },
  { key: "az", label: "A–Z" },
] as const;
type LibrarySort = (typeof LIBRARY_SORTS)[number]["key"];
const DEFAULT_LIBRARY_SORT: LibrarySort = "newest";

function parseLibrarySort(raw: string | undefined): LibrarySort {
  return LIBRARY_SORTS.find((s) => s.key === raw)?.key ?? DEFAULT_LIBRARY_SORT;
}

/**
 * `?status=` — archived is a LIFECYCLE FILTER of one collection, not a sibling
 * resource (§11.1/§15.4). It used to be `/characters/archived`, which claimed a
 * child slot in the collection for a state of its members. The counter-argument
 * (different row actions: restore/delete) describes row state, not a different
 * collection — `/admin/moderation?status=` already models the same shape.
 */
const STATUSES = ["active", "archived"] as const;
type CharacterStatus = (typeof STATUSES)[number];

function parseStatus(raw: string | undefined): CharacterStatus {
  return STATUSES.find((s) => s === raw) ?? "active";
}

/** The `?status=archived` view's own URL — also where its empty state returns. */
const ARCHIVED_PATH = withParam(CHARACTERS_PATH, "status", "archived");

/**
 * The creator's casts (design §05b), as a capped PREVIEW of the /ideas shelf.
 *
 * The idea is the shelf — every character remembers the sentence it came from
 * (its lineage root), so this is a group-by, not new state. It used to list
 * every idea as a full row, which grew without bound above the grid it mostly
 * duplicates; now it shows `pickShelfIdeas`' few (the ones that need the user
 * first) and "See all" hands off to /ideas, where the priced ＋ more lives. No
 * money is spent from this page.
 *
 * The whole card is ONE link to the cast grid — so a stalled cast reads as a
 * label, not a nested "retry" link (an <a> in an <a> is invalid markup); the
 * cast page is where retry lives.
 */
function CastShelf({ shelf }: { shelf: ShelfPreview }) {
  if (shelf.total === 0) return null;
  return (
    <section className="mb-8">
      <div className="mb-3 flex items-baseline gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Your casts
        </h2>
        <Link
          href={creatorIdeasUrl()}
          className="ml-auto inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          See all {shelf.total}
          <ArrowRight aria-hidden className="h-3 w-3" />
        </Link>
      </div>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shelf.shown.map((idea) => (
          <li key={idea.ref}>
            <Link
              href={creatorIdeaCastUrl(idea.ref)}
              className="group block h-full focus-visible:outline-hidden"
            >
              <Card className="flex h-full flex-row items-start gap-3 p-3 transition-[translate,box-shadow,border-color] group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
                <CastAvatars paths={idea.castAvatars} />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 break-words text-sm font-medium text-foreground/90">
                    {idea.text ? (
                      <>“{idea.text}”</>
                    ) : (
                      <span className="italic text-muted-foreground">
                        pure inspiration — no words
                      </span>
                    )}
                  </p>
                  {/* Same meta line as the /ideas row it previews. */}
                  <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                    Cast of {idea.castCount} ·{" "}
                    {idea.stalledCount > 0 ? (
                      <span className="text-destructive">{idea.stalledCount} stalled</span>
                    ) : idea.buildingCount > 0 ? (
                      <span className="text-warning">{idea.buildingCount} building</span>
                    ) : (
                      <>{idea.readyCount} ready</>
                    )}
                  </p>
                </div>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// /characters is the user's personal roster: everything they own — created,
// imported, and saved-from-public — in one grid. Discover (`/`) is for
// acquiring new public characters; this is where the user comes to chat with
// the ones that are already theirs. (It was `/library` until the URL redesign:
// a collection index has to share its members' namespace — §13.)
export default async function CharactersPage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const searchParams = await props.searchParams;
  const sort = parseLibrarySort(firstValue(searchParams.sort));
  const status = parseStatus(firstValue(searchParams.status));
  const session = await getSession();
  if (!session?.user) redirect("/login");
  const userId = session.user.id;
  // Admin curation (feature/unpublish, and the §10.2 publish waiver) is gated
  // HERE, server-side: non-admins never receive the state, so the controls can't
  // render for them (and the admin publish door rejects them regardless).
  //
  // isActiveAdmin, NOT `role === "admin"` (auth.md §12 rule 4): the raw check
  // would offer admin powers to an admin who has not satisfied 2FA, which is the
  // exact hole the helper exists to close.
  const isAdmin = isActiveAdmin(session.user);

  // The archived view needs neither the chat history, the publish state nor the
  // idea rows — none of it renders — so it takes its own cheap path.
  if (status === "archived") return <ArchivedGrid userId={userId} />;

  const [
    characters,
    personaStore,
    resumeChatMap,
    allChats,
    publishedIds,
    communityPublished,
    ideas,
  ] = await Promise.all([
    listCharacters(userId),
    listPersonas(userId),
    getResumeChatMap(userId),
    listChats(userId),
    isAdmin ? listPublishedSourceIds(userId) : Promise.resolve(new Set<string>()),
    // Community publish state (slice 5a) — for EVERY user, not just admins:
    // publishing a character is a user-facing action now. Keyed by lineage
    // uuid (its two other callers hold one); re-keyed to refs below.
    livePublishedByLineage(userId),
    // The idea rows: with birth-at-ready the grid holds only FINISHED
    // characters (listCharacters excludes unborn lineages), so an in-flight
    // build's only face here is its idea's card — which is why every idea with
    // a cast qualifies (not just multi-member ones) and why pickShelfIdeas
    // ranks building/stalled casts ahead of finished ones.
    listIdeas(userId),
  ]);
  const shelf = pickShelfIdeas(ideas);
  const publisher = {
    name: session.user.name || "You",
    handle: session.user.handle ?? null,
  };

  const activePersona =
    personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = resolveUserName(activePersona?.name, session.user.name);

  // §10 A2: `Character.id` is the humane ref, while chats and the catalog key on
  // the lineage uuid. ONE translation table for the page, so every map below is
  // built in the id its consumer actually holds — a `.get(c.id)` against a
  // uuid-keyed map compiles fine and silently returns undefined.
  const refOf = await lineageRefsById(userId);
  const lineageOfRef = new Map([...refOf].map(([lineageId, ref]) => [ref, lineageId] as const));
  // §10.2 answered up front (two batched queries for the page) so the publish
  // flow opens AT the avatar step for an imported portrait instead of after a
  // refusal. Keyed by ref, like every other map the grid reads.
  const provenance = await avatarProvenanceByLineage(
    userId,
    characters.flatMap((c) => {
      const lineageId = lineageOfRef.get(c.id);
      return lineageId ? [{ lineageId, avatarHash: c.avatarHash ?? null }] : [];
    }),
  );
  // The idea each character was built under (keyed by lineage uuid, read
  // through the ref map like `provenance`) — the peek dialog's "Original idea".
  const origins = await originIdeasByLineage(userId, [...lineageOfRef.values()]);
  const publishedByRef = new Map(
    [...communityPublished].flatMap(([lineageId, live]) => {
      const ref = refOf.get(lineageId);
      return ref ? [[ref, live] as const] : [];
    }),
  );

  // Real chat counts (chats with at least one user message), keyed by character
  // ref — chats group by lineage, not by pinned snapshot.
  const realChatCounts = new Map<string, number>();
  for (const chat of allChats) {
    const ref = refOf.get(chat.lineageId);
    if (ref && chat.messages.some((m) => m.role === "user")) {
      realChatCounts.set(ref, (realChatCounts.get(ref) ?? 0) + 1);
    }
  }

  // listCharacters already returns A–Z; "newest" re-sorts by when the card was
  // added (createdAt is 0 when unknown, so those sink to the end, still A–Z).
  const owned: Character[] = characters.filter((c) => !c.archived);
  if (sort === "newest") owned.sort((a, b) => b.createdAt - a.createdAt);
  if (sort === "chatted") {
    // listChats is already sorted by last activity, so the first REAL chat
    // (has a user turn — same predicate as the card's chat count) seen per
    // lineage is its freshest. Never-chatted characters sink to the end,
    // still A–Z (stable sort over the alphabetical base).
    const rank = new Map<string, number>();
    allChats.forEach((chat, i) => {
      const ref = refOf.get(chat.lineageId);
      if (!ref || rank.has(ref)) return;
      if (!chat.messages.some((m) => m.role === "user")) return;
      rank.set(ref, i);
    });
    owned.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
  }
  // The nav used to carry this count; archived is a filter of THIS page now, so
  // the entry point belongs in this header.
  const archivedCount = characters.length - owned.length;

  // "Continue your story": the freshest real conversations (a user turn
  // exists) for characters still in the roster. listChats is already sorted
  // by last activity, so the first matches are the most recent.
  const ownedById = new Map(owned.map((c) => [c.id, c]));
  const picked: { chat: (typeof allChats)[number]; char: Character }[] = [];
  for (const chat of allChats) {
    if (picked.length >= 4) break;
    const char = ownedById.get(refOf.get(chat.lineageId) ?? "");
    if (!char) continue;
    if (!chat.messages.some((m) => m.role === "user")) continue;
    picked.push({ chat, char });
  }
  const continueRows: ContinueRow[] = picked.map(({ chat, char }) => ({
    characterRef: char.id,
    chatRef: chat.shortId,
    characterName: char.name,
    avatarPath: char.avatarPath,
    title: chat.title || "New chat",
    preview: previewFor(chat, char.name, userName).preview,
    activityAt: lastActivityAt(chat),
  }));

  return (
    <main className="container mx-auto max-w-list py-8">
      <header className="mb-8 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">My characters</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Your own characters — created, imported, and saved from the library.
            Pick one to start or continue chatting.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {archivedCount > 0 ? (
            <Link href={ARCHIVED_PATH}>
              <Button variant="outline" size="sm">
                <Archive className="mr-1.5 h-4 w-4" />
                Archived ({archivedCount})
              </Button>
            </Link>
          ) : null}
          <Link href={IDEA_NEW_PATH}>
            <Button size="sm">+ Create a character</Button>
          </Link>
        </div>
      </header>

      {owned.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">
            No characters yet — create one with AI, import a card, or save one
            from Discover.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link href={IDEA_NEW_PATH}>
              <Button>+ Create a character</Button>
            </Link>
            <Link href={CHAT_IMPORT_PATH}>
              <Button variant="outline">Import a card</Button>
            </Link>
            <Link href="/">
              <Button variant="ghost">Browse Discover</Button>
            </Link>
          </div>
          <DiscordNudge context="empty_state" className="mx-auto mt-6 max-w-md" />
        </div>
      ) : (
        <>
          <ContinueStrip rows={continueRows} />
          <CastShelf shelf={shelf} />
          {/* The heading now always renders: it anchors the sort chips, which
              are plain links carrying server state (see LIBRARY_SORTS). */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              All characters
            </h2>
            <nav aria-label="Sort characters" className="flex gap-2">
              {LIBRARY_SORTS.map((s) => (
                <FilterChip
                  key={s.key}
                  href={withParam(CHARACTERS_PATH, "sort", s.key === DEFAULT_LIBRARY_SORT ? null : s.key)}
                  active={s.key === sort}
                >
                  {s.label}
                </FilterChip>
              ))}
            </nav>
          </div>
          <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {owned.map((c) => {
            // `resumeChatMap` is ref→ref now, so there is no id to translate.
            const resumeChatRef = resumeChatMap.get(c.id) ?? null;
            // Only BORN characters reach this grid (birth-at-ready), so every
            // card is a finished character and its door is always chat.
            const href = resumeChatRef ? chatUrl(c.id, resumeChatRef) : chatUrl(c.id);
            const realCount = realChatCounts.get(c.id) ?? 0;
            // The live publication, if any — drives both the user's publish
            // state and (for admins) the Feature toggle's target + state.
            const live = publishedByRef.get(c.id);
            const blurb = applyTemplating(c.summary.blurb, c.name, userName);
            const tags = c.tags;
            const hasSummary = Boolean(blurb) || tags.length > 0;
            return (
              <li key={c.id} className="relative">
                <CharacterActions
                  characterRef={c.id}
                  name={c.name}
                  archived={false}
                  publish={
                    isAdmin
                      ? {
                          published: publishedIds.has(c.id),
                          ...(live ? { featured: { publicId: live.publicId, on: live.featured } } : {}),
                        }
                      : undefined
                  }
                  communityPublish={{
                    published: !!live,
                    url: live?.url ?? null,
                    nextSeq: (live?.currentSeq ?? 0) + 1,
                    // Sticky default: the checkbox opens showing the CURRENT
                    // opt-in, so a republish never silently flips it.
                    allowImageGeneration: live?.allowImageGeneration ?? false,
                    // Unknown (no lineage row) reads as "let the server say".
                    avatarGenerated: provenance.get(lineageOfRef.get(c.id) ?? "") ?? true,
                    publisher,
                    target: {
                      name: c.name,
                      description: c.description,
                      personality: c.personality ?? "",
                      tags: c.tags,
                      avatarPath: c.avatarPath,
                      originIdea: applyTemplating(
                        origins.get(lineageOfRef.get(c.id) ?? "")?.text,
                        c.name,
                        userName,
                      ),
                    },
                  }}
                  editTags={isAdmin ? { tags: c.tags } : undefined}
                />
                {/* Full-profile peek, top-left (⋯ menu owns top-right) — the
                    card itself stays a one-click doorway into chat. */}
                <div className="absolute left-2 top-2 z-10">
                  <CharacterPeekButton
                    peek={buildCharacterPeek(c, userName, {
                      saved: true,
                      href,
                      origin: origins.get(lineageOfRef.get(c.id) ?? "") ?? null,
                    })}
                  />
                </div>
                <Link href={href} className="group block h-full focus-visible:outline-hidden">
                  <Card className="flex h-full flex-col overflow-hidden transition-all group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
                    <CharacterPortrait
                      src={c.avatarPath}
                      name={c.name}
                      fallback={c.name.slice(0, 2).toUpperCase()}
                      className="aspect-3/4 w-full"
                      reserveActionSlot
                    />
                    <CardHeader className="gap-0.5 pb-2 pt-4">
                      <CardTitle className="truncate text-lg">
                        {c.name || "New character"}
                      </CardTitle>
                      <CardDescription className="text-xs">
                        {realCount === 0
                          ? "No chats yet"
                          : `${realCount} chat${realCount === 1 ? "" : "s"}`}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="flex-1 space-y-3 pt-0">
                      {blurb ? (
                        <p className="line-clamp-3 text-sm leading-relaxed text-muted-foreground">
                          {blurb}
                        </p>
                      ) : null}
                      {tags.length ? (
                        // Cap the tag wall: tag-heavy characters would otherwise
                        // dump dozens of pills down the card. Show the first 12,
                        // then a muted "+N more" — matches the card/hero/peek caps.
                        <div className="flex flex-wrap gap-1.5">
                          {tags.slice(0, 12).map((t) => (
                            <span
                              key={t}
                              className="rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium leading-5 text-primary"
                            >
                              {t}
                            </span>
                          ))}
                          {/* Not a disclosure like the public character page's:
                              this whole card is wrapped in a <Link>, so an
                              interactive control here would be swallowed by the
                              navigation (and a <button> inside an <a> is invalid
                              markup — the same constraint discover-card works
                              around with a stretched sibling link). The full list
                              lives behind the ⓘ peek, which sits OUTSIDE the link
                              at top-left; `title` at least makes the rest
                              readable on hover until the card is restructured. */}
                          {tags.length > 12 ? (
                            <span
                              title={tags.slice(12).join(", ")}
                              className="rounded-full px-2.5 py-0.5 text-[11px] font-medium leading-5 text-muted-foreground"
                            >
                              +{tags.length - 12} more
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                      {!hasSummary ? (
                        <p className="line-clamp-3 text-sm leading-relaxed text-muted-foreground">
                          {applyTemplating(c.shortDescription, c.name, userName)}
                        </p>
                      ) : null}
                    </CardContent>
                  </Card>
                </Link>
              </li>
            );
          })}
          </ul>
        </>
      )}
    </main>
  );
}

/**
 * `/characters?status=archived` — the same collection, filtered to its archived
 * members (§15.4). Its rows differ (restore / delete instead of chat / publish),
 * which is row STATE, not a different resource, so it is a branch of this page
 * rather than the `/characters/archived` sibling it used to be.
 */
async function ArchivedGrid({ userId }: { userId: string }) {
  const [characters, personaStore, accountName] = await Promise.all([
    listCharacters(userId),
    listPersonas(userId),
    accountDisplayName(userId),
  ]);
  const activePersona =
    personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = resolveUserName(activePersona?.name, accountName);
  const archived = characters.filter((c) => c.archived);

  return (
    <main className="container mx-auto max-w-list py-8">
      <header className="mb-8 space-y-1 border-b pb-6">
        <h1 className="text-3xl font-semibold tracking-tight">Archived characters</h1>
        <p className="text-sm text-muted-foreground">
          Archived characters are hidden from your library but fully intact. Restore
          one to bring it back, or delete it permanently.
        </p>
      </header>

      {archived.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">Nothing archived.</p>
          <Link href={CHARACTERS_PATH}>
            <Button variant="outline">Back to my characters</Button>
          </Link>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {archived.map((c) => {
            const blurb = applyTemplating(
              c.summary.blurb || c.shortDescription,
              c.name,
              userName
            );
            return (
              <li key={c.id}>
                <Card className="flex h-full flex-col overflow-hidden">
                  <CharacterPortrait
                    src={c.avatarPath}
                    name={c.name}
                    fallback={c.name.slice(0, 2).toUpperCase()}
                    className="aspect-3/4 w-full opacity-70"
                  />
                  <CardHeader className="gap-0.5 pb-2 pt-4">
                    <CardTitle className="truncate text-lg">{c.name}</CardTitle>
                  </CardHeader>
                  <CardContent className="flex flex-1 flex-col gap-3 pt-0">
                    {blurb ? (
                      <p className="line-clamp-2 text-sm leading-relaxed text-muted-foreground">
                        {blurb}
                      </p>
                    ) : null}
                    <div className="mt-auto pt-2">
                      <CharacterActions
                        characterRef={c.id}
                        name={c.name}
                        archived
                        layout="inline"
                      />
                    </div>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
