import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { studioUrl } from "@/lib/app-urls";
import { prefetchSession } from "@/lib/auth/current-user";
import { listPublicCharacters } from "@/lib/characters/public-library";
import { GALLERY_FEED_CAP, galleryEnabled, listGallery } from "@/lib/community/gallery";
import { readReactionsForTargets } from "@/lib/community/reactions";
import { GALLERY_SORTS, GALLERY_SORT_LABELS, type GallerySort } from "@/lib/community/types";
import { parseGallerySort } from "@/lib/community/validators";
import { GALLERY_PATH } from "@/lib/community/urls";
import { withParam } from "@/lib/url-params";
import { ogMetadata } from "@/lib/community/og";
import { PublicShell } from "@/components/public-shell";
import { ImageMasonry } from "@/components/community/image-masonry";
import { FilterChip } from "@/components/community/filter-chip";
import { TrackEntityView } from "@/components/community/track-entity-view";

/**
 * `/i` — the global image gallery (community §7, Epic F, retention
 * wireframe §1a).
 *
 * On the slice-1b public-page template: the `(public)` route group (18+ lockout
 * → onboarding gates + the crawlable ConsentGate overlay, inherited not
 * re-implemented), all content server-rendered, canonical metadata,
 * TrackEntityView. No `loading.tsx` above it — streaming would flush a 200
 * before `notFound()` could set the status (the 1b lesson).
 *
 * Six sort chips (Trending is the default) as plain `?sort=` LINKS: server
 * state, so a sort is shareable and back-button-able and needs no client
 * component. Tiles carry the live quick-react bar — reaction state is read here
 * (feed query + one `readReactionsForTargets` batch, the `/c/[id]` pattern) and
 * threaded through the client masonry; a signed-out tap gets ReactionBar's own
 * sign-in prompt returning to THIS sort's URL. The launch flag (`CHAR_GALLERY`)
 * is checked HERE and answers with a plain 404 — a disabled surface must be
 * indistinguishable from one that does not exist, not a teaser.
 */

export const dynamic = "force-dynamic";

type PageProps = { searchParams: Promise<{ [key: string]: string | string[] | undefined }> };

/** `generateMetadata`, not a static `metadata`, so the OG card can name the
 *  shelf being linked to (slice 8). The CANONICAL stays sort-less on purpose:
 *  Top and New are two views of one page, not two pages. */
export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const raw = (await props.searchParams).sort;
  const sort = parseGallerySort(typeof raw === "string" ? raw : undefined);
  return {
    title: "Gallery · Char",
    description: "Every image the community has published, newest and most loved.",
    alternates: { canonical: GALLERY_PATH },
    // Flag off → the page 404s, and so does its card; emitting the override
    // would advertise a route that does not exist.
    ...(galleryEnabled() ? ogMetadata("g", sort) : {}),
  };
}

/** Live catalog names, keyed by public id — the tiles' alt text and canonical
 *  lightbox links, and the filter below. Shared with `generateMetadata` via
 *  React `cache()` so the cached catalog is unwrapped once per request. */
const catalogNames = cache(async (): Promise<Map<string, string>> => {
  const characters = await listPublicCharacters();
  return new Map(characters.map((c) => [c.id, c.name]));
});

/** The chip/return URL for a sort — the default sort is the bare canonical path. */
function hrefFor(sort: GallerySort): string {
  return withParam(GALLERY_PATH, "sort", sort === "trending" ? null : sort);
}

export default async function GalleryPage(props: PageProps) {
  // Kicked off before any await so the session rides alongside the feed queries
  // (the test:session-prefetch pattern).
  const sessionPending = prefetchSession();

  // The launch gate (owner call 2026-07-28). Off → this route does not exist.
  if (!galleryEnabled()) notFound();

  const raw = (await props.searchParams).sort;
  const sort = parseGallerySort(typeof raw === "string" ? raw : undefined);

  // Liveness is the QUERY's job (an archived character's images are joined out
  // there, immediately). The catalog map is only for display: alt text and the
  // canonical slug on each lightbox link, where a few minutes of cache
  // staleness costs nothing.
  const [live, names] = await Promise.all([listGallery(sort), catalogNames()]);
  const viewerId = (await sessionPending)?.user?.id ?? null;
  // Per-tile quick-react state — dependent on the feed's ids, so sequential; one
  // indexed query for ≤ GALLERY_FEED_CAP targets (the /c/[id] pattern).
  const reactions = await readReactionsForTargets(
    "image",
    live.map((t) => t.publicId),
    viewerId,
  );

  return (
    <PublicShell>
      <TrackEntityView
        entity={{
          entity_kind: "gallery",
          // The sort IS the entity here: it is the only thing that varies, and
          // "do people use Top or New" is the question this page's analytics has.
          entity_id: sort,
          // "Gallery", not "Stills" — owner ruling on open question 26.
          entity_name: "Gallery",
          creator_handle: null,
        }}
      />
      <main className="mx-auto w-full max-w-6xl px-4 pb-16 pt-8 lg:px-8">
        {/* §1a, grown to two rows: title · count · the Create CTA, then the six
            sort chips as a horizontal scroller (six coarse-pointer chips cannot
            share one wrap row on mobile without shoving the grid down). */}
        <header className="border-b border-border pb-3.5">
          <div className="flex items-center gap-x-4">
            <h1 className="text-2xl font-bold tracking-tight">Gallery</h1>
            {live.length > 0 ? (
              <p className="ml-auto font-mono text-[10px] text-muted-foreground/70">
                {live.length === GALLERY_FEED_CAP
                  ? `showing the first ${GALLERY_FEED_CAP}`
                  : `${live.length} ${live.length === 1 ? "image" : "images"}`}
              </p>
            ) : null}
            {/* The page's one primary action — see art, make art. Logged-out
                visitors ride the proxy's /login?next=/studio bounce. */}
            <Link
              href={studioUrl()}
              data-attr="gallery:create"
              className={`rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90${
                live.length > 0 ? "" : " ml-auto"
              }`}
            >
              Create
            </Link>
          </div>
          <nav
            aria-label="Sort"
            className="mt-3 flex gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {GALLERY_SORTS.map((option) => (
              <FilterChip key={option} href={hrefFor(option)} active={option === sort}>
                {GALLERY_SORT_LABELS[option]}
              </FilterChip>
            ))}
          </nav>
        </header>

        <p className="mt-3 text-xs text-muted-foreground">
          Images the community has published. Tap one to meet the character.
        </p>

        <div className="mt-4">
          <ImageMasonry
            tiles={live}
            names={Object.fromEntries(names)}
            // The shelf the image page pages, closes back to, and draws its
            // filmstrip from — this sort, not the character's own gallery.
            origin={{ kind: "gallery", sort }}
            quickReact={{
              reactions: Object.fromEntries(
                [...reactions].map(([id, st]) => [id, { counts: st.counts, mine: st.mine }]),
              ),
              signedIn: viewerId !== null,
              returnTo: hrefFor(sort),
            }}
            emptyState={
              <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-14 text-center">
                <span
                  aria-hidden
                  className="flex h-11 w-11 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-lg text-muted-foreground/50"
                >
                  ＋
                </span>
                <div className="flex flex-col items-center gap-1">
                  <p className="text-sm font-semibold text-muted-foreground">Nothing here yet</p>
                  <p className="max-w-xs text-xs leading-relaxed text-muted-foreground/70">
                    Published images from every public character land here. Generate one and
                    publish it to be first.
                  </p>
                </div>
                <Link
                  href="/"
                  className="rounded-lg border border-border px-3.5 py-2 text-xs font-medium transition-colors hover:bg-secondary"
                >
                  Browse characters →
                </Link>
              </div>
            }
          />
        </div>
      </main>
    </PublicShell>
  );
}

