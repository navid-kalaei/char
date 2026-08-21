"use client";

// The genuinely-shared half of the two filterable tables (admin-users-table,
// usage-table). They do NOT share a sync *mechanism* — admin-users-table is
// URL-driven (router.push → server re-render) and usage-table mirrors its
// filters into the URL with history.replaceState while fetching from the API.
// What they DO share is useDebouncedValue, the debounced free-text input both
// hand-rolled.
//
// The serializer they also share (`buildSearchParams`) moved to the pure
// `@/lib/url-params` — a "use client" module's plain function exports become
// client references and cannot be called from a server page, and the canonical
// 308s and the moderation/analytics filter links need the same one.

import { useEffect, useState } from "react";

/** Returns `value` delayed by `ms` — re-times on each change (trailing debounce). */
export function useDebouncedValue<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}
