"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "usehooks-ts";
import Link from "next/link";
import { Maximize2, X } from "lucide-react";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { IconButton } from "@/components/ui/icon-button";
import { FadeInImage } from "@/components/fade-in-image";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { cn } from "@/lib/utils";

/** The curated character sheet payload — deliberately a WHITELIST. Prompt-side
 * fields (first message, greetings, example dialogs, system prompt, post-history
 * instructions, notes) must never cross into this shape; the full view lives in
 * the character editor. */
export interface CharacterSheetData {
  name: string;
  avatarPath: string;
  tags: string[];
  /** Description, templated for display ("" hides the section). */
  description: string;
  /** Personality, templated for display ("" hides it). */
  personality: string;
  scenario: string;
  /** Lorebooks actually active for this chat's character. */
  lorebooks: { id: string; name: string; enabledEntryCount: number }[];
  editHref: string;
}

/**
 * The curated character sheet: a right-side drawer on desktop, a bottom sheet
 * on mobile. Opened from the portrait panel (desktop) or the art header
 * (mobile). Tapping the header image opens the full art in a lightbox.
 */
export function CharacterSheet({
  data,
  open,
  onClose,
}: {
  data: CharacterSheetData;
  open: boolean;
  onClose: () => void;
}) {
  const mounted = useIsClient();
  const [lightbox, setLightbox] = React.useState(false);

  // The drawer stays MOUNTED when closed (that's what makes it slide), so the
  // hook is what scopes Escape/scroll-lock/focus to the open state.
  const panelRef = useDialogChrome<HTMLElement>(open, onClose);

  if (!mounted) return null;

  return createPortal(
    <>
      {open ? (
        <div
          className="fixed inset-0 z-40 bg-black/70 backdrop-blur-xs"
          onClick={onClose}
          aria-hidden
        />
      ) : null}
      <aside
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`${data.name} — character sheet`}
        aria-hidden={!open}
        className={cn(
          // ph-no-capture: this PORTALS to <body>, escaping the chat room's
          // replay block — and its aria-labels carry the character's name.
          "ph-no-capture",
          // Mobile: bottom sheet. Desktop (lg+): right-side drawer.
          "fixed z-50 flex flex-col overflow-hidden bg-card shadow-xl transition-transform duration-200",
          "max-lg:inset-x-0 max-lg:bottom-0 max-lg:max-h-[85dvh] max-lg:rounded-t-2xl max-lg:border-t",
          "lg:inset-y-0 lg:right-0 lg:w-full lg:max-w-sm lg:border-l",
          open
            ? "translate-x-0 translate-y-0"
            : "max-lg:translate-y-full lg:translate-x-full lg:translate-y-0"
        )}
      >
        {/* Art header with the name overlaid. Tapping the image opens the full,
            uncropped art in the lightbox — display-only, no upload/replace UI.
            No crop heuristic here: the art shows WHOLE (object-contain) over a
            blurred cover copy of itself, so the face is always in frame no
            matter the art's aspect ratio or the sheet's width (the same
            blur-fill pattern as the Discover hero). */}
        <div className="relative h-44 shrink-0 overflow-hidden lg:h-52">
          <button
            type="button"
            onClick={() => setLightbox(true)}
            aria-label={`View ${data.name}'s full image`}
            className="absolute inset-0 h-full w-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={data.avatarPath}
              alt=""
              aria-hidden
              className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-lg"
            />
            <FadeInImage
              src={data.avatarPath}
              alt={data.name}
              className="relative h-full w-full object-contain"
            />
          </button>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-card to-transparent px-4 pb-2 pt-10">
            <span className="text-lg font-semibold">{data.name}</span>
            {/* Affordance only — the whole header is the button. */}
            <Maximize2 className="mb-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </div>
          <IconButton
            aria-label="Close"
            onClick={onClose}
            className="absolute right-2 top-2 bg-black/40 text-white hover:bg-black/60 hover:text-white"
          >
            <X className="h-4 w-4" />
          </IconButton>
        </div>

        <div className="flex flex-col gap-4 overflow-y-auto px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {data.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {data.tags.map((t) => (
                <span
                  key={t}
                  className="rounded-full border bg-accent/40 px-2.5 py-0.5 text-[11px] text-muted-foreground"
                >
                  {t}
                </span>
              ))}
            </div>
          ) : null}

          {data.description.trim() || data.personality.trim() ? (
            <SheetSection title="Who they are">
              {data.description.trim() ? (
                <p className="whitespace-pre-wrap">{data.description}</p>
              ) : null}
              {data.personality.trim() ? (
                <p className="whitespace-pre-wrap">{data.personality}</p>
              ) : null}
            </SheetSection>
          ) : null}

          {data.scenario.trim() ? (
            <SheetSection title="Scenario">
              <p className="whitespace-pre-wrap">{data.scenario}</p>
            </SheetSection>
          ) : null}

          <SheetSection title="World">
            {data.lorebooks.length === 0 ? (
              <p className="text-muted-foreground">No lorebooks active.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {data.lorebooks.map((b) => (
                  <li key={b.id} className="text-muted-foreground">
                    <span className="text-foreground">{b.name}</span> ·{" "}
                    {b.enabledEntryCount}{" "}
                    {b.enabledEntryCount === 1 ? "entry" : "entries"} active
                  </li>
                ))}
              </ul>
            )}
          </SheetSection>
        </div>

        <footer className="mt-auto flex items-center gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-xs text-muted-foreground">
          Full details & prompt fields
          <Link
            href={data.editHref}
            className="ml-auto font-medium text-primary hover:underline"
          >
            Open in editor →
          </Link>
        </footer>
      </aside>

      <ImageLightbox
        src={data.avatarPath}
        alt={data.name}
        caption={data.name}
        open={lightbox}
        onClose={() => setLightbox(false)}
      />
    </>,
    document.body
  );
}

function SheetSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5 text-sm leading-relaxed">
      <h3 className="text-[10px] font-semibold uppercase tracking-[0.09em] text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}
