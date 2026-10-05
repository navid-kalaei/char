"use client";

// The bits Spark and Suggestions BOTH need: the read keys, the ✦ price span, and
// the one refusal-to-notice mapping. Two screens spend money the same way, so
// they refuse the same way too — a second copy is how one of them quietly loses
// the balance gate.
//
// Colour law (design README): green ✦ = price, amber = "you can't do this yet"
// (insufficient balance, rate brake), red = the failure moment.

import { z } from "zod";
import { ChevronDown, Loader2, Sparkles } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ApiError, apiSend } from "@/lib/api-client";
import { assertNever, cn, TOUCH_ZONE } from "@/lib/utils";
import { applyTemplating } from "@/lib/prompts/templating";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  creatorDealAcceptedWireSchema,
  type CreatorDealEstimateWire,
} from "@/lib/characters/creator-schema";
import { BalanceResponseSchema, RateLimitedBodySchema } from "@/lib/validators";
import { usdFromMicro, usdRoughFromMicro } from "@/components/images/price";
import { GenerationFailed, InsufficientBalance } from "@/components/images/image-states";
import { BILLING_BALANCE_API, IDEAS_API, castMemberApi, ideaApi, ideaDealApi } from "@/lib/api-urls";

/** The shelf read — a literal shared by the screen that renders it and every
 *  action that has to refresh it (shared-key discipline). */
export const CREATOR_IDEAS_KEY = IDEAS_API;

export function creatorIdeaKey(ideaRef: string): string {
  return ideaApi(ideaRef);
}

/** One cast member's API root — the sheet's poll target; its action endpoints
 *  (`/card`, `/look`, `/portrait`, `/portraits`, `/avatar`, `/sections/…`)
 *  all hang off it, so the member's whole wire surface derives from ONE spell
 *  of the path. */
export function castMemberKey(ideaRef: string, memberRef: string): string {
  return castMemberApi(ideaRef, memberRef);
}

/**
 * Deal a hand of suggestions for one idea. THE spend path behind every "＋
 * more" in the product — Spark's shelf row (§01) and the Cast grid's dashed
 * card (§05b) — because two buttons that take the same money must take it the
 * same way, 409 included.
 *
 * A 409 is a SUCCESS: it means a deal is already in flight for this idea (the
 * `creator_deal_live_uq` invariant), so cards are on their way and the caller
 * should open the screen exactly as if it had started one.
 */
/** Per-press hand sizes for "More" — rendered as pills, filtered to the cap.
 *  A pick is LOCAL to the screen and rides the deal request as `{ count }`;
 *  it never writes the sticky settings cap (that stays the account ceiling the
 *  server clamps against). ONE list for the idea page and the cast page. */
export const MORE_COUNTS = [1, 2, 4, 6, 8] as const;

export async function dealIdea(
  ref: string,
  signal?: AbortSignal,
  count?: number,
  /** "Create directly": build every card the moment the hand lands. A 409 is
   *  NOT a success here — the hand already in flight was dealt to be PICKED,
   *  so nothing this press asked for (the builds) would happen. */
  autoBuild = false,
): Promise<void> {
  const body = { ...(count == null ? {} : { count }), ...(autoBuild ? { autoBuild } : {}) };
  try {
    await apiSend(
      "POST",
      ideaDealApi(ref),
      Object.keys(body).length > 0 ? body : undefined,
      creatorDealAcceptedWireSchema,
      signal ? { signal } : undefined,
    );
  } catch (err) {
    if (autoBuild || !(err instanceof ApiError && err.status === 409)) throw err;
  }
}

/**
 * An EXACT price (a flat charge, e.g. a build) — green mono, no `~`, no "est.".
 * No ✦ either: everywhere else in the app ✦ means "generate", and as a money
 * mark beside the `~` estimate it made one page's two prices read as two
 * different kinds of number (owner-reported).
 */
export function Price({ micro }: { micro: number }) {
  return <span className="font-mono font-bold text-success">{usdFromMicro(micro)}</span>;
}

/**
 * The ESTIMATE twin of `Price`: same green mono figure, `usdRoughFromMicro` —
 * two decimals and a `~`, because a cost-plus charge has no fourth decimal to
 * be precise about. The `~` IS the "estimate" marker, so only cost-plus
 * figures wear it. Every before-the-tap quote on a cost-plus action renders
 * THROUGH this, so the rule lives in one place instead of at each call site.
 */
export function RoughPrice({ micro }: { micro: number }) {
  return <span className="font-mono font-bold text-success">{usdRoughFromMicro(micro)}</span>;
}

/** The ONE "deal more" label — the index row, the idea page and the cast page
 *  all spend through `dealIdea`, so they quote it in the same words from the
 *  same estimate (audit §3.7). Null = the estimate hasn't loaded: no figure,
 *  never "$0.00" (rule 13). `count` is how many cards the figure buys. */
export function DealMoreLabel({ micro, count }: { micro: number | null; count?: number }) {
  return (
    <>
      {count == null ? "More suggestions" : `${count} more suggestions`}
      {micro == null ? null : (
        <>
          {" · "}
          <RoughPrice micro={micro} />
        </>
      )}
    </>
  );
}

/** The cast page's "Create directly" label. The figure is BOTH estimates per
 *  character — its suggestion and its build — because both are charged; a
 *  label quoting only the build would understate the press. */
export function CreateMoreLabel({ estimate, count }: { estimate: CreatorDealEstimateWire; count: number }) {
  return (
    <>
      {`Create ${count} more`}
      {" · "}
      <RoughPrice micro={(estimate.priceMicro + estimate.buildPriceMicro) * count} />
    </>
  );
}

/**
 * The ONE deal control — Spark's "See N suggestions first" and the idea page's
 * "N more suggestions" are the same spend, so they wear the same costume: a
 * violet split button (colour law: violet = AI generation) whose count picker
 * SHARES its border, so the number visibly belongs to the button it prices.
 * Two hand-rolled copies had drifted into two pill styles (owner report
 * 2026-09-26). On a phone the picker (and the mode menu) sit in their own
 * labelled row ABOVE the button — choose, then press; under it, the settings
 * came after the action they configure (M-12). From `sm` up they sit beside
 * it. DOM order stays button-first (the desktop order); the phone reverses it
 * visually. `block` is Spark's full-width row; the idea page's inline one hugs
 * its content.
 */
export function SuggestionDeal<N extends number>({
  counts,
  value,
  onChange,
  onPress,
  label,
  pickerLabel,
  busy = false,
  disabled = false,
  block = false,
  menu,
}: {
  counts: readonly N[];
  value: number | null;
  onChange: (n: N) => void;
  onPress: () => void;
  /** The button's words — the caller owns the count/price sentence. */
  label: React.ReactNode;
  /** The radiogroup's accessible name. */
  pickerLabel: string;
  busy?: boolean;
  disabled?: boolean;
  block?: boolean;
  /** A trailing segment (the cast page's mode menu). It shares the picker's
   *  row on a phone instead of stacking a third row under the button. */
  menu?: React.ReactNode;
}) {
  const picker = (
    <span
      role="radiogroup"
      aria-label={pickerLabel}
      className={cn(
        // py-2 on a phone: the options' touch zones need the room (the box
        // clips them), and the row lands on 44px.
        "flex shrink-0 items-center justify-center gap-0.5 px-1.5 py-2 sm:py-0",
        menu ? "flex-1 sm:flex-none" : "border-b border-remix/30 sm:border-b-0 sm:border-l",
      )}
    >
      <span className="mr-1.5 text-xs text-muted-foreground sm:hidden" aria-hidden>
        How many
      </span>
      {counts.map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          disabled={busy}
          onClick={() => onChange(n)}
          className={cn(
            // TOUCH_ZONE, not a 44px pill: the chosen option was a tall slab
            // inside the button on a phone.
            TOUCH_ZONE,
            "min-w-8 rounded-md px-2 py-1 text-xs tabular-nums transition-colors touch-manipulation disabled:opacity-50",
            "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-remix/60",
            value === n
              ? "bg-remix/30 font-semibold text-foreground"
              : "text-muted-foreground hover:bg-remix/15 hover:text-foreground",
          )}
        >
          {n}
        </button>
      ))}
    </span>
  );
  return (
    <div
      className={cn(
        "flex max-w-full flex-col-reverse overflow-hidden rounded-xl border border-remix/40 bg-remix/10 focus-within:border-remix/70 sm:flex-row sm:items-stretch",
        block ? "" : "sm:inline-flex",
      )}
    >
      <button
        type="button"
        onClick={onPress}
        disabled={busy || disabled}
        className={cn(
          "inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-remix transition-colors touch-manipulation sm:justify-start sm:whitespace-nowrap sm:text-left",
          "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-remix/60 disabled:opacity-60",
          !busy && !disabled && "hover:bg-remix/15",
        )}
      >
        {busy ? (
          <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
        ) : (
          <Sparkles className="size-4 shrink-0" aria-hidden />
        )}
        <span>{label}</span>
      </button>
      {menu ? (
        <div className="flex items-stretch border-b border-remix/30 sm:border-b-0 sm:border-l">
          {picker}
          {menu}
        </div>
      ) : (
        picker
      )}
    </div>
  );
}

/** The ONE sentence that says why the creator's two prices differ — a
 *  suggestion is a short pitch, a character is the whole thing plus its
 *  portrait. Without it a first-time user saw "under $0.01" and "$0.05" side by
 *  side with no reason given (owner report 2026-09-18). Figures come from the
 *  live estimate; nothing renders until it lands (rule 13). Both are cost-plus
 *  since 2026-09-23, so both wear the `~` — and a build names its ceiling,
 *  because that is what the wallet must cover to start one. */
export function CreatorPriceNote({ estimate }: { estimate: CreatorDealEstimateWire | undefined }) {
  if (!estimate) return null;
  return (
    <p className="text-pretty text-xs leading-relaxed text-muted-foreground">
      Suggestions are short pitches, <RoughPrice micro={estimate.priceMicro} /> each. Creating a
      character writes the whole thing and paints its portrait:{" "}
      <RoughPrice micro={estimate.buildPriceMicro} /> each — you pay what it costs, never more
      than <Price micro={estimate.buildMaxMicro} />.
    </p>
  );
}

/** An idea's sentence, templated for display: `{{user}}` → the resolved name
 *  (hygiene rule 3 — never the literal placeholder on a screen); `{{char}}`
 *  stays literal because an idea has no character yet. */
export function ideaSentence(text: string, userName: string): string {
  return applyTemplating(text, "{{char}}", userName);
}

/**
 * The ONE way an idea's sentence is printed — index rows, the idea page's
 * title, every breadcrumb, the cast subtitle. The quotes (and the cast page's
 * "from") are CSS-drawn pseudo-elements, not text: an idea is what the user
 * typed, and people select this line to copy-and-edit it into a new idea. When
 * the decoration was real text a copy carried it, and an idea was created
 * whose sentence BEGAN with `from “` — which then rendered as `from “from “…””`.
 * `userName` is REQUIRED so no surface can print `{{user}}` by default.
 */
export function IdeaSentence({
  text,
  userName,
  from = false,
  className,
}: {
  text: string;
  userName: string;
  /** Prefix the cast page's "from " inside the same uncopyable decoration. */
  from?: boolean;
  className?: string;
}) {
  return (
    <IdeaQuote from={from} className={className}>
      {ideaSentence(text, userName)}
    </IdeaQuote>
  );
}

/** The decoration alone — for a sentence a server already templated for its
 *  surface (a born character's sheet resolves `{{char}}` too, so it does not
 *  go through `ideaSentence`). Same CSS quotes, same copy-safety. */
export function IdeaQuote({
  children,
  from = false,
  className,
}: {
  children: React.ReactNode;
  from?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        from ? "before:content-['from_“']" : "before:content-['“']",
        "after:content-['”']",
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * A refused tap. `insufficient` and `rate` are the two the creator's money gates
 * actually produce; anything else is a failure with a retry. Never a full-page
 * error and never a swallowed empty state — whatever already landed stays on
 * screen behind this (fragility rules 7 + 13).
 */
export type CreatorNotice =
  | { kind: "insufficient"; count: number; priceMicro: number; noun: string }
  | { kind: "rate"; retryAfterSec: number }
  | { kind: "failed"; message: string }
  // A 409 "still working" is a wait, not a failure — no retry button of its own.
  | { kind: "busy"; message: string };

/** 402 bodies ship the server's own requiredMicro — quote that, never a guess. */
const moneyBodySchema = z.object({ requiredMicro: z.number().optional() });

export function requiredMicroOf(err: unknown, fallback: number): number {
  if (err instanceof ApiError) {
    const parsed = moneyBodySchema.safeParse(err.body);
    if (parsed.success && parsed.data.requiredMicro != null) return parsed.data.requiredMicro;
  }
  return fallback;
}

/** Map a thrown api-client error onto the notice the screen shows.
 *
 *  `count × priceMicro` must be the server's OWN `requiredMicro`, not the
 *  optimistic ceiling: dealing refuses only when the wallet cannot cover ONE
 *  card (the reserve-per-card loop silently deals fewer), while building is
 *  all-or-nothing across the selection. Quoting the cap on a deal would tell the
 *  user to top up ~6× what the tap actually needs. */
export function creatorNotice(
  err: unknown,
  press: { count: number; priceMicro: number; noun: string },
): CreatorNotice {
  if (err instanceof ApiError) {
    if (err.status === 402) return { kind: "insufficient", ...press };
    if (err.status === 429) {
      const parsed = RateLimitedBodySchema.safeParse(err.body);
      return { kind: "rate", retryAfterSec: parsed.success ? parsed.data.retryAfterSec : 60 };
    }
    if (err.status === 409 && (err.code === "build_busy" || err.code === "build_in_progress")) {
      return { kind: "busy", message: err.message || "Still working — try again once this section lands." };
    }
    if (err.message) return { kind: "failed", message: err.message };
  }
  return { kind: "failed", message: "Couldn't reach the server — nothing was charged." };
}

/** Round a Retry-After into the sentence a person reads. */
function waitLabel(sec: number): string {
  if (sec < 90) return `${Math.max(1, Math.round(sec))} seconds`;
  const mins = Math.round(sec / 60);
  return mins < 60 ? `${mins} minutes` : `${Math.round(mins / 60)} hours`;
}

/** Every refusal can be put away — a "try again in 40 s" that outlives its 40 s
 *  (or a "still working" that outlives the work) is a stale lie on the card. */
function Dismiss({ onDismiss }: { onDismiss: () => void }) {
  return (
    <button
      type="button"
      onClick={onDismiss}
      className="rounded-md border border-current/30 px-2 py-0.5 font-medium hover:bg-background/40 pointer-coarse:min-h-11"
    >
      Dismiss
    </button>
  );
}

export function CreatorNoticeView({
  notice,
  onRetry,
  onDismiss,
}: {
  notice: CreatorNotice;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  // The shared balance key — same read, same schema as every other money
  // surface, so a top-up in another tab lands here too.
  const { data: balance } = useApiQuery(BILLING_BALANCE_API, BalanceResponseSchema, {
    revalidateOnFocus: false,
  });

  switch (notice.kind) {
    case "insufficient":
      return (
        <InsufficientBalance
          count={notice.count}
          priceMicro={notice.priceMicro}
          noun={notice.noun}
          availableMicro={balance?.availableMicro ?? null}
        >
          <Dismiss onDismiss={onDismiss} />
        </InsufficientBalance>
      );
    case "rate":
      return (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2.5 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5 text-xs text-warning"
        >
          <span className="min-w-40 flex-1 leading-relaxed">
            That’s a lot of characters at once — try again in{" "}
            <strong className="font-mono font-bold">{waitLabel(notice.retryAfterSec)}</strong>.
            Nothing was charged.
          </span>
          <Dismiss onDismiss={onDismiss} />
        </div>
      );
    case "busy":
      return (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2.5 rounded-lg border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground"
        >
          <span className="min-w-40 flex-1">{notice.message}</span>
          <Dismiss onDismiss={onDismiss} />
        </div>
      );
    case "failed":
      return (
        <GenerationFailed message={notice.message} onRetry={onRetry} onDismiss={onDismiss} />
      );
    default:
      return assertNever(notice);
  }
}

/** The split button's third segment: what a press DOES. A menu, not a hidden
 *  setting — the label and the price on the button always say which mode is
 *  on, so a paid build can never start from a press that looked like a deal.
 *  ONE menu for Spark and the cast page — the mode is one setting
 *  (`creatorAutoBuild`), so it is one control. */
export function DealModeMenu({
  autoBuild,
  onChange,
  disabled,
}: {
  autoBuild: boolean;
  onChange: (autoBuild: boolean) => void;
  disabled: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label="Choose what this button does"
        className="flex min-w-10 items-center justify-center border-l border-remix/30 px-2 text-remix transition-colors touch-manipulation hover:bg-remix/15 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-remix/60 disabled:opacity-50 pointer-coarse:min-w-11"
      >
        <ChevronDown className="size-4" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
        <DropdownMenuLabel>When I press it</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={autoBuild ? "create" : "suggest"}
          onValueChange={(v) => onChange(v === "create")}
        >
          <DropdownMenuRadioItem value="suggest">
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">Suggest first</span>
              <span className="text-xs text-muted-foreground">
                Write suggestions, then pick who to create.
              </span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="create">
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">Create directly</span>
              <span className="text-xs text-muted-foreground">
                Write suggestions and create every one. No picking.
              </span>
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
