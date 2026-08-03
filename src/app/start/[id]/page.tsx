import { notFound, redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { getCharacter } from "@/lib/characters/characters";
import { getLineage } from "@/lib/characters/character-store";
import { clonePublicCharacter } from "@/lib/characters/public-library";
import { bumpChatStarted } from "@/lib/characters/published-catalog";
import { startUrl, type StartDestination } from "@/lib/community/urls";
import { characterEditorUrl, chatUrl } from "@/lib/app-urls";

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
  const searchParams = await props.searchParams;
  const version = parseVersion(searchParams);
  // Where the clone lands. A CLOSED set of two literals, never a user-supplied
  // path (rule 9): Discover's "✨ Generate images" needs the same clone-then-go
  // gates as Start chat, and the only thing that differs is the last redirect.
  const to = parseDestination(searchParams);
  const here = startUrl(id, { version, to });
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
      if (to === "chat") await bumpChatStarted(id);
      redirect(landing(owned.shortId ?? id, to));
    }
  }

  // Copy the public card into their library, then chat with the copy. No NSFW
  // gate here anymore: every account is 18+ by platform invariant.
  const clonedId = await clonePublicCharacter(userId, id, version);
  if (!clonedId) notFound();
  // The character page's "N chats" stat (§3.1). Bumped after the clone succeeds,
  // so it counts real starts; `redirect()` throws, so it must precede it. Only
  // for the chat destination — opening the studio is not starting a chat, and
  // counting it there would quietly inflate the one stat creators read.
  if (to === "chat") await bumpChatStarted(id);
  // Land on the canonical humane URL — the only form the chat page resolves.
  const cloned = await getLineage(userId, clonedId);
  redirect(landing(cloned?.shortId ?? clonedId, to));
}

/** The two landing paths, both built from the viewer's OWN lineage ref (the
 *  humane short id — the only form the target pages resolve). */
function landing(lineageRef: string, to: StartDestination): string {
  return to === "images" ? characterEditorUrl(lineageRef, "images") : chatUrl(lineageRef);
}

/** `?to=` — anything that isn't the one extra literal means "chat". */
function parseDestination(sp: {
  [key: string]: string | string[] | undefined;
}): StartDestination {
  const raw = Array.isArray(sp.to) ? sp.to[0] : sp.to;
  return raw === "images" ? "images" : "chat";
}

function parseVersion(sp: { [key: string]: string | string[] | undefined }): number | undefined {
  const raw = Array.isArray(sp.v) ? sp.v[0] : sp.v;
  if (raw === undefined || !/^\d{1,6}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= 1 ? n : undefined;
}
