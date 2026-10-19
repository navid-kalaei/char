"use client";

import * as React from "react";
import { useMediaQuery } from "usehooks-ts";
import Link from "next/link";
import { Maximize2, X } from "lucide-react";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { IconButton } from "@/components/ui/icon-button";
import { BottomSheet, DrawerHandle } from "@/components/ui/drawer";
import { FadeInImage, InitialsArt } from "@/components/fade-in-image";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { cn } from "@/lib/utils";
import { DesireChips } from "@/components/characters/desire-chips";
import type { CharacterDesire } from "@/lib/characters/character-card";
import type { OriginIdea } from "@/lib/characters/creator-store";
import { OriginIdeaBlock } from "@/components/creator/origin-idea";
import { avatarSized } from "@/lib/api-urls";
import { AVATAR_TILE_WIDTH } from "@/lib/images/avatar-sizes";

/** The curated character sheet payload — deliberately a WHITELIST. Prompt-side
 * fields (first message, greetings, example dialogs, system prompt, post-history
 * instructions, notes) must never cross into this shape; the full view lives in
 * the character editor. */
export interface CharacterSheetData {
  name: string;
  /** Null = no avatar: the header shows the initials placeholder, no lightbox. */
  avatarPath: string | null;
  tags: string[];
  /** Description, templated for display ("" hides the section). */
  description: string;
  /** Personality, templated for display ("" hides it). */
  personality: string;
  scenario: string;
  /** Kinks / turn-ons / turn-offs (`data.extensions.desire`); undefined when
   *  the card has none. Whitelisted on purpose: on an adult platform "what
   *  are they into, what won't they do" is sheet content, not prompt-side. */
  desire: CharacterDesire | undefined;
  /** Lorebooks actually active for this chat's character. */
  lorebooks: { id: string; name: string; enabledEntryCount: number }[];
  editHref: string;
  /** The idea this character was built under (the viewer's own — the room is
   *  owner-only); undefined for a blank, imported or cloned character. A
   *  required key, like `desire`, so the whitelist stays explicit. */
  origin: OriginIdea | undefined;
}

/** Tailwind's `lg` — where the sheet stops being a modal and joins the slot. */
const DESKTOP_QUERY = "(min-width: 1024px)";

/**
 * The curated character sheet (audit S2). Desktop (lg+): a panel in the room's
 * right-hand slot beside memory and gallery — below the header, no scrim, not
 * modal, so the conversation stays readable and usable beside it. Mobile: a
 * bottom sheet over a scrim, modal. Rendered inline (not portalled) inside the
 * slot wrapper, which is what positions the desktop box; like its siblings it
 * mounts only while open. Tapping the header image opens the full art.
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
  const [lightbox, setLightbox] = React.useState(false);
  const desktop = useMediaQuery(DESKTOP_QUERY);

  // Mobile is a real modal (trap, scroll lock, focus restore) in the app's
  // swipe-to-dismiss bottom sheet (`ui/drawer`, M-22 — it used to be a
  // hand-rolled fixed div with no grab bar); the desktop slot panel is not —
  // trapping focus there would lock the composer beside it — so it only takes
  // Escape, the same way the memory and gallery panels do. The lightbox owns
  // Escape while it is up.
  const panelRef = useDialogChrome<HTMLDivElement>(open && !desktop, onClose);
  useEscapeToClose(open && desktop && !lightbox, onClose);

  if (!open) return null;

  const label = `${data.name} — character sheet`;
  const body = (
    <>
        {/* Art header with the name overlaid. Tapping the image opens the full,
            uncropped art in the lightbox — display-only, no upload/replace UI.
            No crop heuristic here: the art shows WHOLE (object-contain) over a
            blurred cover copy of itself, so the face is always in frame no
            matter the art's aspect ratio or the sheet's width (the same
            blur-fill pattern as the Discover hero). */}
        <div className="relative h-44 shrink-0 overflow-hidden">
          {data.avatarPath ? (
            <button
              type="button"
              onClick={() => setLightbox(true)}
              aria-label={`View ${data.name}'s full image`}
              className="absolute inset-0 h-full w-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {/* The blur-fill is a smear of the SAME object the contained art
                  below shows — one URL, one request, one cache entry. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={avatarSized(data.avatarPath, AVATAR_TILE_WIDTH)}
                alt=""
                aria-hidden
                className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-lg"
              />
              {/* 176 px tall, contained: a tile box, not a peek (the lightbox
                  below opens the master). */}
              <FadeInImage
                src={avatarSized(data.avatarPath, AVATAR_TILE_WIDTH)}
                alt={data.name}
                fallback={<InitialsArt name={data.name} className="text-5xl" />}
                className="relative h-full w-full object-contain"
              />
            </button>
          ) : (
            <InitialsArt name={data.name} className="text-5xl" />
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-card to-transparent px-4 pb-2 pt-10">
            <span className="text-lg font-semibold">{data.name}</span>
            {/* Affordance only — the whole header is the button. */}
            {data.avatarPath ? (
              <Maximize2 className="mb-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            ) : null}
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

          {/* Into / Not into — the component owns its two labels, so it is not
              wrapped in a SheetSection (a third "Desire" heading over "Into"
              would read as two titles for one block). */}
          <DesireChips desire={data.desire} />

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

          {data.origin ? (
            <SheetSection title="Original idea">
              <OriginIdeaBlock origin={data.origin} />
            </SheetSection>
          ) : null}
        </div>

        {/* S3: the sheet is the curated view; the editor is the full page. */}
        <footer className="mt-auto flex items-center gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-xs text-muted-foreground">
          Full details & prompt fields
          <Link
            href={data.editHref}
            className="ml-auto font-medium text-primary hover:underline pointer-coarse:py-1"
          >
            Open in editor →
          </Link>
        </footer>
    </>
  );

  return (
    <>
      {desktop ? (
        <aside
          role="dialog"
          aria-label={label}
          // ph-no-capture: the room's own block already covers this inline
          // panel, but the aria-labels carry the character's name — keep it
          // blocked even if the panel is ever portalled again.
          // The memory/gallery slot — below the header, no scrim.
          className="ph-no-capture absolute inset-y-0 right-0 z-30 flex w-[340px] flex-col overflow-hidden border-l bg-card shadow-2xl duration-200 animate-in fade-in slide-in-from-right-8"
        >
          {body}
        </aside>
      ) : (
        <BottomSheet
          open
          onClose={onClose}
          ref={panelRef}
          tabIndex={-1}
          aria-label={label}
          // Focus in/out is useDialogChrome's.
          initialFocus={false}
          finalFocus={false}
          backdropClassName="bg-black/70 backdrop-blur-xs"
          className="ph-no-capture relative flex max-h-[85dvh] flex-col overflow-hidden rounded-t-2xl border-t bg-card shadow-xl"
        >
          {/* Over the art, since the art is the sheet's top edge. */}
          <DrawerHandle className="absolute left-1/2 top-2 z-10 -translate-x-1/2 bg-white/70" />
          {body}
        </BottomSheet>
      )}

      {data.avatarPath ? (
        <ImageLightbox
          src={data.avatarPath}
          alt={data.name}
          caption={data.name}
          open={lightbox}
          onClose={() => setLightbox(false)}
        />
      ) : null}
    </>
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
