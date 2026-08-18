import Link from "next/link";
import { redirect } from "next/navigation";
import { Archive } from "lucide-react";
import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { listCharacters, type Character } from "@/lib/characters/characters";
import { listPublishedSourceIds } from "@/lib/characters/public-library";
import { livePublishedByLineage } from "@/lib/characters/published-catalog";
import { listPersonas } from "@/lib/personas/personas";
import { getResumeChatMap, lastActivityAt, listChats } from "@/lib/chat/chats";
import { listDraftBuilds, listIdeas } from "@/lib/characters/creator-store";
import { buildIsWriting, type CreatorIdeaWire } from "@/lib/characters/creator-schema";
import { BuildStageStrip, buildStageWord } from "@/components/creator/build-stage-strip";
import { chatUrl } from "@/lib/app-urls";
import { previewFor } from "@/lib/chat/chat-preview";
import { applyTemplating } from "@/lib/prompts/templating";
import { ContinueStrip, type ContinueRow } from "./continue-strip";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CharacterPortrait } from "@/components/character-portrait";
import { CharacterActions } from "@/components/character-actions";
import { CharacterPeekButton } from "@/components/discover/character-peek";
import { buildCharacterPeek } from "@/components/discover/peek-data";
import { Button } from "@/components/ui/button";
import { DiscordNudge } from "@/components/discord-nudge";

export const dynamic = "force-dynamic";

/**
 * The creator's IDEA rows (design §05b): "the library shows an idea row
 * ('Lighthouse cast · 3 · ＋ more') alongside single characters".
 *
 * The idea is the shelf — every character remembers the sentence it came from
 * (its lineage root), so this is a group-by, not new state. Both doors are plain
 * links into the creator: "open cast" is the §05b grid, "＋ more" is the idea's
 * Suggestions screen, where the priced Build bar already lives. No money is
 * spent from this page.
 */
function IdeaRows({ ideas }: { ideas: CreatorIdeaWire[] }) {
  if (ideas.length === 0) return null;
  return (
    <section className="mb-8">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Your casts
      </h2>
      <ul className="flex flex-col gap-2.5">
        {ideas.map((idea) => {
          const building = idea.buildCounts.draft ?? 0;
          return (
            <li
              key={idea.ref}
              className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5"
            >
              <span className="min-w-40 flex-1 text-[12.5px] text-foreground/85">
                {idea.text ? (
                  <>&ldquo;{idea.text}&rdquo;</>
                ) : (
                  <span className="italic text-muted-foreground">pure inspiration — no words</span>
                )}
              </span>
              {building > 0 ? (
                <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-warning">
                  ⏳ {building} building
                </span>
              ) : null}
              <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-muted-foreground">
                cast · {idea.castCount}
              </span>
              <Link
                href={`/characters/new?idea=${encodeURIComponent(idea.ref)}&view=cast`}
                className="shrink-0 rounded-lg border bg-card px-3 py-1.5 text-[11.5px] transition-colors hover:bg-accent pointer-coarse:min-h-11"
              >
                open cast
              </Link>
              <Link
                href={`/characters/new?idea=${encodeURIComponent(idea.ref)}`}
                className="shrink-0 rounded-lg border bg-card px-3 py-1.5 text-[11.5px] transition-colors hover:bg-accent pointer-coarse:min-h-11"
              >
                ＋ more
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// /library is the user's personal roster: everything they own — created,
// imported, and saved-from-public — in one grid. Discover (`/`) is for
// acquiring new public characters; this is where the user comes to chat with
// the ones that are already theirs.
export default async function LibraryPage() {
  const session = await getSession();
  if (!session?.user) redirect("/login");
  const userId = session.user.id;
  // Admin curation (feature/unpublish, and the §10.2 publish waiver) is gated
  // HERE, server-side: non-admins never receive the state, so the controls can't
  // render for them (and /api/admin/publish rejects them regardless).
  //
  // isActiveAdmin, NOT `role === "admin"` (auth.md §12 rule 4): the raw check
  // would offer admin powers to an admin who has not satisfied 2FA, which is the
  // exact hole the helper exists to close.
  const isAdmin = isActiveAdmin(session.user);
  const [
    characters,
    personaStore,
    resumeChatMap,
    allChats,
    publishedIds,
    communityPublished,
    draftBuilds,
    ideas,
  ] = await Promise.all([
    listCharacters(userId),
    listPersonas(userId),
    getResumeChatMap(userId),
    listChats(userId),
    isAdmin ? listPublishedSourceIds(userId) : Promise.resolve(new Set<string>()),
    // Community publish state (slice 5a) — for EVERY user, not just admins:
    // publishing a character is a user-facing action now. Keyed by lineage id.
    livePublishedByLineage(userId),
    // Creator v2 §05b: "My characters is the ONE place every in-flight build is
    // visible … no separate jobs queue." A build early-creates its character, so
    // the row is already in the grid below — these two reads are what let the
    // cell say so instead of rendering a half-written character as a finished
    // one. Keyed by lineage id / listed newest idea first.
    listDraftBuilds(userId),
    listIdeas(userId),
  ]);
  // An idea with a real CAST gets its own row ("Lighthouse cast · 3 · ＋ more");
  // a one-character idea is just that character, already in the grid.
  const castIdeas = ideas.filter((i) => i.castCount >= 2);
  const publisher = {
    name: session.user.name || "You",
    handle: session.user.handle ?? null,
  };

  const activePersona =
    personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = activePersona?.name ?? "User";

  // Real chat counts (chats with at least one user message), keyed by character
  // identity (lineageId) — chats group by lineage, not by pinned snapshot.
  const realChatCounts = new Map<string, number>();
  for (const chat of allChats) {
    if (chat.lineageId && chat.messages.some((m) => m.role === "user")) {
      realChatCounts.set(chat.lineageId, (realChatCounts.get(chat.lineageId) ?? 0) + 1);
    }
  }

  const owned: Character[] = characters.filter((c) => !c.archived);
  // The nav used to carry this count; /characters/archived already treats
  // /library as its parent, so the entry point belongs in this header.
  const archivedCount = characters.length - owned.length;

  // "Continue your story": the freshest real conversations (a user turn
  // exists) for characters still in the roster. listChats is already sorted
  // by last activity, so the first matches are the most recent.
  const ownedById = new Map(owned.map((c) => [c.id, c]));
  const picked: { chat: (typeof allChats)[number]; char: Character }[] = [];
  for (const chat of allChats) {
    if (picked.length >= 4) break;
    const char = chat.lineageId ? ownedById.get(chat.lineageId) : undefined;
    if (!char) continue;
    if (!chat.messages.some((m) => m.role === "user")) continue;
    picked.push({ chat, char });
  }
  // Humane URLs: /chat links use the short-id aliases — the only form the chat
  // pages resolve. Sessions carry their alias, so this is an in-memory map.
  const chatShortById = new Map(allChats.map((c) => [c.id, c.shortId ?? c.id]));
  const continueRows: ContinueRow[] = picked.map(({ chat, char }) => ({
    characterRef: char.shortId ?? char.id,
    chatRef: chatShortById.get(chat.id) ?? chat.id,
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
            <Link href="/characters/archived">
              <Button variant="outline" size="sm">
                <Archive className="mr-1.5 h-4 w-4" />
                Archived ({archivedCount})
              </Button>
            </Link>
          ) : null}
          <Link href="/characters/new">
            <Button size="sm">+ Create a character</Button>
          </Link>
        </div>
      </header>

      {owned.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">
            No characters yet — create one from scratch, import a card, or save one
            from Discover.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link href="/characters/new">
              <Button>+ Create a character</Button>
            </Link>
            <Link href="/import">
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
          <IdeaRows ideas={castIdeas} />
          {continueRows.length > 0 || castIdeas.length > 0 ? (
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              All characters
            </h2>
          ) : null}
          <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {owned.map((c) => {
            const resumeChatId = resumeChatMap[c.id] ?? null;
            // An unfinished creator build: the card is the build's face in the
            // grid, so it goes to the Build sheet rather than into a chat with
            // a character that is still being written.
            const build = draftBuilds.get(c.id);
            const writing = build ? buildIsWriting(build.sections, build.charge) : false;
            const href = build
              ? `/characters/new?build=${encodeURIComponent(c.shortId ?? c.id)}`
              : resumeChatId
                ? chatUrl(c.shortId ?? c.id, chatShortById.get(resumeChatId) ?? resumeChatId)
                : chatUrl(c.shortId ?? c.id);
            const realCount = realChatCounts.get(c.id) ?? 0;
            // The live publication, if any — drives both the user's publish
            // state and (for admins) the Feature toggle's target + state.
            const live = communityPublished.get(c.id);
            const blurb = applyTemplating(c.summary.blurb, c.name, userName);
            const tags = c.tags;
            const hasSummary = Boolean(blurb) || tags.length > 0;
            return (
              <li key={c.id} className="relative">
                <CharacterActions
                  characterId={c.id}
                  {...(c.shortId ? { editRef: c.shortId } : {})}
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
                    publisher,
                    target: {
                      name: c.name,
                      description: c.description,
                      personality: c.personality ?? "",
                      tags: c.tags,
                      avatarPath: c.avatarPath,
                    },
                  }}
                  editTags={isAdmin ? { tags: c.tags } : undefined}
                />
                {/* Full-profile peek, top-left (⋯ menu owns top-right) — the
                    card itself stays a one-click doorway into chat. */}
                <div className="absolute left-2 top-2 z-10">
                  <CharacterPeekButton
                    peek={buildCharacterPeek(c, userName, { saved: true, href })}
                  />
                </div>
                <Link href={href} className="group block h-full focus-visible:outline-hidden">
                  <Card className="flex h-full flex-col overflow-hidden transition-all group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
                    {/* The portrait is the LAST stage, so a card can be well
                        past half-written and still have nothing to show —
                        shimmer + the stage word rather than a broken frame. */}
                    {build && build.sections.portrait?.state !== "done" ? (
                      <div className="flex aspect-3/4 w-full animate-pulse items-center justify-center border-b bg-muted">
                        <span className="px-3 text-center font-mono text-[10.5px] text-warning">
                          {writing ? `⏳ ${buildStageWord(build.sections) ?? "writing"}…` : "· draft"}
                        </span>
                      </div>
                    ) : (
                      <CharacterPortrait
                        src={c.avatarPath}
                        name={c.name}
                        fallback={c.name.slice(0, 2).toUpperCase()}
                        className="aspect-3/4 w-full"
                        reserveActionSlot
                      />
                    )}
                    <CardHeader className="gap-0.5 pb-2 pt-4">
                      <CardTitle className="truncate text-lg">
                        {c.name || "New character"}
                      </CardTitle>
                      <CardDescription className="text-xs">
                        {build ? (
                          <span className={writing ? "text-warning" : "text-muted-foreground"}>
                            {writing ? "still building…" : "DRAFT — open to finish"}
                          </span>
                        ) : realCount === 0 ? (
                          "No chats yet"
                        ) : (
                          `${realCount} chat${realCount === 1 ? "" : "s"}`
                        )}
                      </CardDescription>
                      {build ? <BuildStageStrip sections={build.sections} /> : null}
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
