import Link from "next/link";
import { DiscordNudge } from "@/components/discord-nudge";
import { isConnectionFixable } from "@/lib/inference/upstream-error";
import type { ChatError } from "@/lib/chat/chat-message";
import { CONNECTION_PATH } from "@/lib/app-urls";
import { PRIVATE_MODEL_UNAVAILABLE_CODE } from "@/lib/chat/private-chat";

/**
 * The inference-error strip below the message list. Beyond the message, it offers
 * the one relevant next step per error class: top up, wait it out, fix the
 * connection, or (last resort) ask for help on Discord.
 */
export function ChatErrorBanner({
  error,
  onRetry,
  onChooseModel,
}: {
  /** Opens the model picker — offered for `model_unavailable_private` (the
   *  chosen model has no zero-retention provider, so a private chat can't use
   *  it); the picker greys such models out in a private chat. */
  onChooseModel?: () => void;
  error: ChatError;
  /** Regenerate the missing reply in place (shown when the thread ends on a
   * user turn). The message text itself is never lost. */
  onRetry?: () => void;
}) {
  return (
    <div className="mx-4 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
      <span>{error.message}</span>
      {/* Action links are blue (Nav Hi-Fi 4b): red stays on the failure itself,
          the way forward reads as a link — never a second red element. */}
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="font-medium text-primary underline-offset-2 hover:underline"
        >
          Try again
        </button>
      ) : null}
      {error.code === PRIVATE_MODEL_UNAVAILABLE_CODE ? (
        // Fixed from the picker, not Connection settings or Discord.
        onChooseModel ? (
          <button
            type="button"
            onClick={onChooseModel}
            className="font-medium text-primary underline-offset-2 hover:underline"
          >
            Choose a different model
          </button>
        ) : null
      ) : error.code === "insufficient_credit" ? (
        <>
          <Link
            href="/settings/billing"
            className="font-medium text-primary underline-offset-2 hover:underline"
          >
            Add funds →
          </Link>
          <Link
            href={CONNECTION_PATH}
            className="font-medium text-primary underline-offset-2 hover:underline"
          >
            Connect your own API key →
          </Link>
        </>
      ) : error.code === "rate_limited" ? (
        // Self-resolving (just wait) — the message says it; no link/nudge.
        null
      ) : isConnectionFixable(error.code) ? (
        <Link
          href={CONNECTION_PATH}
          className="font-medium text-primary underline-offset-2 hover:underline"
        >
          Check Connection settings →
        </Link>
      ) : (
        // One ask per screen: Discord help only when there's no self-serve fix
        // to point at instead.
        <DiscordNudge context="error" variant="link" />
      )}
    </div>
  );
}
