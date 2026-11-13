/**
 * Community URL builders — the ONE place a public community path is spelled
 * (fragility rule 3: two hand-built copies of a path always drift). §7.1 of the
 * community architecture grows this module with `slugify()` +
 * `characterUrl()`/`publishedChatUrl()`/`personaUrl()` when those pages ship;
 * profiles need no slug — the handle IS the identity.
 *
 * Pure + client-safe (no server imports), so pages, client components, tests and
 * canonical metadata all import the same builder.
 */

import {
  DEFAULT_STORY_INDEX_SORT,
  tagKey,
  type ImageOrigin,
  type StoryIndexSort,
} from "@/lib/community/types";
import { DEFAULT_TIMEFRAME, TIMEFRAME_PARAM, type Timeframe } from "@/lib/timeframe";
import { buildSearchParams, withParam } from "@/lib/url-params";
import { UNLOCK_PARAM } from "@/lib/community/character-pricing";
import { assertNever } from "@/lib/utils";

/** Canonical profile path for a (normalized, lowercase) handle. */
export function profileUrl(handle: string): string {
  // Handles are [a-z0-9_] so encoding is a no-op today — belt-and-braces for the
  // day a caller passes something unvalidated.
  return `/u/${encodeURIComponent(handle)}`;
}

const SLUG_MAX = 60;

/**
 * §7.1 decorative slug: a PURE function of the display name — never stored,
 * never unique, never resolved (resolution is by id; a stale/absent/wrong slug
 * 308s to the canonical URL). NFKD strips diacritics; anything left that isn't
 * [a-z0-9] collapses to `-`.
 */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "") // combining marks left by NFKD
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/, "");
}

/** Canonical persona page path (§7). `name` omitted or unslugifiable (e.g. a
 *  fully non-Latin name) → the bare id path, which is equally canonical. */
export function personaUrl(publicId: string, name?: string): string {
  const slug = name ? slugify(name) : "";
  return slug ? `/p/${publicId}/${slug}` : `/p/${publicId}`;
}

/** Canonical character page path (§7) — slug from the character's name. */
export function characterUrl(publicId: string, name?: string): string {
  const slug = name ? slugify(name) : "";
  return slug ? `/c/${publicId}/${slug}` : `/c/${publicId}`;
}

/** The character page with the unlock dialog open — where every locked door
 *  (`/start`, a 402 from clone / remix / fork) sends a visitor. ONE purchase
 *  surface. */
export function characterUnlockUrl(publicId: string, name?: string): string {
  return withParam(characterUrl(publicId, name), UNLOCK_PARAM, "1");
}

/** The character page's gallery section id — the section and every deep link
 *  into it (a Discover card's dots pill, the image lightbox's close) spell it
 *  from here, so the anchor can't drift on one side. */
export const CHARACTER_GALLERY_ANCHOR = "gallery";

/** The character page, scrolled to its gallery. */
export function characterGalleryUrl(publicId: string, name?: string): string {
  return `${characterUrl(publicId, name)}#${CHARACTER_GALLERY_ANCHOR}`;
}

/**
 * A published image's page — `/i/<id>` (§11.6). It was `?img=` on the character
 * page until the URL redesign: a conditional render with its own canonical, its
 * own OG card and its own prev/next identity is a ROUTE, and the two-ids-that-
 * must-agree shape was §8.1's original defect. The character it belongs to is
 * resolved server-side from the image row, so it never rides the URL.
 *
 * No slug: an image has no name to decorate one with.
 */
export function publishedImageUrl(
  imagePublicId: string,
  origin?: ImageOrigin,
): string {
  const query = buildSearchParams([{ key: "from" }], {
    from: imageOriginParam(origin),
  });
  return `/i/${encodeURIComponent(imagePublicId)}${query ? `?${query}` : ""}`;
}

/**
 * `?from=` — the shelf an image is being browsed inside ({@link ImageOrigin}).
 * `undefined` for the character's own gallery, so the DEFAULT shelf is a bare
 * URL: the canonical, the OG card, a share and a notification link all keep
 * exactly the address they had, and only a browse surface decorates it.
 *
 * The inverse is `parseImageOrigin` (validators.ts). Keep the two together: this
 * is a private wire format, not a stored value — nothing persists a `from`, so
 * both halves can change in one commit.
 */
export function imageOriginParam(
  origin: ImageOrigin | undefined,
): string | undefined {
  if (!origin) return undefined;
  switch (origin.kind) {
    case "character":
      return undefined;
    case "gallery":
      return `g:${origin.sort}`;
    case "tag":
      return `t:${tagKey(origin.tag)}`;
    case "user":
      return `u:${origin.handle}:${origin.sort}`;
    case "mine":
      return "m";
    default:
      return assertNever(origin);
  }
}

/**
 * Where the clone-then-go entry lands. A CLOSED set of two literals, because
 * `/start` must never take a caller-supplied redirect (rule 9): "chat" is the
 * historical behaviour, "images" is Discover's ✨ Generate images door, which
 * needs the identical clone + 18+ + onboarding gates and differs only in the
 * final hop.
 */
export type StartDestination = "chat" | "images";

/** Where "Start chat" points: the existing clone-then-chat entry, optionally
 *  pinned to a published VERSION (decision 18 — every version is chattable).
 *  `seq` omitted = the latest, which is what the hero CTA always uses. */
export function startChatUrl(publicId: string, seq?: number): string {
  return startUrl(publicId, { version: seq });
}

/** The general form of {@link startChatUrl} — same entry, explicit landing.
 *  `prompt` is the guest studio's draft (the composer text a logged-out visitor
 *  typed before signing in): it rides this URL through `/login?next=` and
 *  `/onboarding?next=` and is forwarded to the studio session as its `?prompt=`
 *  seed — never auto-sent. Only meaningful with `to: "images"`. */
export function startUrl(
  publicId: string,
  opts?: { version?: number | undefined; to?: StartDestination; prompt?: string | undefined },
): string {
  const base = `/start/${encodeURIComponent(publicId)}`;
  const query = buildSearchParams(
    [{ key: "version" }, { key: "to", default: "chat" }, { key: "prompt" }],
    {
      version: opts?.version,
      to: opts?.to,
      prompt: opts?.prompt,
    },
  );
  return query ? `${base}?${query}` : base;
}

/** Canonical published-chat ("story", §7) page path — slug from the title. */
export function publishedChatUrl(publicId: string, title?: string): string {
  const slug = title ? slugify(title) : "";
  return slug ? `${STORIES_PATH}/${publicId}/${slug}` : `${STORIES_PATH}/${publicId}`;
}

/**
 * The global stories index — the `s` namespace's INDEX, the `/i`↔`/i/<id>`
 * shape applied to stories. "Stories" survives as the nav label, never as a
 * path (§15.14).
 */
export const STORIES_PATH = "/s";

/** The `/s` index's view state. Every field is optional and defaults to "the
 *  bare canonical URL" — a default is omitted, never spelled out. */
export interface StoriesIndexView {
  sort?: StoryIndexSort;
  time?: Timeframe;
  q?: string;
}

/**
 * The ONE builder for a `/s` URL with view state — the toolbar, the "clear
 * filters" link and tests all go through it, so a default (`trending`, `any`, no
 * query) can never leak into a URL and fork the canonical.
 */
export function storiesIndexUrl(view: StoriesIndexView = {}): string {
  const qs = buildSearchParams(
    [
      { key: "q" },
      { key: "sort", default: DEFAULT_STORY_INDEX_SORT },
      { key: TIMEFRAME_PARAM, default: DEFAULT_TIMEFRAME },
    ],
    { q: view.q, sort: view.sort, [TIMEFRAME_PARAM]: view.time },
  );
  return qs ? `${STORIES_PATH}?${qs}` : STORIES_PATH;
}

/**
 * The global image gallery (§7, slice 6c) — the `i` namespace's INDEX (§11.2),
 * so `/i/<id>` deletes back to the browse surface it came from. "Gallery"
 * survives as the nav label, never as a path (§15.14).
 */
export const GALLERY_PATH = "/i";

/** `/i/<id>` — an image page, as opposed to the `/i` gallery index. */
export function isPublishedImagePage(
  pathname: string | null | undefined,
): boolean {
  return !!pathname && pathname.startsWith(`${GALLERY_PATH}/`);
}

/** `/c/<id>…` — a character page, i.e. what the Discover overlay intercepts
 *  (`@modal/(.)c/[id]`). The bare `/c` index is not one. */
export function isCharacterPage(pathname: string | null | undefined): boolean {
  return !!pathname && pathname.startsWith("/c/");
}

/** The top-level segments of the `(public)` route group (Discover `/` aside).
 *  Pinned against `src/app/(public)/` by urls.test.ts. */
const PUBLIC_GROUP_PREFIXES = ["c", "i", "p", "privacy", "s", "t", "u"] as const;

/**
 * A page rendered inside the `(public)` layout — the pages a soft navigation
 * from the character overlay lands on WITHOUT unmounting the overlay's slot
 * (RC1). Paths that leave the group (`/start`, `/login`, `/studio`) unmount it.
 */
export function isPublicGroupPage(pathname: string): boolean {
  return (
    pathname === "/" ||
    PUBLIC_GROUP_PREFIXES.some((p) => pathname === `/${p}` || pathname.startsWith(`/${p}/`))
  );
}

/** The private saved-content page (§7, slice 6a; nav entry slice 8). */
export const FAVORITES_PATH = "/favorites";

/** The notifications inbox (§7, slice 6b). */
export const INBOX_PATH = "/inbox";

/**
 * Tag browse (§7, slice 6c). The path segment is the NORMALIZED key
 * (`tagKey()`: lowercase, alphanumerics only), never the display spelling —
 * "Sci-Fi", "sci fi" and "SciFi" are one tag and must be one URL. Callers pass
 * whatever spelling they are rendering; normalizing HERE is what stops six call
 * sites from each deciding differently. The display label is resolved from the
 * matched content at read time, so nothing is stored and a tag needs no table.
 */
export function tagUrl(rawTag: string): string {
  return `/t/${encodeURIComponent(tagKey(rawTag))}`;
}

/* ── OG link-preview cards (§8, slice 8) ─────────────────────────────────── */

/**
 * The OG card kinds, spelled as the SAME one-letter namespaces the pages use
 * (§7) so `/c/<id>` ↔ `/og/c/<id>` is obvious at a glance. Two do not map to a
 * page prefix and are called out here rather than guessed at a call site:
 *
 *  - `i` — a published image. Since the URL redesign this IS a page namespace
 *    (`/i/<id>`, {@link publishedImageUrl}); it used to be a `?img=` view of
 *    `/c/[id]`, which is why the kind list predates the prefix list;
 *  - `g` — the global gallery, i.e. `/i` itself. Its id is the SORT
 *    (`top`/`new`), matching the `entity_id` convention `analytics.ts` already
 *    set for the same surface. It stays distinct from `i` because the index and
 *    a member need different cards.
 *
 * (`t` is a real page prefix; its id is the normalized `tagKey()`, exactly as
 * `/t/[tag]` resolves. `st` is the stories INDEX — `/s` itself, the `g`↔`i`
 * split again: its id is the SORT, and it stays distinct from `s` because the
 * index and a member need different cards.)
 */
export const OG_KINDS = ["c", "s", "p", "u", "i", "g", "t", "st"] as const;
export type OgKind = (typeof OG_KINDS)[number];

/** Prefix kept beside the builders so `proxy.ts`'s allowlist, the route, the
 *  pages' metadata and the tests all mean the same path. */
export const OG_PATH_PREFIX = "/og/";

export function isOgKind(value: string): value is OgKind {
  return (OG_KINDS as readonly string[]).includes(value);
}

/**
 * The card image for one public surface. Public alongside its page (§8): an OG
 * scraper carries no cookie, so this must be reachable logged-out — and it never
 * emits explicit imagery (decision 16: a flagged subject gets the blurred
 * variant, which the route decides from the stored classification, never from
 * the caller).
 */
export function ogImageUrl(kind: OgKind, id: string): string {
  return `${OG_PATH_PREFIX}${kind}/${encodeURIComponent(id)}`;
}
