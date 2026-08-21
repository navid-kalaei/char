"use client";

// The profile avatar + (own view) the §10.2 pick-only picker — slice 3a's
// mount of the 2c inline modal in `mode="pick"`, scoped to ALL the user's
// generated images. No upload path, no fresh generation: profile avatars are
// picked from what the studio already made, and the server re-verifies
// ownership + a non-refused verdict on pick AND on every read.

import * as React from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { apiSend } from "@/lib/api-client";
import { initialsFrom } from "@/lib/utils";
import { AvatarGenerationModal } from "@/components/images/avatar-generation-modal";
import { COMMUNITY_PROFILE_AVATAR_API } from "@/lib/api-urls";

export function ProfileAvatar({
  name,
  avatarUrl,
  isOwn,
}: {
  /** Display name (initials fallback source). */
  name: string;
  /** The provenance-verified avatar URL, or null → initials. */
  avatarUrl: string | null;
  isOwn: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);

  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5">
      <div className="relative h-20 w-20 sm:h-[104px] sm:w-[104px]">
        {/* Plain <img>, not Radix AvatarImage: Radix waits for a client-side load
            and renders NOTHING during SSR — on a public, crawlable page the avatar
            must be in the no-JS HTML. */}
        {avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={avatarUrl}
            alt={`${name} avatar`}
            width={104}
            height={104}
            className="h-full w-full rounded-full border-2 border-border object-cover shadow-[0_12px_34px_rgba(0,0,0,0.45)]"
          />
        ) : (
          <span
            aria-hidden
            className="flex h-full w-full items-center justify-center rounded-full border-2 border-border bg-primary/15 text-2xl font-semibold text-primary shadow-[0_12px_34px_rgba(0,0,0,0.45)] sm:text-3xl"
          >
            {initialsFrom(name)}
          </span>
        )}

        {/* §02: the own-view avatar edit is a ✎ badge ON the avatar, not a
            button under it — the affordance sits on the thing it changes. */}
        {isOwn ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label={avatarUrl ? "Change your avatar" : "Pick an avatar"}
            className="absolute bottom-0 right-0 flex h-8 w-8 items-center justify-center rounded-full border border-border bg-secondary text-foreground shadow-[0_4px_12px_rgba(0,0,0,0.5)] transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden />
          </button>
        ) : null}
      </div>

      {/* DESIGN-DEVIATION: §02 draws no "Remove" — but clearing an avatar is
          existing behaviour and the ✎ picker has no empty option, so the only
          way back to initials lives here, as a quiet link under the badge. */}
      {isOwn && avatarUrl ? (
        <button
          type="button"
          disabled={clearing}
          onClick={async () => {
            setClearing(true);
            try {
              await apiSend("POST", COMMUNITY_PROFILE_AVATAR_API, { imageRef: null });
              router.refresh();
            } catch {
              // Non-destructive miss — the button stays; the user retries.
            } finally {
              setClearing(false);
            }
          }}
          className="text-[10px] text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          {clearing ? "Removing…" : "Remove"}
        </button>
      ) : null}

      <AvatarGenerationModal
        open={open}
        onClose={() => setOpen(false)}
        mode="pick"
        pickScope="all"
        // §04's profile variant: the tiles are round because a profile picture is.
        tileShape="round"
        title="Choose a profile picture"
        onApply={async (image) => {
          await apiSend("POST", COMMUNITY_PROFILE_AVATAR_API, { imageRef: image.id });
          router.refresh();
        }}
      />
    </div>
  );
}
