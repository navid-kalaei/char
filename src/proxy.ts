import { NextRequest, NextResponse } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
// Pure leaf (no server-only/DB deps) — safe to pull into the proxy bundle,
// unlike current-user.ts which owns the constant's other call sites.
import { AGE_RESTRICTED_PATH, LOGIN_PATH, PATHNAME_HEADER } from "@/lib/auth/auth-paths";

/**
 * The first wall (defense in depth — every route handler/page ALSO validates
 * the session via lib/auth/current-user). This does two cheap checks with no DB
 * round-trip. (Renamed from the deprecated `middleware` convention to `proxy` in
 * Next 16; `proxy` runs on the Node.js runtime — fine here, the checks only read
 * a signed cookie plus the Origin/Host headers.)
 *
 *   1. Auth gate: an optimistic session-cookie presence check. No cookie →
 *      redirect pages to /login, return 401 JSON for /api/*. The cookie is
 *      signed and re-validated downstream, so presence alone is fine here.
 *   2. CSRF: reject cross-site state-changing requests (POST/PUT/PATCH/DELETE)
 *      whose Origin doesn't match the host. Combined with SameSite=Lax cookies
 *      this closes the browser-CSRF hole on char's own mutating routes.
 */

// Paths reachable without a session.
const PUBLIC_PATHS = [
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  // Second-factor challenge. Reached AFTER the password step but BEFORE a full
  // session exists (only a short-lived two-factor cookie is set), so the auth
  // gate below would otherwise bounce it to /login and dead-end the sign-in. The
  // page only renders the challenge form; Better Auth gates the actual
  // verification on the two-factor cookie. See app/two-factor/page.tsx.
  "/two-factor",
  // Discover (`/`) is the public landing: it renders a logged-out view and is
  // the shared character catalog anyone can browse before signing up.
  "/",
  // The 18+-only exit page for accounts with a stored under-18 birthdate. Must
  // be reachable without the layout gates (it's where they redirect TO) and
  // renders no user data.
  AGE_RESTRICTED_PATH,
  // Terms/legal. Deliberately public and exempt from the consent modal — a
  // visitor must be able to read what they're consenting to before accepting.
  "/terms",
  // Privacy page (private chats). Static public copy, no user data; the (public)
  // route-group layout still applies the 18+/onboarding gates to a signed-in
  // viewer. Literal inline (dependency-free leaf); definition is PRIVACY_PATH
  // in lib/app-urls.ts.
  "/privacy",
  // Discover's search + tag filter (server-side-search migration, Prompt 3).
  // Read-only over the same live public catalog the `/` grid shows, so it is
  // as public as the page: a logged-out visitor's search must answer. zod on
  // every param, rate-limited per user/IP in the route; the per-viewer bits
  // (saved, resume link) come from the session when there is one. Literal
  // kept inline (dependency-free leaf); the definition is DISCOVER_SEARCH_API
  // in lib/api-urls.ts.
  "/api/discover/search",
];

function isPublic(pathname: string): boolean {
  if (PUBLIC_PATHS.includes(pathname)) return true;
  // Better Auth's own endpoints handle their own auth (sign-in/up/session).
  if (pathname.startsWith("/api/auth/")) return true;
  // Public-library surfaces a logged-out visitor needs while browsing Discover:
  // card avatars, and the start-a-chat entry (which bounces to /login itself
  // when the visitor isn't signed in).
  if (pathname.startsWith("/api/public-avatars/")) return true;
  // Bare "/start" included for the same reason as bare /u,/p,/s,/c,/i,/t below:
  // it 404s cleanly instead of 307ing to /login and dead-ending at a post-login
  // 404 (no page exists at the bare path).
  if (pathname === "/start" || pathname.startsWith("/start/")) return true;
  // Public profiles /u/[handle] (community §7): readable logged-out and by
  // crawlers; signed-in gates (18+ lockout, onboarding) are enforced by the
  // (public) route-group layout, not here. Bare "/u" is included so it 404s
  // cleanly instead of 307ing to /login and dead-ending at a post-login 404.
  if (pathname === "/u" || pathname.startsWith("/u/")) return true;
  // Persona pages /p/[id] (community §7, slice 3a): same posture as /u/ — public
  // share surface, gates live in the (public) route-group layout, tombstoned
  // pages still render their stub. Version-avatar bytes ride the already-public
  // /api/public-avatars/ prefix above.
  if (pathname === "/p" || pathname.startsWith("/p/")) return true;
  // Published-chat ("story") pages /s/[id] (community §7, slice 4a): same
  // posture as /p/ — public share surface, gates live in the (public) route
  // group layout, tombstoned pages still render their stub.
  if (pathname === "/s" || pathname.startsWith("/s/")) return true;
  // Character pages /c/[id] (community §7, slice 5a) — THE anchor surface:
  // every share link, every search result and every internal link about a
  // public character points here, so it must be readable logged-out and by
  // crawlers (§8.1). Same posture as /p/ and /s/: the signed-in gates (18+
  // lockout, onboarding) are enforced by the (public) route-group layout, and
  // tombstoned characters still render their stub. The PRIVATE creator surface
  // stays at /characters/* and is not public.
  if (pathname === "/c" || pathname.startsWith("/c/")) return true;
  // Published-image pages /i/[id] AND the browse surfaces (community §7, slice
  // 6c). All public for the same reason the content pages are: they are how a
  // logged-out visitor and a crawler find the content in the first place
  // (§8.1), and the signed-in gates (18+ lockout, onboarding) live in the
  // (public) route-group layout.
  //   • /i — the `i` namespace: bare "/i" is the global gallery (was /gallery
  //     before the URL redesign), "/i/<id>" one published image (was the `?img=`
  //     view of /c). The gallery half is additionally behind the CHAR_GALLERY
  //     launch flag, which the PAGE enforces as a 404. Deliberately not enforced
  //     here: this file is the public/private allowlist, not a feature-flag
  //     registry, and a flag that bounced to /login would tell a visitor the
  //     surface exists.
  //   • /t/[tag] — every tag chip on the platform links here, so it must be
  //     reachable from every public page. Bare "/t" is included so it 308s to
  //     Discover (§11.2) instead of 307ing to /login and dead-ending there.
  // Prefixes kept inline to keep this file a dependency-free leaf, as /img does;
  // the shared definitions are GALLERY_PATH / publishedImageUrl / tagUrl in
  // lib/community/urls.ts. NOTE /i is NOT /img: the latter is the bytes route
  // allowlisted below, and the one-letter/word split is what keeps them apart.
  if (pathname === "/i" || pathname.startsWith("/i/")) return true;
  if (pathname === "/t" || pathname.startsWith("/t/")) return true;
  // Generated-image bytes (community §3.3). The route is the authorization choke
  // point and self-authorizes PER IMAGE against the `generated_image` row, so it
  // must be reachable with no session: published images (slice 5) are served to
  // logged-out visitors and OG scrapers, and a 307-to-/login here would render as
  // a broken image instead of a clean 404. Today it is owner-only — everything
  // else 404s. Prefix literal kept inline to keep this file a dependency-free
  // leaf; the shared definition is IMAGE_PATH_PREFIX in src/lib/images/urls.ts.
  if (pathname.startsWith("/img/")) return true;
  // OG link-preview cards (community §8, slice 8). Public for the same reason
  // /img is: an OG scraper carries NO cookie, and a 307-to-/login here would
  // unfurl every shared link as a broken image. The route is the authorization
  // point — it renders only LIVE public subjects (removed/archived resolve to
  // null → 404) and never emits explicit imagery (decision 16: a flagged subject
  // gets the blurred variant, decided from stored classification, not the
  // request). Prefix literal kept inline to keep this file a dependency-free
  // leaf, as /img does; the shared definition is OG_PATH_PREFIX in
  // src/lib/community/urls.ts.
  if (pathname.startsWith("/og/")) return true;
  // Crawler plumbing (§8.1). Both list PUBLIC pages only; the sitemap's queries
  // exclude tombstones and archived rows, and robots.txt just points at it.
  if (pathname === "/sitemap.xml" || pathname === "/robots.txt") return true;
  // Root file-based metadata (app/opengraph-image.tsx, twitter-image.tsx,
  // apple-icon.tsx, manifest.ts). Next serves these EXTENSION-LESS (plus
  // generated -<id> variants), so the matcher's static-file exemption never
  // catches them — and their consumers (OG/Twitter scrapers, the browser's
  // manifest fetch, iOS home-screen save) all arrive with NO cookie. Without
  // this they 307 to /login: every default link unfurl breaks and the PWA
  // becomes uninstallable. /icon.svg escapes via its extension. Prefix match
  // on purpose for the generated-variant forms; nothing else lives under
  // these names.
  if (
    pathname.startsWith("/opengraph-image") ||
    pathname.startsWith("/twitter-image") ||
    pathname.startsWith("/apple-icon") ||
    pathname === "/manifest.webmanifest" ||
    // The manifest's install PNGs (app/app-icon/[variant]/route.tsx), fetched
    // cookie-less by the browser like the manifest itself. Static brand art.
    pathname.startsWith("/app-icon/")
  ) {
    return true;
  }
  // Stripe webhook: server-to-server with no session cookie. Unauthenticated by
  // design — gated by Stripe signature verification in the route handler, not
  // by the session. Without this it 401s here and no top-up ever credits.
  if (pathname === "/api/billing/webhook/stripe") return true;
  // NOWPayments IPN (crypto rail): same posture — server-to-server, no session,
  // gated by HMAC-SHA512 verification (+ a server-side GET cross-check before
  // any credit) in the route handler. Without this no crypto top-up credits.
  if (pathname === "/api/billing/webhook/nowpayments") return true;
  // Liveness/readiness probe — must be reachable with no session so the container
  // healthcheck (and any load balancer) can poll it. Returns no sensitive data.
  if (pathname === "/api/health") return true;
  return false;
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const isApi = pathname.startsWith("/api/");
  // Path + query: what `?next=` must carry for the page to come back the same
  // (`/start/x?to=images&prompt=…` is the guest studio's whole draft).
  const here = `${pathname}${search}`;

  // ── CSRF: same-origin enforcement for state-changing requests ──────────────
  if (MUTATING.has(req.method)) {
    const origin = req.headers.get("origin");
    if (origin) {
      const host = req.headers.get("host");
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = "";
      }
      if (!host || originHost !== host) {
        return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
      }
    }
    // No Origin header (some same-origin GET-turned-POST, server-to-server) —
    // SameSite=Lax cookies already prevent the cross-site browser case.
  }

  // Every request that passes carries its own path as a request header, so a
  // gate LAYOUT or guard (which Next hands no URL) can send the user to
  // `/login?next=<here>` / `/onboarding?next=<here>` and bring them back
  // afterwards (lib/auth/gate-redirects.ts). `set` overwrites whatever a client
  // put in the header, so it can't be forged.
  const pass = () => {
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set(PATHNAME_HEADER, here);
    return NextResponse.next({ request: { headers: requestHeaders } });
  };

  if (isPublic(pathname)) return pass();

  // ── Auth gate ──────────────────────────────────────────────────────────────
  const hasSession = Boolean(getSessionCookie(req, { cookiePrefix: "char" }));
  if (hasSession) return pass();

  if (isApi) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const loginUrl = new URL(LOGIN_PATH, req.url);
  // Preserve where they were headed so login bounces back there (the same form
  // `returnTo` builds server-side; `safeNextPath` vets it on the login page).
  if (here !== "/") loginUrl.searchParams.set("next", here);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // Run on everything except Next internals and static asset files. The auth
  // pages/endpoints are allowed through inside the proxy (isPublic).
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js|woff2?)$).*)",
  ],
};
