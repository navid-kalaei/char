"use client";

// The profile avatar + (own view) the §10.2 pick-only picker — slice 3a's
// mount of the 2c inline modal in `mode="pick"`, scoped to ALL the user's
// generated images. No upload path, no fresh generation: profile avatars are
// picked from what the studio already made, and the server re-verifies
// ownership + a non-refused verdict on pick AND on every read.

import * as React from "react";
import { useRouter } from "next/navigation";
import { apiSend } from "@/lib/api-client";
import { initialsFrom } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { AvatarGenerationModal } from "@/components/images/avatar-generation-modal";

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
    <div className="flex shrink-0 flex-col items-center gap-2">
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
          className="h-20 w-20 rounded-full border border-border object-cover sm:h-[104px] sm:w-[104px]"
        />
      ) : (
        <span
          aria-hidden
          className="flex h-20 w-20 items-center justify-center rounded-full border border-border bg-primary/15 text-2xl font-semibold text-primary sm:h-[104px] sm:w-[104px] sm:text-3xl"
        >
          {initialsFrom(name)}
        </span>
      )}

      {isOwn ? (
        <div className="flex flex-col items-center gap-1">
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            {avatarUrl ? "Change avatar" : "Pick an avatar"}
          </Button>
          {avatarUrl ? (
            <button
              type="button"
              disabled={clearing}
              onClick={async () => {
                setClearing(true);
                try {
                  await apiSend("POST", "/api/community/profile/avatar", { imageId: null });
                  router.refresh();
                } catch {
                  // Non-destructive miss — the button stays; the user retries.
                } finally {
                  setClearing(false);
                }
              }}
              className="text-[11px] text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              {clearing ? "Removing…" : "Remove"}
            </button>
          ) : null}
        </div>
      ) : null}

      <AvatarGenerationModal
        open={open}
        onClose={() => setOpen(false)}
        mode="pick"
        pickScope="all"
        title="Pick a profile avatar"
        reason="Profile avatars are picked from images you've generated on Char."
        onApply={async (image) => {
          await apiSend("POST", "/api/community/profile/avatar", { imageId: image.id });
          router.refresh();
        }}
      />
    </div>
  );
}
