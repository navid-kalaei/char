"use client";

// SUGGESTIONS (design §02) — every build starts here; pick one or several.
//
// The annotations that shape this screen:
//   • no promised count — cards stream in as the dealer writes them (it persists
//     one row per card), near-twins are dropped silently and never charged, so
//     any number on the grid would be a lie sometimes;
//   • the bar counts YOUR picks — the one number the system fully controls;
//   • selected cards NEVER move when more land (they are keyed by id and the
//     dealer only appends);
//   • skipped-not-picked is kept as data (the pick-rate signal), recorded when
//     the user commits to a build.
//
// Layout (2026-09-18 redesign): the IDEA is the hero — the sentence is the h1,
// the cast it already built is a strip of faces under it, and the deck is a
// section of its own with the deal controls in its header. The Build bar
// floats at the bottom on every width, because the deck can be 15 cards long
// and the bar is the whole point of the screen.

import { useMediaQuery } from "usehooks-ts";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { mutate as globalMutate } from "swr";
import { Check, ChevronRight, Loader2, Pencil, Sparkles } from "lucide-react";
import { ApiError, apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { Button, buttonVariants } from "@/components/ui/button";
import { creatorIdeaCastUrl, creatorIdeaSparkUrl, creatorIdeasUrl } from "@/lib/app-urls";
import { cn, TOUCH_ZONE } from "@/lib/utils";
import { SETTINGS_API, avatarSized, ideaCastApi, ideaDealApi, suggestionSkipApi } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";
import {
  creatorBuildAcceptedWireSchema,
  creatorDealAcceptedWireSchema,
  creatorIdeaDetailWireSchema,
  type CreatorCastMemberWire,
  type CreatorDealEstimateWire,
  type CreatorSuggestionWire,
} from "@/lib/characters/creator-schema";
import {
  CREATOR_IDEAS_KEY,
  CreatorNoticeView,
  CreatorPriceNote,
  CreateMoreLabel,
  DealModeMenu,
  DealMoreLabel,
  MORE_COUNTS,
  RoughPrice,
  SuggestionDeal,
  creatorIdeaKey,
  dealIdea,
  creatorNotice,
  type CreatorNotice,
  requiredMicroOf,
  IdeaSentence,
} from "./creator-states";

/** Poll cadence while a hand is being dealt — the app's one live-update pattern.
 *  Tight, because the whole hand generates in parallel server-side: a slow poll
 *  is what made a parallel deal LOOK sequential. */
const POLL_MS = 1_500;

/** How many cast names the strip spells out before "and N more". */
const CAST_NAMES_SHOWN = 3;

/**
 * The bar's leading words. Pure and exported so the money copy is unit-tested
 * rather than eyeballed: one pick names the character (it must never feel like
 * batch tooling), several count them, none is the disabled state.
 */
export function buildBarLead(names: string[]): string {
  if (names.length === 0) return "Create characters";
  const [first] = names;
  return names.length === 1 && first ? `Create ${first}` : `Create ${names.length} characters`;
}

/** Why seats stayed empty, from the deal's OWN classified reason — the old
 *  sentence always blamed "near-twins" (a drop that is switched off), even
 *  when the real cause was a balance that couldn't hold the hand. */
function shortfallSentence(s: { missing: number; of: number }, failure: string | null): string {
  const lead =
    s.missing === s.of ? "None of those suggestions landed" : `${s.missing} of those suggestions didn’t land`;
  if (failure === "insufficient_balance") {
    return `${lead} — your balance couldn’t hold ${s.missing === s.of ? "one" : "the rest"} (each is held at its ceiling while it is written, then charged less). Add credit to get the full set. Nothing was charged for the missing ones.`;
  }
  if (failure === "unavailable") {
    return `${lead} — the suggestion model is unavailable right now. Nothing was charged; try again shortly.`;
  }
  return `${lead} — a suggestion that fails mid-write is dropped and never charged. “More suggestions” tries again.`;
}

export function CreatorSuggestions({
  ideaRef,
  userName,
  autoBuild: savedAutoBuild,
}: {
  ideaRef: string;
  /** The deal button's remembered mode (settings `creatorAutoBuild`), server-read. */
  autoBuild: boolean;
  /** The resolved {{user}} (`resolveUserName`, on the server page) for the
   *  idea's sentence — REQUIRED so no surface prints the placeholder. */
  userName: string;
}) {
  const router = useRouter();
  // Below `sm` the escape hatch leaves the sticky bar (see its two mounts).
  const phone = !useMediaQuery("(min-width: 640px)");
  // The cast page's and Spark's same menu and setting: deal to PICK here, or
  // deal and BUILD every card on the cast page. A lost save only forgets a
  // default — every press sends its mode explicitly.
  const [autoBuild, setAutoBuild] = useState(savedAutoBuild);
  const chooseMode = (next: boolean) => {
    setAutoBuild(next);
    void apiSend("PUT", SETTINGS_API, { creatorAutoBuild: next }).catch(() => {});
  };
  // Selection is stored INVERTED: every dealt card is picked by default (cards
  // that stream in later included, with no seeding effect), and this holds only
  // the ones the user deliberately unpicked.
  const [unpicked, setUnpicked] = useState<ReadonlySet<string>>(() => new Set());
  // The hand this tab just asked for: how many cards were on the grid when we
  // tapped, and the ceiling the server accepted. That is all it takes to hold a
  // placeholder for every card still being written, from the tap onward —
  // without promising a count (a placeholder that ends without a card is a
  // near-twin that was dropped, and the deal simply finishes).
  const [hand, setHand] = useState<{ baseline: number; cap: number } | null>(null);
  // How many the NEXT "More" press asks for; null = the full settings cap
  // (today's behavior). Plain local state on purpose — see MORE_COUNTS.
  const [count, setCount] = useState<number | null>(null);
  // How many seats of OUR last hand ended without a card (and out of how many).
  // A dropped near-twin is silent by design (never charged), but a hand that
  // lands short — or not at all — must SAY so, not just quietly retract its
  // placeholders: "More did nothing" was a real confusion (every concept of
  // a top-up hand twinned out against the first hand's cards).
  const [shortfall, setShortfall] = useState<{ missing: number; of: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<CreatorNotice | null>(null);

  const aborts = useRef(new Set<AbortController>());
  useEffect(() => {
    const set = aborts.current;
    return () => set.forEach((c) => c.abort());
  }, []);

  const { data, error, mutate } = useApiQuery(creatorIdeaKey(ideaRef), creatorIdeaDetailWireSchema, {
    revalidateOnFocus: false,
    refreshInterval: (latest) => (latest?.idea.dealing ? POLL_MS : 0),
  });

  const withAbort = useCallback(async <T,>(run: (signal: AbortSignal) => Promise<T>) => {
    const controller = new AbortController();
    aborts.current.add(controller);
    try {
      return await run(controller.signal);
    } finally {
      aborts.current.delete(controller);
    }
  }, []);

  const idea = data?.idea;
  const estimate = data?.estimate;
  const dealing = idea?.dealing ?? false;
  // null until the read lands — a build price is never rendered as "$0.00",
  // which reads as free (rule 13). The bar quotes nothing until it knows.
  // The ESTIMATE is what the buttons show (builds are cost-plus); the HOLD is
  // what a 402 must quote, because that is the server's own `requiredMicro`.
  const buildMicro = estimate?.buildPriceMicro ?? null;
  const buildMaxMicro = estimate?.buildMaxMicro ?? 0;
  // A picked suggestion is already a character (it lives in the cast); a skipped
  // one is out of the deck for now. The deck is what is still undecided.
  const deck = (data?.suggestions ?? []).filter((s) => s.status === "dealt");
  // Settle OUR hand the moment the poll reports the deal over: any seat without
  // a card is the shortfall to report. Without a hand of our own (another tab's
  // deal), the count is unknowable. State is adjusted DURING render (the
  // prev-value pattern), not in an effect — this is a data transition, not a
  // side effect.
  const [prevDealing, setPrevDealing] = useState(dealing);
  if (dealing !== prevDealing) {
    setPrevDealing(dealing);
    if (!dealing) {
      if (hand) {
        const missing = Math.max(0, hand.baseline + hand.cap - deck.length);
        setShortfall(missing > 0 ? { missing, of: hand.cap } : null);
      }
      setHand(null);
    }
  }
  const pickedCards = deck.filter((s) => !unpicked.has(s.id));
  // One placeholder per card still to come. Without a hand of our own (a deal
  // started in another tab, or a reload mid-deal) the count is unknowable, so
  // fall back to the single "another one is coming" card.
  const writing = hand
    ? Math.max(0, hand.baseline + hand.cap - deck.length)
    : dealing
      ? 1
      : 0;
  // Nothing to pick from and nothing arriving. Every card the user kept is
  // `picked` (built) and the rest are skipped, so after a build the deck is
  // usually EMPTY — and a disabled "Build characters" bar under a "tap to drop
  // any you don't want" title read as a broken button (owner report
  // 2026-09-18). The screen changes costume instead: no bar, a title that says
  // where the cards went, the cast as the way forward.
  const deckEmpty = deck.length === 0 && writing === 0 && !dealing;
  const built = (data?.suggestions ?? []).filter((s) => s.status === "picked").length;

  function toggle(id: string) {
    setUnpicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  /** Create directly: deal and build every card, then follow them to the cast
   *  page where they grow — nothing lands here to pick. */
  async function createMore() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const n = count ?? estimate?.cap ?? 1;
    try {
      await withAbort((signal) => dealIdea(ideaRef, signal, count ?? undefined, true));
      void globalMutate(CREATOR_IDEAS_KEY);
      router.push(creatorIdeaCastUrl(ideaRef));
    } catch (err) {
      // All-or-nothing: requiredMicro is the TOTAL, shared out per character
      // (the cast page's same mapping).
      setNotice(creatorNotice(err, { count: n, priceMicro: Math.ceil(requiredMicroOf(err, 0) / n), noun: "character" }));
    } finally {
      setBusy(false);
    }
  }

  async function dealMore() {
    if (autoBuild) return createMore();
    if (busy) return;
    setBusy(true);
    setNotice(null);
    setShortfall(null);
    // Optimistic: the placeholders are on screen before the POST answers, and
    // before `idea.dealing` catches up on the next poll.
    const baseline = deck.length;
    setHand({ baseline, cap: count ?? estimate?.cap ?? 1 });
    try {
      const res = await withAbort((signal) =>
        apiSend(
          "POST",
          ideaDealApi(ideaRef),
          count == null ? undefined : { count },
          creatorDealAcceptedWireSchema,
          { signal },
        ),
      );
      setHand((prev) => (prev ? { ...prev, cap: res.deal.cap } : prev));
      // A hand that finished before this tab ever SAW it dealing (fast total
      // failure, the fake seam) would otherwise strand its seats forever — the
      // dealing→idle effect below only clears what it observed turn true.
      const fresh = await mutate();
      if (fresh && !fresh.idea.dealing) {
        const landed = fresh.suggestions.filter((s) => s.status === "dealt").length;
        const missing = Math.max(0, baseline + res.deal.cap - landed);
        setShortfall(missing > 0 ? { missing, of: res.deal.cap } : null);
        setHand(null);
      }
    } catch (err) {
      setHand(null);
      // A hand already in flight is not a failure — more cards are coming.
      if (err instanceof ApiError && err.status === 409) void mutate();
      // Dealing 402s only when the wallet can't cover ONE card (it deals fewer
      // rather than refusing), so that — not the cap — is what to quote.
      else setNotice(creatorNotice(err, { count: 1, priceMicro: requiredMicroOf(err, estimate?.priceMicro ?? 0), noun: "suggestion" }));
    } finally {
      setBusy(false);
    }
  }

  /** Fire the builds, then route. The character rows exist the moment this
   *  returns (the server early-creates them), so the Build sheet has an address
   *  before anything has been written. */
  async function build(picks: { suggestionRefs: string[] } | { asWritten: true }) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const count = "asWritten" in picks ? 1 : picks.suggestionRefs.length;
    try {
      await withAbort((signal) =>
        apiSend(
          "POST",
          ideaCastApi(ideaRef),
          picks,
          creatorBuildAcceptedWireSchema,
          { signal },
        ),
      );
      recordSkips("asWritten" in picks ? [] : picks.suggestionRefs);
      void mutate();
      // The shelf's rollups just changed (a build started) — same shared key,
      // so the ideas index shows "⏳ building" the moment the user goes back.
      void globalMutate(CREATOR_IDEAS_KEY);
      // Every build lands on the CAST PAGE — one page for a cast of 1 or 8,
      // where each member's card grows in place. The only navigation in the
      // whole flow that isn't a plain link, and it is user-caused: this tap.
      router.push(creatorIdeaCastUrl(ideaRef));
    } catch (err) {
      // Building IS all-or-nothing across the selection — quote the whole press.
      setNotice(creatorNotice(err, { count, priceMicro: buildMaxMicro, noun: "character" }));
    } finally {
      setBusy(false);
    }
  }

  /**
   * "Skipped suggestions aren't shown again this session; they're kept as data."
   * Recorded at the moment the user COMMITS to a build — that is when passing
   * over a card means something. Deliberately not on "edit idea": a skip hides
   * the card for the server's session window, so recording one every time the
   * user steps back would empty a deck they are still browsing.
   *
   * Detached on purpose: it is bookkeeping, and the user is already navigating.
   */
  function recordSkips(pickedIds: string[]) {
    const chosen = new Set(pickedIds);
    for (const card of deck) {
      if (chosen.has(card.id)) continue;
      void apiSend(
        "POST",
        suggestionSkipApi(ideaRef, card.id),
      ).catch(() => {});
    }
  }

  const handSize = count ?? estimate?.cap ?? null;
  const dealMicro = estimate && handSize != null ? estimate.priceMicro * handSize : null;
  // Spark's split control, but LOCAL: the picker sets only the next press's
  // hand size, never the account setting. ONE element, mounted in the deck
  // header on a live deck and inside the empty block otherwise.
  const dealControl = (
    <SuggestionDeal
      counts={MORE_COUNTS.filter((n) => n <= (estimate?.cap ?? 0))}
      value={handSize}
      onChange={setCount}
      onPress={() => void dealMore()}
      busy={busy}
      // A Create press while a hand is still landing would 409 — the button
      // waits for the cards it already asked for.
      disabled={dealMicro == null || (autoBuild && dealing)}
      pickerLabel={autoBuild ? "How many more characters" : "How many more suggestions"}
      menu={<DealModeMenu autoBuild={autoBuild} onChange={chooseMode} disabled={busy} />}
      label={
        busy ? (
          autoBuild ? "Starting…" : "Writing suggestions…"
        ) : autoBuild && estimate && handSize != null ? (
          <CreateMoreLabel estimate={estimate} count={handSize} />
        ) : (
          <DealMoreLabel micro={dealMicro} count={handSize ?? undefined} />
        )
      }
    />
  );

  if (!data) {
    return error ? (
      <p role="alert" className="text-sm text-muted-foreground">
        Couldn’t load this idea — nothing was lost.{" "}
        <Link href={creatorIdeasUrl()} className="text-primary hover:underline">
          Back to your ideas
        </Link>
      </p>
    ) : (
      <IdeaPageSkeleton />
    );
  }

  const castCount = idea?.castCount ?? 0;

  // The §02 escape hatch — ONE element; where it sits depends on the width (see
  // its two mounts below). A client-only read is safe: nothing here is
  // server-rendered (the page waits on the idea read).
  const asWritten = (
    <button
                type="button"
                disabled={busy}
                onClick={() => void build({ asWritten: true })}
                className={
                  phone
                    ? "flex min-h-11 w-full items-center justify-center rounded-xl border border-dashed px-4 text-center text-[13px] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50"
                    : "w-fit rounded-sm text-left text-xs text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground disabled:opacity-50"
                }
              >
                {/* The §02 escape hatch. It STARTS A PAID BUILD from the raw idea —
                    lead with the verb and point forward: the old "← none of these"
                    wore a back-link costume, and its tap charged the build price and
                    opened a sheet already writing (a real owner-reported misread).
                    "From my sentence", not "directly": the free "Write it
                    yourself" is direct too. */}
                {/* ONE inline child: on a phone the button is a flex row, and
                    bare text nodes beside a node collapse their spaces. */}
                <span>
                  Create from my sentence instead
                  {buildMicro == null ? null : (
                    <>
                      {" · "}
                      <RoughPrice micro={buildMicro} />
                    </>
                  )}{" "}
                  →
                </span>
              </button>
  );

  return (
    <div className="flex flex-col gap-6">
      {/* Same shape as the cast page: the title row with its action at the
          right (an outline button, not a bare pencil link). */}
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <h1 className="ph-no-capture min-w-0 flex-[1_1_320px] text-pretty text-[22px] font-bold leading-tight tracking-tight sm:text-[26px]">
            {idea?.text ? (
              <IdeaSentence text={idea.text} userName={userName} />
            ) : (
              <em className="font-medium text-muted-foreground">Pure inspiration — no words</em>
            )}
          </h1>
          <Link
            href={creatorIdeaSparkUrl(ideaRef)}
            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0 gap-1.5 pointer-coarse:h-11")}
          >
            <Pencil className="size-3.5" aria-hidden />
            Edit idea
          </Link>
        </div>
      </header>

      {/* The way back to what this idea already built (audit §3.6) — as faces,
          not a count: a cast strip is what makes a built idea look built. */}
      {castCount > 0 ? <CastStrip ideaRef={ideaRef} count={castCount} cast={data.cast} /> : null}

      {notice ? (
        <CreatorNoticeView
          notice={notice}
          onRetry={() => void dealMore()}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {deckEmpty ? (
        <EmptyDeck
          built={built}
          autoBuild={autoBuild}
          estimate={estimate}
          busy={busy}
          dealControl={dealControl}
          onBuildAsWritten={() => void build({ asWritten: true })}
        />
      ) : (
        <section aria-labelledby="deck-heading" className="flex flex-col gap-4">
          {/* Section header: title + its action on one row, the copy under it. */}
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <h2 id="deck-heading" className="text-lg font-semibold leading-tight tracking-tight">
                Pick who to create
                {deck.length > 0 ? (
                  <span className="font-normal tabular-nums text-muted-foreground"> · {deck.length}</span>
                ) : null}
              </h2>
              {/* Full width on a phone, like the cast page's; hugging its
                  content from `sm`. */}
              <div className="w-full sm:w-auto">{dealControl}</div>
            </div>
            <p className="text-pretty text-[13px] text-muted-foreground">
              Every card starts picked. Tap one to drop it, tap again to keep it.
            </p>
            <CreatorPriceNote estimate={estimate} />
          </div>

          <div className="ph-no-capture grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {deck.map((card) => (
              <SuggestionCard
                key={card.id}
                card={card}
                selected={!unpicked.has(card.id)}
                onToggle={() => toggle(card.id)}
              />
            ))}
            {Array.from({ length: writing }, (_, i) => (
              <WritingCard key={`writing-${i}`} index={i} />
            ))}
          </div>

          {shortfall && !dealing ? (
            <p role="status" className="text-pretty text-[13px] leading-relaxed text-warning">
              {shortfallSentence(shortfall, data.lastDealFailure)}
            </p>
          ) : null}

          {writing > 0 ? (
            <p aria-live="polite" className="text-[12.5px] text-muted-foreground">
              Suggestions are written in parallel and fill in as they land. One that fails is never charged.
            </p>
          ) : null}

          {/* Phone: the escape hatch is its own full-width row at the END of the
              deck — "none of these fit" is where you are when you reach it. It
              used to be a second underlined line inside the sticky bar, where
              it (a PAID action) sat a few pixels under "Drop all" and made the
              bar three rows tall (M-16). */}
          {phone ? asWritten : null}

          {/* §07: the Build bar STICKS to the bottom on every width and the deck
              scrolls under it — the deck can be long and the bar is the whole
              point of the screen. Below `lg` it parks above AppNav's mobile tab
              bar, safe-area aware. */}
          <div className="sticky bottom-(--tab-bar-clearance) z-10 flex flex-col gap-3 rounded-2xl border bg-card/90 px-4 py-3 shadow-lg backdrop-blur-md sm:flex-row sm:items-center sm:gap-x-5 lg:bottom-4">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className="font-medium tabular-nums">
                  {pickedCards.length.toLocaleString("en-US")} of {deck.length.toLocaleString("en-US")} picked
                </span>
                {deck.length > 1 ? (
                  <button
                    type="button"
                    onClick={() =>
                      setUnpicked(pickedCards.length === 0 ? new Set() : new Set(deck.map((c) => c.id)))
                    }
                    className={cn(
                      TOUCH_ZONE,
                      "rounded-sm text-xs text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground max-sm:ml-auto",
                    )}
                  >
                    {pickedCards.length === 0 ? "Keep all" : "Drop all"}
                  </button>
                ) : null}
              </div>
              {phone ? null : asWritten}
            </div>
            <Button
              type="button"
              disabled={busy || pickedCards.length === 0}
              onClick={() => void build({ suggestionRefs: pickedCards.map((c) => c.id) })}
              className="h-auto w-full rounded-[11px] px-6 py-3 text-sm font-semibold shadow-[0_10px_30px_hsl(var(--primary)/0.3)] sm:w-auto"
            >
              {/* ONE inline child: the Button is a flex container, and whitespace-only
                  text nodes between flex items collapse. */}
              <span>
                {buildBarLead(pickedCards.map((c) => c.name))}
                {buildMicro != null && pickedCards.length > 0 ? (
                  <>
                    {" · "}
                    <RoughPrice micro={buildMicro * pickedCards.length} /> →
                  </>
                ) : null}
              </span>
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

/** The header + a three-card grid, so the page keeps its shape while the read
 *  is in flight instead of collapsing to one word. */
function IdeaPageSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-6 motion-reduce:[&_*]:animate-none">
      <span className="sr-only">Loading…</span>
      <div className="flex flex-col gap-3">
        <span className="h-3 w-40 animate-pulse rounded bg-muted" />
        <span className="h-8 w-3/4 animate-pulse rounded bg-muted" />
        <span className="h-3 w-24 animate-pulse rounded bg-muted" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <span key={i} className="h-40 animate-pulse rounded-xl border bg-card/40" />
        ))}
      </div>
    </div>
  );
}

/**
 * The idea's cast, as faces: stacked avatars, the first few names, and ONE
 * door to the cast page. It is the whole row that links, so the name of the
 * link reads "Cast · N — Hester, Sander … Open the cast".
 */
function CastStrip({
  ideaRef,
  count,
  cast,
}: {
  ideaRef: string;
  count: number;
  cast: CreatorCastMemberWire[];
}) {
  const names = cast.map((m) => m.name).filter(Boolean);
  const shown = names.slice(0, CAST_NAMES_SHOWN);
  const rest = names.length - shown.length;
  const faces = cast.slice(0, 5);
  return (
    <Link
      href={creatorIdeaCastUrl(ideaRef)}
      className="group flex items-center gap-3.5 rounded-2xl border bg-card/60 px-4 py-3 transition-colors hover:border-primary/40 hover:bg-card focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      {faces.length > 0 ? (
        <span className="flex shrink-0 -space-x-3">
          {faces.map((m) =>
            m.avatarPath ? (
              // eslint-disable-next-line @next/next/no-img-element -- /api/avatars/<cardId> is a withUser-gated route
              <img
                key={m.memberRef}
                src={avatarSized(m.avatarPath, AVATAR_PEEK_WIDTH)}
                alt=""
                width={36}
                height={36}
                className="size-9 rounded-full border-2 border-background object-cover"
              />
            ) : (
              <span
                key={m.memberRef}
                aria-hidden
                className="flex size-9 items-center justify-center rounded-full border-2 border-background bg-muted text-xs font-semibold text-muted-foreground"
              >
                {m.name.charAt(0)}
              </span>
            ),
          )}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="whitespace-nowrap text-sm font-semibold">
          Cast · <span className="tabular-nums">{count.toLocaleString("en-US")}</span>
        </span>
        {shown.length > 0 ? (
          <span className="ph-no-capture truncate text-[12.5px] text-muted-foreground">
            {shown.join(", ")}
            {rest > 0 ? ` and ${rest.toLocaleString("en-US")} more` : ""}
          </span>
        ) : null}
      </span>
      <span className="shrink-0 text-[13px] font-medium text-primary transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none">
        <span className="hidden sm:inline">Open the cast →</span>
        <ChevronRight className="size-4 sm:hidden" aria-label="Open the cast" />
      </span>
    </Link>
  );
}

/**
 * The deck with nothing in it. After a build every kept card is `picked` and
 * the rest are `skipped`, so this is the NORMAL state of a built idea, not an
 * error — and what a built idea is FOR is dealing the next hand. So the deal
 * is the one action here — the same violet split control as the deck header,
 * price in the button (design §01: the price sits in the button, never a
 * dialog after). The as-written build is the quiet door; the cast strip above
 * is the other.
 */
function EmptyDeck({
  built,
  autoBuild,
  estimate,
  busy,
  dealControl,
  onBuildAsWritten,
}: {
  built: number;
  /** The deal control's mode — the copy says what ITS press does. */
  autoBuild: boolean;
  estimate: CreatorDealEstimateWire | undefined;
  busy: boolean;
  dealControl: React.ReactNode;
  onBuildAsWritten: () => void;
}) {
  return (
    <section className="flex flex-col items-center gap-5 rounded-2xl border border-dashed bg-card/40 px-6 py-10 text-center sm:py-14">
      <span
        aria-hidden
        className="flex size-12 items-center justify-center rounded-full border border-remix/40 bg-remix/15 text-remix"
      >
        <Sparkles className="size-5" />
      </span>
      <div className="flex max-w-md flex-col gap-1.5">
        <h2 className="text-pretty text-lg font-semibold leading-tight tracking-tight">
          {built > 0 ? "Everyone you picked is in the cast" : "No suggestions on this idea yet"}
        </h2>
        <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
          {built > 0
            ? `${built.toLocaleString("en-US")} ${built === 1 ? "character was" : "characters were"} created from this idea. ${autoBuild ? "Create more to grow the cast." : "Get more suggestions to meet someone new."}`
            : autoBuild
              ? "Create characters straight from this idea, or one from your sentence as written."
              : "Get a few suggestions to pick from, or create a character straight from your sentence."}
        </p>
      </div>
      {dealControl}
      <button
        type="button"
        disabled={busy}
        onClick={onBuildAsWritten}
        className="rounded-sm text-[13px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground disabled:opacity-50 touch-zone"
      >
        Create from my sentence
        {estimate ? (
          <>
            {" · "}
            <RoughPrice micro={estimate.buildPriceMicro} />
          </>
        ) : null}{" "}
        →
      </button>
      <div className="max-w-md">
        <CreatorPriceNote estimate={estimate} />
      </div>
    </section>
  );
}

function SuggestionCard({
  card,
  selected,
  onToggle,
}: {
  card: CreatorSuggestionWire;
  selected: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={selected}
      className={cn(
        "group relative flex w-full flex-col gap-2 rounded-xl border p-4 text-left transition-[background-color,border-color,opacity,box-shadow] touch-manipulation",
        "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        selected
          ? "border-primary/50 bg-primary/[0.06] hover:border-primary/80 hover:bg-primary/[0.1]"
          : "border-dashed bg-transparent opacity-60 hover:bg-accent/40 hover:opacity-90",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute right-3 top-3 flex size-[22px] items-center justify-center rounded-full transition-colors",
          selected
            ? "bg-primary text-primary-foreground"
            : "border-[1.5px] border-muted-foreground/50 bg-transparent",
        )}
      >
        {selected ? <Check className="size-3.5" strokeWidth={3} /> : null}
      </span>
      <span className={cn("pr-8 text-[15.5px] font-semibold leading-snug", selected ? "" : "text-muted-foreground")}>
        {card.name}
      </span>
      <span className="text-pretty text-[13px] italic leading-snug text-foreground/85">{card.hook}</span>
      <span className="text-pretty text-[12.5px] leading-relaxed text-muted-foreground">{card.blurb}</span>
      {card.tags.length > 0 ? (
        <span className="mt-auto flex flex-wrap gap-1.5 pt-1">
          {card.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-full border bg-background/40 px-2.5 py-0.5 text-[11px] text-muted-foreground"
            >
              {tag}
            </span>
          ))}
        </span>
      ) : null}
    </button>
  );
}

/** One card mid-write — a seat held for a card the dealer is writing right now.
 *  `index` only staggers the shimmer so a grid of them doesn't strobe in unison;
 *  it is not a position, and a placeholder that ends without a card means its
 *  concept was a near-twin (dropped silently, never charged). */
function WritingCard({ index }: { index: number }) {
  const delay = (index % 4) * 120;
  return (
    <div
      aria-label="suggestion writing"
      style={{ animationDelay: `${delay}ms` }}
      className="flex flex-col gap-2.5 rounded-xl border border-dashed bg-card/40 p-4 motion-reduce:[&_*]:animate-none"
    >
      <span className="inline-flex items-center gap-1.5 text-xs text-warning">
        <Loader2 className="size-3 animate-spin" aria-hidden />
        writing…
      </span>
      <span
        className="h-3 w-2/5 animate-pulse rounded bg-muted-foreground/25"
        style={{ animationDelay: `${delay}ms` }}
      />
      <span
        className="h-2.5 w-[85%] animate-pulse rounded bg-muted-foreground/20"
        style={{ animationDelay: `${delay + 150}ms` }}
      />
      <span
        className="h-2.5 w-3/5 animate-pulse rounded bg-muted-foreground/20"
        style={{ animationDelay: `${delay + 300}ms` }}
      />
    </div>
  );
}
