"use client";

// Looking at your images IS seeing them: clears the sidebar's unseen dot, keyed
// to the newest image so a render that finishes WHILE you look stays unseen.
// Mounted by the My images grid and by the private viewer (`/images/<ref>` —
// the sidebar's "Your latest" thumbs land there, so it has to clear the dot too).

import { useEffect } from "react";
import { markImagesSeen } from "@/lib/images/unseen";

export function MarkImagesSeen({ at }: { at: number }) {
  useEffect(() => {
    if (at > 0) markImagesSeen(at);
  }, [at]);
  return null;
}
