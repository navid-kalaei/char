"use client";

// READY (design §05, reworked per cast-page audit §3.1–3.3/3.9/3.10) — a
// CHARACTER CARD, not a chat teaser. Build's END STATE on the cast page.
//
// The rules that are load-bearing:
//   • NO "Create" button anywhere. The character has existed since Build start;
//     the card CONFIRMS, it never asks.
//   • The card says WHO this is before it sells the chat: name · age/pronouns ·
//     tags · one description paragraph · the opening line in REAL chat
//     treatment (`MessageContent`, templated as the chat room does it), clamped
//     behind a disclosure so it no longer owns the card.
//   • ONE blue action — Start chat, alone under the content, sticky on a phone
//     (the sheet's bottom-bar idiom). Under it one quiet row: the ONE edit door
//     (lore lives inside the editor; its count is a badge, never a door to
//     nothing) and Publish — lifecycle, labelled at every width.
//   • Everything about images lives ON the portrait (`BuildReadyPortrait`):
//     the picker chip, "+2", and the only Studio door (in the lightbox).
//   The workbench has NO door here — it stays the surface for builds in
//   progress, reachable via the failed-portrait door.

import { useState } from "react";
import Link from "next/link";
import { Pencil, Upload } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { CharacterPublishFlow } from "@/components/community/character-publish-flow";
import { cn } from "@/lib/utils";
import { chatUrl, characterEditorUrl } from "@/lib/app-urls";
import { shortCharName } from "@/lib/prompts/speaker-names";
import { type CreatorBuildDetailWire } from "@/lib/characters/creator-schema";
import type { GeneratedImageView } from "@/lib/validators";
import { BuildReadyBody, BuildReadyHeader } from "./build-ready-body";
import { BuildReadyPortrait } from "./build-ready-portrait";

const QUIET_DOOR =
  "flex min-h-9 items-center gap-1.5 rounded-[10px] px-2 text-[12.5px] font-medium text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground pointer-coarse:min-h-11";

export function BuildReady({
  detail,
  viewer,
  images,
  imagesError,
  orderingPortraits,
  onOrderPortraits,
  onChoosePortrait,
  notice,
  sheetHref,
  onPublished,
}: {
  detail: CreatorBuildDetailWire;
  viewer: { name: string; handle: string | null; personaName: string };
  /** The portrait candidates + batch machinery — the rail's own, so ordering
   *  and choosing work right here on the card without opening the workbench. */
  images: GeneratedImageView[];
  imagesError: boolean;
  orderingPortraits: boolean;
  onOrderPortraits: () => void;
  onChoosePortrait: (imageId: string) => void;
  notice?: React.ReactNode;
  /** The workbench door — a navigation, never the retry (audit B3). The
   *  retry itself lives in the cast card's one failure slot (audit B4). */
  sheetHref: string;
  /** Re-read the detail: it is a client read that no longer polls on a
   *  finished build, so without this the card keeps saying "Publish…" (and
   *  reopens the flow as a FIRST publish) until a reload. */
  onPublished: () => void;
}) {
  const [publishing, setPublishing] = useState(false);
  const c = detail.character;
  // The Ready card only renders for a BORN member (status ready), so both
  // post-birth ids are present; the narrowing is for the wire's nullable type.
  const characterRef = detail.characterRef;
  if (!characterRef || !detail.lineageId) return null;
  const loreCount = detail.lore?.entries.length ?? 0;
  const publishLabel = detail.published ? "Publish update…" : "Publish…";

  // The lifecycle doors — ONE mount (the "one edit door" rule is a count, so a
  // width-duplicated copy would break it), riding the NAME row inside the
  // header. They were a row of their own under the blue button, where `ml-auto`
  // stranded Edit and Publish at opposite ends of an otherwise empty strip.
  const actions = (
    <div className="-mr-2 flex shrink-0 flex-wrap items-center justify-end gap-x-1">
      <Link
        href={characterEditorUrl(characterRef)}
        className={QUIET_DOOR}
        aria-label={
          loreCount > 0
            ? `Edit — ${loreCount.toLocaleString("en-US")} lore ${loreCount === 1 ? "entry" : "entries"}`
            : undefined
        }
      >
        <Pencil className="h-3.5 w-3.5 opacity-60" aria-hidden />
        Edit
        {loreCount > 0 ? (
          <span className="rounded-full bg-muted px-1.5 py-px font-mono text-[10px] tabular-nums text-muted-foreground">
            {loreCount.toLocaleString("en-US")} lore
          </span>
        ) : null}
      </Link>
      <button type="button" onClick={() => setPublishing(true)} className={QUIET_DOOR}>
        <Upload className="h-3.5 w-3.5 opacity-60" aria-hidden />
        {publishLabel}
      </button>
      {detail.published ? (
        <a
          href={detail.published.url}
          target="_blank"
          rel="noreferrer"
          className="px-1 text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
        >
          view public page ↗
        </a>
      ) : null}
    </div>
  );

  return (
    // §07/§3.10: on a phone the portrait sits beside the WHO block (half the row —
    // never smaller than the name) and the prose runs full width under both;
    // from `sm` the portrait is a fixed column beside everything.
    <div className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-[300px_minmax(0,1fr)] sm:gap-x-6">
      <BuildReadyPortrait
        className="self-start sm:row-span-3"
        detail={detail}
        characterRef={characterRef}
        images={images}
        imagesError={imagesError}
        orderingPortraits={orderingPortraits}
        onOrderPortraits={onOrderPortraits}
        onChoosePortrait={onChoosePortrait}
        sheetHref={sheetHref}
        notice={notice}
      />
      <BuildReadyHeader character={c} className="sm:col-start-2" actions={actions} />
      <BuildReadyBody
        character={c}
        userName={viewer.personaName}
        className="col-span-2 sm:col-span-1 sm:col-start-2"
      />

      {/* A grid child, so its sticky range is the WHOLE card: on a phone it
          parks above AppNav's tab bar (the sheet's bar, same offsets) for as
          long as this card is on screen; ordinary flow from `sm`. */}
      <div className="sticky bottom-[calc(64px+env(safe-area-inset-bottom))] z-10 col-span-2 -mx-1 rounded-xl bg-card/95 p-1 backdrop-blur-sm sm:static sm:col-span-1 sm:col-start-2 sm:mx-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
        <Link
          href={chatUrl(characterRef)}
          className={cn(
            buttonVariants({ size: "lg" }),
            "h-auto w-full rounded-xl py-3.5 text-[15px] font-semibold shadow-[0_10px_30px_hsl(var(--primary)/0.3)]",
          )}
        >
          {/* On a phone the bar is sticky, so at a card boundary two of them
              can be on screen at once — the name says whose chat this starts. */}
          {/* ONE span: the button is inline-flex, and bare text nodes beside a
              span become separate flex items whose spaces collapse. */}
          <span>
            Start chat<span className="sm:hidden"> with {shortCharName(c.name)}</span> →
          </span>
        </Link>
      </div>


      {/* The EXISTING community flow — same component the library ⋯ menu mounts,
          so the §10.1 screen and the §10.2 avatar gate are the ones already
          shipped. `published` decides first-publish vs version N; opening it as
          a first publish on a live character would misstate the one thing this
          modal exists to make understood. */}
      <CharacterPublishFlow
        active={publishing}
        character={{
          ref: characterRef,
          name: c.name,
          description: c.description,
          personality: c.personality,
          tags: c.tags,
          avatarPath: c.avatarUrl ?? "",
        }}
        publisher={{ name: viewer.name, handle: viewer.handle }}
        nextSeq={detail.published?.nextSeq ?? 1}
        allowImageGeneration={detail.published?.allowImageGeneration ?? false}
        onClose={() => setPublishing(false)}
        onPublished={() => {
          setPublishing(false);
          onPublished();
        }}
      />
    </div>
  );
}
