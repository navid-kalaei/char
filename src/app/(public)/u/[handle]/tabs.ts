/**
 * The profile's tab vocabulary — a PLAIN module, deliberately not "use client".
 *
 * The page (a server component) parses `?tab=` with it and `profile-tabs.tsx`
 * (a client component) renders from it. A plain function exported from a
 * "use client" file becomes a client *reference* and cannot be called on the
 * server, which is the same reason `buildSearchParams` lives in
 * `@/lib/url-params` rather than in the hook file beside it.
 *
 * `key` is the URL value — §11.8's plural collection noun. `countKey` is the
 * `ProfileCounts` field, which keeps the code's own singular/plural vocabulary:
 * the published-chats tab is `stories` in the URL (the word `/s/` and `/c`'s
 * `?stories=` shelf already use) and `chats` in the counts.
 */

import { CHARACTERS_PATH, CHATS_PATH } from "@/lib/app-urls";
import { DEFAULT_PROFILE_IMAGE_SORT, type ProfileImageSort } from "@/lib/community/types";
import { withParam } from "@/lib/url-params";

export const PROFILE_TABS = [
  {
    key: "characters",
    countKey: "characters",
    label: "Characters",
    noun: "characters",
    ownHref: CHARACTERS_PATH,
    ownCta: "Go to your characters",
  },
  {
    key: "stories",
    countKey: "chats",
    label: "Chats",
    noun: "chats",
    ownHref: CHATS_PATH,
    ownCta: "Go to your chats",
  },
  {
    key: "images",
    countKey: "images",
    label: "Images",
    noun: "images",
    ownHref: CHARACTERS_PATH,
    ownCta: "Go to your characters",
  },
  {
    key: "personas",
    countKey: "personas",
    label: "Personas",
    noun: "personas",
    ownHref: "/personas",
    ownCta: "Go to your personas",
  },
] as const;

export type ProfileTab = (typeof PROFILE_TABS)[number]["key"];

/** The default tab — also the one whose `?tab=` value is omitted from the URL. */
export const DEFAULT_PROFILE_TAB: ProfileTab = "characters";

/** `?tab=` on a profile — junk falls back to the default, never a 404 (§11.11). */
export function parseProfileTab(raw: string | undefined): ProfileTab {
  return PROFILE_TABS.find((t) => t.key === raw)?.key ?? DEFAULT_PROFILE_TAB;
}

/**
 * The Top | New switch's labels. The VALUES are not redeclared here: they are
 * `PROFILE_IMAGE_SORTS` in `@/lib/community/types`, which is also what a tapped
 * image's `origin` param carries. This file used to hold a second `["top",
 * "new"] as const` beside that one — two hand-maintained copies of one closed
 * set (fragility rule 5), where adding a third sort to either side would have
 * left the other silently rejecting it.
 */
export const PROFILE_SORT_LABELS: Record<ProfileImageSort, string> = {
  top: "Top",
  new: "New",
};

/**
 * The ONE builder for a profile's view URLs — every tab link and every sort link
 * comes out of here, carrying BOTH params.
 *
 * That is the whole point. `basePath` is the bare `/u/<handle>`, so a tab link
 * built as `withParam(basePath, "tab", …)` silently dropped `?sort=` the moment
 * the sort moved into the URL — the same bug Discover had, where `urlFor`
 * rebuilt the query from a subset of the state. A view is (tab, sort); anything
 * that emits a link to a view emits both halves or neither.
 *
 * Defaults are omitted, so a bare `/u/<handle>` stays the canonical URL.
 */
export function profileViewUrl(
  basePath: string,
  tab: ProfileTab,
  sort: ProfileImageSort,
): string {
  return withParam(
    withParam(basePath, "tab", tab === DEFAULT_PROFILE_TAB ? null : tab),
    "sort",
    sort === DEFAULT_PROFILE_IMAGE_SORT ? null : sort,
  );
}
