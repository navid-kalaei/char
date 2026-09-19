"use client";

// SPARK (design §01) — "the only mandatory input". One box, one blue primary
// ("Create this character" — straight from the sentence), one violet secondary
// ("Suggest N variations first"), one outline peer ("Write it yourself" → the
// blank editor), the money rule said ONCE at the bottom, and the idea shelf
// linked beside the title. Everything else on this screen is a nudge, never a
// step. Create is primary because most people who type a sentence want THAT
// character (owner decision 2026-09-18); suggestions are the browse path.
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
import { RotateCw, Sparkles } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  CHARACTER_NEW_PATH,
  creatorIdeaCastUrl,
  creatorIdeasUrl,
  creatorIdeaUrl,
} from "@/lib/app-urls";
import { cn } from "@/lib/utils";
import {
  CREATOR_SUGGESTION_CAPS,
  MAX_IDEA_CHARS,
  creatorBuildAcceptedWireSchema,
  creatorIdeaCreatedWireSchema,
  creatorIdeaListWireSchema,
  type CreatorSuggestionCap,
} from "@/lib/characters/creator-schema";
import {
  CREATOR_IDEAS_KEY,
  CreatorNoticeView,
  CreatorPriceNote,
  Price,
  RoughPrice,
  creatorNotice,
  dealIdea,
  type CreatorNotice,
  requiredMicroOf,
} from "./creator-states";
import { SETTINGS_API, ideaCastApi } from "@/lib/api-urls";

/** "Try:" — a STATIC curated pool. Deliberately not generated: this is a
 *  nudge, and no tap on this screen may cost money before the priced one. */
const EXAMPLES = [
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

/** The two paid buttons on this screen. */
type Press = "create" | "suggest";

export function CreatorSpark({ editRef }: { editRef: string | null }) {
  const router = useRouter();
  // What the user has typed, or null while the box still shows what it was
  // seeded with. Derived rather than copied into state by an effect: "edit idea"
  // seeds from the shelf read, and a typed character must always win over it.
  const [typed, setTyped] = useState<string | null>(null);
  const [capOverride, setCapOverride] = useState<CreatorSuggestionCap | null>(null);
  const [exampleOffset, setExampleOffset] = useState(0);
  const [pressing, setPressing] = useState<Press | null>(null);
  // Which button the notice belongs to, so its Retry repeats THAT press.
  const [notice, setNotice] = useState<{ press: Press; view: CreatorNotice } | null>(null);

  // Stamped after mount (not during render — Date.now() is impure there).
  const mountedAt = useRef(0);
  useEffect(() => {
    mountedAt.current = Date.now();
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

  const examples = useMemo(
    () =>
      Array.from(
        { length: EXAMPLES_SHOWN },
        (_, i) => EXAMPLES[(exampleOffset + i) % EXAMPLES.length] ?? "",
      ),
    [exampleOffset],
  );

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

  /** Store the sentence (an exact re-type REOPENS its idea), then either
   *  create one character from it as written, or deal suggestions. A retry
   *  after a failed create re-posts the same text, reopens the same idea, and
   *  only then creates — the failed create charged nothing. */
  async function submit(press: Press) {
    if (pressing !== null) return;
    setPressing(press);
    setNotice(null);
    try {
      const created = await withAbort((signal) =>
        apiSend("POST", CREATOR_IDEAS_KEY, { text }, creatorIdeaCreatedWireSchema, { signal }),
      );
      const ref = created.idea.ref;
      if (press === "suggest") {
        await dealAndOpen(ref, created.idea.dealing);
        return;
      }
      await withAbort((signal) =>
        apiSend("POST", ideaCastApi(ref), { asWritten: true }, creatorBuildAcceptedWireSchema, { signal }),
      );
      void mutate();
      // Same landing as every other create: the cast page, where the card grows.
      router.push(creatorIdeaCastUrl(ref));
    } catch (err) {
      setNotice({
        press,
        view:
          press === "suggest"
            ? creatorNotice(err, DEAL_PRESS(requiredMicroOf(err, estimate?.priceMicro ?? 0)))
            : creatorNotice(err, { count: 1, priceMicro: estimate?.buildPriceMicro ?? 0, noun: "character" }),
      });
    } finally {
      setPressing(null);
    }
  }

  const busy = pressing !== null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[26px] font-bold leading-tight tracking-tight">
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
            className="shrink-0 text-xs text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground pointer-coarse:min-h-11"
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
        placeholder="a melancholy lighthouse keeper who talks to storms — or leave it blank and we'll surprise you"
        className="min-h-24 rounded-[13px] border-[1.5px] bg-background p-[18px] text-[15.5px] shadow-[inset_0_2px_8px_rgba(0,0,0,0.3)]"
      />

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>Try:</span>
        {examples.map((example) => (
          <button
            key={example}
            type="button"
            onClick={() => setTyped(example)}
            className="rounded-full border bg-card px-3 py-1.5 text-xs text-foreground/85 transition-colors hover:bg-accent pointer-coarse:min-h-11"
          >
            {example}
          </button>
        ))}
        <button
          type="button"
          aria-label="Shuffle examples"
          onClick={() => setExampleOffset((o) => o + EXAMPLES_SHOWN)}
          className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
        >
          <RotateCw className="h-3 w-3" aria-hidden /> shuffle
        </button>
      </div>

      <div className="flex flex-col gap-2.5">
        <Button
          type="button"
          onClick={() => void submit("create")}
          disabled={busy || !estimate}
          className="h-auto w-full rounded-xl py-[15px] text-[15.5px] font-semibold shadow-[0_10px_30px_hsl(var(--primary)/0.3)]"
        >
          {/* ONE inline child: the Button is a flex container. The label follows
              the box — an empty sentence is valid and means "surprise me". */}
          <span>
            {pressing === "create" ? (
              "Creating…"
            ) : (
              <>
                {text.trim() ? "Create this character" : "Create a surprise character"}
                {estimate ? (
                  <>
                    {" · "}
                    <Price micro={estimate.buildPriceMicro} />
                  </>
                ) : null}{" "}
                →
              </>
            )}
          </span>
        </Button>
        {/* The browse path: violet (AI generation), the blue is Create's. The
            pills are the user's sticky CAP — the server re-reads it on every
            deal, so the button's count and price can never disagree with it. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            type="button"
            onClick={() => void submit("suggest")}
            disabled={busy || !estimate}
            className={cn(
              "inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-remix/60 bg-remix/15 px-4 py-3 text-sm font-semibold text-remix transition-colors pointer-coarse:min-h-11",
              "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-remix/50 disabled:opacity-60",
              !busy && "hover:border-remix hover:bg-remix/25",
            )}
          >
            <Sparkles className="size-4" aria-hidden />
            {pressing === "suggest" ? (
              "Writing suggestions…"
            ) : (
              <span>
                Or see {cap == null ? "" : `${cap} `}suggestions first
                {dealMicro == null ? null : (
                  <>
                    {" · "}
                    <RoughPrice micro={dealMicro} />
                  </>
                )}
              </span>
            )}
          </button>
          <span
            role="radiogroup"
            aria-label="How many suggestions"
            className="inline-flex overflow-hidden rounded-md border"
          >
            {CREATOR_SUGGESTION_CAPS.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={cap === n}
                onClick={() => setCap(n)}
                className={cn(
                  "px-2.5 py-1 text-xs transition-colors pointer-coarse:min-h-11",
                  cap === n
                    ? "bg-remix/20 font-semibold text-foreground"
                    : "bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {n}
              </button>
            ))}
          </span>
        </div>
      </div>

      {notice ? (
        <CreatorNoticeView
          notice={notice.view}
          onRetry={() => void submit(notice.press)}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {/* The manual path is a PEER of the AI one, not a footnote: the blank
          editor, every field by hand, nothing metered. (The v2 handoff drew it
          as a quiet side link; it was invisible there — promoted 2026-09-16.) */}
      <div className="flex flex-col gap-2">
        <Link
          href={CHARACTER_NEW_PATH}
          className={cn(
            buttonVariants({ variant: "outline" }),
            "h-auto w-full rounded-xl py-[13px] text-[15px] font-semibold",
          )}
        >
          Write it yourself →
        </Link>
        <p className="text-xs text-muted-foreground">Every field by hand. Nothing charged.</p>
      </div>

      <CreatorPriceNote estimate={estimate} />

      {!data && error ? (
        // "Couldn't load" is its own state (rule 13): the priced button stays
        // disabled without the estimate, so say why rather than sitting dumb.
        <p role="status" className="text-xs text-muted-foreground">
          Couldn’t load your creator settings — reload to try again.
        </p>
      ) : null}
    </div>
  );
}
