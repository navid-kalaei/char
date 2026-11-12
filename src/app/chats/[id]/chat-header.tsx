"use client";

import { ArrowLeft, Brain, ChevronRight, MapPin, Sparkles } from "lucide-react";
import type { GeneratedImageView } from "@/lib/validators";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { PRIVATE_MEMORY_REASON, ReasonPopover } from "./private-chat-ui";
import { FadeInImage, InitialsArt } from "@/components/fade-in-image";
import { OverflowTile, PendingImageTile } from "@/components/images/image-states";
import { IconButton } from "@/components/ui/icon-button";
import { avatarObjectPosition } from "@/lib/characters/avatar-focal";
import { avatarSized } from "@/lib/api-urls";
import { AVATAR_VIEW_WIDTH } from "@/lib/images/avatar-sizes";

/** How many tags the portrait shows — the sheet lists them all. */
const PORTRAIT_TAG_LIMIT = 4;

/**
 * Desktop (lg+) portrait panel: the character's card art as a full-height
 * column. The WHOLE panel is one button that opens the character sheet; a
 * hover/focus overlay ("View character") says so (audit S1). Art is display-only
 * (changed only in the editor).
 */
export function PortraitPanel({
  name,
  avatarPath,
  avatarFocalY,
  summary,
  tags,
  onOpenSheet,
  filmstrip,
}: {
  name: string;
  /** Null = the character has no avatar (initials placeholder, VT-120). */
  avatarPath: string | null;
  /** Where the face sits (0–1 from the top); null = the shared default. */
  avatarFocalY: number | null;
  summary: string;
  tags: string[];
  onOpenSheet: () => void;
  /** The live gallery filmstrip that CLOSES the portrait band (entry point 4a).
   *  It replaced the ▤ corner chip: the strip previews the gallery instead of
   *  counting it, and its +N tile is the view-all. */
  filmstrip?: React.ReactNode;
}) {
  return (
    <div className="hidden w-[300px] shrink-0 flex-col overflow-hidden border-r border-sidebar-border lg:flex xl:w-[340px] 2xl:w-[400px]">
      {/* Scales with the viewport so big screens don't get a skinny sliver:
          300px at lg (the mock's 1180px frame), wider from xl up. The art
          FLEXES and the strip below it is flex-none, so the band always ends
          in the strip rather than pushing it off the column. */}
      <div className="relative min-h-0 flex-1">
      <button
        type="button"
        onClick={onOpenSheet}
        aria-label={`${name} — view character sheet`}
        className="group absolute inset-0 h-full w-full text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <FadeInImage
          src={avatarPath ? avatarSized(avatarPath, AVATAR_VIEW_WIDTH) : avatarPath}
          alt=""
          fetchPriority="high"
          fallback={<InitialsArt name={name} className="text-6xl" />}
          className="absolute inset-0 h-full w-full object-cover"
          style={{ objectPosition: avatarObjectPosition(avatarFocalY) }}
        />
        {/* S1: the portrait read as a poster, not a button. Hover (or keyboard
            focus) dims the art and names what the tap does. */}
        <span
          aria-hidden
          data-testid="portrait-overlay"
          className="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition duration-200 group-hover:bg-black/30 group-hover:opacity-100 group-focus-visible:bg-black/30 group-focus-visible:opacity-100 motion-reduce:transition-none"
        >
          <span className="flex items-center gap-1 rounded-full border border-white/20 bg-black/55 px-3.5 py-1.5 text-[13px] font-medium text-white backdrop-blur-sm">
            {"View character"}
            <ChevronRight className="h-3.5 w-3.5" />
          </span>
        </span>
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
          {/* C1: plain text, not chips. They sit INSIDE the sheet button, so a
              chip that looked tappable could never be a link (no <a> in a
              <button>) — it only competed with the door it lives in. */}
          {tags.length > 0 ? (
            <p data-testid="portrait-tags" className="mt-1.5 line-clamp-1 text-[11px] text-muted-foreground">
              {tags.slice(0, PORTRAIT_TAG_LIMIT).join(" · ")}
            </p>
          ) : null}
        </div>
      </button>
      </div>
      {filmstrip}
    </div>
  );
}

/** How many thumbs lead the strip before the "+N" overflow tile (4a). Two, not
 *  three, so thumbs + overflow + the ✨ tile still make ONE row of quarters. */
const STRIP_THUMBS = 2;

/**
 * The filmstrip that closes the portrait band (4a): a ✨ tile that LEADS the
 * strip, the newest thumbs, and a "+N" overflow tile — the gallery "add more"
 * idiom the cast sheet uses, so what it makes (another image of this character)
 * is said by placement. It is a second door to the composer's image mode, not a
 * second generator: the bar still flips in place and owns prompt/price/model.
 * Any thumb opens the existing gallery panel ON that image; the +N tile IS the
 * view-all, which is why there is no label row above it.
 *
 * A render that finished since the last look leads the strip with an accent ring
 * and a NEW tag — the same unseen clock the header door's dot reads. Accent, not
 * violet: violet is reserved for the generate surfaces (audit H5), and "unseen"
 * is not one.
 */
export function GalleryFilmstrip({
  images,
  unseenIds,
  pending,
  onOpenImage,
  onOpenAll,
  onGenerate,
  disabledReason,
}: {
  /** Set for a private chat: the strip shows only a disabled "Make image" tile
   *  with this reason (the gallery is unavailable there). */
  disabledReason?: string;
  /** The viewer's own generations for this character, newest first. */
  images: GeneratedImageView[];
  /** Finished since the last time the gallery was opened. */
  unseenIds: ReadonlySet<string>;
  /** In-flight generations — one arriving tile each, at the head of the strip. */
  pending: number;
  onOpenImage: (id: string) => void;
  onOpenAll: () => void;
  /** Flips the composer into image mode, pre-filled from the current scene. */
  onGenerate: () => void;
}) {
  const thumbs = disabledReason ? [] : images.slice(0, STRIP_THUMBS);
  // Nothing generated and nothing arriving: the strip is absent rather than an
  // empty frame, and the composer's ✨ is what teaches the feature. (A private
  // chat keeps its one disabled tile so the door is visible and says why.)
  if (thumbs.length === 0 && pending === 0 && !disabledReason) return null;
  const overflow = disabledReason ? 0 : images.length - thumbs.length;
  const makeImageClass =
    "flex basis-1/4 flex-col items-center justify-center gap-1 rounded-7 border border-remix/50 bg-remix-deep/90 px-1 text-center text-[10px] font-semibold leading-tight text-white transition-colors hover:bg-remix-deep";
  const makeImageBody = (
    <>
      <Sparkles className="size-4" aria-hidden />
      <span aria-hidden>{"Make image"}</span>
    </>
  );

  return (
    <div className="flex-none bg-background px-2.5 pb-[11px] pt-[9px]">
      {/* Tiles are a fixed QUARTER of the column (basis-1/4), never flex-1: with
          a 3/4 aspect ratio a grown tile turns its width into height, so one or
          two images (a freshly created character has exactly PORTRAIT_BATCH_SIZE)
          made the strip ~250px tall and ate half the portrait band. Shrink still
          keeps 4+ tiles (pending + thumbs + overflow) on one row. */}
      <div className="flex gap-1.5">
        {/* ✨ LEADS the row: this strip doesn't scroll, so the row reads
            left-to-right as "make one → the ones arriving → the recent ones →
            all of them", and the +N tile keeps the terminator seat it earned.
            That order is the app's, not this strip's — the studio library strip
            (image-library.tsx) and the cast Ready strip (build-ready-portrait.tsx)
            read the same way. */}
        {disabledReason ? (
          <ReasonPopover reason={disabledReason}>
            <button
              type="button"
              aria-label="Generate an image"
              className={makeImageClass}
              style={{ aspectRatio: "3 / 4" }}
            >
              {makeImageBody}
            </button>
          </ReasonPopover>
        ) : (
          <button
            type="button"
            onClick={onGenerate}
            aria-label="Generate an image"
            title="Generate an image"
            // Filled, labelled violet (audit I3): the dashed empty box read as a
            // placeholder slot, not an action.
            className={makeImageClass}
            style={{ aspectRatio: "3 / 4" }}
          >
            {makeImageBody}
          </button>
        )}
        {Array.from({ length: pending }, (_, i) => (
          // Geometry only: a fixed quarter of the column like every other tile
          // in this row (never flex-1 — see the note above), the strip's radius,
          // the strip's fill. The dashed-plus-spinner LOOK is the shared one.
          <PendingImageTile
            key={`pending-${i}`}
            className="w-auto basis-1/4 rounded-7 border-[1.5px] bg-card"
          />
        ))}
        {thumbs.map((img, i) => {
          const isNew = unseenIds.has(img.id);
          return (
            <span key={img.id} className="relative basis-1/4">
              <button
                type="button"
                onClick={() => onOpenImage(img.id)}
                aria-label={`View image ${i + 1} of ${images.length}`}
                className={cn(
                  "block w-full overflow-hidden rounded-7 border bg-card transition-colors hover:border-primary/50",
                  // Border only, never a HALO: a 2px border + 3px ring is the
                  // cast sheet's "this is the avatar" mark, and a selection
                  // mark must not be worn by a state the user never chose —
                  // this one clears itself the moment the gallery is opened.
                  // The NEW tag above the thumb already says unseen.
                  isNew && "border-2 border-primary",
                )}
                style={{ aspectRatio: "3 / 4" }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash>
                    is an authorizing route, not an optimizable static asset. */}
                <img src={img.tileUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
              {isNew ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute -top-[7px] left-1/2 -translate-x-1/2 rounded-4 bg-primary px-1.5 font-mono text-[8px] font-bold leading-[14px] text-primary-foreground"
                >
                  NEW
                </span>
              ) : null}
            </span>
          );
        })}
        {overflow > 0 ? (
          <OverflowTile
            count={overflow}
            label={`View all ${images.length} images`}
            onClick={onOpenAll}
            className="basis-1/4 rounded-7 font-mono text-[11px]"
            style={{ aspectRatio: "3 / 4" }}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Mobile (< lg) art header: ~210px of card art with a top scrim (back + the
 * header controls) and a bottom scrim (name → character sheet; chat-title line
 * hosts the history dropdown). Art is display-only.
 *
 * `collapsed` (`headerCollapsed` from useChatScroll — hides on scroll-down,
 * reveals on scroll-up, always shown at the latest message) shrinks the band
 * to a 52px bar so the transcript gets the space: the art crops to a sliver
 * under a solid wash, the bottom scrim and gallery pill fade out, and the name
 * slides into the top row (still → character sheet).
 */
export function MobileArtHeader({
  name,
  avatarPath,
  avatarFocalY,
  onOpenSheet,
  controls,
  titleSlot,
  galleryPill,
  collapsed = false,
}: {
  name: string;
  /** Null = the character has no avatar (initials placeholder, VT-120). */
  avatarPath: string | null;
  /** Where the face sits (0–1 from the top); null = the shared default (M1). */
  avatarFocalY: number | null;
  onOpenSheet: () => void;
  /** Right side of the top scrim: persona chip, memory, ⋯ menu. */
  controls: React.ReactNode;
  /** The chat-title line under the name (the history dropdown trigger). */
  titleSlot: React.ReactNode;
  /** The 44px glass gallery pill, bottom-right against the scrim (4c). It sits
   *  here rather than in `controls` because the frame anchors it to the ART, and
   *  its live thumb needs the room the top control row does not have. It rides
   *  IN FLOW beside the name/title column, so the space it takes is always its
   *  own width — a 3-digit count or a missing thumb can't slide under the name
   *  (audit M3). */
  galleryPill?: React.ReactNode;
  /** Collapse to a compact bar while the reader scrolls up through history. */
  collapsed?: boolean;
}) {
  const router = useRouter();
  return (
    // No overflow-hidden: every layer is absolutely anchored inside the band
    // (art inset-0, scrims top-0/bottom-0), so nothing spills during the height
    // transition — and clipping here would cut off the ⋯/persona/history
    // dropdowns, which hang below the top row.
    <div
      className={cn(
        "relative shrink-0 transition-[height] duration-300 motion-reduce:transition-none lg:hidden",
        collapsed ? "h-[calc(env(safe-area-inset-top,0px)+52px)]" : "h-[210px]",
      )}
    >
      <FadeInImage
        src={avatarPath ? avatarSized(avatarPath, AVATAR_VIEW_WIDTH) : avatarPath}
        alt=""
        fetchPriority="high"
        fallback={<InitialsArt name={name} className="text-5xl" />}
        // A 210px strip of tall card art: anchor on the character's saved focal
        // point (editor slider), else the default — a fixed 20% cut most cards
        // at the forehead (audit M1).
        className="absolute inset-0 h-full w-full object-cover"
        style={{ objectPosition: avatarObjectPosition(avatarFocalY) }}
      />
      {/* Collapsed wash: the 52px art sliver alone is too busy behind text. */}
      <div
        aria-hidden
        className={cn(
          "absolute inset-0 bg-background/80 backdrop-blur-sm transition-opacity duration-300 motion-reduce:transition-none",
          collapsed ? "opacity-100" : "opacity-0",
        )}
      />
      <div
        className={cn(
          // px-1: a 44px target's 20px glyph then lands on the 16px gutter the
          // name row below uses (px-3 put the back arrow at 24px, M-20).
          "absolute inset-x-0 top-0 flex items-center gap-2 px-1 pt-[max(0.5rem,env(safe-area-inset-top))]",
          collapsed ? "pb-2" : "bg-gradient-to-b from-background/70 to-transparent pb-6",
        )}
      >
        <button
          type="button"
          onClick={() => {
            // A cold open (pasted link, fresh tab) has nothing to go back to —
            // send those home instead. Same rule as the retired back button.
            if (window.history.length > 1) router.back();
            else router.push("/");
          }}
          aria-label="Back"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-foreground pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        {/* Collapsed bar keeps the name (→ sheet) where the art's scrim held it. */}
        <button
          type="button"
          onClick={onOpenSheet}
          inert={!collapsed || undefined}
          aria-label={`${name} — view character sheet`}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1 text-[15px] font-semibold text-foreground pointer-coarse:min-h-11 transition-opacity duration-300 motion-reduce:transition-none",
            collapsed ? "opacity-100" : "opacity-0",
          )}
        >
          <span className="truncate">{name}</span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
        {controls}
      </div>
      <div
        className={cn(
          "absolute inset-x-0 bottom-0 flex items-end gap-2 bg-gradient-to-t from-background via-background/60 to-transparent pb-2 pl-4 pr-2.5 pt-11 transition-opacity duration-300 motion-reduce:transition-none",
          collapsed && "opacity-0",
        )}
        inert={collapsed || undefined}
      >
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onOpenSheet}
              aria-label={`${name} — view character sheet`}
              className="flex min-w-0 items-center gap-1 text-[17px] font-semibold text-foreground"
            >
              <span className="truncate">{name}</span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </button>
            {/* S1: a persistent, labelled door — the chevron alone went unseen.
                28px glass pill; on touch the hit box grows to 44px (min-h-11)
                without growing the row (-my-2). */}
            <button
              type="button"
              onClick={onOpenSheet}
              aria-label={`About ${name}`}
              data-attr="chat:about-pill"
              className="flex shrink-0 items-center pointer-coarse:-my-2 pointer-coarse:min-h-11"
            >
              <span className="flex h-7 items-center rounded-full border border-white/15 bg-background/60 px-2.5 text-[12px] font-medium text-foreground backdrop-blur-sm">
                {"About"}
              </span>
            </button>
          </div>
          {titleSlot}
        </div>
        {galleryPill ? <div className="shrink-0">{galleryPill}</div> : null}
      </div>
    </div>
  );
}

/**
 * The header memory door (audit H6). Desktop: a labelled "Memory" button whose
 * badge is the LIVE entity count (cast + places + facts). Mobile scrim: the 44px
 * icon with the same count as a corner badge. `count` is null while the memory
 * view is loading or FAILED — no number then, never a fake 0 (rule 13). The
 * authored-lore dot stays: amber = lore failed to load (open to retry), muted =
 * lore present but nothing remembered to count yet.
 */
export function MemoryButton({
  count,
  loreError,
  loreCount,
  open,
  onClick,
  variant = "header",
  privateChat = false,
}: {
  /** A private chat has no memory: the button stays, says why, and the
   *  drawer is never opened (nothing is fetched). */
  privateChat?: boolean;
  count: number | null;
  loreError: boolean;
  loreCount: number;
  open: boolean;
  onClick: () => void;
  /** Desktop header (labelled) or mobile art-header scrim (icon + badge). */
  variant?: "header" | "scrim";
}) {
  const label = [
    count === null ? "Memory" : `Memory — ${count} remembered`,
    loreError ? "couldn’t load lore" : loreCount > 0 ? `${loreCount} authored lore entries` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const labelled = variant === "header";
  if (privateChat) {
    return (
      <ReasonPopover reason={PRIVATE_MEMORY_REASON} why>
        <IconButton
          variant={variant}
          aria-label="Memory — off in private chats"
          data-attr="chat:memory-button"
          className={labelled ? "w-auto gap-1.5 px-2.5 text-[13px] font-medium pointer-coarse:w-auto" : undefined}
        >
          <Brain className="h-4 w-4" aria-hidden />
          {labelled ? <span aria-hidden>{"Memory"}</span> : null}
        </IconButton>
      </ReasonPopover>
    );
  }
  const badge =
    count !== null ? (
      <span
        aria-hidden
        data-testid="memory-count"
        className={cn(
          "min-w-4 rounded-full border bg-card px-1 font-mono text-[9px] font-semibold leading-[14px] tabular-nums text-muted-foreground",
          !labelled && "absolute -bottom-1.5 -right-2.5",
        )}
      >
        {count}
      </span>
    ) : null;
  return (
    <IconButton
      variant={variant}
      aria-label={label}
      title={label}
      aria-expanded={open}
      onClick={onClick}
      data-attr="chat:memory-button"
      // Same height, radius and hover as the other header icon buttons (H4) —
      // only the width grows to carry the label.
      className={labelled ? "w-auto gap-1.5 px-2.5 text-[13px] font-medium pointer-coarse:w-auto" : undefined}
    >
      {/* Badge and dot anchor to the GLYPH, not the button box — on a 44px
          touch target the box corner sits ~14px off the icon (M-18). */}
      <span className="relative flex">
        <Brain className="h-4 w-4" aria-hidden />
        {labelled ? null : badge}
        {loreError ? (
          <span className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-warning" aria-hidden />
        ) : loreCount > 0 && !count ? (
          <span className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-muted-foreground" aria-hidden />
        ) : null}
      </span>
      {labelled ? <span aria-hidden>{"Memory"}</span> : null}
      {labelled ? badge : null}
    </IconButton>
  );
}

/**
 * The scene chip under the chat title (audit H7): "Skerry Point lighthouse ·
 * night", a quiet door to the memory panel. The caller renders it only when
 * `sceneLine()` has something to say — absent, never an empty chip.
 */
export function SceneChip({ line, onClick }: { line: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Scene: ${line} — open memory`}
      data-attr="chat:scene-chip"
      className="flex min-w-0 max-w-full items-center gap-1 rounded-full text-[11px] text-muted-foreground pointer-coarse:min-h-6 transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      <MapPin className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{line}</span>
    </button>
  );
}
