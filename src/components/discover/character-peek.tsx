"use client";

import * as React from "react";
import { characterEditorUrl } from "@/lib/app-urls";
import { COPIED_TO_EDIT_KEY } from "@/lib/copied-to-edit";
import { createPortal } from "react-dom";
import { useIsClient } from "usehooks-ts";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, Check, Info, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { FadeInImage } from "@/components/fade-in-image";
import { TagChip } from "@/components/community/tag-chip";
import { apiSend } from "@/lib/api-client";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { cn } from "@/lib/utils";
import { characterCloneApi } from "@/lib/api-urls";
import { CharacterCloneResponseSchema } from "@/lib/validators";
import { OriginIdeaBlock } from "@/components/creator/origin-idea";
import type { OriginIdea } from "@/lib/characters/creator-store";

// Everything the peek dialog shows, pre-templated on the server. Built by
// buildCharacterPeek (peek-data.ts) and carried on card/hero data so any
// surface that renders a character can offer the full profile.
export interface CharacterPeekData {
  name: string;
  /**
   * The ref that addresses this character on the surface it came from (§10 A2):
   * the catalog PUBLIC id on a Discover card, the private lineage short ref on a
   * saved library card — `Character.id` in both cases. Only the public case ever
   * reaches "make a copy to edit" (the button is hidden when `saved`), which is
   * why handing it straight to `/api/community/characters/[id]/clone` — a route
   * that takes a public id — is correct.
   */
  characterRef: string;
  avatarPath: string;
  /** Summariser-derived personality keywords — plain chips, never links. */
  traits: string[];
  /** Browsable tags (stoplist applied, deduped against traits) — each links to
   *  its `/t/[tag]` page. */
  tags: string[];
  description: string;
  personality: string;
  scenario: string;
  saved: boolean;
  href: string;
  /** The idea this character was built under — OWNED characters only (the
   *  library page sets it; a Discover card never carries another user's
   *  sentence). Absent = not built from an idea. */
  origin?: OriginIdea;
}

interface Props {
  peek: CharacterPeekData;
  /** With a label, renders an outline button (hero); without, a glass ⓘ circle. */
  label?: string;
  className?: string;
}

/**
 * The "who is this?" affordance for character cards. Cards stay one-click
 * doorways into chat, so the full profile lives behind this small trigger
 * instead: a glass info circle on cards (matching the ⋯ menu's look) or a
 * labelled button on the hero. The dialog shows the untrimmed description,
 * personality, and scenario, and carries the same CTA so reading never
 * strands the viewer. Portal/Escape/backdrop behavior mirrors ConfirmDialog.
 */
export function CharacterPeekButton({ peek, label, className }: Props) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [copying, setCopying] = React.useState(false);
  const mounted = useIsClient();

  // "Make a copy to edit": fork the public character into the user's library,
  // then open its (private) edit form. The public original is untouched (§6).
  async function copyToEdit() {
    setCopying(true);
    try {
      // The SHARED clone-response schema (rule 11): this caller's old inline
      // `<{ ref?: string }>` generic was an unvalidated cast that would have
      // silently mis-read the next reshape instead of failing loudly.
      const data = await apiSend(
        "POST",
        characterCloneApi(peek.characterRef),
        undefined,
        CharacterCloneResponseSchema
      );
      const ref = data.ref;
      if (ref) {
        // The "this is your private copy" banner used to ride `?copied=1`. It is
        // an arrival note reachable ONLY by this internal navigation — never
        // bookmarked, never shared — so §11.10 keeps it out of the URL. A
        // one-shot sessionStorage handoff carries it instead; the form clears
        // the key on read, so a later visit to the same editor is clean.
        try {
          sessionStorage.setItem(COPIED_TO_EDIT_KEY, ref);
        } catch {
          // Private windows / blocked site data: the banner is a nicety, the
          // navigation is not. Never let storage failure eat the push.
        }
        router.push(characterEditorUrl(ref));
      }
    } finally {
      setCopying(false);
    }
  }

  const close = React.useCallback(() => setOpen(false), []);
  const cardRef = useDialogChrome<HTMLDivElement>(open, close);

  const show = (e: React.MouseEvent) => {
    // Triggers overlay link-wrapped cards — never let the click fall through
    // and navigate.
    e.preventDefault();
    e.stopPropagation();
    setOpen(true);
  };

  return (
    <>
      {label ? (
        <Button
          type="button"
          variant="outline"
          size="lg"
          onClick={show}
          className={cn("gap-2", className)}
        >
          <Info className="h-4 w-4" />
          {label}
        </Button>
      ) : (
        <IconButton variant="glass" onClick={show} aria-label={`About ${peek.name}`} className={className}>
          <Info className="h-4 w-4" />
        </IconButton>
      )}

      {mounted && open
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`${peek.name} — profile`}
              // stopPropagation: a portal escapes the DOM tree but not the React
              // tree. Cards render this next to a stretched <Link> into chat, so
              // a backdrop click that bubbled would start a chat on dismiss.
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
              }}
              className="fixed inset-0 z-dialog flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs animate-in fade-in duration-150"
            >
              <div
                ref={cardRef}
                tabIndex={-1}
                onClick={(e) => e.stopPropagation()}
                // ph-no-capture: a portal escapes the card's masked block, and
                // this body is the character's prose (18+ replay invariant).
                className="ph-no-capture flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border bg-card shadow-2xl animate-in zoom-in-95 duration-150"
              >
                <header className="flex items-start gap-4 border-b p-5">
                  <span className="relative block h-20 w-16 shrink-0 overflow-hidden rounded-lg ring-1 ring-border">
                    <FadeInImage
                      src={peek.avatarPath}
                      alt={peek.name}
                      className="h-full w-full object-cover object-top"
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-lg font-semibold">{peek.name}</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close"
                    className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </header>

                <div className="flex flex-col gap-4 overflow-y-auto px-5 py-4">
                  {/* Full tag list lives here (scrollable body), not the fixed
                      header — this is the "see everything" view behind the ⓘ, so
                      it shows ALL tags rather than a capped preview. */}
                  {peek.tags.length || peek.traits.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {/* Tags lead and NAVIGATE (slice 6c); traits follow as
                          plain chips — they describe this character and there is
                          no "all the sardonic ones" page to send anyone to. */}
                      {peek.tags.map((t) => (
                        <TagChip key={`tag:${t}`} tag={t} />
                      ))}
                      {peek.traits.map((c) => (
                        <span
                          key={`trait:${c}`}
                          className="rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
                        >
                          {c}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <PeekSection title="Description" body={peek.description} />
                  <PeekSection title="Personality" body={peek.personality} />
                  <PeekSection title="Scenario" body={peek.scenario} />
                  {!peek.description.trim() &&
                  !peek.personality.trim() &&
                  !peek.scenario.trim() ? (
                    <p className="text-sm text-muted-foreground">
                      No description provided.
                    </p>
                  ) : null}
                  {peek.origin ? (
                    <section>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Original idea
                      </h3>
                      <OriginIdeaBlock origin={peek.origin} className="mt-1.5" />
                    </section>
                  ) : null}
                </div>

                <footer className="flex items-center justify-between gap-3 border-t p-4">
                  {peek.saved ? (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                      <Check className="h-3.5 w-3.5 text-primary" />
                      In your library
                    </span>
                  ) : (
                    <span />
                  )}
                  <div className="flex items-center gap-2">
                    {peek.saved ? null : (
                      <Button variant="outline" disabled={copying} onClick={copyToEdit}>
                        {copying ? "Copying…" : "Make a copy to edit"}
                      </Button>
                    )}
                    <Link href={peek.href}>
                      <Button className="gap-1.5">
                        {peek.saved ? "Continue chatting" : "Start chatting"}
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </Link>
                  </div>
                </footer>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

/** Titled block of pre-wrapped prose; renders nothing when the body is empty. */
function PeekSection({ title, body }: { title: string; body: string }) {
  if (!body.trim()) return null;
  return (
    <section>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">{body}</p>
    </section>
  );
}
