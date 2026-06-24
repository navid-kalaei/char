"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

interface ImageLightboxProps {
  src: string;
  alt: string;
  open: boolean;
  onClose: () => void;
  /** Optional caption shown beneath the image (e.g. the character name). */
  caption?: string;
}

/**
 * Full-size image viewer rendered in a portal on top of everything. The image
 * is shown with `object-contain` so the entire, uncropped artwork is visible.
 * Closes on Escape, on backdrop click, or via the close button.
 */
export function ImageLightbox({ src, alt, open, onClose, caption }: ImageLightboxProps) {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    // Lock background scroll while the viewer is open.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!mounted || !open) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={caption ? `${caption} — full image` : "Full image"}
      onClick={onClose}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 p-4 backdrop-blur-xs animate-in fade-in duration-150 sm:p-8"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="absolute right-4 top-4 flex size-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white/70"
      >
        <X className="size-5" />
      </button>
      <figure
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-full max-w-full flex-col items-center gap-3"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={alt}
          className="max-h-[82vh] w-auto max-w-full rounded-lg object-contain shadow-2xl ring-1 ring-white/10 animate-in zoom-in-95 duration-150"
        />
        {caption ? (
          <figcaption className="text-sm font-medium text-white/90">
            {caption}
          </figcaption>
        ) : null}
      </figure>
    </div>,
    document.body
  );
}

interface ZoomButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  className?: string;
}

/**
 * Small "expand" affordance for overlaying on a thumbnail. Stops propagation so
 * it never triggers an enclosing link/card click.
 */
export const ZoomButton = React.forwardRef<HTMLButtonElement, ZoomButtonProps>(
  ({ className, onClick, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      aria-label="View full image"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick?.(e);
      }}
      className={cn(
        "flex items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-xs transition-colors hover:bg-black/75 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white/70",
        className
      )}
      {...props}
    />
  )
);
ZoomButton.displayName = "ZoomButton";
