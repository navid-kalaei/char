"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Archive, MoreHorizontal, RotateCcw, Trash2 } from "lucide-react";
import { ApiError, apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAfterMenuClose } from "@/lib/hooks/use-after-menu-close";
import { cn } from "@/lib/utils";
import { chatSessionApi } from "@/lib/api-urls";

interface ChatActionsProps {
  chatRef: string;
  /** Human label for the chat, used in the delete confirmation copy. */
  title: string;
  archived: boolean;
  /**
   * "icons" = compact icon-only buttons (list rows / rail — always visible,
   * tappable on touch, no dropdown to get clipped by a scroll container).
   * "inline" = labelled buttons on a card backing (roomier surfaces).
   */
  layout?: "icons" | "inline";
  /** Slightly smaller icon buttons for dense surfaces like the chat rail. */
  compact?: boolean;
  className?: string;
}

/**
 * Archive / restore / delete controls for a single chat session. Archiving is
 * reversible (char-side registry only); Delete permanently removes the chat
 * file and is gated behind a confirmation dialog.
 */
export function ChatActions({
  chatRef,
  title,
  archived,
  layout = "icons",
  compact = false,
  className,
}: ChatActionsProps) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const afterClose = useAfterMenuClose();

  // The row is wrapped in a <Link>; swallow clicks so acting on a chat never
  // also navigates into it.
  const stop = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  async function setArchived(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      await apiSend("PATCH", chatSessionApi(chatRef), { archived: next });
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  async function doDelete() {
    setBusy(true);
    setError(null);
    try {
      await apiSend("DELETE", chatSessionApi(chatRef));
      setConfirmDelete(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  const archiveLabel = archived ? "Restore chat" : "Archive chat";
  const ArchiveIcon = archived ? RotateCcw : Archive;

  const deleteDialog = (
    <ConfirmDialog
      open={confirmDelete}
      title={`Delete ${title}?`}
      destructive
      busy={busy}
      confirmLabel="Delete forever"
      onCancel={() => {
        if (!busy) {
          setConfirmDelete(false);
          setError(null);
        }
      }}
      onConfirm={doDelete}
      description={
        <>
          This permanently removes the conversation and can’t be undone.
          {error ? <span className="mt-2 block text-destructive">{error}</span> : null}
        </>
      }
    />
  );

  // Icon-only layout: two compact buttons, always present. Below `sm` they fold
  // into one ⋯ menu, so a 320px row gives its width to the name and preview.
  if (layout === "icons") {
    // Grow to a 40px touch target on coarse pointers; mouse keeps the compact size.
    const sizeCls = compact
      ? "h-8 w-8 pointer-coarse:h-10 pointer-coarse:w-10"
      : "h-9 w-9 pointer-coarse:h-10 pointer-coarse:w-10";
    return (
      <div className={cn("relative flex items-center gap-0.5", className)} onClick={stop}>
        <DropdownMenu onOpenChangeComplete={afterClose.onOpenChangeComplete}>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={busy}
                aria-label="Chat actions"
                className={cn(sizeCls, "text-muted-foreground hover:text-foreground sm:hidden")}
              />
            }
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => void setArchived(!archived)}>
              <ArchiveIcon className="h-4 w-4" aria-hidden />
              {archived ? "Restore" : "Archive"}
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onClick={() =>
                afterClose.queue(() => {
                  setError(null);
                  setConfirmDelete(true);
                })
              }
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={busy}
          aria-label={archiveLabel}
          title={archiveLabel}
          onClick={(e) => {
            stop(e);
            void setArchived(!archived);
          }}
          className={cn(sizeCls, "text-muted-foreground hover:text-foreground max-sm:hidden")}
        >
          <ArchiveIcon className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={busy}
          aria-label="Delete chat"
          title="Delete chat"
          onClick={(e) => {
            stop(e);
            setError(null);
            setConfirmDelete(true);
          }}
          className={cn(sizeCls, "text-muted-foreground hover:bg-destructive/10 hover:text-destructive max-sm:hidden")}
        >
          <Trash2 className="h-4 w-4" />
        </Button>

        {deleteDialog}

        {error && !confirmDelete ? (
          <span className="absolute right-full top-1/2 mr-2 -translate-y-1/2 whitespace-nowrap rounded-md border border-destructive/40 bg-card px-2 py-1 text-xs text-destructive shadow-lg">
            {error}
          </span>
        ) : null}
      </div>
    );
  }

  // Labelled layout: buttons on a solid backing for roomier surfaces.
  return (
    <div
      className={cn(
        "flex items-center gap-1 rounded-lg border bg-card/95 px-1 py-0.5 shadow-md backdrop-blur-xs",
        className
      )}
      onClick={stop}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={(e) => {
          stop(e);
          void setArchived(!archived);
        }}
      >
        <ArchiveIcon className="mr-1.5 h-4 w-4" />
        {archived ? "Restore" : "Archive"}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={(e) => {
          stop(e);
          setError(null);
          setConfirmDelete(true);
        }}
        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
      >
        <Trash2 className="mr-1.5 h-4 w-4" />
        Delete
      </Button>

      {deleteDialog}

      {error && !confirmDelete ? (
        <span className="px-1 text-xs text-destructive">{error}</span>
      ) : null}
    </div>
  );
}
