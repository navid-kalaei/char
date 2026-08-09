"use client";

// The two management affordances on a published image (character wireframe §04):
// the CHARACTER creator's quiet hide toggle, and the PUBLISHER's delete.
//
// They live in one file because they are the same shape — a small button on a
// gallery tile that calls one route and refreshes the server-rendered page — and
// because keeping them together makes the asymmetry impossible to miss:
//
//   • Hide is the character creator's page curation (decision 19). Reversible,
//     page-only, no ritual. The image survives in the gallery and on the
//     publisher's profile. "Genuine violations go through Report → moderation,
//     not hide" — which is why there is no reason field here.
//   • Delete is the publisher's, and it is a TOMBSTONE: the record stays, the
//     bytes go. That one gets a confirm.

import * as React from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { LIGHTBOX_MENU_ITEM } from "@/components/community/lightbox-menu";
import { apiSend } from "@/lib/api-client";

/** The creator's ◌/● toggle. `hidden` is the CURRENT state; the request sends
 *  the desired end state, so two tabs converge instead of ping-ponging.
 *  `variant="menu"` is the lightbox ⋯ mount — same toggle, menu-row clothes. */
export function ImageHideToggle({
  publicId,
  hidden,
  variant = "pill",
  className,
}: {
  publicId: string;
  hidden: boolean;
  variant?: "pill" | "menu";
  className?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  async function toggle() {
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      await apiSend(
        "PATCH",
        `/api/community/images/${encodeURIComponent(publicId)}`,
        { hidden: !hidden },
        undefined,
        { signal: ctrl.signal },
      );
      router.refresh();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Couldn't update the image.");
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  const menu = variant === "menu";
  return (
    <span className={className}>
      <button
        type="button"
        role={menu ? "menuitem" : undefined}
        onClick={() => void toggle()}
        disabled={busy}
        aria-label={hidden ? "Show this image on the page" : "Hide this image from the page"}
        title={hidden ? "Show on this page" : "Hide from this page"}
        className={
          menu
            ? `${LIGHTBOX_MENU_ITEM} disabled:opacity-60`
            : "flex items-center gap-1 rounded-full border border-border bg-background/90 px-2 py-1 text-[11px] font-medium text-muted-foreground backdrop-blur transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        }
      >
        {hidden ? (
          <>
            <Eye className={menu ? "h-3.5 w-3.5" : "h-3 w-3"} aria-hidden />{" "}
            {menu ? "Show on this page" : "Show"}
          </>
        ) : (
          <>
            <EyeOff className={menu ? "h-3.5 w-3.5" : "h-3 w-3"} aria-hidden />{" "}
            {menu ? "Hide from this page" : "Hide"}
          </>
        )}
      </button>
      {error ? (
        <span
          role="alert"
          className={
            menu ? "block px-2.5 pb-1 text-[11px] text-destructive" : "ml-1 text-[11px] text-destructive"
          }
        >
          {error}
        </span>
      ) : null}
    </span>
  );
}

/** The publisher's delete → §10.3 tombstone: the gallery-tile pill trigger.
 *  The lightbox ⋯ menu mounts `DeleteImageConfirm` with its own row instead —
 *  the modal must live OUTSIDE the popover or closing the menu unmounts it. */
export function DeletePublishedImage({
  publicId,
  className,
}: {
  publicId: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <span className={className}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Remove this image"
        className="flex items-center gap-1 rounded-full border border-border bg-background/90 px-2 py-1 text-[11px] font-medium text-muted-foreground backdrop-blur transition-colors hover:bg-secondary hover:text-destructive focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Trash2 className="h-3 w-3" aria-hidden /> Remove
      </button>
      <DeleteImageConfirm publicId={publicId} open={open} onClose={() => setOpen(false)} />
    </span>
  );
}

/** The confirm step itself — the only place delete wears red. */
export function DeleteImageConfirm({
  publicId,
  open,
  onClose,
}: {
  publicId: string;
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  async function remove() {
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      await apiSend(
        "DELETE",
        `/api/community/images/${encodeURIComponent(publicId)}`,
        undefined,
        undefined,
        { signal: ctrl.signal },
      );
      onClose();
      router.refresh();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Couldn't remove the image.");
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Remove this image?"
      className="sm:max-w-md"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            className="border-destructive/50 text-destructive hover:bg-destructive/10"
            onClick={() => void remove()}
            disabled={busy}
          >
            {busy ? "Removing…" : "Remove"}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-muted-foreground">
        <p>
          It disappears from the gallery and your profile, and the file stops being served. Its
          page keeps a short record saying you removed it, so any comments underneath it still
          make sense.
        </p>
        <p>Publishing it again isn&rsquo;t possible — that&rsquo;s what permanent meant.</p>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
