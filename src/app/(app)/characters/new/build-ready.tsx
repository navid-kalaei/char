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
//   • ONE blue action. Everything else is a row of uniform secondary chips
//     under it: Change portrait (back to the sheet, where the rail and the
//     per-section ✎/↻ live), Fine-tune (the existing full editor), Lore, the
//     studio deep-link, Publish… (the existing community flow).

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { MessageContent } from "@/components/message-content";
import { CharacterPortrait } from "@/components/character-portrait";
import { CharacterPublishFlow } from "@/components/community/character-publish-flow";
import { applyTemplating } from "@/lib/prompts/templating";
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
          every width, only the portrait's share of it changes. */}
      <div className="flex flex-row gap-4 sm:gap-6">
        <div className="flex w-1/3 max-w-[200px] flex-none flex-col gap-2 self-start sm:w-2/5">
          {c.avatarUrl ? (
            <CharacterPortrait
              src={c.avatarUrl}
              name={c.name}
              fallback={c.name.slice(0, 2).toUpperCase()}
              className="aspect-[3/4] w-full rounded-[13px] border shadow-[0_16px_40px_rgba(0,0,0,0.45)]"
            />
          ) : (
            <div
              className={`flex aspect-[3/4] w-full items-center justify-center rounded-[13px] border-[1.5px] border-dashed p-4 text-center ${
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
              then the only way forward. The everyday door back to the sheet
              ("Change portrait") lives in the action row with its peers. */}
          {portraitFailed ? (
            <button
              type="button"
              onClick={onChangePortrait}
              className="self-center rounded-[9px] border border-remix/45 bg-remix/10 px-3 py-1.5 text-[11px] font-medium text-remix transition-colors hover:bg-remix/20 pointer-coarse:min-h-11"
            >
              ↻ try the portrait again
            </button>
          ) : (
            <>
              {/* The rail's own candidates + priced "↻ 2 more", right on the
                  card. The grid only appears once there is a choice to make
                  (2+ renders, or a batch in flight) — a lone thumbnail under
                  the same image says nothing. */}
              {images.length > 1 || detail.portraitBatch?.status === "queued" ? (
                <PortraitCandidateGrid
                  detail={detail}
                  images={images}
                  onChoose={onChoosePortrait}
                />
              ) : null}
              <OrderPortraitsButton
                detail={detail}
                orderingPortraits={orderingPortraits}
                onOrder={onOrderPortraits}
              />
              {notice}
            </>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-[25px] font-bold leading-tight tracking-[-0.01em]">{c.name}</h1>
            {c.hook ? (
              <p className="text-[13px] italic text-muted-foreground">{c.hook}</p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5 rounded-[11px] border bg-background/40 px-[15px] py-[13px]">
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

          {/* §07: secondary actions — uniform chips that read as buttons, not
              as stray text; centred under the CTA on a phone, left-aligned
              from `sm` up. */}
          <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
            <button type="button" onClick={onChangePortrait} className={ACTION_CHIP}>
              ↻ Change portrait
            </button>
            <Link href={characterEditorUrl(detail.characterRef)} className={ACTION_CHIP}>
              Fine-tune in full editor
            </Link>
            <Link href={characterEditorUrl(detail.characterRef, "lore")} className={ACTION_CHIP}>
              Lore{loreCount > 0 ? ` · ${loreCount}` : ""}
            </Link>
            <Link href={lookStudioHref(detail)} className={ACTION_CHIP}>
              Tweak the look in the studio
            </Link>
            <button type="button" onClick={() => setPublishing(true)} className={ACTION_CHIP}>
              {detail.published ? "Publish update…" : "Publish…"}
            </button>
            {detail.published ? (
              <a
                href={detail.published.url}
                target="_blank"
                rel="noreferrer"
                className={ACTION_CHIP}
              >
                view public page ↗
              </a>
            ) : null}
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

const ACTION_CHIP =
  "rounded-[9px] border bg-background/40 px-3 py-1.5 text-[11.5px] font-medium text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground pointer-coarse:min-h-11";
