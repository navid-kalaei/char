// The in-flight build's two tiny progress costumes (design §05b): the stage
// WORD that fills a dashed portrait slot ("⏳ story…") and the ✓✓⏳·· strip
// under the name. Both are pure renders of `creator_build.sections`.
//
// Deliberately NOT a client module: the cast grid renders these in the browser
// while /library renders the very same cells on the server, and the design's
// hard rule is that a pending card looks identical in both places. One file, no
// "use client", so either side can import it.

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

/**
 * `✓✓⏳·· writing their story` — green for what landed, amber for what is being
 * written, muted dots for what is still to come.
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
  /** Drop the trailing sentence where the cell is too narrow for it. */
  caption?: boolean;
  className?: string;
}) {
  const done = TEXT_STAGES.filter((k) => sections[k]?.state === "done").length;
  const failed = TEXT_STAGES.filter((k) => sections[k]?.state === "failed").length;
  const running = TEXT_STAGES.some((k) => sections[k]?.state === "running");
  const rest = TEXT_STAGES.length - done - failed - (running ? 1 : 0);
  const word = buildStageWord(sections);
  return (
    <span
      className={cn("font-mono text-[9px] tracking-[0.04em] text-muted-foreground", className)}
    >
      {done > 0 ? <span className="text-success">{"✓".repeat(done)}</span> : null}
      {failed > 0 ? <span className="text-destructive">{"!".repeat(failed)}</span> : null}
      {running ? <span className="text-warning">⏳</span> : null}
      {rest > 0 ? "·".repeat(rest) : null}
      {caption ? <> {running && word ? `writing their ${word}` : "waiting to start"}</> : null}
    </span>
  );
}
