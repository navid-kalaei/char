import Link from "next/link";
import { DiscordNudge } from "@/components/discord-nudge";
import { isConnectionFixable } from "@/lib/inference/upstream-error";
import type { ChatError } from "@/lib/chat/chat-message";

/**
 * The inference-error strip below the message list. Beyond the message, it offers
 * the one relevant next step per error class: top up, wait it out, fix the
 * connection, or (last resort) ask for help on Discord.
 */
export function ChatErrorBanner({ error }: { error: ChatError }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">
      <span>{error.message}</span>
      {error.code === "insufficient_credit" ? (
        <>
          <Link
            href="/settings/billing"
            className="font-medium underline underline-offset-2 hover:opacity-80"
          >
            Add funds →
          </Link>
          <Link
            href="/connection"
            className="font-medium underline underline-offset-2 hover:opacity-80"
          >
            Connect your own API key →
          </Link>
        </>
      ) : error.code === "rate_limited" ? (
        // Self-resolving (just wait) — the message says it; no link/nudge.
        null
      ) : isConnectionFixable(error.code) ? (
        <Link
          href="/connection"
          className="font-medium underline underline-offset-2 hover:opacity-80"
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
