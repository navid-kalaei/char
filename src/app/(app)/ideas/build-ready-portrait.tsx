"use client";

// The Ready card's PORTRAIT column — everything about images lives here and
// nowhere else on the card (audit §3.3/§3.9): the artwork, the STRIP of the
// other candidates under it (the picker, visible — it opens the lightbox, where
// "Use this portrait" and the Studio door ride the action slot), and the priced
// "+2" tile. Nothing is hover-only: a control a mouse user can't see is one
// nobody finds.
//
// The strip replaced a lone "N portraits ▸" pill, which was narrower than the
// artwork and left-aligned under it — so the column ended on a ragged edge with
// ~115px of empty card beneath, and its mere presence changed the column's
// height (337px with it, 293px without). The strip spans the artwork's full
// width at a FIXED height, so every ready card's portrait column ends in the
// same place, level with the text column beside it.

import { useState } from "react";
import Link from "next/link";
import { CharacterPortrait } from "@/components/character-portrait";
import { OverflowTile, PendingImageTile } from "@/components/images/image-states";
import { studioUrl } from "@/lib/app-urls";
import { cn } from "@/lib/utils";
import {
  PORTRAIT_BATCH_SIZE,
  type CreatorBuildDetailWire,
  type CreatorPortraitBatchWire,
} from "@/lib/characters/creator-schema";
import type { GeneratedImageView } from "@/lib/validators";
import { BatchShortNotice, OrderPortraitsButton, waitingLabel } from "./build-portrait-rail";
import { CAST_ARTWORK, CAST_ASPECT, CAST_STRIP, PaintingPortrait } from "./portrait-painting";

const LIGHTBOX_PILL =
  "rounded-full border border-white/20 bg-white/10 px-4 py-2 text-[13px] font-medium text-white backdrop-blur-xs transition-colors hover:bg-white/20 disabled:opacity-70 disabled:hover:bg-white/10";

export function BuildReadyPortrait({
  detail,
  characterRef,
  images,
  imagesError,
  orderingPortraits,
  onOrderPortraits,
  onChoosePortrait,
  sheetHref,
  notice,
  className,
}: {
  detail: CreatorBuildDetailWire;
  characterRef: string;
  images: GeneratedImageView[];
  /** The candidates read failed — its own state, never "no portraits" (rule 13). */
  imagesError: boolean;
  orderingPortraits: boolean;
  onOrderPortraits: () => void;
  onChoosePortrait: (imageId: string) => void;
  /** The workbench door — a real link, never the retry (audit B3). */
  sheetHref: string;
  notice?: React.ReactNode;
  className?: string;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  // Which candidate the lightbox opens ON. `CharacterPortrait` reads
  // `gallery.index` whenever it hasn't been paged, so a strip tile is a real
  // deep link into the viewer; closing clears it back to the current artwork.
  const [openAt, setOpenAt] = useState<number | null>(null);
  const c = detail.character;
  const portrait = detail.sections.portrait;
  const portraitRendering = portrait?.state === "running" || portrait?.state === "pending";
  // A failed render is its OWN state (fragility 7/13) — said by the cast
  // card's failure slot; here it only hides "+2" and keeps the workbench door.
  const portraitFailed = portrait?.state === "failed";
  const batchQueued = detail.portraitBatch?.status === "queued";
  const batchRendering = orderingPortraits || batchQueued;
  // A queued batch PARKED behind a brake is not rendering — the strip says so
  // (and stops pulsing) rather than animating through a rate-limit window.
  const batchWaiting = batchQueued ? (detail.portraitBatch?.waiting ?? null) : null;

  return (
    <div className={className}>
      <div className="flex flex-col gap-2">
        {c.avatarUrl ? (
          <div className="relative">
            <CharacterPortrait
              src={c.avatarUrl}
              name={c.name}
              fallback={c.name.slice(0, 2).toUpperCase()}
              className={CAST_ARTWORK}
              tapToExpand
              gallery={
                images.length > 1
                  ? {
                      urls: images.map((img) => img.url),
                      index:
                        openAt ??
                        Math.max(
                          0,
                          images.findIndex((img) => img.hash === c.avatarHash),
                        ),
                    }
                  : undefined
              }
              lightboxOpen={pickerOpen}
              onLightboxOpenChange={(next) => {
                setPickerOpen(next);
                if (!next) setOpenAt(null);
              }}
              lightboxAction={(index) => {
                const shown = images.length > 1 ? images[index] : undefined;
                const current = shown?.hash === c.avatarHash;
                return (
                  <span className="flex flex-wrap items-center justify-center gap-2">
                    {shown ? (
                      <button
                        type="button"
                        disabled={current}
                        onClick={() => onChoosePortrait(shown.id)}
                        className={LIGHTBOX_PILL}
                      >
                        {current ? "✓ Current portrait" : "Use this portrait"}
                      </button>
                    ) : null}
                    <Link href={studioUrl(characterRef)} className={LIGHTBOX_PILL}>
                      ✦ Generate more in the Studio
                    </Link>
                  </span>
                );
              }}
            />
            {/* "+2 · price" rides the artwork's bottom-right corner — placement
                says what it makes (more of these). Absent when unpriced. */}
            {!portraitFailed ? (
              <div className="absolute bottom-1.5 right-1.5">
                <OrderPortraitsButton
                  detail={detail}
                  orderingPortraits={orderingPortraits}
                  onOrder={onOrderPortraits}
                  compact
                />
              </div>
            ) : null}
          </div>
        ) : (
          portraitRendering ? (
            // A born character: the slow sentence may offer the chat.
            <PaintingPortrait since={portrait?.at} canChat className={cn("rounded-[13px]", CAST_ASPECT)} />
          ) : (
            <div className={cn(CAST_ASPECT, "flex w-full items-center justify-center rounded-[13px] border-[1.5px] border-dashed bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)] p-4 text-center")}>
              <span className="font-mono text-[10.5px] text-muted-foreground">no portrait yet</span>
            </div>
          )
        )}
        {/* The picker IS the portrait's lightbox — no artwork, no picker. With
            artwork the strip is ALWAYS there (one tile for one portrait): it
            used to mount on the first "↻ 2 more" tap and shove the card
            ~100px taller (see CAST_STRIP). */}
        {c.avatarUrl ? (
          <PortraitStrip
            images={images}
            avatarHash={c.avatarHash}
            pending={batchRendering ? PORTRAIT_BATCH_SIZE : 0}
            waiting={batchWaiting}
            onOpenAt={(index) => {
              setOpenAt(index);
              setPickerOpen(true);
            }}
          />
        ) : null}
        {/* Why the strip's tiles are sitting still. `sec` is the server's own
            countdown, refreshed by the poll the queued batch already drives. */}
        {batchWaiting ? (
          <p role="status" className="font-mono text-[10.5px] leading-relaxed text-warning">
            {waitingLabel(batchWaiting)}
          </p>
        ) : null}
        {/* A retry repainting over an EXISTING avatar: the old artwork stays up,
            so say the new one is coming (the empty slot says it by itself). */}
        {c.avatarUrl && portraitRendering ? (
          <p role="status" className="text-[11px] text-muted-foreground">
            Painting a new portrait…
          </p>
        ) : null}
        {imagesError ? (
          <p role="alert" className="text-[11px] text-destructive">
            Couldn’t load the other portraits — retrying
          </p>
        ) : null}
        {portraitFailed ? (
          <Link
            href={sheetHref}
            className="self-start text-left text-[11px] font-medium text-primary underline-offset-2 transition-colors hover:underline pointer-coarse:min-h-11"
          >
            Change portrait in the workbench →
          </Link>
        ) : (
          <BatchShortNotice detail={detail} />
        )}
        {notice}
      </div>
    </div>
  );
}

/** How many tiles the strip shows. Four fills the artwork's width at a legible
 *  size; past that a candidate is a smudge, so the rest live behind `+N`. */
const STRIP_TILES = 4;
// `max-w-[71px]`: four tiles fill the 300px artwork width at 71px each, and
// `flex-1` alone let ONE tile stretch to all 300px — a wide crop of the same
// face under the portrait. Tiles shrink on a phone, never grow past a thumb.
const TILE =
  "relative min-w-0 max-w-[71px] flex-1 overflow-hidden rounded-[7px] border bg-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

/**
 * The other candidates, under the artwork: a full-width row of tiles that open
 * the lightbox ON the one tapped — the picker made visible. The count the old
 * pill carried survives on the overflow tile, so nothing was traded away for it.
 */
function PortraitStrip({
  images,
  avatarHash,
  pending,
  waiting,
  onOpenAt,
}: {
  images: GeneratedImageView[];
  /** The live avatar — ringed when it happens to be among the shown tiles. */
  avatarHash: string | null;
  /** Renders still coming (a queued "+2" batch), as placeholder tiles. */
  pending: number;
  /** The batch is parked behind a brake, not rendering: the tiles go still and
   *  the status line says why and for how long (rule 13's sibling — a wait that
   *  claims to be work is as dishonest as an error that reads as "none"). */
  waiting: NonNullable<CreatorPortraitBatchWire["waiting"]> | null;
  onOpenAt: (index: number) => void;
}) {
  // Placeholders never take the whole strip: at least one real candidate stays
  // visible while a batch renders.
  const held = Math.min(pending, STRIP_TILES - 1);
  const budget = STRIP_TILES - held;
  // The last slot becomes "+N" only when it would otherwise hide candidates.
  const overflows = images.length > budget;
  const thumbs = images.slice(0, overflows ? budget - 1 : budget);
  const rest = images.length - thumbs.length;

  return (
    // ONE strip height for every card (CAST_STRIP) — the tiles crop to it rather
    // than the strip growing with the count, so a member with 3 portraits and
    // one with 42 end their column in the same place.
    <div data-cast-strip className={cn("flex gap-1.5", CAST_STRIP)}>
      {/* The house order for every picker strip in the app: the ones arriving,
          then the ones here, then the door to all of them. "+N" holds the
          terminator seat — it used to sit BEFORE the placeholders, so ordering
          a batch shoved the door into the middle of the row (2026-09-17).
          Stated once here; the chat filmstrip (chat-header.tsx) and the studio
          library strip (image-library.tsx) follow the same reading. */}
      {held > 0 ? (
        <>
          {/* The parked case has a VISIBLE line under the strip (below), so
              only the honest-work case needs an invisible one here. */}
          {waiting ? null : (
            <span role="status" className="sr-only">
              Rendering {held} more {held === 1 ? "portrait" : "portraits"}…
            </span>
          )}
          {/* No caption: at 71px there is no room for one, so the sentence
              lives under the strip instead (below). The tile still goes STILL
              when parked — `waiting` is what stops the spinner. */}
          {Array.from({ length: held }, (_, i) => (
            // `bg-…` is re-stated after TILE on purpose: TILE carries
            // `bg-muted` for a photo cell, and letting it win turned the shared
            // ghost into a filled tile (and the "+N" door two shades light).
            // Geometry from TILE, palette from the vocabulary.
            <PendingImageTile
              key={`pending-${i}`}
              waiting={waiting !== null}
              className={cn(TILE, "aspect-auto h-full w-auto border-[1.5px] bg-muted/30")}
            />
          ))}
        </>
      ) : null}
      {thumbs.map((img, i) => (
        <button
          key={img.id}
          type="button"
          onClick={() => onOpenAt(i)}
          aria-label={`Portrait ${i + 1} of ${images.length.toLocaleString("en-US")}${
            img.hash === avatarHash ? " — the current one" : ""
          }`}
          className={cn(
            TILE,
            "hover:border-foreground/40",
            img.hash === avatarHash && "ring-2 ring-primary ring-offset-1 ring-offset-card",
          )}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is the app's own serving route */}
          <img
            src={img.url}
            alt=""
            width={72}
            height={92}
            loading="lazy"
            className="h-full w-full object-cover object-top"
          />
        </button>
      ))}
      {overflows ? (
        <OverflowTile
          count={rest}
          label={`See all ${images.length.toLocaleString("en-US")} portraits`}
          onClick={() => onOpenAt(thumbs.length)}
          className={cn(TILE, "bg-card font-mono text-[12px]")}
        />
      ) : null}
    </div>
  );
}
