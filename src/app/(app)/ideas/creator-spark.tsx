"use client";

// SPARK (design §01) — "the only mandatory input". One box, ONE priced split
// button whose mode menu says what a press does — "See N suggestions first"
// (deal, then pick) or "Create N characters" (deal and build every card, the
// cast page's same `creatorAutoBuild` setting) — one outline peer ("Write it
// yourself" → the blank editor), the money rule said ONCE at the bottom, and
// the idea shelf linked beside the title. Everything else on this screen is a
// nudge, never a step. The separate "Create this character" button (one
// character built straight from the sentence) was replaced by the mode menu
// (owner decision 2026-10-03).
//
// The three contracts the annotations make load-bearing here:
//   • the idea is stored VERBATIM and an exact re-type REOPENS it (the server's
//     upsert decides that; this screen just submits the sentence);
//   • the cap is the user's spend CEILING, sticky per account — it lives in the
//     settings doc (PUT /api/settings), and the server re-reads it when dealing,
//     so this control can never widen a batch by lying;
//   • the price sits IN the button before the tap, from the server estimate —
//     never a confirmation dialog after it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RotateCw } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { apiSend } from "@/lib/api-client";
import { takeStartFromIdea } from "@/lib/start-from-idea";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  CHARACTER_NEW_PATH,
  creatorIdeaCastUrl,
  creatorIdeasUrl,
  creatorIdeaUrl,
} from "@/lib/app-urls";
import { cn, TOUCH_ZONE } from "@/lib/utils";
import { ScrollRow } from "@/components/ui/scroll-row";
import {
  CREATOR_SUGGESTION_CAPS,
  MAX_IDEA_CHARS,
  creatorIdeaCreatedWireSchema,
  creatorIdeaListWireSchema,
  type CreatorSuggestionCap,
} from "@/lib/characters/creator-schema";
import {
  CREATOR_IDEAS_KEY,
  CreatorNoticeView,
  CreatorPriceNote,
  DealModeMenu,
  RoughPrice,
  SuggestionDeal,
  creatorNotice,
  dealIdea,
  type CreatorNotice,
  requiredMicroOf,
} from "./creator-states";
import { SETTINGS_API } from "@/lib/api-urls";

/** "Try:" — REAL sentences: the user's own shelf first, then other accounts'
 *  ideas that became a live published character (`examples` on the shelf
 *  read). This static pool only pads the row while those are too few to fill
 *  it. Deliberately not generated: this is a nudge, and no tap on this screen
 *  may cost money before the priced one. */
const FALLBACK_EXAMPLES = [
  "rival ace pilot who hates losing to you",
  "retired villain running a flower shop",
  "a melancholy lighthouse keeper who talks to storms",
  "the ship's AI that has started lying to protect you",
  "a knight who lost her god and kept the armour",
  "night-shift barista who remembers every regular's story",
  "an exiled prince tending someone else's orchard",
  "the detective who only takes cases nobody believes",
] as const;
const EXAMPLES_SHOWN = 2;

/** How often the shelf re-reads while something is live. Same cadence as the
 *  studio's queue poll — the app has one live-update pattern. */
const POLL_MS = 3_000;
/** `draft` means "building" OR "abandoned" (slice 1's contract), so a poll keyed
 *  on it alone would spin forever on a dead build. Bound it to a window after
 *  arrival: a live build moves within that, an abandoned one never will. */
const BUILD_TAIL_MS = 3 * 60_000;

/** What a refused DEAL actually needed: one card. The dealer reserves per card
 *  and simply deals fewer when the wallet is thin, so it 402s only at zero. */
const DEAL_PRESS = (priceMicro: number) => ({ count: 1, priceMicro, noun: "suggestion" });

export function CreatorSpark({
  editRef,
  autoBuild: savedAutoBuild,
}: {
  editRef: string | null;
  /** The button's remembered mode (settings `creatorAutoBuild`), server-read. */
  autoBuild: boolean;
}) {
  const router = useRouter();
  // Same setting, same optimistic save as the cast page's menu: a lost save
  // only forgets a default — every press sends its mode explicitly.
  const [autoBuild, setAutoBuild] = useState(savedAutoBuild);
  const chooseMode = (next: boolean) => {
    setAutoBuild(next);
    void apiSend("PUT", SETTINGS_API, { creatorAutoBuild: next }).catch(() => {});
  };
  // What the user has typed, or null while the box still shows what it was
  // seeded with. Derived rather than copied into state by an effect: "edit idea"
  // seeds from the shelf read, and a typed character must always win over it.
  const [typed, setTyped] = useState<string | null>(null);
  const [capOverride, setCapOverride] = useState<CreatorSuggestionCap | null>(null);
  const [exampleOffset, setExampleOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<CreatorNotice | null>(null);

  // Stamped after mount (not during render — Date.now() is impure there).
  const mountedAt = useRef(0);
  useEffect(() => {
    mountedAt.current = Date.now();
  }, []);
  // "Start from this idea" (a public character page) hands its sentence over
  // through a one-shot sessionStorage key (lib/start-from-idea) — read ONCE on
  // mount, into `typed`, so it behaves exactly like something the user pasted.
  // In an effect, not the initializer: sessionStorage is unavailable during SSR
  // and reading it in render would hydrate-mismatch (the clone-to-edit shape).
  useEffect(() => {
    const stashed = takeStartFromIdea();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot external-store read, see above
    if (stashed !== null) setTyped(stashed);
  }, []);
  // Rule 12: every request this screen starts dies with it.
  const aborts = useRef(new Set<AbortController>());
  useEffect(() => {
    const set = aborts.current;
    return () => set.forEach((c) => c.abort());
  }, []);

  const { data, error, mutate } = useApiQuery(CREATOR_IDEAS_KEY, creatorIdeaListWireSchema, {
    revalidateOnFocus: false,
    refreshInterval: (latest) => {
      const ideas = latest?.ideas ?? [];
      if (ideas.some((i) => i.dealing)) return POLL_MS;
      // `buildingCount`, never a DRAFT tally — a stalled build stays DRAFT and
      // would keep this poll running forever (fix 2026-09-07).
      const building = ideas.some((i) => i.buildingCount > 0);
      return building && Date.now() - mountedAt.current < BUILD_TAIL_MS ? POLL_MS : 0;
    },
  });

  // "edit idea" comes back here with the sentence prefilled. The shelf read
  // already carries every idea's text, so this costs no extra request.
  const seedText = editRef ? (data?.ideas.find((i) => i.ref === editRef)?.text ?? "") : "";
  const text = typed ?? seedText;

  const estimate = data?.estimate;
  // The checked pill claims to be the user's SETTING, so it must never be
  // guessed: until the estimate lands (it carries the server-read cap), NO pill
  // is checked — rendering the write-path default here flashed "6" over a real
  // "4" on every fresh load (fragility rule 13's client half).
  const cap = capOverride ?? estimate?.cap ?? null;
  // Priced from the CAP the button shows, so an optimistic cap change and its
  // price can never disagree for a tick. NULL until the estimate lands: a price
  // we haven't read yet must never render as a free "$0.00" (fragility rule 7).
  const dealMicro = estimate && cap != null ? estimate.priceMicro * cap : null;

  const pool = useMemo(() => {
    const real = [...(data?.ideas.map((i) => i.text) ?? []), ...(data?.examples ?? [])];
    const seen = new Set<string>();
    return [...real, ...(real.length < EXAMPLES_SHOWN ? FALLBACK_EXAMPLES : [])].filter(
      (t) => t !== "" && !seen.has(t) && seen.add(t),
    );
  }, [data]);
  const examples = useMemo(
    () =>
      Array.from(
        { length: Math.min(EXAMPLES_SHOWN, pool.length) },
        (_, i) => pool[(exampleOffset + i) % pool.length] ?? "",
      ),
    [pool, exampleOffset],
  );
  // The box's ghost text is a real sentence too — the one AFTER the chips in
  // the rotation, so it never repeats a chip (the two wrap onto each other only
  // while the pool is that small).
  const placeholderExample = pool[(exampleOffset + EXAMPLES_SHOWN) % pool.length] ?? FALLBACK_EXAMPLES[0];

  const withAbort = useCallback(async <T,>(run: (signal: AbortSignal) => Promise<T>) => {
    const controller = new AbortController();
    aborts.current.add(controller);
    try {
      return await run(controller.signal);
    } finally {
      aborts.current.delete(controller);
    }
  }, []);

  function setCap(next: CreatorSuggestionCap) {
    setCapOverride(next);
    // Optimistic, exactly like the studio's settings pill: the server re-reads
    // this doc on every deal, so a failed save self-heals on the next load.
    void apiSend("PUT", SETTINGS_API, { creatorMaxSuggestions: next })
      .then(() => mutate())
      .catch(() => {});
  }

  /** Deal a hand for `ref` and open the idea's own page. A deal already in
   *  flight (409) is a SUCCESS — cards are on their way. */
  async function dealAndOpen(ref: string, alreadyDealing: boolean) {
    if (!alreadyDealing) await withAbort((signal) => dealIdea(ref, signal));
    void mutate();
    router.push(creatorIdeaUrl(ref));
  }

  /** Store the sentence (an exact re-type REOPENS its idea), then deal: to
   *  pick on the idea page, or — Create directly — to build every card, on the
   *  cast page where they grow. Retry re-posts the same text and reopens the
   *  same idea, so it never forks one. */
  async function submit() {
    if (busy) return;
    const mode = autoBuild;
    setBusy(true);
    setNotice(null);
    try {
      const created = await withAbort((signal) =>
        apiSend("POST", CREATOR_IDEAS_KEY, { text }, creatorIdeaCreatedWireSchema, { signal }),
      );
      const ref = created.idea.ref;
      if (!mode) {
        await dealAndOpen(ref, created.idea.dealing);
        return;
      }
      await withAbort((signal) => dealIdea(ref, signal, undefined, true));
      void mutate();
      router.push(creatorIdeaCastUrl(ref));
    } catch (err) {
      const n = cap ?? 1;
      setNotice(
        mode
          ? // All-or-nothing: requiredMicro is the TOTAL, shared out per
            // character (the cast page's same mapping).
            creatorNotice(err, { count: n, priceMicro: Math.ceil(requiredMicroOf(err, 0) / n), noun: "character" })
          : creatorNotice(err, DEAL_PRESS(requiredMicroOf(err, estimate?.priceMicro ?? 0))),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-balance text-[26px] font-bold leading-tight tracking-tight">
            Who do you want to meet?
          </h1>
          <p className="text-sm text-muted-foreground">
            One rough sentence is enough. We write the rest, and you can change anything.
          </p>
        </div>
        {/* The shelf lives on its own page (/ideas) — the URL tree's index. A
            return path belongs beside the title, not under the disclaimer.
            Shown only once the shelf read says there IS one. */}
        {(data?.ideas.length ?? 0) > 0 ? (
          <Link
            href={creatorIdeasUrl()}
            className={cn(
              TOUCH_ZONE,
              "shrink-0 text-xs text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground",
            )}
          >
            Your ideas ({data?.ideas.length}) →
          </Link>
        ) : null}
      </div>

      <Textarea
        value={text}
        onChange={(e) => setTyped(e.target.value)}
        maxLength={MAX_IDEA_CHARS}
        rows={3}
        aria-label="Your idea"
        placeholder={`${placeholderExample} — or leave it blank and we'll surprise you`}
        className="min-h-24 rounded-[13px] border-[1.5px] bg-background p-[18px] text-[15.5px] shadow-[inset_0_2px_8px_rgba(0,0,0,0.3)]"
      />

      {/* ph-no-capture: other accounts' idea sentences are prompt text. */}
      {/* ONE scrolling line (the shared ScrollRow), not a wrapping pile: on a
          phone the chips were three ragged rows of 44px bubbles between the
          box and the button (M-16). -mx/px: the row bleeds to the card's edge
          so a chip can be seen sliding off it. */}
      <ScrollRow className="ph-no-capture -mx-5 items-center gap-2 px-5 text-xs text-muted-foreground sm:-mx-7 sm:px-7">
        <span>Try:</span>
        {examples.map((example) => (
          <button
            key={example}
            type="button"
            onClick={() => setTyped(example)}
            title={example}
            // A chip is a nudge, not a reader: a long sentence is cropped with
            // an ellipsis (CSS, so the accessible name stays the full text).
            // Shown AS STORED — `{{user}}` stays literal here (owner decision
            // 2026-09-26): the chip is a sentence to copy and edit, and the
            // template is what a tap puts in the box.
            className="max-w-[32ch] truncate rounded-full border bg-card px-3 py-1.5 text-xs text-foreground/85 transition-colors hover:bg-accent pointer-coarse:min-h-9"
          >
            {example}
          </button>
        ))}
        <button
          type="button"
          aria-label="Shuffle examples"
          onClick={() => setExampleOffset((o) => o + EXAMPLES_SHOWN)}
          className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-9"
        >
          <RotateCw className="h-3 w-3" aria-hidden /> shuffle
        </button>
      </ScrollRow>

      {/* Two paths, two weights: the TONAL paid split button, and the manual
          door as an outline below a labelled divider. The price note sits
          with the paid action it explains. */}
      <div className="flex flex-col gap-3">
        {/* ONE split control, so the count visibly belongs to the button it
            prices. The pills are the user's sticky CAP — the server re-reads
            it on every deal, so the button's count and price can never
            disagree; the chevron menu picks what a press does. */}
        <SuggestionDeal
          block
          counts={CREATOR_SUGGESTION_CAPS}
          value={cap}
          onChange={setCap}
          onPress={() => void submit()}
          busy={busy}
          disabled={!estimate}
          pickerLabel={autoBuild ? "How many characters" : "How many suggestions"}
          menu={<DealModeMenu autoBuild={autoBuild} onChange={chooseMode} disabled={busy} />}
          label={
            busy ? (
              autoBuild ? "Starting…" : "Writing suggestions…"
            ) : autoBuild ? (
              <>
                Create {cap == null ? "" : `${cap} `}characters
                {estimate && cap != null ? (
                  <>
                    {" · "}
                    <RoughPrice micro={(estimate.priceMicro + estimate.buildPriceMicro) * cap} />
                  </>
                ) : null}
              </>
            ) : (
              <>
                See {cap == null ? "" : `${cap} `}suggestions first
                {dealMicro == null ? null : (
                  <>
                    {" · "}
                    <RoughPrice micro={dealMicro} />
                  </>
                )}
              </>
            )
          }
        />

        <CreatorPriceNote estimate={estimate} />
        {!data && error ? (
          // "Couldn't load" is its own state (rule 13): the priced buttons stay
          // disabled without the estimate, so say why — right under them.
          <p role="status" className="text-xs text-muted-foreground">
            Couldn’t load your creator settings — reload to try again.
          </p>
        ) : null}
      </div>

      {notice ? (
        <CreatorNoticeView
          notice={notice}
          onRetry={() => void submit()}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {/* The manual path is a PEER of the AI one, not a footnote: the blank
          editor, every field by hand, nothing metered. (The v2 handoff drew it
          as a quiet side link; it was invisible there — promoted 2026-09-16.)
          A labelled divider makes it a separate CHOICE rather than a third
          stacked slab competing with Create. */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden>
          <span className="h-px flex-1 bg-border" />
          or
          <span className="h-px flex-1 bg-border" />
        </div>
        {/* Phone: stacked and centred under the centred "or" (left-aligned it
            hung off one side of a full-width column). From sm: one row, left. */}
        <div className="flex flex-col items-center gap-2 text-center sm:flex-row sm:flex-wrap sm:gap-x-4 sm:text-left">
          <Link
            href={CHARACTER_NEW_PATH}
            className={cn(buttonVariants({ variant: "outline" }), "rounded-xl px-5 font-semibold pointer-coarse:min-h-11")}
          >
            Write it yourself →
          </Link>
          <p className="text-xs text-muted-foreground">Every field by hand. Nothing charged.</p>
        </div>
      </div>
    </div>
  );
}
