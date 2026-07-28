import Link from "next/link";
import { tagUrl } from "@/lib/community/urls";
import { cn } from "@/lib/utils";

/**
 * A tag chip that NAVIGATES — the one tag affordance on the platform (slice 6c).
 *
 * Every surface that shows a tag renders this: the character page hero, the
 * Discover peek sheet, the tag page's own related-tags row. Before 6c each
 * spelled its own `<span>` and the character page carried a "clickable tag
 * browse is /t/[tag], slice 6" note — one chip is what stops three of them from
 * drifting on shape, and `tagUrl` normalizes the spelling so every doorway to a
 * tag lands on the SAME page (rule 3).
 *
 * No `"use client"`: it holds no state, so it renders inside a server page and
 * inside a client dialog alike.
 */
export function TagChip({ tag, className }: { tag: string; className?: string }) {
  return (
    <Link
      href={tagUrl(tag)}
      className={cn(
        "inline-block rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium leading-5 text-primary transition-colors hover:bg-primary/20",
        className,
      )}
    >
      {tag}
    </Link>
  );
}
