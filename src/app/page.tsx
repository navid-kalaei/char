import Link from "next/link";
import { listCharacters } from "@/lib/characters";
import { listPersonas } from "@/lib/personas";
import { getResumeChatMap, listChats } from "@/lib/chats";
import { applyTemplating } from "@/lib/templating";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

export default async function Home() {
  const [characters, personaStore, resumeChatMap, allChats] = await Promise.all([
    listCharacters(),
    listPersonas(),
    getResumeChatMap(),
    listChats(),
  ]);
  const activePersona =
    personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = activePersona?.name ?? "User";

  // Count REAL chats per character (those with at least one user message).
  const realChatCounts = new Map<string, number>();
  for (const chat of allChats) {
    if (chat.messages.some((m) => m.role === "user")) {
      realChatCounts.set(
        chat.characterId,
        (realChatCounts.get(chat.characterId) ?? 0) + 1
      );
    }
  }

  return (
    <main className="container mx-auto py-8">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b pb-6">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-3xl font-semibold tracking-tight">Characters</h1>
          <p className="text-sm text-muted-foreground">
            Pick a character to start chatting.
          </p>
        </div>
        <nav
          className="flex flex-wrap items-center gap-1"
          aria-label="Primary navigation"
        >
          <Link href="/chats">
            <Button variant="ghost" size="sm">Chats</Button>
          </Link>
          <Link href="/personas">
            <Button variant="ghost" size="sm">Personas</Button>
          </Link>
          <Link href="/lorebooks">
            <Button variant="ghost" size="sm">Lorebooks</Button>
          </Link>
          <Link href="/settings">
            <Button variant="ghost" size="sm">Settings</Button>
          </Link>
          <Link href="/import" className="ml-2">
            <Button size="sm">+ Import character</Button>
          </Link>
        </nav>
      </header>

      {characters.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">
            No characters yet — upload a card or import one by URL.
          </p>
          <Link href="/import">
            <Button>+ Import a character</Button>
          </Link>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {characters.map((c) => {
            const resumeChatId = resumeChatMap[c.id] ?? null;
            const realCount = realChatCounts.get(c.id) ?? 0;
            const href = resumeChatId
              ? `/chat/${encodeURIComponent(c.id)}/${encodeURIComponent(resumeChatId)}`
              : `/chat/${encodeURIComponent(c.id)}`;
            const blurb = applyTemplating(c.summary.blurb, c.name, userName);
            const traits = c.summary.traits;
            const hasSummary = Boolean(blurb) || traits.length > 0;
            return (
              <li key={c.id}>
                <Link
                  href={href}
                  className="group block h-full focus-visible:outline-none"
                >
                  <Card className="h-full transition-all group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
                    <CardHeader className="flex flex-row items-center gap-4 pb-3">
                      <Avatar className="h-16 w-16 ring-2 ring-border">
                        <AvatarImage src={c.avatarPath} alt={c.name} />
                        <AvatarFallback>
                          {c.name.slice(0, 2).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1">
                        <CardTitle className="truncate text-lg">{c.name}</CardTitle>
                        <CardDescription className="text-xs">
                          {realCount === 0
                            ? "No chats yet"
                            : `${realCount} chat${realCount === 1 ? "" : "s"}`}
                        </CardDescription>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3 pt-0">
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
