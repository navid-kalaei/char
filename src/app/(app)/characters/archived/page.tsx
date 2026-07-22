import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { listCharacters } from "@/lib/characters/characters";
import { listPersonas } from "@/lib/personas/personas";
import { applyTemplating } from "@/lib/prompts/templating";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CharacterPortrait } from "@/components/character-portrait";
import { CharacterActions } from "@/components/character-actions";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

export default async function ArchivedCharactersPage() {
  const userId = await requireUserId();
  const [characters, personaStore] = await Promise.all([
    listCharacters(userId),
    listPersonas(userId),
  ]);
  const activePersona =
    personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = activePersona?.name ?? "User";
  const archived = characters.filter((c) => c.archived);

  return (
    <main className="container mx-auto max-w-list py-8">
      <div className="mb-6">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
      </div>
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
          <Link href="/library">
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
                        characterId={c.id}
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
