"use client";

// The upstream update offer on a persona COPY (community §10.4 offer-never-push,
// persona hi-fi §04). It surfaces in the roster because that's where a copy
// lives; the source's page never pushes anything.
//
// Two shapes, decided by whether the copy has been edited:
//
//   unedited → one decision: "Update to vN" / "Keep vM", with a "what changes"
//              panel so the tap is informed rather than blind.
//   edited   → three choices, nothing default-applied: apply theirs (my edits
//              go), keep mine, or save theirs as a SEPARATE persona.
//
// The client never decides which shape is safe — the server re-derives `edited`
// and refuses the one-tap `update` on an edited copy (409 `edited`). So even a
// stale roster, an open second tab, or a hand-crafted request can't overwrite
// edits through the quiet path.
//
// Colour: the badge is PRIMARY BLUE, not amber. An available update is an offer,
// not a permanence warning — README §Color semantics reserves amber for
// irreversibility, and §04 draws the dot and the pill blue. Amber appears once,
// on the "you've edited this copy" flag, where it means "pending conflict".

import * as React from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { ApiError, apiSend } from "@/lib/api-client";
import type { UpstreamChange } from "@/lib/community/persona-copies";
import type { UpstreamMode } from "@/lib/community/types";
import { cn } from "@/lib/utils";
import { personaUpstreamApi } from "@/lib/api-urls";

export interface UpstreamOfferProps {
  /** The caller's own copy, by its short ref (§10 A2). */
  personaRef: string;
  /** The version this copy is reconciled with, and the source's latest. */
  basedOnSeq: number;
  currentSeq: number;
  edited: boolean;
  /** §04's "what changes" — baseline vs offered. May be empty. */
  changes: UpstreamChange[];
}

/** §04's three choices. The labels name the version so the row reads the same as
 *  the header chip; the details are the design's, minus one clause — see below. */
function editedChoices(seq: number): { mode: UpstreamMode; label: string; detail: string }[] {
  return [
    {
      mode: "overwrite",
      label: `Apply v${seq} as a new version`,
      // DESIGN-DEVIATION: §04's copy is "keeps your history". A private persona
      // has no version history — only PUBLISHED personas are versioned — so
      // promising it would be a lie about what the button does. The rest of the
      // line is the design's.
      detail: `Takes the creator's v${seq} — your edits to this copy are overwritten.`,
    },
    {
      mode: "dismiss",
      label: "Keep mine",
      detail: `Ignore v${seq} · dismisses the badge until the next version.`,
    },
    {
      mode: "separate",
      label: `Save v${seq} as a separate copy`,
      detail: `Keeps yours untouched · adds a second persona for v${seq}.`,
    },
  ];
}

export function UpstreamOffer({
  personaRef,
  basedOnSeq,
  currentSeq,
  edited,
  changes,
}: UpstreamOfferProps) {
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
        personaUpstreamApi(personaRef),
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
      {/* §04's roster row: the copy's version, the quiet dot-badge, and Review as
          the thing you press. The badge is a LABEL — making it the button made
          "there is news" and "act on it" the same target. */}
      <span className="flex flex-wrap items-center gap-2">
        <span className="rounded border border-border px-1.5 py-0.5 text-[9.5px] font-normal text-muted-foreground">
          copy · v{basedOnSeq}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5">
          <span aria-hidden className="size-1.5 rounded-full bg-primary" />
          <span className="text-[10px] font-semibold text-primary">
            Update available · v{currentSeq}
          </span>
        </span>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          Review
        </Button>
      </span>

      <Modal
        open={open}
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span>{showChoices ? `Update to v${currentSeq}` : "Update available"}</span>
            <span className="rounded border border-primary/35 bg-primary/12 px-1.5 py-0.5 font-mono text-[10px] font-normal text-primary">
              {showChoices ? `v${currentSeq}` : `v${basedOnSeq} → v${currentSeq}`}
            </span>
          </span>
        }
        headerExtra={
          showChoices ? (
            // Amber, and only here: an edited copy is an unresolved conflict —
            // the one "pending" moment on this surface.
            <span className="hidden shrink-0 rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-[9px] font-medium text-warning sm:block">
              you&apos;ve edited this copy
            </span>
          ) : undefined
        }
        onClose={() => setOpen(false)}
        className="sm:max-w-md"
        footer={
          showChoices ? (
            <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
                disabled={busy}
                className="w-full sm:w-auto"
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => void apply(choice)}
                disabled={busy}
                className="w-full sm:w-auto"
              >
                {busy ? "Applying…" : "Continue"}
              </Button>
            </div>
          ) : (
            // §04: "Keep vN" is a quiet opt-out on the far side of the footer;
            // "Update" is the one blue action.
            <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center">
              <Button
                type="button"
                variant="ghost"
                onClick={() => void apply("dismiss")}
                disabled={busy}
                className="w-full sm:mr-auto sm:w-auto"
              >
                Keep v{basedOnSeq}
              </Button>
              <Button
                type="button"
                onClick={() => void apply("update")}
                disabled={busy}
                className="w-full sm:w-auto"
              >
                {busy ? "Updating…" : `Update to v${currentSeq}`}
              </Button>
            </div>
          )
        }
      >
        <div className="flex flex-col gap-3">
          {showChoices ? (
            <>
              <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                You&apos;ve changed your copy since v{basedOnSeq}. Choose how to bring in the
                creator&apos;s v{currentSeq} — nothing happens without your pick.
              </p>
              <fieldset className="flex flex-col gap-2">
                <legend className="sr-only">How to apply the update</legend>
                {editedChoices(currentSeq).map((c) => (
                  <label
                    key={c.mode}
                    className={cn(
                      // ≥44px rows: §04's mobile sheet is "three tappable 44px
                      // rows", and the same height is right under a thumb here.
                      "flex min-h-11 cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 transition-colors",
                      choice === c.mode
                        ? "border-primary/55 bg-primary/8"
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
                      className="mt-0.5 size-4 shrink-0 accent-primary"
                    />
                    <span className="flex flex-col gap-0.5">
                      <span className="text-[12.5px] font-semibold">{c.label}</span>
                      <span className="text-[10.5px] leading-snug text-muted-foreground">
                        {c.detail}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </>
          ) : (
            <>
              <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                The creator published{" "}
                <strong className="font-semibold text-foreground/90">v{currentSeq}</strong>. You
                haven&apos;t changed your copy, so it can update cleanly — chats keep using it
                exactly as before.
              </p>
              {/* §04's "what changes": the creator's edit, before → after, so
                  the one-tap update isn't a blind one. A version can also change
                  only the avatar, in which case there is nothing to list. */}
              <div className="overflow-hidden rounded-md border border-border">
                <p className="border-b border-border bg-background px-3 py-2 text-[9.5px] font-semibold uppercase tracking-[0.06em] text-muted-foreground/70">
                  what changes
                </p>
                <div className="flex flex-col gap-2 px-3 py-2.5">
                  {changes.length === 0 ? (
                    <p className="text-[11.5px] text-muted-foreground">
                      Name and description are unchanged — this version updates the avatar.
                    </p>
                  ) : (
                    changes.map((c) => (
                      <p key={c.field} className="text-[11.5px] leading-relaxed">
                        <span className="text-muted-foreground">{c.field}: </span>
                        <span className="text-destructive line-through">
                          &ldquo;{clip(c.from)}&rdquo;
                        </span>{" "}
                        <span aria-hidden className="text-muted-foreground/60">
                          →
                        </span>{" "}
                        <span className="text-success">&ldquo;{clip(c.to)}&rdquo;</span>
                      </p>
                    ))
                  )}
                </div>
              </div>
            </>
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

/** A description can be paragraphs long; the panel is a diff, not the content. */
function clip(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > 140 ? `${flat.slice(0, 139)}…` : flat || "—";
}
