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
//   • ONE blue action. Everything else is a quiet side door: Fine-tune (the
//     existing full editor), Lore (the deep lorebook page), Publish… (the
//     existing community flow). "change portrait" goes back to the sheet, which
//     is where the rail and the per-section ✎/↻ live.

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { MessageContent } from "@/components/message-content";
import { CharacterPortrait } from "@/components/character-portrait";
import { CharacterPublishFlow } from "@/components/community/character-publish-flow";
import { applyTemplating } from "@/lib/prompts/templating";
import { chatUrl, characterEditorUrl } from "@/lib/app-urls";
import {
  buildHasWorkPending,
  type CreatorBuildDetailWire,
  type CreatorCastMemberWire,
} from "@/lib/characters/creator-schema";
import { CastCard } from "./creator-cast";
import { possessive } from "./build-portrait-rail";

export function BuildReady({
  detail,
  cast,
  viewer,
  onChangePortrait,
}: {
  detail: CreatorBuildDetailWire;
  /** The idea's other members — a multi-character build shows the §05b strip
   *  under the card so chatting with one never hides the rest. */
  cast: CreatorCastMemberWire[];
  viewer: { name: string; handle: string | null; personaName: string };
  onChangePortrait: () => void;
}) {
  const [publishing, setPublishing] = useState(false);
  const c = detail.character;
  const loreCount = detail.lore?.entries.length ?? 0;
  const siblings = cast.filter((m) => m.characterRef !== detail.characterRef);
  const stillWorking = siblings.filter((m) => buildHasWorkPending(m.sections, m.charge)).length;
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
          {/* The rail (and every ✎/↻) lives one tap back on the sheet — quiet,
              because the 90% who like this portrait never need it. Loud when the
              render failed: it is then the only way forward, so it stops being a
              whisper and says what it is for. */}
          <button
            type="button"
            onClick={onChangePortrait}
            className={
              portraitFailed
                ? "self-center rounded-[9px] border border-remix/45 bg-remix/10 px-3 py-1.5 text-[11px] font-medium text-remix transition-colors hover:bg-remix/20 pointer-coarse:min-h-11"
                : "self-center text-[10.5px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground pointer-coarse:min-h-11"
            }
          >
            {portraitFailed ? "↻ try the portrait again" : "change portrait"}
          </button>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap gap-1.5">
              <span className="rounded-md border border-success/30 bg-success/10 px-2.5 py-[3px] font-mono text-[10px] text-success">
                ✓ saved to your library
              </span>
              {loreCount > 0 ? (
                <span className="rounded-md border px-2.5 py-[3px] font-mono text-[10px] text-muted-foreground">
                  {loreCount} lore {loreCount === 1 ? "entry" : "entries"} written
                </span>
              ) : null}
            </div>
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

          {/* §07: side doors centre under the CTA on a phone, left-aligned from
              `sm` up (where the "side doors" tag can sit on the right). */}
          <div className="flex flex-wrap items-center justify-center gap-x-3.5 gap-y-2 sm:justify-start">
            <Link href={characterEditorUrl(detail.characterRef)} className={SIDE_DOOR}>
              Fine-tune in full editor
            </Link>
            <Link href={characterEditorUrl(detail.characterRef, "lore")} className={SIDE_DOOR}>
              Lore{loreCount > 0 ? ` · ${loreCount} ${loreCount === 1 ? "entry" : "entries"}` : ""}
            </Link>
            <button type="button" onClick={() => setPublishing(true)} className={SIDE_DOOR}>
              {detail.published ? "Publish update…" : "Publish…"}
            </button>
            {detail.published ? (
              <a
                href={detail.published.url}
                target="_blank"
                rel="noreferrer"
                className={SIDE_DOOR}
              >
                view public page ↗
              </a>
            ) : null}
            <span className="hidden rounded-[5px] border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.08em] text-muted-foreground sm:ml-auto sm:inline">
              side doors
            </span>
          </div>
        </div>
      </div>

      {siblings.length > 0 ? (
        <div className="flex flex-col gap-2.5 border-t pt-4">
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
            the rest of this cast · {cast.length}
            {/* The strip TAKES OVER from the tab strip the moment this build
                lands, which — mid-batch — looks like the others were dropped.
                Say what is still coming, so the handover reads as a handover.
                Live: the sheet keeps polling the idea until every member's work
                is done, the portrait included (buildHasWorkPending). */}
            {stillWorking > 0 ? (
              <span className="text-warning"> · ⏳ {stillWorking} still finishing</span>
            ) : null}
          </span>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {siblings.map((m) => (
              <CastCard key={m.characterRef} member={m} />
            ))}
          </div>
        </div>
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

const SIDE_DOOR =
  "text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground pointer-coarse:min-h-11";
