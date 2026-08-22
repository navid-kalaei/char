// Route-level skeleton for the lorebooks list INDEX only.
//
// It lives in the `(index)` route group, not beside `lorebooks/`, because a
// `loading.tsx` Suspense-wraps its whole subtree — and a streamed response has
// already sent its status by the time the page body runs, so every
// `notFound()` under it would arrive as an HTTP 200 (auth.md §13). The group
// scopes the boundary to the index, leaving `[id]` outside it with a real 404.
// Same shape as `chats/(index)/` and `(public)/(discover)/`.

import { ColumnSkeleton } from "@/components/loading-skeletons";

export default function LorebooksLoading() {
  return <ColumnSkeleton width="max-w-4xl" rows={4} />;
}
