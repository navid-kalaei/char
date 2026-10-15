import { firstValue } from "@/lib/url-params";

/**
 * Sign-in refusal copy shared by the server (Better Auth's `bannedUserMessage`)
 * and the auth form. Pure, so the client form can import it.
 *
 * A failed Discord round-trip comes back as `?social=discord&error=<CODE>`:
 * the form marks its own errorCallbackURL with `social=discord`, and Better
 * Auth appends `error` (+ `error_description`). The marker cannot itself be
 * `error=discord` — the appended `error` would make the param an array and the
 * page's equality check would miss every failure. `error_description` is never
 * rendered: it is URL input anyone can craft into a link, so only a KNOWN code
 * maps to our own copy.
 */
export const BANNED_USER_MESSAGE =
  "This account has been banned, so it can't sign in.";

export const SOCIAL_ERROR_MARKER = { key: "social", value: "discord" } as const;

/** The Better Auth code of a failed Discord round-trip, or undefined when the
 *  page wasn't reached through one. */
export function socialErrorCode(sp: {
  social?: string | string[];
  error?: string | string[];
}): string | undefined {
  if (firstValue(sp[SOCIAL_ERROR_MARKER.key]) !== SOCIAL_ERROR_MARKER.value) return undefined;
  return firstValue(sp.error) ?? "";
}

export function socialErrorMessage(code: string): string {
  if (code === "BANNED_USER") return BANNED_USER_MESSAGE;
  return "Discord sign-in didn't complete. Try again, or use your email below.";
}
