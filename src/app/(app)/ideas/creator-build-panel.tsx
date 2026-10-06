"use client";

// THE SHEET — /ideas/[ideaRef]/cast/[memberRef]: one cast member's
// workbench, a render of PERSISTED state plus a live tail. Reload (or a return
// from the cast page) resumes with no client state to restore; the state
// machinery lives in `use-build-sheet.ts`.
//
// The page rules this component obeys (the creator rework's state law):
//   • Page = f(URL), never f(build status): this is ALWAYS the workbench. It
//     never swaps itself for a finished-card layout — the cast page
//     (/…/cast) is the finish line, and going there is a CLICK, never a poll
//     side-effect. When the build lands, the progress line flips to ✓s, the
//     sticky bar's Start chat enables, and "✓ view the cast" is the way out.
//   • The progress line is STATUS, not navigation — small inline chips under
//     the header, deliberately not styled like a tab strip (the old card-edge
//     strip read as dead tabs, a real owner-reported misread).

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { chatUrl, characterEditorUrl, creatorIdeaCastUrl } from "@/lib/app-urls";
import { cn } from "@/lib/utils";
import {
  CREATOR_BUILD_SECTIONS,
  CREATOR_STAGE_LABEL,
  buildHasWorkPending,
  buildIsWriting,
  type CreatorBuildSection,
  type CreatorBuildSections,
  type CreatorChargeState,
} from "@/lib/characters/creator-schema";
import { CreatorNoticeView } from "./creator-states";
import { useBuildSheet } from "./use-build-sheet";
import { BuildIdentityBlock } from "./build-identity-block";
import { BuildSectionCard, retryCostSentence } from "./build-section-card";
import { BuildLoreCard } from "./build-lore-card";
import { BuildVoiceCard } from "./build-voice-card";
import { BuildPortraitRail, BuildPortraitThumb } from "./build-portrait-rail";

export function CreatorBuildPanel({
  ideaRef,
  memberRef,
  userName,
}: {
  ideaRef: string;
  memberRef: string;
  /** The resolved {{user}} (`resolveUserName`, on the server page) — prose
   *  sections DISPLAY templated (audit B8); stored text is untouched. */
  userName: string;
}) {
  const sheet = useBuildSheet(ideaRef, memberRef);
  const { detail } = sheet;

  // Newest-landed autoscroll on the sheet's OWN scroll container (§03:
  // "newest section auto-scrolls into view"; scrollTo, never scrollIntoView —
  // that would drag the page). First data only seeds the diff: a reloaded
  // half-built sheet must not jump.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevStates = useRef<Partial<Record<CreatorBuildSection, string | undefined>> | null>(null);
  useEffect(() => {
    if (!detail) return;
    const cur: Partial<Record<CreatorBuildSection, string | undefined>> = {};
    for (const key of CREATOR_BUILD_SECTIONS) cur[key] = detail.sections[key]?.state;
    const prev = prevStates.current;
    prevStates.current = cur;
    if (!prev) return;
    // Never yank the viewport out from under an open editor.
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) return;
    let landed: CreatorBuildSection | null = null;
    for (const key of CREATOR_BUILD_SECTIONS) {
      if (key === "portrait") continue;
      if (cur[key] === "done" && prev[key] !== "done") landed = key;
    }
    const container = scrollRef.current;
    const el =
      container && landed
        ? container.querySelector<HTMLElement>(`[data-build-section="${landed}"]`)
        : null;
    if (container && el) {
      container.scrollTo({ top: Math.max(0, el.offsetTop - 16), behavior: "smooth" });
    }
  }, [detail]);

  if (!detail) {
    return sheet.detailError ? (
      <p role="alert" className="text-sm text-muted-foreground">
        Couldn’t load this sheet — the build is still running on the server.{" "}
        <Link href={creatorIdeaCastUrl(ideaRef)} className="text-primary hover:underline">
          Back to the cast
        </Link>
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">Loading…</p>
    );
  }

  const ready = detail.status === "ready";
  const c = detail.character;
  const template = { char: c.name, user: userName };

  const noticeFor = (section: CreatorBuildSection) =>
    sheet.notice?.section === section ? (
      <CreatorNoticeView
        notice={sheet.notice.body}
        onRetry={sheet.notice.retry}
        onDismiss={sheet.dismissNotice}
      />
    ) : null;

  return (
    <div className="flex flex-col gap-2">
      {/* The way up: one member of the idea's cast, the cast page one click
          away (a back link, not a breadcrumb — owner call 2026-10-03). */}
      <Link
        href={creatorIdeaCastUrl(ideaRef)}
        className="w-fit rounded-sm px-1 text-[12.5px] text-muted-foreground underline-offset-[3px] hover:text-foreground hover:underline pointer-coarse:py-2.5"
      >
        ← Your cast
      </Link>

      <div className="rounded-2xl border bg-card shadow-lg">
        {/* Progress line — plain language, zero pipeline vocabulary, and
            deliberately NOT tab-shaped: a centered inline row of status words
            with a leading label, nothing sitting on the card edge. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-t-2xl border-b bg-muted/30 px-5 py-2.5">
          <span
            role={detail.sections.unreadable ? "alert" : undefined}
            className={cn(
              "font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground",
              detail.sections.unreadable && "text-destructive",
            )}
          >
            {progressLabel(ready, detail.sections, detail.charge)}
          </span>
          {CREATOR_BUILD_SECTIONS.map((key) => {
            const state = detail.sections[key]?.state;
            const writing = state === "running" || sheet.busySection === key;
            return (
              <span
                key={key}
                className={cn(
                  "font-mono text-[11px]",
                  writing && "font-bold text-warning",
                  !writing && state === "done" && "text-success",
                  !writing && state === "failed" && "text-destructive",
                  !writing && (state == null || state === "pending") && "text-muted-foreground",
                )}
              >
                {writing ? "⏳" : state === "done" ? "✓" : state === "failed" ? "!" : "·"}{" "}
                {CREATOR_STAGE_LABEL[key]}
              </span>
            );
          })}
        </div>

        <div className="md:grid md:grid-cols-[minmax(0,1fr)_270px]">
          {/* The sheet — its own scroll container (autoscroll target). */}
          <div
            ref={scrollRef}
            className="ph-no-capture relative flex flex-col gap-4 p-5 sm:p-6 md:max-h-[calc(100dvh-280px)] md:min-h-[420px] md:overflow-y-auto"
          >
            {detail.charge === "refunded" ? (
              <div
                role="status"
                className="rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5 text-xs leading-relaxed"
              >
                <span className="text-warning">Nothing could be written this time.</span>{" "}
                <span className="font-medium text-success">You were not charged.</span>{" "}
                <span className="text-muted-foreground">
                  Retrying a section below runs the build again. {retryCostSentence(detail.charge)}
                </span>
              </div>
            ) : null}

            <BuildIdentityBlock
              state={detail.sections.identity?.state}
              name={c.name}
              age={c.age}
              pronouns={c.pronouns}
              hook={c.hook}
              tags={c.tags}
              canEdit={sheet.canEdit}
              charge={detail.charge}
              busy={sheet.busySection === "identity"}
              hasStash={sheet.hasStash("identity")}
              notice={noticeFor("identity")}
              onCommit={(patch) => sheet.saveCard("identity", patch)}
              onReroll={() => sheet.reroll("identity")}
              onRetry={() => sheet.retrySection("identity")}
              onRestore={() => sheet.restoreSection("identity")}
              media={<BuildPortraitThumb detail={detail} />}
            />

            <BuildSectionCard
              title="Description"
              promise="queued — who they are on the page: what you'd notice, what they do, what they carry"
              section="description"
              state={detail.sections.description?.state}
              text={c.description}
              template={template}
              canEdit={sheet.canEdit}
              charge={detail.charge}
              busy={sheet.busySection === "description"}
              hasStash={sheet.hasStash("description")}
              notice={noticeFor("description")}
              onCommit={(text) => sheet.saveCard("description", { description: text })}
              onReroll={() => sheet.reroll("description")}
              onRetry={() => sheet.retrySection("description")}
              onRestore={() => sheet.restoreSection("description")}
              dataSection="description"
            />

            <BuildSectionCard
              title="Personality"
              promise="queued — how they talk, what they want, what they hide"
              section="personality"
              state={detail.sections.personality?.state}
              text={c.personality}
              template={template}
              canEdit={sheet.canEdit}
              charge={detail.charge}
              busy={sheet.busySection === "personality"}
              hasStash={sheet.hasStash("personality")}
              notice={noticeFor("personality")}
              onCommit={(text) => sheet.saveCard("personality", { personality: text })}
              onReroll={() => sheet.reroll("personality")}
              onRetry={() => sheet.retrySection("personality")}
              onRestore={() => sheet.restoreSection("personality")}
              dataSection="personality"
            />

            <BuildSectionCard
              title="Story & scenario"
              promise="queued — the scenario you meet them in, grown from your idea"
              section="story"
              state={detail.sections.story?.state}
              text={c.scenario}
              template={template}
              canEdit={sheet.canEdit}
              charge={detail.charge}
              busy={sheet.busySection === "story"}
              hasStash={sheet.hasStash("story")}
              notice={noticeFor("story")}
              onCommit={(text) => sheet.saveCard("story", { scenario: text })}
              onReroll={() => sheet.reroll("story")}
              onRetry={() => sheet.retrySection("story")}
              onRestore={() => sheet.restoreSection("story")}
              dataSection="story"
            />

            <BuildLoreCard
              state={detail.sections.lore?.state}
              lore={detail.lore}
              loreRestorable={detail.loreRestorable}
              canEdit={sheet.canEdit}
              charge={detail.charge}
              busy={sheet.busySection === "lore"}
              notice={noticeFor("lore")}
              onReroll={() => sheet.reroll("lore")}
              onRetry={() => sheet.retrySection("lore")}
              onRestore={sheet.restoreLore}
              onSaveEntry={sheet.saveLoreEntry}
              onDeleteEntry={sheet.deleteLoreEntry}
              dataSection="lore"
            />

            <BuildVoiceCard
              state={detail.sections.voice?.state}
              firstMessage={c.firstMessage}
              alternateGreetings={c.alternateGreetings}
              messageExample={c.messageExample}
              template={template}
              canEdit={sheet.canEdit}
              charge={detail.charge}
              busy={sheet.busySection === "voice"}
              hasStash={sheet.hasStash("voice")}
              notice={noticeFor("voice")}
              onCommit={(patch) => sheet.saveCard("voice", patch)}
              onReroll={() => sheet.reroll("voice")}
              onRetry={() => sheet.retrySection("voice")}
              onRestore={() => sheet.restoreSection("voice")}
              dataSection="voice"
            />
          </div>

          {/* Generated images + the look prompt: masked like the column beside it. */}
          <div className="ph-no-capture border-t p-5 md:border-l md:border-t-0">
            <BuildPortraitRail
              detail={detail}
              images={sheet.images}
              imagesError={sheet.imagesError}
              orderingPortraits={sheet.orderingPortraits}
              busyRetry={sheet.busySection === "portrait"}
              notice={noticeFor("portrait")}
              onSaveLook={sheet.saveLook}
              onOrder={sheet.orderPortraits}
              onChoose={sheet.chooseAvatar}
              onRetry={() => sheet.retrySection("portrait")}
            />
          </div>
        </div>

        {/* Bottom bar — Start chat gates on the FULL card (`ready` flips when
            every text section is done and the portrait has SETTLED — done or
            failed; a failed portrait keeps its retry on the Ready card, owner
            ruling 2026-08-23). The finish line is the CAST PAGE, one click
            away — landing never swaps this layout out from under the user.
            §07: sticky on a phone (the sheet is tall and this is the exit),
            parked above AppNav's mobile tab bar and safe-area aware; ordinary
            flow again from `sm` up. Opaque, not `/20`, while sticky — sheet
            content scrolls UNDER it and must not read through. */}
        <div className="sticky bottom-(--tab-bar-clearance) z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-b-2xl border-t bg-card/95 px-5 py-4 backdrop-blur-sm max-sm:gap-x-3 max-sm:px-4 max-sm:py-3 sm:static sm:bg-muted/20 sm:backdrop-blur-none">
          {/* A link wearing the button (no Link>Button nesting, audit §4).
              One row down to 320 (M-17): below `sm` the button keeps its 44px
              height but drops the lg side padding, and the two links drop
              their filler words. */}
          {ready && detail.characterRef ? (
            <Link href={chatUrl(detail.characterRef)} className={buttonVariants({ size: "lg", className: "max-sm:px-4" })}>
              Start chat →
            </Link>
          ) : (
            <Button type="button" size="lg" disabled className="max-sm:px-4">
              Start chat →
            </Button>
          )}
          {ready ? (
            <Link
              href={creatorIdeaCastUrl(ideaRef)}
              className="touch-zone text-[11.5px] font-medium text-success underline decoration-border underline-offset-[3px] hover:text-foreground"
            >
              ✓ <span className="max-sm:hidden">see the</span> cast →
            </Link>
          ) : (
            <span className="font-mono text-[10px] text-muted-foreground max-sm:min-w-0 max-sm:flex-1">
              enables when the whole card is ready
            </span>
          )}
          {/* The full editor is a CHARACTER page — it only exists once the
              character is born (ready). Pre-birth, this sheet IS the editor. */}
          {ready && detail.characterRef ? (
            <Link
              href={characterEditorUrl(detail.characterRef)}
              className="touch-zone ml-auto py-1 text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
            >
              <span className="max-sm:hidden">open</span> full editor
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The progress line's leading word — what the build IS, never a duration
 *  promise (audit §3.4) and never "writing" for a corrupt map (audit B7). */
function progressLabel(ready: boolean, sections: CreatorBuildSections, charge: CreatorChargeState | null): string {
  if (sections.unreadable) return "couldn’t read this build — reload";
  if (buildIsWriting(sections, charge)) return "writing";
  const failed = CREATOR_BUILD_SECTIONS.filter((k) => sections[k]?.state === "failed");
  if (failed.some((k) => k !== "portrait")) return "stopped";
  // Before `ready`: a born character whose portrait retry is running is
  // still painting, not "✓ written".
  if (buildHasWorkPending(sections, charge)) return "written · painting the portrait";
  if (ready) return "✓ written";
  return failed.length > 0 ? "stopped" : "draft";
}
