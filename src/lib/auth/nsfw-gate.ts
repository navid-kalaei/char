import { getSession } from "./current-user";
import { isAdultBirthdate } from "./demographics";

/**
 * The NSFW age gate, server-side. Mature ("After Dark") content — both browsing
 * NSFW-tagged characters and chatting with them — is restricted to users whose
 * stored birthdate makes them an adult (see ADULT_AGE / isAdultBirthdate).
 *
 * This is the authoritative check: the browser self-confirm on Discover is just
 * a funnel, but every server path that exposes NSFW content (the chat API, the
 * chat page, the /start clone, the Discover feed) routes its decision through
 * here. A logged-out viewer or one with no/under-age birthdate is NOT an adult,
 * so NSFW stays closed unless we positively know they're old enough.
 *
 * We read the birthdate straight off the verified session user (Better Auth
 * surfaces the additionalField there), so there's no extra DB round-trip and no
 * client-supplied age to trust.
 */
export async function viewerIsAdult(): Promise<boolean> {
  const session = await getSession();
  const birthdate = (session?.user as { birthdate?: string | null } | undefined)?.birthdate;
  return isAdultBirthdate(birthdate);
}
