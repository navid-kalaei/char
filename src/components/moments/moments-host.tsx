"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { X } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { subscribeModalOpen } from "@/lib/hooks/dialog-stack";
import { assertNever, cn } from "@/lib/utils";
import {
  dismissMoment,
  pauseMoment,
  resumeMoment,
  setInputFocused,
  setModalOpen,
  setPathname,
  useCurrentMoment,
  type Moment,
  type MomentAction,
} from "./moments-store";

/** A control that raises the soft keyboard: a text input, textarea or editable. */
const TEXT_FIELD =
  'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="range"]):not([type="file"]):not([type="color"])';
function isTextField(el: EventTarget | Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || el.matches(TEXT_FIELD);
}

/**
 * THE hook that feeds the store's hold inputs: the pathname, whether a text
 * field has focus, and whether a modal layer is open. Lives in the host, so a
 * caller never reasons about holds.
 */
function useMomentHolds(): void {
  const pathname = usePathname();
  // Returns the unsubscribe (rule 12). A sheet or confirm box over the page
  // shelves the moment; a menu is non-modal and never counts.
  useEffect(() => subscribeModalOpen(setModalOpen), []);
  useEffect(() => {
    setPathname(pathname);
    // A focused field that is REMOVED (leaving a chat room with the composer
    // focused) fires no focusout, so re-read the live focus on every page —
    // AFTER the pathname, so a stale hold never releases onto the page being left.
    setInputFocused(isTextField(document.activeElement));
  }, [pathname]);
  useEffect(() => {
    // focusout fires before the next element takes focus, so read the element
    // GAINING it (relatedTarget) — moving between two fields never shows an ask.
    const sync = (e: FocusEvent) => setInputFocused(isTextField(e.type === "focusout" ? e.relatedTarget : e.target));
    setInputFocused(isTextField(document.activeElement));
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    return () => {
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
    };
  }, []);
}

/**
 * The one host: renders the store's `current` and nothing else. The live region
 * stays mounted so a screen reader announces each moment. ph-no-capture: a
 * moment can carry the user's @handle. Docks above the mobile tab bar via the
 * ONE --tab-bar-clearance (which carries the safe-area inset). z-consent like
 * the confetti paper: at z-dialog any dialog portaled after it hid the message
 * under its backdrop while the paper still painted on top.
 */
export function MomentsHost() {
  useMomentHolds();
  const moment = useCurrentMoment();
  return (
    <div
      role="status"
      aria-live="polite"
      className="ph-no-capture pointer-events-none fixed inset-x-0 bottom-(--tab-bar-clearance) z-consent flex justify-center px-4 pb-3 lg:bottom-0 lg:pb-6"
    >
      {moment ? <MomentCard key={moment.key} moment={moment} /> : null}
    </div>
  );
}

const CARD =
  "pointer-events-auto flex w-full max-w-sm gap-3 rounded-2xl border bg-card px-4 py-3 text-left text-card-foreground shadow-2xl duration-300 animate-in fade-in slide-in-from-bottom-4 motion-reduce:animate-none";

function MomentCard({ moment }: { moment: Moment }) {
  switch (moment.kind) {
    case "ask":
      // A card, not a dialog: no backdrop, no focus trap, no Escape, no ✕ — the
      // secondary action is the answer. A tap on the card itself puts it away
      // unanswered (like walking away, or its `ms` running out: it may return
      // after ASK_RESHOW_DAYS). Its timer pauses like the linked toast's below:
      // a button that vanishes mid-reach is no button.
      return (
        <div
          onClick={() => dismissMoment("tap")}
          onMouseMove={(e) => {
            if (e.movementX || e.movementY) pauseMoment();
          }}
          onMouseLeave={resumeMoment}
          onFocus={pauseMoment}
          onBlur={resumeMoment}
          className={cn(CARD, "items-start")}
        >
          <MomentText moment={moment} />
        </div>
      );
    case "toast":
      // A toast with links is a card: a ✕ for the keyboard, and a tap anywhere
      // on it dismisses (a link or the ✕ dismisses on its own first; the bubble
      // is a no-op). Its timer pauses while focused or while the pointer MOVES
      // over it (a link that vanishes mid-reach is no link). Not on mouseenter:
      // the card appears under the pointer parked where "Confirm handle" was,
      // and a tap on a phone fires a compat mouseenter with no mouseleave —
      // both froze the welcome for good (Session 5).
      return moment.links ? (
        <div
          onClick={() => dismissMoment("tap")}
          onMouseMove={(e) => {
            if (e.movementX || e.movementY) pauseMoment();
          }}
          onMouseLeave={resumeMoment}
          onFocus={pauseMoment}
          onBlur={resumeMoment}
          className={cn(CARD, "relative items-start pr-10")}
        >
          <MomentText moment={moment} />
          <button
            type="button"
            onClick={() => dismissMoment("close")}
            aria-label="Dismiss"
            // Already absolute, so the 44px touch zone is spelled here, not `touch-zone`.
            className="absolute top-2 right-2 grid size-8 place-items-center rounded-full text-muted-foreground hover:text-foreground pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']"
          >
            <X className="size-4" />
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => dismissMoment("tap")} className={cn(CARD, "items-center")}>
          <MomentText moment={moment} />
          <span className="sr-only">Dismiss</span>
        </button>
      );
    default:
      return assertNever(moment.kind);
  }
}

function MomentText({ moment }: { moment: Moment }) {
  return (
    <>
      {moment.icon ? (
        <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/15 text-2xl">
          {moment.icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{moment.title}</span>
        {moment.body ? <span className="block text-sm text-muted-foreground">{moment.body}</span> : null}
        {/* Muted, not primary: blue on the welcome card means "tap me", and the note read as a second link (Session 8). */}
        {moment.note ? <span className="mt-1.5 block text-xs font-medium text-muted-foreground">{moment.note}</span> : null}
        {moment.links ? (
          <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            {moment.links.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                onClick={() => dismissMoment("tap")}
                // leading-6 makes the link 24px, so the touch-zone halo is 44px; gap-x-4 keeps two halos apart.
                className="touch-zone text-sm leading-6 font-medium text-primary underline-offset-4 hover:underline"
              >
                {link.label}
              </Link>
            ))}
          </span>
        ) : null}
        {moment.actions ? (
          // One row when both fit, wrapped otherwise — never clipped. Each control
          // is 44px tall (the touch target) outright; no touch-zone halo, which
          // would overlap its neighbour's.
          <span className="mt-3 flex flex-wrap gap-2">
            <ActionControl action={moment.actions.primary} variant="default" />
            <ActionControl action={moment.actions.secondary} variant="ghost" />
          </span>
        ) : null}
      </span>
    </>
  );
}

function ActionControl({ action, variant }: { action: MomentAction; variant: "default" | "ghost" }) {
  const className = cn(buttonVariants({ variant, size: "lg" }), "px-4", action.className);
  const onClick = () => {
    action.onSelect?.();
    dismissMoment("action");
  };
  return action.href ? (
    <a href={action.href} target="_blank" rel="noopener noreferrer" onClick={onClick} className={className}>
      {action.label}
    </a>
  ) : (
    <button type="button" onClick={onClick} className={className}>
      {action.label}
    </button>
  );
}
