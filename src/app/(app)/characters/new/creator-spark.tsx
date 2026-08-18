"use client";

// SPARK (design §01) — "the only mandatory input". One box, one blue primary,
// and the idea shelf underneath. Everything else on this screen is a side door.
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
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { apiSend, ApiError } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { cn } from "@/lib/utils";
import {
  CREATOR_SUGGESTION_CAPS,
  MAX_IDEA_CHARS,
  creatorDealAcceptedWireSchema,
  creatorIdeaCreatedWireSchema,
  creatorIdeaListWireSchema,
  type CreatorIdeaWire,
  type CreatorSuggestionCap,
} from "@/lib/characters/creator-schema";
import {
  CREATOR_IDEAS_KEY,
  CreatorNoticeView,
  Price,
  creatorNotice,
  dealIdea,
  type CreatorNotice,
} from "./creator-states";
import { MANAGED_SOURCE } from "@/lib/connection/providers";
import { TaskBindingResponseSchema } from "@/lib/validators";

/** The nominee task's model-binding surface (task→model→route). The names are
 *  the REAL upstream model names (legal rule) with each model's own flat
 *  per-card price on the same pill — the pick IS the price. */
const NOMINEE_BINDING_KEY = "/api/tasks/binding?task=creator_suggestion";

/** "stuck? try" — a STATIC curated pool. Deliberately not generated: this is a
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

export function CreatorSpark({ editRef }: { editRef: string | null }) {
  const router = useRouter();
  // What the user has typed, or null while the box still shows what it was
  // seeded with. Derived rather than copied into state by an effect: "edit idea"
  // seeds from the shelf read, and a typed character must always win over it.
  const [typed, setTyped] = useState<string | null>(null);
  const [capOverride, setCapOverride] = useState<CreatorSuggestionCap | null>(null);
  const [exampleOffset, setExampleOffset] = useState(0);
  const [busyRef, setBusyRef] = useState<string | null>(null); // "" = the main button
  const [notice, setNotice] = useState<CreatorNotice | null>(null);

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
      const building = ideas.some((i) => (i.buildCounts.draft ?? 0) > 0);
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
    void apiSend("PUT", "/api/settings", { creatorMaxSuggestions: next })
      .then(() => mutate())
      .catch(() => {});
  }

  /** Deal a hand for `ref` and open its Suggestions screen. A deal already in
   *  flight (409) is a SUCCESS — cards are on their way. */
  async function dealAndOpen(ref: string, alreadyDealing: boolean) {
    if (!alreadyDealing) await withAbort((signal) => dealIdea(ref, signal));
    void mutate();
    router.push(`/characters/new?idea=${encodeURIComponent(ref)}`);
  }

  async function submit() {
    if (busyRef !== null) return;
    setBusyRef("");
    setNotice(null);
    try {
      const created = await withAbort((signal) =>
        apiSend("POST", CREATOR_IDEAS_KEY, { text }, creatorIdeaCreatedWireSchema, { signal }),
      );
      await dealAndOpen(created.idea.ref, created.idea.dealing);
    } catch (err) {
      setNotice(creatorNotice(err, DEAL_PRESS(estimate?.priceMicro ?? 0)));
    } finally {
      setBusyRef(null);
    }
  }

  /** "＋ more" straight off a shelf row — no re-typing, no screen in between. */
  async function dealMore(idea: CreatorIdeaWire) {
    if (busyRef !== null) return;
    setBusyRef(idea.ref);
    setNotice(null);
    try {
      await dealAndOpen(idea.ref, idea.dealing);
    } catch (err) {
      setNotice(creatorNotice(err, DEAL_PRESS(estimate?.priceMicro ?? 0)));
    } finally {
      setBusyRef(null);
    }
  }

  const busy = busyRef !== null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[26px] font-bold leading-tight tracking-tight">
          Who do you want to meet?
        </h1>
        <p className="text-sm text-muted-foreground">
          One rough sentence is enough — we&rsquo;ll write the rest, and you can change anything.
        </p>
      </div>

      <Textarea
        value={text}
        onChange={(e) => setTyped(e.target.value)}
        maxLength={MAX_IDEA_CHARS}
        rows={3}
        aria-label="Your idea"
        placeholder="a melancholy lighthouse keeper who talks to storms"
        className="min-h-24 rounded-[13px] border-[1.5px] bg-background p-[18px] text-[15.5px] shadow-[inset_0_2px_8px_rgba(0,0,0,0.3)]"
      />

      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
          stuck? try
        </span>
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
          onClick={() => setExampleOffset((o) => o + EXAMPLES_SHOWN)}
          className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
        >
          <RotateCw className="h-3 w-3" aria-hidden /> shuffle
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
          max suggestions
        </span>
        <span
          role="radiogroup"
          aria-label="Maximum suggestions per hand"
          className="inline-flex overflow-hidden rounded-[9px] border"
        >
          {CREATOR_SUGGESTION_CAPS.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={cap === n}
              onClick={() => setCap(n)}
              className={cn(
                "px-4 py-1.5 text-xs transition-colors pointer-coarse:min-h-11",
                cap === n
                  ? "bg-primary/[0.18] font-semibold text-foreground shadow-[inset_0_0_0_1.5px_hsl(var(--primary))]"
                  : "bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {n}
            </button>
          ))}
        </span>
        <span className="font-mono text-[10px] text-muted-foreground">
          your ceiling — we may deal fewer, you only pay for what lands
        </span>
      </div>

      <NomineeModelPicker onChanged={() => void mutate()} />

      <Button
        type="button"
        onClick={() => void submit()}
        disabled={busy || !estimate}
        className="h-auto w-full rounded-xl py-[15px] text-[15.5px] font-semibold shadow-[0_10px_30px_hsl(var(--primary)/0.3)]"
      >
        {busyRef === "" ? (
          "Dealing…"
        ) : dealMicro == null ? (
          "Suggest characters →"
        ) : (
          <span>
            Suggest up to {cap} · est. <Price micro={dealMicro} /> →
          </span>
        )}
      </Button>

      {notice ? (
        <CreatorNoticeView
          notice={notice}
          onRetry={() => void submit()}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3.5">
        <span className="font-mono text-[10.5px] leading-relaxed text-muted-foreground">
          est. = estimate, not a quote — charged per suggestion dealt, never above the cap
          {estimate ? (
            <>
              {" "}
              · building a pick is <Price micro={estimate.buildPriceMicro} />, first portrait
              included
            </>
          ) : null}{" "}
          · an empty box works too
        </span>
        <Link
          href="/characters/new?blank"
          className="shrink-0 text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
        >
          skip AI — start from a blank form →
        </Link>
      </div>

      <IdeaShelf
        ideas={data?.ideas}
        loadFailed={!data && Boolean(error)}
        dealMicro={dealMicro}
        busyRef={busyRef}
        onMore={(idea) => void dealMore(idea)}
      />
    </div>
  );
}

/** "written by" — which model deals the hand. Same pill interaction as the cap
 *  picker above; each pill carries the model's REAL name and its own per-card
 *  price, and the selection is a server-side binding (PUT /api/tasks/binding),
 *  so the button's estimate re-reads from the server after a switch — the
 *  displayed price and the frozen enqueue price share one source. Picking the
 *  admin default CLEARS the binding (the default stays admin-managed). */
function NomineeModelPicker({ onChanged }: { onChanged: () => void }) {
  const [saving, setSaving] = useState(false);
  const { data, error, mutate } = useApiQuery(NOMINEE_BINDING_KEY, TaskBindingResponseSchema, {
    revalidateOnFocus: false,
  });

  // An unreachable OPTIONAL control hides its pills but must say so — silence
  // would hide an active non-default binding the user set earlier (rule 13's
  // client half: a failed load is its own state). Dealing itself stays fully
  // usable either way; the server reads the stored binding regardless.
  if (!data && error) {
    return (
      <p role="status" className="font-mono text-[10px] text-muted-foreground">
        model options couldn&rsquo;t load — dealing still works, with your saved choice
      </p>
    );
  }
  if (!data || data.choices.length < 2) return null;

  const selected = data.binding?.model ?? data.defaultModelId ?? data.choices[0]?.id;

  function pick(id: string) {
    if (saving || id === selected) return;
    setSaving(true);
    const clears = id === data?.defaultModelId;
    void apiSend("PUT", "/api/tasks/binding", {
      task: "creator_suggestion",
      ...(clears ? { model: null } : { source: MANAGED_SOURCE, model: id }),
    })
      .then(() => mutate())
      .then(() => onChanged())
      .catch(() => {})
      .finally(() => setSaving(false));
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
        written by
      </span>
      <span role="radiogroup" aria-label="Suggestion model" className="inline-flex flex-wrap overflow-hidden rounded-[9px] border">
        {data.choices.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={selected === m.id}
            disabled={saving}
            onClick={() => pick(m.id)}
            title={m.description}
            className={cn(
              "px-3.5 py-1.5 text-xs transition-colors pointer-coarse:min-h-11",
              selected === m.id
                ? "bg-primary/[0.18] font-semibold text-foreground shadow-[inset_0_0_0_1.5px_hsl(var(--primary))]"
                : "bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            {m.name}
            {m.flatPerCardMicro != null ? (
              <span className="ml-1.5 font-mono text-[10px] opacity-80">
                <Price micro={m.flatPerCardMicro} />
                /card
              </span>
            ) : null}
          </button>
        ))}
      </span>
    </div>
  );
}

/** "Your ideas" — the shelf. The idea IS the shelf: every row reopens its cast
 *  or grows it in place, never a per-section detail (design §01). */
function IdeaShelf({
  ideas,
  loadFailed,
  dealMicro,
  busyRef,
  onMore,
}: {
  ideas: CreatorIdeaWire[] | undefined;
  loadFailed: boolean;
  dealMicro: number | null;
  busyRef: string | null;
  onMore: (idea: CreatorIdeaWire) => void;
}) {
  // "Couldn't load" is its own state, never "you have no ideas" (rule 13).
  if (loadFailed) {
    return (
      <div className="border-t pt-4">
        <p role="status" className="font-mono text-[10.5px] text-muted-foreground">
          Couldn&rsquo;t load your ideas — they&rsquo;re still there. Reload to try again.
        </p>
      </div>
    );
  }
  if (!ideas?.length) return null;

  return (
    <div className="flex flex-col gap-2.5 border-t pt-[18px]">
      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
        Your ideas
      </span>
      {ideas.map((idea) => {
        const building = idea.buildCounts.draft ?? 0;
        const ready = idea.buildCounts.ready ?? 0;
        return (
          <div
            key={idea.ref}
            className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5"
          >
            <CastAvatars paths={idea.castAvatars} />
            <span className="min-w-40 flex-1 text-[12.5px] text-foreground/85">
              {idea.text ? (
                <>&ldquo;{idea.text}&rdquo;</>
              ) : (
                <span className="italic text-muted-foreground">pure inspiration — no words</span>
              )}
            </span>
            {idea.dealing ? (
              <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-warning">
                ⏳ dealing
              </span>
            ) : null}
            {building > 0 ? (
              <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-warning">
                ⏳ {building} building
              </span>
            ) : null}
            <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-muted-foreground">
              ✓ {ready} · cast {idea.castCount}
            </span>
            <Link
              href={`/characters/new?idea=${encodeURIComponent(idea.ref)}&view=cast`}
              className="shrink-0 rounded-lg border bg-card px-3 py-1.5 text-[11.5px] transition-colors hover:bg-accent pointer-coarse:min-h-11"
            >
              open cast
            </Link>
            <button
              type="button"
              disabled={busyRef !== null}
              onClick={() => onMore(idea)}
              className="shrink-0 whitespace-nowrap rounded-lg border bg-card px-3 py-1.5 text-[11.5px] transition-colors hover:bg-accent disabled:opacity-50 pointer-coarse:min-h-11"
            >
              {busyRef === idea.ref ? (
                "dealing…"
              ) : dealMicro == null ? (
                "＋ more"
              ) : (
                <>
                  ＋ more · est. <Price micro={dealMicro} />
                </>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** The row's stacked cast thumbnails (first three). A member whose portrait is
 *  still rendering contributes a null, so the strip and the count agree.
 *  Takes ready-made `/api/avatar/<cardId>` paths from the wire — see
 *  `castAvatars` in creator-schema for why these are not hashes. */
function CastAvatars({ paths }: { paths: (string | null)[] }) {
  if (!paths.length) return null;
  return (
    <span className="flex shrink-0 -space-x-2.5">
      {paths.map((hash, i) =>
        hash ? (
          // eslint-disable-next-line @next/next/no-img-element -- /api/avatar/<cardId> is a withUser-gated route
          <img
            key={`${i}-${hash}`}
            src={hash}
            alt=""
            className="size-[26px] rounded-full border-[1.5px] border-card object-cover"
          />
        ) : (
          <span
            key={`pending-${i}`}
            aria-hidden
            className="size-[26px] rounded-full border-[1.5px] border-card bg-muted"
          />
        ),
      )}
    </span>
  );
}
