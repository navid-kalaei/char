import type { MetadataRoute } from "next";
import { absoluteUrl } from "@/lib/community/og";
import { sitemapEntries } from "@/lib/community/sitemap";
import { galleryEnabled } from "@/lib/community/gallery";
import { GALLERY_PATH } from "@/lib/community/urls";

/**
 * `/sitemap.xml` — the public pages, for crawlers (§8.1: index every legal
 * public page; the growth loop's organic half depends on it).
 *
 * What is deliberately NOT here: tombstones and admin-archived rows (excluded at
 * the query — see `lib/community/sitemap.ts`), `/gallery` while its launch flag
 * is off (a 404 in a sitemap is a crawl budget bug), `/t/[tag]` pages (a tag has
 * no table and sparse ones are `noindex` anyway — 6c), and every signed-in
 * surface (`/favorites`, `/inbox`, the whole app), which 307s to `/login`.
 *
 * Recomputed hourly rather than per request: it is four table scans and no
 * crawler needs a fresher one.
 */
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries = await sitemapEntries();
  const staticPaths = ["/", "/terms", ...(galleryEnabled() ? [GALLERY_PATH] : [])];
  return [
    ...staticPaths.map((path) => ({ url: absoluteUrl(path), lastModified: new Date() })),
    ...entries.map((e) => ({ url: absoluteUrl(e.path), lastModified: e.lastModified })),
  ];
}
