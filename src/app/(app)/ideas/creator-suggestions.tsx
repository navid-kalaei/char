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

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { mutate as globalMutate } from "swr";
import { ApiError, apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { Button } from "@/components/ui/button";
import { creatorIdeaCastUrl, creatorIdeaSparkUrl, creatorIdeasUrl } from "@/lib/app-urls";
import { cn } from "@/lib/utils";
import { ideaCastApi, ideaDealApi, suggestionSkipApi } from "@/lib/api-urls";
import {
  creatorBuildAcceptedWireSchema,
  creatorDealAcceptedWireSchema,
  creatorIdeaDetailWireSchema,
  type CreatorSuggestionWire,
} from "@/lib/characters/creator-schema";
import {
  CREATOR_IDEAS_KEY,
  CreatorNoticeView,
  DealMoreLabel,
  Price,
  creatorIdeaKey,
  creatorNotice,
  type CreatorNotice,
  requiredMicroOf,
} from "./creator-states";

/** Poll cadence while a hand is being dealt — the app's one live-update pattern.
 *  Tight, because the whole hand generates in parallel server-side: a slow poll
 *  is what made a parallel deal LOOK sequential. */
const POLL_MS = 1_500;

/** Per-press hand sizes for "More" — rendered as pills, filtered to the cap.
 *  A pick is LOCAL to this screen and rides the deal request as `{ count }`;
 *  it never writes the sticky settings cap (that stays the account ceiling the
 *  server clamps to). */
const MORE_COUNTS = [1, 2, 4, 6, 8] as const;

/**
 * The bar's leading words. Pure and exported so the money copy is unit-tested
 * rather than eyeballed: one pick names the character (it must never feel like
 * batch tooling), several count them, none is the disabled state.
 */
export function buildBarLead(names: string[]): string {
  if (names.length === 0) return "Build characters";
  const [first] = names;
  return names.length === 1 && first ? `Build ${first}` : `Build ${names.length} characters`;
}

/** Why seats stayed empty, from the deal's OWN classified reason — the old
 *  sentence always blamed "near-twins" (a drop that is switched off), even
 *  when the real cause was a balance that couldn't hold the hand. */
function shortfallSentence(s: { missing: number; of: number }, failure: string | null): string {
  const lead = s.missing === s.of ? "None of that hand landed" : `${s.missing} of that hand didn’t land`;
  if (failure === "insufficient_balance") {
    return `${lead} — your balance couldn’t hold ${s.missing === s.of ? "a card" : "the rest"} (each card is held at its ceiling while it is written, then charged less). Add credit to deal a full hand. Nothing was charged for the missing cards.`;
  }
  if (failure === "unavailable") {
    return `${lead} — the suggestion model is unavailable right now. Nothing was charged; try again shortly.`;
  }
  return `${lead} — a card that fails mid-write is dropped and never charged. “More” deals again.`;
}

export function CreatorSuggestions({ ideaRef }: { ideaRef: string }) {
  const router = useRouter();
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
  const buildMicro = estimate?.buildPriceMicro ?? null;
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

  function toggle(id: string) {
    setUnpicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function dealMore() {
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
      setNotice(creatorNotice(err, { count, priceMicro: buildMicro ?? 0, noun: "character" }));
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

  if (!data) {
    return error ? (
      <p role="alert" className="text-sm text-muted-foreground">
        Couldn’t load this idea — nothing was lost.{" "}
        <Link href={creatorIdeasUrl()} className="text-primary hover:underline">
          Back to your ideas
        </Link>
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">Loading…</p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="text-xl font-bold tracking-tight">
            Suggestions for your idea — tap to drop any you don’t want
          </h1>
          <span className="font-mono text-[11px] text-muted-foreground">
            {idea?.text ? <>“{idea.text}”</> : <em>pure inspiration — no words</em>}{" "}
            <Link
              href={creatorIdeaSparkUrl(ideaRef)}
              className="underline decoration-border underline-offset-[3px] hover:text-foreground"
            >
              edit idea
            </Link>
            {/* The way back to what this idea already built (audit §3.6). */}
            {idea && idea.castCount > 0 ? (
              <>
                {" · "}
                <Link
                  href={creatorIdeaCastUrl(ideaRef)}
                  className="underline decoration-border underline-offset-[3px] hover:text-foreground"
                >
                  Cast · {idea.castCount} →
                </Link>
              </>
            ) : null}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {/* Same pill interaction as Spark's cap picker, but LOCAL: this sets
              only the next press's hand size, never the account setting. */}
          <span
            role="radiogroup"
            aria-label="How many more suggestions"
            className="inline-flex overflow-hidden rounded-[9px] border"
          >
            {MORE_COUNTS.filter((n) => n <= (estimate?.cap ?? 0)).map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={(count ?? estimate?.cap) === n}
                disabled={busy}
                onClick={() => setCount(n)}
                className={cn(
                  "px-3 py-1.5 text-xs transition-colors disabled:opacity-50 pointer-coarse:min-h-11",
                  (count ?? estimate?.cap) === n
                    ? "bg-primary/[0.18] font-semibold text-foreground shadow-[inset_0_0_0_1.5px_hsl(var(--primary))]"
                    : "bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {n}
              </button>
            ))}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void dealMore()}
            className="whitespace-nowrap rounded-[9px] border bg-card px-3.5 py-1.5 text-[11.5px] transition-colors hover:bg-accent disabled:opacity-50 pointer-coarse:min-h-11"
          >
            <DealMoreLabel
              micro={estimate ? estimate.priceMicro * (count ?? estimate.cap) : null}
            />
          </button>
        </div>
      </div>

      {notice ? (
        <CreatorNoticeView
          notice={notice}
          onRetry={() => void dealMore()}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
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
        {!deck.length && !dealing && !writing ? (
          <p className="text-sm text-muted-foreground sm:col-span-2">
            No suggestions on this idea right now — deal a hand with “More”.
          </p>
        ) : null}
      </div>

      {shortfall && !dealing ? (
        <p role="status" className="font-mono text-[10.5px] leading-relaxed text-warning">
          {shortfallSentence(shortfall, data.lastDealFailure)}
        </p>
      ) : null}

      <span className="font-mono text-[10px] leading-relaxed text-muted-foreground">
        the hand is written in parallel and cards fill in as they land; a card that fails is
        never charged; “More” keeps dealing
      </span>

      {/* §07: on a phone the Build bar STICKS to the bottom and the card scrolls
          under it — the deck can be long and the bar is the whole point of the
          screen. Same shape the character form's save bar already uses: parked
          above AppNav's mobile tab bar, safe-area aware, and plain flow again
          from `sm` up. The `-mx-6 px-6` bleed matches this card's own padding
          (character-creator.tsx), so the bar spans the card edge to edge. */}
      <div className="sticky bottom-[calc(64px+env(safe-area-inset-bottom))] z-10 -mx-6 flex flex-wrap items-center gap-3 border-t bg-card/95 px-6 py-3 backdrop-blur-sm sm:static sm:mx-0 sm:bg-transparent sm:px-0 sm:pt-4 sm:backdrop-blur-none">
        <button
          type="button"
          disabled={busy}
          onClick={() => void build({ asWritten: true })}
          className="text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground disabled:opacity-50 pointer-coarse:min-h-11"
        >
          {/* The §02 escape hatch. It STARTS A PAID BUILD from the raw idea —
              lead with the verb and point forward: the old "← none of these"
              wore a back-link costume, and its tap charged the build price and
              opened a sheet already writing (a real owner-reported misread). */}
          Build my idea as written instead
          {buildMicro == null ? null : (
            <>
              {" "}
              · est. <Price micro={buildMicro} />
            </>
          )}{" "}
          →
        </button>
        <Button
          type="button"
          disabled={busy || pickedCards.length === 0}
          onClick={() => void build({ suggestionRefs: pickedCards.map((c) => c.id) })}
          className="ml-auto h-auto rounded-[11px] px-6 py-3 text-sm font-semibold shadow-[0_10px_30px_hsl(var(--primary)/0.3)]"
        >
          {/* ONE inline child: the Button is a flex container, and whitespace-only
              text nodes between flex items collapse. */}
          <span>
            {buildBarLead(pickedCards.map((c) => c.name))}
            {buildMicro != null && pickedCards.length > 0 ? (
              <>
                {" "}
                · est. <Price micro={buildMicro * pickedCards.length} /> →
              </>
            ) : null}
          </span>
        </Button>
      </div>
    </div>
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
        "relative flex flex-col gap-2 rounded-xl border p-4 text-left transition-colors",
        selected
          ? "border-[1.5px] border-primary bg-primary/[0.07] shadow-[0_0_0_3px_hsl(var(--primary)/0.12)]"
          : "bg-card hover:bg-accent/40",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute right-3 top-3 flex size-[21px] items-center justify-center rounded-[7px] text-[11px]",
          selected
            ? "bg-primary text-primary-foreground"
            : "border-[1.5px] border-border bg-card",
        )}
      >
        {selected ? "✓" : ""}
      </span>
      <span className="pr-8 text-[15.5px] font-bold">{card.name}</span>
      <span className="text-xs italic text-muted-foreground">{card.hook}</span>
      <span className="text-[12.5px] leading-relaxed text-foreground/80">{card.blurb}</span>
      <span className="flex flex-wrap gap-1.5">
        {card.tags.map((tag) => (
          <span
            key={tag}
            className="rounded-full border bg-card px-2.5 py-0.5 font-mono text-[10px] text-muted-foreground"
          >
            {tag}
          </span>
        ))}
      </span>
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
      // self-start: a seat keeps its own small height instead of stretching to
      // match a long card beside it in the same grid row.
      className="flex flex-col gap-2.5 self-start rounded-xl border border-dashed bg-card/40 p-4"
    >
      <span className="font-mono text-[10px] text-muted-foreground">writing…</span>
      <span
        className="h-2.5 w-2/5 animate-pulse rounded bg-muted-foreground/25"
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
