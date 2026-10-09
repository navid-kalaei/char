import { ChevronLeft } from "lucide-react";
import { RouteModal, RouteModalClose } from "@/components/community/route-modal";
import { ART_BACK_CLASS } from "@/app/(public)/c/[id]/[[...slug]]/character-profile";

/**
 * The sheet's frame while the overlay route renders (audit F14). The route is
 * force-dynamic and runs ~12 queries; without this a tapped card showed nothing
 * until the whole response arrived. `<Link>` prefetches a dynamic route up to
 * its nearest loading boundary, so the backdrop and panel appear on the tap.
 *
 * The SAME RouteModal, so Escape / backdrop / ✕ close it while it loads. Its
 * shape mirrors CharacterProfile's overlay hero (padding included) so the real
 * sheet lands without a jump.
 *
 * Safe as a boundary here, unlike above a public PAGE (`(discover)/loading.tsx`
 * explains the streamed-200 trap): this route only ever renders on a soft
 * navigation, where there is no HTTP status to lose.
 */
export default function CharacterOverlayLoading() {
  return (
    <RouteModal label="Loading character">
      <main
        aria-busy="true"
        className="mx-auto w-full max-w-4xl px-4 pt-4 sm:pb-6 sm:pt-16 lg:px-8"
      >
        <section className="flex flex-col sm:flex-row sm:items-start sm:gap-7">
          {/* Mobile: the full-bleed portrait with the sheet's "‹" close on it. */}
          <div className="relative -mx-4 h-[21rem] sm:hidden">
            <div aria-hidden className="absolute inset-0 animate-pulse bg-muted" />
            <RouteModalClose
              aria-label="Back to Discover"
              data-autofocus
              className={`absolute left-2.5 top-2.5 ${ART_BACK_CLASS}`}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </RouteModalClose>
          </div>
          <div
            aria-hidden
            className="hidden aspect-3/4 w-56 shrink-0 animate-pulse rounded-xl bg-muted sm:block"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-3.5 pb-6 pt-4 sm:pb-0 sm:pt-0">
            <div aria-hidden className="flex flex-col gap-2">
              <div className="h-7 w-48 animate-pulse rounded-md bg-muted" />
              <div className="h-4 w-full max-w-md animate-pulse rounded bg-muted" />
              <div className="h-4 w-2/3 max-w-sm animate-pulse rounded bg-muted" />
            </div>
            <button
              type="button"
              disabled
              className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-primary px-5 text-[15px] font-semibold text-primary-foreground opacity-50 sm:max-w-xs"
            >
              Start chat →
            </button>
          </div>
        </section>
      </main>
    </RouteModal>
  );
}
