import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { listLorebooks } from "@/lib/lorebooks";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LorebookListActions } from "./list-actions";

export const dynamic = "force-dynamic";

export default async function LorebooksPage() {
  const userId = await requireUserId();
  const lorebooks = await listLorebooks(userId);

  return (
    <main className="container mx-auto max-w-4xl py-10">
      <div className="mb-6">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
      </div>

      <header className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b pb-6">
        <div className="space-y-1">
          <h1 className="text-3xl font-semibold tracking-tight">Lorebooks</h1>
          <p className="text-sm text-muted-foreground">
            World info — entries that get injected into the prompt when their
            keywords appear in recent messages (or always, if marked constant).
          </p>
        </div>
        <Link href="/lorebooks/new">
          <Button>+ New lorebook</Button>
        </Link>
      </header>

      {lorebooks.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">
            No lorebooks yet. Lorebooks hold world info entries that get fed to
            the model contextually.
          </p>
          <Link href="/lorebooks/new">
            <Button>+ Create your first lorebook</Button>
          </Link>
        </div>
      ) : (
        <ul className="space-y-4">
          {lorebooks.map((book) => (
            <li key={book.id}>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <CardTitle className="flex flex-wrap items-center gap-2">
                        <span className="truncate">{book.name}</span>
                        {book.globallyEnabled ? (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">
                            global
                          </span>
                        ) : null}
                      </CardTitle>
                      <CardDescription>
                        {book.entries.length} entry{book.entries.length === 1 ? "" : "ies"}
                        {book.characterIds.length
                          ? ` · attached to ${book.characterIds.length} character${book.characterIds.length === 1 ? "" : "s"}`
                          : ""}
                      </CardDescription>
                    </div>
                    <LorebookListActions id={book.id} />
                  </div>
                </CardHeader>
                {book.description ? (
                  <CardContent>
                    <p className="text-sm text-muted-foreground">{book.description}</p>
                  </CardContent>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
