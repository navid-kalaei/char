import { notFound, redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { getCharacter } from "@/lib/characters/characters";
import { clonePublicCharacter } from "@/lib/characters/public-library";

export const dynamic = "force-dynamic";

/**
 * Entry point for starting a chat from the public grid.
 *
 *   - Logged out → bounce through /login with a return URL back here, so after
 *     signing in the visitor lands on the character they picked.
 *   - Already in the user's own library → straight to chat.
 *   - A public character they don't own → clone it into their library first
 *     (chat resolves cards from the caller's own account), then chat.
 *
 * Owned characters on the home grid link directly to /chat; this route only
 * handles the public / not-yet-owned case.
 */
export default async function StartPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const id = decodeURIComponent(params.id);
  const session = await getSession();
  const user = session?.user ?? null;
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(`/start/${encodeURIComponent(id)}`)}`);
  }
  // 18+ lockout: a stored-minor account can't clone or chat — this proxy-public
  // route inherits no layout gate, so it must self-gate (route-group trap).
  if (isMinor(user)) redirect(AGE_RESTRICTED_PATH);
  // Onboarding gate: an authenticated-but-un-onboarded user must complete
  // /onboarding before cloning a card or entering chat (the gate isn't applied to
  // this proxy-public route otherwise). Preserve where they were headed.
  if (needsOnboarding(user)) {
    redirect(`/onboarding?next=${encodeURIComponent(`/start/${encodeURIComponent(id)}`)}`);
  }
  const userId = user.id;

  // Already theirs — just open it.
  const owned = await getCharacter(userId, id);
  if (owned) redirect(`/chat/${encodeURIComponent(id)}`);

  // Copy the public card into their library, then chat with the copy. No NSFW
  // gate here anymore: every account is 18+ by platform invariant.
  const clonedId = await clonePublicCharacter(userId, id);
  if (!clonedId) notFound();
  redirect(`/chat/${encodeURIComponent(clonedId)}`);
}
