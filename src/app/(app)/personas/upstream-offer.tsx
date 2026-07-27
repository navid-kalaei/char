"use client";

// The upstream update offer on a persona COPY (community §10.4 offer-never-push,
// persona wireframe §04). It surfaces in the roster because that's where a copy
// lives; the source's page never pushes anything.
//
// Two shapes, decided by whether the copy has been edited:
//
//   unedited → one decision: "Update to vN" / "Keep vM". No conflict exists.
//   edited   → three choices, nothing default-applied: apply theirs (my edits
//              go), keep mine, or save theirs as a SEPARATE persona.
//
// The client never decides which shape is safe — the server re-derives `edited`
// and refuses the one-tap `update` on an edited copy (409 `edited`). So even a
// stale roster, an open second tab, or a hand-crafted request can't overwrite
// edits through the quiet path.

import * as React from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { ApiError, apiSend } from "@/lib/api-client";
import type { UpstreamMode } from "@/lib/community/types";
import { cn } from "@/lib/utils";

export interface UpstreamOfferProps {
  personaId: string;
  /** The version this copy is reconciled with, and the source's latest. */
  basedOnSeq: number;
  currentSeq: number;
  edited: boolean;
}

const EDITED_CHOICES: { mode: UpstreamMode; label: string; detail: string }[] = [
  {
    mode: "overwrite",
    label: "Apply the creator's version",
    detail: "Takes their latest — your edits to this copy are overwritten.",
  },
  {
    mode: "dismiss",
    label: "Keep mine",
    detail: "Ignore this version. The badge returns when they publish the next one.",
  },
  {
    mode: "separate",
    label: "Save theirs as a separate persona",
    detail: "Keeps your copy untouched and adds a second persona at the new version.",
  },
];

export function UpstreamOffer({ personaId, basedOnSeq, currentSeq, edited }: UpstreamOfferProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [choice, setChoice] = React.useState<UpstreamMode>("overwrite");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // The server can tell us the copy is edited even when the roster said it
  // wasn't (another tab). When it does, the one-tap form becomes the choice
  // sheet in place rather than failing.
  const [forcedChoice, setForcedChoice] = React.useState(false);
  const showChoices = edited || forcedChoice;

  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  async function apply(mode: UpstreamMode) {
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      await apiSend(
        "POST",
        `/api/community/personas/${encodeURIComponent(personaId)}/upstream`,
        { mode },
        undefined,
        { signal: ctrl.signal },
      );
      setOpen(false);
      router.refresh();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (err instanceof ApiError && err.code === "edited") {
        setForcedChoice(true);
        setError("You've changed this copy — pick how to bring in their version.");
      } else {
        setError(err instanceof Error ? err.message : "Couldn't apply the update.");
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-500/20 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-amber-400" />
        Update available · v{currentSeq}
      </button>

      <Modal
        open={open}
        title={showChoices ? `Update to v${currentSeq}` : `Update available · v${basedOnSeq} → v${currentSeq}`}
        onClose={() => setOpen(false)}
        className="sm:max-w-md"
        footer={
          showChoices ? (
            <>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="button" onClick={() => void apply(choice)} disabled={busy}>
                {busy ? "Applying…" : "Continue"}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={() => void apply("dismiss")}
                disabled={busy}
              >
                Keep v{basedOnSeq}
              </Button>
              <Button type="button" onClick={() => void apply("update")} disabled={busy}>
                {busy ? "Updating…" : `Update to v${currentSeq}`}
              </Button>
            </>
          )
        }
      >
        <div className="flex flex-col gap-3">
          {showChoices ? (
            <>
              <p className="text-sm text-muted-foreground">
                You&apos;ve changed your copy since v{basedOnSeq}. Choose how to bring in the
                creator&apos;s v{currentSeq} — nothing happens without your pick.
              </p>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="sr-only">How to apply the update</legend>
                {EDITED_CHOICES.map((c) => (
                  <label
                    key={c.mode}
                    className={cn(
                      "flex cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-2.5 transition-colors",
                      choice === c.mode
                        ? "border-primary/60 bg-primary/10"
                        : "border-border hover:bg-secondary/50",
                    )}
                  >
                    <input
                      type="radio"
                      name="upstream-mode"
                      value={c.mode}
                      checked={choice === c.mode}
                      onChange={() => setChoice(c.mode)}
                      disabled={busy}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                    />
                    <span className="flex flex-col gap-0.5">
                      <span className="text-sm font-medium">{c.label}</span>
                      <span className="text-xs text-muted-foreground">{c.detail}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              The creator published v{currentSeq}. You haven&apos;t changed your copy, so it
              can update cleanly — chats keep using it exactly as before.
            </p>
          )}

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </Modal>
    </>
  );
}
