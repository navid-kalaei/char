"use client";

// The Ready card's PORTRAIT column — everything about images lives here and
// nowhere else on the card (audit §3.3/§3.9): the artwork, the always-visible
// "N portraits ▸" chip that opens the lightbox AS the picker ("Use this
// portrait" + the Studio door ride its action slot), and the priced "+2" tile.
// Nothing is hover-only: a control a mouse user can't see is one nobody finds.

import { useState } from "react";
import Link from "next/link";
import { ChevronRight, Images } from "lucide-react";
import { CharacterPortrait } from "@/components/character-portrait";
import { studioUrl } from "@/lib/app-urls";
import type { CreatorBuildDetailWire } from "@/lib/characters/creator-schema";
import type { GeneratedImageView } from "@/lib/validators";
import { BatchShortNotice, OrderPortraitsButton } from "./build-portrait-rail";
import { PaintingPortrait } from "./portrait-painting";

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
  const c = detail.character;
  const portrait = detail.sections.portrait;
  const portraitRendering = portrait?.state === "running" || portrait?.state === "pending";
  // A failed render is its OWN state (fragility 7/13) — said by the cast
  // card's failure slot; here it only hides "+2" and keeps the workbench door.
  const portraitFailed = portrait?.state === "failed";
  const batchRendering = orderingPortraits || detail.portraitBatch?.status === "queued";

  return (
    <div className={className}>
      <div className="flex flex-col gap-2">
        {c.avatarUrl ? (
          <div className="relative">
            <CharacterPortrait
              src={c.avatarUrl}
              name={c.name}
              fallback={c.name.slice(0, 2).toUpperCase()}
              className="aspect-[3/4] w-full rounded-[13px] border shadow-[0_16px_40px_rgba(0,0,0,0.45)]"
              gallery={
                images.length > 1
                  ? {
                      urls: images.map((img) => img.url),
                      index: Math.max(
                        0,
                        images.findIndex((img) => img.hash === c.avatarHash),
                      ),
                    }
                  : undefined
              }
              lightboxOpen={pickerOpen}
              onLightboxOpenChange={setPickerOpen}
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
            <PaintingPortrait since={portrait?.at} canChat className="rounded-[13px]" />
          ) : (
            <div className="flex aspect-[3/4] w-full items-center justify-center rounded-[13px] border-[1.5px] border-dashed bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)] p-4 text-center">
              <span className="font-mono text-[10.5px] text-muted-foreground">no portrait yet</span>
            </div>
          )
        )}
        {/* The picker IS the portrait's lightbox — no artwork, no picker. */}
        {c.avatarUrl && (images.length > 1 || batchRendering) ? (
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            disabled={images.length < 2}
            className="flex min-h-9 items-center justify-center gap-1.5 self-start whitespace-nowrap rounded-full border bg-background/40 px-3 text-[11.5px] font-medium text-foreground/85 transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-70 pointer-coarse:min-h-11"
          >
            <Images className="h-3.5 w-3.5 opacity-60" aria-hidden />
            {batchRendering
              ? "rendering 2 more…"
              : `${images.length.toLocaleString("en-US")} portraits`}
            {batchRendering ? null : <ChevronRight className="h-3 w-3 opacity-60" aria-hidden />}
          </button>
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
