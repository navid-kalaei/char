"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, X } from "lucide-react";
import { ApiError, apiGet, apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ButtonSpinner, ErrorBanner } from "@/components/auth/auth-ui";
import { assertNever, cn } from "@/lib/utils";
import { COMMUNITY_HANDLE_API, handleAvailabilityApi } from "@/lib/api-urls";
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
 * The field's own colour per state (§01 "every inline state"): green = valid and
 * available, red = taken or malformed, blue = the check in flight. A Record over
 * `Status["kind"]` rather than a ternary chain, so a new state is a compile error
 * here too — the same reason StatusLine switches exhaustively.
 */
const FIELD_TONE: Record<Status["kind"], string> = {
  idle: "border-input",
  checking: "border-primary/50",
  available: "border-success/60 shadow-[0_0_0_3px_hsl(var(--success)/0.1)]",
  unavailable: "border-destructive/50",
  // Nothing is known to be wrong with the handle — we just couldn't ask.
  uncheckable: "border-input",
};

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
      // GREEN, never the primary blue: §Color semantics reserves green for
      // valid/available and blue for the one primary action on the surface.
      return (
        <>
          <p className="font-medium text-success">{`✓ @${handle} is available`}</p>
          <p className="text-muted-foreground">
            → your profile will live at <span className="text-foreground">/u/{handle}</span>
          </p>
        </>
      );
    case "unavailable":
      return (
        <>
          <p className="font-medium text-destructive">{`✕ ${status.error}`}</p>
          {status.suggestions.length > 0 ? (
            <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
              try
              {status.suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onPick(s)}
                  className="rounded-full border border-border bg-card px-2.5 py-0.5 font-mono text-primary transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background pointer-coarse:min-h-11"
                >
                  {`@${s}`}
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
          {status.error} You can still confirm — we’ll tell you if it’s gone.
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
        handleAvailabilityApi(local.handle),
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
        COMMUNITY_HANDLE_API,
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
        <Label htmlFor="handle" className="text-[10px] uppercase tracking-[0.08em]">
          Handle
        </Label>
        {/* §01: ONE bordered field holding the @ prefix, the mono value and the
            status glyph — the border itself carries the state colour. */}
        <div
          className={cn(
            "flex items-center rounded-9 border bg-background transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background",
            FIELD_TONE[status.kind]
          )}
        >
          <span aria-hidden className="pl-3 pr-1 font-mono text-base text-muted-foreground sm:text-sm">
            @
          </span>
          <Input
            id="handle"
            name="handle"
            ref={handleInput}
            value={handle}
            onChange={(e) => onHandleChange(e.target.value)}
            placeholder="your_handle…"
            className="h-11 flex-1 rounded-none border-0 bg-transparent px-0 font-mono focus-visible:ring-0 focus-visible:ring-offset-0"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={HANDLE_MAX}
            required
            aria-describedby="handle-status"
            aria-invalid={status.kind === "unavailable"}
          />
          <span className="flex w-10 shrink-0 items-center justify-center">
            {status.kind === "checking" ? (
              <Loader2 aria-hidden className="h-4 w-4 animate-spin text-primary" />
            ) : null}
            {status.kind === "available" ? (
              <span
                aria-hidden
                className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-success/20"
              >
                <Check className="h-3 w-3 text-success" />
              </span>
            ) : null}
            {status.kind === "unavailable" ? (
              <span
                aria-hidden
                className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-destructive/15"
              >
                <X className="h-3 w-3 text-destructive" />
              </span>
            ) : null}
          </span>
        </div>

        {/* One live region for every state, so a disabled Confirm button always has
            a spoken/visible reason next to the field. Rendered by an EXHAUSTIVE
            switch ending in assertNever (fragility rule 1): a chain of `kind ===`
            ternaries would render nothing at all for a state someone adds later.
            The rules sit alongside it (§01's right-aligned hint) so they stay on
            screen once the idle line has been replaced by a verdict. */}
        <div className="flex items-start justify-between gap-3">
          <div id="handle-status" aria-live="polite" className="min-w-0 flex-1 space-y-1.5 text-xs">
            <StatusLine status={status} handle={handle} onPick={onHandleChange} />
          </div>
          {status.kind === "idle" ? null : (
            <span className="shrink-0 pt-px font-mono text-[10px] text-muted-foreground/70">
              {`${HANDLE_MIN}–${HANDLE_MAX} · a–z 0–9 _`}
            </span>
          )}
        </div>
      </div>

      <div className="space-y-1.5 border-t pt-4">
        <div className="flex items-center gap-2">
          <Label htmlFor="display-name" className="text-[10px] uppercase tracking-[0.08em]">
            Display name
          </Label>
          <span className="rounded border border-border px-1.5 py-px text-[9.5px] text-muted-foreground">
            kept from your account
          </span>
        </div>
        <Input
          id="display-name"
          name="displayName"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          maxLength={DISPLAY_NAME_MAX}
          autoComplete="off"
          autoCapitalize="words"
          className="h-11 rounded-9"
        />
        <p className="text-xs text-muted-foreground">
          Spaces & emoji allowed · change it any time in settings
        </p>
      </div>

      {/* Last, immediately above the CTA, so it can't scroll out of view before
          the tap (wireframe: "warning sits last so it's read before the tap").
          Amber, and wearing the same "!" mark as every other permanence surface
          (README §Color semantics: amber = irreversibility). */}
      <div className="flex items-start gap-2.5 rounded-md border border-warning/35 bg-warning/[0.07] px-3 py-3 text-xs leading-relaxed text-foreground/85">
        <span
          aria-hidden
          className="flex size-5.5 shrink-0 items-center justify-center rounded-md border border-warning/40 bg-warning/15 text-xs font-semibold text-warning"
        >
          !
        </span>
        <span>
          Choose carefully. Your{" "}
          <span className="font-semibold text-foreground">@handle can never be changed</span>{" "}
          once set. Your display name isn’t permanent — you can edit that whenever you like.
        </span>
      </div>

      <Button type="submit" className="h-11 w-full rounded-9 text-[13px]" disabled={!canSubmit}>
        {busy ? <ButtonSpinner label="Claiming…" /> : "Confirm handle"}
      </Button>
    </form>
  );
}
