import { notFound, redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { loginPath, onboardingPath } from "@/lib/auth/gate-redirects";
import { getCard } from "@/lib/characters/character-store";
import { publicCardToCharacter, publicTagline } from "@/lib/characters/characters";
import { clonePublicCharacter } from "@/lib/characters/public-library";
import { bumpChatStarted, getCatalogEntry } from "@/lib/characters/published-catalog";
import { listGalleryImages } from "@/lib/community/published-images";
import { characterUnlockUrl, startUrl, type StartDestination } from "@/lib/community/urls";
import { chatUrl, studioUrl } from "@/lib/app-urls";
import { MS_PER_DAY, displayNowMs } from "@/lib/now";
import { STUDIO_TURN_TEXT_MAX } from "@/lib/studio/studio-schema";
import { STARTER_PROMPT_COUNT, sampleStarterPrompts, seededRandom } from "@/lib/studio/suggestion-chips";
import { firstValue, withParam, type RawSearchParams } from "@/lib/url-params";
import { PublicShell } from "@/components/public-shell";
import { GuestStudio } from "@/components/studio/guest-studio";

export const dynamic = "force-dynamic";
// An action URL, never a canonical page (ui-url-inventory §11): the guest
// studio renders here, but the character's indexable home is /c/[id].
export const metadata = { robots: { index: false } };

/**
 * Entry point for starting a chat from the public grid.
 *
 *   - Logged out → bounce through /login with a return URL back here, so after
 *     signing in the visitor lands on the character they picked. EXCEPT the
 *     studio door (`?to=images`), which renders the GUEST studio in place: the
 *     real composer over the public card, and the sign-in is asked at the first
 *     send, with the draft carried in `?prompt=` (see GuestStudio).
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
  // §3.1 decision 18: `?version=N` starts a chat with a specific PUBLISHED version —
  // the character page's timeline links here. Garbage parses to undefined (the
  // latest), which is the same thing the bare URL means; a version that doesn't
  // exist is a 404 further down, never a silent swap to a different snapshot.
  const searchParams = await props.searchParams;
  const version = parseVersion(searchParams);
  // Where the clone lands. A CLOSED set of two literals, never a user-supplied
  // path (rule 9): Discover's "✨ Generate images" needs the same clone-then-go
  // gates as Start chat, and the only thing that differs is the last redirect.
  const to = parseDestination(searchParams);
  // The guest studio's draft. Clamped to the turn cap here so what survives
  // sign-in is what the session will accept; a bare `?prompt=` is no prompt.
  const prompt = parsePrompt(searchParams);
  const here = startUrl(id, { version, to, prompt });
  const session = await getSession();
  const user = session?.user ?? null;
  if (!user) {
    if (to === "images") {
      const guest = await loadGuestStudio(id);
      if (guest) return guest;
      // Unknown/unpublished id: the historical bounce — never a page that says
      // "this character exists" for an id the catalog doesn't have.
    }
    redirect(await loginPath(here));
  }
  // 18+ lockout: a stored-minor account can't clone or chat — this proxy-public
  // route inherits no layout gate, so it must self-gate (route-group trap).
  if (isMinor(user)) redirect(AGE_RESTRICTED_PATH);
  // Onboarding gate: an authenticated-but-un-onboarded user must complete
  // /onboarding before cloning a card or entering chat (the gate isn't applied to
  // this proxy-public route otherwise). Preserve where they were headed.
  if (needsOnboarding(user)) redirect(await onboardingPath(here));
  const userId = user.id;

  // NOTE: there used to be an "already theirs, just open it" fast path here that
  // called getCharacterById with the CATALOG public id. That can never match a
  // lineage uuid, so it was dead — and its job is done one call later anyway:
  // clonePublicCharacter reuses the author's own source lineage, and reuses an
  // existing public-sourced clone of the same card.

  // Copy the public card into their library, then chat with the copy.
  const cloned = await clonePublicCharacter(userId, id, version);
  // A paid character the visitor has not unlocked: the character page, with the
  // unlock dialog open — the ONE purchase surface. Never into a room.
  if (!cloned.ok && cloned.code === "locked") redirect(characterUnlockUrl(id));
  if (!cloned.ok) notFound();
  // The character page's "N chats" stat (§3.1). Bumped after the clone succeeds,
  // so it counts real starts; `redirect()` throws, so it must precede it. Only
  // for the chat destination — opening the studio is not starting a chat, and
  // counting it there would quietly inflate the one stat creators read.
  if (to === "chat") await bumpChatStarted(id);
  // Land on the canonical humane URL — the only form the chat page resolves.
  redirect(landing(cloned.ref, to, prompt));
}

/**
 * The logged-out studio door: the public card + its public gallery, rendered
 * under the guest shell. Null when the id isn't a live publication (the caller
 * falls back to the login bounce). Reads are the same public ones `/c/[id]`
 * makes; no user data is touched.
 */
async function loadGuestStudio(publicId: string): Promise<React.ReactNode | null> {
  const entry = await getCatalogEntry(publicId);
  if (!entry) return null;
  const [record, gallery] = await Promise.all([
    getCard(entry.cardId),
    listGalleryImages(publicId, false),
  ]);
  const character = record ? publicCardToCharacter(record, entry) : null;
  if (!character) return null;
  return (
    <PublicShell>
      <GuestStudio
        character={{
          id: character.id,
          cardId: character.cardId,
          name: character.name,
          tags: character.tags,
          tagline: publicTagline(character),
        }}
        images={gallery.map((g) => ({ publicId: g.publicId, tileUrl: g.tileUrl }))}
        // Sampled on the server so SSR and hydration agree, seeded by the
        // display-clock day — the studio home's rule.
        starters={sampleStarterPrompts(
          STARTER_PROMPT_COUNT,
          seededRandom(`guest-studio:${publicId}:${Math.floor(displayNowMs() / MS_PER_DAY)}`),
        )}
      />
    </PublicShell>
  );
}

/** The two landing paths, both built from the viewer's OWN lineage ref (the
 *  humane short id — the only form the target pages resolve). The studio
 *  landing forwards the guest's draft as the session composer's `?prompt=`
 *  seed (the `/studio/[characterRef]` page passes it through to the room). */
function landing(lineageRef: string, to: StartDestination, prompt: string | undefined): string {
  if (to !== "images") return chatUrl(lineageRef);
  return withParam(studioUrl(lineageRef), "prompt", prompt ?? null);
}

/** `?prompt=` — trimmed and clamped to the turn cap; blank means none. */
function parsePrompt(sp: RawSearchParams): string | undefined {
  const raw = firstValue(sp.prompt)?.trim().slice(0, STUDIO_TURN_TEXT_MAX);
  return raw ? raw : undefined;
}

/** `?to=` — anything that isn't the one extra literal means "chat". */
function parseDestination(sp: {
  [key: string]: string | string[] | undefined;
}): StartDestination {
  const raw = firstValue(sp.to);
  return raw === "images" ? "images" : "chat";
}

function parseVersion(sp: { [key: string]: string | string[] | undefined }): number | undefined {
  const raw = firstValue(sp.version);
  if (raw === undefined || !/^\d{1,6}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= 1 ? n : undefined;
}
