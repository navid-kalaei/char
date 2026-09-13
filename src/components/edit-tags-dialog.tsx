"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { ApiError, apiSend } from "@/lib/api-client";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { adminCharacterMetadataApi } from "@/lib/api-urls";

interface EditTagsDialogProps {
  open: boolean;
  /** The character's humane SHORT ref (§10 A2). */
  characterRef: string;
  name: string;
  /** Current tags as stored on the card. */
  tags: string[];
  onClose: () => void;
}

/**
 * Admin-only tag editor: add/remove free-form tags. Saves via PATCH
 * /api/admin/characters/[id]/metadata, which also syncs the published Discover
 * copy.
 */
export function EditTagsDialog({ open, characterRef, name, tags, onClose }: EditTagsDialogProps) {
  const router = useRouter();
  const [working, setWorking] = React.useState<string[]>(tags);
  const [draft, setDraft] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Reset the working set whenever the dialog (re)opens for a character. Adjusted
  // during render (the alternative to a sync effect) when `open` or the incoming
  // tags change, so there's no synchronous setState in an effect.
  const [prevKey, setPrevKey] = React.useState({ open, tags });
  if (prevKey.open !== open || prevKey.tags !== tags) {
    setPrevKey({ open, tags });
    if (open) {
      setWorking(tags);
      setDraft("");
      setError(null);
    }
  }

  const addTags = React.useCallback((raw: string) => {
    const parts = raw
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (!parts.length) return;
    setWorking((prev) => {
      const next = [...prev];
      for (const p of parts) {
        if (!next.some((t) => t.toLowerCase() === p.toLowerCase())) next.push(p);
      }
      return next;
    });
    setDraft("");
  }, []);

  const removeTag = React.useCallback((tag: string) => {
    setWorking((prev) => prev.filter((t) => t !== tag));
  }, []);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await apiSend("PATCH", adminCharacterMetadataApi(characterRef), {
        tags: working,
      });
      onClose();
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      title={`Edit tags — ${name}`}
      busy={busy}
      confirmLabel="Save"
      onCancel={() => {
        if (!busy) onClose();
      }}
      onConfirm={save}
      description={
        error ? <span className="text-destructive">{error}</span> : "Tags power Discover rows and filters."
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          {working.length ? (
            <div className="flex flex-wrap gap-1.5">
              {working.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary"
                >
                  {t}
                  <button
                    type="button"
                    aria-label={`Remove ${t}`}
                    onClick={() => removeTag(t)}
                    disabled={busy}
                    className="rounded-full p-0.5 text-primary/70 transition-colors hover:bg-primary/20 hover:text-primary"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No tags yet.</p>
          )}
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                addTags(draft);
              }
            }}
            onBlur={() => draft.trim() && addTags(draft)}
            placeholder="Add a tag and press Enter…"
            aria-label="Add a tag"
            disabled={busy}
          />
        </div>
      </div>
    </ConfirmDialog>
  );
}
