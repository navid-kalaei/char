"use client";

// shadcn Popover on Base UI's Popover, trimmed to what the app uses. There is
// no Anchor part: a popover that is not hung off its trigger passes the element
// (or a ref to it) as `anchor` on `PopoverContent`.

import * as React from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useDialogLayer } from "@/lib/hooks/dialog-stack";
import { cn } from "@/lib/utils";

const noop = () => {};

function Popover({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: PopoverPrimitive.Root.Props) {
  // Top dialog-stack layer while open — see ui/dropdown-menu.
  const [inner, setInner] = React.useState(defaultOpen);
  useDialogLayer(open ?? inner, { onEscape: noop });
  return (
    <PopoverPrimitive.Root
      data-slot="popover"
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

function PopoverTrigger(props: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverContent({
  className,
  align = "center",
  side = "bottom",
  sideOffset = 4,
  anchor,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<PopoverPrimitive.Positioner.Props, "align" | "side" | "sideOffset" | "anchor">) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        className="z-dialog"
        align={align}
        side={side}
        sideOffset={sideOffset}
        anchor={anchor}
      >
        {/* `bg-card`, like ui/dropdown-menu: this app defines no `--color-popover`
            token, so shadcn's default `bg-popover` was a no-op and a popover
            that did not pass its own background rendered see-through. */}
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            "w-72 origin-(--transform-origin) rounded-md border bg-card p-4 text-card-foreground shadow-md outline-hidden data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
            className
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

export { Popover, PopoverTrigger, PopoverContent };
