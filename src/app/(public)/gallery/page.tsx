import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { listPublicCharacters } from "@/lib/characters/public-library";
import { GALLERY_FEED_CAP, galleryEnabled, listGallery } from "@/lib/community/gallery";
import { GALLERY_SORTS, GALLERY_SORT_LABELS, type GallerySort } from "@/lib/community/types";
import { parseGallerySort } from "@/lib/community/validators";
import { GALLERY_PATH } from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import { PublicShell } from "@/components/public-shell";
import { ImageMasonry } from "@/components/community/image-masonry";
import { TrackEntityView } from "@/components/community/track-entity-view";

/**
 * `/gallery` — the global image gallery (community §7, Epic F, retention
 * wireframe §1a).
 *
 * On the slice-1b public-page template: the `(public)` route group (18+ lockout
 * → onboarding gates + the crawlable ConsentGate overlay, inherited not
 * re-implemented), all content server-rendered, canonical metadata,
 * TrackEntityView. No `loading.tsx` above it — streaming would flush a 200
 * before `notFound()` could set the status (the 1b lesson).
 *
 * Two chips, Top and New, as plain `?sort=` LINKS: server state, so a sort is
 * shareable and back-button-able and needs no client component. The launch flag
 * (`CHAR_GALLERY`) is checked HERE and answers with a plain 404 — a disabled
 * surface must be indistinguishable from one that does not exist, not a teaser.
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

export default async function GalleryPage(props: PageProps) {
  // The launch gate (owner call 2026-07-28). Off → this route does not exist.
  if (!galleryEnabled()) notFound();

  const raw = (await props.searchParams).sort;
  const sort = parseGallerySort(typeof raw === "string" ? raw : undefined);

  // Liveness is the QUERY's job (an archived character's images are joined out
  // there, immediately). The catalog map is only for display: alt text and the
  // canonical slug on each lightbox link, where a few minutes of cache
  // staleness costs nothing.
  const [live, names] = await Promise.all([listGallery(sort), catalogNames()]);

  return (
    <PublicShell>
      <TrackEntityView
        entity={{
          entity_kind: "gallery",
          // The sort IS the entity here: it is the only thing that varies, and
          // "do people use Top or New" is the question this page's analytics has.
          entity_id: sort,
          entity_name: "Gallery",
          creator_handle: null,
        }}
      />
      <main className="mx-auto w-full max-w-6xl px-4 pb-16 pt-8 lg:px-8">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <h1 className="text-2xl font-semibold tracking-tight">Gallery</h1>
          <nav aria-label="Sort" className="flex gap-1.5">
            {GALLERY_SORTS.map((option) => (
              <SortChip key={option} option={option} active={option === sort} />
            ))}
          </nav>
          {live.length > 0 ? (
            <p className="ml-auto text-xs text-muted-foreground/70">
              {live.length === GALLERY_FEED_CAP
                ? `Showing the first ${GALLERY_FEED_CAP}.`
                : `${live.length} ${live.length === 1 ? "image" : "images"}`}
            </p>
          ) : null}
        </header>

        <p className="mt-1.5 text-sm text-muted-foreground">
          Images the community has published. Tap one to meet the character.
        </p>

        <div className="mt-6">
          <ImageMasonry
            tiles={live}
            names={Object.fromEntries(names)}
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

function SortChip({ option, active }: { option: GallerySort; active: boolean }) {
  return (
    <Link
      href={option === "top" ? GALLERY_PATH : `${GALLERY_PATH}?sort=${option}`}
      aria-current={active ? "true" : undefined}
      className={
        active
          ? "rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground"
          : "rounded-full border border-border px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
      }
    >
      {GALLERY_SORT_LABELS[option]}
    </Link>
  );
}
