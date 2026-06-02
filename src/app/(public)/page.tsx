import Link from "next/link";
import { MessagesSquare } from "lucide-react";
import { getSession } from "@/lib/auth/current-user";
import { readArchivedIds } from "@/lib/character-archive";
import { listCharacters, type Character } from "@/lib/characters";
import { listPublicCharacters } from "@/lib/public-library";
import { listPersonas } from "@/lib/personas";
import { getResumeChatMap, listChats } from "@/lib/chats";
import { applyTemplating } from "@/lib/templating";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CharacterPortrait } from "@/components/character-portrait";
import { CharacterActions } from "@/components/character-actions";
import { Button } from "@/components/ui/button";
import { AppNav } from "@/components/app-nav";

export const dynamic = "force-dynamic";

// A character as shown on the public home grid, tagged with whether it belongs
// to the signed-in viewer ("Yours") or comes from the shared public library
// ("Public"). Ownership drives both the badge and the click target.
interface GridEntry {
  character: Character;
  owned: boolean;
  href: string;
}

// Minimal chrome for logged-out visitors — the full AppNav is authenticated
// (sign-out, per-user sections), so the public landing gets its own light bar.
function PublicHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container mx-auto flex h-14 items-center gap-3">
        <Link
          href="/"
          className="flex shrink-0 items-center gap-2 text-foreground transition-opacity hover:opacity-80"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-primary to-primary/70 text-primary-foreground shadow-sm shadow-primary/25">
            <MessagesSquare className="h-4 w-4" />
          </span>
          <span className="text-lg font-semibold tracking-tight">loob</span>
        </Link>
        <div className="flex flex-1 items-center justify-end gap-2">
          <Link href="/login">
            <Button variant="ghost" size="sm">
              Sign in
            </Button>
          </Link>
          <Link href="/signup">
            <Button size="sm">Create account</Button>
          </Link>
        </div>
      </div>
    </header>
  );
}

function OwnershipBadge({ owned }: { owned: boolean }) {
  return owned ? (
    <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
      Yours
    </span>
  ) : (
    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
      Public
    </span>
  );
}

export default async function Home() {
  // `/` is public: the (app) layout's auth gate doesn't apply here, so resolve
  // the session ourselves and treat "logged out" as a first-class state.
  const session = await getSession();
  const user = session?.user ?? null;
  const userId = user?.id ?? null;

  // Public characters show for everyone; the rest is per-user and only fetched
  // when signed in.
  const [publicCharacters, own, personaStore, resumeChatMap, allChats, archivedIds] =
    await Promise.all([
      listPublicCharacters(),
      userId ? listCharacters(userId) : Promise.resolve<Character[]>([]),
      userId ? listPersonas(userId) : Promise.resolve(null),
      userId ? getResumeChatMap(userId) : Promise.resolve<Record<string, string>>({}),
      userId ? listChats(userId) : Promise.resolve([]),
      userId ? readArchivedIds(userId) : Promise.resolve(new Set<string>()),
    ]);

  const activePersona =
    personaStore?.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = activePersona?.name ?? user?.name ?? "User";

  // Real chat counts (chats with at least one user message), for "Yours" cards.
  const realChatCounts = new Map<string, number>();
  for (const chat of allChats) {
    if (chat.messages.some((m) => m.role === "user")) {
      realChatCounts.set(chat.characterId, (realChatCounts.get(chat.characterId) ?? 0) + 1);
    }
  }

  // Merge own + public into one grid, deduped by id. A character the user owns
  // wins (it links straight to their chat and shows the "Yours" badge), so the
  // same card never appears twice even if it also lives in the public library.
  const ownVisible = own.filter((c) => !c.archived);
  const ownIds = new Set(ownVisible.map((c) => c.id));

  const entries: GridEntry[] = [];
  for (const c of ownVisible) {
    const resumeChatId = resumeChatMap[c.id] ?? null;
    const href = resumeChatId
      ? `/chat/${encodeURIComponent(c.id)}/${encodeURIComponent(resumeChatId)}`
      : `/chat/${encodeURIComponent(c.id)}`;
    entries.push({ character: c, owned: true, href });
  }
  for (const c of publicCharacters) {
    if (ownIds.has(c.id)) continue;
    // Public cards go through /start, which clones the card into the viewer's
    // library (or bounces to /login first) before opening the chat.
    entries.push({ character: c, owned: false, href: `/start/${encodeURIComponent(c.id)}` });
  }
  entries.sort((a, b) => a.character.name.localeCompare(b.character.name));

  return (
    <>
      {userId ? (
        <AppNav
          isAdmin={(user as { role?: string }).role === "admin"}
          archivedCount={archivedIds.size}
          userName={user?.name ?? ""}
          userEmail={user?.email ?? ""}
        />
      ) : (
        <PublicHeader />
      )}

      <main className="container mx-auto py-8">
        <header className="mb-8">
          <h1 className="text-3xl font-semibold tracking-tight">Characters</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {userId
              ? "Pick a character to start chatting."
              : "Browse the library — sign in to start chatting."}
          </p>
        </header>

        {entries.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
            <p className="mb-4 text-muted-foreground">
              {userId
                ? "No characters yet — create one from scratch, or import a card."
                : "No public characters are available yet. Check back soon."}
            </p>
            {userId ? (
              <div className="flex items-center justify-center gap-3">
                <Link href="/characters/new">
                  <Button>+ Create a character</Button>
                </Link>
                <Link href="/import">
                  <Button variant="outline">Import a card</Button>
                </Link>
              </div>
            ) : (
              <div className="flex items-center justify-center gap-3">
                <Link href="/signup">
                  <Button>Create an account</Button>
                </Link>
                <Link href="/login">
                  <Button variant="outline">Sign in</Button>
                </Link>
              </div>
            )}
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {entries.map(({ character: c, owned, href }) => {
              const realCount = realChatCounts.get(c.id) ?? 0;
              const blurb = applyTemplating(c.summary.blurb, c.name, userName);
              const traits = c.summary.traits;
              const hasSummary = Boolean(blurb) || traits.length > 0;
              return (
                <li key={`${owned ? "own" : "pub"}:${c.id}`} className="relative">
                  {/* Archive/delete only make sense for the user's own cards. */}
                  {owned ? (
                    <CharacterActions characterId={c.id} name={c.name} archived={false} />
                  ) : null}
                  <Link href={href} className="group block h-full focus-visible:outline-none">
                    <Card className="flex h-full flex-col overflow-hidden transition-all group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
                      <CharacterPortrait
                        src={c.avatarPath}
                        name={c.name}
                        fallback={c.name.slice(0, 2).toUpperCase()}
                        className="aspect-[3/4] w-full"
                        reserveActionSlot={owned}
                      />
                      <CardHeader className="gap-0.5 pb-2 pt-4">
                        <div className="flex items-center justify-between gap-2">
                          <CardTitle className="truncate text-lg">{c.name}</CardTitle>
                          <OwnershipBadge owned={owned} />
                        </div>
                        <CardDescription className="text-xs">
                          {owned
                            ? realCount === 0
                              ? "No chats yet"
                              : `${realCount} chat${realCount === 1 ? "" : "s"}`
                            : "From the public library"}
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
    </>
  );
}
