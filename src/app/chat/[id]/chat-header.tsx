"use client";

import { ArrowLeft, Brain, ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { FadeInImage } from "@/components/fade-in-image";

/** How many tag chips the portrait/scrim shows — the sheet lists them all. */
const PORTRAIT_TAG_LIMIT = 4;

/**
 * Desktop (lg+) portrait panel: the character's card art as a full-height
 * column. The WHOLE panel is one button that opens the character sheet — no
 * other affordance. Art is display-only (changed only in the editor).
 */
export function PortraitPanel({
  name,
  avatarPath,
  summary,
  tags,
  onOpenSheet,
  galleryChip,
}: {
  name: string;
  avatarPath: string;
  summary: string;
  tags: string[];
  onOpenSheet: () => void;
  /** The ▤ count chip (Nav Hi-Fi 10a) — a sibling of the portrait button, so
   *  the portrait itself still opens the character sheet. */
  galleryChip?: React.ReactNode;
}) {
  return (
    <div className="relative hidden w-[300px] shrink-0 overflow-hidden border-r border-sidebar-border lg:block xl:w-[340px] 2xl:w-[400px]">
      {/* Scales with the viewport so big screens don't get a skinny sliver:
          300px at lg (the mock's 1180px frame), wider from xl up. */}
      <button
        type="button"
        onClick={onOpenSheet}
        aria-label={`${name} — view character sheet`}
        className="absolute inset-0 h-full w-full text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <FadeInImage
          src={avatarPath}
          alt=""
          fetchPriority="high"
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-background via-background/55 to-transparent px-[18px] pb-[18px] pt-[72px]">
          <span className="flex items-center gap-1.5 text-xl font-semibold text-foreground">
            <span className="truncate">{name}</span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </span>
          {summary ? (
            <p className="mt-0.5 line-clamp-1 text-[12.5px] text-muted-foreground">
              {summary}
            </p>
          ) : null}
          {tags.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {tags.slice(0, PORTRAIT_TAG_LIMIT).map((t) => (
                <span
                  key={t}
                  className="rounded-full border bg-accent/80 px-2.5 py-0.5 text-[11px] text-foreground/90"
                >
                  {t}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </button>
      {galleryChip ? (
        <span className="absolute right-3 top-3 z-10">{galleryChip}</span>
      ) : null}
    </div>
  );
}

/**
 * Mobile (< lg) art header: ~210px of card art with a top scrim (back + the
 * header controls) and a bottom scrim (name → character sheet; chat-title line
 * hosts the history dropdown). Art is display-only.
 */
export function MobileArtHeader({
  name,
  avatarPath,
  onOpenSheet,
  controls,
  titleSlot,
}: {
  name: string;
  avatarPath: string;
  onOpenSheet: () => void;
  /** Right side of the top scrim: persona chip, memory, ⋯ menu. */
  controls: React.ReactNode;
  /** The chat-title line under the name (the history dropdown trigger). */
  titleSlot: React.ReactNode;
}) {
  const router = useRouter();
  return (
    <div className="relative h-[210px] shrink-0 lg:hidden">
      <FadeInImage
        src={avatarPath}
        alt=""
        fetchPriority="high"
        // Upper-quarter anchor keeps the face in this short strip of tall card
        // art (center → torso, hard top → hair/headroom).
        className="absolute inset-0 h-full w-full object-cover object-[center_20%]"
      />
      <div className="absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-background/70 to-transparent px-3 pb-6 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button
          type="button"
          onClick={() => {
            // A cold open (pasted link, fresh tab) has nothing to go back to —
            // send those home instead. Same rule as the retired back button.
            if (window.history.length > 1) router.back();
            else router.push("/");
          }}
          aria-label="Back"
          className="flex h-9 w-9 items-center justify-center rounded-full text-foreground pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="flex-1" />
        {controls}
      </div>
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-background via-background/60 to-transparent px-4 pb-2 pt-11">
        <button
          type="button"
          onClick={onOpenSheet}
          aria-label={`${name} — view character sheet`}
          className="flex max-w-full items-center gap-1 text-[17px] font-semibold text-foreground"
        >
          <span className="truncate">{name}</span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
        {titleSlot}
      </div>
    </div>
  );
}

/**
 * The header memory (brain) button with its three-state dot: none = no
 * authored lore, muted = authored lore present, amber = the lore failed to
 * load (open the drawer to retry).
 */
export function MemoryButton({
  loreError,
  loreCount,
  open,
  onClick,
  className,
}: {
  loreError: boolean;
  loreCount: number;
  open: boolean;
  onClick: () => void;
  className?: string;
}) {
  const label = loreError
    ? "Memory — couldn’t load lore"
    : loreCount > 0
      ? `Memory — ${loreCount} authored lore entries`
      : "Memory";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={open}
      onClick={onClick}
      className={cn(
        "relative flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11",
        className
      )}
    >
      <Brain className="h-4 w-4" />
      {loreError ? (
        <span
          className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-warning"
          aria-hidden
        />
      ) : loreCount > 0 ? (
        <span
          className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-muted-foreground"
          aria-hidden
        />
      ) : null}
    </button>
  );
}
