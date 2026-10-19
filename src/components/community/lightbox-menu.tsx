"use client";

// The lightbox's ⋯ — the ONE place image management lives (lightbox hi-fi 1b):
// Download for everyone, Report for everyone but the publisher, Hide for the
// character creator, Delete for the publisher. "Red only on the confirm step":
// the Delete row is neutral; the destructive treatment lives in the confirm
// modal it opens. The ReportMenu that used to sit on the art and the rail's
// inline manage row both collapsed into this menu.
//
// The Report and Delete modals are mounted OUTSIDE the popover conditional on
// purpose: Modal portals to <body>, so a click inside it reads as an outside
// click to usePopoverDismiss — if the modal lived inside `{open ? … : null}`
// the menu closing would unmount the modal mid-interaction.

import * as React from "react";
import { Download, Flag, MoreHorizontal, Trash2 } from "lucide-react";
import { ReportModal } from "@/components/community/report-modal";
import { DeleteImageConfirm, ImageHideToggle } from "@/components/community/image-controls";
import { usePopoverDismiss } from "@/lib/hooks/use-popover-dismiss";
import { cn, TOUCH_ICON } from "@/lib/utils";

/** One row shape for every item in the ⋯ menu — shared with the menu-variant
 *  mounts of the image controls so the rows can't drift. */
export const LIGHTBOX_MENU_ITEM =
  "flex min-h-11 w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-2 text-left text-[13px] text-foreground/90 transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:bg-secondary";

export function LightboxMenu({
  /** The PNG master (`image.url`) — the Download target, never a derivative
   *  (requirement §3.4: a re-upload keeps provenance only on master bytes). */
  imageUrl,
  /** `imageDownloadName(subject, hash)` — without it the browser saves the
   *  bare 64-char hash. */
  downloadName,
  publicId,
  hidden,
  isPublisher,
  isCharacterCreator,
  signedIn,
  returnTo,
  placement = "up",
  className,
}: {
  imageUrl: string;
  downloadName: string;
  publicId: string;
  hidden: boolean;
  isPublisher: boolean;
  isCharacterCreator: boolean;
  signedIn: boolean;
  returnTo: string;
  /** `up` for the desktop stage footer (viewport bottom edge), `down` for the
   *  mobile top scrim (2a). */
  placement?: "up" | "down";
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [reporting, setReporting] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const close = React.useCallback(() => setOpen(false), []);
  const menuRef = usePopoverDismiss<HTMLDivElement>(open, close);

  /** Same focus-parking dance as ReportMenu: the dialog restores focus to
   *  whatever was focused when it opened, and the menu row is about to unmount
   *  with the menu. */
  function openDialog(set: (open: boolean) => void) {
    setOpen(false);
    triggerRef.current?.focus();
    set(true);
  }

  return (
    <div ref={menuRef} className={cn("relative", className)}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="More options for this image"
        className={`flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-secondary/40 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11 ${TOUCH_ICON}`}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </button>

      {open ? (
        <div
          role="menu"
          className={cn(
            "absolute right-0 z-30 w-max min-w-44 rounded-xl border border-accent bg-card p-1.5 text-card-foreground shadow-lg",
            placement === "up" ? "bottom-full mb-1.5" : "mt-1.5",
          )}
        >
          <a href={imageUrl} download={downloadName} role="menuitem" onClick={close} className={LIGHTBOX_MENU_ITEM}>
            <Download className="h-3.5 w-3.5" aria-hidden />
            Download
          </a>
          {!isPublisher ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => openDialog(setReporting)}
              className={cn(
                LIGHTBOX_MENU_ITEM,
                "text-destructive/90 hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10",
              )}
            >
              <Flag className="h-3.5 w-3.5" aria-hidden />
              Report image
            </button>
          ) : null}
          {isCharacterCreator ? (
            <ImageHideToggle publicId={publicId} hidden={hidden} variant="menu" />
          ) : null}
          {isPublisher ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => openDialog(setDeleting)}
              className={LIGHTBOX_MENU_ITEM}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              Delete this image…
            </button>
          ) : null}
          {hidden && (isPublisher || isCharacterCreator) ? (
            <p className="max-w-56 whitespace-normal px-2.5 pb-1.5 pt-1 text-[11px] leading-relaxed text-muted-foreground/70">
              Hidden from this character’s page — still on the publisher’s profile.
            </p>
          ) : null}
        </div>
      ) : null}

      <ReportModal
        open={reporting}
        onClose={() => setReporting(false)}
        targetKind="image"
        targetId={publicId}
        targetLabel="image"
        signedIn={signedIn}
        returnTo={returnTo}
      />
      <DeleteImageConfirm publicId={publicId} open={deleting} onClose={() => setDeleting(false)} />
    </div>
  );
}
