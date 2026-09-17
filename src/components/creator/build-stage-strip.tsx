// The in-flight build's progress costume (design §05b): the stage WORD that
// fills a dashed portrait slot ("⏳ story…") and, under the name, the readable
// stage list — a filling bar, one labelled pill per stage, and a sentence
// naming what is being written right now. Both are pure renders of
// `creator_build.sections`.
//
// Deliberately NOT a client module: the cast grid renders these in the browser
// while /library renders the very same cells on the server, and the design's
// hard rule is that a pending card looks identical in both places. One file, no
// "use client", so either side can import it.

import { Check, Loader2 } from "lucide-react";
import {
  CREATOR_BUILD_SECTIONS,
  CREATOR_STAGE_LABEL,
  type CreatorBuildSection,
  type CreatorBuildSections,
} from "@/lib/characters/creator-schema";
import { cn } from "@/lib/utils";

/** The text stages, in write order. The portrait is excluded everywhere a
 *  build's progress is summarised: it never blocks chat and finishes in the
 *  background, so counting it would hold the strip back after the card is
 *  already tappable. */
const TEXT_STAGES = CREATOR_BUILD_SECTIONS.filter((s) => s !== "portrait");

/** The stage a build is on right now — the running one, else the next queued
 *  one, else null (nothing is moving: it landed, or it was abandoned). */
export function buildStage(sections: CreatorBuildSections): CreatorBuildSection | null {
  return (
    TEXT_STAGES.find((k) => sections[k]?.state === "running") ??
    TEXT_STAGES.find((k) => sections[k]?.state == null || sections[k]?.state === "pending") ??
    null
  );
}

/** "story", "voice & greeting" — the stage word as it reads inside a sentence. */
export function buildStageWord(sections: CreatorBuildSections): string | null {
  const stage = buildStage(sections);
  return stage ? CREATOR_STAGE_LABEL[stage].toLowerCase() : null;
}

/** What is being written RIGHT NOW, as it reads after "Writing …": "their
 *  story", "description, story, lore" for a small wave, "5 sections" for a
 *  big one — the pass runs stages in parallel, so a single stage word
 *  understates it. Null when nothing is running. */
export function buildRunningPhrase(sections: CreatorBuildSections): string | null {
  const running = TEXT_STAGES.filter((k) => sections[k]?.state === "running");
  const first = running[0];
  if (!first) return null;
  if (running.length === 1) return `their ${CREATOR_STAGE_LABEL[first].toLowerCase()}`;
  if (running.length <= WAVE_NAMES_MAX) {
    return running.map((k) => CREATOR_STAGE_LABEL[k].toLowerCase()).join(", ");
  }
  return `${running.length} sections`;
}

/** Past this many stages running at once the sentence counts instead of naming. */
const WAVE_NAMES_MAX = 3;

/**
 * The stage list: a bar that fills as stages land, one pill per stage (✓ green
 * landed · spinning amber for the one being written · dashed for still to come
 * · red for failed) and a plain sentence saying what is happening and how far
 * along it is.
 *
 * Pronouns are deliberately absent from the sentence: the cast read carries no
 * pronouns, and guessing them from a name is exactly the mistake this codebase
 * refuses to make. "their" is correct for every character.
 */
export function BuildStageStrip({
  sections,
  caption = true,
  className,
}: {
  sections: CreatorBuildSections;
  /** The trailing sentence — the caller passes its own "is this still being
   *  written?" answer, because a stalled or abandoned draft needs a sentence
   *  only the caller (which knows the charge) can write. */
  caption?: boolean;
  className?: string;
}) {
  const done = TEXT_STAGES.filter((k) => sections[k]?.state === "done").length;
  const failed = TEXT_STAGES.filter((k) => sections[k]?.state === "failed").length;
  const phrase = buildRunningPhrase(sections);
  const running = phrase != null;
  // The bar counts a running stage as half-landed, so it moves on every poll
  // rather than sitting still for a whole stage.
  const filled = ((done + (running ? 0.5 : 0)) / TEXT_STAGES.length) * 100;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={TEXT_STAGES.length}
        aria-valuenow={done}
        aria-label="Build progress"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-700 ease-out",
            failed > 0 ? "bg-destructive/70" : "bg-success",
          )}
          style={{ width: `${filled}%` }}
        />
      </div>

      <ul className="flex flex-wrap gap-1.5">
        {TEXT_STAGES.map((stage) => {
          const state = sections[stage]?.state;
          return (
            <li
              key={stage}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] leading-none",
                state === "done" && "border-success/30 bg-success/10 text-success",
                state === "running" && "border-warning/45 bg-warning/10 font-medium text-warning",
                state === "failed" && "border-destructive/40 bg-destructive/10 text-destructive",
                (!state || state === "pending") &&
                  "border-dashed border-border bg-transparent text-muted-foreground/70",
              )}
            >
              {state === "done" ? (
                <Check className="size-3" aria-hidden />
              ) : state === "running" ? (
                <Loader2 className="size-3 animate-spin" aria-hidden />
              ) : state === "failed" ? (
                <span aria-hidden>!</span>
              ) : (
                <span className="size-1.5 rounded-full bg-current opacity-50" aria-hidden />
              )}
              {CREATOR_STAGE_LABEL[stage]}
              {/* The pill's state is colour + an aria-hidden glyph; say it. */}
              <span className="sr-only">
                {state === "done" ? ", done" : state === "running" ? ", writing" : state === "failed" ? ", failed" : ", queued"}
              </span>
            </li>
          );
        })}
      </ul>

      {caption ? (
        <p className="text-[12px] leading-snug text-muted-foreground">
          {phrase ? (
            <span className="font-medium text-warning">Writing {phrase}…</span>
          ) : (
            "Waiting to start…"
          )}
        </p>
      ) : null}
    </div>
  );
}
