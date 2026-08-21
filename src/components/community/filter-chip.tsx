import Link from "next/link";

/**
 * The pill filter chip the retention pack draws above every browse grid —
 * `/gallery`'s Top / New (§1a, §1c) and `/t/[tag]`'s All / Characters / Images
 * (§4a, §4c). Both are plain `<Link>`s carrying server state, so a filter
 * survives a reload and a shared URL and nothing hydrates.
 *
 * ONE component because the two surfaces must agree: the doc's `.chip` is a
 * bordered card-plane pill at rest and a BLUE TINT when active — not the solid
 * primary fill both pages had grown independently. A solid fill would also
 * spend the surface's one primary action on a sort control.
 */
export function FilterChip({
  href,
  active,
  /** §4b: a segment with nothing behind it dims rather than lying — and stays
   *  clickable, so its own honest empty state is reachable. */
  dim = false,
  children,
}: {
  href: string;
  active: boolean;
  dim?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "true" : undefined}
      className={
        active
          ? "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-primary/45 bg-primary/15 px-[11px] py-[5px] text-xs font-medium text-primary pointer-coarse:min-h-11 pointer-coarse:px-4"
          : `inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-border bg-card px-[11px] py-[5px] text-xs text-foreground/85 transition-colors hover:bg-secondary hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-4 ${
              dim ? "opacity-45" : ""
            }`
      }
    >
      {children}
    </Link>
  );
}
