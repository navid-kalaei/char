import { reportError, reportUpstream } from "@/lib/report-error";
import { imageTileUrl, imageUrl, imageViewUrl } from "@/lib/images/urls";

/**
 * Cloudflare cache purge for `/img/[hash]` URLs (community architecture §5).
 *
 * A takedown must not survive in edge caches — the 24 h moderation SLA is only
 * honourable if removal is immediate at the edge too. The serving route's bounded
 * TTL is the backstop; this is the fast path. Called by slice 5's removal cascade,
 * which records the returned URLs in the `moderation_action.cascade` audit field.
 *
 * Best-effort by contract: it never throws (a removal must complete even if the
 * CDN API is down) but a failure is REPORTED, never silent.
 */

const API = "https://api.cloudflare.com/client/v4/zones";
// Cloudflare caps purge-by-URL at 30 files per request.
const BATCH = 30;
const TIMEOUT_MS = 10_000;

/**
 * Purge the edge cache for these image hashes. Returns the URLs it attempted, so
 * the caller can record exactly what was purged (or claimed to be).
 */
export async function purgeImageCache(hashes: string[]): Promise<string[]> {
  // The edge caches by full URL: the PNG, its `?tile=1` and its `?view=1`
  // derivative are three entries — the URL twin of `imageObjectKeys` (store.ts).
  const urls = [...new Set(hashes)].flatMap((h) => [imageUrl(h), imageTileUrl(h), imageViewUrl(h)]);
  if (urls.length === 0) return [];

  const zone = process.env.CLOUDFLARE_ZONE_ID;
  const token = process.env.CLOUDFLARE_PURGE_TOKEN;
  if (!zone || !token) {
    // Unconfigured is normal in dev and a real gap in prod: a removed image can
    // stay served from the edge until the route TTL expires.
    if (process.env.NODE_ENV === "production") {
      reportError("images.purge", new Error("CDN purge not configured — removed images stay cached until the route TTL expires"), {
        urls: urls.length,
      });
    }
    return urls;
  }

  for (let i = 0; i < urls.length; i += BATCH) {
    const files = urls.slice(i, i + BATCH);
    try {
      const res = await fetch(`${API}/${zone}/purge_cache`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        // Body is Cloudflare's, never the user's — safe to report, never returned
        // to a client.
        reportUpstream("images.purge", res.status, await res.text().catch(() => ""));
      }
    } catch (err) {
      reportError("images.purge", err, { files: files.length });
    }
  }
  return urls;
}
