"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Archive, Globe, MoreVertical, RefreshCw, RotateCcw, Tag, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DiscordNudge } from "@/components/discord-nudge";
import { EditTagsDialog } from "@/components/edit-tags-dialog";
import { cn } from "@/lib/utils";

interface CharacterActionsProps {
  characterId: string;
  name: string;
  archived: boolean;
  /** "menu" = ⋯ dropdown (library grid); "inline" = visible buttons (archived view). */
  layout?: "menu" | "inline";
  /**
   * Admin-only publish-to-Discover state. Server-gated: the library page only
   * passes this for admin sessions, so non-admins never receive it (and the
   * /api/admin/publish endpoints reject them anyway).
   */
  publish?: { published: boolean };
  /**
   * Admin-only tag/NSFW editing. Server-gated like `publish`: the library page
   * only passes this for admin sessions (and the metadata endpoint rejects
   * non-admins anyway).
   */
  editTags?: { tags: string[] };
  className?: string;
}

export function CharacterActions({
  characterId,
  name,
  archived,
  layout = "menu",
  publish,
  editTags,
  className,
}: CharacterActionsProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [alsoDeleteChats, setAlsoDeleteChats] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Post-publish Discord nudge (docs/growth/SOCIAL_GROWTH_DISCORD.md §2.5) — survives
  // the router.refresh() because client state is preserved across it.
  const [justPublished, setJustPublished] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement | null>(null);

  // Close the dropdown on any outside click.
  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // The publish nudge dismisses like the menu (outside click) and also on a
  // timeout, so it never lingers on the card.
  React.useEffect(() => {
    if (!justPublished) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setJustPublished(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    const timer = setTimeout(() => setJustPublished(false), 10_000);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      clearTimeout(timer);
    };
  }, [justPublished]);

  const stop = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  async function setArchived(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/characters/${encodeURIComponent(characterId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: next }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Request failed (${res.status})`);
      }
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  // Publish / republish (POST) or unpublish (DELETE) to the Discover library.
  async function doPublish(method: "POST" | "DELETE") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/publish/${encodeURIComponent(characterId)}`, {
        method,
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Request failed (${res.status})`);
      }
      // Nudge only on the first publish — "Announce it" makes no sense for
      // updates or unpublish.
      setJustPublished(method === "POST" && publish ? !publish.published : false);
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  async function doDelete() {
    setBusy(true);
    setError(null);
    try {
      const qs = alsoDeleteChats ? "" : "?deleteChats=false";
      const res = await fetch(
        `/api/characters/${encodeURIComponent(characterId)}${qs}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Request failed (${res.status})`);
      }
      setConfirmDelete(false);
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  const deleteDialog = (
    <ConfirmDialog
      open={confirmDelete}
      title={`Delete ${name}?`}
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
          This permanently removes the character card and can&apos;t be undone.
          {error ? <span className="mt-2 block text-destructive">{error}</span> : null}
        </>
      }
    >
      <label className="flex items-center gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          checked={alsoDeleteChats}
          onChange={(e) => setAlsoDeleteChats(e.target.checked)}
          className="h-4 w-4 rounded border-input bg-background accent-primary"
        />
        <span>Also delete chat history with {name}</span>
      </label>
    </ConfirmDialog>
  );

  // Inline layout: plain visible buttons (used on the archived page).
  if (layout === "inline") {
    return (
      <div className={cn("flex items-center gap-2", className)}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => setArchived(false)}
        >
          <RotateCcw className="mr-1.5 h-4 w-4" />
          Restore
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => setConfirmDelete(true)}
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
        >
          <Trash2 className="mr-1.5 h-4 w-4" />
          Delete
        </Button>
        {error && !confirmDelete ? (
          <span className="text-xs text-destructive">{error}</span>
        ) : null}
        {deleteDialog}
      </div>
    );
  }

  // Menu layout: a ⋯ trigger with a dropdown, overlaid on a card.
  return (
    <div
      ref={menuRef}
      className={cn("absolute right-2 top-2 z-10", className)}
      onClick={stop}
    >
      <button
        type="button"
        aria-label={`Actions for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          stop(e);
          setError(null);
          setJustPublished(false);
          setOpen((v) => !v);
        }}
        className="flex h-8 w-8 items-center justify-center rounded-full bg-black/55 text-white opacity-80 backdrop-blur-xs transition-all hover:bg-black/80 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white/70"
      >
        <MoreVertical className="h-4 w-4" />
      </button>

      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-10 w-44 max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg border bg-card p-1 text-card-foreground shadow-xl animate-in fade-in zoom-in-95 duration-100"
        >
          {archived ? (
            <MenuItem icon={<RotateCcw className="h-4 w-4" />} onClick={() => setArchived(false)} disabled={busy}>
              Restore
            </MenuItem>
          ) : (
            <MenuItem icon={<Archive className="h-4 w-4" />} onClick={() => setArchived(true)} disabled={busy}>
              Archive
            </MenuItem>
          )}
          {publish ? (
            publish.published ? (
              <>
                <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-muted-foreground">
                  <Globe className="h-3.5 w-3.5" />
                  Published ✓
                </div>
                <MenuItem
                  icon={<RefreshCw className="h-4 w-4" />}
                  onClick={() => doPublish("POST")}
                  disabled={busy}
                >
                  Update on Discover
                </MenuItem>
                <MenuItem
                  icon={<Globe className="h-4 w-4" />}
                  onClick={() => doPublish("DELETE")}
                  disabled={busy}
                >
                  Unpublish
                </MenuItem>
              </>
            ) : (
              <MenuItem
                icon={<Globe className="h-4 w-4" />}
                onClick={() => doPublish("POST")}
                disabled={busy}
              >
                Publish to Discover
              </MenuItem>
            )
          ) : null}
          {editTags ? (
            <MenuItem
              icon={<Tag className="h-4 w-4" />}
              onClick={() => {
                setOpen(false);
                setError(null);
                setEditOpen(true);
              }}
              disabled={busy}
            >
              Edit tags…
            </MenuItem>
          ) : null}
          <MenuItem
            icon={<Trash2 className="h-4 w-4" />}
            onClick={() => {
              setOpen(false);
              setError(null);
              setConfirmDelete(true);
            }}
            disabled={busy}
            destructive
          >
            Delete…
          </MenuItem>
        </div>
      ) : null}

      {error && !open && !confirmDelete ? (
        <div className="absolute right-0 top-10 w-44 rounded-md border border-destructive/40 bg-card px-2 py-1.5 text-xs text-destructive shadow-lg">
          {error}
        </div>
      ) : null}

      {justPublished && !open && !confirmDelete ? (
        <div className="absolute right-0 top-10 w-56 max-w-[calc(100vw-1rem)]">
          <DiscordNudge
            context="publish"
            title="Published ✓"
            className="shadow-xl animate-in fade-in zoom-in-95 duration-100"
          />
        </div>
      ) : null}

      {deleteDialog}
      {editTags ? (
        <EditTagsDialog
          open={editOpen}
          characterId={characterId}
          name={name}
          tags={editTags.tags}
          onClose={() => setEditOpen(false)}
        />
      ) : null}
    </div>
  );
}

function MenuItem({
  icon,
  children,
  onClick,
  disabled,
  destructive,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors disabled:opacity-50",
        destructive
          ? "text-destructive hover:bg-destructive/10"
          : "hover:bg-accent hover:text-accent-foreground"
      )}
    >
      {icon}
      {children}
    </button>
  );
}
