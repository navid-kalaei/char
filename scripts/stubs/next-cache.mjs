// Test-harness stub for `next/cache` (only resolvable inside a Next build).
// unstable_cache → pass-through (no caching in unit tests); revalidateTag → no-op.
export function unstable_cache(fn) {
  return fn;
}
export function revalidateTag() {}
export function revalidatePath() {}
