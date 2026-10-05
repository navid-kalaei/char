"use client";

// The Ready card's TEXT: who this is (name · age/pronouns · tags), ONE
// description paragraph, then the opening line — clamped, with a disclosure.
// "read more" opens the REST OF THE SHEET in place (the full description, the
// personality, the story) — the cast page is where you meet the cast, so the
// character is readable here without the editor (audit §3.1 follow-up,
// 2026-09-21: the kinks the builder writes live in the PERSONALITY paragraph,
// which no card surfaced). Audit §3.1/§3.2/B8: everything shown is templated
// exactly as the chat room does it ({{user}} → the resolved persona name, never
// a literal "User"); the STORED text is never rewritten.

import { useId, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { MessageContent } from "@/components/message-content";
import { DesireChips } from "@/components/characters/desire-chips";
import { applyTemplating } from "@/lib/prompts/templating";
import { cn } from "@/lib/utils";
import type { CreatorBuildDetailWire } from "@/lib/characters/creator-schema";
import { possessive } from "./build-portrait-rail";
import { CAST_NAME } from "./portrait-painting";

type ReadyCharacter = CreatorBuildDetailWire["character"];

export function BuildReadyHeader({
  character: c,
  sheetHref,
  className,
  actions,
}: {
  character: ReadyCharacter;
  /** The member's own page (the sheet) — the NAME is its door. A reader's door,
   *  not the editor's: Edit stays the one edit door. */
  sheetHref: string;
  className?: string;
  /** The card's lifecycle doors (edit · publish). From `sm` they ride the NAME's
   *  line. On a phone the header dissolves (`contents`) so its three parts take
   *  their own seats in the card's column: who · tags · [Start chat] · doors. */
  actions?: React.ReactNode;
}) {
  const facts = [c.age.trim(), c.pronouns.trim()].filter(Boolean).join(" · ");
  return (
    <div className={cn("flex min-w-0 flex-col gap-2 max-sm:contents", className)}>
      {/* h2: the page's h1 is "Your cast"; each card is a section of it. */}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1 max-sm:contents">
        {/* Identity is ONE left cluster: the facts are an annotation ON the
            name, so they ride its BASELINE (centring 12.5px text against a
            25px heading is what makes a subtitle read as a second title). */}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-0.5 max-sm:order-2">
          <h2 className={CAST_NAME}>
            {/* No aria-label: the heading's name must stay the character's
                name (three surfaces query it), and a link named by its text
                needs none. */}
            <Link
              href={sheetHref}
              className="rounded-sm underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              {c.name}
            </Link>
          </h2>
          {facts ? <p className="text-[12.5px] text-muted-foreground">{facts}</p> : null}
        </div>
        {actions}
      </div>
      {c.tags.length > 0 ? (
        <ul aria-label="Tags" className="flex flex-wrap gap-1.5 max-sm:order-3 max-sm:-mt-2">
          {c.tags.map((tag) => (
            <li
              key={tag}
              className="rounded-full border bg-background/40 px-2.5 py-0.5 text-[11px] text-muted-foreground"
            >
              {tag}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// ponytail: length thresholds, not measured overflow — a ResizeObserver per
// card to decide whether one button shows isn't worth it. ~5 lines at the
// card's measure; text just under it simply renders whole.
const OPENING_CLAMP_CHARS = 280;
// The builder writes the description as ONE long paragraph, so "first
// paragraph" alone is still a wall — it gets the same disclosure.
const ABOUT_CLAMP_CHARS = 420;

const PROSE = "whitespace-pre-wrap text-[13.5px] leading-[1.65] text-foreground/90";
const SHEET_LABEL = "font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground";

/** One labelled block of the in-place sheet — the workbench's section names
 *  ("Personality", "Story & scenario"), so the card and the sheet page agree. */
function SheetText({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className={SHEET_LABEL}>{label}</span>
      <p className={PROSE}>{text}</p>
    </div>
  );
}

function ClampToggle({
  expanded,
  controls,
  more,
  onToggle,
}: {
  expanded: boolean;
  controls: string;
  more: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
      // Phone: a full-width row with a chevron — the whole width is the tap
      // target. It was a ~95px underlined phrase at the left edge, the hardest
      // thing on the card to hit (M-14 follow-up). From `sm`: the quiet link.
      className="-my-1 flex items-center gap-1 self-start py-1.5 text-[11.5px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground pointer-coarse:min-h-11 max-sm:my-0 max-sm:min-h-11 max-sm:self-stretch max-sm:justify-center max-sm:rounded-lg max-sm:bg-muted/40 max-sm:text-[12.5px] max-sm:font-medium max-sm:no-underline max-sm:active:bg-muted"
    >
      {expanded ? "collapse" : more}
      <ChevronDown aria-hidden className={cn("size-3.5 sm:hidden", expanded && "rotate-180")} />
    </button>
  );
}

export function BuildReadyBody({
  character: c,
  userName,
  className,
}: {
  character: ReadyCharacter;
  /** The resolved {{user}} (`resolveUserName`, server-side) — REQUIRED so no
   *  call site can default one (hygiene rule 3). */
  userName: string;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const openingId = useId();
  const sheetId = useId();
  const templated = (text: string) => applyTemplating(text.trim(), c.name, userName);
  const description = templated(c.description);
  const [about = ""] = description.split(/\n\s*\n/);
  const personality = templated(c.personality);
  const story = templated(c.scenario);
  // Is there a sheet behind the paragraph? A description past its clamp or
  // its first paragraph, a personality, a story — any one earns the door.
  const hasSheet =
    description.length > ABOUT_CLAMP_CHARS ||
    description.length > about.length ||
    personality.length > 0 ||
    story.length > 0;
  const opening = c.firstMessage ? applyTemplating(c.firstMessage, c.name, userName) : "";
  const clampable = opening.length > OPENING_CLAMP_CHARS;
  const clamped = clampable && !expanded;

  return (
    // Character prose + the viewer's persona name: never captured (18+ masking).
    <div className={cn("ph-no-capture flex min-w-0 flex-col gap-4", className)}>
      {about || hasSheet ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          {/* Collapsed: the first paragraph, clamped. Expanded: the SAME
              paragraph grows into the full description, then the personality
              and the story under the sheet page's own section names. */}
          <div id={sheetId} className="flex min-w-0 flex-col gap-3">
            {sheetExpanded ? (
              <>
                {description ? <p className={PROSE}>{description}</p> : null}
                {personality ? <SheetText label="Personality" text={personality} /> : null}
                {story ? <SheetText label="Story & scenario" text={story} /> : null}
              </>
            ) : (
              // Tapping the clamped text opens it too — what a thumb tries first.
              // The button below stays the control assistive tech uses.
              <p
                onClick={hasSheet ? () => setSheetExpanded(true) : undefined}
                className={cn(PROSE, about.length > ABOUT_CLAMP_CHARS && "line-clamp-5", hasSheet && "cursor-pointer")}
              >
                {about}
              </p>
            )}
          </div>
          {hasSheet ? (
            <ClampToggle
              expanded={sheetExpanded}
              controls={sheetId}
              more="read more"
              onToggle={() => setSheetExpanded((v) => !v)}
            />
          ) : null}
        </div>
      ) : null}
      {/* Into / Not into sit OUTSIDE the disclosure — always visible. On an
          adult platform they are the first thing a reader wants, and chips are
          short; burying them behind "read more" is the original bug again. */}
      <DesireChips desire={c.desire} />
      <div className="flex flex-col gap-1.5">
        <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">
          {possessive(c.pronouns)} opening line
        </span>
        {opening ? (
          <>
            <div
              id={openingId}
              onClick={clamped ? () => setExpanded(true) : undefined}
              className={cn(
                "border-l-2 border-border pl-3",
                clamped && "cursor-pointer",
                // max-h + fade, not line-clamp: MessageContent renders several
                // block children, which -webkit-line-clamp handles unevenly.
                clamped &&
                  "max-h-[7.75em] overflow-hidden text-[13px] [mask-image:linear-gradient(to_bottom,black_55%,transparent)]",
              )}
            >
              <MessageContent text={opening} className="text-[13px]" />
            </div>
            {clampable ? (
              <ClampToggle
                expanded={expanded}
                controls={openingId}
                more="read the opening"
                onToggle={() => setExpanded((v) => !v)}
              />
            ) : null}
          </>
        ) : (
          <span className="text-[12.5px] text-muted-foreground">
            No opening line — add one in the editor.
          </span>
        )}
      </div>
    </div>
  );
}
