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
//   • ONE blue action. Every secondary action — portrait ones included —
//     lives in ONE full-width footer bar of equal-height tiles that grow to
//     fill each row. One bar means one baseline: the card's bottom edge is
//     the bar, never two columns bottoming out at different heights (which is
//     exactly how the previous two layouts read as misaligned).

import { useState } from "react";
import Link from "next/link";
import { BookOpen, Image as ImageIcon, Pencil, Sparkles, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MessageContent } from "@/components/message-content";
import { CharacterPortrait } from "@/components/character-portrait";
import { CharacterPublishFlow } from "@/components/community/character-publish-flow";
import { applyTemplating } from "@/lib/prompts/templating";
import { cn } from "@/lib/utils";
import { chatUrl, characterEditorUrl } from "@/lib/app-urls";
import { type CreatorBuildDetailWire } from "@/lib/characters/creator-schema";
import type { GeneratedImageView } from "@/lib/validators";
import {
  OrderPortraitsButton,
  PortraitCandidateGrid,
  lookStudioHref,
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
  onChangePortrait: () => void;
}) {
  const [publishing, setPublishing] = useState(false);
  const c = detail.character;
  const loreCount = detail.lore?.entries.length ?? 0;
  const portrait = detail.sections.portrait;
  const portraitRendering = portrait?.state === "running" || portrait?.state === "pending";
  // A failed render is its OWN state (fragility 7/13). It used to fall through
  // to "no portrait yet" — the empty state — so a screen refusal read as "still
  // coming" and the user waited for something that was never going to arrive.
  const portraitFailed = portrait?.state === "failed";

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
              />
              {/* The candidates ride a scrim on the portrait's bottom edge —
                  INSIDE its footprint — so having them, ordering more, or
                  having none never moves a single pixel of the card. Only
                  rendered once there is a choice to make (2+ renders, or a
                  batch in flight). On a mouse the strip rests hidden and
                  reveals on hover/focus (the zoom control's own idiom, so the
                  artwork isn't permanently covered) — EXCEPT while a batch is
                  ordering/rendering, when it stays up so the results of the
                  footer's "↻ 2 more" tap never land invisibly. Touch can't
                  hover, so there it is always visible. */}
              {!portraitFailed &&
              (images.length > 1 || detail.portraitBatch?.status === "queued") ? (
                <div
                  className={cn(
                    "absolute inset-x-0 bottom-0 rounded-b-[13px] bg-gradient-to-t from-black/85 via-black/50 to-transparent px-1.5 pb-1.5 pt-8 transition-opacity duration-300",
                    orderingPortraits || detail.portraitBatch?.status === "queued"
                      ? "opacity-100"
                      : "opacity-0 focus-within:opacity-100 group-hover/pcard:opacity-100 pointer-coarse:opacity-100",
                  )}
                >
                  <PortraitCandidateGrid
                    detail={detail}
                    images={images}
                    onChoose={onChoosePortrait}
                    compact
                  />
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
            <button
              type="button"
              onClick={onChangePortrait}
              className="self-center rounded-[9px] border border-remix/45 bg-remix/10 px-3 py-1.5 text-[11px] font-medium text-remix transition-colors hover:bg-remix/20 pointer-coarse:min-h-11"
            >
              ↻ try the portrait again
            </button>
          ) : (
            notice
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-[25px] font-bold leading-tight tracking-[-0.01em]">{c.name}</h1>
            {c.hook ? (
              <p className="text-[13px] italic text-muted-foreground">{c.hook}</p>
            ) : null}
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
                variant="character"
                className="text-[12.5px]"
              />
            ) : (
              <span className="text-[12.5px] text-muted-foreground">
                No opening line — add one in the full editor.
              </span>
            )}
          </div>

          <Link href={chatUrl(detail.characterRef)} className="block">
            <Button
              type="button"
              size="lg"
              className="h-auto w-full rounded-xl py-3.5 text-[15px] font-semibold shadow-[0_10px_30px_hsl(var(--primary)/0.3)]"
            >
              Start chat →
            </Button>
          </Link>

        </div>
      </div>

      {/* §07: the footer bar — EVERY secondary action, portrait's included, in
          one full-card-width row of equal-height tiles. `flex-1` + a min width
          makes each wrapped row fill edge to edge, so there is exactly one
          bottom baseline at every viewport and every tile count. */}
      <div className="flex flex-wrap gap-2 border-t pt-4">
        {portraitFailed ? null : (
          <OrderPortraitsButton
            detail={detail}
            orderingPortraits={orderingPortraits}
            onOrder={onOrderPortraits}
            className={TILE_GEOMETRY}
          />
        )}
        <button type="button" onClick={onChangePortrait} className={ACTION_TILE}>
          <ImageIcon className="h-3.5 w-3.5 opacity-60" aria-hidden />
          Change portrait
        </button>
        <Link href={characterEditorUrl(detail.characterRef)} className={ACTION_TILE}>
          <Pencil className="h-3.5 w-3.5 opacity-60" aria-hidden />
          Full editor
        </Link>
        <Link href={characterEditorUrl(detail.characterRef, "lore")} className={ACTION_TILE}>
          <BookOpen className="h-3.5 w-3.5 opacity-60" aria-hidden />
          Lore{loreCount > 0 ? ` · ${loreCount}` : ""}
        </Link>
        <Link href={lookStudioHref(detail)} className={ACTION_TILE}>
          <Sparkles className="h-3.5 w-3.5 opacity-60" aria-hidden />
          Studio
        </Link>
        <button type="button" onClick={() => setPublishing(true)} className={ACTION_TILE}>
          <Upload className="h-3.5 w-3.5 opacity-60" aria-hidden />
          {detail.published ? "Publish update…" : "Publish…"}
        </button>
      </div>
      {detail.published ? (
        <a
          href={detail.published.url}
          target="_blank"
          rel="noreferrer"
          className="self-center text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
        >
          view public page ↗
        </a>
      ) : null}

      {/* The EXISTING community flow — same component the library ⋯ menu mounts,
          so the §10.1 screen and the §10.2 avatar gate are the ones already
          shipped. `published` decides first-publish vs version N; opening it as
          a first publish on a live character would misstate the one thing this
          modal exists to make understood. */}
      <CharacterPublishFlow
        active={publishing}
        character={{
          id: detail.lineageId,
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

// h-11 = a 44px touch target on every pointer; `min-w + flex-1` lets tiles
// share each wrapped row equally, edge to edge. The geometry is split out so
// the priced OrderPortraitsButton can take the same shape while keeping its
// own remix/disabled colors — one bar, one silhouette, two palettes.
const TILE_GEOMETRY =
  "flex h-11 min-w-[150px] flex-1 items-center justify-center gap-1.5 rounded-[10px] px-2 py-0 text-[12px] font-medium";
const ACTION_TILE = `${TILE_GEOMETRY} border bg-background/40 text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground`;
