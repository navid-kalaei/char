import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";
import { livePublishedBySource } from "@/lib/community/published-personas";
import { upstreamOffersFor } from "@/lib/community/persona-copies";
import { personaUrl } from "@/lib/community/urls";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { PersonaListActions } from "./persona-list-actions";
import { UpstreamOffer } from "./upstream-offer";

export const dynamic = "force-dynamic";

export default async function PersonasPage() {
  const userId = await requireUserId();
  const [{ personas, activeId, defaultId }, publishedBySource, upstreamOffers] = await Promise.all([
    listPersonas(userId),
    livePublishedBySource(userId),
    // §10.4: copies whose source published a newer version. Offered here, never
    // pushed — nothing about the copy changes until the user picks.
    upstreamOffersFor(userId),
  ]);

  return (
    <main className="container mx-auto max-w-list py-10">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b pb-6">
        <div className="space-y-1">
          <h1 className="text-3xl font-semibold tracking-tight">Your personas</h1>
          <p className="text-sm text-muted-foreground">
            Personas describe who <em>you</em> are in the conversation. Switch personas
            to change how every character addresses you.
          </p>
        </div>
        <Link href="/personas/new">
          <Button>+ New persona</Button>
        </Link>
      </header>

      {personas.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">
            No personas yet. Create one and it'll be used as your identity in every chat.
          </p>
          <Link href="/personas/new">
            <Button>+ Create your first persona</Button>
          </Link>
        </div>
      ) : (
        <ul className="space-y-4">
          {personas.map((p) => {
            const isActive = p.id === activeId;
            const isDefault = p.id === defaultId;
            const published = publishedBySource.get(p.id) ?? null;
            const offer = upstreamOffers.get(p.id) ?? null;
            return (
              <li key={p.id}>
                <Card>
                  <CardHeader className="flex flex-row items-start gap-4">
                    <Avatar className="h-14 w-14">
                      {p.avatarPath ? (
                        <AvatarImage src={p.avatarPath} alt={p.name} />
                      ) : null}
                      <AvatarFallback>
                        {p.name.slice(0, 2).toUpperCase() || "?"}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 flex-1">
                      <CardTitle className="flex flex-wrap items-center gap-2">
                        <span className="truncate">{p.name}</span>
                        {isActive ? (
                          <span className="rounded-full bg-success/15 px-2 py-0.5 text-xs font-medium text-success">
                            active
                          </span>
                        ) : null}
                        {isDefault ? (
                          <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-xs font-medium text-sky-300">
                            default
                          </span>
                        ) : null}
                        {published ? (
                          <Link
                            href={personaUrl(published.publicId, p.name)}
                            // Blue, not violet: the pack reserves violet for remix
                            // + the AI wand, and names "Published" badges as one of
                            // primary blue's jobs (README §Color semantics).
                            className="rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary hover:underline"
                          >
                            published · v{published.currentSeq}
                          </Link>
                        ) : null}
                        {offer ? (
                          <UpstreamOffer
                            personaId={p.id}
                            basedOnSeq={offer.basedOnSeq}
                            currentSeq={offer.currentSeq}
                            edited={offer.edited}
                            changes={offer.changes}
                          />
                        ) : null}
                      </CardTitle>
                      {p.title ? (
                        <CardDescription>{p.title}</CardDescription>
                      ) : null}
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
                      {p.description || (
                        <span className="italic">No description.</span>
                      )}
                    </p>
                    <PersonaListActions
                      id={p.id}
                      {...(p.shortId ? { editRef: p.shortId } : {})}
                      isActive={isActive}
                      isDefault={isDefault}
                      isPublished={published !== null}
                    />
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
