"use client";

// INTERIM Cast view (design §05b is slice 6's 4-column grid). Same deal as the
// build panel: the URL (`?idea=<ref>&view=cast`) and the read are what survive —
// this renders the idea's cast honestly and nothing more, so "open cast" on the
// shelf is a true door today.
//
// The cast is a GROUP BY over the builds, so names and portraits always come
// from the character card; a member is chattable the moment its Voice lands,
// which is exactly what `status === "ready"` means here.

import Link from "next/link";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { Button } from "@/components/ui/button";
import { chatUrl } from "@/lib/app-urls";
import { imagePath } from "@/lib/images/urls";
import { creatorIdeaDetailWireSchema } from "@/lib/characters/creator-schema";
import { creatorIdeaKey } from "./creator-states";

const POLL_MS = 3_000;

export function CreatorCast({ ideaRef }: { ideaRef: string }) {
  const { data, error } = useApiQuery(creatorIdeaKey(ideaRef), creatorIdeaDetailWireSchema, {
    revalidateOnFocus: false,
    // Something is still being written into this cast — follow it.
    refreshInterval: (latest) =>
      latest?.idea.dealing || latest?.cast.some((m) => m.status === "draft") ? POLL_MS : 0,
  });

  if (!data) {
    return error ? (
      <p role="alert" className="text-sm text-muted-foreground">
        Couldn&rsquo;t load this cast — nothing was lost.{" "}
        <Link href="/characters/new" className="text-primary hover:underline">
          Back to your ideas
        </Link>
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">Loading…</p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-xl font-bold tracking-tight">
          Your cast · {data.idea.castCount}
        </h1>
        <span className="font-mono text-[11px] text-muted-foreground">
          {data.idea.text ? <>&ldquo;{data.idea.text}&rdquo;</> : <em>pure inspiration — no words</em>}{" "}
          <Link
            href={`/characters/new?idea=${encodeURIComponent(ideaRef)}`}
            className="underline decoration-border underline-offset-[3px] hover:text-foreground"
          >
            back to suggestions
          </Link>
        </span>
      </div>

      {data.cast.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nobody is built from this idea yet — pick a suggestion to start one.
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {data.cast.map((member) => (
            <li
              key={member.characterRef}
              className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5"
            >
              {member.avatarHash ? (
                // eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route
                <img
                  src={imagePath(member.avatarHash)}
                  alt=""
                  className="size-10 shrink-0 rounded-lg object-cover"
                />
              ) : (
                <span aria-hidden className="size-10 shrink-0 rounded-lg border border-dashed" />
              )}
              <span className="min-w-32 flex-1 text-sm font-semibold">{member.name}</span>
              {member.status === "ready" ? (
                <Link href={chatUrl(member.characterRef)} className="shrink-0">
                  <Button type="button" size="sm">
                    Chat →
                  </Button>
                </Link>
              ) : (
                <Link
                  href={`/characters/new?build=${encodeURIComponent(member.characterRef)}`}
                  className="shrink-0 rounded-lg border px-3 py-1.5 font-mono text-[11px] text-warning transition-colors hover:bg-accent pointer-coarse:min-h-11"
                >
                  ⏳ still building
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
