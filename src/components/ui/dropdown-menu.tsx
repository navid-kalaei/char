"use client";

// shadcn DropdownMenu on Base UI's Menu, trimmed to what the app uses. The ONE
// menu/popover primitive for the chat room header (⋯ menu, history, persona) —
// audit A2: Escape, outside-click, focus containment, roving arrow-key focus and
// typeahead come from the primitive, identically everywhere, instead of three
// hand-rolled `fixed inset-0` backdrops.
// Tokens: the app has no `--popover`, so the surface is `card`.
//
// Base UI idioms (this was Radix until 2026-10): compose a custom element with
// `render={<IconButton … />}` (no `asChild`); an item acts through `onClick`,
// and stays open with `closeOnClick={false}`; a link row is
// `DropdownMenuLinkItem`; a label lives inside a `DropdownMenuGroup`.

import * as React from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { Check } from "lucide-react";
import { useDialogLayer } from "@/lib/hooks/dialog-stack";
import { cn } from "@/lib/utils";

const noop = () => {};

function DropdownMenu({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: MenuPrimitive.Root.Props) {
  // An open menu is the top dialog-stack layer, so an Escape meant for it never
  // also closes the dialog it sits in. The menu closes itself (Base UI); the
  // layer only claims the key — no reliance on listener order (rule 17).
  const [inner, setInner] = React.useState(defaultOpen);
  useDialogLayer(open ?? inner, { onEscape: noop });
  return (
    <MenuPrimitive.Root
      data-slot="dropdown-menu"
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next, details) => {
        setInner(next);
        onOpenChange?.(next, details);
      }}
      {...props}
    />
  );
}

function DropdownMenuTrigger(props: MenuPrimitive.Trigger.Props) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenuContent({
  className,
  align = "start",
  side = "bottom",
  sideOffset = 4,
  collisionPadding = 8,
  ...props
}: MenuPrimitive.Popup.Props &
  Pick<MenuPrimitive.Positioner.Props, "align" | "side" | "sideOffset" | "collisionPadding">) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        className="z-dialog outline-hidden"
        align={align}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={cn(
            "max-h-(--available-height) min-w-[8rem] origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border bg-card p-1.5 text-sm text-card-foreground shadow-lg outline-hidden data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
            className
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

function DropdownMenuGroup(props: MenuPrimitive.Group.Props) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

// 44px rows on touch (pointer-coarse), compact on a mouse.
const ITEM =
  "relative flex min-h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left outline-hidden select-none pointer-coarse:min-h-11 focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0";

function DropdownMenuItem({
  className,
  variant = "default",
  ...props
}: MenuPrimitive.Item.Props & {
  variant?: "default" | "destructive";
}) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-variant={variant}
      className={cn(ITEM, className)}
      {...props}
    />
  );
}

/** A row that IS a link: `render={<Link href=… />}`. Closes the menu on click,
 *  like any other row. */
function DropdownMenuLinkItem({
  className,
  closeOnClick = true,
  ...props
}: MenuPrimitive.LinkItem.Props) {
  return (
    <MenuPrimitive.LinkItem
      data-slot="dropdown-menu-item"
      closeOnClick={closeOnClick}
      className={cn(ITEM, className)}
      {...props}
    />
  );
}

function DropdownMenuRadioGroup(props: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

/** A `menuitemradio` row: the check sits in a fixed leading column so a row's
 *  text never shifts when it becomes the chosen one. Choosing closes the menu. */
function DropdownMenuRadioItem({
  className,
  children,
  closeOnClick = true,
  ...props
}: MenuPrimitive.RadioItem.Props) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      closeOnClick={closeOnClick}
      className={cn(
        "relative flex min-h-9 cursor-default items-start gap-2.5 rounded-lg py-1.5 pr-2.5 pl-8 text-left outline-hidden select-none pointer-coarse:min-h-11 focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className
      )}
      {...props}
    >
      <span className="absolute top-2 left-2.5 flex size-4 items-center justify-center">
        <MenuPrimitive.RadioItemIndicator>
          <Check className="size-4" aria-hidden />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

/** Must sit inside a `DropdownMenuGroup` (it labels that group). */
function DropdownMenuLabel({ className, ...props }: MenuPrimitive.GroupLabel.Props) {
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      className={cn(
        "px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase",
        className
      )}
      {...props}
    />
  );
}

function DropdownMenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1.5 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
};
