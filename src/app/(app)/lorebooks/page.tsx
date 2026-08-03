import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { listLorebooks, type Lorebook } from "@/lib/lorebooks/lorebooks";
import { listCharacters } from "@/lib/characters/characters";
import { listPersonas } from "@/lib/personas/personas";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LorebookBindingPaths } from "@/components/lorebook-binding-paths";
import { LorebookListActions } from "./list-actions";

export const dynamic = "force-dynamic";

/**
 * The lorebook MANAGER. Most people attach lore from a character (see the
 * character editor's "Lore" section); this page is the advanced list of every
 * book the user owns. It leads with the RELATIONSHIP — what each book is
 * attached to and when it fires — not the raw entry count (roadmap memory doc
 * §7.0: "show the relationship, not the database").
 */
export default async function LorebooksPage() {
  const userId = await requireUserId();
  const [lorebooks, characters, personaData] = await Promise.all([
    listLorebooks(userId),
    listCharacters(userId),
    listPersonas(userId),
  ]);

  const charName = new Map(characters.map((c) => [c.id, c.name]));
  const personas = personaData.personas;

  /** Persona names whose free-text `lorebook` ref resolves to this book. */
  function personasFor(book: Lorebook): string[] {
    const wantName = book.name.toLowerCase();
    return personas
      .filter((p) => {
        const ref = p.lorebook?.trim().toLowerCase().replace(/\.json$/, "");
        return !!ref && (ref === book.id.toLowerCase() || ref === wantName);
      })
      .map((p) => p.name || "(unnamed)");
  }

  return (
    <main className="container mx-auto max-w-list py-10">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b pb-6">
        <div className="space-y-1">
          <h1 className="text-3xl font-semibold tracking-tight">Lore books</h1>
          <p className="text-sm text-muted-foreground">
            Every lore book you own. Most people attach lore from a character instead — open a
            character and use its <span className="font-medium">Lore</span> section.
          </p>
        </div>
        <Link href="/lorebooks/new">
          <Button>+ New lore book</Button>
        </Link>
      </header>

      <LorebookBindingPaths className="mb-6" />

      {lorebooks.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">
            No lore books yet. The easiest way to start is from a character — open one and attach
            lore there. You can also create a standalone book here.
          </p>
          <Link href="/lorebooks/new">
            <Button>+ Create a lore book</Button>
          </Link>
        </div>
      ) : (
        <ul className="space-y-4">
          {lorebooks.map((book) => {
            const charNames = book.characterIds.map((id) => charName.get(id) ?? "Unknown");
            const personaNames = personasFor(book);
            return (
              <li key={book.id}>
                <Card>
                  <CardHeader>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1.5">
                        <CardTitle className="truncate">{book.name}</CardTitle>
                        {/* Relationship first — chips for each way this book fires. */}
                        <div className="flex flex-wrap gap-1.5 text-xs">
                          {book.globallyEnabled ? (
                            <Chip tone="emerald">🌐 Global · every chat</Chip>
                          ) : null}
                          {charNames.length ? (
                            <Chip tone="sky">👤 {charNames.join(", ")}</Chip>
                          ) : null}
                          {personaNames.length ? (
                            <Chip tone="neutral">
                              🎭 Persona: {personaNames.join(", ")}
                            </Chip>
                          ) : null}
                          {!book.globallyEnabled && !charNames.length && !personaNames.length ? (
                            <Chip tone="muted">Unlinked · won&apos;t inject until attached</Chip>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {book.entries.length} {book.entries.length === 1 ? "entry" : "entries"}
                        </p>
                      </div>
                      <LorebookListActions
                        id={book.id}
                        {...(book.shortId ? { editRef: book.shortId } : {})}
                      />
                    </div>
                  </CardHeader>
                  {book.description ? (
                    <CardContent>
                      <p className="text-sm text-muted-foreground">{book.description}</p>
                    </CardContent>
                  ) : null}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

// ponytail: a hue-keyed DECORATIVE palette, deliberately left on Tailwind colours
// by the token sweep — `tone="emerald"` names a colour, not a meaning, so wiring
// one entry to --success would make the map lie (same call as the /admin/analytics
// chart series). Becomes tokens the day these chips get semantic names.
// No `violet` entry on purpose: the design pack reserves violet for remix + the
// AI wand, so the persona chip that used it is neutral now (owner's call, step 2).
const TONES: Record<string, string> = {
  emerald: "bg-emerald-500/15 text-emerald-300",
  sky: "bg-sky-500/15 text-sky-300",
  neutral: "bg-secondary text-foreground",
  muted: "bg-muted text-muted-foreground",
};

function Chip({ tone, children }: { tone: keyof typeof TONES | string; children: React.ReactNode }) {
  return (
    <span className={`rounded-full px-2 py-0.5 ${TONES[tone] ?? TONES.muted}`}>{children}</span>
  );
}
