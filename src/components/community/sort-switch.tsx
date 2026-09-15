import Link from "next/link";

/**
 * The segmented Top / Most viewed / New control the hi-fi pack draws above every
 * shelf (character page §01, persona page §02, comments §05, profile §03). A
 * server-state control: each option is a plain <Link>, so the sort survives a
 * reload and a shared URL, and nothing hydrates. The links REPLACE: a sort is a
 * view state, not a destination — pushing made Back (and the Discover sheet's
 * Escape, which is `router.back()`) step through every sort first (overlay
 * audit F8).
 *
 * Lives here rather than beside one page because four surfaces now draw it — the
 * second mount is what turned a local helper into a primitive.
 *
 * There used to be a second, BUTTON variant for "a control over a list the
 * client already holds in full" — the profile tabs, its only caller. The profile
 * sort is `?sort=` now (its order was already URL-serialized: a tapped image
 * carries it in `origin`), so that arm had no callers left and is gone. A future
 * client-side sort adds it back; a dead union arm is flexibility nobody asked
 * for, and it made "neither prop" the compiler's problem rather than a
 * non-question.
 */
export function SortSwitch<S extends string>({
  ariaLabel,
  options,
  labels,
  current,
  hrefFor,
}: {
  ariaLabel: string;
  options: readonly S[];
  labels: Record<S, string>;
  current: S;
  hrefFor: (s: S) => string;
}) {
  return (
    <div
      className="ml-auto flex items-center gap-0.5 rounded-lg border border-border/70 bg-card p-0.5"
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((s) => (
        <Link
          key={s}
          href={hrefFor(s)}
          replace
          scroll={false}
          aria-current={s === current ? "true" : undefined}
          data-attr={`gallery:sort:${s}`}
          className={
            s === current
              ? "flex items-center rounded-md bg-accent px-3 py-1 text-[11.5px] font-medium text-foreground transition-colors pointer-coarse:min-h-11"
              : "flex items-center rounded-md px-3 py-1 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11"
          }
        >
          {labels[s]}
        </Link>
      ))}
    </div>
  );
}
