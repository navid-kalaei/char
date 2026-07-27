import { notFound, redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { getCharacter } from "@/lib/characters/characters";
import { clonePublicCharacter } from "@/lib/characters/public-library";
import { bumpChatStarted } from "@/lib/characters/published-catalog";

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
export default async function StartPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await props.params;
  const id = decodeURIComponent(params.id);
  // §3.1 decision 18: `?v=N` starts a chat with a specific PUBLISHED version —
  // the character page's timeline links here. Garbage parses to undefined (the
  // latest), which is the same thing the bare URL means; a version that doesn't
  // exist is a 404 further down, never a silent swap to a different snapshot.
  const version = parseVersion(await props.searchParams);
  const here = version === undefined
    ? `/start/${encodeURIComponent(id)}`
    : `/start/${encodeURIComponent(id)}?v=${version}`;
  const session = await getSession();
  const user = session?.user ?? null;
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(here)}`);
  }
  // 18+ lockout: a stored-minor account can't clone or chat — this proxy-public
  // route inherits no layout gate, so it must self-gate (route-group trap).
  if (isMinor(user)) redirect(AGE_RESTRICTED_PATH);
  // Onboarding gate: an authenticated-but-un-onboarded user must complete
  // /onboarding before cloning a card or entering chat (the gate isn't applied to
  // this proxy-public route otherwise). Preserve where they were headed.
  if (needsOnboarding(user)) {
    redirect(`/onboarding?next=${encodeURIComponent(here)}`);
  }
  const userId = user.id;

  // Already theirs — just open it. Only for the bare (latest) form: with `?v=`
  // the visitor asked for a SPECIFIC published snapshot, and their own lineage
  // may sit on a different one.
  if (version === undefined) {
    const owned = await getCharacter(userId, id);
    if (owned) {
      await bumpChatStarted(id);
      redirect(`/chat/${encodeURIComponent(id)}`);
    }
  }

  // Copy the public card into their library, then chat with the copy. No NSFW
  // gate here anymore: every account is 18+ by platform invariant.
  const clonedId = await clonePublicCharacter(userId, id, version);
  if (!clonedId) notFound();
  // The character page's "N chats" stat (§3.1). Bumped after the clone succeeds,
  // so it counts real starts; `redirect()` throws, so it must precede it.
  await bumpChatStarted(id);
  redirect(`/chat/${encodeURIComponent(clonedId)}`);
}

function parseVersion(sp: { [key: string]: string | string[] | undefined }): number | undefined {
  const raw = Array.isArray(sp.v) ? sp.v[0] : sp.v;
  if (raw === undefined || !/^\d{1,6}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= 1 ? n : undefined;
}
