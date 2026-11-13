"use client";

// The private room's own states, rendered in place of (or beside) the
// transcript. None of these holds chat text: the placeholders are static copy,
// and the room's transcript container already carries ph-no-capture.

import { PrivateLockPanel } from "@/components/private-chat/lock-panel";
import type { PrivatePhase } from "@/lib/private-chat/use-private-chat";
import { UNDECRYPTABLE_TEXT } from "@/lib/private-chat/use-private-chat";
import { assertNever, cn } from "@/lib/utils";

/** The message area while a private chat is not readable yet: a neutral
 *  skeleton (key status unknown, or decrypting — no flash of the lock panel),
 *  the lock panel (locked: the page's own state, not a dialog), or the one
 *  failure no retry fixes (the chat's key is not this passphrase's). */
export function PrivateRoomGate({ phase }: { phase: Exclude<PrivatePhase, "ready"> }) {
  switch (phase) {
    case "locked":
      return <PrivateLockPanel />;
    case "key_failed":
      return (
        <p role="alert" data-testid="private-key-failed" className="py-10 text-center text-sm text-muted-foreground">
          This private chat couldn’t be opened: its key doesn’t match your private-chat passphrase.
        </p>
      );
    case "unknown":
    case "unlocked":
    case "decrypting":
      return (
        <div role="status" aria-busy data-testid="private-skeleton" className="space-y-4">
          <span className="sr-only">Opening your private chat…</span>
          {SKELETON_ROWS.map((w, i) => (
            <div
              key={i}
              aria-hidden
              className={cn("h-12 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none", w)}
            />
          ))}
        </div>
      );
    default:
      return assertNever(phase);
  }
}

const SKELETON_ROWS = ["w-4/5", "ml-auto w-1/2", "w-3/4"];

/** A message that did not decrypt, in its place: never its ciphertext. */
export function UndecryptableRow({ role }: { role: string }) {
  return (
    <p
      data-testid="undecryptable-message"
      className={cn(
        "w-fit max-w-full rounded-2xl border border-dashed px-3.5 py-2 text-xs italic text-muted-foreground",
        role === "user" && "ml-auto",
      )}
    >
      {UNDECRYPTABLE_TEXT}
    </p>
  );
}

/** Beside a message whose write failed: it is on screen but not stored. The
 *  button re-attempts the SAVE only (never the model). */
export function UnsavedMarker({ busy, error, onRetry }: { busy: boolean; error: string | null; onRetry: () => void }) {
  return (
    <div data-testid="unsaved-marker" className="flex flex-wrap items-center gap-x-2 text-xs text-destructive">
      <span role="status">Not saved.</span>
      <button
        type="button"
        onClick={onRetry}
        disabled={busy}
        className="font-medium underline-offset-2 hover:underline disabled:opacity-50 pointer-coarse:min-h-11"
      >
        {busy ? "Saving…" : "Retry"}
      </button>
      {error ? <span className="text-muted-foreground">{error}</span> : null}
    </div>
  );
}
