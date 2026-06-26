"use client";

// The chat message-list scroll behaviour: keep the view pinned to the newest
// message as turns stream in, but never yank a reader back down when they've
// scrolled up to re-read. Lifted out of ChatPanel; the panel attaches `scrollRef`
// to its scroll container, wires `onScroll`, and shows a jump button on `atBottom`.

import { useEffect, useRef, useState } from "react";

export function useChatScroll({
  messages,
  pending,
  chatId,
}: {
  /** The message list — a change triggers the auto-scroll. */
  messages: unknown[];
  /** Whether a reply is streaming — also re-triggers auto-scroll as it grows. */
  pending: boolean;
  /** Active chat id — switching it resets the first-render latch. */
  chatId: string;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hasScrolledOnce = useRef(false);
  // Whether the list is pinned to the bottom. Drives the auto-scroll (don't yank
  // a reader back down mid-stream) and the jump-to-latest button. The ref mirrors
  // state so the scroll effect reads the live value without re-running on flips.
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const v = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottomRef.current = v;
    setAtBottom(v);
  }

  function jumpToLatest() {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    atBottomRef.current = true;
    setAtBottom(true);
  }

  /** Re-pin to the bottom (e.g. when the user sends, to follow their own turn). */
  function pinToBottom() {
    atBottomRef.current = true;
    setAtBottom(true);
  }

  // Reset the first-render latch on chat switch — declared BEFORE the auto-scroll
  // effect so the fresh chat scrolls instantly ("auto") rather than smooth.
  useEffect(() => {
    hasScrolledOnce.current = false;
  }, [chatId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Don't drag a reader back down if they've scrolled up (e.g. re-reading
    // while a reply streams in). The first render always pins to the bottom.
    if (hasScrolledOnce.current && !atBottomRef.current) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: hasScrolledOnce.current ? "smooth" : "auto",
    });
    hasScrolledOnce.current = true;
  }, [messages, pending]);

  return { scrollRef, atBottom, onScroll, jumpToLatest, pinToBottom };
}
