"use client";

// The portrait's WAITING costume (cast-page audit §3.4), shared by the cast
// card's draft body and the Ready card: a shimmering 3:4 slot that says what is
// happening — and NO duration promise. A render is 8 s on Venice and 200–350 s
// on a Runpod cold start; any number we print is a lie for one of them.

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/** Past this long in one state, the wait is "longer than usual". */
export const PORTRAIT_SLOW_MS = 60_000;

/** True once `since + afterMs` has passed. The ONE timer is torn down on
 *  unmount and re-armed when `since` changes (fragility rule 12). */
export function useElapsedPast(since: number | undefined, afterMs: number): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since == null) return;
    // Armed even when the deadline already passed: `since` can arrive late
    // (text lands after the portrait started), and `now` is from mount.
    const wait = Math.max(0, since + afterMs - Date.now() + 50);
    const id = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(id);
  }, [since, afterMs]);
  return since != null && now - since >= afterMs;
}

export const SLOW_SENTENCE = "Taking longer than usual";

/** The 3:4 slot while the first portrait paints. `canChat` decides what the
 *  slow sentence may offer — an unborn draft has no chat to start. */
export function PaintingPortrait({
  since,
  canChat,
  className,
}: {
  since: number | undefined;
  canChat: boolean;
  className?: string;
}) {
  const slow = useElapsedPast(since, PORTRAIT_SLOW_MS);
  return (
    <div
      role="status"
      className={cn(
        "relative flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-[11px] border bg-muted/40 p-3 text-center",
        className,
      )}
    >
      <span aria-hidden className="absolute inset-0 animate-pulse bg-muted-foreground/10 motion-reduce:animate-none" />
      <span className="relative text-[12px] font-medium leading-snug text-muted-foreground">
        {slow ? (canChat ? `${SLOW_SENTENCE} — you can start chatting meanwhile` : `${SLOW_SENTENCE}…`) : "Painting the portrait…"}
      </span>
    </div>
  );
}

/** A plain shimmer bar — the skeleton brick (same idiom as `ShimmerLines`). */
export function Bone({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("block animate-pulse rounded bg-muted-foreground/15 motion-reduce:animate-none", className)}
    />
  );
}

// ── ONE card geometry for every state a cast card passes through ──────────
// A member's card is WRITING, then LANDING (ready, detail not read yet), then
// READY — and it used to wear a different layout in each: a flex row with a
// 200px portrait and a 19px name, then a 220px grid, then a 300px grid with a
// full-width action bar. Every poll that moved a card between them made the
// page jump. These four class strings are the card's skeleton in every state;
// a state only changes what fills a cell, never where the cell is.
//
// The cells: the portrait (col 1, spanning the three text rows from `sm`;
// beside the header only on a phone), the HEADER (name + its annotation), the
// BODY (which takes the slack — `1fr` — so the action bar ends level with the
// artwork instead of floating mid-column), and the ACTION bar.
export const CAST_GRID =
  "grid grid-cols-2 grid-rows-[auto_1fr_auto] gap-x-4 gap-y-4 sm:grid-cols-[300px_minmax(0,1fr)] sm:gap-x-6";
export const CAST_PORTRAIT_CELL = "self-start sm:row-span-3";
export const CAST_HEADER_CELL = "sm:col-start-2";
export const CAST_BODY_CELL = "col-span-2 sm:col-span-1 sm:col-start-2";
/** The artwork's frame — the same border, radius and shadow whether it is the
 *  live avatar, the idea read's copy on the way in, or a bone. */
export const CAST_ARTWORK = "aspect-[3/4] w-full rounded-[13px] border shadow-[0_16px_40px_rgba(0,0,0,0.45)]";
/** ONE strip height under the artwork, in every state. The candidate strip is
 *  a PERMANENT row of the card, not something that appears when a second
 *  portrait exists: it used to mount on the first "↻ 2 more" tap, and that tap
 *  grew the portrait column by ~100px and dropped the action bar with it — the
 *  layout shift this note exists to prevent. A single portrait is a strip of
 *  one tile; a card whose portraits are still coming holds `StripBones`. */
export const CAST_STRIP = "h-[92px]";
/** The action bar's CELL: on a phone it parks above AppNav's tab bar (the
 *  sheet's bar, same offsets) for as long as its card is on screen; ordinary
 *  flow from `sm`. A grid child, so its sticky range is the WHOLE card. */
export const CAST_ACTION_CELL =
  "sticky bottom-[calc(64px+env(safe-area-inset-bottom))] z-10 col-span-2 -mx-1 rounded-xl bg-card/95 p-1 backdrop-blur-sm sm:static sm:col-span-1 sm:col-start-2 sm:mx-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none";
/** The action bar's SIZE — the one seat that turns from the sheet door into
 *  "Start chat" when the build lands. An explicit height, not padding: the
 *  outline door has a 1px border the primary bar doesn't, and padding made
 *  them 53px and 51px — a 2px hop on landing. */
export const CAST_ACTION_BAR = "h-[52px] w-full rounded-xl text-[15px] font-semibold";
/** The name, at the size it keeps for the card's whole life. */
export const CAST_NAME = "text-balance text-[22px] font-bold leading-tight tracking-[-0.01em] sm:text-[25px]";

/**
 * Where the prose will be, at the size the prose will take: five ghost lines
 * for the clamped description and a ghost opening-line block, measured from
 * the Ready body's own clamps (`line-clamp-5` at 13.5px/1.65 · `max-h-[7.75em]`
 * at 13px). A writing card and the landing skeleton both hold this in the body
 * cell, so the text column is as tall BEFORE the build lands as after it —
 * without it the action bar sat 50px (desktop) to 270px (phone) higher on a
 * writing card than on the Ready card it turns into.
 */
export function ProseBones() {
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <div className="flex flex-col gap-[9.3px] py-[3px]">
        <Bone className="h-3 w-full" />
        <Bone className="h-3 w-[96%]" />
        <Bone className="h-3 w-[92%]" />
        <Bone className="h-3 w-[98%]" />
        <Bone className="h-3 w-3/5" />
      </div>
      <div className="flex flex-col gap-1.5">
        <Bone className="h-2.5 w-28" />
        <Bone className="h-[7.75em] w-full rounded-lg text-[13px]" />
      </div>
    </div>
  );
}

/** The candidate strip's seat while the portraits are still coming: one ghost
 *  tile (a build lands ONE portrait) at the strip's fixed height. */
export function StripBones() {
  return (
    <div aria-hidden data-cast-strip className={cn("flex gap-1.5", CAST_STRIP)}>
      <Bone className="h-full w-[71px] rounded-[7px]" />
    </div>
  );
}

/** The Ready card's silhouette (build-ready.tsx grid) — the route's
 *  loading.tsx and a ready member whose detail hasn't landed yet. The idea
 *  read's name/avatar fill it when known, so the card never wears the draft
 *  body on its way to Ready. */
export function ReadyCardSkeleton({ name, avatarPath }: { name?: string; avatarPath?: string | null }) {
  return (
    <div aria-busy className={CAST_GRID}>
      <div className={cn("flex flex-col gap-2", CAST_PORTRAIT_CELL)}>
        {avatarPath ? (
          // eslint-disable-next-line @next/next/no-img-element -- /api/avatars/<cardId> is a withUser-gated route
          <img
            src={avatarPath}
            alt=""
            width={300}
            height={400}
            className={cn(CAST_ARTWORK, "object-cover object-top")}
          />
        ) : (
          <Bone className={cn(CAST_ARTWORK, "shadow-none")} />
        )}
        <StripBones />
      </div>
      <div className={cn("flex min-w-0 flex-col gap-2", CAST_HEADER_CELL)}>
        {name ? <span className={CAST_NAME}>{name}</span> : <Bone className="h-7 w-3/5" />}
        <Bone className="h-3 w-24" />
        <Bone className="h-5 w-40 rounded-full" />
      </div>
      <div className={CAST_BODY_CELL}>
        <ProseBones />
      </div>
      <div className={CAST_ACTION_CELL}>
        <Bone className={CAST_ACTION_BAR} />
      </div>
    </div>
  );
}

/** One cast card's frame — shared so a skeleton and a real card line up. */
// ph-no-capture: the card is generated names, prose and portraits (18+ masking).
export const CAST_CARD = "ph-no-capture rounded-2xl border bg-card p-5 shadow-lg sm:p-7";

/** The whole page's placeholder: the header row + one Ready-shaped card. */
export function CastPageSkeleton() {
  return (
    <div className="flex flex-col gap-5" aria-busy>
      <span className="sr-only" role="status">
        Loading your cast…
      </span>
      <div className="flex flex-col gap-2">
        <Bone className="h-4 w-20" />
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
          <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-2">
            <Bone className="h-8 w-48" />
            <Bone className="h-4 w-4/5" />
          </div>
          <Bone className="h-11 w-48 rounded-full" />
        </div>
      </div>
      <div className={CAST_CARD}>
        <ReadyCardSkeleton />
      </div>
    </div>
  );
}
