"use client";

// The GUEST studio — what a logged-out visitor sees at `/start/<id>?to=images`
// instead of an immediate bounce to /login. The composer is real and the
// prompt is the first thing they type; signing in is asked at the FIRST SEND,
// not at the door, and the draft rides `?next=` through login + onboarding so
// they land in their session with it seeded (never auto-sent — a paid
// generation must not fire off a redirect). Nothing here generates, reads a
// user row or writes: the page is public card + public gallery, the same reads
// `/c/[id]` performs logged-out. The real composer (StudioComposer) is reused
// unchanged so the guest sees exactly the surface they are signing up for.

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FadeInImage } from "@/components/fade-in-image";
import { StudioComposer } from "@/components/studio/studio-composer";
import { track } from "@/lib/analytics/analytics-client";
import { publicAvatarApi } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";
import { publishedImageUrl, startUrl } from "@/lib/community/urls";
import { STUDIO_TURN_TEXT_MAX } from "@/lib/studio/studio-schema";
import type { Character } from "@/lib/characters/characters";
import type { GalleryImage } from "@/lib/community/published-images";

/** The public character, as the door page resolves it (`import type` only —
 *  the server modules never reach the client bundle). */
export type GuestStudioCharacter = Pick<Character, "id" | "cardId" | "name" | "tags"> & {
  tagline: string;
};
export type GuestStudioImage = Pick<GalleryImage, "publicId" | "tileUrl">;

/** One desktop row of "what you'd get" — six tiles, like the home's Recent work. */
export const GUEST_STUDIO_IMAGE_COUNT = 6;

export function GuestStudio({
  character,
  images,
  starters,
}: {
  character: GuestStudioCharacter;
  /** The character's public gallery, newest first (hidden slots already
   *  dropped). Empty hides the strip — a brand-new character has none. */
  images: GuestStudioImage[];
  /** Server-sampled opener prompts (suggestion-chips.ts), hydration-safe. */
  starters: string[];
}) {
  const router = useRouter();
  // Flips once on a successful send: the composer's `sending` prop blocks a
  // second submit while the navigation is in flight.
  const [leaving, setLeaving] = useState(false);

  async function onSend(text: string): Promise<{ ok: boolean; message?: string }> {
    if (text.length > STUDIO_TURN_TEXT_MAX) {
      return {
        ok: false,
        message: `Keep it under ${STUDIO_TURN_TEXT_MAX.toLocaleString()} characters.`,
      };
    }
    // Metadata only (no prompt text) — the 18+ masking invariant.
    track("guest_prompt_submitted", { character: character.id });
    setLeaving(true);
    const next = startUrl(character.id, { to: "images", prompt: text });
    router.push(`/login?next=${encodeURIComponent(next)}`);
    return { ok: true };
  }

  return (
    // ph-no-capture: the composer holds prompt text and the strip renders
    // generated images — same rationale as the studio room.
    <div className="ph-no-capture mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-6 sm:py-10">
      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-col items-center gap-3 px-4 pt-6 pb-5 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- public avatar route */}
          <img
            src={publicAvatarApi(character.cardId, AVATAR_PEEK_WIDTH)}
            alt=""
            className="h-20 w-20 rounded-full border object-cover"
          />
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold">{character.name}</h1>
            {character.tagline ? (
              <p className="line-clamp-2 text-sm text-muted-foreground">{character.tagline}</p>
            ) : null}
          </div>
          {character.tags.length > 0 ? (
            <ul className="flex flex-wrap justify-center gap-1.5">
              {character.tags.map((tag) => (
                <li
                  key={tag}
                  className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground"
                >
                  {tag}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="text-sm text-muted-foreground">
            Describe the image you want. You will sign in to generate it, and your prompt
            comes with you.
          </p>
        </div>
        <StudioComposer
          onSend={onSend}
          sending={leaving}
          chips={[]}
          defaultChips={starters}
          aiChips={false}
          zeroBalance={false}
          onTopUp={() => {}}
        />
      </section>

      {images.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Images of {character.name}
          </h2>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {images.slice(0, GUEST_STUDIO_IMAGE_COUNT).map((img) => (
              <li key={img.publicId}>
                <Link
                  href={publishedImageUrl(img.publicId)}
                  className="block aspect-square overflow-hidden rounded-lg border bg-muted"
                >
                  <FadeInImage
                    src={img.tileUrl}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
