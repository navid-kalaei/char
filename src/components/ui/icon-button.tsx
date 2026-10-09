import { cn } from "@/lib/utils";

// The square icon button, hand-rolled as the `ACTION_BTN` constant (chat) and as
// a byte-identical "glass" overlay in two discover components. One source: pick
// a `variant`. Forwards all native button props; the icon is the child.
//
//   <IconButton variant="muted" aria-label="Edit" onClick={…}><Pencil /></IconButton>

type Variant = "muted" | "glass" | "header" | "scrim";

const BASE =
  "flex items-center justify-center disabled:pointer-events-none disabled:opacity-40";

// The chat room's header controls (persona, gallery, memory, zen, ⋯, + new
// chat): ONE size on both surfaces so the row reads as one vocabulary (audit H4).
// `relative` so a count badge / status dot can anchor to the corner.
const CHROME =
  "relative h-9 w-9 shrink-0 pointer-coarse:h-11 pointer-coarse:w-11 transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

const VARIANT: Record<Variant, string> = {
  // Desktop chat header: muted until hovered.
  header: `${CHROME} rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground`,
  // Mobile art-header scrim: foreground over the art, a translucent hover wash.
  // 20px glyphs (beats a call site's h-4): a phone top bar's icon is ~half its
  // target (Material 24-in-48); 16px in 44px read as sparse, tiny icons (M-20).
  scrim: `${CHROME} rounded-full text-foreground hover:bg-background/40 [&_svg]:size-5`,
  // The chat message-row action button (32px, 40px on coarse pointers).
  muted:
    "h-8 w-8 pointer-coarse:h-10 pointer-coarse:w-10 rounded-md transition-colors hover:bg-muted hover:text-foreground",
  // The translucent overlay button on discover cards.
  glass:
    "h-8 w-8 rounded-full bg-black/55 text-white opacity-80 backdrop-blur-xs transition-all hover:bg-black/80 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white/70",
};

/** The same look for a non-button element (a `<Link>` that must sit in an
 *  icon-button row). */
export function iconButtonClass(variant: Variant = "muted"): string {
  return cn(BASE, VARIANT[variant]);
}

export function IconButton({
  variant = "muted",
  className,
  type = "button",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type={type} className={cn(iconButtonClass(variant), className)} {...props} />;
}
