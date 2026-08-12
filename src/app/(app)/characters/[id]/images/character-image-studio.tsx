"use client";

// The studio page's client half — thin on purpose: the Hi-Fi v2 studio owns the
// whole stack (viewer, filmstrip, grid, composer), so this file only wires the
// character-specific actions. The separate library section is gone from this
// page; the filmstrip IS the library here (the character editor still mounts
// `CharacterImageLibrary`).

import { useCallback, useState } from "react";
import { apiSend } from "@/lib/api-client";
import { ImageStudio } from "@/components/images/image-studio";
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
  /** Slice 5c: whether this character is public, and where its page is —
   *  resolved on the server so the Publish action never guesses. */
  publish: { characterPublic: boolean; characterUrl?: string; imagesAllowed: boolean };
}) {
  const [avatarNote, setAvatarNote] = useState<string | null>(null);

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
    <>
      {avatarNote ? (
        <p
          role="status"
          className="mx-4 mt-3 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm text-success"
        >
          {avatarNote}
        </p>
      ) : null}
      <ImageStudio
        subject={{ kind: "character", lineageId, name, description, personality, tags }}
        models={models}
        initialPrompt={initialPrompt}
        initialModelId={initialModelId}
        onSetAsAvatar={setAsAvatar}
        publish={publish}
      />
    </>
  );
}
