"use client";

import * as React from "react";
import { characterEditorUrl } from "@/lib/app-urls";
import { useRouter } from "next/navigation";
import { Archive, BookOpen, Globe, MoreVertical, Pencil, RefreshCw, RotateCcw, Star, Tag, Trash2 } from "lucide-react";
import { CharacterPriceDialog } from "@/components/community/character-price-dialog";
import { ApiError, apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DiscordNudge } from "@/components/discord-nudge";
import { EditTagsDialog } from "@/components/edit-tags-dialog";
import {
  CharacterPublishFlow,
  type CharacterPublishTarget,
} from "@/components/community/character-publish-flow";
import { cn } from "@/lib/utils";
import {
  ADMIN_COMMUNITY_CHARACTERS_API,
  adminCommunityCharacterApi,
  characterApi,
} from "@/lib/api-urls";

interface CharacterActionsProps {
  /** The character's humane SHORT ref — what the editor/lore pushes emit AND
   *  what the character API now takes (§10 A2). Always present on an owned
   *  character (`character_lineage.short_id` is NOT NULL). */
  characterRef: string;
  name: string;
  archived: boolean;
  /** "menu" = ⋯ dropdown (library grid); "inline" = visible buttons (archived view). */
  layout?: "menu" | "inline";
  /**
   * Admin-only publish-to-Discover state. Server-gated: the library page only
   * passes this for admin sessions, so non-admins never receive it (and the
   * the admin publish endpoints reject them anyway).
   *
   * Since slice 5a both doors publish the SAME way — same version rows, same
   * §10.1 screen — differing only in the §10.2 avatar-provenance waiver. Two
   * near-identical Globe/"Publish…" entries in one menu was a genuine trap (an
   * admin hit the gate and reasonably believed they HAD used the admin door),
   * so the publish/update items were removed from here: `communityPublish` is
   * the single door and it carries the waiver at its avatar gate. What remains
   * under this prop are the admin verbs that are not publishing — feature and
   * unpublish.
   */
  publish?: {
    published: boolean;
    /** The publication's current LIST price (null = free, or not published).
     *  Its presence under this admin-only prop is also what lets the publish
     *  flow offer a price at all. */
    priceMicro: number | null;
    /** Live catalog id + current curation state — present only once published,
     *  since featuring is an operation on the public entry, not the lineage. */
    featured?: { publicId: string; on: boolean };
  };
  /**
   * The user-facing community publish (slice 5a, §3.1). Present for every
   * signed-in owner; carries the state the flow's copy needs (is this a first
   * publish or version N, and the identity it will be attributed to).
   */
  communityPublish?: {
    published: boolean;
    /** Non-null once published: the public page to link to. */
    url: string | null;
    nextSeq: number;
    /** Current studio opt-in (slice 4) — the flow's checkbox default. */
    allowImageGeneration: boolean;
    /** §10.2 answered server-side: false opens the flow AT the avatar step. */
    avatarGenerated: boolean;
    publisher: { name: string; handle: string | null };
    target: Omit<CharacterPublishTarget, "id" | "ref">;
  };
  /**
   * Admin-only tag editing. Server-gated like `publish`: the library page
   * only passes this for admin sessions (and the metadata endpoint rejects
   * non-admins anyway).
   */
  editTags?: { tags: string[] };
  className?: string;
}

export function CharacterActions({
  characterRef,
  name,
  archived,
  layout = "menu",
  publish,
  communityPublish,
  editTags,
  className,
}: CharacterActionsProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [publishFlow, setPublishFlow] = React.useState(false);
  const [publishedUrl, setPublishedUrl] = React.useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [priceOpen, setPriceOpen] = React.useState(false);
  const [alsoDeleteChats, setAlsoDeleteChats] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Post-publish Discord nudge (docs/features/discord-growth.md §2.5) — survives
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
      await apiSend("PATCH", characterApi(characterRef), { archived: next });
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  // Publish / republish (POST to the collection, character in the body) or
  // unpublish (DELETE the CATALOG entry — §10 A2/F6: it is addressed by what is
  // public, not by the copy in the admin's own library).
  async function doPublish(method: "POST" | "DELETE") {
    const publicId = publish?.featured?.publicId;
    if (method === "DELETE" && !publicId) {
      setError("This character isn't live on Discover.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (method === "POST") {
        await apiSend("POST", ADMIN_COMMUNITY_CHARACTERS_API, { characterRef });
      } else {
        await apiSend("DELETE", adminCommunityCharacterApi(publicId as string));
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

  // Curation (decision 10): feature/unfeature the PUBLIC catalog entry, so this
  // takes the public id, not the lineage id the publish calls use.
  async function doFeature(next: boolean) {
    const publicId = publish?.featured?.publicId;
    if (!publicId) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend("PATCH", adminCommunityCharacterApi(publicId), {
        featured: next,
      });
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
      const qs = alsoDeleteChats ? "" : "?keep=chats";
      await apiSend("DELETE", `${characterApi(characterRef)}${qs}`);
      setConfirmDelete(false);
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Network error");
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
          This permanently removes the character card and can’t be undone.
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
      <IconButton
        variant="glass"
        aria-label={`Actions for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          stop(e);
          setError(null);
          setJustPublished(false);
          setOpen((v) => !v);
        }}
      >
        <MoreVertical className="h-4 w-4" />
      </IconButton>

      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-10 w-44 max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg border bg-card p-1 text-card-foreground shadow-xl animate-in fade-in zoom-in-95 duration-100"
        >
          {archived ? null : (
            <MenuItem
              icon={<Pencil className="h-4 w-4" />}
              onClick={() => router.push(characterEditorUrl(characterRef))}
              disabled={busy}
            >
              Edit
            </MenuItem>
          )}
          {archived ? null : (
            <MenuItem
              icon={<BookOpen className="h-4 w-4" />}
              onClick={() => router.push(characterEditorUrl(characterRef, "lore"))}
              disabled={busy}
            >
              Lore
            </MenuItem>
          )}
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
                {/* "Update on Discover" lived here and was a second RefreshCw
                    item one line from the community door's "Publish update…" —
                    the same collision as the two Publish entries. Both ran the
                    same core; the community one is now the only publish/update
                    door, and the admin's gate waiver is offered inside its avatar
                    gate. What stays here are the verbs that are genuinely
                    admin-only and NOT publishing: feature and unpublish. */}
                {publish.featured ? (
                  <MenuItem
                    icon={<Star className={cn("h-4 w-4", publish.featured.on && "fill-current")} />}
                    onClick={() => doFeature(!publish.featured?.on)}
                    disabled={busy}
                  >
                    {publish.featured.on ? "Unfeature" : "Feature on Discover"}
                  </MenuItem>
                ) : null}
                {publish.featured ? (
                  <MenuItem
                    icon={<Tag className="h-4 w-4" />}
                    onClick={() => {
                      setOpen(false);
                      setPriceOpen(true);
                    }}
                    disabled={busy}
                  >
                    Price & sale…
                  </MenuItem>
                ) : null}
                <MenuItem
                  icon={<Globe className="h-4 w-4" />}
                  onClick={() => doPublish("DELETE")}
                  disabled={busy}
                >
                  Unpublish
                </MenuItem>
              </>
            ) : null // Unpublished + admin: nothing here. "Publish…" below is the
            // one door for everyone, and it carries the admin waiver.
          ) : null}
          {communityPublish && !archived ? (
            communityPublish.published ? (
              <>
                {communityPublish.url ? (
                  <MenuItem
                    icon={<Globe className="h-4 w-4" />}
                    onClick={() => router.push(communityPublish.url ?? "/")}
                    disabled={busy}
                  >
                    View public page
                  </MenuItem>
                ) : null}
                <MenuItem
                  icon={<RefreshCw className="h-4 w-4" />}
                  onClick={() => {
                    setOpen(false);
                    setError(null);
                    setPublishFlow(true);
                  }}
                  disabled={busy}
                >
                  Publish update…
                </MenuItem>
              </>
            ) : (
              <MenuItem
                icon={<Globe className="h-4 w-4" />}
                onClick={() => {
                  setOpen(false);
                  setError(null);
                  setPublishFlow(true);
                }}
                disabled={busy}
              >
                Publish…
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

      {publishedUrl && !open && !confirmDelete ? (
        <div className="absolute right-0 top-10 w-56 max-w-[calc(100vw-1rem)] rounded-lg border bg-card p-3 text-xs shadow-xl">
          <p className="font-semibold">Published ✓</p>
          <a
            href={publishedUrl}
            className="mt-1 block truncate text-primary underline underline-offset-4"
          >
            View {name}’s public page →
          </a>
        </div>
      ) : null}

      {communityPublish ? (
        <CharacterPublishFlow
          active={publishFlow}
          character={{ ...communityPublish.target, ref: characterRef }}
          publisher={communityPublish.publisher}
          nextSeq={communityPublish.nextSeq}
          allowImageGeneration={communityPublish.allowImageGeneration}
          avatarGenerated={communityPublish.avatarGenerated}
          // The §10.2 waiver rides the one door now; `publish` is only ever
          // passed for an active-admin session (server-gated at the mount site).
          adminBypass={!!publish}
          pricing={publish ? { current: publish.priceMicro } : undefined}
          onClose={() => setPublishFlow(false)}
          onPublished={(res) => {
            setPublishFlow(false);
            setPublishedUrl(res.url);
          }}
        />
      ) : null}

      {deleteDialog}
      {publish?.featured ? (
        <CharacterPriceDialog
          open={priceOpen}
          publicId={publish.featured.publicId}
          name={name}
          onClose={() => setPriceOpen(false)}
        />
      ) : null}
      {editTags ? (
        <EditTagsDialog
          open={editOpen}
          characterRef={characterRef}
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
