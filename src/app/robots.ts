import type { MetadataRoute } from "next";
import { absoluteUrl } from "@/lib/community/og";

/**
 * `/robots.txt` — exists to point crawlers at the sitemap (§8.1). Everything
 * public is crawlable on purpose; the signed-in surfaces need no `Disallow`
 * because `proxy.ts` 307s them to `/login` with no session, which is a stronger
 * statement than a robots directive.
 *
 * Adult content is self-labelled in the page template (`rating: adult` + RTA),
 * NOT hidden here — §8.1: we cooperate with classification, we don't
 * self-censor out of search.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/" },
    sitemap: absoluteUrl("/sitemap.xml"),
  };
}
