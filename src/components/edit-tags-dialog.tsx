"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";

// Local mirror of the server's reserved NSFW tag + matcher. Kept inline (rather
// than imported from characters.ts) so this client component doesn't pull the
// server-only ST/fs code in that module into the browser bundle.
const NSFW_TAG = "nsfw";
const isNsfw = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "") === NSFW_TAG;

interface EditTagsDialogProps {
  open: boolean;
  characterId: string;
  name: string;
  /** Current tags as stored on the card. */
  tags: string[];
  onClose: () => void;
}

/**
 * Admin-only tag editor: add/remove free-form tags and toggle NSFW (the
 * reserved `nsfw` tag). Saves via PATCH /api/admin/characters/[id]/metadata,
 * which also syncs the published Discover copy. NSFW is surfaced as a dedicated
 * toggle rather than a tag chip, so the chip list stays free-form and the NSFW
 * marker can't be half-edited.
 */
export function EditTagsDialog({ open, characterId, name, tags, onClose }: EditTagsDialogProps) {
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

  const chips = working.filter((t) => !isNsfw(t));
  const nsfwOn = working.some(isNsfw);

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

  const toggleNsfw = React.useCallback(() => {
    setWorking((prev) =>
      prev.some(isNsfw) ? prev.filter((t) => !isNsfw(t)) : [...prev, NSFW_TAG]
    );
  }, []);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/characters/${encodeURIComponent(characterId)}/metadata`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: working }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Request failed (${res.status})`);
      }
      onClose();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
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
        {/* NSFW toggle — marking NSFW just adds the reserved `nsfw` tag. */}
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={nsfwOn}
            onChange={toggleNsfw}
            className="h-4 w-4 rounded border-input bg-background accent-primary"
          />
          <span>
            Mark as <span className="font-medium">NSFW</span> — hidden from Discover behind an age gate
          </span>
        </label>

        <div className="space-y-2">
          {chips.length ? (
            <div className="flex flex-wrap gap-1.5">
              {chips.map((t) => (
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
