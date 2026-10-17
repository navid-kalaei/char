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
 * - nothing shows while a MODAL layer is open (`setModalOpen`, fed by
 *   `lib/hooks/dialog-stack`): a showing moment is shelved and returns when the
 *   modal closes, stamped once;
 * - an ASK also waits while a text field has focus (soft keyboard up), for
 *   `ASK_SETTLE_MS` after a calm pathname is reached, and until the NEXT
 *   pathname once a toast has shown on this one (`toastShownHere`: the second
 *   unsolicited card inside five seconds was the one moment Session 5 would
 *   not ship); toasts ignore all three.
 * The inputs are fed by ONE hook in the host (`useMomentHolds`), never by callers.
 *
 * A module store, not component state: a dev StrictMode remount or a shell
 * swap must never lose a queued welcome, and nothing ever lands in a dead tree.
 */

export const MOMENT_GAP_MS = 600;
export const ASK_SETTLE_MS = 1500;
/** An ask leaves by itself after this long, unanswered (decision 4, 2026-10-15). */
export const ASK_TOAST_MS = 20_000;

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
  /** Auto-dismiss after this long; an ask's timer counts as unanswered. */
  ms?: number;
  /** Fires when the moment actually SHOWS (not when it is queued). */
  onShow?: () => void;
  onDismiss?: (reason: DismissReason) => void;
}

const PRIORITY_RANK: Record<MomentPriority, number> = { welcome: 0, achievement: 1, ask: 2 };

interface Queued {
  moment: Moment;
  seq: number;
  /** `onShow` fired: a moment shelved by a modal returns without a second stamp. */
  shown?: boolean;
}

let queue: Queued[] = [];
let current: Queued | null = null;
let seq = 0;
let pathname: string | null = null;
let consentOpen = false;
let modalOpen = false;
let inputFocused = false;
let settled = false;
/** A toast took the slot on, or was carried onto, the current pathname: an ask waits for the next one. */
let toastShownHere = false;
let inGap = false;
let dismissTimer: ReturnType<typeof setTimeout> | undefined;
let gapTimer: ReturnType<typeof setTimeout> | undefined;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function isHeld(moment: Moment): boolean {
  if (consentOpen || modalOpen || isFocusedRoute(pathname)) return true;
  return moment.kind === "ask" && (inputFocused || !settled || toastShownHere);
}

/** Arm (or re-arm) the auto-dismiss of the current moment. */
function armTimer(): void {
  clearTimeout(dismissTimer);
  dismissTimer = undefined;
  const ms = current?.moment.ms;
  if (ms) dismissTimer = setTimeout(() => dismissMoment("timer"), ms);
}

/** Show the head of the queue if the slot is free and nothing holds it. */
function evaluate(): void {
  if (current || inGap) return;
  const head = queue[0];
  if (!head || isHeld(head.moment)) return;
  queue = queue.slice(1);
  current = head;
  if (head.moment.kind === "toast") toastShownHere = true;
  armTimer();
  emit();
  if (head.shown) return;
  head.shown = true;
  // After emit, and guarded: a throwing callback must never blank the slot.
  try {
    head.moment.onShow?.();
  } catch {
    /* a moment's side effect is never the slot's problem */
  }
}

/** Put the showing moment back at the head of the queue, timer cleared. */
function shelveCurrent(): void {
  if (!current) return;
  clearTimeout(dismissTimer);
  dismissTimer = undefined;
  queue = [current, ...queue];
  current = null;
  emit();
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

/** Hover/focus on a linked toast or an ask: hold it; leaving re-arms its full `ms`. */
export function pauseMoment(): void {
  clearTimeout(dismissTimer);
  dismissTimer = undefined;
}
export const resumeMoment = armTimer;

/**
 * The host reports every pathname. A current ASK is dismissed by navigation
 * (walking away is its answer). A current TOAST keeps running across calm pages
 * (the welcome's links are navigations) and is dismissed when the new page is
 * focused: it was seen, and the user acted — re-showing "your fantasy starts
 * here" in full after the first chat read as a bug. A calm pathname starts the
 * ask settle timer.
 */
export function setPathname(next: string | null): void {
  if (next === pathname) return;
  pathname = next;
  const focused = isFocusedRoute(next);
  if (current && (current.moment.kind === "ask" || focused)) dismissMoment("navigation");
  settled = false;
  // A toast still on screen is showing on THIS pathname too: tapping a tab
  // during "It begins" let the ask take the slot 0.6 s after it left (Session 8).
  toastShownHere = current?.moment.kind === "toast";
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
 * A MODAL layer (`lib/hooks/dialog-stack`: a sheet, a confirm box — never a
 * menu) opened or closed. Nothing shows under one, and a showing moment is
 * shelved rather than dismissed: unlike navigation, the user is coming back to
 * the same page, so it returns in full when the modal closes.
 */
export function setModalOpen(open: boolean): void {
  if (open === modalOpen) return;
  modalOpen = open;
  if (open) shelveCurrent();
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
  consentOpen = modalOpen = inputFocused = settled = toastShownHere = inGap = false;
  emit();
}
