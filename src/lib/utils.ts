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
