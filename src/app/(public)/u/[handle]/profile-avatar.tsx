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

const FRAME = "relative block h-20 w-20 sm:h-[104px] sm:w-[104px]";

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

  // Plain <img>, not an AvatarImage primitive: those wait for a client-side
  // load and render NOTHING during SSR — on a public, crawlable page the avatar
  // must be in the no-JS HTML.
  const picture = avatarUrl ? (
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
  );

  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5">
      {/* Own view: the PICTURE is the button (the native "tap your photo to
          change it"), and the ✎ is a small indicator on it — §02 puts the
          affordance on the thing it changes. The ✎ used to be the button and
          grew to 44px on touch, over half the width of an 80px avatar (M-10);
          the avatar itself is the far better target. */}
      {isOwn ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={avatarUrl ? "Change your avatar" : "Pick an avatar"}
          className={`${FRAME} rounded-full transition-opacity hover:opacity-90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background`}
        >
          {picture}
          <span
            aria-hidden
            className="absolute bottom-0 right-0 flex h-7 w-7 items-center justify-center rounded-full border border-border bg-secondary text-foreground shadow-[0_4px_12px_rgba(0,0,0,0.5)] sm:h-8 sm:w-8"
          >
            <Pencil className="h-3.5 w-3.5" />
          </span>
        </button>
      ) : (
        <div className={FRAME}>{picture}</div>
      )}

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
