import Link from "next/link";

/**
 * The pill filter chip the retention pack draws above every browse grid —
 * `/i`'s Top / New (§1a, §1c) and `/t/[tag]`'s All / Characters / Images
 * (§4a, §4c). Both are plain `<Link>`s carrying server state, so a filter
 * survives a reload and a shared URL and nothing hydrates.
 *
 * ONE component because the two surfaces must agree: the doc's `.chip` is a
 * bordered card-plane pill at rest and a BLUE TINT when active — not the solid
 * primary fill both pages had grown independently. A solid fill would also
 * spend the surface's one primary action on a sort control.
 */
/**
 * The chip's look, without the `<Link>`. My images filters CLIENT state (its
 * whole library is already in the browser — see `lib/images/arrange.ts`), so its
 * chips are `<button>`s; they still have to be the same pill, and one copied
 * class string is how two surfaces start disagreeing about what "active" looks
 * like.
 */
export function filterChipClass(active: boolean, dim = false): string {
  // h-8, not vertical padding: the height has to be a NUMBER other controls can
  // match (My images sets a `<select>` to the same 32px). Padding-derived height
  // is invisible to anything that isn't this exact font size.
  return active
    ? "inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full border border-primary/45 bg-primary/15 px-[11px] text-xs font-medium text-primary pointer-coarse:min-h-11 pointer-coarse:px-4"
    : `inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full border border-border bg-card px-[11px] text-xs text-foreground/85 transition-colors hover:bg-secondary hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-4 ${
        dim ? "opacity-45" : ""
      }`;
}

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
      data-attr="gallery:filter-chip"
      className={filterChipClass(active, dim)}
    >
      {children}
    </Link>
  );
}
