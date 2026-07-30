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
/**
 * Either a LINK switch (server sort — the default, and what a shareable URL
 * needs) or a BUTTON switch, for a control over a list the client already holds
 * in full (the profile tabs: all four panels are in the SSR HTML, so reordering
 * one is an array sort, not a request). A union rather than two optional props,
 * so "neither" can't compile.
 */
type SortSwitchProps<S extends string> = {
  ariaLabel: string;
  options: readonly S[];
  labels: Record<S, string>;
  current: S;
} & (
  | { hrefFor: (s: S) => string; onSelect?: never }
  | { onSelect: (s: S) => void; hrefFor?: never }
);

export function SortSwitch<S extends string>({
  ariaLabel,
  options,
  labels,
  current,
  hrefFor,
  onSelect,
}: SortSwitchProps<S>) {
  return (
    <div
      className="ml-auto flex items-center gap-0.5 rounded-lg border border-border/70 bg-card p-0.5"
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((s) => {
        const className =
          s === current
            ? "flex items-center rounded-md bg-accent px-3 py-1 text-[11.5px] font-medium text-foreground transition-colors pointer-coarse:min-h-11"
            : "flex items-center rounded-md px-3 py-1 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11";
        const current_ = s === current ? "true" : undefined;
        return hrefFor ? (
          <Link key={s} href={hrefFor(s)} scroll={false} aria-current={current_} className={className}>
            {labels[s]}
          </Link>
        ) : (
          <button
            key={s}
            type="button"
            onClick={() => onSelect?.(s)}
            aria-current={current_}
            className={className}
          >
            {labels[s]}
          </button>
        );
      })}
    </div>
  );
}
