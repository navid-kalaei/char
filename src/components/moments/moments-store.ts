import { useSyncExternalStore, type ReactNode } from "react";
import { isFocusedRoute } from "@/lib/moments/routes";

/**
 * THE attention slot (docs/features/celebrations.md §The attention slot). Every
 * unsolicited moment on Char — the signup welcome, an achievement toast, the
 * Discord ask, anything later — goes through `showMoment()`, and ONE host
 * (`<MomentsHost/>`, mounted by `<Moments/>` inside AppShell) renders exactly one
 * `current`. Two moments cannot be on screen together because there is only one
 * slot — the guarantee is structural, not a per-caller check.
 *
 * Ordering: by priority (welcome > achievement > ask), then first-in first-out.
 * The next moment arms `MOMENT_GAP_MS` after the previous one leaves.
 *
 * Hold rules (hold, never drop — a held moment shows on the next calm page):
 * - nothing shows while the consent gate is open (`holdForConsent`);
 * - nothing shows on a FOCUSED route (`lib/moments/routes.ts`);
 * - an ASK also waits while a text field has focus (soft keyboard up) and for
 *   `ASK_SETTLE_MS` after a calm pathname is reached; toasts ignore both.
 * The inputs are fed by ONE hook in the host (`useMomentHolds`), never by callers.
 *
 * A module store, not component state: a dev StrictMode remount or a shell
 * swap must never lose a queued welcome, and nothing ever lands in a dead tree.
 */

export const MOMENT_GAP_MS = 600;
export const ASK_SETTLE_MS = 1500;

export type MomentKind = "toast" | "ask";
export type MomentPriority = "welcome" | "achievement" | "ask";
export type DismissReason = "timer" | "tap" | "close" | "action" | "navigation";

export interface MomentAction {
  label: string;
  /** With `href` the control is an anchor opened in a new tab; without, a button. */
  href?: string;
  /** Extra classes on the control (the Discord primary's brand colour). */
  className?: string;
  onSelect?: () => void;
}

export interface Moment {
  /** Unique while queued or showing: a second `showMoment` with the same key is ignored. */
  key: string;
  kind: MomentKind;
  priority: MomentPriority;
  title: string;
  body?: string;
  icon?: ReactNode;
  /** A third, quieter line (the welcome's credit note). */
  note?: string;
  links?: { href: string; label: string }[];
  /** An ask's two controls: primary → secondary in Tab order; the secondary is the close. */
  actions?: { primary: MomentAction; secondary: MomentAction };
  /** Toasts only: auto-dismiss after this long. An ask has no timer. */
  ms?: number;
  /** Fires when the moment actually SHOWS (not when it is queued). */
  onShow?: () => void;
  onDismiss?: (reason: DismissReason) => void;
}

const PRIORITY_RANK: Record<MomentPriority, number> = { welcome: 0, achievement: 1, ask: 2 };

interface Queued {
  moment: Moment;
  seq: number;
}

let queue: Queued[] = [];
let current: Queued | null = null;
let seq = 0;
let pathname: string | null = null;
let consentOpen = false;
let inputFocused = false;
let settled = false;
let inGap = false;
let dismissTimer: ReturnType<typeof setTimeout> | undefined;
let gapTimer: ReturnType<typeof setTimeout> | undefined;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function isHeld(moment: Moment): boolean {
  if (consentOpen || isFocusedRoute(pathname)) return true;
  return moment.kind === "ask" && (inputFocused || !settled);
}

/** Arm (or re-arm) the auto-dismiss of the current toast. */
function armTimer(): void {
  clearTimeout(dismissTimer);
  dismissTimer = undefined;
  const moment = current?.moment;
  if (moment?.kind === "toast" && moment.ms) dismissTimer = setTimeout(() => dismissMoment("timer"), moment.ms);
}

/** Show the head of the queue if the slot is free and nothing holds it. */
function evaluate(): void {
  if (current || inGap) return;
  const head = queue[0];
  if (!head || isHeld(head.moment)) return;
  queue = queue.slice(1);
  current = head;
  armTimer();
  emit();
  // After emit, and guarded: a throwing callback must never blank the slot.
  try {
    head.moment.onShow?.();
  } catch {
    /* a moment's side effect is never the slot's problem */
  }
}

export function showMoment(moment: Moment): void {
  if (current?.moment.key === moment.key || queue.some((q) => q.moment.key === moment.key)) return;
  seq += 1;
  queue = [...queue, { moment, seq }].sort(
    (a, b) => PRIORITY_RANK[a.moment.priority] - PRIORITY_RANK[b.moment.priority] || a.seq - b.seq,
  );
  evaluate();
}

export function dismissMoment(reason: DismissReason): void {
  if (!current) return;
  const { moment } = current;
  current = null;
  clearTimeout(dismissTimer);
  dismissTimer = undefined;
  try {
    moment.onDismiss?.(reason);
  } catch {
    /* see onShow */
  }
  // A breathing gap before the next one, so two moments never read as one.
  inGap = true;
  clearTimeout(gapTimer);
  gapTimer = setTimeout(() => {
    inGap = false;
    evaluate();
  }, MOMENT_GAP_MS);
  emit();
}

/** Hover/focus on a linked toast: hold it; leaving re-arms its full `ms`. */
export function pauseMoment(): void {
  clearTimeout(dismissTimer);
  dismissTimer = undefined;
}
export const resumeMoment = armTimer;

/**
 * The host reports every pathname. A current ASK is dismissed by navigation
 * (walking away is its answer). A current TOAST keeps running across calm pages
 * (the welcome's links are navigations) but is put back at the head of the queue
 * when the new page is focused, so it shows again, in full, on the next calm one.
 * A calm pathname starts the ask settle timer.
 */
export function setPathname(next: string | null): void {
  if (next === pathname) return;
  pathname = next;
  const focused = isFocusedRoute(next);
  if (current?.moment.kind === "ask") dismissMoment("navigation");
  else if (current && focused) {
    clearTimeout(dismissTimer);
    dismissTimer = undefined;
    queue = [current, ...queue];
    current = null;
    emit();
  }
  settled = false;
  clearTimeout(settleTimer);
  settleTimer = undefined;
  if (!focused) {
    settleTimer = setTimeout(() => {
      settled = true;
      evaluate();
    }, ASK_SETTLE_MS);
  }
  evaluate();
}

export function setInputFocused(focused: boolean): void {
  if (focused === inputFocused) return;
  inputFocused = focused;
  evaluate();
}

/**
 * The consent gate calls this while it shows; the returned destructor releases
 * the hold on accept. `data-consent-open` on <html> is the same fact, readable
 * from CSS and from a browser check.
 */
export function holdForConsent(): () => void {
  consentOpen = true;
  document.documentElement.setAttribute("data-consent-open", "");
  return () => {
    consentOpen = false;
    document.documentElement.removeAttribute("data-consent-open");
    evaluate();
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const getCurrent = (): Moment | null => current?.moment ?? null;
const getServerCurrent = (): Moment | null => null;

/** The one moment on screen, or null. */
export function useCurrentMoment(): Moment | null {
  return useSyncExternalStore(subscribe, getCurrent, getServerCurrent);
}

/** Test-only: forget everything, including the hold inputs. */
export function resetMoments(): void {
  clearTimeout(dismissTimer);
  clearTimeout(gapTimer);
  clearTimeout(settleTimer);
  dismissTimer = gapTimer = settleTimer = undefined;
  queue = [];
  current = null;
  pathname = null;
  consentOpen = inputFocused = settled = inGap = false;
  emit();
}
