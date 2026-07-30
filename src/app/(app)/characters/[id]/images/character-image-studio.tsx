"use client";

// The studio page's client half: the studio itself plus the character's private
// library underneath it, wired so a fresh generation lands in the strip without a
// reload. Kept thin on purpose — every behaviour lives in the shared components
// so the inline modal (slices 3/5) gets the same one.

import { useCallback, useState } from "react";
import { useSWRConfig } from "swr";
import { apiSend } from "@/lib/api-client";
import { ImageStudio } from "@/components/images/image-studio";
import { CharacterImageLibrary } from "@/components/images/image-library";
import { imageListKey } from "@/components/images/image-library";
import type { PublicImageModel } from "@/lib/validators";

export function CharacterImageStudio({
  lineageId,
  name,
  description,
  personality,
  tags,
  models,
  initialPrompt,
  initialModelId,
  priceFloorMicro,
  publish,
}: {
  lineageId: string;
  name: string;
  description: string;
  personality: string;
  tags: string;
  models: PublicImageModel[];
  initialPrompt?: string;
  initialModelId?: string;
  /** §03's "from $X an image" on the library's empty state. */
  priceFloorMicro?: number;
  /** Slice 5c: whether this character is public, and where its page is —
   *  resolved on the server so the Publish action never guesses. */
  publish: { characterPublic: boolean; characterUrl?: string };
}) {
  const { mutate } = useSWRConfig();
  const [avatarNote, setAvatarNote] = useState<string | null>(null);

  const refreshLibrary = useCallback(() => {
    void mutate(imageListKey({ kind: "character", lineageId }));
  }, [mutate, lineageId]);

  const setAsAvatar = useCallback(
    async (image: { id: string }) => {
      await apiSend("POST", `/api/images/${encodeURIComponent(image.id)}/avatar`, {
        characterLineageId: lineageId,
      });
      // Saving an avatar writes a NEW card snapshot (the avatar is part of the
      // card's content hash), so say so — a silent version bump would surprise
      // someone who then wonders where the extra history entry came from.
      setAvatarNote("Avatar updated — saved as a new version of this character.");
    },
    [lineageId],
  );

  return (
    <div className="space-y-8">
      <ImageStudio
        subject={{ kind: "character", lineageId, name, description, personality, tags }}
        models={models}
        initialPrompt={initialPrompt}
        initialModelId={initialModelId}
        onGenerated={refreshLibrary}
        onSetAsAvatar={setAsAvatar}
        publish={publish}
      />
      {avatarNote ? (
        <p
          role="status"
          className="rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm text-success"
        >
          {avatarNote}
        </p>
      ) : null}
      <CharacterImageLibrary
        lineageId={lineageId}
        characterName={name}
        studioHref={`/characters/${encodeURIComponent(lineageId)}/images`}
        {...(priceFloorMicro != null ? { priceFloorMicro } : {})}
        publish={publish}
      />
    </div>
  );
}
