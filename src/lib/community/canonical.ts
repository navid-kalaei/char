import { permanentRedirect } from "next/navigation";
import { queryString, type RawSearchParams } from "@/lib/url-params";

/**
 * The ONE canonicalization policy (UI URL scheme §11.9): every canonical
 * redirect is a 308 that carries the **entire** query string — a wrong/missing/
 * stale slug, a non-canonical tagKey spelling, a namespace root, a wrong-but-
 * valid parent segment, all of it.
 *
 * Before this, three pages each decided for themselves: `/c` forwarded four
 * named params, `/p` forwarded only `?v=` (dropping the shelf sort), and
 * `/t`'s normalization forwarded nothing at all — so `/t/Sci-Fi?show=images`
 * landed on `/t/sci-fi` reset to "all". Carrying everything is the only rule
 * that can't drift as pages gain params.
 *
 * Never returns (it throws Next's redirect signal).
 */
export function redirectToCanonical(path: string, searchParams: RawSearchParams): never {
  permanentRedirect(path + queryString(searchParams));
}
