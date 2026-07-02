import Link from "next/link";

/**
 * Proactive, non-blocking notice on a fresh chat when the user is on the
 * managed connection with no usable BYOK connection and insufficient credit
 * for even a minimal turn. Advisory (amber), unlike the reactive
 * ChatErrorBanner (destructive/red) it never replaces — same placement/CTA
 * convention, distinct color so the two are never confused.
 */
export function ChatCreditNotice({ characterName }: { characterName: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
      <span>Add credit or connect your own API key to chat with {characterName}.</span>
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
    </div>
  );
}
