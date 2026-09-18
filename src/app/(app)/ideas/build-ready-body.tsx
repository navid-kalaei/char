"use client";

// The Ready card's TEXT: who this is (name · age/pronouns · tags), ONE
// description paragraph, then the opening line — clamped, with a disclosure.
// Audit §3.1/§3.2/B8: everything shown is templated exactly as the chat room
// does it ({{user}} → the resolved persona name, never a literal "User"); the
// STORED text is never rewritten.

import { useId, useState } from "react";
import { MessageContent } from "@/components/message-content";
import { applyTemplating } from "@/lib/prompts/templating";
import { cn } from "@/lib/utils";
import type { CreatorBuildDetailWire } from "@/lib/characters/creator-schema";
import { possessive } from "./build-portrait-rail";

type ReadyCharacter = CreatorBuildDetailWire["character"];

export function BuildReadyHeader({
  character: c,
  className,
  actions,
}: {
  character: ReadyCharacter;
  className?: string;
  /** The card's lifecycle doors (edit · publish), on the NAME's line — the tags
   *  and the prose below keep the column's full width. On a phone this column
   *  is narrow (the portrait has the other half), so they wrap under the name. */
  actions?: React.ReactNode;
}) {
  const facts = [c.age.trim(), c.pronouns.trim()].filter(Boolean).join(" · ");
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {/* h2: the page's h1 is "Your cast"; each card is a section of it. */}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
        {/* Identity is ONE left cluster: the facts are an annotation ON the
            name, so they ride its BASELINE (centring 12.5px text against a
            25px heading is what makes a subtitle read as a second title). */}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-0.5">
          <h2 className="text-balance text-[22px] font-bold leading-tight tracking-[-0.01em] sm:text-[25px]">
            {c.name}
          </h2>
          {facts ? <p className="text-[12.5px] text-muted-foreground">{facts}</p> : null}
        </div>
        {actions}
      </div>
      {c.tags.length > 0 ? (
        <ul aria-label="Tags" className="flex flex-wrap gap-1.5">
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
      className="-my-1 self-start py-1.5 text-[11.5px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground pointer-coarse:min-h-11"
    >
      {expanded ? "collapse" : more}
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
  const [aboutExpanded, setAboutExpanded] = useState(false);
  const openingId = useId();
  const aboutId = useId();
  const about = applyTemplating(c.description.trim().split(/\n\s*\n/)[0] ?? "", c.name, userName);
  const opening = c.firstMessage ? applyTemplating(c.firstMessage, c.name, userName) : "";
  const clampable = opening.length > OPENING_CLAMP_CHARS;
  const clamped = clampable && !expanded;

  return (
    // Character prose + the viewer's persona name: never captured (18+ masking).
    <div className={cn("ph-no-capture flex min-w-0 flex-col gap-4", className)}>
      {about ? (
        <div className="flex flex-col gap-1.5">
          <p
            id={aboutId}
            className={cn(
              "whitespace-pre-wrap text-[13.5px] leading-[1.65] text-foreground/90",
              about.length > ABOUT_CLAMP_CHARS && !aboutExpanded && "line-clamp-5",
            )}
          >
            {about}
          </p>
          {about.length > ABOUT_CLAMP_CHARS ? (
            <ClampToggle
              expanded={aboutExpanded}
              controls={aboutId}
              more="read more"
              onToggle={() => setAboutExpanded((v) => !v)}
            />
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">
          {possessive(c.pronouns)} opening line
        </span>
        {opening ? (
          <>
            <div
              id={openingId}
              className={cn(
                "border-l-2 border-border pl-3",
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
