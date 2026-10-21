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
//   • ONE poller (audit §3.11): this page's idea read (`ideaWatchApi`). It
//     carries every member's sections/charge, it is the watch heartbeat for
//     every draft under the idea (the server stamps `watched_at`, suppressing
//     build_ready — the card flipping IS the notification), and it keeps a slow
//     tick + focus revalidation when idle so a member built elsewhere appears
//     (B11). A draft card renders from that read alone; a ready card reads its
//     own detail ONCE and again only when the idea read says it moved.
//
// "More" deals through `dealIdea`, the same money path the index row and
// the idea page use — one implementation, one balance gate, one label.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, Pencil, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { buttonVariants } from "@/components/ui/button";
import { apiSend } from "@/lib/api-client";
import {
  BuildStageStrip,
  buildRunningPhrase,
  buildStageWord,
} from "@/components/creator/build-stage-strip";
import {
  IDEA_NEW_PATH,
  castMemberUrl,
  creatorIdeaSparkUrl,
  creatorIdeaUrl,
  creatorIdeasUrl,
} from "@/lib/app-urls";
import { SETTINGS_API, ideaWatchApi } from "@/lib/api-urls";
import { setActivity } from "@/lib/analytics/analytics-client";
import { refetchMoments } from "@/lib/moments/refetch";
import { cn, TOUCH_ZONE } from "@/lib/utils";
import {
  CREATOR_BUILD_SECTIONS,
  buildHasWorkPending,
  buildIsWriting,
  creatorIdeaDetailWireSchema,
  type CreatorBuildSection,
  type CreatorBuildSections,
  type CreatorCastMemberWire,
  type CreatorChargeState,
} from "@/lib/characters/creator-schema";
import {
  CreateMoreLabel,
  CreatorNoticeView,
  DealModeMenu,
  DealMoreLabel,
  Price,
  RoughPrice,
  MORE_COUNTS,
  SuggestionDeal,
  creatorNotice,
  dealIdea,
  type CreatorNotice,
  requiredMicroOf,
  IdeaSentence,
} from "./creator-states";
import { SectionFailed } from "./build-section-card";
import { BuildReady } from "./build-ready";
import { useBuildSheet } from "./use-build-sheet";
import {
  CAST_ACTION_BAR,
  CAST_ACTION_CELL,
  CAST_ARTWORK,
  CAST_ASPECT,
  CAST_BODY_CELL,
  CAST_CARD,
  CAST_GRID,
  CAST_HEADER_CELL,
  CAST_NAME,
  CAST_PORTRAIT_CELL,
  CastPageSkeleton,
  PORTRAIT_SLOW_MS,
  PaintingPortrait,
  ProseBones,
  ReadyCardSkeleton,
  SLOW_SENTENCE,
  StripBones,
  useElapsedPast,
} from "./portrait-painting";

/** While something under this idea is being written — also the watch
 *  heartbeat, so it must stay well under the server's 20 s watch window. */
const POLL_MS = 3_000;
/** Idle: slow enough to be free, fast enough that a member built in another
 *  tab shows up without a reload (B11). SWR pauses it while the tab is hidden
 *  (`refreshWhenHidden` is off) and tears it down on unmount. */
export const IDLE_POLL_MS = 15_000;

export function CreatorCast({
  ideaRef,
  viewer,
  autoBuild: savedAutoBuild,
}: {
  ideaRef: string;
  /** Server-resolved facts about who is looking, for the Ready cards:
   *  `name`/`handle` attribute the publish side door, `personaName`
   *  substitutes {{user}} in the first message. */
  viewer: { name: string; handle: string | null; personaName: string };
  /** The "More" button's remembered mode (settings `creatorAutoBuild`). */
  autoBuild: boolean;
}) {
  // What the "More" press does: deal and PICK (false) or deal and BUILD every
  // card (true). Seeded from the server-read setting, remembered as last chosen.
  const [autoBuild, setAutoBuild] = useState(savedAutoBuild);
  const chooseMode = (next: boolean) => {
    setAutoBuild(next);
    // Optimistic, like Spark's cap pill. A lost save only forgets a default —
    // every press sends its mode explicitly, so money never follows it.
    void apiSend("PUT", SETTINGS_API, { creatorAutoBuild: next }).catch(() => {});
  };
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<CreatorNotice | null>(null);
  // How many the NEXT "More" press asks for; null = the full settings cap.
  // Local on purpose — see MORE_COUNTS.
  const [count, setCount] = useState<number | null>(null);

  // Rule 12: the deal this screen starts dies with the screen.
  const aborts = useRef(new Set<AbortController>());
  useEffect(() => {
    const set = aborts.current;
    return () => set.forEach((c) => c.abort());
  }, []);

  const ideaKey = ideaWatchApi(ideaRef);
  const { data, error, mutate } = useApiQuery(ideaKey, creatorIdeaDetailWireSchema, {
    revalidateOnFocus: true,
    // Something is still being written into this cast — follow it. `status`
    // alone is NOT that question: a build flips `ready` when Voice lands and
    // its portrait renders after, so polling on `draft` stopped one render
    // early and froze the card on "⏳ portrait…" until a manual reload.
    refreshInterval: (latest) =>
      latest?.idea.dealing ||
      latest?.cast.some((m) => buildHasWorkPending(m.sections, m.charge))
        ? POLL_MS
        : IDLE_POLL_MS,
  });

  // Layer-4 exit state (was per-card, where N cards stomped each other): while
  // anything under this idea is building, $pageleave carries "building".
  const buildingRef = data?.cast.find((m) => buildHasWorkPending(m.sections, m.charge))?.memberRef;
  useEffect(() => {
    if (!buildingRef) return;
    setActivity({ name: "creator_build", status: "building", job_id: buildingRef });
    return () => setActivity(null);
  }, [buildingRef]);

  const dealMore = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const controller = new AbortController();
    aborts.current.add(controller);
    const n = count ?? data?.estimate.cap ?? 1;
    try {
      await dealIdea(ideaRef, controller.signal, count ?? undefined, autoBuild);
      if (autoBuild) {
        // Create directly: the cards are built where the user is standing —
        // the poll picks up the "writing" placeholder, then the new members.
        void mutate();
        return;
      }
      // The new cards land on the idea page — that is where picking (and the
      // priced Build bar) lives; this page only shows what was already built.
      // The button's caption says so BEFORE the tap (audit §3.7).
      router.push(creatorIdeaUrl(ideaRef));
    } catch (err) {
      setNotice(
        autoBuild
          ? // All-or-nothing over the whole press: the server's requiredMicro
            // is the TOTAL (every suggestion + every build hold), so the
            // banner's "N characters need $X" shares it out per character.
            creatorNotice(err, {
              count: n,
              priceMicro: Math.ceil(requiredMicroOf(err, 0) / n),
              noun: "character",
            })
          : creatorNotice(err, {
              count: 1,
              priceMicro: requiredMicroOf(err, data?.estimate.priceMicro ?? 0),
              noun: "suggestion",
            }),
      );
    } finally {
      aborts.current.delete(controller);
      setBusy(false);
    }
  }, [autoBuild, busy, count, data?.estimate.cap, data?.estimate.priceMicro, ideaRef, mutate, router]);

  if (!data) {
    // "Couldn't load" is its own state, never an empty cast (fragility rule 13).
    return error ? (
      <p role="alert" className="text-sm text-muted-foreground">
        Couldn’t load this cast — nothing was lost. Reload to try again, or go{" "}
        <Link href={creatorIdeaUrl(ideaRef)} className="text-primary hover:underline">
          back to the idea
        </Link>{" "}
        or{" "}
        <Link href={creatorIdeasUrl()} className="text-primary hover:underline">
          all your ideas
        </Link>
        .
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
      {/* No breadcrumb: the subtitle IS the way up (it links to the idea), and
          the sidebar owns the way to the index. The cards are the count. */}
      {/* Phone: one wrapping row — title + Edit idea · the idea sentence ·
          the deal control, right-aligned, last.
          From `sm`: the sentence carries its Edit idea (the button edits THAT
          sentence, as on the idea page), the deal below it.
          From `lg`: a two-column grid — left, everything about the idea in
          reading order (title → sentence → Edit idea); right, the page's ONE
          primary action alone, spanning both rows. A grid, not a wrapping row,
          so nothing can ever land UNDER the deal control (D-2: the first fix
          let Edit idea wrap there; before that it was wedged between the title
          and the deal, at another height). */}
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:gap-y-2 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:gap-x-8 lg:gap-y-1">
        <h1 className="order-1 mr-auto text-[26px] font-bold leading-tight tracking-tight lg:col-start-1 lg:row-start-1">Your cast</h1>
        {/* Phone: on the title's row. Same size, icon and label as the idea
            page's own button. */}
        <Link
          href={creatorIdeaSparkUrl(ideaRef)}
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "order-2 shrink-0 gap-1.5 pointer-coarse:h-11 sm:hidden")}
        >
          <Pencil className="size-3.5" aria-hidden />
          Edit idea
        </Link>
        {/* Phone + `sm`: its own row, hugging its content at the RIGHT edge
            (owner call 2026-10-20 — was full width on a phone, left on `sm`). */}
        <div className="order-5 mt-2 ml-auto max-w-full lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:self-center">
          {/* The idea page's split control: the picker sets only this press's
              hand size, and the label prices exactly that hand (audit §3.7). */}
            <SuggestionDeal
              counts={MORE_COUNTS.filter((n) => n <= data.estimate.cap)}
              value={count ?? data.estimate.cap}
              onChange={setCount}
              onPress={() => void dealMore()}
              busy={busy}
              // A Create press while a hand is still landing would 409 —
              // the button waits for the cards it already asked for.
              disabled={autoBuild && data.idea.dealing}
              pickerLabel={autoBuild ? "How many more characters" : "How many more suggestions"}
              menu={<DealModeMenu autoBuild={autoBuild} onChange={chooseMode} disabled={busy} />}
              label={
                busy ? (
                  autoBuild ? "Starting…" : "Writing suggestions…"
                ) : autoBuild ? (
                  <CreateMoreLabel estimate={data.estimate} count={count ?? data.estimate.cap} />
                ) : (
                  <DealMoreLabel
                    micro={data.estimate.priceMicro * (count ?? data.estimate.cap)}
                    count={count ?? data.estimate.cap}
                  />
                )
              }
            />
        </div>
        <p className="order-3 w-full text-pretty text-sm leading-relaxed text-muted-foreground lg:col-start-1 lg:row-start-2">
          <Link
            href={creatorIdeaUrl(ideaRef)}
            className="ph-no-capture underline-offset-[3px] hover:text-foreground hover:underline"
          >
            {data.idea.text ? (
              <IdeaSentence text={data.idea.text} userName={viewer.personaName} from />
            ) : (
              <em>From pure inspiration — no words</em>
            )}
          </Link>
          {/* From `sm`: a pencil at the END of the sentence it edits, in the
              text flow — an inline field's edit control, not a page action. A
              labelled, outlined button here (D-2's second try) was a stray box
              under a line of grey text and a third header row. */}
          <Link
            href={creatorIdeaSparkUrl(ideaRef)}
            aria-label="Edit idea"
            title="Edit idea"
            className={cn(
              buttonVariants({ variant: "ghost", size: "icon-sm" }),
              TOUCH_ZONE,
              "ml-1 align-middle text-muted-foreground hover:text-foreground max-sm:hidden",
            )}
          >
            <Pencil className="size-3.5" aria-hidden />
          </Link>
        </p>
        {autoBuild ? (
          // The press's price, said BEFORE the tap: both charges, and the
          // ceiling a build can never exceed.
          <p className="order-4 w-full text-pretty text-xs leading-relaxed text-muted-foreground lg:col-span-2 lg:row-start-3">
            No picking — every suggestion becomes a character.{" "}
            <RoughPrice micro={data.estimate.priceMicro + data.estimate.buildPriceMicro} /> per
            character; you pay what it costs, and a character never costs more than{" "}
            <Price micro={data.estimate.buildMaxMicro} /> plus its suggestion.
          </p>
        ) : null}
      </header>

      {notice ? (
        <CreatorNoticeView
          notice={notice}
          onRetry={() => void dealMore()}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      <WaitingSuggestions ideaRef={ideaRef} data={data} />

      {/* Reading order: More → arriving → cast, NEWEST FIRST (the wire's order,
          never re-sorted here). The result of the header's one action lands
          directly under it; keyed on memberRef, so a prepend on a poll tick
          shifts the older cards down without remounting them. */}
      {data.autoDealing ? <ArrivingCharacters /> : null}

      {data.cast.map((member) => (
        <CastMemberCard
          key={member.memberRef}
          ideaRef={ideaRef}
          ideaKey={ideaKey}
          member={member}
          viewer={viewer}
        />
      ))}

      {/* The finish line's way onward: a DIFFERENT idea. Below the cast, not in
          the header — up there it would compete with More, the page's one
          primary action, and "start over" is decided after the cards, not
          before them. */}
      <footer className="flex flex-col items-center gap-2 border-t pt-6 text-center">
        <p className="text-sm text-muted-foreground">Want someone completely different?</p>
        <Link
          href={IDEA_NEW_PATH}
          data-attr="cast:new-idea"
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "gap-1.5 pointer-coarse:h-11")}
        >
          <Plus className="size-4" aria-hidden />
          New idea
        </Link>
      </footer>
    </div>
  );
}

/** A "Create directly" hand on its way. ONE card, never N: the dealer
 *  promises no count (creator-deal.ts contract 1), so neither does this. */
function ArrivingCharacters() {
  return (
    <div role="status" className={cn(CAST_CARD, "flex items-center gap-3 border-dashed text-sm text-muted-foreground")}>
      <Loader2 className="size-4 shrink-0 animate-spin text-remix" aria-hidden />
      <span>Writing new characters — they’ll appear here and start building on their own.</span>
    </div>
  );
}

/**
 * Cards dealt under this idea that nobody built: a "Suggest first" hand left
 * unpicked, or a "Create directly" hand whose builds were refused (the wallet
 * was spent elsewhere in between). Said here so they are never silently lost —
 * the idea page is where they are picked.
 */
function WaitingSuggestions({
  ideaRef,
  data,
}: {
  ideaRef: string;
  data: { idea: { dealing: boolean }; suggestions: { status: string }[] };
}) {
  if (data.idea.dealing) return null;
  const waiting = data.suggestions.filter((s) => s.status === "dealt").length;
  if (waiting === 0) return null;
  return (
    <p role="status" className="rounded-lg border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
      {waiting === 1 ? "1 suggestion is" : `${waiting.toLocaleString("en-US")} suggestions are`} waiting
      for you to pick.{" "}
      <Link href={creatorIdeaUrl(ideaRef)} className="font-medium text-primary hover:underline">
        Pick who to create →
      </Link>
    </p>
  );
}

/**
 * One member's card — the grow-in-place cell. A DRAFT renders from the idea
 * read's copy alone (no detail request at all); the moment that read says
 * `ready`, the card's `useBuildSheet` (card mode — no timer of its own) reads
 * the detail and the same card becomes the full Ready card, with working
 * portrait picking and "↻ 2 more" — no navigation, no layout swap of the PAGE.
 */
function CastMemberCard({
  ideaRef,
  ideaKey,
  member,
  viewer,
}: {
  ideaRef: string;
  ideaKey: string;
  member: CreatorCastMemberWire;
  viewer: { name: string; handle: string | null; personaName: string };
}) {
  const ready = member.status === "ready";
  const sheet = useBuildSheet(ideaRef, member.memberRef, { ideaKey, ready });
  // Only a READY detail upgrades the card. A stale cached draft detail (the
  // sheet was open mid-build) is "not landed yet" — the idea read stays truth.
  const detail = sheet.detail?.status === "ready" ? sheet.detail : undefined;
  const sheetHref = castMemberUrl(ideaRef, member.memberRef);

  // "Brought to life" lands on THIS page (decision 5): once per writing → ready
  // flip the ONE poller observes — never per poll tick, never for a card that
  // mounted ready. The server's unlock rode the flip's own UPDATE, a poll ago.
  const wasReady = useRef(ready);
  useEffect(() => {
    if (ready && !wasReady.current) refetchMoments();
    wasReady.current = ready;
  }, [ready]);

  // The idea read is the newness signal for a ready card's detail: a portrait
  // landing, a retry moving, an avatar pick made on the sheet in another tab.
  // (The detail's own first fetch is SWR's; this only fires on a CHANGE.)
  const moved = `${member.avatarHash}|${CREATOR_BUILD_SECTIONS.map((k) => member.sections[k]?.state).join()}`;
  const { refresh } = sheet;
  const seen = useRef(moved);
  useEffect(() => {
    if (seen.current === moved) return;
    seen.current = moved;
    refresh();
  }, [moved, refresh]);

  const noticeView = sheet.notice ? (
    <CreatorNoticeView
      notice={sheet.notice.body}
      onRetry={sheet.notice.retry}
      onDismiss={sheet.dismissNotice}
    />
  ) : null;

  if (!detail) {
    // A draft lives here for its whole build; a ready member only until its
    // detail lands. Either way the idea read's copy fills the card, and the
    // failure slot + its retry never depend on the detail (a detail 500 must
    // not hide the one way forward — rule 13).
    const failing = CREATOR_BUILD_SECTIONS.some((k) => member.sections[k]?.state === "failed");
    return (
      <div className={CAST_CARD}>
        <CardFailure
          sections={member.sections}
          charge={member.charge}
          busySection={sheet.busySection}
          onRetry={sheet.retrySection}
          notice={failing ? noticeView : null}
        />
        {sheet.detailError ? (
          // "Couldn't load" is its own state, never a silently missing member.
          <p role="alert" className="text-sm text-muted-foreground">
            Couldn’t load {member.name || "this member"} —{" "}
            <Link href={sheetHref} className="text-primary hover:underline">
              open their sheet directly
            </Link>
          </p>
        ) : ready ? (
          // A ready member keeps the Ready silhouette on its way in — never
          // the draft body for a round trip (audit §3.5).
          <ReadyCardSkeleton name={member.name} avatarPath={member.avatarPath} />
        ) : (
          <WritingMemberBody member={member} sheetHref={sheetHref} />
        )}
        {noticeView && !failing ? <div className="mt-3">{noticeView}</div> : null}
      </div>
    );
  }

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
          onPublished={sheet.refresh}
        />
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
          className="font-medium text-primary underline-offset-2 hover:underline touch-zone"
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
  // The Ready card's grid, cell for cell (portrait-painting.tsx): the portrait
  // seat, the name seat, the body seat (the stage strip, where the prose will
  // be) and the action seat (the sheet door, where "Start chat" will be). When
  // the build lands each seat changes what it holds; the card keeps its
  // shape, its column widths and its name size.
  return (
    <div className={CAST_GRID}>
      <div className={cn("flex flex-col gap-2", CAST_PORTRAIT_CELL)}>
        {member.avatarPath ? (
          // eslint-disable-next-line @next/next/no-img-element -- /api/avatars/<cardId> is a withUser-gated route
          <img
            src={member.avatarPath}
            alt=""
            width={300}
            height={400}
            className={cn(CAST_ARTWORK, "object-cover object-top")}
          />
        ) : painting ? (
          <PaintingPortrait since={portraitSince} canChat={false} className={cn("rounded-[13px]", CAST_ASPECT)} />
        ) : (
          <div className={cn(CAST_ASPECT, "flex w-full items-center justify-center rounded-[13px] border-[1.5px] border-dashed bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)]")}>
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
        {/* The candidate strip's seat (the Ready card's permanent row) — held
            only while the portrait is actually coming, like ProseBones. */}
        {writing || painting ? <StripBones /> : null}
      </div>

      <div className={cn("flex min-w-0 flex-col gap-2", CAST_HEADER_CELL)}>
        {/* h2, like the Ready card: each card is a section of "Your cast". */}
        <h2 className={CAST_NAME}>{name}</h2>
        {member.hook ? (
          // The hook sits where the age · pronouns annotation will.
          <p className="line-clamp-2 text-[12.5px] italic leading-snug text-muted-foreground">
            {member.hook}
          </p>
        ) : null}
      </div>

      <div className={cn("flex min-w-0 flex-col gap-4", CAST_BODY_CELL)}>
        <div className="flex flex-col gap-2.5">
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
        </div>
        {/* The prose's seat, held at the prose's size while it is coming. An
            abandoned or stalled draft holds nothing: a shimmer on a card that
            will not move is a lie (rule 13's sibling). */}
        {writing || painting ? <ProseBones /> : null}
      </div>

      {/* The action seat. Quiet (outline) while there is nothing to start; the
          same bar turns into the blue "Start chat" when the build lands. */}
      <div className={CAST_ACTION_CELL}>
        <Link
          href={sheetHref}
          className={cn(
            buttonVariants({ variant: "outline", size: "lg" }),
            CAST_ACTION_BAR,
            // The way forward is never the destructive palette (audit §3.8).
            stuck
              ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20 hover:text-primary"
              : "bg-background/40 text-foreground/80 hover:bg-muted/60 hover:text-foreground",
          )}
        >
          {/* ONE span: the bar is inline-flex, and bare text beside a node
              becomes its own flex item whose edge spaces collapse. */}
          <span>
            {stuck
              ? "Open the sheet →"
              : painting
                ? "Read their sheet →"
                : "Open the sheet — watch & edit →"}
          </span>
        </Link>
      </div>
    </div>
  );
}
