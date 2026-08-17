"use client";

// THE CAST (design §05b) — "every character from one idea, one tap to chat".
// The lazy path: never open a sheet, watch the grid fill and tap Chat.
//
// Three things the annotations make load-bearing here:
//   • Chat is the card's ONLY strong action (the one blue). Edit/reroll live one
//     tap deeper — the card BODY opens its Build sheet, and the lazy 90% never
//     find them. So the body is a stretched link and Chat sits above it.
//   • A card is tappable the moment its Voice lands (`status === "ready"`); the
//     portrait finishes in the background and never gates anything.
//   • Grid ⇄ tabs are two zoom levels of the SAME state — this is a group-by
//     over the idea's builds, not a second store. 5+ parallel builds land here
//     directly (the sheet caps its tab strip at 4).
//
// The last cell deals more suggestions through `dealIdea`, the same money path
// Spark's shelf row uses — one implementation, so one balance gate.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { Button } from "@/components/ui/button";
import { BuildStageStrip, buildStageWord } from "@/components/creator/build-stage-strip";
import { chatUrl } from "@/lib/app-urls";
import { cn } from "@/lib/utils";
import {
  buildHasWorkPending,
  buildIsWriting,
  creatorIdeaDetailWireSchema,
  type CreatorCastMemberWire,
  type CreatorDealEstimateWire,
} from "@/lib/characters/creator-schema";
import {
  CreatorNoticeView,
  Price,
  creatorIdeaKey,
  creatorNotice,
  dealIdea,
  type CreatorNotice,
} from "./creator-states";

const POLL_MS = 3_000;

/** `/characters/new?build=<ref>` — the cell's body destination (its Build sheet). */
export function buildSheetHref(characterRef: string): string {
  return `/characters/new?build=${encodeURIComponent(characterRef)}`;
}

/** The idea, short enough to sit INSIDE the headline ("Your «a melancholy
 *  lighthouse keeper…» cast · 3"). The design writes a one-word label there
 *  ("your lighthouse cast"), which would need a keyword extractor and a
 *  guess at what the idea is "about"; a verbatim head is honest, needs no
 *  model, and the full sentence is right underneath either way. Cuts on a word
 *  boundary so the head never ends mid-word. */
export function castLabel(text: string, max = 34): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const head = trimmed.slice(0, max);
  const lastSpace = head.lastIndexOf(" ");
  return `${(lastSpace > max / 2 ? head.slice(0, lastSpace) : head).trimEnd()}…`;
}

export function CreatorCast({ ideaRef }: { ideaRef: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<CreatorNotice | null>(null);

  // Rule 12: the deal this screen starts dies with the screen.
  const aborts = useRef(new Set<AbortController>());
  useEffect(() => {
    const set = aborts.current;
    return () => set.forEach((c) => c.abort());
  }, []);

  const { data, error } = useApiQuery(creatorIdeaKey(ideaRef), creatorIdeaDetailWireSchema, {
    revalidateOnFocus: false,
    // Something is still being written into this cast — follow it. `status`
    // alone is NOT that question: a build flips `ready` when Voice lands and
    // its portrait renders after, so polling on `draft` stopped one render
    // early and froze the cell on "⏳ portrait…" until a manual reload.
    refreshInterval: (latest) =>
      latest?.idea.dealing ||
      latest?.cast.some((m) => buildHasWorkPending(m.sections, m.charge))
        ? POLL_MS
        : 0,
  });

  const dealMore = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const controller = new AbortController();
    aborts.current.add(controller);
    try {
      await dealIdea(ideaRef, controller.signal);
      // The new cards land on Suggestions — that is where picking (and the
      // priced Build bar) lives; this grid only shows what was already built.
      router.push(`/characters/new?idea=${encodeURIComponent(ideaRef)}`);
    } catch (err) {
      setNotice(
        creatorNotice(err, {
          count: 1,
          priceMicro: data?.estimate.priceMicro ?? 0,
          noun: "suggestion",
        }),
      );
    } finally {
      aborts.current.delete(controller);
      setBusy(false);
    }
  }, [busy, data?.estimate.priceMicro, ideaRef, router]);

  if (!data) {
    // "Couldn't load" is its own state, never an empty cast (fragility rule 13).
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
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-bold tracking-tight">
          {data.idea.text ? (
            <>
              Your <span className="font-normal">&laquo;{castLabel(data.idea.text)}&raquo;</span> cast
            </>
          ) : (
            "Your cast"
          )}{" "}
          · {data.idea.castCount}
        </h1>
        <span className="font-mono text-[11px] text-muted-foreground">
          {data.idea.text ? (
            <>from &ldquo;{data.idea.text}&rdquo;</>
          ) : (
            <em>from pure inspiration — no words</em>
          )}{" "}
          ·{" "}
          <Link
            href={`/characters/new?idea=${encodeURIComponent(ideaRef)}`}
            className="underline decoration-border underline-offset-[3px] hover:text-foreground"
          >
            back to suggestions
          </Link>
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {data.cast.map((member) => (
          <CastCard key={member.characterRef} member={member} />
        ))}
        <MoreSuggestionsCard estimate={data.estimate} busy={busy} onDeal={() => void dealMore()} />
      </div>

      {notice ? (
        <CreatorNoticeView
          notice={notice}
          onRetry={() => void dealMore()}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      <span className="font-mono text-[10px] leading-relaxed text-muted-foreground">
        a card is tappable the moment its Voice lands — the portrait finishes in the background ·
        a finished card goes straight into chat · one still building opens its Build sheet
        (edit/reroll)
      </span>
    </div>
  );
}

/**
 * One cast cell. Ready = portrait + name + hook + the one blue Chat →; still
 * building = a dashed slot carrying the stage word, the ✓✓⏳·· strip and a
 * disabled button that is STATE, not a dead control.
 *
 * Exported because §05's Ready screen shows this same cell in its cast strip —
 * "same card states in My characters, across all ideas" only holds if there is
 * one card.
 */
export function CastCard({ member }: { member: CreatorCastMemberWire }) {
  const ready = member.status === "ready";
  const writing = buildIsWriting(member.sections, member.charge);
  const word = buildStageWord(member.sections);
  const portraitFailed = member.sections.portrait?.state === "failed";
  const name = member.name || "New character";
  return (
    <div className="relative flex flex-col gap-2 rounded-xl border bg-card p-2.5">
      {/* The card BODY is a stretched link so the biggest surface is never a
          dead tap, with the Chat button layered above it (a <button> inside an
          <a> would be invalid markup as well as a swallowed tap).
          Its DESTINATION follows the card's own state: a finished card goes
          where its one blue action goes — into chat. It used to always open the
          build sheet, which on §05's Ready strip meant tapping a finished
          sibling merely swapped which character was the hero and which was in
          the strip. That reads as "I tapped the picture and nothing happened".
          Still building → the sheet, which is the only useful place to be. */}
      <Link
        href={ready ? chatUrl(member.characterRef) : buildSheetHref(member.characterRef)}
        className="absolute inset-0 z-0 rounded-xl focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="sr-only">
          {ready ? `Chat with ${name}` : `Open ${name}’s build sheet`}
        </span>
      </Link>

      {member.avatarPath ? (
        // eslint-disable-next-line @next/next/no-img-element -- /api/avatar/<cardId> is a withUser-gated route
        <img
          src={member.avatarPath}
          alt=""
          className="aspect-[3/4] w-full rounded-[9px] border object-cover object-top"
        />
      ) : (
        <div
          className={cn(
            "flex aspect-[3/4] w-full items-center justify-center rounded-[9px] border-[1.5px] border-dashed",
            portraitFailed
              ? "border-destructive/40 bg-destructive/[0.06]"
              : "bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)]",
          )}
        >
          {/* A failed render is its own state — without this branch a refused
              portrait sat on "⏳ portrait…" forever, promising an image that
              was never coming. */}
          <span
            className={cn(
              "px-2 text-center font-mono text-[9.5px]",
              portraitFailed ? "text-destructive" : "text-warning",
            )}
          >
            {writing && word
              ? `⏳ ${word}…`
              : portraitFailed
                ? "! portrait"
                : ready
                  ? "⏳ portrait…"
                  : "· draft"}
          </span>
        </div>
      )}

      <span className="truncate text-[13.5px] font-bold">{name}</span>
      {member.hook ? (
        <span className="line-clamp-2 text-[10.5px] italic leading-snug text-muted-foreground">
          {member.hook}
        </span>
      ) : null}
      {!ready ? <BuildStageStrip sections={member.sections} /> : null}

      <div className="relative z-10 mt-auto pt-1">
        {ready ? (
          <Link href={chatUrl(member.characterRef)} className="block">
            <Button type="button" size="sm" className="w-full text-xs font-semibold">
              Chat →
            </Button>
          </Link>
        ) : (
          <span className="block rounded-[9px] border bg-muted/40 py-2 text-center text-xs font-semibold text-muted-foreground">
            {writing ? "still building…" : "draft — open to finish"}
          </span>
        )}
      </div>
    </div>
  );
}

/** The dashed violet "＋ more suggestions on this idea" cell. Free to LOOK —
 *  the ✦ price only appears once a card is picked, on Suggestions' Build bar. */
function MoreSuggestionsCard({
  estimate,
  busy,
  onDeal,
}: {
  estimate: CreatorDealEstimateWire;
  busy: boolean;
  onDeal: () => void;
}) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onDeal}
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-xl border-[1.5px] border-dashed border-remix/45 bg-remix/[0.06] p-3 text-center transition-colors",
        busy ? "opacity-60" : "hover:bg-remix/10",
      )}
    >
      <span className="text-[22px] leading-none text-remix" aria-hidden>
        ＋
      </span>
      <span className="text-[12.5px] font-semibold leading-tight">
        {busy ? "dealing…" : "more suggestions on this idea"}
      </span>
      <span className="font-mono text-[10px] text-success">free to look</span>
      <span className="font-mono text-[9.5px] leading-relaxed text-muted-foreground">
        deduped against your cast · pick who gets built (
        <Price micro={estimate.buildPriceMicro} /> each)
      </span>
    </button>
  );
}
