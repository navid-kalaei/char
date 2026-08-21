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
