"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DISPLAY_NAME_MAX, DisplayNameSchema } from "@/lib/community/validators";
import { COMMUNITY_PROFILE_API } from "@/lib/api-urls";

/**
 * The own-profile "Edit name" affordance (wireframe §02) — display name only;
 * the handle is permanent (no edit path exists) and bio ships in slice 3 with
 * the report plumbing. Validates with the SAME schema the route enforces
 * (rule 11), shows failures inline as their own state (rule 13 — a failed save
 * never silently closes), and refreshes the server-rendered header on success.
 */

const ErrorBody = z.object({ error: z.string() });

const GENERIC_ERROR = "Couldn't save your name. Try again.";

/**
 * §02's own-view edit affordance: a quiet uppercase chip that sits INSIDE the
 * thing it edits (beside the name, inside the bio frame), not a button row under
 * the header. Exported so the bio chip is the same object rather than a second
 * hand-kept copy of the same nine values (rule 3).
 */
export const EDIT_CHIP =
  "shrink-0 rounded border border-border bg-secondary px-2 py-[3px] text-[9px] font-semibold uppercase tracking-[0.04em] text-foreground/85 transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11";

export function EditNameButton({ currentName }: { currentName: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState(currentName);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Rule 12: the in-flight save must not outlive the component — abort on
  // unmount so a slow response can't setState into an unmounted tree.
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  function openDialog() {
    setName(currentName);
    setError(null);
    setOpen(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const parsed = DisplayNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? GENERIC_ERROR);
      return;
    }
    setSaving(true);
    setError(null);
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      const res = await fetch(COMMUNITY_PROFILE_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: parsed.data }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const body = ErrorBody.safeParse(await res.json().catch(() => null));
        setError(body.success ? body.data.error : GENERIC_ERROR);
        return;
      }
      setOpen(false);
      // The header (and AppNav) render the server-side name — re-render them.
      router.refresh();
    } catch {
      if (ctrl.signal.aborted) return;
      setError("Couldn't reach the server. Your name is unchanged — try again.");
    } finally {
      if (!ctrl.signal.aborted) setSaving(false);
    }
  }

  return (
    <>
      <button type="button" onClick={openDialog} className={EDIT_CHIP}>
        Edit name
      </button>
      <Modal
        open={open}
        title="Edit display name"
        onClose={() => setOpen(false)}
        className="sm:max-w-md"
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="edit-display-name" disabled={saving}>
              {saving ? "Saving…" : "Save name"}
            </Button>
          </>
        }
      >
        <form id="edit-display-name" onSubmit={save} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="display-name">Display name</Label>
            <Input
              id="display-name"
              name="displayName"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={DISPLAY_NAME_MAX}
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
            />
            <p className="text-xs text-muted-foreground">
              Spaces &amp; emoji allowed · your @handle never changes.
            </p>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </form>
      </Modal>
    </>
  );
}
