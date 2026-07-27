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
