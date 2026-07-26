"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, Loader2, X } from "lucide-react";
import { ApiError, apiGet, apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ButtonSpinner, ErrorBanner } from "@/components/auth/auth-ui";
import { assertNever } from "@/lib/utils";
import {
  DISPLAY_NAME_MAX,
  HANDLE_MAX,
  HANDLE_MIN,
  HandleAvailabilitySchema,
  HandleClaimedSchema,
  checkHandle,
  normalizeHandle,
} from "@/lib/community/validators";

// How long to wait after the last keystroke before asking the server. Long
// enough that typing a 12-char handle is one request, short enough to feel live.
const CHECK_DEBOUNCE_MS = 350;

/** The inline status under the field (wireframe §01 "Handle field · every inline state"). */
type Status =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "available" }
  | { kind: "unavailable"; error: string; suggestions: string[] }
  /**
   * The check itself failed (offline, 500, timeout) — deliberately NOT folded into
   * `unavailable`. Reporting "couldn't reach the server" as "that handle is taken"
   * is the load-error-as-empty-state trap (fragility rule 7), and here it would be
   * worse than cosmetic: a handle is required to leave /onboarding, so a blip that
   * disabled Confirm would strand the user outside the app with no way forward.
   * So this state keeps Confirm ENABLED — the claim re-validates server-side and
   * the unique index is the real authority, so the worst case is a clean 409.
   */
  | { kind: "uncheckable"; error: string };

/**
 * The inline status under the handle field. Declared at module scope (never inside
 * `HandleForm` — an inline component remounts its whole subtree on every parent
 * render) and switched exhaustively, so adding a `Status` variant is a compile
 * error here rather than a silently blank status line.
 */
function StatusLine({
  status,
  handle,
  onPick,
}: {
  status: Status;
  handle: string;
  onPick: (handle: string) => void;
}) {
  switch (status.kind) {
    case "idle":
      return (
        <p className="text-muted-foreground">
          {HANDLE_MIN}–{HANDLE_MAX} characters · letters, numbers, underscore
        </p>
      );
    case "checking":
      return <p className="text-muted-foreground">Checking availability…</p>;
    case "available":
      return (
        <>
          <p className="font-medium text-primary">@{handle} is available</p>
          <p className="text-muted-foreground">
            → your profile will live at <span className="text-foreground">/u/{handle}</span>
          </p>
        </>
      );
    case "unavailable":
      return (
        <>
          <p className="font-medium text-destructive">{status.error}</p>
          {status.suggestions.length > 0 ? (
            <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
              try
              {status.suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onPick(s)}
                  className="rounded-full border border-input px-2 py-0.5 text-foreground transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  @{s}
                </button>
              ))}
            </p>
          ) : null}
        </>
      );
    case "uncheckable":
      // Neutral, not destructive: nothing is known to be wrong with the handle —
      // we just couldn't ask. Confirm stays enabled (see the Status doc comment).
      return (
        <p className="text-muted-foreground">
          {status.error} You can still confirm — we&apos;ll tell you if it&apos;s gone.
        </p>
      );
    default:
      return assertNever(status);
  }
}

/**
 * The permanent-@handle step of /onboarding. One field, checked inline as you
 * type, plus an optional display name (the mutable `user.name` — prefilled from
 * the account) and the permanence warning positioned LAST so it is read before
 * the confirm tap.
 *
 * The availability check is fired from the change handler (debounced via a ref)
 * rather than from an effect: typing is the event, so there is no state to
 * synchronize and no effect to re-run. Every request carries an AbortController
 * so a slow answer for "yuki" can't overwrite a fresh answer for "yukidraws".
 */
export function HandleForm({ next, currentName }: { next: string; currentName: string }) {
  const router = useRouter();
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState(currentName);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const handleInput = useRef<HTMLInputElement>(null);

  /**
   * Cancel pending work on unmount. Both halves are load-bearing here, because
   * this component unmounts on the happy path (a successful claim navigates to
   * `next`) and the user's last keystroke can be inside the debounce window:
   * without the clearTimeout a dead timer still fires a request nobody reads and
   * keeps its closure alive, and without the abort an in-flight response resolves
   * into `setStatus` on an unmounted tree. Same shape as `generate-wand.tsx`.
   */
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      inFlight.current?.abort();
    },
    []
  );

  function scheduleCheck(value: string) {
    if (timer.current) clearTimeout(timer.current);
    inFlight.current?.abort();

    const local = checkHandle(value);
    if (value === "") return setStatus({ kind: "idle" });
    // Syntax and reserved words are decided by the SAME schema the server uses,
    // so an obviously-bad handle never costs a round trip.
    if (!local.ok) {
      return setStatus({ kind: "unavailable", error: local.error, suggestions: [] });
    }

    setStatus({ kind: "checking" });
    timer.current = setTimeout(() => {
      const ctrl = new AbortController();
      inFlight.current = ctrl;
      apiGet(
        `/api/community/handle?handle=${encodeURIComponent(local.handle)}`,
        HandleAvailabilitySchema,
        { signal: ctrl.signal }
      )
        .then((res) => {
          setStatus(
            res.available
              ? { kind: "available" }
              : {
                  kind: "unavailable",
                  error: res.error ?? `@${local.handle} is taken.`,
                  suggestions: res.suggestions ?? [],
                }
          );
        })
        .catch((err: unknown) => {
          // An abort is us superseding our own request, not a failure.
          if (ctrl.signal.aborted) return;
          setStatus({
            kind: "uncheckable",
            error:
              err instanceof ApiError ? err.message : "Couldn't check availability right now.",
          });
        });
    }, CHECK_DEBOUNCE_MS);
  }

  function onHandleChange(value: string) {
    // Normalize as they type so what's shown is what gets claimed (the server
    // normalizes too — this is just so the URL preview never lies).
    const nextValue = normalizeHandle(value).slice(0, HANDLE_MAX);
    setHandle(nextValue);
    setError(null);
    scheduleCheck(nextValue);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    // Drop any queued/in-flight availability check: its answer is now worthless
    // (we're claiming this handle) and letting it land would flip `status` mid-claim.
    if (timer.current) clearTimeout(timer.current);
    inFlight.current?.abort();
    setBusy(true);
    try {
      await apiSend(
        "POST",
        "/api/community/handle",
        { handle, displayName: displayName.trim() === currentName.trim() ? undefined : displayName },
        HandleClaimedSchema
      );
      // Full navigation so the gate re-reads the session (the route expired the
      // cached copy) and stops redirecting back here.
      router.refresh();
      router.replace(next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Network error. Try again.");
      setBusy(false);
      // Move focus to the field that needs fixing. Without this a keyboard or
      // screen-reader user gets no cue that the submit failed: the banner appears
      // above the form, outside the tab position they were left in. The most
      // likely failure is a 409 (someone claimed it in the seconds since the
      // check), which is fixed by editing exactly this input.
      handleInput.current?.focus();
    }
  }

  // Enabled once the server says the handle is free — or once we know we CAN'T
  // ask (see `Status`): a handle is mandatory to leave /onboarding, so an
  // unreachable check must never be a dead end.
  const canSubmit = (status.kind === "available" || status.kind === "uncheckable") && !busy;

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      <div className="space-y-1.5">
        <Label htmlFor="handle">Handle</Label>
        <div className="relative">
          <span
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-base text-muted-foreground sm:text-sm"
          >
            @
          </span>
          <Input
            id="handle"
            name="handle"
            ref={handleInput}
            value={handle}
            onChange={(e) => onHandleChange(e.target.value)}
            placeholder="your_handle…"
            className="pl-7 pr-9"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={HANDLE_MAX}
            required
            aria-describedby="handle-status"
            aria-invalid={status.kind === "unavailable"}
          />
          <span className="absolute right-3 top-1/2 -translate-y-1/2">
            {status.kind === "checking" ? (
              <Loader2 aria-hidden className="h-4 w-4 animate-spin text-muted-foreground" />
            ) : null}
            {status.kind === "available" ? (
              <Check aria-hidden className="h-4 w-4 text-primary" />
            ) : null}
            {status.kind === "unavailable" ? (
              <X aria-hidden className="h-4 w-4 text-destructive" />
            ) : null}
          </span>
        </div>

        {/* One live region for every state, so a disabled Confirm button always has
            a spoken/visible reason next to the field. Rendered by an EXHAUSTIVE
            switch ending in assertNever (fragility rule 1): a chain of `kind ===`
            ternaries would render nothing at all for a state someone adds later. */}
        <div id="handle-status" aria-live="polite" className="space-y-1.5 text-xs">
          <StatusLine status={status} handle={handle} onPick={onHandleChange} />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <Label htmlFor="display-name">Display name</Label>
          <span className="text-xs text-muted-foreground">kept from your account</span>
        </div>
        <Input
          id="display-name"
          name="displayName"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          maxLength={DISPLAY_NAME_MAX}
          autoComplete="off"
        />
        <p className="text-xs text-muted-foreground">
          Spaces &amp; emoji allowed · change it any time in settings
        </p>
      </div>

      {/* Last, immediately above the CTA, so it can't scroll out of view before
          the tap (wireframe: "warning sits last so it's read before the tap"). */}
      <div className="flex items-start gap-2 rounded-lg border border-input bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
        <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-foreground" />
        <span>
          Choose carefully. Your{" "}
          <span className="font-medium text-foreground">@handle can never be changed</span>{" "}
          once set. Your display name isn&apos;t permanent — you can edit that whenever you like.
        </span>
      </div>

      <Button type="submit" className="w-full" disabled={!canSubmit}>
        {busy ? <ButtonSpinner label="Claiming…" /> : "Confirm handle"}
      </Button>
    </form>
  );
}
