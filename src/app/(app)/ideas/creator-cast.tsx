"use client";

// THE CAST — /ideas/[ideaRef]/cast: the idea's whole cast on one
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
import { ArrowLeft, Loader2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  BuildStageStrip,
  buildRunningPhrase,
  buildStageWord,
} from "@/components/creator/build-stage-strip";
import { IDEA_NEW_PATH, castMemberUrl, creatorIdeaUrl } from "@/lib/app-urls";
import { cn } from "@/lib/utils";
import {
  CREATOR_BUILD_SECTIONS,
  buildHasWorkPending,
  buildIsWriting,
  creatorIdeaDetailWireSchema,
  type CreatorBuildSection,
  type CreatorBuildSections,
  type CreatorCastMemberWire,
  type CreatorChargeState,
  type CreatorDealEstimateWire,
} from "@/lib/characters/creator-schema";
import {
  CreatorNoticeView,
  creatorIdeaKey,
  creatorNotice,
  dealIdea,
  type CreatorNotice,
  requiredMicroOf,
} from "./creator-states";
import { usdFromMicro } from "@/components/images/price";
import { SectionFailed } from "./build-section-card";
import { BuildReady } from "./build-ready";
import { useBuildSheet } from "./use-build-sheet";
import {
  CAST_CARD,
  CastPageSkeleton,
  PORTRAIT_SLOW_MS,
  PaintingPortrait,
  ReadyCardSkeleton,
  SLOW_SENTENCE,
  useElapsedPast,
} from "./portrait-painting";

const POLL_MS = 3_000;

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
          priceMicro: requiredMicroOf(err, data?.estimate.priceMicro ?? 0),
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
        Couldn’t load this cast — nothing was lost.{" "}
        <Link href={IDEA_NEW_PATH} className="text-primary hover:underline">
          New idea
        </Link>
      </p>
    ) : (
      <CastPageSkeleton />
    );
  }

  // Build order (the wire's order): the cast fills top-down in the order the
  // user picked, and a card keeps its slot forever — landing changes what a
  // card SHOWS, never where it sits.
  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-2">
        <Link
          href={IDEA_NEW_PATH}
          className="group -ml-1 inline-flex items-center gap-1.5 self-start rounded-md px-1 py-1 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11"
        >
          <ArrowLeft
            className="size-3.5 transition-transform group-hover:-translate-x-0.5"
            aria-hidden
          />
          New idea
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
          <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1">
            <h1 className="text-[26px] font-bold leading-tight tracking-tight">
              Your cast{" "}
              <span className="font-normal tabular-nums text-muted-foreground">
                · {data.idea.castCount}
              </span>
            </h1>
            <span
              title={data.idea.text || undefined}
              className="ph-no-capture line-clamp-2 text-pretty text-sm leading-relaxed text-muted-foreground"
            >
              {data.idea.text ? (
                <>from “{data.idea.text}”</>
              ) : (
                <em>from pure inspiration — no words</em>
              )}
            </span>
          </div>
          <MoreSuggestionsCard estimate={data.estimate} busy={busy} onDeal={() => void dealMore()} />
        </div>
      </header>

      {data.cast.map((member) => (
        <CastMemberCard
          key={member.memberRef}
          ideaRef={ideaRef}
          member={member}
          viewer={viewer}
        />
      ))}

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
  const sheet = useBuildSheet(ideaRef, member.memberRef);
  const detail = sheet.detail;
  const sheetHref = castMemberUrl(ideaRef, member.memberRef);

  if (!detail) {
    // "Couldn't load" is its own state, never a silently missing member. Until
    // the detail lands, the idea read's copy of the member fills the card.
    return (
      <div className={CAST_CARD}>
        {sheet.detailError ? (
          <p role="alert" className="text-sm text-muted-foreground">
            Couldn’t load {member.name || "this member"} —{" "}
            <Link href={sheetHref} className="text-primary hover:underline">
              open their sheet directly
            </Link>
          </p>
        ) : (
          <>
            <CardFailure
              sections={member.sections}
              charge={member.charge}
              busySection={sheet.busySection}
              onRetry={sheet.retrySection}
            />
            {/* A ready member keeps the Ready silhouette on its way in — never
                the draft body for a round trip (audit §3.5). */}
            {member.status === "ready" ? (
              <ReadyCardSkeleton name={member.name} avatarPath={member.avatarPath} />
            ) : (
              <WritingMemberBody member={member} sheetHref={sheetHref} />
            )}
          </>
        )}
      </div>
    );
  }

  const noticeView = sheet.notice ? (
    <CreatorNoticeView
      notice={sheet.notice.body}
      onRetry={sheet.notice.retry}
      onDismiss={sheet.dismissNotice}
    />
  ) : null;
  // A card with a failure says every refusal in its failure slot; otherwise a
  // Ready card keeps portrait refusals ("↻ 2 more") beside the portrait, and a
  // draft card says them under its body.
  const failing = CREATOR_BUILD_SECTIONS.some((k) => detail.sections[k]?.state === "failed");

  return (
    <div className={CAST_CARD}>
      {/* ONE failure slot for both card bodies (audit B4) — above the body, so
          it reads the same on a draft and a ready card, avatar or not. */}
      <CardFailure
        sections={detail.sections}
        charge={detail.charge}
        busySection={sheet.busySection}
        onRetry={sheet.retrySection}
        notice={failing ? noticeView : null}
      />
      {detail.status === "ready" ? (
        <BuildReady
          detail={detail}
          viewer={viewer}
          images={sheet.images}
          imagesError={sheet.imagesError != null}
          orderingPortraits={sheet.orderingPortraits}
          onOrderPortraits={sheet.orderPortraits}
          onChoosePortrait={sheet.chooseAvatar}
          notice={!failing && sheet.notice?.section === "portrait" ? noticeView : null}
          // The workbench is the member's own page — a real link.
          sheetHref={sheetHref}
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
      {noticeView && !failing && detail.status !== "ready" ? (
        <div className="mt-3">{noticeView}</div>
      ) : null}
    </div>
  );
}

/**
 * The card's ONE failure slot (audit B4/B7): the first failed section —
 * portrait included — as the shared `SectionFailed` block with the one
 * in-place retry, or the "couldn't read this build" state when the section map
 * itself is unreadable (its own state, rule 13 — never the draft costume).
 */
function CardFailure({
  sections,
  charge,
  busySection,
  onRetry,
  notice,
}: {
  sections: CreatorBuildSections;
  charge: CreatorChargeState | null;
  busySection: string | null;
  onRetry: (section: CreatorBuildSection) => void;
  /** A refused retry (409/402/429) — said right under the block that sent it,
   *  full width, never in the portrait column (§3.10). */
  notice?: React.ReactNode;
}) {
  if (sections.unreadable) {
    return (
      <p role="alert" className={cn(FAILURE_SLOT, "text-[12.5px] text-destructive")}>
        Couldn’t read this build.{" "}
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="font-medium text-primary underline-offset-2 hover:underline pointer-coarse:min-h-11"
        >
          Reload
        </button>
      </p>
    );
  }
  // The KEY, not just "is anything failed" — `retrySection` needs it, and only
  // a `failed` section is retryable (a `pending` one 400s `invalid_section`).
  const failed = CREATOR_BUILD_SECTIONS.find((k) => sections[k]?.state === "failed");
  if (!failed) return null;
  return (
    <div className={FAILURE_SLOT}>
      <SectionFailed
        section={failed}
        error={sections[failed]?.error}
        charge={charge}
        onRetry={() => onRetry(failed)}
        busy={busySection === failed}
      />
      {notice ? <div className="mt-3">{notice}</div> : null}
    </div>
  );
}

const FAILURE_SLOT = "mb-4 rounded-[11px] border bg-background/40 px-3.5 py-3";

/** A member's draft body: portrait slot + stage strip + the door to its sheet
 *  (edit ✎ and reroll ↻ live THERE; the failure slot above carries retry). */
function WritingMemberBody({
  member,
  sheetHref,
}: {
  member: CreatorCastMemberWire;
  sheetHref: string;
}) {
  const writing = buildIsWriting(member.sections, member.charge);
  const word = buildRunningPhrase(member.sections) ?? buildStageWord(member.sections);
  const failed = CREATOR_BUILD_SECTIONS.some((k) => member.sections[k]?.state === "failed");
  // Failed or unreadable: the failure slot speaks; this body stays neutral.
  const stuck = failed || member.sections.unreadable === true;
  // Every text section landed, only the portrait is still coming: the
  // character is WRITTEN and readable on its sheet — not a draft (audit §3.4).
  // A draft can't be chatted with (no characterRef until ready), so the slow
  // sentence offers only the sheet.
  const painting = !writing && !stuck && buildHasWorkPending(member.sections, member.charge);
  const portraitSince = member.sections.portrait?.at;
  const slow = useElapsedPast(painting ? portraitSince : undefined, PORTRAIT_SLOW_MS);
  const name = member.name || "New character";
  return (
    <div className="flex flex-row gap-4 sm:gap-6">
      <div className="w-1/3 max-w-[200px] flex-none sm:w-1/4">
        {member.avatarPath ? (
          // eslint-disable-next-line @next/next/no-img-element -- /api/avatars/<cardId> is a withUser-gated route
          <img
            src={member.avatarPath}
            alt=""
            width={300}
            height={400}
            className="aspect-[3/4] w-full rounded-[11px] border object-cover object-top"
          />
        ) : painting ? (
          <PaintingPortrait since={portraitSince} canChat={false} />
        ) : (
          <div className="flex aspect-[3/4] w-full items-center justify-center rounded-[11px] border-[1.5px] border-dashed bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)]">
            <span
              className={cn(
                "flex flex-col items-center gap-2 px-2 text-center text-[12px] font-medium leading-snug",
                writing && word ? "text-warning" : "text-muted-foreground",
              )}
            >
              {writing && word ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  Writing {word}…
                </>
              ) : stuck ? (
                "no portrait yet"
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
        {writing || stuck ? null : painting ? (
          <span role="status" className="text-[12px] leading-snug text-muted-foreground">
            {slow
              ? `${SLOW_SENTENCE} for the portrait — the character is written; read them on the sheet meanwhile.`
              : "Written — the portrait is still painting. Read them on the sheet meanwhile."}
          </span>
        ) : (
          <span className="text-[12px] leading-snug text-muted-foreground">
            Draft — open the sheet to finish it.
          </span>
        )}
        <div className="mt-auto pt-1">
          <Link
            href={sheetHref}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-[10px] border px-4 py-2 text-[13px] font-medium transition-colors pointer-coarse:min-h-11",
              // The way forward is never the destructive palette (audit §3.8).
              stuck
                ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
                : "bg-background/40 text-foreground/80 hover:bg-muted/60 hover:text-foreground",
            )}
          >
            {stuck
              ? "open the sheet →"
              : painting
                ? "read their sheet →"
                : "open the sheet — watch & edit →"}
          </Link>
        </div>
      </div>
    </div>
  );
}

/** The "more suggestions" CTA — a real button, and it lives in the HEADER row
 *  beside the cast count, not buried under N full-width member cards where a
 *  long cast puts it below the fold. Free to LOOK — the ✦ price only appears
 *  once a card is picked, on the idea page's Build bar. */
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
    <div className="flex max-w-full shrink-0 flex-col items-start gap-1.5 sm:items-end">
      <button
        type="button"
        disabled={busy}
        onClick={onDeal}
        className={cn(
          "inline-flex items-center gap-2 rounded-full border border-remix/60 bg-remix/15 px-5 py-2.5 text-sm font-semibold text-remix shadow-[0_0_0_3px_hsl(var(--remix)/0.08)] transition-[background-color,border-color,box-shadow] pointer-coarse:min-h-11",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-remix/50",
          busy ? "opacity-60" : "hover:border-remix hover:bg-remix/25 hover:shadow-[0_0_0_5px_hsl(var(--remix)/0.12)]",
        )}
      >
        {busy ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : (
          <Sparkles className="size-4" aria-hidden />
        )}
        {busy ? "Dealing…" : "More suggestions"}
      </button>
      <span className="whitespace-nowrap text-xs text-muted-foreground">
        Free to meet, {usdFromMicro(estimate.buildPriceMicro)} to bring one to life
      </span>
    </div>
  );
}
