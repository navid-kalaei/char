import type { MetadataRoute } from "next";
import { absoluteUrl } from "@/lib/community/og";
import { sitemapEntries } from "@/lib/community/sitemap";
import { galleryEnabled } from "@/lib/community/gallery";
import { GALLERY_PATH, STORIES_PATH } from "@/lib/community/urls";

/**
 * `/sitemap.xml` — the public pages, for crawlers (§8.1: index every legal
 * public page; the growth loop's organic half depends on it).
 *
 * What is deliberately NOT here: tombstones and admin-archived rows (excluded at
 * the query — see `lib/community/sitemap.ts`), `/i` (the gallery) while its
 * launch flag is off (a 404 in a sitemap is a crawl budget bug — note the flag
 * gates only the INDEX; `/i/<id>` image pages are listed regardless, exactly as
 * they render), `/t/[tag]` pages (a tag has no table and sparse ones are
 * `noindex` anyway — 6c), and every signed-in surface (`/favorites`, `/inbox`,
 * the whole app), which 307s to `/login`.
 *
 * Recomputed hourly rather than per request: it is five table scans and no
 * crawler needs a fresher one. That hourly cache lives at the EDGE
 * (`Cache-Control: s-maxage=3600` on this path in `next.config.mjs`), NOT in
 * `export const revalidate` — because ISR makes Next prerender the route at
 * BUILD time, and `docker build` has no Postgres:
 *
 *     Error: connect ECONNREFUSED …:5432
 *     Export encountered an error on /sitemap.xml/route, exiting the build.
 *
 * That failed every image build (deploy.sh step 5/6 runs the same Dockerfile),
 * so the route must render at request time. Keep this `force-dynamic`; if you
 * ever reintroduce `revalidate`, the build breaks again the moment the DB isn't
 * reachable from the builder.
 */
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries = await sitemapEntries();
  // `/s` (the stories index) is unconditional: it has no launch flag and never
  // 404s — an empty index still renders its empty state.
  const staticPaths = ["/", "/terms", STORIES_PATH, ...(galleryEnabled() ? [GALLERY_PATH] : [])];
  return [
    ...staticPaths.map((path) => ({ url: absoluteUrl(path), lastModified: new Date() })),
    ...entries.map((e) => ({ url: absoluteUrl(e.path), lastModified: e.lastModified })),
  ];
}
