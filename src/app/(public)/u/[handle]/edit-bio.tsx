"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { Pencil, Plus } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { BIO_MAX, BIO_LINK_MAX, BioSchema, BioLinkSchema } from "@/lib/community/validators";
import { EDIT_ICON } from "./edit-name";
import { COMMUNITY_PROFILE_API } from "@/lib/api-urls";

/**
 * The own-profile bio editor (slice 3b; the columns landed dormant in 1a and
 * the UI waited for the report plumbing — §2). Validates with the SAME schemas
 * the route enforces (rule 11) and surfaces failures inline as their own state
 * (rule 13), so a rejected link never silently discards what was typed.
 *
 * Bio and link are edited — and saved — together: they are one statement, and a
 * partial save would leave a cleared bio wearing an orphaned link.
 */

const ErrorBody = z.object({ error: z.string() });
const GENERIC_ERROR = "Couldn't save your bio. Try again.";

export function EditBioButton({
  currentBio,
  currentLink,
}: {
  currentBio: string | null;
  currentLink: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [bio, setBio] = React.useState(currentBio ?? "");
  const [link, setLink] = React.useState(currentLink ?? "");
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Rule 12: an in-flight save must not outlive the component.
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  function openDialog() {
    setBio(currentBio ?? "");
    setLink(currentLink ?? "");
    setError(null);
    setOpen(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const parsedBio = BioSchema.safeParse(bio);
    if (!parsedBio.success) {
      setError(parsedBio.error.issues[0]?.message ?? GENERIC_ERROR);
      return;
    }
    const parsedLink = BioLinkSchema.safeParse(link);
    if (!parsedLink.success) {
      setError(parsedLink.error.issues[0]?.message ?? GENERIC_ERROR);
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
        body: JSON.stringify({ bio: parsedBio.data, bioLink: parsedLink.data }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const body = ErrorBody.safeParse(await res.json().catch(() => null));
        setError(body.success ? body.data.error : GENERIC_ERROR);
        return;
      }
      setOpen(false);
      router.refresh();
    } catch {
      if (ctrl.signal.aborted) return;
      setError("Couldn't reach the server. Your bio is unchanged — try again.");
    } finally {
      if (!ctrl.signal.aborted) setSaving(false);
    }
  }

  const remaining = BIO_MAX - bio.length;

  return (
    <>
      {currentBio || currentLink ? (
        <button type="button" onClick={openDialog} aria-label="Edit bio" className={EDIT_ICON}>
          <Pencil className="h-3.5 w-3.5" aria-hidden />
        </button>
      ) : (
        // No bio yet: the invitation IS the button — one tappable box, not a
        // sentence with a chip inside a frame.
        <button
          type="button"
          onClick={openDialog}
          className="flex min-h-11 w-full max-w-[640px] items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-card/40 px-3.5 py-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring sm:justify-start"
        >
          <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            Add a bio <span className="text-muted-foreground/70">— one line about what you make</span>
          </span>
        </button>
      )}
      <Modal
        open={open}
        title="Edit bio"
        onClose={() => setOpen(false)}
        className="sm:max-w-md"
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="edit-bio" disabled={saving}>
              {saving ? "Saving…" : "Save bio"}
            </Button>
          </>
        }
      >
        {/* noValidate: the link field is type="url" for the mobile keyboard, but
            native constraint validation would swallow the submit and show a
            browser tooltip INSTEAD of BioLinkSchema's own sentence — two
            different rejection messages for one rule (rule 3), one of which
            never reaches a screen reader. */}
        <form id="edit-bio" onSubmit={save} noValidate className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="bio">Bio</Label>
            <Textarea
              id="bio"
              name="bio"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              maxLength={BIO_MAX}
              rows={3}
              disabled={saving}
              placeholder="One line about you."
            />
            <p className="text-xs text-muted-foreground">
              Public on your profile · {remaining} characters left
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="bio-link">Link (optional)</Label>
            <Input
              id="bio-link"
              name="bioLink"
              type="url"
              inputMode="url"
              value={link}
              onChange={(e) => setLink(e.target.value)}
              maxLength={BIO_LINK_MAX}
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="done"
              disabled={saving}
              placeholder="https://…"
            />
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
