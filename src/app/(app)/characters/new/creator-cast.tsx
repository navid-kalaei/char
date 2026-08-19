"use client";

// THE CAST — /characters/ideas/[ideaRef]/cast: the idea's whole cast on one
// page, and the creator's FINISH LINE. Every member is one full-width card
// that GROWS IN PLACE: a writing member shows its portrait slot, stage strip
// and a door to its sheet; the moment its build lands the same card becomes
// the full Ready card (portrait picking, first message, Start chat, publish).
//
// The page rules this component obeys (the creator rework's state law):
//   • Page = f(URL), never f(status). A cast of 1 and a cast of 8 are the same
//     page; nothing here navigates on a poll — cards change, the page never
//     does.
//   • Every member polls its OWN detail (use-build-sheet) — on this page every
//     member is visibly being watched, so every poll stamping `watched_at`
//     (suppressing the build_ready notification) is exactly right. The N hooks
//     share one SWR key for the idea read, so that stays one request.
//
// The dashed cell at the end deals more suggestions through `dealIdea`, the
// same money path Spark's shelf row uses — one implementation, one balance
// gate.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { BuildStageStrip, buildStageWord } from "@/components/creator/build-stage-strip";
import { castMemberUrl, creatorIdeaUrl } from "@/lib/app-urls";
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
import { BuildReady } from "./build-ready";
import { useBuildSheet } from "./use-build-sheet";

const POLL_MS = 3_000;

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

export function CreatorCast({
  ideaRef,
  viewer,
}: {
  ideaRef: string;
  /** Server-resolved facts about who is looking, for the Ready cards:
   *  `name`/`handle` attribute the publish side door, `personaName`
   *  substitutes {{user}} in the first message. */
  viewer: { name: string; handle: string | null; personaName: string };
}) {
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
    // early and froze the card on "⏳ portrait…" until a manual reload.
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
      // The new cards land on the idea page — that is where picking (and the
      // priced Build bar) lives; this page only shows what was already built.
      router.push(creatorIdeaUrl(ideaRef));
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
        <Link href={creatorIdeaUrl(ideaRef)} className="text-primary hover:underline">
          Back to the idea
        </Link>
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">Loading…</p>
    );
  }

  // Build order (the wire's order): the cast fills top-down in the order the
  // user picked, and a card keeps its slot forever — landing changes what a
  // card SHOWS, never where it sits.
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
            href={creatorIdeaUrl(ideaRef)}
            className="underline decoration-border underline-offset-[3px] hover:text-foreground"
          >
            back to the idea
          </Link>
        </span>
      </div>

      {data.cast.map((member) => (
        <CastMemberCard
          key={member.memberRef}
          ideaRef={ideaRef}
          member={member}
          viewer={viewer}
        />
      ))}

      <MoreSuggestionsCard estimate={data.estimate} busy={busy} onDeal={() => void dealMore()} />

      {notice ? (
        <CreatorNoticeView
          notice={notice}
          onRetry={() => void dealMore()}
          onDismiss={() => setNotice(null)}
        />
      ) : null}
    </div>
  );
}

/**
 * One member's card — the grow-in-place cell. Its own `useBuildSheet` drives
 * it (detail poll + portrait machinery), so a landing member upgrades to the
 * full Ready card right here, with working portrait picking and "↻ 2 more" —
 * no navigation, no layout swap of the PAGE.
 */
function CastMemberCard({
  ideaRef,
  member,
  viewer,
}: {
  ideaRef: string;
  member: CreatorCastMemberWire;
  viewer: { name: string; handle: string | null; personaName: string };
}) {
  const router = useRouter();
  const sheet = useBuildSheet(ideaRef, member.memberRef);
  const detail = sheet.detail;
  const sheetHref = castMemberUrl(ideaRef, member.memberRef);

  if (!detail) {
    // "Couldn't load" is its own state, never a silently missing member. Until
    // the detail lands, the idea read's copy of the member fills the card.
    return (
      <div className="rounded-2xl border bg-card p-5 shadow-lg sm:p-7">
        {sheet.detailError ? (
          <p role="alert" className="text-sm text-muted-foreground">
            Couldn&rsquo;t load this member —{" "}
            <Link href={sheetHref} className="text-primary hover:underline">
              open their sheet directly
            </Link>
          </p>
        ) : (
          <WritingMemberBody member={member} sheetHref={sheetHref} />
        )}
      </div>
    );
  }

  return (
    <div className="rounded-2xl border bg-card p-5 shadow-lg sm:p-7">
      {detail.status === "ready" ? (
        <BuildReady
          detail={detail}
          viewer={viewer}
          images={sheet.images}
          orderingPortraits={sheet.orderingPortraits}
          onOrderPortraits={sheet.orderPortraits}
          onChoosePortrait={sheet.chooseAvatar}
          notice={
            sheet.notice?.section === "portrait" ? (
              <CreatorNoticeView
                notice={sheet.notice.body}
                onRetry={sheet.notice.retry}
                onDismiss={sheet.dismissNotice}
              />
            ) : null
          }
          // The workbench is the member's own page — a real navigation, so the
          // browser's back button returns here.
          onChangePortrait={() => router.push(sheetHref)}
        />
      ) : (
        <WritingMemberBody
          member={{
            ...member,
            // The polled detail is fresher than the idea read's copy.
            name: detail.character.name,
            hook: detail.character.hook,
            avatarPath: detail.character.avatarUrl,
            avatarHash: detail.character.avatarHash,
            sections: detail.sections,
            charge: detail.charge,
          }}
          sheetHref={sheetHref}
        />
      )}
    </div>
  );
}

/** A member still being written: portrait slot + stage strip + the door to its
 *  sheet (edit ✎, reroll ↻ and retry live THERE — this card only watches). */
function WritingMemberBody({
  member,
  sheetHref,
}: {
  member: CreatorCastMemberWire;
  sheetHref: string;
}) {
  const writing = buildIsWriting(member.sections, member.charge);
  const word = buildStageWord(member.sections);
  const failed = Object.values(member.sections).some((s) => s?.state === "failed");
  const portraitFailed = member.sections.portrait?.state === "failed";
  const name = member.name || "New character";
  return (
    <div className="flex flex-row gap-4 sm:gap-6">
      <div className="w-1/3 max-w-[200px] flex-none sm:w-1/4">
        {member.avatarPath ? (
          // eslint-disable-next-line @next/next/no-img-element -- /api/avatar/<cardId> is a withUser-gated route
          <img
            src={member.avatarPath}
            alt=""
            className="aspect-[3/4] w-full rounded-[11px] border object-cover object-top"
          />
        ) : (
          <div
            className={cn(
              "flex aspect-[3/4] w-full items-center justify-center rounded-[11px] border-[1.5px] border-dashed",
              portraitFailed
                ? "border-destructive/40 bg-destructive/[0.06]"
                : "bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)]",
            )}
          >
            <span
              className={cn(
                "flex flex-col items-center gap-2 px-2 text-center text-[12px] font-medium leading-snug",
                portraitFailed ? "text-destructive" : "text-warning",
              )}
            >
              {writing && word ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  Writing {word}…
                </>
              ) : portraitFailed ? (
                "! portrait failed"
              ) : (
                "· draft"
              )}
            </span>
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div className="flex flex-col gap-1">
          <span className="truncate text-[19px] font-bold leading-tight">{name}</span>
          {member.hook ? (
            <span className="line-clamp-2 text-[12px] italic leading-snug text-muted-foreground">
              {member.hook}
            </span>
          ) : null}
        </div>
        <BuildStageStrip sections={member.sections} caption={writing} />
        {writing ? null : (
          <span className="text-[12px] leading-snug text-muted-foreground">
            {failed
              ? "A section couldn't be written — the sheet has the retry."
              : "Draft — open the sheet to finish it."}
          </span>
        )}
        <div className="mt-auto pt-1">
          <Link
            href={sheetHref}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-[10px] border px-3.5 py-2 text-[12.5px] font-medium transition-colors pointer-coarse:min-h-11",
              failed
                ? "border-destructive/40 bg-destructive/[0.06] text-destructive hover:bg-destructive/10"
                : "bg-background/40 text-foreground/80 hover:bg-muted/60 hover:text-foreground",
            )}
          >
            {failed ? "! open the sheet — retry" : "open the sheet — watch & edit →"}
          </Link>
        </div>
      </div>
    </div>
  );
}

/** The dashed violet "＋ more suggestions on this idea" cell. Free to LOOK —
 *  the ✦ price only appears once a card is picked, on the idea page's Build
 *  bar. */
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
        "flex flex-col items-center justify-center gap-2 rounded-2xl border-[1.5px] border-dashed border-remix/45 bg-remix/[0.06] p-5 text-center transition-colors",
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
