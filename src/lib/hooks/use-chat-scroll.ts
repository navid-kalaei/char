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
  // Chat-header collapse, browser-chrome style: scrolling DOWN (toward newest)
  // hides the header for reading space, any scroll UP reveals it again, and at
  // the bottom it is always shown. Direction comes from the scrollTop delta, so
  // the header's own resize (which changes clientHeight, not scrollTop) can
  // never flip the signal and oscillate.
  const [headerCollapsed, setHeaderCollapsed] = useState(false);
  const lastScrollTop = useRef(0);
  // Signed px accumulated in the current scroll direction — a direction change
  // only acts once it shows intent (DIRECTION_INTENT_PX), so the tiny reversed
  // deltas trackpad/touch inertia emits at the end of a fling can't flicker
  // the header (Safari gates its toolbar on the same idea).
  const directionRun = useRef(0);
  // Our own smooth scrolls (auto-follow, jump-to-latest, the bottom-pin loop)
  // move scrollTop downward and would read as "user scrolled down → hide";
  // direction is ignored while one is in flight.
  const programmaticUntil = useRef(0);
  // Chat switch lands pinned to the bottom, and a short new chat may never fire
  // a scroll event — reset during render (not an effect) so there's no flash.
  const [prevChatId, setPrevChatId] = useState(chatId);
  if (prevChatId !== chatId) {
    setPrevChatId(chatId);
    setHeaderCollapsed(false);
  }

  const AT_BOTTOM_PX = 80;
  // Don't hide for small downward adjustments near the bottom — only once the
  // reader is clearly inside history.
  const COLLAPSE_BEYOND_PX = 280;
  // How long a smooth programmatic scroll may generate scroll events.
  const PROGRAMMATIC_SCROLL_MS = 800;
  // Travel required in a direction before the header reacts to it.
  const DIRECTION_INTENT_PX = 24;

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const delta = el.scrollTop - lastScrollTop.current;
    lastScrollTop.current = el.scrollTop;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const v = dist < AT_BOTTOM_PX;
    atBottomRef.current = v;
    setAtBottom(v);
    if (v) {
      directionRun.current = 0;
      setHeaderCollapsed(false);
      return;
    }
    if (performance.now() < programmaticUntil.current) {
      directionRun.current = 0;
      return;
    }
    // Same direction extends the run; a reversal restarts it from this delta.
    directionRun.current =
      Math.sign(delta) === Math.sign(directionRun.current) ? directionRun.current + delta : delta;
    if (directionRun.current > DIRECTION_INTENT_PX && dist > COLLAPSE_BEYOND_PX) {
      setHeaderCollapsed(true);
    } else if (directionRun.current < -DIRECTION_INTENT_PX) {
      setHeaderCollapsed(false);
    }
  }

  function jumpToLatest() {
    const el = scrollRef.current;
    if (!el) return;
    programmaticUntil.current = performance.now() + PROGRAMMATIC_SCROLL_MS;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    atBottomRef.current = true;
    setAtBottom(true);
    setHeaderCollapsed(false);
  }

  // Each pin is also a scroll trigger: the thread can grow in the same commit
  // for a reason `messages` can't see (an image result card is not a message),
  // and without this the card landed below the fold with no scroll and no
  // jump button — "nothing happened", so the user pressed Generate again.
  const [pinSeq, setPinSeq] = useState(0);

  /** Re-pin to the bottom and follow whatever this commit adds — the user's own
   *  turn (a send, an image press), so it follows even from inside history. */
  function pinToBottom() {
    atBottomRef.current = true;
    setAtBottom(true);
    setHeaderCollapsed(false);
    setPinSeq((n) => n + 1);
  }

  // Re-expanding the mobile art header shrinks this container by ~158px while
  // the reader sits at the bottom; without compensation the newest message's
  // tail slides below the fold. Ride the height transition (300ms) with a rAF
  // loop that keeps the bottom edge glued.
  useEffect(() => {
    if (headerCollapsed || !atBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const HEADER_TRANSITION_MS = 400; // a beat past the header's 300ms
    programmaticUntil.current = performance.now() + HEADER_TRANSITION_MS;
    let raf = 0;
    const until = performance.now() + HEADER_TRANSITION_MS;
    const tick = () => {
      el.scrollTop = el.scrollHeight;
      if (performance.now() < until) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [headerCollapsed]);

  // Stay glued while pinned when the layout moves under the pin: the condensed
  // notice, the coachmark or a late image resizes the scroller (or its content)
  // AFTER the first pin ran, and no scroll event follows. The newest reply's
  // action row was left ~70px below the fold at phone-sm, intermittently
  // (VT-031). Only while pinned, so a reader up in history is never moved.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [chatId]);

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
    programmaticUntil.current = performance.now() + PROGRAMMATIC_SCROLL_MS;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: hasScrolledOnce.current ? "smooth" : "auto",
    });
    hasScrolledOnce.current = true;
  }, [messages, pending, pinSeq]);

  return { scrollRef, atBottom, headerCollapsed, onScroll, jumpToLatest, pinToBottom };
}
