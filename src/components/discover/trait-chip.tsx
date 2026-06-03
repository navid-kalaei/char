"use client";

import { cn } from "@/lib/utils";
import { useDiscoverFilter } from "./discover-filter-context";

const BASE = "rounded-full border font-medium text-primary transition-colors";
const SIZES = {
  sm: "px-2 py-0.5 text-[11px] leading-4",
  md: "px-2.5 py-0.5 text-[11px] leading-5",
} as const;

/**
 * A trait/tag keyword chip. Inside a <DiscoverBrowser> it's a button that filters
 * the catalog to "everything like this" — the discovery rabbit hole (§4). Cards
 * wrap their poster in a Link, so the chip lives outside that Link and still
 * preventDefault/stopPropagation as a belt-and-braces guard against navigating.
 */
export function TraitChip({
  label,
  size = "sm",
}: {
  label: string;
  size?: keyof typeof SIZES;
}) {
  const filter = useDiscoverFilter();

  if (!filter) {
    return (
      <span className={cn(BASE, SIZES[size], "border-primary/20 bg-primary/10")}>
        {label}
      </span>
    );
  }

  const active = filter.activeTag?.toLowerCase() === label.toLowerCase();
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        filter.toggleTag(label);
      }}
      className={cn(
        BASE,
        SIZES[size],
        active
          ? "border-primary/60 bg-primary/25"
          : "border-primary/20 bg-primary/10 hover:border-primary/50 hover:bg-primary/20"
      )}
    >
      {label}
    </button>
  );
}
