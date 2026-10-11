import {
  CHAT_IMPORT_PATH,
  CHATS_PATH,
  CHARACTERS_PATH,
  MY_IMAGES_PATH,
  creatorIdeasUrl,
  studioUrl,
} from "@/lib/app-urls";
import { FAVORITES_PATH } from "@/lib/community/urls";

/**
 * What a sign-in is FOR, when `?next=` points at a signed-in feature page — the
 * guest sidebar's "WITH A FREE ACCOUNT" links all bounce through /login, and a
 * form that says nothing about why reads as a dead end rather than a door.
 * Pure (no server deps): the auth pages derive the line and pass it down.
 * Most-specific prefix first, so /chats/import wins over /chats.
 */
const DESTINATIONS: ReadonlyArray<readonly [prefix: string, noun: string]> = [
  [CHAT_IMPORT_PATH, "chat import"],
  [CHATS_PATH, "your chats"],
  [CHARACTERS_PATH, "your characters"],
  [creatorIdeasUrl(), "your characters"],
  [studioUrl(), "the Studio"],
  [MY_IMAGES_PATH, "your images"],
  [FAVORITES_PATH, "your favorites"],
  ["/personas", "your personas"],
  ["/lorebooks", "your lorebooks"],
];

// Segment-safe: `/s` must not match `/settings`.
const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`);

/** The destination noun for a sanitized `next` path, or null when it is not a
 *  feature page we have words for (Discover, /start share links, …). */
export function destinationNoun(next: string): string | null {
  return DESTINATIONS.find(([prefix]) => under(next, prefix))?.[1] ?? null;
}

/** The card's one-line intro for the auth form, or undefined to keep the default. */
export function authIntro(mode: "login" | "signup", next: string): string | undefined {
  const noun = destinationNoun(next);
  if (!noun) return undefined;
  return mode === "login" ? `Sign in to open ${noun}.` : `Create a free account to open ${noun}.`;
}
