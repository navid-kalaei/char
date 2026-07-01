"use client";

import { useEffect, useState } from "react";
import { Brain } from "lucide-react";

// Desktop "Remember this" — when the user selects text inside a reply, float a
// capture button at the selection. A pure enhancement: it never blocks anything,
// and touch devices use the per-message "Remember" action instead (the parent
// only mounts this for fine pointers).

interface Props {
  /** The chat message scroll container — selections outside it are ignored. */
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onRemember: (text: string) => void;
}

export function MemorySelectionToolbar({ scrollRef, onRemember }: Props) {
  const [sel, setSel] = useState<{ x: number; y: number; text: string } | null>(null);

  useEffect(() => {
    function update() {
      const s = window.getSelection();
      if (!s || s.isCollapsed || s.rangeCount === 0) {
        setSel(null);
        return;
      }
      const text = s.toString().trim();
      if (text.length < 2) {
        setSel(null);
        return;
      }
      const range = s.getRangeAt(0);
      const container = scrollRef.current;
      if (container && !container.contains(range.commonAncestorContainer)) {
        setSel(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        setSel(null);
        return;
      }
      setSel({ x: rect.left + rect.width / 2, y: rect.top, text });
    }
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, [scrollRef]);

  // Scrolling the transcript invalidates the anchored position — hide.
  useEffect(() => {
    const c = scrollRef.current;
    if (!c) return;
    const hide = () => setSel(null);
    c.addEventListener("scroll", hide);
    return () => c.removeEventListener("scroll", hide);
  }, [scrollRef]);

  if (!sel) return null;
  return (
    <button
      type="button"
      // Don't let the click collapse the selection before we read it.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        onRemember(sel.text);
        window.getSelection()?.removeAllRanges();
        setSel(null);
      }}
      style={{ left: sel.x, top: sel.y - 6 }}
      className="fixed z-50 flex -translate-x-1/2 -translate-y-full items-center gap-1 rounded-full border bg-card px-2.5 py-1 text-xs font-medium shadow-md transition-colors hover:bg-muted"
    >
      <Brain className="h-3.5 w-3.5" />
      {"Remember this"}
    </button>
  );
}
