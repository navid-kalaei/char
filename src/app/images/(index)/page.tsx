import { Suspense } from "react";
import { requireUserId } from "@/lib/auth/current-user";
import { MyImages } from "./my-images";

export const dynamic = "force-dynamic";

/**
 * "My images" (entry point 1a) — the viewer's cross-character image library.
 *
 * Inside the `(app)` route group, so it inherits that layout's gates (auth, the
 * 18+ lockout, onboarding) — the route-group trap in CLAUDE.md is exactly the
 * mistake a new top-level route makes. `requireUserId()` still runs here: the
 * page is meaningless without an identity, and the list route scopes every row
 * by the session's own user anyway.
 *
 * Named to sit beside the community `/i` gallery without collision: Gallery is
 * everyone's published images, My images is yours.
 */
export default async function MyImagesPage() {
  await requireUserId();
  return (
    <main className="mx-auto flex w-full max-w-[110rem] flex-col px-4 pb-6 pt-6 lg:px-8">
      <header className="pb-4">
        <h1 className="text-2xl font-semibold -tracking-[0.02em]">My images</h1>
        <p className="mt-0.5 text-[13.5px] text-muted-foreground">
          Everything you’ve generated, across every character and persona.
        </p>
      </header>
      {/* MyImages seeds its sort/filter state from `useSearchParams()`. The page
          is force-dynamic so nothing prerenders, but the boundary keeps that a
          local fact rather than something a future `dynamic` edit silently
          breaks at BUILD time. */}
      <Suspense fallback={null}>
        <MyImages />
      </Suspense>
    </main>
  );
}
