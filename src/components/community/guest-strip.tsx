import Link from "next/link";

/**
 * The character page's guest strip (§03) — a REASON to sign in, not a status
 * line (overlay audit F7). Page presentation only: inside the Discover sheet
 * "the page" is the wrong noun, the guest sidebar already offers Sign in, and
 * every gated action in the sheet carries its own in-place sign-in prompt.
 */
export function GuestStrip({
  signedIn,
  overlay,
  returnTo,
}: {
  signedIn: boolean;
  overlay: boolean;
  returnTo: string;
}) {
  if (signedIn || overlay) return null;
  return (
    <div className="-mx-4 -mt-4 mb-4 flex items-center gap-3 border-b border-primary/25 bg-primary/10 px-4 py-2.5 sm:mx-0 sm:mt-0 sm:mb-6 sm:rounded-xl sm:border lg:mx-0">
      <p className="flex-1 text-xs text-foreground/85">Sign in to chat, react and comment.</p>
      {/* A quiet LINK, not a filled button — owner ruling on open question 16:
          with the guest sidebar's Sign in and the blue Start chat on the same
          screen, this strip must not be a third primary. */}
      <Link
        href={`/login?next=${encodeURIComponent(returnTo)}`}
        className="text-xs font-semibold text-primary underline underline-offset-2 transition-colors hover:text-primary/80"
      >
        Sign in
      </Link>
    </div>
  );
}
