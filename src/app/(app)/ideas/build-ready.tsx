"use client";

// READY (design §05) — "chat is the finish line". Build's END STATE on the same
// screen, not a new page: the sheet stops being a workbench and becomes the one
// thing the user came for.
//
// The three rules the annotations make load-bearing:
//   • NO "Create" button anywhere. The character has existed since Build start;
//     the green badge CONFIRMS, it never asks. (This is what killed the old
//     creator's dirty-state anxiety — there is nothing left to submit.)
//   • The first message is shown in REAL chat treatment, because it is the
//     make-or-break artifact for "do I want to chat": one glance, then the CTA.
//     So it renders through `MessageContent`, the chat room's own component —
//     italic narration, amber dialogue — never a re-implementation of it.
//   • ONE blue action; every other control is grouped WITH what it acts on
//     (proximity = scope): portrait generation ("+2" add-tile + candidate
//     strip) rides the portrait itself; the content doors (Studio · Edit
//     character · Lore) are one equal-tile row under the CTA; Publish —
//     lifecycle, not editing — takes the card's top-right corner like every
//     share/publish control. The workbench has NO door here — post-build it
//     only duplicated the editor (whose fields carry their own ✦ wands); it
//     stays the surface for builds in progress, reachable via `?sheet=1`.

import { useState } from "react";
import Link from "next/link";
import { BookOpen, Pencil, Sparkles, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MessageContent } from "@/components/message-content";
import { CharacterPortrait } from "@/components/character-portrait";
import { CharacterPublishFlow } from "@/components/community/character-publish-flow";
import { applyTemplating } from "@/lib/prompts/templating";
import { cn } from "@/lib/utils";
import { chatUrl, characterEditorUrl, studioUrl } from "@/lib/app-urls";
import { type CreatorBuildDetailWire } from "@/lib/characters/creator-schema";
import type { GeneratedImageView } from "@/lib/validators";
import {
  BatchShortNotice,
  OrderPortraitsButton,
  PortraitCandidateGrid,
  possessive,
} from "./build-portrait-rail";

export function BuildReady({
  detail,
  viewer,
  images,
  orderingPortraits,
  onOrderPortraits,
  onChoosePortrait,
  notice,
  onRetryPortrait,
  onChangePortrait,
}: {
  detail: CreatorBuildDetailWire;
  viewer: { name: string; handle: string | null; personaName: string };
  /** The portrait candidates + batch machinery — the rail's own, so ordering
   *  and choosing work right here on the card without opening the workbench. */
  images: GeneratedImageView[];
  orderingPortraits: boolean;
  onOrderPortraits: () => void;
  onChoosePortrait: (imageId: string) => void;
  notice?: React.ReactNode;
  /** Re-render the failed first portrait in place (the section retry). */
  onRetryPortrait: () => void;
  /** The workbench door — a navigation, never the retry (audit B3). */
  onChangePortrait: () => void;
}) {
  const [publishing, setPublishing] = useState(false);
  const c = detail.character;
  // The Ready card only renders for a BORN member (status ready), so both
  // post-birth ids are present; the narrowing is for the wire's nullable type.
  const characterRef = detail.characterRef;
  const lineageId = detail.lineageId;
  if (!characterRef || !lineageId) return null;
  const loreCount = detail.lore?.entries.length ?? 0;
  const portrait = detail.sections.portrait;
  const portraitRendering = portrait?.state === "running" || portrait?.state === "pending";
  // A failed render is its OWN state (fragility 7/13). It used to fall through
  // to "no portrait yet" — the empty state — so a screen refusal read as "still
  // coming" and the user waited for something that was never going to arrive.
  const portraitFailed = portrait?.state === "failed";
  // While a batch is ordering/rendering the whole overlay stays up, so
  // results never land invisibly.
  const revealStrip = orderingPortraits || detail.portraitBatch?.status === "queued";

  return (
    <div className="flex flex-col gap-5">
      {/* §07: the portrait sits BESIDE the name/badge on a phone too — a row at
          every width, only the portrait's share of it changes. From `sm` the
          portrait column STRETCHES and the artwork fills it edge to edge, so
          its bottom always meets the footer line — no void under the image,
          no height that depends on candidates. min-h keeps a short first
          message from squashing the artwork. */}
      <div className="flex flex-row gap-4 sm:min-h-[320px] sm:gap-6">
        <div className="flex w-1/3 max-w-[200px] flex-none flex-col gap-2 self-start sm:w-2/5 sm:self-stretch">
          {c.avatarUrl ? (
            <div className="group/pcard relative sm:min-h-0 sm:flex-1">
              <CharacterPortrait
                src={c.avatarUrl}
                name={c.name}
                fallback={c.name.slice(0, 2).toUpperCase()}
                className="aspect-[3/4] w-full rounded-[13px] border shadow-[0_16px_40px_rgba(0,0,0,0.45)] sm:aspect-auto sm:h-full"
                // Expanding pages through ALL candidates (‹ › / ← → / swipe),
                // starting at the current avatar; the caption slot becomes
                // the door to render more looks in the studio.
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
                lightboxAction={
                  <Link
                    href={studioUrl(characterRef)}
                    className="rounded-full border border-white/20 bg-white/10 px-4 py-2 text-[13px] font-medium text-white backdrop-blur-xs transition-colors hover:bg-white/20"
                  >
                    ✦ Generate more in the Studio
                  </Link>
                }
              />
              {/* ALL portrait generation lives ON the portrait: the candidate
                  strip plus the "+2 · price" add-tile ride a scrim on its
                  bottom edge, INSIDE its footprint — placement says what "+2"
                  makes (more of these), and nothing here can move a pixel of
                  the card. On a mouse the overlay rests hidden and reveals on
                  hover/focus (the zoom control's own idiom) — EXCEPT while a
                  batch is ordering/rendering, when it stays up so results
                  never land invisibly. Touch can't hover, so there it is
                  always visible. */}
              {!portraitFailed ? (
                <div className="absolute inset-x-0 bottom-0 rounded-b-[13px] px-1.5 pb-1.5 pt-8">
                  {/* The scrim + comparison thumbs hover-reveal; the "+2"
                      add-tile does NOT — it is the call to action, and a CTA
                      that only exists on hover is one nobody discovers. The
                      hidden thumbs also drop pointer-events so an invisible
                      button can never eat a tap. */}
                  <div
                    aria-hidden
                    className={cn(
                      "absolute inset-0 rounded-b-[13px] bg-gradient-to-t from-black/85 via-black/50 to-transparent transition-opacity duration-300",
                      revealStrip
                        ? "opacity-100"
                        : "opacity-0 group-hover/pcard:opacity-100 pointer-coarse:opacity-100",
                    )}
                  />
                  <div className="relative flex items-end gap-1.5">
                    <div
                      className={cn(
                        "min-w-0 transition-opacity duration-300",
                        revealStrip
                          ? "opacity-100"
                          : "pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/pcard:pointer-events-auto group-hover/pcard:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
                      )}
                    >
                      <PortraitCandidateGrid
                        detail={detail}
                        images={images}
                        onChoose={onChoosePortrait}
                        compact
                      />
                    </div>
                    {/* ml-auto pins the CTA to the bottom-RIGHT corner — a
                        stable perch (the zoom control owns top-right), outside
                        the strip's scroll area so it never drifts out of
                        reach as candidates accumulate. */}
                    <div className="ml-auto">
                      <OrderPortraitsButton
                        detail={detail}
                        orderingPortraits={orderingPortraits}
                        onOrder={onOrderPortraits}
                        compact
                      />
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <div
              className={`flex aspect-[3/4] w-full items-center justify-center rounded-[13px] border-[1.5px] border-dashed p-4 text-center sm:aspect-auto sm:min-h-0 sm:flex-1 ${
                portraitFailed
                  ? "border-destructive/40 bg-destructive/[0.06]"
                  : "bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)]"
              }`}
            >
              {portraitFailed ? (
                // Platform-failure framing, never a violation — the same line
                // the studio already gives this exact code (studio-thread.tsx).
                // "nothing extra" because the portrait is inside the flat build
                // price: there is no separate charge to have refunded.
                <span role="status" className="font-mono text-[10.5px] leading-relaxed text-destructive">
                  {portrait?.error === "screen_refused"
                    ? "this one didn’t come out usable — nothing extra was charged"
                    : "the portrait didn’t render — nothing extra was charged"}
                  <br />
                  <span className="text-muted-foreground">
                    tweak the look below and render again
                  </span>
                </span>
              ) : (
                <span className="font-mono text-[10.5px] text-warning">
                  {portraitRendering ? "⏳ rendering — included, ~15s" : "no portrait yet"}
                </span>
              )}
            </div>
          )}
          {/* Under the portrait only the FAILED state keeps a button — it is
              then the only way forward. Every other portrait BUTTON lives in
              the footer bar, and the candidates ride the portrait itself. */}
          {portraitFailed ? (
            <>
              <button
                type="button"
                onClick={onRetryPortrait}
                className="self-center rounded-[9px] border border-remix/45 bg-remix/10 px-3 py-1.5 text-[11px] font-medium text-remix transition-colors hover:bg-remix/20 pointer-coarse:min-h-11"
              >
                ↻ try the portrait again
              </button>
              <button
                type="button"
                onClick={onChangePortrait}
                className="self-center text-[11px] text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline pointer-coarse:min-h-11"
              >
                Change portrait in the workbench →
              </button>
              {notice}
            </>
          ) : (
            <>
              <BatchShortNotice detail={detail} />
              {notice}
            </>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3.5">
          {/* Publish is LIFECYCLE, not editing — it takes the object's
              top-right corner, where every share/publish control lives
              (Docs, Figma, GitHub), visually apart from the content tools. */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <h1 className="text-[25px] font-bold leading-tight tracking-[-0.01em]">{c.name}</h1>
              {c.hook ? (
                <p className="text-[13px] italic text-muted-foreground">{c.hook}</p>
              ) : null}
            </div>
            <div className="flex flex-none flex-col items-end gap-1.5">
              <button
                type="button"
                onClick={() => setPublishing(true)}
                // Icon-only on a phone — the full label beside the name would
                // crush the name column into a one-word-per-line sliver.
                aria-label={detail.published ? "Publish update…" : "Publish…"}
                className="flex h-9 items-center gap-1.5 rounded-[10px] border bg-background/40 px-2.5 text-[12.5px] font-medium text-foreground/85 transition-colors hover:bg-muted/60 hover:text-foreground sm:px-3.5"
              >
                <Upload className="h-3.5 w-3.5 opacity-60" aria-hidden />
                <span className="hidden sm:inline">
                  {detail.published ? "Publish update…" : "Publish…"}
                </span>
              </button>
              {detail.published ? (
                <a
                  href={detail.published.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
                >
                  view public page ↗
                </a>
              ) : null}
            </div>
          </div>

          {/* flex-1: the box absorbs any slack (e.g. the row's min-height on
              a short message), so Start chat always sits at the BOTTOM of the
              row — a constant gap above the footer bar — instead of floating
              with a variable void beneath it. */}
          <div className="flex flex-1 flex-col gap-1.5 rounded-[11px] border bg-background/40 px-[15px] py-[13px]">
            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">
              {possessive(c.pronouns)} first message
            </span>
            {c.firstMessage ? (
              // Templated exactly as the chat room does it — "real chat
              // treatment" is a lie if the reader is shown a raw {{user}} in
              // the one line the whole screen exists to sell.
              <MessageContent
                text={applyTemplating(c.firstMessage, c.name, viewer.personaName)}
                className="text-[12.5px]"
              />
            ) : (
              <span className="text-[12.5px] text-muted-foreground">
                No opening line — add one in the full editor.
              </span>
            )}
          </div>

          <Link href={chatUrl(characterRef)} className="block">
            <Button
              type="button"
              size="lg"
              className="h-auto w-full rounded-xl py-3.5 text-[15px] font-semibold shadow-[0_10px_30px_hsl(var(--primary)/0.3)]"
            >
              Start chat →
            </Button>
          </Link>

          {/* The content doors, importance-ordered left→right. Studio leads
              with the generative (remix) accent; Edit is the ONE edit door
              ("AI vs manual" is a false split — the editor's fields each
              carry a ✦ wand, so that choice happens at the point of action);
              Lore is the editor's lore section, surfaced for its count.
              The Studio door carries NO `?prompt=`: the Studio is a
              conversation, and the model already gets the look on every
              turn (character sheet + pinned identity, lib/studio/turns.ts)
              — a pre-filled look line only ever read as machine text. */}
          <div className="grid gap-2 sm:grid-cols-3">
            <Link href={studioUrl(characterRef)} className={STUDIO_TILE}>
              <Sparkles className="h-3.5 w-3.5" aria-hidden />
              Studio
            </Link>
            <Link href={characterEditorUrl(characterRef)} className={ACTION_TILE}>
              <Pencil className="h-3.5 w-3.5 opacity-60" aria-hidden />
              Edit character
            </Link>
            <Link href={characterEditorUrl(characterRef, "lore")} className={ACTION_TILE}>
              <BookOpen className="h-3.5 w-3.5 opacity-60" aria-hidden />
              Lore{loreCount > 0 ? ` · ${loreCount}` : ""}
            </Link>
          </div>
        </div>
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
        onPublished={() => setPublishing(false)}
      />
    </div>
  );
}

// h-11 = a 44px touch target on every pointer; the grid gives the three doors
// equal widths. Studio wears the generative (remix) accent the priced portrait
// controls already use — same silhouette, one accented door.
const TILE_GEOMETRY =
  "flex h-11 items-center justify-center gap-1.5 rounded-[10px] px-2 text-[12px] font-medium transition-colors";
const ACTION_TILE = `${TILE_GEOMETRY} border bg-background/40 text-foreground/80 hover:bg-muted/60 hover:text-foreground`;
const STUDIO_TILE = `${TILE_GEOMETRY} border border-remix/45 bg-remix/10 text-remix hover:bg-remix/20`;
