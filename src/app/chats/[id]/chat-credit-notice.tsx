import Link from "next/link";
import { CONNECTION_PATH } from "@/lib/app-urls";

/**
 * Proactive, non-blocking notice on a fresh chat when the user is on the
 * managed connection with no usable BYOK connection and insufficient credit
 * for even a minimal turn. Advisory (warm amber), unlike the reactive
 * ChatErrorBanner (destructive/red) it never replaces — same placement/CTA
 * convention, distinct color so the two are never confused.
 */
export function ChatCreditNotice({ characterName }: { characterName: string }) {
  return (
    <div className="mx-4 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-xs text-warning">
      <span>
        {characterName} is waiting for you — add credit or connect your own API
        key to continue the story.
      </span>
      <Link
        href={CONNECTION_PATH}
        className="font-medium text-primary underline-offset-2 hover:underline"
      >
        Add API key
      </Link>
      <Link
        href="/settings/billing"
        className="font-medium text-primary underline-offset-2 hover:underline"
      >
        Top up
      </Link>
    </div>
  );
}
