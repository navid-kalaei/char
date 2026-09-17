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

/** The Ready card's silhouette (build-ready.tsx grid) — the route's
 *  loading.tsx and a ready member whose detail hasn't landed yet. The idea
 *  read's name/avatar fill it when known, so the card never wears the draft
 *  body on its way to Ready. */
export function ReadyCardSkeleton({ name, avatarPath }: { name?: string; avatarPath?: string | null }) {
  return (
    <div aria-busy className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-[220px_minmax(0,1fr)] sm:gap-x-6">
      {avatarPath ? (
        // eslint-disable-next-line @next/next/no-img-element -- /api/avatars/<cardId> is a withUser-gated route
        <img
          src={avatarPath}
          alt=""
          width={300}
          height={400}
          className="aspect-[3/4] w-full self-start rounded-[13px] border object-cover object-top sm:row-span-4"
        />
      ) : (
        <Bone className="aspect-[3/4] w-full self-start rounded-[13px] sm:row-span-4" />
      )}
      <div className="flex min-w-0 flex-col gap-2 sm:col-start-2">
        {name ? (
          <span className="text-balance text-[22px] font-bold leading-tight tracking-[-0.01em] sm:text-[25px]">
            {name}
          </span>
        ) : (
          <Bone className="h-7 w-3/5" />
        )}
        <Bone className="h-3 w-24" />
        <Bone className="h-5 w-40 rounded-full" />
      </div>
      <div className="col-span-2 flex flex-col gap-2 sm:col-span-1 sm:col-start-2">
        <Bone className="h-3 w-full" />
        <Bone className="h-3 w-[92%]" />
        <Bone className="h-3 w-3/5" />
        <Bone className="mt-2 h-20 w-full rounded-xl" />
      </div>
      <Bone className="col-span-2 h-[52px] w-full rounded-xl sm:col-span-1 sm:col-start-2" />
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
