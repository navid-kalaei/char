"use client";

// A thin SWR wrapper over `apiGet` — the read counterpart to the api-client.
// SWR gives every consumer dedup, caching by key, and out-of-order/race safety
// for free (the `reqId` guard components used to hand-roll). Pass a zod schema to
// validate the response at the boundary.
//
//   const { data, error, isLoading } = useApiQuery("/api/usage?...", UsageResultSchema);
//
// Conditional fetch: pass `null` as the key to skip (e.g. a modal that loads on
// open — `open ? url : null`). Seed `fallbackData` from a server-prefetched prop
// (FE-12) to render immediately and skip the initial client fetch.

import useSWR, { type SWRConfiguration, type SWRResponse } from "swr";
import type { ZodType } from "zod";
import { apiGet } from "@/lib/api-client";

// SWR defaults its Error type parameter to `any`, so every `const { error } = …`
// destructure below leaked an untyped value into a component. Pin it to `Error`:
// apiGet throws ApiError (narrow with `instanceof ApiError` for `.status`), and a
// network failure rejects with a TypeError — both are Errors.
export function useApiQuery<T>(
  key: string | null,
  schema?: ZodType<T>,
  config?: SWRConfiguration<T, Error>,
): SWRResponse<T, Error> {
  return useSWR<T, Error>(key, (url: string) => apiGet<T>(url, schema), config);
}
