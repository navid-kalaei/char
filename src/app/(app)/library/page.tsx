import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import { listCharacters, type Character } from "@/lib/characters";
import { listPublishedSourceIds } from "@/lib/public-library";
import { listPersonas } from "@/lib/personas";
import { getResumeChatMap, listChats } from "@/lib/chats";
import { applyTemplating } from "@/lib/templating";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CharacterPortrait } from "@/components/character-portrait";
import { CharacterActions } from "@/components/character-actions";
import { CharacterPeekButton } from "@/components/discover/character-peek";
import { buildCharacterPeek } from "@/components/discover/peek-data";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

// /library is the user's personal roster: everything they own — created,
// imported, and saved-from-public — in one grid. Discover (`/`) is for
// acquiring new public characters; this is where the user comes to chat with
// the ones that are already theirs.
export default async function LibraryPage() {
  const session = await getSession();
  if (!session?.user) redirect("/login");
  const userId = session.user.id;
  // Publish-to-Discover is admin-only and gated HERE, server-side: non-admins
  // never receive publish state, so the buttons can't render for them (and the
  // /api/admin/publish endpoints would reject them regardless).
  const isAdmin = (session.user as { role?: string }).role === "admin";
  const [characters, personaStore, resumeChatMap, allChats, publishedIds] = await Promise.all([
    listCharacters(userId),
    listPersonas(userId),
    getResumeChatMap(userId),
    listChats(userId),
    isAdmin ? listPublishedSourceIds(userId) : Promise.resolve(new Set<string>()),
  ]);

  const activePersona =
    personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = activePersona?.name ?? "User";

  // Real chat counts (chats with at least one user message).
  const realChatCounts = new Map<string, number>();
  for (const chat of allChats) {
    if (chat.messages.some((m) => m.role === "user")) {
      realChatCounts.set(chat.characterId, (realChatCounts.get(chat.characterId) ?? 0) + 1);
    }
  }

  const owned: Character[] = characters.filter((c) => !c.archived);

  return (
    <main className="container mx-auto py-8">
      <header className="mb-8">
        <h1 className="text-3xl font-semibold tracking-tight">My characters</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Your own characters — created, imported, and saved from the library.
          Pick one to start or continue chatting.
        </p>
      </header>

      {owned.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">
            No characters yet — create one from scratch, import a card, or save one
            from Discover.
          </p>
          <div className="flex items-center justify-center gap-3">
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
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {owned.map((c) => {
            const resumeChatId = resumeChatMap[c.id] ?? null;
            const href = resumeChatId
              ? `/chat/${encodeURIComponent(c.id)}/${encodeURIComponent(resumeChatId)}`
              : `/chat/${encodeURIComponent(c.id)}`;
            const realCount = realChatCounts.get(c.id) ?? 0;
            const blurb = applyTemplating(c.summary.blurb, c.name, userName);
            const traits = c.summary.traits;
            const hasSummary = Boolean(blurb) || traits.length > 0;
            return (
              <li key={c.id} className="relative">
                <CharacterActions
                  characterId={c.id}
                  name={c.name}
                  archived={false}
                  publish={isAdmin ? { published: publishedIds.has(c.id) } : undefined}
                />
                {/* Full-profile peek, top-left (⋯ menu owns top-right) — the
                    card itself stays a one-click doorway into chat. */}
                <div className="absolute left-2 top-2 z-10">
                  <CharacterPeekButton
                    peek={buildCharacterPeek(c, userName, { saved: true, href })}
                  />
                </div>
                <Link href={href} className="group block h-full focus-visible:outline-none">
                  <Card className="flex h-full flex-col overflow-hidden transition-all group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
                    <CharacterPortrait
                      src={c.avatarPath}
                      name={c.name}
                      fallback={c.name.slice(0, 2).toUpperCase()}
                      className="aspect-[3/4] w-full"
                      reserveActionSlot
                    />
                    <CardHeader className="gap-0.5 pb-2 pt-4">
                      <CardTitle className="truncate text-lg">{c.name}</CardTitle>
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
                      {traits.length ? (
                        <div className="flex flex-wrap gap-1.5">
                          {traits.map((t) => (
                            <span
                              key={t}
                              className="rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium leading-5 text-primary"
                            >
                              {t}
                            </span>
                          ))}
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
      )}
    </main>
  );
}
