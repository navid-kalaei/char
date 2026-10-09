import type { KeyboardEvent } from "react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Exhaustiveness guard for switches/if-chains over a finite union. Reaching it
 * is a COMPILE error (`x` must narrow to `never`), so adding a union variant
 * without handling every branch fails to build instead of silently taking the
 * wrong branch at runtime. If control ever reaches it anyway (an out-of-union
 * value forced past the type system), it throws loudly rather than falling
 * through. Only use it where the switch is genuinely exhaustive — never as the
 * default for a switch that legitimately handles input wider than its union.
 */
export function assertNever(x: never): never {
  throw new Error(`unreachable: ${JSON.stringify(x)}`);
}

/**
 * Initials for an avatar fallback, from a display name (or email — the part
 * before `@`). Lived in app-nav.tsx (a "use client" module, so unusable from
 * server components) until the public profile page needed the same treatment.
 */
export function initialsFrom(nameOrEmail: string): string {
  // split() always yields at least one element, so [0] is never truly undefined.
  const base = nameOrEmail.includes("@") ? nameOrEmail.split("@")[0] ?? "" : nameOrEmail;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  const letters = (parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "");
  return (letters || base.slice(0, 2)).toUpperCase();
}

/**
 * Narrow a caught `unknown` (or a `.catch(err => …)` param, which TS types as
 * `any`) to a message string. Without it, `err?.message` compiles but yields
 * `undefined` for a non-Error throw and leaks an untyped value into the caller.
 * Omit `fallback` to stringify the thrown value (logs); pass one for UI copy.
 */
export function errMessage(err: unknown, fallback?: string): string {
  return err instanceof Error ? err.message : (fallback ?? String(err));
}

/**
 * Evict stale entries once a module-level throttle/debounce map outgrows
 * maxSize. Per-user maps on a long-lived process grow with every distinct user
 * ever seen unless swept — call this after each `.set()`. Entries the predicate
 * keeps (still inside their window, or holding a pending timer) survive.
 */
export function sweepMap<K, V>(map: Map<K, V>, maxSize: number, isStale: (v: V) => boolean): void {
  if (map.size <= maxSize) return;
  for (const [k, v] of map) {
    if (isStale(v)) map.delete(k);
  }
}

/**
 * Compact count: `1234 → "1.2k"`, `1_200_000 → "1.2M"`. Display only — never a
 * currency conversion (the µUSD drift guard in `discover-constants.test.ts`
 * allowlists THIS file for that reason, and only this one).
 *
 * It lives here because it had already been written twice — `fmtNum`
 * (admin/analytics/charts) and `fmtTokens` (admin-user-cells) were
 * character-identical — and slice 8's OG stat line would have been the third
 * copy. Both keep their own names and units; only the arithmetic is shared.
 */
export function compactCount(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/**
 * A small control with a full-size touch target. The VISIBLE element keeps its
 * size; on a touch screen an invisible zone around it takes the taps.
 *
 * Use this instead of `pointer-coarse:min-h-11` on anything that sits in a row
 * with other things — a text link, a chip, a segmented picker's option. Growing
 * the visible element to 44px is what made those rows balloon on phones: a
 * 9px-text chip became a 44px box, a two-line link stack became 110px of
 * sticky bar (mobile findings M-2, M-8, M-10, M-11, M-16). A standalone button
 * can simply be 44px tall.
 *
 * It is the `touch-zone` utility (globals.css) — in a plain class string just
 * write `touch-zone`; this constant is for `cn(...)` call sites.
 *
 * The zone is clipped by an `overflow-hidden`/scrolling ancestor, so give such
 * a container a little padding. Never let the zones of a paid action and its
 * neighbour overlap — separate those controls instead.
 */
export const TOUCH_ZONE = "touch-zone";

/**
 * A square icon button whose BOX grows to 44px on touch grows its glyph to
 * 20px with it: a 16px icon in a 44px box reads as sparse and tiny (Material:
 * the icon is ~half its target, 24-in-48). Beats a call site's `h-4 w-4`. The
 * chat art header's `scrim` IconButton does the same unconditionally (M-20).
 */
export const TOUCH_ICON = "pointer-coarse:[&_svg]:size-5";

/**
 * `onKeyDown` for a live-filter search box (the list filters as you type, so
 * Enter has nothing to submit). Blurring on Enter lets the phone's Search key
 * dismiss the soft keyboard instead of leaving it up over the results.
 */
export function blurOnEnter(e: KeyboardEvent<HTMLInputElement>) {
  if (e.key === "Enter") e.currentTarget.blur();
}

/**
 * A v4 UUID in the browser. `crypto.randomUUID` exists only in a SECURE
 * context (https or localhost): on a phone reaching a dev server over plain
 * http it is undefined, and "crypto.randomUUID is not a function" broke the
 * chat's image button (A52, 2026-10-07). `getRandomValues` has no such gate.
 */
export function uuid(): string {
  // eslint-disable-next-line no-restricted-properties -- the one guarded call site
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  // ponytail: RFC 4122 v4 by hand — version nibble and variant bits only.
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Copy text to the clipboard and say whether it landed. `navigator.clipboard`
 * is undefined outside a secure context (a phone on a dev server over http),
 * which made one Copy button throw and two do nothing; the deprecated
 * `execCommand("copy")` path still works there, so it is the fallback.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // permission denied or no focus — try the legacy path below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
