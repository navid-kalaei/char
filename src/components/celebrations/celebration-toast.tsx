"use client";

import { useSyncExternalStore } from "react";

/**
 * The celebration toast — a tiny module-level store so any client code can call
 * `showCelebrationToast(…)` without a provider, and ONE host (mounted by
 * <Celebrations/> inside AppShell) renders it. Toasts queue: the head shows for
 * its own `ms`, a tap dismisses it early, and the next one takes its place.
 * The page never waits on a toast.
 */

export interface CelebrationToast {
  title: string;
  body?: string;
  icon?: string;
  ms: number;
}

type QueuedToast = CelebrationToast & { id: number };

let queue: QueuedToast[] = [];
let nextId = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Arm the auto-dismiss for whichever toast is now at the head. */
function armHead(): void {
  clearTimeout(timer);
  const head = queue[0];
  timer = head ? setTimeout(dismissCelebrationToast, head.ms) : undefined;
}

export function showCelebrationToast(toast: CelebrationToast): void {
  queue = [...queue, { ...toast, id: (nextId += 1) }];
  if (queue.length === 1) armHead();
  emit();
}

export function dismissCelebrationToast(): void {
  queue = queue.slice(1);
  armHead();
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getHead = (): QueuedToast | null => queue[0] ?? null;
const getServerHead = (): QueuedToast | null => null;

export function CelebrationToastHost() {
  const toast = useSyncExternalStore(subscribe, getHead, getServerHead);
  return (
    // The live region stays mounted so a screen reader announces each toast.
    // ph-no-capture: a toast can carry the user's @handle. Docks above the
    // mobile tab bar via the ONE --tab-bar-clearance (which carries the
    // safe-area inset). z-consent like the paper: at z-dialog any dialog
    // portaled after it (Discord ask, Remix) hid the message under its
    // backdrop while the confetti still painted on top.
    <div
      role="status"
      aria-live="polite"
      className="ph-no-capture pointer-events-none fixed inset-x-0 bottom-(--tab-bar-clearance) z-consent flex justify-center px-4 pb-3 lg:bottom-0 lg:pb-6"
    >
      {toast ? (
        <button
          key={toast.id}
          type="button"
          onClick={dismissCelebrationToast}
          className="pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-2xl border bg-card px-4 py-3 text-left text-card-foreground shadow-2xl duration-300 animate-in fade-in slide-in-from-bottom-4 motion-reduce:animate-none"
        >
          {toast.icon ? (
            <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/15 text-2xl">
              {toast.icon}
            </span>
          ) : null}
          <span className="min-w-0">
            <span className="block truncate font-semibold">{toast.title}</span>
            {toast.body ? <span className="block text-sm text-muted-foreground">{toast.body}</span> : null}
          </span>
          <span className="sr-only">Dismiss</span>
        </button>
      ) : null}
    </div>
  );
}
