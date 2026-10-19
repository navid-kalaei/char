"use client";

// The ONE character tile of the studio home: circle avatar, name, one meta
// line. The cast row, the community shelf, and BOTH "view all" modals render
// it, so a "view all" reads as the row it expands, continued — never a second
// shape (the community modal used to switch to portrait cards, the roster to
// rows). A link when it navigates, a button when it acts (community pick =
// clone first).

import Link from "next/link";
import { cn } from "@/lib/utils";
import { avatarSized } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";

const TILE =
  "flex flex-col items-center gap-1.5 rounded-xl border bg-card px-2 pb-3 pt-4 text-center transition-colors hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

export function StudioTile({
  avatarPath,
  name,
  meta,
  href,
  onClick,
  disabled,
  busy,
  className,
}: {
  avatarPath: string;
  name: string;
  meta: string;
  /** Navigates (a Link). */
  href?: string;
  /** Acts (a button) — used when `href` is absent. */
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
}) {
  const body = (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- authorizing/public avatar routes */}
      <img
        src={avatarSized(avatarPath, AVATAR_PEEK_WIDTH)}
        alt=""
        loading="lazy"
        className="h-13 w-13 flex-none rounded-full border object-cover"
      />
      <span className="max-w-full truncate text-sm font-semibold">{name}</span>
      <span className="max-w-full truncate text-xs text-muted-foreground">{meta}</span>
    </>
  );
  if (href) {
    return (
      // No eager prefetch: a prefetched RSC payload can race the room's
      // server-side free-grant claim / opener generation on the FIRST-EVER
      // click into studio and briefly show stale copy.
      <Link href={href} prefetch={false} className={cn(TILE, className)}>
        {body}
      </Link>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-busy={busy}
      className={cn(TILE, disabled && !busy && "opacity-50", className)}
    >
      {body}
    </button>
  );
}
