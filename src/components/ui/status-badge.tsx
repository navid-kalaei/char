import { cn } from "@/lib/utils";

// The rounded-full status pill, hand-rolled in 15+ places with drifting
// border/text shades and spacing. One source: pick a semantic `variant` (color)
// + `size` (spacing). Extra positional classes (ml-auto, shrink-0, …) pass
// through `className`.

type Variant = "active" | "warning" | "error" | "info";
type Size = "xs" | "sm" | "md";

const VARIANT: Record<Variant, string> = {
  active: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
  error: "border-destructive/30 bg-destructive/10 text-destructive",
  info: "border-primary/20 bg-primary/10 text-primary",
};

const SIZE: Record<Size, string> = {
  xs: "px-1.5 py-px text-[10px]",
  sm: "px-2 py-0.5 text-xs",
  md: "px-2.5 py-0.5 text-sm",
};

export function StatusBadge({
  variant,
  size = "sm",
  dot = false,
  className,
  children,
}: {
  variant: Variant;
  size?: Size;
  /** Render a leading animated pulse dot (the "online/active" affordance). */
  dot?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border font-medium",
        VARIANT[variant],
        SIZE[size],
        className,
      )}
    >
      {dot ? <span className="h-2 w-2 animate-pulse rounded-full bg-success" /> : null}
      {children}
    </span>
  );
}
