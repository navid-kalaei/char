import Link from "next/link";

/**
 * The segmented Top / Most viewed / New control the hi-fi pack draws above every
 * shelf (character page §01, persona page §02, comments §05). A server-state
 * control: each option is a plain <Link>, so the sort survives a reload and a
 * shared URL, and nothing hydrates.
 *
 * Lives here rather than beside one page because two surfaces now draw it — the
 * second mount is what turned a local helper into a primitive.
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
          scroll={false}
          aria-current={s === current ? "true" : undefined}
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
